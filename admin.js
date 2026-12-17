const state = { csrfToken: "", offers: [], orders: [] };
const loginPanel = document.querySelector("#login-panel");
const adminApp = document.querySelector("#admin-app");
const toast = document.querySelector("#admin-toast");
const offerForm = document.querySelector("#offer-form");
let toastTimeout;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function formatInr(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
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

function getTransitions(status) {
  return {
    awaiting_crypto: ["cancelled"],
    crypto_sent: ["crypto_verified", "disputed"],
    crypto_verified: ["fiat_paid", "disputed"],
    fiat_paid: ["completed", "disputed"],
    disputed: ["crypto_verified", "fiat_paid", "completed"],
    completed: [],
    cancelled: [],
  }[status] ?? [];
}

function renderOffers() {
  const body = document.querySelector("#offers-body");
  if (state.offers.length === 0) {
    body.innerHTML = '<tr><td class="table-empty" colspan="6">No offers yet. Add a buyer wallet address above.</td></tr>';
    return;
  }
  body.innerHTML = state.offers.map((offer) => `
    <tr>
      <td><strong>${escapeHtml(offer.buyerName)}</strong><small>${escapeHtml(offer.network)}</small></td>
      <td><small class="mono">${escapeHtml(offer.walletAddress)}</small></td>
      <td><strong>${formatInr(offer.rateInr)} / USDT</strong><small>${escapeHtml(offer.minUsdt)}–${escapeHtml(offer.maxUsdt)} USDT / order</small></td>
      <td><strong>${escapeHtml(offer.methods.join(", "))}</strong><small>${escapeHtml(offer.availableUsdt)} USDT remaining</small></td>
      <td><span class="status-pill">${offer.active ? "Active" : "Inactive"}</span></td>
      <td><div class="row-action offer-actions"><button type="button" data-edit-offer="${offer.id}">Edit</button>${offer.active ? `<button type="button" data-disable-offer="${offer.id}">Deactivate</button>` : ""}</div></td>
    </tr>
  `).join("");
}

function payoutSummary(details) {
  if (details.type === "UPI") return `<strong>UPI payout</strong><small>${escapeHtml(details.vpa)}</small>`;
  return `<strong>${escapeHtml(details.accountHolder)}</strong><small>Bank · A/C ${escapeHtml(details.accountNumber)} · IFSC ${escapeHtml(details.ifsc)}</small>`;
}

function renderOrders() {
  const body = document.querySelector("#orders-body");
  if (state.orders.length === 0) {
    body.innerHTML = '<tr><td class="table-empty" colspan="6">No sell orders have been created.</td></tr>';
    return;
  }
  body.innerHTML = state.orders.map((order) => {
    const transitions = getTransitions(order.status);
    const action = transitions.length
      ? `<div class="row-action"><select aria-label="Next status for order ${order.id}" data-next-status="${order.id}"><option value="">Choose action…</option>${transitions.map((status) => `<option value="${status}">${status.replaceAll("_", " ")}</option>`).join("")}</select><input aria-label="Operator note for order ${order.id}" data-admin-note="${order.id}" maxlength="500" placeholder="Optional operator note" /><button type="button" data-update-order="${order.id}">Save status</button></div>`
      : '<small>Terminal state</small>';
    return `
      <tr>
        <td><strong class="mono">${escapeHtml(order.id.slice(0, 12))}…</strong><small>${new Date(order.createdAt).toLocaleString("en-IN")}</small><span class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(order.status.replaceAll("_", " "))}</span></td>
        <td><strong>${escapeHtml(order.buyerName)}</strong><small>${escapeHtml(order.network)} · <span class="mono">${escapeHtml(order.walletAddress)}</span></small></td>
        <td>${payoutSummary(order.payoutDetails)}</td>
        <td><strong>${escapeHtml(order.amountUsdt)} USDT</strong><small class="mono">${escapeHtml(order.txHash || "No transaction hash submitted")}</small></td>
        <td><strong>${formatInr(order.payoutInr)}</strong><small>Rate ${formatInr(order.rateInr)} / USDT</small></td>
        <td>${action}</td>
      </tr>
    `;
  }).join("");
}

function renderDashboard() {
  renderOffers();
  renderOrders();
  document.querySelector("#metric-offers").textContent = String(state.offers.filter((offer) => offer.active).length);
  document.querySelector("#metric-open").textContent = String(state.orders.filter((order) => !["completed", "cancelled"].includes(order.status)).length);
  document.querySelector("#metric-total").textContent = String(state.orders.length);
}

async function refreshDashboard() {
  const [offers, orders] = await Promise.all([
    api("/api/admin/offers"),
    api("/api/admin/orders"),
  ]);
  state.offers = offers.offers;
  state.orders = orders.orders;
  renderDashboard();
}

function clearOfferForm() {
  offerForm.reset();
  document.querySelector("#offer-id").value = "";
  document.querySelector("#offer-submit").innerHTML = "Publish buyer offer <span>→</span>";
  document.querySelector("#cancel-edit").hidden = true;
}

function populateOfferForm(offer) {
  document.querySelector("#offer-id").value = String(offer.id);
  offerForm.elements.buyerName.value = offer.buyerName;
  offerForm.elements.network.value = offer.network;
  offerForm.elements.walletAddress.value = offer.walletAddress;
  offerForm.elements.rateInr.value = offer.rateInr;
  offerForm.elements.minUsdt.value = offer.minUsdt;
  offerForm.elements.maxUsdt.value = offer.maxUsdt;
  offerForm.elements.availableUsdt.value = offer.availableUsdt;
  offerForm.querySelectorAll('input[name="methods"]').forEach((input) => {
    input.checked = offer.methods.includes(input.value);
  });
  document.querySelector("#offer-submit").innerHTML = "Save offer changes <span>→</span>";
  document.querySelector("#cancel-edit").hidden = false;
  offerForm.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function submitOffer(event) {
  event.preventDefault();
  const error = document.querySelector("#offer-error");
  error.textContent = "";
  const formData = new FormData(offerForm);
  const payload = {
    buyerName: formData.get("buyerName"),
    network: formData.get("network"),
    walletAddress: formData.get("walletAddress"),
    rateInr: Number(formData.get("rateInr")),
    minUsdt: formData.get("minUsdt"),
    maxUsdt: formData.get("maxUsdt"),
    availableUsdt: formData.get("availableUsdt"),
    methods: formData.getAll("methods"),
  };
  const id = formData.get("offerId");
  const submit = document.querySelector("#offer-submit");
  submit.disabled = true;
  try {
    const result = await api(id ? `/api/admin/offers/${id}` : "/api/admin/offers", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(payload),
    });
    if (id) {
      const index = state.offers.findIndex((offer) => offer.id === Number(id));
      if (index >= 0) state.offers[index] = result.offer;
    } else {
      state.offers.unshift(result.offer);
    }
    clearOfferForm();
    renderDashboard();
    showToast(id ? "Buyer offer updated." : "Buyer offer published.");
  } catch (requestError) {
    error.textContent = requestError.message;
  } finally {
    submit.disabled = false;
  }
}

async function deactivateOffer(id) {
  try {
    await api(`/api/admin/offers/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ active: false }),
    });
    await refreshDashboard();
    showToast("Offer deactivated.");
  } catch (error) {
    showToast(error.message);
  }
}

async function updateOrder(id) {
  const status = document.querySelector(`[data-next-status="${CSS.escape(id)}"]`).value;
  if (!status) return showToast("Choose a new order status first.");
  const adminNote = document.querySelector(`[data-admin-note="${CSS.escape(id)}"]`).value;
  try {
    await api(`/api/admin/orders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status, adminNote }),
    });
    await refreshDashboard();
    showToast("Order status updated and recorded.");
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

offerForm.addEventListener("submit", submitOffer);
document.querySelector("#cancel-edit").addEventListener("click", clearOfferForm);
document.querySelector("#refresh-button").addEventListener("click", () => refreshDashboard().catch((error) => showToast(error.message)));
document.querySelector("#offers-body").addEventListener("click", (event) => {
  const edit = event.target.closest("[data-edit-offer]");
  const disable = event.target.closest("[data-disable-offer]");
  if (edit) populateOfferForm(state.offers.find((offer) => offer.id === Number(edit.dataset.editOffer)));
  if (disable) deactivateOffer(disable.dataset.disableOffer);
});
document.querySelector("#orders-body").addEventListener("click", (event) => {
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
