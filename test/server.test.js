import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function unusedPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited before starting (${child.exitCode}).`);
    try {
      const response = await fetch(`${url}/api/offers`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("Server did not start in time.");
}

async function jsonRequest(url, method, body, headers = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json();
  return { response, payload };
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

async function close(server) {
  if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function mockPriceServer() {
  return createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ tether: { inr: 83.42, usd: 1, eur: 0.92 } }));
  });
}

function mockSmtpServer(emails) {
  return createNetServer((socket) => {
    let buffer = "";
    let inData = false;
    let emailData = "";
    socket.write("220 mock SMTP ready\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const boundary = buffer.indexOf("\r\n");
        const line = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            emails.push(emailData);
            emailData = "";
            socket.write("250 message accepted\r\n");
          } else {
            emailData += `${line}\r\n`;
          }
          continue;
        }
        if (/^(EHLO|HELO)/i.test(line)) socket.write("250-mock.local\r\n250 SIZE 1000000\r\n");
        else if (/^(MAIL FROM|RCPT TO)/i.test(line)) socket.write("250 ok\r\n");
        else if (/^DATA/i.test(line)) {
          inData = true;
          socket.write("354 end with dot\r\n");
        } else if (/^QUIT/i.test(line)) {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 ok\r\n");
      }
    });
  });
}

test("admin offer and manually reviewed sell-order lifecycle", async (t) => {
  const workingDir = await mkdtemp(path.join(os.tmpdir(), "orbit-p2p-test-"));
  const port = await unusedPort();
  const databasePath = path.join(workingDir, "orders.sqlite");
  const adminPassword = "test-admin-password-never-use-in-production";
  const child = spawn(process.execPath, ["--experimental-sqlite", "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "development",
      COOKIE_SECURE: "0",
      PORT: String(port),
      DATABASE_PATH: databasePath,
      ADMIN_PASSWORD: adminPassword,
      APP_SECRET: "test-session-secret-".padEnd(40, "x"),
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    },
    stdio: "ignore",
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  let cookie = "";
  let csrfToken = "";

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await rm(workingDir, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child);

  const unauthorized = await jsonRequest(`${baseUrl}/api/admin/offers`, "GET");
  assert.equal(unauthorized.response.status, 401);

  const login = await jsonRequest(`${baseUrl}/api/admin/login`, "POST", { password: adminPassword });
  assert.equal(login.response.status, 200);
  csrfToken = login.payload.csrfToken;
  cookie = login.response.headers.get("set-cookie").split(";")[0];

  const csrfBlocked = await jsonRequest(`${baseUrl}/api/admin/offers`, "POST", {}, { Cookie: cookie });
  assert.equal(csrfBlocked.response.status, 403);

  const offerResponse = await jsonRequest(`${baseUrl}/api/admin/offers`, "POST", {
    buyerName: "Test buyer",
    network: "ERC20",
    walletAddress: `0x${"1".repeat(40)}`,
    rateInr: 83.42,
    minUsdt: "10",
    maxUsdt: "100",
    availableUsdt: "100",
    methods: ["UPI", "Bank Transfer"],
  }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
  assert.equal(offerResponse.response.status, 201);
  const offerId = offerResponse.payload.offer.id;

  const invalidOffer = await jsonRequest(`${baseUrl}/api/admin/offers`, "POST", {
    buyerName: "Bad address",
    network: "ERC20",
    walletAddress: "not-an-address",
    rateInr: 83.42,
    minUsdt: "10",
    maxUsdt: "100",
    availableUsdt: "100",
    methods: ["UPI"],
  }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
  assert.equal(invalidOffer.response.status, 400);

  const invalidOrder = await jsonRequest(`${baseUrl}/api/orders`, "POST", {
    offerId,
    amountUsdt: "101",
    method: "UPI",
    payoutDetails: { vpa: "seller@example" },
  });
  assert.equal(invalidOrder.response.status, 400);

  const created = await jsonRequest(`${baseUrl}/api/orders`, "POST", {
    offerId,
    amountUsdt: "10",
    method: "UPI",
    payoutDetails: { vpa: "seller.test@bank" },
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.payload.order.status, "awaiting_crypto");
  assert.equal(created.payload.order.walletAddress, `0x${"1".repeat(40)}`);
  assert.equal(created.payload.order.payoutInr, 834.2);
  assert.match(created.payload.accessToken, /^[A-Za-z0-9_-]{40,}$/);

  const editedOffer = await jsonRequest(`${baseUrl}/api/admin/offers/${offerId}`, "PATCH", {
    buyerName: "Renamed buyer",
    network: "ERC20",
    walletAddress: `0x${"2".repeat(40)}`,
    rateInr: 90,
    minUsdt: "10",
    maxUsdt: "90",
    availableUsdt: "90",
    methods: ["UPI", "Bank Transfer"],
  }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
  assert.equal(editedOffer.response.status, 200);

  const privateOrder = await jsonRequest(`${baseUrl}/api/orders/${created.payload.order.id}`, "GET", undefined, {
    Authorization: `Bearer ${created.payload.accessToken}`,
  });
  assert.equal(privateOrder.payload.order.buyerName, "Test buyer");
  assert.equal(privateOrder.payload.order.walletAddress, `0x${"1".repeat(40)}`);
  assert.equal(privateOrder.payload.order.rateInr, 83.42);

  const db = new DatabaseSync(databasePath, { readOnly: true });
  const encryptedPayout = db.prepare("SELECT payout_details_enc FROM orders WHERE id = ?").get(created.payload.order.id).payout_details_enc;
  assert.ok(!encryptedPayout.includes("seller.test@bank"));
  db.close();

  const badHash = await jsonRequest(`${baseUrl}/api/orders/${created.payload.order.id}/crypto-tx`, "POST", {
    txHash: "not-a-transaction",
  }, { Authorization: `Bearer ${created.payload.accessToken}` });
  assert.equal(badHash.response.status, 400);

  const submitted = await jsonRequest(`${baseUrl}/api/orders/${created.payload.order.id}/crypto-tx`, "POST", {
    txHash: "a".repeat(64),
  }, { Authorization: `Bearer ${created.payload.accessToken}` });
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.payload.order.status, "crypto_sent");

  const duplicateOrder = await jsonRequest(`${baseUrl}/api/orders`, "POST", {
    offerId,
    amountUsdt: "10",
    method: "UPI",
    payoutDetails: { vpa: "another.seller@bank" },
  });
  assert.equal(duplicateOrder.response.status, 201);
  const duplicateHash = await jsonRequest(`${baseUrl}/api/orders/${duplicateOrder.payload.order.id}/crypto-tx`, "POST", {
    txHash: "a".repeat(64),
  }, { Authorization: `Bearer ${duplicateOrder.payload.accessToken}` });
  assert.equal(duplicateHash.response.status, 409);

  const adminOrders = await jsonRequest(`${baseUrl}/api/admin/orders`, "GET", undefined, { Cookie: cookie });
  assert.equal(adminOrders.response.status, 200);
  assert.equal(
    adminOrders.payload.orders.find((order) => order.id === created.payload.order.id).payoutDetails.vpa,
    "seller.test@bank",
  );

  const wrongTransition = await jsonRequest(`${baseUrl}/api/admin/orders/${created.payload.order.id}`, "PATCH", {
    status: "completed",
  }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
  assert.equal(wrongTransition.response.status, 409);

  for (const status of ["crypto_verified", "fiat_paid"]) {
    const updated = await jsonRequest(`${baseUrl}/api/admin/orders/${created.payload.order.id}`, "PATCH", {
      status,
      adminNote: "Manually reviewed in test",
    }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.payload.order.status, status);
  }

  const completed = await jsonRequest(`${baseUrl}/api/orders/${created.payload.order.id}/confirm-received`, "POST", {}, {
    Authorization: `Bearer ${created.payload.accessToken}`,
  });
  assert.equal(completed.response.status, 200);
  assert.equal(completed.payload.order.status, "completed");

  const cancelled = await jsonRequest(`${baseUrl}/api/admin/orders/${duplicateOrder.payload.order.id}`, "PATCH", {
    status: "cancelled",
  }, { Cookie: cookie, "X-CSRF-Token": csrfToken });
  assert.equal(cancelled.response.status, 200);

  const remaining = await jsonRequest(`${baseUrl}/api/offers`, "GET");
  assert.equal(remaining.payload.offers[0].availableUsdt, "90");
});

test("email-verified accounts, user ads, and both direct P2P order directions", async (t) => {
  const workingDir = await mkdtemp(path.join(os.tmpdir(), "orbit-p2p-users-test-"));
  const priceServer = mockPriceServer();
  const emails = [];
  const smtpServer = mockSmtpServer(emails);
  const [pricePort, smtpPort, port] = await Promise.all([
    listen(priceServer),
    listen(smtpServer),
    unusedPort(),
  ]);
  const databasePath = path.join(workingDir, "users.sqlite");
  const adminPassword = "test-admin-password-never-use-in-production";
  const child = spawn(process.execPath, ["--experimental-sqlite", "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: "test",
      COOKIE_SECURE: "0",
      PORT: String(port),
      DATABASE_PATH: databasePath,
      ADMIN_PASSWORD: adminPassword,
      APP_SECRET: "test-session-secret-".padEnd(40, "x"),
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
      PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(smtpPort),
      SMTP_SECURE: "0",
      SMTP_USER: "",
      SMTP_PASSWORD: "",
      SMTP_FROM: "Orbit Test <no-reply@example.test>",
      TEST_PRICE_API_URL: `http://127.0.0.1:${pricePort}/simple/price`,
    },
    stdio: "ignore",
  });
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await Promise.all([close(priceServer), close(smtpServer)]);
    await rm(workingDir, { recursive: true, force: true });
  });

  await waitForServer(baseUrl, child);
  const privateAds = await jsonRequest(`${baseUrl}/api/user/ads`, "GET");
  assert.equal(privateAds.response.status, 401);
  const publicPage = await fetch(`${baseUrl}/`);
  assert.equal(publicPage.status, 200);
  assert.equal((await publicPage.text()).includes('href="/admin"'), false);

  const sellerRegistered = await jsonRequest(`${baseUrl}/api/auth/register`, "POST", {
    email: "seller@example.test",
    displayName: "Seller One",
    password: "strong-test-password-1",
  });
  const buyerRegistered = await jsonRequest(`${baseUrl}/api/auth/register`, "POST", {
    email: "buyer@example.test",
    displayName: "Buyer Two",
    password: "strong-test-password-2",
  });
  assert.equal(sellerRegistered.response.status, 202);
  assert.equal(buyerRegistered.response.status, 202);
  assert.equal(emails.length, 2);
  const unverifiedLogin = await jsonRequest(`${baseUrl}/api/auth/login`, "POST", {
    email: "seller@example.test",
    password: "strong-test-password-1",
  });
  assert.equal(unverifiedLogin.response.status, 403);

  const tokenForEmail = (email) => {
    const message = emails.find((value) => value.includes(email));
    const decoded = message?.replace(/=\r?\n/g, "").replace(/=([A-F0-9]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
    const match = decoded?.match(/\/verify\?token=([A-Za-z0-9_-]{40,60})/);
    assert.ok(match, `verification token not found for ${email}`);
    return match[1];
  };
  const sellerVerified = await jsonRequest(`${baseUrl}/api/auth/verify?token=${tokenForEmail("seller@example.test")}`, "GET");
  const buyerVerified = await jsonRequest(`${baseUrl}/api/auth/verify?token=${tokenForEmail("buyer@example.test")}`, "GET");
  assert.equal(sellerVerified.response.status, 200);
  assert.equal(buyerVerified.response.status, 200);
  assert.equal((await jsonRequest(`${baseUrl}/api/auth/verify?token=${tokenForEmail("seller@example.test")}`, "GET")).response.status, 400);

  const signIn = async (email, password) => {
    const result = await jsonRequest(`${baseUrl}/api/auth/login`, "POST", { email, password });
    assert.equal(result.response.status, 200);
    return { cookie: result.response.headers.get("set-cookie").split(";")[0], csrf: result.payload.csrfToken };
  };
  const seller = await signIn("seller@example.test", "strong-test-password-1");
  const buyer = await signIn("buyer@example.test", "strong-test-password-2");

  const sellerAdWithoutCsrf = await jsonRequest(`${baseUrl}/api/user/ads`, "POST", {
    side: "sell",
    network: "TRC20",
    marginPct: "2",
    minUsdt: "5",
    maxUsdt: "50",
    availableUsdt: "100",
    methods: ["UPI"],
    payoutDetails: { upi: { vpa: "seller.test@bank" } },
  }, { Cookie: seller.cookie });
  assert.equal(sellerAdWithoutCsrf.response.status, 403);

  const sellerAdResult = await jsonRequest(`${baseUrl}/api/user/ads`, "POST", {
    side: "sell",
    network: "TRC20",
    marginPct: "2",
    minUsdt: "5",
    maxUsdt: "50",
    availableUsdt: "100",
    methods: ["UPI"],
    payoutDetails: { upi: { vpa: "seller.test@bank" } },
  }, { Cookie: seller.cookie, "X-CSRF-Token": seller.csrf });
  assert.equal(sellerAdResult.response.status, 201);
  const sellerAdId = sellerAdResult.payload.ad.id;
  assert.equal(sellerAdResult.payload.ad.active, true);
  assert.equal(sellerAdResult.payload.ad.rateInr, 85.09);

  const buyerAdResult = await jsonRequest(`${baseUrl}/api/user/ads`, "POST", {
    side: "buy",
    network: "TRC20",
    walletAddress: `T${"1".repeat(33)}`,
    marginPct: "-1",
    minUsdt: "5",
    maxUsdt: "50",
    availableUsdt: "100",
    methods: ["UPI"],
  }, { Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf });
  assert.equal(buyerAdResult.response.status, 201);
  const buyerAdId = buyerAdResult.payload.ad.id;
  const highMarginAd = await jsonRequest(`${baseUrl}/api/user/ads`, "POST", {
    side: "buy",
    network: "TRC20",
    walletAddress: `T${"3".repeat(33)}`,
    marginPct: "250",
    minUsdt: "5",
    maxUsdt: "50",
    availableUsdt: "50",
    methods: ["UPI"],
  }, { Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf });
  assert.equal(highMarginAd.response.status, 201);
  assert.equal(highMarginAd.payload.ad.rateInr, 291.97);
  const invalidMargin = await jsonRequest(`${baseUrl}/api/user/ads`, "POST", {
    side: "buy",
    network: "TRC20",
    walletAddress: `T${"4".repeat(33)}`,
    marginPct: "-100",
    minUsdt: "5",
    maxUsdt: "50",
    availableUsdt: "50",
    methods: ["UPI"],
  }, { Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf });
  assert.equal(invalidMargin.response.status, 400);

  const publicBuyAds = await jsonRequest(`${baseUrl}/api/market?intent=buy`, "GET");
  const publicSellAds = await jsonRequest(`${baseUrl}/api/market?intent=sell`, "GET");
  assert.equal(publicBuyAds.payload.ads.length, 1);
  assert.equal(publicBuyAds.payload.ads[0].id, sellerAdId);
  assert.equal(publicBuyAds.payload.ads[0].displayName, "Seller One");
  assert.equal("payoutDetails" in publicBuyAds.payload.ads[0], false);
  assert.equal(publicSellAds.payload.ads.find((ad) => ad.id === buyerAdId).displayName, "Buyer Two");

  const buyOrderResponse = await jsonRequest(`${baseUrl}/api/user/orders`, "POST", {
    intent: "buy",
    adId: sellerAdId,
    amountUsdt: "10",
    method: "UPI",
    walletAddress: `T${"2".repeat(33)}`,
  }, { Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf });
  assert.equal(buyOrderResponse.response.status, 201);
  const buyOrder = buyOrderResponse.payload.order;
  assert.equal(buyOrder.status, "awaiting_fiat");
  assert.equal(buyOrder.isBuyer, true);
  assert.equal(buyOrder.payoutDetails.vpa, "seller.test@bank");
  assert.equal(buyOrder.walletAddress, `T${"2".repeat(33)}`);

  const buyerPaid = await jsonRequest(`${baseUrl}/api/user/orders/${buyOrder.id}/action`, "POST", { action: "fiat_paid" }, {
    Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf,
  });
  assert.equal(buyerPaid.payload.order.status, "fiat_paid");
  const sellerSent = await jsonRequest(`${baseUrl}/api/user/orders/${buyOrder.id}/action`, "POST", {
    action: "crypto_sent", txHash: "b".repeat(64),
  }, { Cookie: seller.cookie, "X-CSRF-Token": seller.csrf });
  assert.equal(sellerSent.payload.order.status, "crypto_sent");
  const buyerCompleted = await jsonRequest(`${baseUrl}/api/user/orders/${buyOrder.id}/action`, "POST", { action: "complete" }, {
    Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf,
  });
  assert.equal(buyerCompleted.payload.order.status, "completed");

  const sellOrderResponse = await jsonRequest(`${baseUrl}/api/user/orders`, "POST", {
    intent: "sell",
    adId: buyerAdId,
    amountUsdt: "10",
    method: "UPI",
    payoutDetails: { vpa: "seller.alt@bank" },
  }, { Cookie: seller.cookie, "X-CSRF-Token": seller.csrf });
  assert.equal(sellOrderResponse.response.status, 201);
  const sellOrder = sellOrderResponse.payload.order;
  assert.equal(sellOrder.status, "awaiting_crypto");
  assert.equal(sellOrder.isBuyer, false);
  assert.equal(sellOrder.walletAddress, `T${"1".repeat(33)}`);

  const sellerSentSecond = await jsonRequest(`${baseUrl}/api/user/orders/${sellOrder.id}/action`, "POST", {
    action: "crypto_sent", txHash: "c".repeat(64),
  }, { Cookie: seller.cookie, "X-CSRF-Token": seller.csrf });
  assert.equal(sellerSentSecond.payload.order.status, "crypto_sent");
  const buyerPaidSecond = await jsonRequest(`${baseUrl}/api/user/orders/${sellOrder.id}/action`, "POST", { action: "fiat_paid" }, {
    Cookie: buyer.cookie, "X-CSRF-Token": buyer.csrf,
  });
  assert.equal(buyerPaidSecond.payload.order.status, "fiat_paid");
  const sellerCompletedSecond = await jsonRequest(`${baseUrl}/api/user/orders/${sellOrder.id}/action`, "POST", { action: "complete" }, {
    Cookie: seller.cookie, "X-CSRF-Token": seller.csrf,
  });
  assert.equal(sellerCompletedSecond.payload.order.status, "completed");
  const cancelOrder = await jsonRequest(`${baseUrl}/api/user/orders`, "POST", {
    intent: "sell",
    adId: buyerAdId,
    amountUsdt: "10",
    method: "UPI",
    payoutDetails: { vpa: "seller.cancel@bank" },
  }, { Cookie: seller.cookie, "X-CSRF-Token": seller.csrf });
  assert.equal(cancelOrder.payload.order.status, "awaiting_crypto");
  const cancelled = await jsonRequest(`${baseUrl}/api/user/orders/${cancelOrder.payload.order.id}/action`, "POST", { action: "cancel" }, {
    Cookie: seller.cookie, "X-CSRF-Token": seller.csrf,
  });
  assert.equal(cancelled.payload.order.status, "cancelled");
  const reloadedSellAds = await jsonRequest(`${baseUrl}/api/market?intent=sell`, "GET");
  assert.equal(reloadedSellAds.payload.ads.find((ad) => ad.id === buyerAdId).availableUsdt, "90");

  const encryptedDb = new DatabaseSync(databasePath, { readOnly: true });
  const storedPayout = encryptedDb.prepare("SELECT payout_details_enc FROM user_ads WHERE id = ?").get(sellerAdId).payout_details_enc;
  assert.ok(!storedPayout.includes("seller.test@bank"));
  encryptedDb.close();

  const adminLogin = await jsonRequest(`${baseUrl}/api/admin/login`, "POST", { password: adminPassword });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = adminLogin.response.headers.get("set-cookie").split(";")[0];
  const adminCsrf = adminLogin.payload.csrfToken;
  const adminAds = await jsonRequest(`${baseUrl}/api/admin/user-ads`, "GET", undefined, { Cookie: adminCookie });
  assert.equal(adminAds.payload.ads.length, 3);
  const adminOrders = await jsonRequest(`${baseUrl}/api/admin/p2p-orders`, "GET", undefined, { Cookie: adminCookie });
  assert.equal(adminOrders.payload.orders.length, 3);
  const deactivated = await jsonRequest(`${baseUrl}/api/admin/user-ads/${sellerAdId}`, "PATCH", { active: false }, {
    Cookie: adminCookie, "X-CSRF-Token": adminCsrf,
  });
  assert.equal(deactivated.response.status, 200);
  const marketAfterModeration = await jsonRequest(`${baseUrl}/api/market?intent=buy`, "GET");
  assert.equal(marketAfterModeration.payload.ads.length, 0);
});
