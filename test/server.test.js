import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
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
