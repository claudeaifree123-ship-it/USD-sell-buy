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
const PII_KEY = Buffer.from(process.env.PII_ENCRYPTION_KEY ?? "", "base64");
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const MICRO_USDT = 1_000_000;
const MAX_ORDER_MICRO = 1_000_000 * MICRO_USDT;
const sessions = new Map();
const loginAttempts = new Map();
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
`);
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

async function livePrice(response, url) {
  const currencies = ["inr", "usd", "eur"];
  const requested = (url.searchParams.get("currencies") ?? "inr").toLowerCase().split(",");
  if (!requested.length || requested.some((currency) => !currencies.includes(currency))) {
    fail(response, 400, "Supported currencies: INR, USD, EUR.");
    return;
  }
  if (priceCache.data && Date.now() - priceCache.fetchedAt < 60_000) {
    jsonResponse(response, 200, { ...priceCache.data, stale: false });
    return;
  }
  const apiUrl = `https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=${currencies.join(",")}`;
  try {
    const apiResponse = await fetch(apiUrl, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!apiResponse.ok) throw new Error(`CoinGecko returned HTTP ${apiResponse.status}.`);
    const payload = await apiResponse.json();
    const prices = {};
    for (const currency of currencies) {
      const value = payload?.tether?.[currency];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) throw new Error(`CoinGecko did not return a valid ${currency.toUpperCase()} price.`);
      prices[currency.toUpperCase()] = value;
    }
    priceCache.data = { source: "CoinGecko", prices, fetchedAt: now() };
    priceCache.fetchedAt = Date.now();
    jsonResponse(response, 200, { ...priceCache.data, stale: false });
  } catch (error) {
    if (priceCache.data) {
      jsonResponse(response, 200, { ...priceCache.data, stale: true, warning: `Live price refresh failed: ${error.message}` });
      return;
    }
    fail(response, 502, `Live USDT price unavailable: ${error.message}`);
  }
}

async function handleApi(request, response, url) {
  const { pathname } = url;
  if (request.method === "GET" && pathname === "/api/price") {
    await livePrice(response, url);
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
