const state = { csrfToken: "", ads: [], orders: [] };
const loginPanel = document.querySelector("#login-panel");
const adminApp = document.querySelector("#admin-app");
const toast = document.querySelector("#admin-toast");
let toastTimeout;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function formatInr(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value);
}

async function api(path, options = {}) {
  const headers = { ...options.headers };
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.method && options.method !== "GET") headers["X-CSRF-Token"] = state.csrfToken;
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
  return body;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("visible"), 3500);
}

function setAuthenticated(value) {
  loginPanel.hidden = value;
  adminApp.hidden = !value;
  document.querySelector("#logout-button").hidden = !value;
}

function transitions(status) {
  return {
    awaiting_fiat: ["cancelled", "disputed"],
    awaiting_crypto: ["cancelled", "disputed"],
    fiat_paid: ["disputed", "completed"],
    crypto_sent: ["disputed", "completed"],
    disputed: ["completed"],
    completed: [],
    cancelled: [],
  }[status] ?? [];
}

function renderAds() {
  const body = document.querySelector("#community-ads-body");
  if (!state.ads.length) {
    body.innerHTML = '<tr><td class="table-empty" colspan="6">No user ads have been published.</td></tr>';
    return;
  }
  body.innerHTML = state.ads.map((ad) => `
    <tr>
      <td><strong>${escapeHtml(ad.ownerName)}</strong><small>${escapeHtml(ad.ownerEmail)}</small></td>
      <td><strong>${ad.side === "buy" ? "Buying USDT" : "Selling USDT"}</strong><small>${escapeHtml(ad.network)}</small></td>
      <td><strong>${ad.rateInr === null ? "Price unavailable" : `${formatInr(ad.rateInr)} / USDT`}</strong><small>${ad.marginPct >= 0 ? "+" : ""}${Number(ad.marginPct).toFixed(2)}% of spot</small></td>
      <td><strong>${escapeHtml(ad.minUsdt)}–${escapeHtml(ad.maxUsdt)} USDT</strong><small>${escapeHtml(ad.availableUsdt)} available · ${escapeHtml(ad.methods.join(", "))}</small></td>
      <td><span class="status-pill">${ad.active ? "Active" : "Inactive"}</span></td>
      <td>${ad.active ? `<button type="button" class="row-action-button" data-deactivate-ad="${ad.id}">Deactivate</button>` : "<small>Unavailable</small>"}</td>
    </tr>
  `).join("");
}

function renderOrders() {
  const body = document.querySelector("#community-orders-body");
  if (!state.orders.length) {
    body.innerHTML = '<tr><td class="table-empty" colspan="6">No community orders yet.</td></tr>';
    return;
  }
  body.innerHTML = state.orders.map((order) => {
    const options = transitions(order.status);
    const action = options.length
      ? `<div class="row-action"><select aria-label="Next status for order ${order.id}" data-next-status="${order.id}"><option value="">Choose action…</option>${options.map((status) => `<option value="${status}">${status.replaceAll("_", " ")}</option>`).join("")}</select><button type="button" data-update-order="${order.id}">Save status</button></div>`
      : "<small>Terminal state</small>";
    const payout = order.payoutDetails.type === "UPI"
      ? order.payoutDetails.vpa
      : `${order.payoutDetails.accountHolder} · A/C ${order.payoutDetails.accountNumber} · IFSC ${order.payoutDetails.ifsc}`;
    return `
      <tr>
        <td><strong class="mono">${escapeHtml(order.id.slice(0, 12))}…</strong><small>${new Date(order.createdAt).toLocaleString("en-IN")}</small><span class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(order.status.replaceAll("_", " "))}</span></td>
        <td><strong>${escapeHtml(order.buyerName)} / ${escapeHtml(order.sellerName)}</strong><small>${escapeHtml(order.buyerEmail)} · ${escapeHtml(order.sellerEmail)}</small></td>
        <td><strong>${escapeHtml(order.method)}</strong><small>${escapeHtml(payout)}</small></td>
        <td><strong>${escapeHtml(order.amountUsdt)} USDT · ${escapeHtml(order.network)}</strong><small class="mono">${escapeHtml(order.txHash || "No transaction hash")}</small></td>
        <td><strong>${formatInr(order.payoutInr)}</strong><small>Rate ${formatInr(order.rateInr)} / USDT</small></td>
        <td>${action}</td>
      </tr>
    `;
  }).join("");
}

function renderDashboard() {
  renderAds();
  renderOrders();
  document.querySelector("#metric-ads").textContent = String(state.ads.filter((ad) => ad.active).length);
  document.querySelector("#metric-open").textContent = String(state.orders.filter((order) => !["completed", "cancelled"].includes(order.status)).length);
  document.querySelector("#metric-total").textContent = String(state.orders.length);
}

async function refreshDashboard() {
  const [ads, orders] = await Promise.all([
    api("/api/admin/user-ads"),
    api("/api/admin/p2p-orders"),
  ]);
  state.ads = ads.ads;
  state.orders = orders.orders;
  renderDashboard();
}

async function deactivateAd(id) {
  try {
    await api(`/api/admin/user-ads/${id}`, { method: "PATCH", body: JSON.stringify({ active: false }) });
    await refreshDashboard();
    showToast("Community ad deactivated.");
  } catch (error) {
    showToast(error.message);
  }
}

async function updateOrder(id) {
  const status = document.querySelector(`[data-next-status="${CSS.escape(id)}"]`).value;
  if (!status) return showToast("Choose a new order status first.");
  try {
    await api(`/api/admin/p2p-orders/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
    await refreshDashboard();
    showToast("User-reported order status updated.");
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.querySelector("#login-error");
  const button = document.querySelector("#login-button");
  error.textContent = "";
  button.disabled = true;
  try {
    const result = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password: document.querySelector("#admin-password").value }),
    });
    state.csrfToken = result.csrfToken;
    document.querySelector("#admin-password").value = "";
    setAuthenticated(true);
    await refreshDashboard();
  } catch (loginError) {
    error.textContent = loginError.message;
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST", body: JSON.stringify({}) });
    state.csrfToken = "";
    setAuthenticated(false);
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#community-ads-body").addEventListener("click", (event) => {
  const button = event.target.closest("[data-deactivate-ad]");
  if (button) deactivateAd(button.dataset.deactivateAd);
});
document.querySelector("#community-orders-body").addEventListener("click", (event) => {
  const button = event.target.closest("[data-update-order]");
  if (button) updateOrder(button.dataset.updateOrder);
});

api("/api/admin/session")
  .then(async (result) => {
    state.csrfToken = result.csrfToken;
    setAuthenticated(true);
    await refreshDashboard();
  })
  .catch(() => setAuthenticated(false));

setInterval(() => {
  if (!adminApp.hidden) refreshDashboard().catch((error) => showToast(error.message));
}, 20_000);
