const state = { csrfToken: "", ads: [], orders: [] };
const loginPanel = document.querySelector("#login-panel");
const adminApp = document.querySelector("#admin-app");
const toast = document.querySelector("#admin-toast");
let toastTimeout;

const statusLabels = {
  awaiting_fiat: "የብር ክፍያ በመጠባበቅ ላይ",
  awaiting_crypto: "የUSDT ዝውውር በመጠባበቅ ላይ",
  fiat_paid: "ብር ተከፍሏል",
  crypto_sent: "USDT ተልኳል",
  crypto_verified: "USDT ተረጋግጧል",
  completed: "ተጠናቋል",
  cancelled: "ተሰርዟል",
  disputed: "ችግር ተመዝግቧል",
};

function statusLabel(status) {
  return statusLabels[status] ?? status.replaceAll("_", " ");
}

function localizedError(message) {
  if (message === "Incorrect admin password.") return "የአስተዳዳሪው የይለፍ ቃል ትክክል አይደለም።";
  if (message.startsWith("Request failed")) return "ጥያቄው አልተሳካም። እባክዎ እንደገና ይሞክሩ።";
  return message;
}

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
    body.innerHTML = '<tr><td class="table-empty" colspan="6">ምንም የተጠቃሚ ማስታወቂያ አልታተመም።</td></tr>';
    return;
  }
  body.innerHTML = state.ads.map((ad) => `
    <tr>
      <td><strong>${escapeHtml(ad.ownerName)}</strong><small>${escapeHtml(ad.ownerEmail)}</small></td>
      <td><strong>${ad.side === "buy" ? "USDT ይገዛል" : "USDT ይሸጣል"}</strong><small>${escapeHtml(ad.network)}</small></td>
      <td><strong>${ad.rateInr === null ? "ዋጋው አልተገኘም" : `${formatInr(ad.rateInr)} / USDT`}</strong><small>${ad.marginPct >= 0 ? "+" : ""}${Number(ad.marginPct).toFixed(2)}% ከገበያ ዋጋ</small></td>
      <td><strong>${escapeHtml(ad.minUsdt)}–${escapeHtml(ad.maxUsdt)} USDT</strong><small>${escapeHtml(ad.availableUsdt)} ይገኛል · ${escapeHtml(ad.methods.map((method) => method === "Bank Transfer" ? "የባንክ ዝውውር" : method).join(", "))}</small></td>
      <td><span class="status-pill">${ad.active ? "ንቁ" : "የቦዘነ"}</span></td>
      <td>${ad.active ? `<button type="button" class="row-action-button" data-deactivate-ad="${ad.id}">አቦዝን</button>` : "<small>የለም</small>"}</td>
    </tr>
  `).join("");
}

function renderOrders() {
  const body = document.querySelector("#community-orders-body");
  if (!state.orders.length) {
    body.innerHTML = '<tr><td class="table-empty" colspan="6">የማህበረሰብ ትዕዛዝ ገና የለም።</td></tr>';
    return;
  }
  body.innerHTML = state.orders.map((order) => {
    const options = transitions(order.status);
    const action = options.length
      ? `<div class="row-action"><select aria-label="ለትዕዛዝ ${order.id} ቀጣይ ሁኔታ" data-next-status="${order.id}"><option value="">እርምጃ ይምረጡ…</option>${options.map((status) => `<option value="${status}">${statusLabel(status)}</option>`).join("")}</select><button type="button" data-update-order="${order.id}">ሁኔታውን አስቀምጥ</button></div>`
      : "<small>የመጨረሻ ሁኔታ</small>";
    const payout = order.payoutDetails.type === "UPI"
      ? order.payoutDetails.vpa
      : `${order.payoutDetails.accountHolder} · A/C ${order.payoutDetails.accountNumber} · IFSC ${order.payoutDetails.ifsc}`;
    return `
      <tr>
        <td><strong class="mono">${escapeHtml(order.id.slice(0, 12))}…</strong><small>${new Date(order.createdAt).toLocaleString("am-ET")}</small><span class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</span></td>
        <td><strong>${escapeHtml(order.buyerName)} / ${escapeHtml(order.sellerName)}</strong><small>${escapeHtml(order.buyerEmail)} · ${escapeHtml(order.sellerEmail)}</small></td>
        <td><strong>${order.method === "Bank Transfer" ? "የባንክ ዝውውር" : escapeHtml(order.method)}</strong><small>${escapeHtml(payout)}</small></td>
        <td><strong>${escapeHtml(order.amountUsdt)} USDT · ${escapeHtml(order.network)}</strong><small class="mono">${escapeHtml(order.txHash || "የግብይት ሃሽ የለም")}</small></td>
        <td><strong>${formatInr(order.payoutInr)}</strong><small>ዋጋ ${formatInr(order.rateInr)} / USDT</small></td>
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
    showToast("የማህበረሰብ ማስታወቂያው ቦዝኗል።");
  } catch (error) {
    showToast(localizedError(error.message));
  }
}

async function updateOrder(id) {
  const status = document.querySelector(`[data-next-status="${CSS.escape(id)}"]`).value;
  if (!status) return showToast("መጀመሪያ አዲስ የትዕዛዝ ሁኔታ ይምረጡ።");
  try {
    await api(`/api/admin/p2p-orders/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
    await refreshDashboard();
    showToast("በተጠቃሚ የተገለጸው የትዕዛዝ ሁኔታ ተዘምኗል።");
  } catch (error) {
    showToast(localizedError(error.message));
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
    error.textContent = localizedError(loginError.message);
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
    showToast(localizedError(error.message));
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
  if (!adminApp.hidden) refreshDashboard().catch((error) => showToast(localizedError(error.message)));
}, 20_000);
