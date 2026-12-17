const state = {
  intent: "buy",
  ads: [],
  selectedAd: null,
  spotInr: null,
  user: null,
  csrfToken: "",
  myAds: [],
  orders: [],
  activeOrder: null,
  editingAd: null,
  authMode: "login",
  refreshTimer: null,
};

const $ = (selector) => document.querySelector(selector);
const elements = {
  list: $("#offer-list"),
  amount: $("#trade-amount"),
  authDialog: $("#auth-dialog"),
  adDialog: $("#ad-dialog"),
  orderDialog: $("#order-dialog"),
  toast: $("#toast"),
};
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

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => elements.toast.classList.remove("visible"), 3600);
}

async function api(path, options = {}) {
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.method && options.method !== "GET" && state.csrfToken ? { "X-CSRF-Token": state.csrfToken } : {}),
    ...options.headers,
  };
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status}).`);
  return body;
}

function setIntent(intent) {
  state.intent = intent;
  state.selectedAd = null;
  document.querySelectorAll("[data-intent]").forEach((button) => {
    const active = button.dataset.intent === intent;
    button.classList.toggle("mode-selected", active);
    button.setAttribute("aria-pressed", String(active));
  });
  $("#quote-title").textContent = intent === "buy" ? "Buy USDT" : "Sell USDT";
  $(".quote-panel .input-label[for='trade-amount']").textContent = intent === "buy" ? "You receive" : "You sell";
  $("#trade-button").textContent = intent === "buy" ? "Choose an ad →" : "Choose an ad →";
  renderAds();
  updateQuote();
  loadMarket();
}

function filteredAds() {
  const search = $("#offer-search").value.trim().toLowerCase();
  const method = $("#method-filter").value;
  const network = $("#network-filter").value;
  return state.ads.filter((ad) =>
    (!method || ad.methods.includes(method)) &&
    (!network || ad.network === network) &&
    (!search || `${ad.displayName} ${ad.network} ${ad.methods.join(" ")}`.toLowerCase().includes(search)));
}

function renderAds() {
  const ads = filteredAds();
  if (!ads.length) {
    const reason = state.ads.length
      ? "Try another filter."
      : state.spotInr === null
        ? "Offers need the live CoinGecko price to calculate. The feed is currently unavailable."
        : "No matching community ads yet. Sign in and publish the first one.";
    elements.list.innerHTML = `<div class="empty-state"><strong>No ${state.intent} ads available</strong>${escapeHtml(reason)}</div>`;
    return;
  }
  elements.list.innerHTML = ads.map((ad) => {
    const selected = state.selectedAd?.id === ad.id;
    const makerRole = state.intent === "buy" ? "Seller" : "Buyer";
    return `
      <article class="offer-card${selected ? " selected" : ""}">
        <div class="buyer-cell">
          <span class="buyer-avatar">${escapeHtml(ad.displayName.slice(0, 2).toUpperCase())}</span>
          <div class="buyer-info">
            <div class="buyer-name">${escapeHtml(ad.displayName)} <span class="verified" aria-label="Email verified">✓</span></div>
            <div class="buyer-stats">${makerRole} ad <span>·</span> ${escapeHtml(ad.network)}</div>
            <div class="payment-tags">${ad.methods.map((method) => `<span class="payment-tag">${escapeHtml(method)}</span>`).join("")}</div>
          </div>
        </div>
        <div class="price-cell"><strong>${formatInr(ad.rateInr)}</strong><span>Limit ${formatInr(Number(ad.minUsdt) * ad.rateInr)} – ${formatInr(Number(ad.maxUsdt) * ad.rateInr)}</span></div>
        <div class="available-cell"><strong>${escapeHtml(ad.availableUsdt)} USDT</strong><span>${escapeHtml(ad.network)} · ${ad.marginPct >= 0 ? "+" : ""}${Number(ad.marginPct).toFixed(2)}%</span></div>
        <button type="button" class="sell-offer-button" data-ad-id="${ad.id}">${state.intent === "buy" ? "Buy" : "Sell"}</button>
      </article>
    `;
  }).join("");
}

function updateQuote() {
  const ad = state.selectedAd;
  const amount = Number(elements.amount.value);
  $("#payout").textContent = ad && Number.isFinite(amount) && amount > 0 ? formatInr(amount * ad.rateInr) : "₹ —";
  $("#rate-label").textContent = ad ? `1 USDT ≈ ${formatInr(ad.rateInr)}` : "Choose an ad";
  $("#amount-hint").textContent = ad
    ? `${ad.minUsdt}–${ad.maxUsdt} USDT · ${ad.availableUsdt} available`
    : "Choose an ad to see its limits";
  $("#trade-button").disabled = !ad;
}

async function loadMarket() {
  const params = new URLSearchParams({ intent: state.intent });
  if ($("#network-filter").value) params.set("network", $("#network-filter").value);
  try {
    const result = await api(`/api/market?${params}`);
    const selectedId = state.selectedAd?.id;
    state.ads = result.ads;
    state.spotInr = result.spotInr;
    if (selectedId) state.selectedAd = state.ads.find((ad) => ad.id === selectedId) ?? null;
    renderAds();
    updateQuote();
  } catch (error) {
    state.ads = [];
    state.spotInr = null;
    renderAds();
    updateQuote();
  }
}

async function loadPrice() {
  const status = $("#price-status");
  try {
    const result = await api("/api/price?currencies=inr");
    const formatted = formatInr(result.prices.INR);
    $("#market-price").textContent = formatted;
    $("#hero-rate").textContent = formatted;
    $("#price-source").textContent = result.source;
    $("#price-updated").textContent = new Date(result.fetchedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    status.querySelector(".price-status-text").textContent = result.stale ? "Cached price · refresh failed" : "Live public price";
    status.classList.toggle("price-stale", result.stale);
  } catch (error) {
    $("#market-price").textContent = "Unavailable";
    $("#hero-rate").textContent = "Unavailable";
    $("#price-updated").textContent = "No API response";
    status.querySelector(".price-status-text").textContent = "Price unavailable";
    status.classList.add("price-stale");
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isRegister = mode === "register";
  const isReset = mode === "reset";
  const isRecover = mode === "recover";
  elements.authDialog.dataset.mode = mode;
  $("#auth-title").textContent = isRegister ? "Create account." : isReset ? "Choose a new password." : isRecover ? "Reset your password." : "Welcome back.";
  $("#auth-copy").textContent = isRegister
    ? "Join the community and start trading P2P on your terms."
    : isReset
      ? "Choose a strong password you have not used before."
      : isRecover
        ? "Enter your email and we’ll send a secure reset link."
        : "Sign in to manage your ads and P2P orders.";
  $("#display-name-wrap").hidden = !isRegister;
  $("#auth-display-name").required = isRegister;
  $("#auth-email-wrap").hidden = isReset;
  $("#auth-email").required = !isReset;
  $("#auth-password-wrap").hidden = isRecover;
  $("#auth-password").required = !isRecover;
  $("#auth-password").autocomplete = isRegister || isReset ? "new-password" : "current-password";
  $("#auth-confirm-wrap").hidden = !isRegister;
  $("#auth-confirm-password").required = isRegister;
  $("#auth-forgot-button").hidden = isRegister || isReset || isRecover;
  $("#auth-submit").innerHTML = `${isRegister ? "Create account" : isReset ? "Update password" : isRecover ? "Send reset link" : "Sign in"} <span>→</span>`;
  $("#auth-visual-kicker").textContent = isRegister ? "ALREADY WITH US?" : "NEW TO ORBIT P2P?";
  $("#auth-visual-title").textContent = isRegister ? "Welcome back!" : "Hello, trader!";
  $("#auth-visual-copy").textContent = isRegister
    ? "Sign in to manage your ads and keep your P2P trades in one place."
    : "Create your account to post offers and explore the community market.";
  $("#auth-mode-button").textContent = isRegister ? "Sign in" : "Create account";
  $("#auth-error").textContent = "";
}

function showAuth(mode = "login") {
  setAuthMode(mode);
  if (!elements.authDialog.open) elements.authDialog.showModal();
}

function setUser(user, csrfToken = "") {
  state.user = user;
  state.csrfToken = csrfToken;
  $("#auth-button").textContent = user ? `Sign out · ${user.displayName}` : "Sign in";
  $("#post-ad-button").textContent = "＋ Post an ad";
  $("#workspace").hidden = !user;
  $("#workspace-link").hidden = !user;
  if (user) loadWorkspace();
}

async function loadWorkspace() {
  if (!state.user) return;
  try {
    const [ads, orders] = await Promise.all([api("/api/user/ads"), api("/api/user/orders")]);
    state.myAds = ads.ads;
    state.orders = orders.orders;
    renderWorkspace();
  } catch (error) {
    if (error.message.includes("Sign in")) setUser(null);
    else showToast(error.message);
  }
}

function renderWorkspace() {
  $("#my-ad-count").textContent = `${state.myAds.length} ads`;
  $("#my-order-count").textContent = `${state.orders.length} orders`;
  $("#my-ads").innerHTML = state.myAds.length ? state.myAds.map((ad) => `
    <article class="workspace-item">
      <div><strong>${ad.side === "buy" ? "Buy" : "Sell"} USDT · ${escapeHtml(ad.network)}</strong><small>${escapeHtml(ad.availableUsdt)} available · ${ad.rateInr === null ? "Price unavailable" : formatInr(ad.rateInr)} · ${ad.active ? "Published" : "Paused"}</small></div>
      <div class="workspace-actions"><button type="button" data-edit-ad="${ad.id}">Edit</button>${ad.active ? `<button type="button" data-deactivate-ad="${ad.id}">Pause</button>` : ""}</div>
    </article>
  `).join("") : '<p class="workspace-empty">No ads yet. Post an ad to appear in the marketplace.</p>';
  $("#my-orders").innerHTML = state.orders.length ? state.orders.map((order) => `
    <button type="button" class="workspace-item order-link" data-open-order="${order.id}">
      <span><strong>${order.intent === "buy" ? "Buy" : "Sell"} ${escapeHtml(order.amountUsdt)} USDT · ${escapeHtml(order.counterpartyName)}</strong><small>${formatInr(order.payoutInr)} · ${escapeHtml(order.network)}</small></span>
      <span class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(order.status.replaceAll("_", " "))}</span>
    </button>
  `).join("") : '<p class="workspace-empty">Your P2P orders will appear here.</p>';
}

function updateAdSideFields() {
  const buy = $("#ad-side").value === "buy";
  $("#ad-wallet-fields").hidden = !buy;
  $("#ad-payout-fields").hidden = buy;
  const wallet = $("#ad-form [name='walletAddress']");
  wallet.required = buy;
  $("#ad-form [name='upiVpa']").required = !buy && $("#ad-form [name='methods'][value='UPI']").checked;
  $("#ad-form [name='bankHolder']").required = !buy && $("#ad-form [name='methods'][value='Bank Transfer']").checked;
}

function openAdDialog(ad = null) {
  if (!state.user) return showAuth("login");
  state.editingAd = ad;
  const form = $("#ad-form");
  form.reset();
  $("#ad-error").textContent = "";
  if (ad) {
    form.elements.side.value = ad.side;
    form.elements.network.value = ad.network;
    form.elements.walletAddress.value = ad.walletAddress ?? "";
    form.elements.marginPct.value = ad.marginPct;
    form.elements.minUsdt.value = ad.minUsdt;
    form.elements.maxUsdt.value = ad.maxUsdt;
    form.elements.availableUsdt.value = ad.availableUsdt;
    form.querySelectorAll('[name="methods"]').forEach((input) => { input.checked = ad.methods.includes(input.value); });
    const details = ad.payoutDetails ?? {};
    form.elements.upiVpa.value = details.UPI?.vpa ?? "";
    form.elements.bankHolder.value = details["Bank Transfer"]?.accountHolder ?? "";
    form.elements.bankAccount.value = details["Bank Transfer"]?.accountNumber ?? "";
    form.elements.bankIfsc.value = details["Bank Transfer"]?.ifsc ?? "";
  }
  $("#ad-dialog h2").textContent = ad ? "Edit your ad." : "Post an ad.";
  $("#ad-submit").innerHTML = `${ad ? "Save changes" : "Publish ad"} <span>→</span>`;
  updateAdSideFields();
  elements.adDialog.showModal();
}

function adPayload(form) {
  const data = new FormData(form);
  const methods = data.getAll("methods");
  const payload = {
    side: data.get("side"),
    network: data.get("network"),
    marginPct: data.get("marginPct"),
    minUsdt: data.get("minUsdt"),
    maxUsdt: data.get("maxUsdt"),
    availableUsdt: data.get("availableUsdt"),
    methods,
  };
  if (payload.side === "buy") payload.walletAddress = data.get("walletAddress");
  else {
    payload.payoutDetails = {};
    if (methods.includes("UPI")) payload.payoutDetails.upi = { vpa: data.get("upiVpa") };
    if (methods.includes("Bank Transfer")) {
      payload.payoutDetails.bank = {
        accountHolder: data.get("bankHolder"),
        accountNumber: data.get("bankAccount"),
        ifsc: data.get("bankIfsc"),
      };
    }
  }
  return payload;
}

function startTrade(ad) {
  state.selectedAd = ad;
  updateQuote();
  renderAds();
  if (!state.user) {
    showToast("Sign in to create a P2P order.");
    showAuth("login");
    return;
  }
  $("#order-error").textContent = "";
  const form = $("#order-form");
  form.reset();
  $("#order-create-panel").hidden = false;
  $("#order-progress").hidden = true;
  $("#order-title").textContent = `${state.intent === "buy" ? "Buy" : "Sell"} USDT.`;
  const detailsLabel = state.intent === "buy" ? "Seller payout method" : "Buyer receive wallet";
  $("#order-ad-summary").innerHTML = `
    <div><span>Counterparty</span><strong>${escapeHtml(ad.displayName)}</strong></div>
    <div><span>Rate</span><strong>${formatInr(ad.rateInr)} / USDT</strong></div>
    <div><span>Network</span><strong>${escapeHtml(ad.network)}</strong></div>
    <div><span>${detailsLabel}</span><strong>${state.intent === "buy" ? "Shown after order" : "Shown after order"}</strong></div>
  `;
  $("#order-method").innerHTML = ad.methods.map((method) => `<option value="${escapeHtml(method)}">${escapeHtml(method)}</option>`).join("");
  $("#order-wallet-field").hidden = state.intent !== "buy";
  $("#order-payout-fields").hidden = state.intent !== "sell";
  form.elements.walletAddress.required = state.intent === "buy";
  updateOrderPaymentFields();
  elements.orderDialog.showModal();
}

function updateOrderPaymentFields() {
  const method = $("#order-method").value;
  const sell = state.intent === "sell";
  $("#order-payout-fields").hidden = !sell;
  $("#order-upi-field").hidden = !sell || method !== "UPI";
  $("#order-bank-fields").hidden = !sell || method !== "Bank Transfer";
  $("#order-form [name='upiVpa']").required = sell && method === "UPI";
  $("#order-form [name='bankHolder']").required = sell && method === "Bank Transfer";
  $("#order-form [name='bankAccount']").required = sell && method === "Bank Transfer";
  $("#order-form [name='bankIfsc']").required = sell && method === "Bank Transfer";
}

function orderActionButtons(order) {
  const buttons = [];
  const actorBuyer = order.isBuyer;
  if (order.intent === "buy" && actorBuyer && order.status === "awaiting_fiat") buttons.push(["fiat_paid", "I sent the INR payment"]);
  if (order.intent === "sell" && !actorBuyer && order.status === "awaiting_crypto") buttons.push(["crypto_sent", "I sent the USDT"]);
  if (order.intent === "buy" && !actorBuyer && order.status === "fiat_paid") buttons.push(["crypto_sent", "I sent the USDT"]);
  if (order.intent === "sell" && actorBuyer && order.status === "crypto_sent") buttons.push(["fiat_paid", "I sent the INR payment"]);
  if (order.intent === "buy" && actorBuyer && order.status === "crypto_sent") buttons.push(["complete", "Confirm USDT received"]);
  if (order.intent === "sell" && !actorBuyer && order.status === "fiat_paid") buttons.push(["complete", "Confirm INR received"]);
  if (((order.intent === "buy" && actorBuyer && order.status === "awaiting_fiat") ||
    (order.intent === "sell" && !actorBuyer && order.status === "awaiting_crypto"))) buttons.push(["cancel", "Cancel order"]);
  if (!["completed", "cancelled", "disputed"].includes(order.status)) buttons.push(["dispute", "Report a problem"]);
  return buttons;
}

function showOrder(order) {
  state.activeOrder = order;
  const isBuyer = order.isBuyer;
  const payout = order.payoutDetails;
  let payoutDisplay = "";
  if (payout.type === "UPI") payoutDisplay = payout.vpa;
  else payoutDisplay = `${payout.accountHolder} · A/C ${payout.accountNumber} · IFSC ${payout.ifsc}`;
  $("#order-create-panel").hidden = true;
  $("#order-progress").hidden = false;
  $("#order-title").textContent = `Order ${order.id.slice(0, 8)}.`;
  $("#order-details").innerHTML = `
    <div><span>Counterparty</span><strong>${escapeHtml(order.counterpartyName)}</strong></div>
    <div><span>Trade</span><strong>${order.intent === "buy" ? "Buy" : "Sell"} ${escapeHtml(order.amountUsdt)} USDT</strong></div>
    <div><span>INR estimate</span><strong>${formatInr(order.payoutInr)}</strong></div>
    <div><span>Payment method</span><strong>${escapeHtml(order.method)}</strong></div>
    <div><span>USDT network</span><strong>${escapeHtml(order.network)}</strong></div>
    <div><span>USDT recipient</span><strong class="wallet-address">${escapeHtml(order.walletAddress)}</strong></div>
    <div><span>Seller payout details</span><strong>${escapeHtml(payoutDisplay)}</strong></div>
    <div><span>Status</span><strong class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(order.status.replaceAll("_", " "))}</strong></div>
    ${order.txHash ? `<div><span>Transaction hash</span><strong class="wallet-address">${escapeHtml(order.txHash)}</strong></div>` : ""}
  `;
  const actionContainer = $("#order-actions");
  const actions = orderActionButtons(order);
  actionContainer.innerHTML = actions.map(([action, label]) => {
    if (action === "crypto_sent") return `
      <form class="tx-form order-action-form" data-action="crypto_sent">
        <label class="input-label">USDT transaction hash<input class="form-control" name="txHash" minlength="64" maxlength="66" pattern="(0x)?[a-fA-F0-9]{64}" required placeholder="Paste the on-chain hash" /></label>
        <button class="primary-button" type="submit">${label} <span>→</span></button>
      </form>`;
    return `<button type="button" class="${action === "dispute" || action === "cancel" ? "secondary-button" : "primary-button"}" data-order-action="${action}">${label}${action === "dispute" ? "" : " →"}</button>`;
  }).join("");
  if (!actions.length) actionContainer.innerHTML = '<p class="dialog-copy">No action is available for your role at this stage. Refresh your workspace to see status updates.</p>';
  $("#order-copy").textContent = isBuyer
    ? "Verify the seller’s payout details before payment. Only confirm receipt after checking your wallet."
    : "Verify the recipient wallet and network before sending. Only confirm fiat after checking your bank directly.";
  elements.orderDialog.showModal();
}

async function createOrder(event) {
  event.preventDefault();
  if (!$("#order-risk-check").checked) return showToast("Please confirm you understand direct-transfer risks.");
  const form = $("#order-form");
  const data = new FormData(form);
  const body = {
    intent: state.intent,
    adId: state.selectedAd.id,
    amountUsdt: data.get("amountUsdt"),
    method: data.get("method"),
  };
  if (state.intent === "buy") body.walletAddress = data.get("walletAddress");
  else if (data.get("method") === "UPI") body.payoutDetails = { vpa: data.get("upiVpa") };
  else {
    body.payoutDetails = {
      accountHolder: data.get("bankHolder"),
      accountNumber: data.get("bankAccount"),
      ifsc: data.get("bankIfsc"),
    };
  }
  $("#order-submit").disabled = true;
  try {
    const result = await api("/api/user/orders", { method: "POST", body: JSON.stringify(body) });
    showOrder(result.order);
    await Promise.all([loadMarket(), loadWorkspace()]);
    showToast("Order created. Review the direct-transfer details carefully.");
  } catch (error) {
    $("#order-error").textContent = error.message;
  } finally {
    $("#order-submit").disabled = false;
  }
}

async function performOrderAction(action, txHash = undefined) {
  const order = state.activeOrder;
  if (!order) return;
  try {
    const result = await api(`/api/user/orders/${order.id}/action`, {
      method: "POST",
      body: JSON.stringify({ action, ...(txHash ? { txHash } : {}) }),
    });
    showOrder(result.order);
    await loadWorkspace();
    showToast("Order updated.");
  } catch (error) {
    showToast(error.message);
  }
}

async function openSavedOrder(id) {
  try {
    const result = await api(`/api/user/orders/${id}`);
    showOrder(result.order);
  } catch (error) {
    showToast(error.message);
  }
}

async function updatePriceDisplay() {
  await Promise.all([loadPrice(), loadMarket()]);
}

$("#auth-button").addEventListener("click", async () => {
  if (!state.user) return showAuth("login");
  try {
    await api("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
    setUser(null);
    state.myAds = [];
    state.orders = [];
    renderWorkspace();
    showToast("You have signed out.");
  } catch (error) {
    showToast(error.message);
  }
});

$("#auth-mode-button").addEventListener("click", () => setAuthMode(state.authMode === "register" ? "login" : "register"));
$("#auth-forgot-button").addEventListener("click", () => setAuthMode("recover"));
$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.authMode === "register" && $("#auth-password").value !== $("#auth-confirm-password").value) {
    $("#auth-error").textContent = "The passwords do not match.";
    return;
  }
  const body = {
    email: $("#auth-email").value.trim(),
    password: $("#auth-password").value,
  };
  const register = state.authMode === "register";
  const recover = state.authMode === "recover";
  const reset = state.authMode === "reset";
  if (register) body.displayName = $("#auth-display-name").value.trim();
  $("#auth-submit").disabled = true;
  $("#auth-error").textContent = "";
  try {
    if (register) {
      const result = await api("/api/auth/register", { method: "POST", body: JSON.stringify(body) });
      elements.authDialog.close();
      showToast(result.message);
    } else if (recover) {
      const result = await api("/api/auth/recover", {
        method: "POST",
        body: JSON.stringify({ email: body.email }),
      });
      elements.authDialog.close();
      showToast(result.message);
    } else if (reset) {
      const result = await api("/api/auth/password", { method: "PUT", body: JSON.stringify({ password: body.password }) });
      elements.authDialog.close();
      showToast(result.message);
      setAuthMode("login");
    } else {
      const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(body) });
      setUser(result.user, result.csrfToken);
      elements.authDialog.close();
      showToast(`Welcome, ${result.user.displayName}.`);
    }
  } catch (error) {
    $("#auth-error").textContent = error.message;
  } finally {
    $("#auth-submit").disabled = false;
  }
});

$("#post-ad-button").addEventListener("click", () => openAdDialog());
$("#ad-side").addEventListener("change", updateAdSideFields);
$("#ad-form").querySelectorAll('[name="methods"]').forEach((checkbox) => checkbox.addEventListener("change", updateAdSideFields));
$("#ad-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#ad-submit");
  submit.disabled = true;
  $("#ad-error").textContent = "";
  try {
    const id = state.editingAd?.id;
    const result = await api(id ? `/api/user/ads/${id}` : "/api/user/ads", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(adPayload(event.currentTarget)),
    });
    elements.adDialog.close();
    showToast(id ? "Ad updated and published." : "Your ad is live.");
    await Promise.all([loadWorkspace(), loadMarket()]);
    if (result.ad) state.myAds = [result.ad, ...state.myAds.filter((ad) => ad.id !== result.ad.id)];
    renderWorkspace();
  } catch (error) {
    $("#ad-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

$("#my-ads").addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-edit-ad]");
  const pause = event.target.closest("[data-deactivate-ad]");
  if (edit) openAdDialog(state.myAds.find((ad) => ad.id === Number(edit.dataset.editAd)));
  if (pause) {
    try {
      await api(`/api/user/ads/${pause.dataset.deactivateAd}`, { method: "DELETE" });
      await Promise.all([loadWorkspace(), loadMarket()]);
      showToast("Your ad is paused.");
    } catch (error) { showToast(error.message); }
  }
});

$("#my-orders").addEventListener("click", (event) => {
  const button = event.target.closest("[data-open-order]");
  if (button) openSavedOrder(button.dataset.openOrder);
});

$("#offer-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-ad-id]");
  if (!button) return;
  const ad = state.ads.find((candidate) => candidate.id === Number(button.dataset.adId));
  if (ad) startTrade(ad);
});
document.querySelectorAll("[data-intent]").forEach((button) => button.addEventListener("click", () => setIntent(button.dataset.intent)));
$("#offer-search").addEventListener("input", renderAds);
$("#method-filter").addEventListener("change", renderAds);
$("#network-filter").addEventListener("change", loadMarket);
elements.amount.addEventListener("input", updateQuote);
$("#max-button").addEventListener("click", () => {
  if (!state.selectedAd) return showToast("Choose an ad first.");
  elements.amount.value = Math.min(Number(state.selectedAd.maxUsdt), Number(state.selectedAd.availableUsdt));
  updateQuote();
});
$("#trade-button").addEventListener("click", () => state.selectedAd && startTrade(state.selectedAd));
$("#order-method").addEventListener("change", updateOrderPaymentFields);
$("#order-risk-check").addEventListener("change", (event) => { $("#order-submit").disabled = !event.currentTarget.checked; });
$("#order-form").addEventListener("submit", createOrder);
$("#order-actions").addEventListener("submit", (event) => {
  const form = event.target.closest('[data-action="crypto_sent"]');
  if (!form) return;
  event.preventDefault();
  performOrderAction("crypto_sent", new FormData(form).get("txHash"));
});
$("#order-actions").addEventListener("click", (event) => {
  const button = event.target.closest("[data-order-action]");
  if (button) performOrderAction(button.dataset.orderAction);
});
$("#workspace-link").addEventListener("click", () => $("#workspace").scrollIntoView({ behavior: "smooth" }));

async function initialize() {
  const callbackParams = new URLSearchParams(location.hash.slice(1));
  const accessToken = callbackParams.get("access_token");
  const refreshToken = callbackParams.get("refresh_token");
  if (location.pathname === "/verify" && accessToken && refreshToken) {
    try {
      const result = await api("/api/auth/exchange", {
        method: "POST",
        body: JSON.stringify({
          accessToken,
          refreshToken,
          expiresIn: Number(callbackParams.get("expires_in")),
        }),
      });
      history.replaceState(null, "", "/");
      setUser(result.user, result.csrfToken);
      if (callbackParams.get("type") === "recovery") {
        showAuth("reset");
        showToast("Email verified. Choose a new password.");
      } else {
        showToast("Email verified. Welcome to Orbit P2P.");
      }
    } catch (error) {
      showToast(error.message);
      history.replaceState(null, "", "/");
    }
  } else if (location.pathname === "/verify" && callbackParams.get("error_description")) {
    showToast(callbackParams.get("error_description"));
    history.replaceState(null, "", "/");
  }
  try {
    const session = await api("/api/auth/me");
    setUser(session.user, session.csrfToken);
  } catch {
    setUser(null);
  }
  await updatePriceDisplay();
  renderAds();
  setInterval(updatePriceDisplay, 60_000);
  state.refreshTimer = setInterval(() => {
    loadMarket();
    if (state.user) loadWorkspace();
  }, 20_000);
}

setAuthMode("login");
updateAdSideFields();
initialize();
