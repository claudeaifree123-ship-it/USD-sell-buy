import { createServer } from "node:http";
import { readFile, mkdir, chmod, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3000);
const DATABASE_PATH = path.resolve(process.env.DATABASE_PATH ?? path.join(ROOT, "data", "orbit.sqlite"));
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "";
const APP_SECRET = process.env.APP_SECRET ?? "";
const SUPABASE_URL = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
const SUPABASE_API_KEY = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY ?? "";
const PII_KEY = Buffer.from(process.env.PII_ENCRYPTION_KEY ?? "", "base64");
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const USER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MICRO_USDT = 1_000_000;
const MAX_ORDER_MICRO = 1_000_000 * MICRO_USDT;
const PRICE_CURRENCIES = ["inr", "usd", "eur"];
const PRICE_API_URL = process.env.NODE_ENV === "test" && process.env.TEST_PRICE_API_URL
  ? process.env.TEST_PRICE_API_URL
  : "https://api.coingecko.com/api/v3/simple/price";
const sessions = new Map();
const userSessions = new Map();
const loginAttempts = new Map();
const userLoginAttempts = new Map();
const registrationAttempts = new Map();
const adAttempts = new Map();
const orderAttempts = new Map();
const priceCache = { data: null, fetchedAt: 0 };
const trustProxy = process.env.TRUST_PROXY === "1";
const secureCookie = process.env.COOKIE_SECURE === undefined
  ? process.env.NODE_ENV === "production"
  : process.env.COOKIE_SECURE === "1";

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error("PORT must be a valid TCP port.");
if (ADMIN_PASSWORD.length < 14) throw new Error("Set ADMIN_PASSWORD to a unique password with at least 14 characters.");
if (APP_SECRET.length < 32) throw new Error("Set APP_SECRET to at least 32 random characters.");
if (PII_KEY.length !== 32) throw new Error("Set PII_ENCRYPTION_KEY to a base64-encoded 32-byte key.");
if (Boolean(SUPABASE_URL) !== Boolean(SUPABASE_API_KEY)) {
  throw new Error("Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY), or leave them unset.");
}
if (SUPABASE_URL) {
  try {
    const url = new URL(SUPABASE_URL);
    if (!["https:", "http:"].includes(url.protocol) || (process.env.NODE_ENV === "production" && url.protocol !== "https:")) throw new Error();
  } catch {
    throw new Error("SUPABASE_URL must be a valid HTTPS URL in production.");
  }
}

const databaseDirectory = path.dirname(DATABASE_PATH);
await mkdir(databaseDirectory, { recursive: true, mode: 0o700 });
if ((await stat(databaseDirectory)).mode & 0o077) {
  throw new Error(`Database directory must be private (chmod 700): ${databaseDirectory}`);
}
const database = new DatabaseSync(DATABASE_PATH);
database.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY,
    buyer_name TEXT NOT NULL,
    network TEXT NOT NULL,
    wallet_address TEXT NOT NULL,
    rate_paise INTEGER NOT NULL,
    min_micro INTEGER NOT NULL,
    max_micro INTEGER NOT NULL,
    available_micro INTEGER NOT NULL,
    methods_json TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    offer_id INTEGER NOT NULL REFERENCES offers(id),
    buyer_name TEXT NOT NULL,
    network TEXT NOT NULL,
    wallet_address TEXT NOT NULL,
    amount_micro INTEGER NOT NULL,
    rate_paise INTEGER NOT NULL,
    payout_paise INTEGER NOT NULL,
    method TEXT NOT NULL,
    payout_details_enc TEXT NOT NULL,
    status TEXT NOT NULL,
    tx_hash TEXT,
    admin_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY,
    order_id TEXT NOT NULL,
    action TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS orders_tx_hash_unique ON orders(tx_hash) WHERE tx_hash IS NOT NULL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    supabase_id TEXT UNIQUE,
    verified_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_ads (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
    network TEXT NOT NULL,
    wallet_address TEXT,
    margin_pct REAL NOT NULL,
    min_micro INTEGER NOT NULL,
    max_micro INTEGER NOT NULL,
    available_micro INTEGER NOT NULL,
    methods_json TEXT NOT NULL,
    payout_details_enc TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS user_ads_market_idx ON user_ads(active, side, created_at DESC);
  CREATE INDEX IF NOT EXISTS user_ads_owner_idx ON user_ads(user_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS user_orders (
    id TEXT PRIMARY KEY,
    ad_id INTEGER NOT NULL REFERENCES user_ads(id),
    intent TEXT NOT NULL CHECK (intent IN ('buy', 'sell')),
    buyer_user_id INTEGER NOT NULL REFERENCES users(id),
    seller_user_id INTEGER NOT NULL REFERENCES users(id),
    amount_micro INTEGER NOT NULL,
    rate_paise INTEGER NOT NULL,
    payout_paise INTEGER NOT NULL,
    method TEXT NOT NULL,
    network TEXT NOT NULL,
    crypto_recipient_wallet TEXT NOT NULL,
    payout_details_enc TEXT NOT NULL,
    status TEXT NOT NULL,
    tx_hash TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS user_orders_created_idx ON user_orders(created_at DESC);
  CREATE INDEX IF NOT EXISTS user_orders_participants_idx ON user_orders(buyer_user_id, seller_user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS user_orders_tx_hash_unique ON user_orders(tx_hash) WHERE tx_hash IS NOT NULL;
`);
const userColumns = new Set(database.prepare("PRAGMA table_info(users)").all().map((column) => column.name));
if (userColumns.has("password_salt")) {
  database.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE users_supabase (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      supabase_id TEXT UNIQUE,
      verified_at TEXT,
      created_at TEXT NOT NULL
    );
    INSERT INTO users_supabase (id, email, display_name, verified_at, created_at)
      SELECT id, email, display_name, verified_at, created_at FROM users;
    DROP TABLE users;
    ALTER TABLE users_supabase RENAME TO users;
    PRAGMA foreign_keys = ON;
  `);
} else if (!userColumns.has("supabase_id")) {
  database.exec("ALTER TABLE users ADD COLUMN supabase_id TEXT");
}
database.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_supabase_id_unique ON users(supabase_id) WHERE supabase_id IS NOT NULL");
await chmod(DATABASE_PATH, 0o600);

const adminPasswordHash = scryptSync(ADMIN_PASSWORD, APP_SECRET, 64);
const statements = {
  activeOffers: database.prepare("SELECT * FROM offers WHERE active = 1 ORDER BY rate_paise DESC"),
  allOffers: database.prepare("SELECT * FROM offers ORDER BY created_at DESC"),
  offerById: database.prepare("SELECT * FROM offers WHERE id = ?"),
  orderByTxHash: database.prepare("SELECT id FROM orders WHERE tx_hash = ?"),
  orders: database.prepare(`
    SELECT orders.*
    FROM orders
    ORDER BY orders.created_at DESC LIMIT 200
  `),
  orderById: database.prepare(`
    SELECT orders.* FROM orders WHERE orders.id = ?
  `),
};
function now() {
  return new Date().toISOString();
}

function jsonResponse(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  response.end(JSON.stringify(body));
}

function fail(response, status, message) {
  jsonResponse(response, status, { error: message });
}

async function supabaseAuth(endpoint, { method = "GET", body, accessToken } = {}) {
  if (!SUPABASE_URL || !SUPABASE_API_KEY) {
    throw Object.assign(new Error("Supabase authentication is not configured. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY."), { status: 503 });
  }
  const headers = {
    apikey: SUPABASE_API_KEY,
    Accept: "application/json",
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    ...(body ? { "Content-Type": "application/json" } : {}),
  };
  let result;
  try {
    result = await fetch(`${SUPABASE_URL}/auth/v1/${endpoint}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw Object.assign(new Error(`Supabase request failed: ${error.message}`), { status: 502 });
  }
  const payload = await result.json().catch(() => ({}));
  if (!result.ok) {
    const message = payload.msg ?? payload.message ?? payload.error_description ?? payload.error ?? "Supabase authentication request failed.";
    const status = result.status === 400 || result.status === 422 ? 400 : result.status === 401 ? 401 : result.status >= 500 ? 502 : 400;
    throw Object.assign(new Error(String(message)), { status });
  }
  return payload;
}

function validationError(message) {
  return Object.assign(new Error(message), { status: 400 });
}

async function readJson(request) {
  const contentType = request.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    const error = new Error("Send a JSON request body.");
    error.status = 415;
    throw error;
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || Array.isArray(data) || typeof data !== "object") throw new Error();
    return data;
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function parseMicro(value, label) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,8}(?:\.\d{1,6})?$/.test(text)) throw validationError(`${label} must be a positive USDT amount with up to 6 decimal places.`);
  const [whole, fraction = ""] = text.split(".");
  const micro = Number(whole) * MICRO_USDT + Number(fraction.padEnd(6, "0"));
  if (!Number.isSafeInteger(micro) || micro < 1) throw validationError(`${label} must be greater than zero.`);
  return micro;
}

function formatMicro(value) {
  return (value / MICRO_USDT).toFixed(6).replace(/\.?0+$/, "");
}

function payoutInPaise(amountMicro, ratePaise) {
  const payout = (BigInt(amountMicro) * BigInt(ratePaise) + BigInt(MICRO_USDT / 2)) / BigInt(MICRO_USDT);
  if (payout > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("This order amount is too large to calculate safely.");
  return Number(payout);
}

function formatOffer(row) {
  return {
    id: row.id,
    buyerName: row.buyer_name,
    network: row.network,
    walletAddress: row.wallet_address,
    rateInr: row.rate_paise / 100,
    minUsdt: formatMicro(row.min_micro),
    maxUsdt: formatMicro(row.max_micro),
    availableUsdt: formatMicro(row.available_micro),
    methods: JSON.parse(row.methods_json),
    active: Boolean(row.active),
  };
}

function encryptJson(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", PII_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function decryptJson(value) {
  const payload = Buffer.from(value, "base64");
  if (payload.length < 29) throw new Error("Stored payout details are invalid.");
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const ciphertext = payload.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", PII_KEY, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8"));
}

function cookieMap(request) {
  return Object.fromEntries((request.headers.cookie ?? "").split(";").map((part) => {
    const separator = part.indexOf("=");
    if (separator < 0) return ["", ""];
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
  }));
}

function issueSession(response) {
  for (const [sessionId, session] of sessions) {
    if (session.expiresAt <= Date.now()) sessions.delete(sessionId);
  }
  const id = randomBytes(32).toString("base64url");
  const csrf = randomBytes(24).toString("base64url");
  sessions.set(id, { csrf, expiresAt: Date.now() + SESSION_TTL_MS });
  const signature = createHmac("sha256", APP_SECRET).update(id).digest("base64url");
  const attributes = [`orbit_admin=${id}.${signature}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${SESSION_TTL_MS / 1000}`];
  if (secureCookie) attributes.push("Secure");
  response.setHeader("Set-Cookie", attributes.join("; "));
  return csrf;
}

function authenticatedSession(request, response, checkCsrf = false) {
  const value = cookieMap(request).orbit_admin;
  if (!value) {
    fail(response, 401, "Admin login required.");
    return null;
  }
  const [id, signature] = value.split(".");
  if (!id || !signature) {
    fail(response, 401, "Admin session is invalid.");
    return null;
  }
  const expected = createHmac("sha256", APP_SECRET).update(id).digest("base64url");
  const supplied = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) {
    fail(response, 401, "Admin session is invalid.");
    return null;
  }
  const session = sessions.get(id);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(id);
    fail(response, 401, "Admin session expired. Sign in again.");
    return null;
  }
  if (checkCsrf && request.headers["x-csrf-token"] !== session.csrf) {
    fail(response, 403, "Session token is missing or invalid.");
    return null;
  }
  return { id, session };
}

function issueUserSession(response, userId, authPayload) {
  for (const [sessionId, session] of userSessions) {
    if (session.expiresAt <= Date.now()) userSessions.delete(sessionId);
  }
  const id = randomBytes(32).toString("base64url");
  const csrf = randomBytes(24).toString("base64url");
  userSessions.set(id, {
    userId,
    csrf,
    expiresAt: Date.now() + USER_SESSION_TTL_MS,
    accessToken: authPayload.access_token,
    refreshToken: authPayload.refresh_token,
    supabaseExpiresAt: Date.now() + Number(authPayload.expires_in ?? 3600) * 1000,
  });
  const signature = createHmac("sha256", APP_SECRET).update(`user:${id}`).digest("base64url");
  const attributes = [`orbit_user=${id}.${signature}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${USER_SESSION_TTL_MS / 1000}`];
  if (secureCookie) attributes.push("Secure");
  response.setHeader("Set-Cookie", attributes.join("; "));
  return csrf;
}

function syncSupabaseProfile(authUser) {
  const supabaseId = String(authUser.id ?? "");
  const email = String(authUser.email ?? "").trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(supabaseId) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    throw Object.assign(new Error("Supabase returned an invalid user profile."), { status: 502 });
  }
  const metadataName = String(authUser.user_metadata?.display_name ?? "").trim();
  const displayName = (metadataName || email.split("@")[0]).slice(0, 32);
  const verifiedAt = authUser.email_confirmed_at ?? authUser.confirmed_at ?? null;
  const bySupabaseId = database.prepare("SELECT id FROM users WHERE supabase_id = ?").get(supabaseId);
  const byEmail = bySupabaseId ? null : database.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (bySupabaseId) {
    database.prepare("UPDATE users SET email = ?, display_name = ?, verified_at = ? WHERE id = ?")
      .run(email, displayName, verifiedAt, bySupabaseId.id);
  } else if (byEmail) {
    database.prepare("UPDATE users SET supabase_id = ?, email = ?, display_name = ?, verified_at = ? WHERE id = ?")
      .run(supabaseId, email, displayName, verifiedAt, byEmail.id);
  } else {
    database.prepare("INSERT INTO users (supabase_id, email, display_name, verified_at, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(supabaseId, email, displayName, verifiedAt, now());
  }
  return database.prepare("SELECT id, supabase_id, email, display_name, verified_at FROM users WHERE supabase_id = ?")
    .get(supabaseId);
}

async function authenticatedUser(request, response, checkCsrf = false) {
  const value = cookieMap(request).orbit_user;
  if (!value) {
    fail(response, 401, "Sign in to continue.");
    return null;
  }
  const [id, signature] = value.split(".");
  if (!id || !signature) {
    fail(response, 401, "Your session is invalid. Sign in again.");
    return null;
  }
  const expected = createHmac("sha256", APP_SECRET).update(`user:${id}`).digest("base64url");
  const supplied = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (supplied.length !== expectedBytes.length || !timingSafeEqual(supplied, expectedBytes)) {
    fail(response, 401, "Your session is invalid. Sign in again.");
    return null;
  }
  const session = userSessions.get(id);
  if (!session || session.expiresAt < Date.now()) {
    userSessions.delete(id);
    fail(response, 401, "Your session expired. Sign in again.");
    return null;
  }
  if (checkCsrf && request.headers["x-csrf-token"] !== session.csrf) {
    fail(response, 403, "Session token is missing or invalid.");
    return null;
  }
  try {
    if (session.supabaseExpiresAt <= Date.now() + 60_000) {
      const refreshed = await supabaseAuth("token?grant_type=refresh_token", {
        method: "POST",
        body: { refresh_token: session.refreshToken },
      });
      session.accessToken = refreshed.access_token;
      session.refreshToken = refreshed.refresh_token;
      session.supabaseExpiresAt = Date.now() + Number(refreshed.expires_in ?? 3600) * 1000;
    }
    const authUser = await supabaseAuth("user", { accessToken: session.accessToken });
    const user = syncSupabaseProfile(authUser);
    if (!user.verified_at) {
      fail(response, 403, "Verify your email address before continuing.");
      return null;
    }
    return { id, session, user };
  } catch (error) {
    if (error.status === 401) {
      userSessions.delete(id);
      fail(response, 401, "Your Supabase session expired. Sign in again.");
      return null;
    }
    fail(response, error.status ?? 502, error.message);
    return null;
  }
}

function sessionCookie(name) {
  const attributes = [`${name}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0"];
  if (secureCookie) attributes.push("Secure");
  return attributes.join("; ");
}

function rateLimit(store, key, limit, windowMs) {
  const attempts = store.get(key) ?? { count: 0, resetAt: Date.now() + windowMs };
  if (attempts.resetAt < Date.now()) {
    attempts.count = 0;
    attempts.resetAt = Date.now() + windowMs;
  }
  if (attempts.count >= limit) return Math.ceil((attempts.resetAt - Date.now()) / 1000);
  attempts.count += 1;
  store.set(key, attempts);
  return 0;
}

function getClientKey(request) {
  if (trustProxy) {
    const forwardedFor = request.headers["x-forwarded-for"];
    if (typeof forwardedFor === "string" && forwardedFor.trim()) return forwardedFor.split(",")[0].trim();
  }
  return request.socket.remoteAddress ?? "unknown";
}

function validateWallet(network, address) {
  if (network === "TRC20") return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address);
  if (network === "ERC20" || network === "BEP20") return /^0x[a-fA-F0-9]{40}$/.test(address);
  return false;
}

function validateOfferInput(body) {
  const buyerName = String(body.buyerName ?? "").trim();
  const network = String(body.network ?? "");
  const walletAddress = String(body.walletAddress ?? "").trim();
  const methods = Array.isArray(body.methods) ? [...new Set(body.methods)] : [];
  const rate = Number(body.rateInr);
  if (buyerName.length < 2 || buyerName.length > 60) throw validationError("Buyer name must be 2–60 characters.");
  if (!["TRC20", "ERC20", "BEP20"].includes(network)) throw validationError("Choose a supported USDT network.");
  if (!validateWallet(network, walletAddress)) throw validationError(`Wallet address does not match ${network}.`);
  if (!Number.isFinite(rate) || rate < 0.01 || rate > 100_000) throw validationError("Enter a valid INR per USDT rate (maximum 100,000).");
  if (!methods.length || methods.some((method) => !["UPI", "Bank Transfer"].includes(method))) {
    throw validationError("Choose UPI, Bank Transfer, or both as accepted payment methods.");
  }
  const minMicro = parseMicro(body.minUsdt, "Minimum amount");
  const maxMicro = parseMicro(body.maxUsdt, "Maximum amount");
  const availableMicro = parseMicro(body.availableUsdt, "Available amount");
  if (minMicro > maxMicro || maxMicro > availableMicro || maxMicro > MAX_ORDER_MICRO) {
    throw validationError("Set minimum ≤ maximum ≤ available amount; maximum order size is 1,000,000 USDT.");
  }
  return {
    buyerName,
    network,
    walletAddress,
    ratePaise: Math.round(rate * 100),
    minMicro,
    maxMicro,
    availableMicro,
    methods,
  };
}

function payoutDetails(body, method) {
  const details = body.payoutDetails ?? {};
  if (method === "UPI") {
    const vpa = String(details.vpa ?? "").trim();
    if (!/^[\w.-]{2,100}@[A-Za-z0-9.-]{2,64}$/.test(vpa)) throw validationError("Enter a valid UPI ID for receiving the payout.");
    return { type: "UPI", vpa };
  }
  const accountHolder = String(details.accountHolder ?? "").trim();
  const accountNumber = String(details.accountNumber ?? "").replace(/\s/g, "");
  const ifsc = String(details.ifsc ?? "").trim().toUpperCase();
  if (accountHolder.length < 2 || accountHolder.length > 80) throw validationError("Enter the bank account holder name.");
  if (!/^\d{8,20}$/.test(accountNumber)) throw validationError("Enter a valid bank account number.");
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw validationError("Enter a valid IFSC code.");
  return { type: "Bank Transfer", accountHolder, accountNumber, ifsc };
}

function payoutDetailsForMethods(input, methods) {
  const details = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const result = {};
  for (const method of methods) {
    const raw = details[method === "UPI" ? "upi" : "bank"] ?? details;
    result[method] = payoutDetails({ payoutDetails: raw }, method);
  }
  return result;
}

function validateUserAd(body) {
  const side = String(body.side ?? "");
  const network = String(body.network ?? "");
  const methods = Array.isArray(body.methods) ? [...new Set(body.methods)] : [];
  const marginPct = Number(body.marginPct);
  if (!["buy", "sell"].includes(side)) throw validationError("Choose whether you want to buy or sell USDT.");
  if (!["TRC20", "ERC20", "BEP20"].includes(network)) throw validationError("Choose a supported USDT network.");
  if (!Number.isFinite(marginPct) || marginPct <= -100) throw validationError("The live-price margin must be a finite value greater than -100%.");
  if (!methods.length || methods.some((method) => !["UPI", "Bank Transfer"].includes(method))) {
    throw validationError("Choose UPI, Bank Transfer, or both as accepted payment methods.");
  }
  const minMicro = parseMicro(body.minUsdt, "Minimum amount");
  const maxMicro = parseMicro(body.maxUsdt, "Maximum amount");
  const availableMicro = parseMicro(body.availableUsdt, "Available amount");
  if (minMicro > maxMicro || maxMicro > availableMicro || maxMicro > MAX_ORDER_MICRO) {
    throw validationError("Set minimum ≤ maximum ≤ available amount; maximum order size is 1,000,000 USDT.");
  }
  if (side === "buy") {
    const walletAddress = String(body.walletAddress ?? "").trim();
    if (!validateWallet(network, walletAddress)) throw validationError(`Wallet address does not match ${network}.`);
    return { side, network, walletAddress, marginPct, minMicro, maxMicro, availableMicro, methods, payoutDetailsEnc: null };
  }
  const payoutDetailsValue = payoutDetailsForMethods(body.payoutDetails, methods);
  return {
    side, network, walletAddress: null, marginPct, minMicro, maxMicro, availableMicro, methods,
    payoutDetailsEnc: encryptJson(payoutDetailsValue),
  };
}

function orderResponse(row) {
  return {
    id: row.id,
    buyerName: row.buyer_name,
    network: row.network,
    walletAddress: row.wallet_address,
    amountUsdt: formatMicro(row.amount_micro),
    rateInr: row.rate_paise / 100,
    payoutInr: row.payout_paise / 100,
    method: row.method,
    status: row.status,
    txHash: row.tx_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sellerOrder(request, response, row) {
  const header = request.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !timingSafeEqual(Buffer.from(createHmac("sha256", APP_SECRET).update(token).digest("hex")), Buffer.from(row.token_hash))) {
    fail(response, 404, "Order not found or access token is invalid.");
    return false;
  }
  return true;
}

async function loadPriceData(allowStale = true) {
  if (priceCache.data && Date.now() - priceCache.fetchedAt < 60_000) return { ...priceCache.data, stale: false };
  const apiUrl = `${PRICE_API_URL}?ids=tether&vs_currencies=${PRICE_CURRENCIES.join(",")}`;
  try {
    const apiResponse = await fetch(apiUrl, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!apiResponse.ok) throw new Error(`CoinGecko returned HTTP ${apiResponse.status}.`);
    const payload = await apiResponse.json();
    const prices = {};
    for (const currency of PRICE_CURRENCIES) {
      const value = payload?.tether?.[currency];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`CoinGecko did not return a valid ${currency.toUpperCase()} price.`);
      prices[currency.toUpperCase()] = value;
    }
    priceCache.data = { source: "CoinGecko", prices, fetchedAt: now() };
    priceCache.fetchedAt = Date.now();
    return { ...priceCache.data, stale: false };
  } catch (error) {
    if (allowStale && priceCache.data) return { ...priceCache.data, stale: true, warning: `Live price refresh failed: ${error.message}` };
    throw Object.assign(new Error(`Live USDT price unavailable: ${error.message}`), { status: 502 });
  }
}

async function livePrice(response, url) {
  const requested = (url.searchParams.get("currencies") ?? "inr").toLowerCase().split(",");
  if (!requested.length || requested.some((currency) => !PRICE_CURRENCIES.includes(currency))) {
    fail(response, 400, "Supported currencies: INR, USD, EUR.");
    return;
  }
  try {
    jsonResponse(response, 200, await loadPriceData(true));
  } catch (error) {
    fail(response, error.status ?? 502, error.message);
  }
}

async function liveSpotInr() {
  const prices = await loadPriceData(false);
  return prices.prices.INR;
}

function userInfo(user) {
  return { id: user.id, email: user.email, displayName: user.display_name, verified: Boolean(user.verified_at) };
}

function supabaseConfigurationError() {
  if (!SUPABASE_URL || !SUPABASE_API_KEY || !process.env.PUBLIC_BASE_URL) {
    return "Supabase authentication is not configured. Set SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, and PUBLIC_BASE_URL.";
  }
  try {
    const base = new URL(process.env.PUBLIC_BASE_URL);
    if (!["http:", "https:"].includes(base.protocol) || base.username || base.password) throw new Error();
    if (process.env.NODE_ENV === "production" && base.protocol !== "https:") throw new Error();
  } catch {
    return "PUBLIC_BASE_URL must be a valid HTTPS URL in production.";
  }
  return "";
}

function formatUserAd(row, spotInr, includePrivate = false) {
  let rateInr = null;
  if (Number.isFinite(spotInr) && spotInr > 0) {
    const ratePaise = Math.round(spotInr * (1 + row.margin_pct / 100) * 100);
    if (!Number.isSafeInteger(ratePaise) || ratePaise < 1) throw validationError("This ad's live-price margin results in an invalid INR rate.");
    rateInr = ratePaise / 100;
  }
  return {
    id: row.id,
    ownerId: row.user_id,
    displayName: row.display_name,
    side: row.side,
    network: row.network,
    marginPct: row.margin_pct,
    rateInr,
    minUsdt: formatMicro(row.min_micro),
    maxUsdt: formatMicro(row.max_micro),
    availableUsdt: formatMicro(row.available_micro),
    methods: JSON.parse(row.methods_json),
    active: Boolean(row.active),
    createdAt: row.created_at,
    ...(includePrivate ? {
      walletAddress: row.wallet_address,
      payoutDetails: row.payout_details_enc ? decryptJson(row.payout_details_enc) : null,
    } : {}),
  };
}

function formatUserOrder(row, userId) {
  const isBuyer = row.buyer_user_id === userId;
  return {
    id: row.id,
    intent: row.intent,
    isBuyer,
    counterpartyName: isBuyer ? row.seller_name : row.buyer_name,
    amountUsdt: formatMicro(row.amount_micro),
    rateInr: row.rate_paise / 100,
    payoutInr: row.payout_paise / 100,
    method: row.method,
    network: row.network,
    walletAddress: row.crypto_recipient_wallet,
    payoutDetails: decryptJson(row.payout_details_enc),
    status: row.status,
    txHash: row.tx_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function userOrderById(id) {
  return database.prepare(`
    SELECT o.*, buyer.display_name AS buyer_name, seller.display_name AS seller_name
    FROM user_orders o
    JOIN users buyer ON buyer.id = o.buyer_user_id
    JOIN users seller ON seller.id = o.seller_user_id
    WHERE o.id = ?
  `).get(id);
}

async function handleAuthApi(request, response, url) {
  const { pathname } = url;
  if (pathname === "/api/auth/register" && request.method === "POST") {
    const key = getClientKey(request);
    const retryAfter = rateLimit(registrationAttempts, key, 5, 15 * 60 * 1000);
    if (retryAfter) return jsonResponse(response, 429, { error: "Too many registration attempts. Try again later." }, { "Retry-After": String(retryAfter) });
    const configError = supabaseConfigurationError();
    if (configError) return fail(response, 503, configError);
    const body = await readJson(request);
    const email = String(body.email ?? "").trim().toLowerCase();
    const displayName = String(body.displayName ?? "").trim();
    const password = String(body.password ?? "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw validationError("Enter a valid email address.");
    if (displayName.length < 2 || displayName.length > 32) throw validationError("Display name must be 2–32 characters.");
    if (password.length < 12 || password.length > 128) throw validationError("Password must be 12–128 characters.");
    const verifyUrl = new URL("/verify", process.env.PUBLIC_BASE_URL);
    let result;
    try {
      result = await supabaseAuth(`signup?redirect_to=${encodeURIComponent(verifyUrl.href)}`, {
        method: "POST",
        body: { email, password, data: { display_name: displayName } },
      });
    } catch (error) {
      if (error.status === 400 && /already registered|already exists/i.test(error.message)) {
        return jsonResponse(response, 202, { message: "If this address can be registered, a verification link has been sent. Check your inbox." });
      }
      return fail(response, error.status ?? 502, error.message);
    }
    if (!result.user?.id) return fail(response, 502, "Supabase did not return a user profile.");
    const profile = syncSupabaseProfile(result.user);
    if (result.access_token && profile.verified_at) {
      const csrfToken = issueUserSession(response, profile.id, result);
      jsonResponse(response, 201, { user: userInfo(profile), csrfToken });
      return;
    }
    jsonResponse(response, 202, { message: "If this address can be registered, a verification link has been sent. Check your inbox." });
    return;
  }
  if (pathname === "/api/auth/login" && request.method === "POST") {
    const key = getClientKey(request);
    const retryAfter = rateLimit(userLoginAttempts, key, 8, 15 * 60 * 1000);
    if (retryAfter) return jsonResponse(response, 429, { error: "Too many sign-in attempts. Try again later." }, { "Retry-After": String(retryAfter) });
    const body = await readJson(request);
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || password.length > 128) return fail(response, 400, "Enter a valid email and password.");
    let result;
    try {
      result = await supabaseAuth("token?grant_type=password", {
        method: "POST",
        body: { email, password },
      });
    } catch (error) {
      if (error.status === 400 && /email not confirmed/i.test(error.message)) {
        return fail(response, 403, "Verify your email address before signing in.");
      }
      if (error.status === 400 || error.status === 401) return fail(response, 401, "Email or password is incorrect.");
      return fail(response, error.status ?? 502, error.message);
    }
    if (!result.user?.id || !result.access_token) return fail(response, 502, "Supabase did not return an authenticated user.");
    const profile = syncSupabaseProfile(result.user);
    if (!profile.verified_at) return fail(response, 403, "Verify your email address before signing in.");
    const csrfToken = issueUserSession(response, profile.id, result);
    jsonResponse(response, 200, { user: userInfo(profile), csrfToken });
    return;
  }
  if (pathname === "/api/auth/exchange" && request.method === "POST") {
    const body = await readJson(request);
    const accessToken = String(body.accessToken ?? "");
    const refreshToken = String(body.refreshToken ?? "");
    const expiresIn = Number(body.expiresIn);
    if (accessToken.length < 20 || accessToken.length > 4096 || refreshToken.length < 20 || refreshToken.length > 4096) {
      return fail(response, 400, "Supabase session is invalid. Open the verification link again.");
    }
    const authUser = await supabaseAuth("user", { accessToken });
    if (!(authUser.email_confirmed_at ?? authUser.confirmed_at)) {
      return fail(response, 403, "Verify your email address before continuing.");
    }
    const profile = syncSupabaseProfile(authUser);
    const csrfToken = issueUserSession(response, profile.id, {
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_in: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
    });
    jsonResponse(response, 200, { user: userInfo(profile), csrfToken, verified: true });
    return;
  }
  if (pathname === "/api/auth/recover" && request.method === "POST") {
    const configError = supabaseConfigurationError();
    if (configError) return fail(response, 503, configError);
    const body = await readJson(request);
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw validationError("Enter a valid email address.");
    const redirectTo = new URL("/verify", process.env.PUBLIC_BASE_URL);
    redirectTo.searchParams.set("mode", "recovery");
    try {
      await supabaseAuth(`recover?redirect_to=${encodeURIComponent(redirectTo.href)}`, {
        method: "POST",
        body: { email },
      });
    } catch (error) {
      return fail(response, error.status ?? 502, error.message);
    }
    jsonResponse(response, 200, { message: "If the address has an account, a password reset link has been sent." });
    return;
  }
  if (pathname === "/api/auth/me" && request.method === "GET") {
    const session = await authenticatedUser(request, response);
    if (session) jsonResponse(response, 200, { user: userInfo(session.user), csrfToken: session.session.csrf });
    return;
  }
  if (pathname === "/api/auth/logout" && request.method === "POST") {
    const session = await authenticatedUser(request, response, true);
    if (!session) return;
    userSessions.delete(session.id);
    try {
      await supabaseAuth("logout", { method: "POST", accessToken: session.session.accessToken });
    } catch (error) {
      if (error.status !== 401) {
        jsonResponse(response, error.status ?? 502, { error: `Local session cleared, but Supabase sign-out failed: ${error.message}` }, { "Set-Cookie": sessionCookie("orbit_user") });
        return;
      }
    }
    jsonResponse(response, 200, { authenticated: false }, { "Set-Cookie": sessionCookie("orbit_user") });
    return;
  }
  if (pathname === "/api/auth/password" && request.method === "PUT") {
    const session = await authenticatedUser(request, response, true);
    if (!session) return;
    const body = await readJson(request);
    const password = String(body.password ?? "");
    if (password.length < 12 || password.length > 128) throw validationError("Password must be 12–128 characters.");
    try {
      await supabaseAuth("user", {
        method: "PUT",
        accessToken: session.session.accessToken,
        body: { password },
      });
    } catch (error) {
      return fail(response, error.status ?? 502, error.message);
    }
    jsonResponse(response, 200, { message: "Password updated." });
    return;
  }
  fail(response, 404, "Authentication endpoint not found.");
}

async function handleMarketApi(request, response, url) {
  if (request.method !== "GET" || url.pathname !== "/api/market") return false;
  const intent = url.searchParams.get("intent") ?? "buy";
  if (!["buy", "sell"].includes(intent)) {
    fail(response, 400, "Choose buy or sell intent.");
    return true;
  }
  try {
    const spotInr = await liveSpotInr();
    const adSide = intent === "buy" ? "sell" : "buy";
    const network = url.searchParams.get("network");
    const rows = database.prepare(`
      SELECT a.*, u.display_name
      FROM user_ads a JOIN users u ON u.id = a.user_id
      WHERE a.active = 1 AND a.available_micro > 0 AND a.side = ?
      ORDER BY a.created_at DESC
    `).all(adSide);
    const ads = rows
      .filter((row) => !network || row.network === network)
      .map((row) => formatUserAd(row, spotInr))
      .sort((a, b) => intent === "buy" ? a.rateInr - b.rateInr : b.rateInr - a.rateInr);
    jsonResponse(response, 200, { intent, spotInr, source: "CoinGecko", ads });
  } catch (error) {
    fail(response, error.status ?? 502, error.message);
  }
  return true;
}

async function handleUserApi(request, response, url) {
  const { pathname } = url;
  const auth = await authenticatedUser(request, response, request.method !== "GET");
  if (!auth) return;
  if (pathname === "/api/user/ads" && request.method === "GET") {
    const spot = priceCache.data?.prices.INR ?? null;
    const rows = database.prepare(`
      SELECT a.*, u.display_name FROM user_ads a
      JOIN users u ON u.id = a.user_id WHERE a.user_id = ? ORDER BY a.created_at DESC
    `).all(auth.user.id);
    jsonResponse(response, 200, { ads: rows.map((row) => formatUserAd(row, spot, true)) });
    return;
  }
  if (pathname === "/api/user/ads" && request.method === "POST") {
    const retryAfter = rateLimit(adAttempts, getClientKey(request), 30, 10 * 60 * 1000);
    if (retryAfter) return jsonResponse(response, 429, { error: "Too many ad changes. Try again later." }, { "Retry-After": String(retryAfter) });
    const spot = await liveSpotInr();
    const ad = validateUserAd(await readJson(request));
    const ratePaise = Math.round(spot * (1 + ad.marginPct / 100) * 100);
    if (!Number.isSafeInteger(ratePaise) || ratePaise < 1) throw validationError("This margin currently results in an invalid INR price.");
    const timestamp = now();
    const result = database.prepare(`
      INSERT INTO user_ads (user_id, side, network, wallet_address, margin_pct, min_micro, max_micro, available_micro, methods_json, payout_details_enc, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(auth.user.id, ad.side, ad.network, ad.walletAddress, ad.marginPct, ad.minMicro, ad.maxMicro, ad.availableMicro, JSON.stringify(ad.methods), ad.payoutDetailsEnc, timestamp, timestamp);
    const row = database.prepare("SELECT a.*, u.display_name FROM user_ads a JOIN users u ON u.id = a.user_id WHERE a.id = ?").get(Number(result.lastInsertRowid));
    jsonResponse(response, 201, { ad: formatUserAd(row, spot, true) });
    return;
  }
  const adMatch = pathname.match(/^\/api\/user\/ads\/(\d+)$/);
  if (adMatch && ["PATCH", "DELETE"].includes(request.method)) {
    const retryAfter = rateLimit(adAttempts, getClientKey(request), 30, 10 * 60 * 1000);
    if (retryAfter) return jsonResponse(response, 429, { error: "Too many ad changes. Try again later." }, { "Retry-After": String(retryAfter) });
    const adId = Number(adMatch[1]);
    const existing = database.prepare("SELECT * FROM user_ads WHERE id = ? AND user_id = ?").get(adId, auth.user.id);
    if (!existing) return fail(response, 404, "Ad not found.");
    if (request.method === "DELETE") {
      database.prepare("UPDATE user_ads SET active = 0, updated_at = ? WHERE id = ?").run(now(), adId);
      jsonResponse(response, 200, { deactivated: true });
      return;
    }
    const spot = await liveSpotInr();
    const ad = validateUserAd(await readJson(request));
    const ratePaise = Math.round(spot * (1 + ad.marginPct / 100) * 100);
    if (!Number.isSafeInteger(ratePaise) || ratePaise < 1) throw validationError("This margin currently results in an invalid INR price.");
    database.prepare(`
      UPDATE user_ads SET side = ?, network = ?, wallet_address = ?, margin_pct = ?, min_micro = ?, max_micro = ?,
        available_micro = ?, methods_json = ?, payout_details_enc = ?, active = 1, updated_at = ? WHERE id = ? AND user_id = ?
    `).run(ad.side, ad.network, ad.walletAddress, ad.marginPct, ad.minMicro, ad.maxMicro, ad.availableMicro, JSON.stringify(ad.methods), ad.payoutDetailsEnc, now(), adId, auth.user.id);
    const row = database.prepare("SELECT a.*, u.display_name FROM user_ads a JOIN users u ON u.id = a.user_id WHERE a.id = ?").get(adId);
    jsonResponse(response, 200, { ad: formatUserAd(row, spot, true) });
    return;
  }
  if (pathname === "/api/user/orders" && request.method === "GET") {
    const rows = database.prepare(`
      SELECT o.*, buyer.display_name AS buyer_name, seller.display_name AS seller_name
      FROM user_orders o
      JOIN users buyer ON buyer.id = o.buyer_user_id
      JOIN users seller ON seller.id = o.seller_user_id
      WHERE o.buyer_user_id = ? OR o.seller_user_id = ?
      ORDER BY o.created_at DESC LIMIT 100
    `).all(auth.user.id, auth.user.id);
    jsonResponse(response, 200, { orders: rows.map((row) => formatUserOrder(row, auth.user.id)) });
    return;
  }
  if (pathname === "/api/user/orders" && request.method === "POST") {
    const retryAfter = rateLimit(orderAttempts, getClientKey(request), 10, 10 * 60 * 1000);
    if (retryAfter) return jsonResponse(response, 429, { error: "Too many orders. Try again later." }, { "Retry-After": String(retryAfter) });
    const body = await readJson(request);
    const intent = String(body.intent ?? "");
    const adId = Number(body.adId);
    const method = String(body.method ?? "");
    if (!["buy", "sell"].includes(intent)) throw validationError("Choose buy or sell intent.");
    const ad = database.prepare("SELECT * FROM user_ads WHERE id = ? AND active = 1").get(adId);
    if (!ad || ad.available_micro < 1) return fail(response, 404, "This ad is no longer available.");
    if (ad.user_id === auth.user.id) return fail(response, 400, "You cannot create an order from your own ad.");
    if (ad.side !== (intent === "buy" ? "sell" : "buy")) return fail(response, 400, "This ad does not match your selected trade direction.");
    const methods = JSON.parse(ad.methods_json);
    if (!methods.includes(method)) return fail(response, 400, "Choose a payment method accepted by this ad.");
    const amountMicro = parseMicro(body.amountUsdt, "USDT amount");
    if (amountMicro < ad.min_micro || amountMicro > ad.max_micro || amountMicro > ad.available_micro) {
      return fail(response, 400, "Amount is outside this ad's limits or available balance.");
    }
    const spot = await liveSpotInr();
    const ratePaise = Math.round(spot * (1 + ad.margin_pct / 100) * 100);
    if (!Number.isSafeInteger(ratePaise) || ratePaise < 1) return fail(response, 409, "This ad's live price is invalid. Ask its owner to update the margin.");
    let buyerUserId;
    let sellerUserId;
    let walletAddress;
    let payout;
    if (intent === "buy") {
      buyerUserId = auth.user.id;
      sellerUserId = ad.user_id;
      walletAddress = String(body.walletAddress ?? "").trim();
      if (!validateWallet(ad.network, walletAddress)) throw validationError(`Enter a valid ${ad.network} address where you will receive USDT.`);
      payout = decryptJson(ad.payout_details_enc)[method];
    } else {
      buyerUserId = ad.user_id;
      sellerUserId = auth.user.id;
      walletAddress = ad.wallet_address;
      payout = payoutDetails(body, method);
    }
    const orderId = randomBytes(16).toString("hex");
    const payoutPaise = payoutInPaise(amountMicro, ratePaise);
    const initialStatus = intent === "buy" ? "awaiting_fiat" : "awaiting_crypto";
    database.exec("BEGIN IMMEDIATE");
    try {
      const freshAd = database.prepare("SELECT active, available_micro FROM user_ads WHERE id = ?").get(adId);
      if (!freshAd?.active || freshAd.available_micro < amountMicro) throw Object.assign(new Error("This ad no longer has enough USDT available."), { status: 409 });
      database.prepare(`
        INSERT INTO user_orders (id, ad_id, intent, buyer_user_id, seller_user_id, amount_micro, rate_paise, payout_paise, method, network, crypto_recipient_wallet, payout_details_enc, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(orderId, adId, intent, buyerUserId, sellerUserId, amountMicro, ratePaise, payoutPaise, method, ad.network, walletAddress, encryptJson(payout), initialStatus, now(), now());
      database.prepare("UPDATE user_ads SET available_micro = available_micro - ?, updated_at = ? WHERE id = ?")
        .run(amountMicro, now(), adId);
      database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, 'p2p-order:created', ?)")
        .run(orderId, now());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      return fail(response, error.status ?? 409, error.message);
    }
    const created = userOrderById(orderId);
    jsonResponse(response, 201, {
      order: formatUserOrder(created, auth.user.id),
      disclosure: "Payments are transferred directly between users. Orbit P2P does not hold USDT or INR and cannot reverse or verify transfers.",
    });
    return;
  }
  const orderMatch = pathname.match(/^\/api\/user\/orders\/([0-9a-f]+)(?:\/action)?$/i);
  if (orderMatch && request.method === "GET" && !pathname.endsWith("/action")) {
    const row = userOrderById(orderMatch[1]);
    if (!row || (row.buyer_user_id !== auth.user.id && row.seller_user_id !== auth.user.id)) return fail(response, 404, "Order not found.");
    jsonResponse(response, 200, { order: formatUserOrder(row, auth.user.id) });
    return;
  }
  if (orderMatch && pathname.endsWith("/action") && request.method === "POST") {
    const row = userOrderById(orderMatch[1]);
    if (!row || (row.buyer_user_id !== auth.user.id && row.seller_user_id !== auth.user.id)) return fail(response, 404, "Order not found.");
    const body = await readJson(request);
    const action = String(body.action ?? "");
    let nextStatus = "";
    let txHash = null;
    if (action === "fiat_paid" && auth.user.id === row.buyer_user_id && (
      (row.intent === "buy" && row.status === "awaiting_fiat") ||
      (row.intent === "sell" && row.status === "crypto_sent")
    )) {
      nextStatus = "fiat_paid";
    } else if (action === "crypto_sent" && auth.user.id === row.seller_user_id && (
      (row.intent === "sell" && row.status === "awaiting_crypto") ||
      (row.intent === "buy" && row.status === "fiat_paid")
    )) {
      txHash = String(body.txHash ?? "").trim().replace(/^0x/i, "").toLowerCase();
      if (!/^[a-fA-F0-9]{64}$/.test(txHash)) throw validationError("Enter a valid 64-character transaction hash.");
      nextStatus = "crypto_sent";
    } else if (action === "complete" && (
      (row.intent === "buy" && auth.user.id === row.buyer_user_id && row.status === "crypto_sent") ||
      (row.intent === "sell" && auth.user.id === row.seller_user_id && row.status === "fiat_paid")
    )) {
      nextStatus = "completed";
    } else if (action === "dispute" && ["awaiting_fiat", "awaiting_crypto", "fiat_paid", "crypto_sent"].includes(row.status)) {
      nextStatus = "disputed";
    } else if (action === "cancel" && (
      (row.intent === "buy" && auth.user.id === row.buyer_user_id && row.status === "awaiting_fiat") ||
      (row.intent === "sell" && auth.user.id === row.seller_user_id && row.status === "awaiting_crypto")
    )) {
      nextStatus = "cancelled";
    }
    if (!nextStatus) return fail(response, 409, `This action is not allowed while the order is ${row.status}.`);
    database.exec("BEGIN IMMEDIATE");
    try {
      const updated = database.prepare("UPDATE user_orders SET status = ?, tx_hash = COALESCE(?, tx_hash), updated_at = ? WHERE id = ? AND status = ?")
        .run(nextStatus, txHash, now(), row.id, row.status);
      if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
      if (nextStatus === "cancelled") {
        database.prepare("UPDATE user_ads SET available_micro = available_micro + ?, updated_at = ? WHERE id = ?")
          .run(row.amount_micro, now(), row.ad_id);
      }
      database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, ?, ?)")
        .run(row.id, `p2p-order:${row.status}->${nextStatus}`, now());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      if (error.status === 409) return fail(response, 409, error.message);
      if (error.errcode === 2067 || /unique constraint/i.test(error.message)) return fail(response, 409, "That transaction hash is already linked to an order.");
      throw error;
    }
    jsonResponse(response, 200, { order: formatUserOrder(userOrderById(row.id), auth.user.id) });
    return;
  }
  fail(response, 404, "User endpoint not found.");
}

async function handleApi(request, response, url) {
  const { pathname } = url;
  if (pathname.startsWith("/api/auth/")) {
    await handleAuthApi(request, response, url);
    return;
  }
  if (request.method === "GET" && pathname === "/api/price") {
    await livePrice(response, url);
    return;
  }
  if (await handleMarketApi(request, response, url)) return;
  if (pathname.startsWith("/api/user/")) {
    await handleUserApi(request, response, url);
    return;
  }
  if (request.method === "GET" && pathname === "/api/offers") {
    jsonResponse(response, 200, { offers: statements.activeOffers.all().map(formatOffer) });
    return;
  }
  if (pathname === "/api/admin/login" && request.method === "POST") {
    const key = getClientKey(request);
    const attempts = loginAttempts.get(key) ?? { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
    if (attempts.resetAt < Date.now()) {
      attempts.count = 0;
      attempts.resetAt = Date.now() + 15 * 60 * 1000;
    }
    if (attempts.count >= 8) {
      jsonResponse(response, 429, { error: "Too many sign-in attempts. Try again in 15 minutes." }, { "Retry-After": String(Math.ceil((attempts.resetAt - Date.now()) / 1000)) });
      return;
    }
    const body = await readJson(request);
    const password = String(body.password ?? "");
    if (password.length > 512) {
      fail(response, 400, "Password is too long.");
      return;
    }
    const candidate = scryptSync(password, APP_SECRET, 64);
    if (candidate.length !== adminPasswordHash.length || !timingSafeEqual(candidate, adminPasswordHash)) {
      attempts.count += 1;
      loginAttempts.set(key, attempts);
      fail(response, 401, "Incorrect admin password.");
      return;
    }
    loginAttempts.delete(key);
    const csrfToken = issueSession(response);
    jsonResponse(response, 200, { authenticated: true, csrfToken });
    return;
  }
  if (pathname.startsWith("/api/admin/")) {
    const session = authenticatedSession(request, response, request.method !== "GET");
    if (!session) return;
    if (pathname === "/api/admin/session" && request.method === "GET") {
      jsonResponse(response, 200, { authenticated: true, csrfToken: session.session.csrf });
      return;
    }
    if (pathname === "/api/admin/user-ads" && request.method === "GET") {
      const rows = database.prepare(`
        SELECT a.*, u.display_name, u.email FROM user_ads a
        JOIN users u ON u.id = a.user_id ORDER BY a.created_at DESC LIMIT 300
      `).all();
      const spot = priceCache.data?.prices.INR ?? null;
      const ads = rows.map((row) => ({
        id: row.id,
        ownerId: row.user_id,
        ownerName: row.display_name,
        ownerEmail: row.email,
        side: row.side,
        network: row.network,
        marginPct: row.margin_pct,
        rateInr: spot === null ? null : Math.round(spot * (1 + row.margin_pct / 100) * 100) / 100,
        minUsdt: formatMicro(row.min_micro),
        maxUsdt: formatMicro(row.max_micro),
        availableUsdt: formatMicro(row.available_micro),
        methods: JSON.parse(row.methods_json),
        active: Boolean(row.active),
        createdAt: row.created_at,
      }));
      jsonResponse(response, 200, { ads });
      return;
    }
    const userAdMatch = pathname.match(/^\/api\/admin\/user-ads\/(\d+)$/);
    if (userAdMatch && request.method === "PATCH") {
      const ad = database.prepare("SELECT id FROM user_ads WHERE id = ?").get(Number(userAdMatch[1]));
      if (!ad) return fail(response, 404, "User ad not found.");
      const body = await readJson(request);
      if (body.active !== false) return fail(response, 400, "Only deactivation is supported from the operator console.");
      database.prepare("UPDATE user_ads SET active = 0, updated_at = ? WHERE id = ?").run(now(), ad.id);
      jsonResponse(response, 200, { deactivated: true });
      return;
    }
    if (pathname === "/api/admin/p2p-orders" && request.method === "GET") {
      const rows = database.prepare(`
        SELECT o.*, buyer.display_name AS buyer_name, buyer.email AS buyer_email,
          seller.display_name AS seller_name, seller.email AS seller_email
        FROM user_orders o
        JOIN users buyer ON buyer.id = o.buyer_user_id
        JOIN users seller ON seller.id = o.seller_user_id
        ORDER BY o.created_at DESC LIMIT 200
      `).all();
      const orders = rows.map((row) => ({
        ...formatUserOrder(row, row.buyer_user_id),
        buyerEmail: row.buyer_email,
        sellerEmail: row.seller_email,
        buyerName: row.buyer_name,
        sellerName: row.seller_name,
      }));
      jsonResponse(response, 200, { orders });
      return;
    }
    const p2pOrderMatch = pathname.match(/^\/api\/admin\/p2p-orders\/([0-9a-f]+)$/i);
    if (p2pOrderMatch && request.method === "PATCH") {
      const row = userOrderById(p2pOrderMatch[1]);
      if (!row) return fail(response, 404, "P2P order not found.");
      const body = await readJson(request);
      const nextStatus = String(body.status ?? "");
      const transitions = {
        awaiting_fiat: ["cancelled", "disputed"],
        awaiting_crypto: ["cancelled", "disputed"],
        fiat_paid: ["disputed", "completed"],
        crypto_sent: ["disputed", "completed"],
        disputed: ["completed"],
        completed: [],
        cancelled: [],
      };
      if (!transitions[row.status]?.includes(nextStatus)) return fail(response, 409, `Cannot change order from ${row.status} to ${nextStatus}.`);
      database.exec("BEGIN IMMEDIATE");
      try {
        const updated = database.prepare("UPDATE user_orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?")
          .run(nextStatus, now(), row.id, row.status);
        if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
        if (nextStatus === "cancelled") {
          database.prepare("UPDATE user_ads SET available_micro = available_micro + ?, updated_at = ? WHERE id = ?")
            .run(row.amount_micro, now(), row.ad_id);
        }
        database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, ?, ?)")
          .run(row.id, `operator:p2p-order:${row.status}->${nextStatus}`, now());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (error.status === 409) return fail(response, 409, error.message);
        throw error;
      }
      jsonResponse(response, 200, { order: formatUserOrder(userOrderById(row.id), row.buyer_user_id) });
      return;
    }
    if (pathname === "/api/admin/logout" && request.method === "POST") {
      sessions.delete(session.id);
      const attrs = ["orbit_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"];
      if (secureCookie) attrs[0] += "; Secure";
      jsonResponse(response, 200, { authenticated: false }, { "Set-Cookie": attrs[0] });
      return;
    }
    if (pathname === "/api/admin/offers" && request.method === "GET") {
      jsonResponse(response, 200, { offers: statements.allOffers.all().map(formatOffer) });
      return;
    }
    if (pathname === "/api/admin/offers" && request.method === "POST") {
      const offer = validateOfferInput(await readJson(request));
      const timestamp = now();
      const result = database.prepare(`
        INSERT INTO offers (buyer_name, network, wallet_address, rate_paise, min_micro, max_micro, available_micro, methods_json, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(offer.buyerName, offer.network, offer.walletAddress, offer.ratePaise, offer.minMicro, offer.maxMicro, offer.availableMicro, JSON.stringify(offer.methods), timestamp, timestamp);
      jsonResponse(response, 201, { offer: formatOffer(statements.offerById.get(Number(result.lastInsertRowid))) });
      return;
    }
    const offerMatch = pathname.match(/^\/api\/admin\/offers\/(\d+)$/);
    if (offerMatch && request.method === "PATCH") {
      const id = Number(offerMatch[1]);
      const existing = statements.offerById.get(id);
      if (!existing) return fail(response, 404, "Offer not found.");
      const body = await readJson(request);
      if (body.active === false) {
        database.prepare("UPDATE offers SET active = 0, updated_at = ? WHERE id = ?").run(now(), id);
      } else {
        const offer = validateOfferInput(body);
        database.prepare(`
          UPDATE offers SET buyer_name = ?, network = ?, wallet_address = ?, rate_paise = ?, min_micro = ?, max_micro = ?,
            available_micro = ?, methods_json = ?, active = 1, updated_at = ? WHERE id = ?
        `).run(offer.buyerName, offer.network, offer.walletAddress, offer.ratePaise, offer.minMicro, offer.maxMicro, offer.availableMicro, JSON.stringify(offer.methods), now(), id);
      }
      jsonResponse(response, 200, { offer: formatOffer(statements.offerById.get(id)) });
      return;
    }
    if (pathname === "/api/admin/orders" && request.method === "GET") {
      const orders = statements.orders.all().map((row) => ({
        ...orderResponse(row),
        payoutDetails: decryptJson(row.payout_details_enc),
        adminNote: row.admin_note,
      }));
      jsonResponse(response, 200, { orders });
      return;
    }
    const orderMatch = pathname.match(/^\/api\/admin\/orders\/([0-9a-f-]+)$/i);
    if (orderMatch && request.method === "PATCH") {
      const row = statements.orderById.get(orderMatch[1]);
      if (!row) return fail(response, 404, "Order not found.");
      const body = await readJson(request);
      const nextStatus = String(body.status ?? "");
      const allowed = {
        awaiting_crypto: ["cancelled"],
        crypto_sent: ["crypto_verified", "disputed"],
        crypto_verified: ["fiat_paid", "disputed"],
        fiat_paid: ["completed", "disputed"],
        disputed: ["crypto_verified", "fiat_paid", "completed"],
        completed: [],
        cancelled: [],
      };
      if (!allowed[row.status]?.includes(nextStatus)) return fail(response, 409, `Cannot change order from ${row.status} to ${nextStatus}.`);
      const note = String(body.adminNote ?? "").trim().slice(0, 500);
      database.exec("BEGIN IMMEDIATE");
      try {
        const updated = database.prepare("UPDATE orders SET status = ?, admin_note = ?, updated_at = ? WHERE id = ? AND status = ?")
          .run(nextStatus, note, now(), row.id, row.status);
        if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
        if (nextStatus === "cancelled") {
          database.prepare("UPDATE offers SET available_micro = available_micro + ?, updated_at = ? WHERE id = ?")
            .run(row.amount_micro, now(), row.offer_id);
        }
        database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, ?, ?)")
          .run(row.id, `status:${row.status}->${nextStatus}`, now());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (error.status === 409) return fail(response, 409, error.message);
        throw error;
      }
      jsonResponse(response, 200, { order: orderResponse(statements.orderById.get(row.id)) });
      return;
    }
    return fail(response, 404, "Admin endpoint not found.");
  }
  if (request.method === "POST" && pathname === "/api/orders") {
    const key = getClientKey(request);
    const orderCount = orderAttempts.get(key) ?? { count: 0, resetAt: Date.now() + 10 * 60 * 1000 };
    if (orderCount.resetAt < Date.now()) {
      orderCount.count = 0;
      orderCount.resetAt = Date.now() + 10 * 60 * 1000;
    }
    if (orderCount.count >= 10) {
      jsonResponse(response, 429, { error: "Too many orders from this connection. Try again later." }, { "Retry-After": String(Math.ceil((orderCount.resetAt - Date.now()) / 1000)) });
      return;
    }
    const body = await readJson(request);
    const offerId = Number(body.offerId);
    const offer = statements.offerById.get(offerId);
    if (!offer || !offer.active) return fail(response, 404, "This offer is no longer available.");
    const method = String(body.method ?? "");
    const allowedMethods = JSON.parse(offer.methods_json);
    if (!allowedMethods.includes(method)) return fail(response, 400, "That payment method is not available for this buyer.");
    let amountMicro;
    let payout;
    try {
      amountMicro = parseMicro(body.amountUsdt, "Sell amount");
      if (amountMicro < offer.min_micro || amountMicro > offer.max_micro) throw new Error("Sell amount is outside this buyer's limits.");
      payout = payoutDetails(body, method);
    } catch (error) {
      return fail(response, 400, error.message);
    }
    const orderId = randomBytes(16).toString("hex");
    const accessToken = randomBytes(32).toString("base64url");
    const tokenHash = createHmac("sha256", APP_SECRET).update(accessToken).digest("hex");
    const payoutPaise = payoutInPaise(amountMicro, offer.rate_paise);
    database.exec("BEGIN IMMEDIATE");
    try {
      const freshOffer = statements.offerById.get(offerId);
      if (!freshOffer?.active || freshOffer.available_micro < amountMicro) throw new Error("This offer no longer has enough USDT available.");
      database.prepare(`
        INSERT INTO orders (id, token_hash, offer_id, buyer_name, network, wallet_address, amount_micro, rate_paise, payout_paise, method, payout_details_enc, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_crypto', ?, ?)
      `).run(orderId, tokenHash, offerId, offer.buyer_name, offer.network, offer.wallet_address, amountMicro, offer.rate_paise, payoutPaise, method, encryptJson(payout), now(), now());
      database.prepare("UPDATE offers SET available_micro = available_micro - ?, updated_at = ? WHERE id = ?")
        .run(amountMicro, now(), offerId);
      database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, 'order:created', ?)")
        .run(orderId, now());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      return fail(response, 409, error.message);
    }
    orderCount.count += 1;
    orderAttempts.set(key, orderCount);
    jsonResponse(response, 201, {
      accessToken,
      order: orderResponse(statements.orderById.get(orderId)),
      disclosure: "You will transfer USDT directly to the buyer. This marketplace does not hold USDT or guarantee fiat payment.",
    });
    return;
  }
  const publicOrderMatch = pathname.match(/^\/api\/orders\/([0-9a-f-]+)(?:\/(crypto-tx|confirm-received|dispute))?$/i);
  if (publicOrderMatch) {
    const row = statements.orderById.get(publicOrderMatch[1]);
    if (!row || !sellerOrder(request, response, row)) return;
    const action = publicOrderMatch[2];
    if (request.method === "GET" && !action) {
      jsonResponse(response, 200, { order: orderResponse(row) });
      return;
    }
    if (request.method === "POST" && action === "crypto-tx") {
      if (row.status !== "awaiting_crypto") return fail(response, 409, `Cannot submit a transaction hash while order is ${row.status}.`);
      const body = await readJson(request);
      const txHash = String(body.txHash ?? "").trim().replace(/^0x/i, "").toLowerCase();
      if (!/^(?:0x)?[a-fA-F0-9]{64}$/.test(txHash)) return fail(response, 400, "Enter a valid 64-character transaction hash.");
      if (statements.orderByTxHash.get(txHash)) return fail(response, 409, "That transaction hash is already linked to an order.");
      database.exec("BEGIN IMMEDIATE");
      try {
        const updated = database.prepare("UPDATE orders SET tx_hash = ?, status = 'crypto_sent', updated_at = ? WHERE id = ? AND status = 'awaiting_crypto'")
          .run(txHash, now(), row.id);
        if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
        database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, 'crypto:submitted', ?)")
          .run(row.id, now());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (error.status === 409) return fail(response, 409, error.message);
        if (error.errcode === 2067 || /unique constraint/i.test(error.message)) return fail(response, 409, "That transaction hash is already linked to an order.");
        throw error;
      }
      jsonResponse(response, 200, { order: orderResponse(statements.orderById.get(row.id)) });
      return;
    }
    if (request.method === "POST" && action === "confirm-received") {
      if (row.status !== "fiat_paid") return fail(response, 409, `Cannot confirm payment while order is ${row.status}.`);
      database.exec("BEGIN IMMEDIATE");
      try {
        const updated = database.prepare("UPDATE orders SET status = 'completed', updated_at = ? WHERE id = ? AND status = 'fiat_paid'").run(now(), row.id);
        if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
        database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, 'seller:confirmed-payment', ?)").run(row.id, now());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (error.status === 409) return fail(response, 409, error.message);
        throw error;
      }
      jsonResponse(response, 200, { order: orderResponse(statements.orderById.get(row.id)) });
      return;
    }
    if (request.method === "POST" && action === "dispute") {
      if (!["crypto_sent", "crypto_verified", "fiat_paid"].includes(row.status)) return fail(response, 409, `Cannot dispute order while it is ${row.status}.`);
      database.exec("BEGIN IMMEDIATE");
      try {
        const updated = database.prepare("UPDATE orders SET status = 'disputed', updated_at = ? WHERE id = ? AND status = ?").run(now(), row.id, row.status);
        if (updated.changes !== 1) throw Object.assign(new Error("Order status changed. Refresh and retry."), { status: 409 });
        database.prepare("INSERT INTO audit_log (order_id, action, created_at) VALUES (?, 'seller:disputed', ?)").run(row.id, now());
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (error.status === 409) return fail(response, 409, error.message);
        throw error;
      }
      jsonResponse(response, 200, { order: orderResponse(statements.orderById.get(row.id)) });
      return;
    }
  }
  fail(response, 404, "API endpoint not found.");
}

async function handleRequest(request, response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
  if (secureCookie) response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  const url = new URL(request.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      fail(response, 405, "Method not allowed.");
      return;
    }
    const routes = {
      "/": "index.html",
      "/verify": "index.html",
      "/admin": "admin.html",
      "/styles.css": "styles.css",
      "/app.js": "app.js",
      "/admin.css": "admin.css",
      "/admin.js": "admin.js",
    };
    const file = routes[url.pathname];
    if (!file) {
      fail(response, 404, "Page not found.");
      return;
    }
    const contents = await readFile(path.join(ROOT, file));
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
    response.writeHead(200, {
      "Content-Type": types[path.extname(file)],
      "Cache-Control": file.endsWith(".html") ? "no-cache" : "public, max-age=300",
    });
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch (error) {
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    fail(response, error.status ?? 500, error.status ? error.message : "The request could not be completed.");
  }
}

createServer(handleRequest).listen(PORT, "0.0.0.0", () => {
  console.log(`Orbit P2P listening on port ${PORT}`);
  console.log(`Database: ${DATABASE_PATH}`);
});
