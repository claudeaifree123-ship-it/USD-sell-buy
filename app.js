const state = {
  offers: [],
  selectedOffer: null,
  order: null,
  orderToken: null,
  pollTimer: null,
};

const elements = {
  offerList: document.querySelector("#offer-list"),
  amount: document.querySelector("#amount"),
  amountHint: document.querySelector("#amount-hint"),
  paymentMethod: document.querySelector("#payment-method"),
  payout: document.querySelector("#payout"),
  rateLabel: document.querySelector("#rate-label"),
  search: document.querySelector("#offer-search"),
  networkFilter: document.querySelector("#network-filter"),
  payoutUpi: document.querySelector("#upi-fields"),
  payoutBank: document.querySelector("#bank-fields"),
  orderDialog: document.querySelector("#review-dialog"),
  orderPreview: document.querySelector("#order-preview"),
  orderProgress: document.querySelector("#order-progress"),
  toast: document.querySelector("#toast"),
  reviewButton: document.querySelector("#review-button"),
  riskCheck: document.querySelector("#order-risk-check"),
  confirmOrder: document.querySelector("#confirm-order"),
  reopenOrder: document.querySelector("#reopen-order"),
};

let onlyTrc20 = false;
let toastTimeout;
let priceFailureShown = false;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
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
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
  return body;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => elements.toast.classList.remove("visible"), 3200);
}

function visibleOffers() {
  const query = elements.search.value.trim().toLowerCase();
  const method = elements.paymentMethod.value;
  return state.offers
    .filter((offer) => !onlyTrc20 || offer.network === "TRC20")
    .filter((offer) => !method || offer.methods.includes(method))
    .filter((offer) => !query || `${offer.buyerName} ${offer.network} ${offer.methods.join(" ")}`.toLowerCase().includes(query));
}

function renderOffers() {
  const offers = visibleOffers();
  if (offers.length === 0) {
    const message = state.offers.length === 0
      ? "No buyer offers are listed yet. The admin can add buyer details and wallet addresses."
      : "Try another payment method or search term.";
    elements.offerList.innerHTML = `<div class="empty-state"><strong>No matching buyers</strong>${escapeHtml(message)}</div>`;
    return;
  }
  elements.offerList.innerHTML = offers.map((offer) => {
    const selected = state.selectedOffer?.id === offer.id;
    const wallet = `${offer.walletAddress.slice(0, 8)}…${offer.walletAddress.slice(-6)}`;
    return `
      <article class="offer-card${selected ? " selected" : ""}">
        <div class="buyer-cell">
          <span class="buyer-avatar">${escapeHtml(offer.buyerName.slice(0, 2).toUpperCase())}</span>
          <div class="buyer-info">
            <div class="buyer-name">${escapeHtml(offer.buyerName)}<span class="listed-mark" aria-label="Operator listed">OP</span></div>
            <div class="buyer-stats">Admin-listed <span>·</span> ${escapeHtml(offer.network)}</div>
            <div class="payment-tags">${offer.methods.map((method) => `<span class="payment-tag">${escapeHtml(method)}</span>`).join("")}</div>
          </div>
        </div>
        <div class="price-cell"><strong>${formatInr(offer.rateInr)}</strong><span>Limit ${formatInr(Number(offer.minUsdt) * offer.rateInr)} – ${formatInr(Number(offer.maxUsdt) * offer.rateInr)}</span></div>
        <div class="available-cell"><strong>${escapeHtml(offer.availableUsdt)} USDT</strong><span>${escapeHtml(offer.network)} · ${escapeHtml(wallet)}</span></div>
        <button type="button" class="sell-offer-button" data-offer-id="${offer.id}">${selected ? "Selected" : "Choose"}</button>
      </article>
    `;
  }).join("");
}

function updatePayout() {
  const offer = state.selectedOffer;
  const amount = Number(elements.amount.value);
  if (!offer || !Number.isFinite(amount) || amount <= 0) {
    elements.payout.textContent = "₹ —";
    elements.rateLabel.textContent = offer ? `1 USDT ≈ ${formatInr(offer.rateInr)}` : "Choose an offer";
    return;
  }
  elements.payout.textContent = formatInr(amount * offer.rateInr);
  elements.rateLabel.textContent = `1 USDT ≈ ${formatInr(offer.rateInr)}`;
}

function updatePaymentFields() {
  const method = elements.paymentMethod.value;
  elements.payoutUpi.hidden = method !== "UPI";
  elements.payoutBank.hidden = method !== "Bank Transfer";
}

function selectOffer(id) {
  state.selectedOffer = state.offers.find((offer) => offer.id === Number(id)) ?? null;
  const methods = state.selectedOffer?.methods ?? [];
  elements.paymentMethod.innerHTML = methods.length
    ? methods.map((method) => `<option value="${escapeHtml(method)}">${escapeHtml(method)}</option>`).join("")
    : '<option value="">Select a buyer first</option>';
  elements.paymentMethod.disabled = !state.selectedOffer;
  elements.reviewButton.disabled = !state.selectedOffer;
  elements.reviewButton.innerHTML = state.selectedOffer ? "Review sell order <span>→</span>" : "Choose a buyer <span>→</span>";
  if (state.selectedOffer) {
    elements.amount.min = state.selectedOffer.minUsdt;
    elements.amount.max = Math.min(Number(state.selectedOffer.maxUsdt), Number(state.selectedOffer.availableUsdt));
    elements.amountHint.textContent = `${state.selectedOffer.minUsdt}–${state.selectedOffer.maxUsdt} USDT · ${state.selectedOffer.availableUsdt} available`;
    updatePaymentFields();
  } else {
    elements.amountHint.textContent = "Choose an offer to see its limits";
    updatePaymentFields();
  }
  renderOffers();
  updatePayout();
}

async function loadOffers() {
  try {
    const result = await api("/api/offers");
    const selectedId = state.selectedOffer?.id;
    state.offers = result.offers;
    if (selectedId) {
      selectOffer(selectedId);
    } else {
      renderOffers();
      elements.reviewButton.disabled = true;
    }
  } catch (error) {
    elements.offerList.innerHTML = `<div class="empty-state"><strong>Offers could not load</strong>${escapeHtml(error.message)}</div>`;
  }
}

async function loadPrice() {
  const status = document.querySelector("#price-status");
  try {
    const result = await api("/api/price?currencies=inr");
    const price = result.prices.INR;
    const formatted = formatInr(price);
    document.querySelector("#market-price").textContent = formatted;
    document.querySelector("#hero-rate").textContent = formatted;
    document.querySelector("#price-source").textContent = result.source;
    document.querySelector("#price-updated").textContent = new Date(result.fetchedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    status.querySelector(".price-status-text").textContent = result.stale ? "Cached price · refresh failed" : "Live public price";
    status.classList.toggle("price-stale", result.stale);
    if (result.warning && !priceFailureShown) {
      showToast(result.warning);
      priceFailureShown = true;
    } else if (!result.stale) {
      priceFailureShown = false;
    }
  } catch (error) {
    document.querySelector("#market-price").textContent = "Unavailable";
    document.querySelector("#hero-rate").textContent = "Unavailable";
    document.querySelector("#price-updated").textContent = "No API response";
    status.querySelector(".price-status-text").textContent = "Price unavailable";
    status.classList.add("price-stale");
    if (!priceFailureShown) {
      showToast(error.message);
      priceFailureShown = true;
    }
  }
}

function payoutInfo() {
  const method = elements.paymentMethod.value;
  if (method === "UPI") return { vpa: document.querySelector("#upi-vpa").value };
  if (method === "Bank Transfer") {
    return {
      accountHolder: document.querySelector("#bank-holder").value,
      accountNumber: document.querySelector("#bank-account").value,
      ifsc: document.querySelector("#bank-ifsc").value,
    };
  }
  return {};
}

function showReview() {
  const offer = state.selectedOffer;
  const amount = Number(elements.amount.value);
  if (!offer || !Number.isFinite(amount) || amount < Number(offer.minUsdt) || amount > Number(offer.maxUsdt) || amount > Number(offer.availableUsdt)) {
    showToast("Enter an amount within the selected buyer’s limits.");
    elements.amount.focus();
    return;
  }
  if (!elements.paymentMethod.value) {
    showToast("Choose an accepted payout method.");
    return;
  }
  if (!document.querySelector("#upi-fields").hidden && !document.querySelector("#upi-vpa").reportValidity()) return;
  if (!document.querySelector("#bank-fields").hidden) {
    for (const id of ["#bank-holder", "#bank-account", "#bank-ifsc"]) {
      if (!document.querySelector(id).reportValidity()) return;
    }
  }
  document.querySelector("#dialog-buyer").textContent = offer.buyerName;
  document.querySelector("#dialog-amount").textContent = `${amount} USDT`;
  document.querySelector("#dialog-payout").textContent = formatInr(amount * offer.rateInr);
  document.querySelector("#dialog-network").textContent = offer.network;
  document.querySelector("#dialog-method").textContent = elements.paymentMethod.value;
  elements.riskCheck.checked = false;
  elements.confirmOrder.disabled = true;
  elements.orderPreview.hidden = false;
  elements.orderProgress.hidden = true;
  elements.orderDialog.showModal();
}

function setOrderControls(order) {
  document.querySelector("#order-status").textContent = order.status.replaceAll("_", " ");
  document.querySelector("#tx-form").hidden = order.status !== "awaiting_crypto";
  document.querySelector("#confirm-received").hidden = order.status !== "fiat_paid";
  document.querySelector("#dispute-order").hidden = !["crypto_sent", "crypto_verified", "fiat_paid"].includes(order.status);
  if (order.txHash) document.querySelector("#tx-hash").value = order.txHash;
}

function showOrder(result) {
  const { order } = result;
  state.order = order;
  state.orderToken = result.accessToken ?? sessionStorage.getItem(`orbit-order:${order.id}`);
  if (result.accessToken) {
    sessionStorage.setItem(`orbit-order:${order.id}`, result.accessToken);
    sessionStorage.setItem("orbit-active-order", order.id);
  }
  elements.reopenOrder.hidden = false;
  elements.reopenOrder.textContent = `Track order · ${order.id.slice(0, 8)}`;
  document.querySelector("#order-id").textContent = order.id;
  document.querySelector("#order-network").textContent = order.network;
  document.querySelector("#order-wallet").textContent = order.walletAddress;
  document.querySelector("#order-amount").textContent = `${order.amountUsdt} USDT`;
  setOrderControls(order);
  elements.orderPreview.hidden = true;
  elements.orderProgress.hidden = false;
  if (!elements.orderDialog.open) elements.orderDialog.showModal();
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(refreshOrder, 15000);
}

async function restoreOrder() {
  const orderId = sessionStorage.getItem("orbit-active-order");
  if (!orderId) return;
  const token = sessionStorage.getItem(`orbit-order:${orderId}`);
  if (!token) {
    sessionStorage.removeItem("orbit-active-order");
    return;
  }
  try {
    const result = await api(`/api/orders/${orderId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    state.order = result.order;
    state.orderToken = token;
    elements.reopenOrder.hidden = false;
    elements.reopenOrder.textContent = `Track order · ${orderId.slice(0, 8)}`;
    setOrderControls(state.order);
  } catch {
    sessionStorage.removeItem("orbit-active-order");
    sessionStorage.removeItem(`orbit-order:${orderId}`);
  }
}

async function createOrder() {
  if (!elements.riskCheck.checked) {
    showToast("Please confirm you checked the transfer details.");
    return;
  }
  const offer = state.selectedOffer;
  const body = {
    offerId: offer.id,
    amountUsdt: elements.amount.value,
    method: elements.paymentMethod.value,
    payoutDetails: payoutInfo(),
  };
  elements.confirmOrder.disabled = true;
  try {
    const result = await api("/api/orders", { method: "POST", body: JSON.stringify(body) });
    showOrder(result);
    await loadOffers();
  } catch (error) {
    elements.confirmOrder.disabled = false;
    showToast(error.message);
  }
}

async function refreshOrder() {
  if (!state.order || !state.orderToken) return;
  try {
    const result = await api(`/api/orders/${state.order.id}`, {
      headers: { Authorization: `Bearer ${state.orderToken}` },
    });
    state.order = result.order;
    setOrderControls(state.order);
    if (["completed", "cancelled"].includes(state.order.status)) clearInterval(state.pollTimer);
  } catch (error) {
    clearInterval(state.pollTimer);
    showToast(`Order status could not refresh: ${error.message}`);
  }
}

async function submitTransaction(event) {
  event.preventDefault();
  if (!state.order || !state.orderToken) return;
  const button = document.querySelector("#submit-tx");
  button.disabled = true;
  try {
    const result = await api(`/api/orders/${state.order.id}/crypto-tx`, {
      method: "POST",
      headers: { Authorization: `Bearer ${state.orderToken}` },
      body: JSON.stringify({ txHash: document.querySelector("#tx-hash").value.trim() }),
    });
    state.order = result.order;
    setOrderControls(state.order);
    showToast("Transaction submitted. Admin must verify it on-chain.");
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
}

async function orderAction(action, message) {
  if (!state.order || !state.orderToken) return;
  try {
    const result = await api(`/api/orders/${state.order.id}/${action}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${state.orderToken}` },
      body: JSON.stringify({}),
    });
    state.order = result.order;
    setOrderControls(state.order);
    showToast(message);
  } catch (error) {
    showToast(error.message);
  }
}

elements.offerList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-offer-id]");
  if (button) selectOffer(button.dataset.offerId);
});
elements.amount.addEventListener("input", updatePayout);
elements.paymentMethod.addEventListener("change", updatePaymentFields);
elements.search.addEventListener("input", renderOffers);
elements.networkFilter.addEventListener("click", () => {
  onlyTrc20 = !onlyTrc20;
  elements.networkFilter.setAttribute("aria-pressed", String(onlyTrc20));
  renderOffers();
});
document.querySelector("#max-button").addEventListener("click", () => {
  if (!state.selectedOffer) return showToast("Choose a buyer first.");
  elements.amount.value = String(Math.min(Number(state.selectedOffer.maxUsdt), Number(state.selectedOffer.availableUsdt)));
  updatePayout();
});
elements.reviewButton.addEventListener("click", showReview);
elements.riskCheck.addEventListener("change", () => { elements.confirmOrder.disabled = !elements.riskCheck.checked; });
elements.confirmOrder.addEventListener("click", createOrder);
document.querySelector("#tx-form").addEventListener("submit", submitTransaction);
document.querySelector("#confirm-received").addEventListener("click", () => orderAction("confirm-received", "You confirmed receipt of the INR payment."));
document.querySelector("#dispute-order").addEventListener("click", () => orderAction("dispute", "Order disputed. Contact the admin for manual support."));
elements.orderDialog.addEventListener("close", () => {
  clearInterval(state.pollTimer);
  if (state.order && !["completed", "cancelled"].includes(state.order.status)) {
    state.pollTimer = setInterval(refreshOrder, 15000);
  }
});
elements.reopenOrder.addEventListener("click", async () => {
  if (!state.order) await restoreOrder();
  if (!state.order) return showToast("No active order was found in this browser session.");
  elements.orderPreview.hidden = true;
  elements.orderProgress.hidden = false;
  setOrderControls(state.order);
  elements.orderDialog.showModal();
  refreshOrder();
});

renderOffers();
loadOffers();
loadPrice();
restoreOrder();
setInterval(loadPrice, 60_000);
setInterval(loadOffers, 15_000);
