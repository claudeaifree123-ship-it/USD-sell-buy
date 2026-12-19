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

const copy = {
  buy: "USDT ይግዙ",
  sell: "USDT ይሽጡ",
  chooseAd: "ማስታወቂያ ይምረጡ",
  seller: "ሻጭ",
  buyer: "ገዢ",
  noAds: "ማስታወቂያ አልተገኘም",
  signIn: "ግባ",
  signOut: "ውጣ",
  createAccount: "መለያ ፍጠር",
  postAd: "＋ ማስታወቂያ ያስገቡ",
};

const orderStatuses = {
  awaiting_fiat: "የብር ክፍያ በመጠባበቅ ላይ",
  awaiting_crypto: "የUSDT ዝውውር በመጠባበቅ ላይ",
  fiat_paid: "ብር ተከፍሏል",
  crypto_sent: "USDT ተልኳል",
  crypto_verified: "USDT ተረጋግጧል",
  completed: "ተጠናቋል",
  cancelled: "ተሰርዟል",
  disputed: "ችግር ተመዝግቧል",
};

const translatedErrors = new Map([
  ["Email or password is incorrect.", "የኢሜይል አድራሻው ወይም የይለፍ ቃሉ ትክክል አይደለም።"],
  ["Verify your email address before signing in.", "ከመግባትዎ በፊት ኢሜይልዎን ያረጋግጡ።"],
  ["Sign in to continue.", "ለመቀጠል ይግቡ።"],
  ["Sign in to create a P2P order.", "የP2P ትዕዛዝ ለመፍጠር ይግቡ።"],
  ["Please confirm you understand direct-transfer risks.", "የቀጥታ ዝውውር አደጋውን መረዳትዎን ያረጋግጡ።"],
  ["The passwords do not match.", "የይለፍ ቃሎቹ አይዛመዱም።"],
  ["Choose an ad first.", "መጀመሪያ ማስታወቂያ ይምረጡ።"],
  ["Your ad is paused.", "ማስታወቂያዎ ታግዷል።"],
  ["Order updated.", "ትዕዛዙ ተዘምኗል።"],
  ["You have signed out.", "ከመለያዎ ወጥተዋል።"],
  ["Price unavailable", "ዋጋው አልተገኘም"],
  ["This ad is no longer available.", "ይህ ማስታወቂያ ከእንግዲህ አይገኝም።"],
  ["You cannot create an order from your own ad.", "ከራስዎ ማስታወቂያ ትዕዛዝ መፍጠር አይችሉም።"],
  ["This ad does not match your selected trade direction.", "ይህ ማስታወቂያ ከመረጡት የግብይት አቅጣጫ ጋር አይዛመድም።"],
  ["Choose a payment method accepted by this ad.", "በዚህ ማስታወቂያ የሚቀበለውን የክፍያ ዘዴ ይምረጡ።"],
  ["That transaction hash is already linked to an order.", "ይህ የግብይት ሃሽ ከሌላ ትዕዛዝ ጋር ተያይዟል።"],
  ["Enter a valid 64-character transaction hash.", "ትክክለኛ 64 ቁምፊ ያለው የግብይት ሃሽ ያስገቡ።"],
  ["Enter a valid email address.", "ትክክለኛ የኢሜይል አድራሻ ያስገቡ።"],
  ["Display name must be 2–32 characters.", "የሚታየው ስም ከ2 እስከ 32 ቁምፊ መሆን አለበት።"],
  ["Password must be 12–128 characters.", "የይለፍ ቃሉ ከ12 እስከ 128 ቁምፊ መሆን አለበት።"],
  ["Enter a valid email and password.", "ትክክለኛ ኢሜይል አድራሻና የይለፍ ቃል ያስገቡ።"],
  ["Your Supabase session expired. Sign in again.", "የመግቢያ ጊዜዎ አልቋል። እንደገና ይግቡ።"],
]);

function translateError(message) {
  if (translatedErrors.has(message)) return translatedErrors.get(message);
  if (message.startsWith("Request failed")) return "ጥያቄው አልተሳካም። እባክዎ እንደገና ይሞክሩ።";
  if (message.startsWith("Supabase authentication is not configured")) return "የመለያ አገልግሎቱ ገና አልተዘጋጀም። እባክዎ አስተዳዳሪውን ያነጋግሩ።";
  if (message.startsWith("Supabase request failed")) return "የመለያ አገልግሎቱን ማግኘት አልተቻለም። ቆይተው እንደገና ይሞክሩ።";
  if (message.startsWith("Too many ")) return "ብዙ ጊዜ ሞክረዋል። እባክዎ ቆይተው እንደገና ይሞክሩ።";
  if (message.startsWith("Amount is outside")) return "የUSDT መጠኑ ከማስታወቂያው ገደብ ወይም ከቀሪ መጠኑ ውጭ ነው።";
  if (message.startsWith("Enter a valid TRC20") || message.startsWith("Enter a valid ERC20") || message.startsWith("Enter a valid BEP20")) {
    return "USDT የሚቀበሉበትን ትክክለኛ አድራሻ ያስገቡ።";
  }
  if (message.startsWith("Wallet address does not match")) return "የwallet አድራሻው ከተመረጠው ኔትወርክ ጋር አይዛመድም።";
  if (message.startsWith("This action is not allowed")) return "ይህ እርምጃ በአሁኑ የትዕዛዝ ሁኔታ አይፈቀድም።";
  if (message.startsWith("Cannot ")) return "ይህ እርምጃ በአሁኑ የትዕዛዝ ሁኔታ አይቻልም።";
  return message;
}

function statusLabel(status) {
  return orderStatuses[status] ?? status.replaceAll("_", " ");
}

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
  $("#quote-title").textContent = intent === "buy" ? copy.buy : copy.sell;
  $(".quote-panel .input-label[for='trade-amount']").textContent = intent === "buy" ? "የሚቀበሉት" : "የሚሸጡት";
  $("#trade-button").innerHTML = `${copy.chooseAd} <span>←</span>`;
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
      ? "ሌላ ማጣሪያ ይምረጡ።"
      : state.spotInr === null
        ? "ማስታወቂያዎችን ለማስላት የቀጥታ CoinGecko ዋጋ ያስፈልጋል። አሁን የዋጋ መረጃው የለም።"
        : "ተስማሚ ማስታወቂያ የለም። ይግቡና የመጀመሪያውን ያስገቡ።";
    elements.list.innerHTML = `<div class="empty-state"><strong>${copy.noAds}</strong>${escapeHtml(reason)}</div>`;
    return;
  }
  elements.list.innerHTML = ads.map((ad) => {
    const selected = state.selectedAd?.id === ad.id;
    const makerRole = state.intent === "buy" ? copy.seller : copy.buyer;
    return `
      <article class="offer-card${selected ? " selected" : ""}">
        <div class="buyer-cell">
          <span class="buyer-avatar">${escapeHtml(ad.displayName.slice(0, 2).toUpperCase())}</span>
          <div class="buyer-info">
            <div class="buyer-name">${escapeHtml(ad.displayName)} <span class="verified" aria-label="ኢሜይል ተረጋግጧል">✓</span></div>
            <div class="buyer-stats">${makerRole} · ${escapeHtml(ad.network)}</div>
            <div class="payment-tags">${ad.methods.map((method) => `<span class="payment-tag">${method === "Bank Transfer" ? "የባንክ ዝውውር" : escapeHtml(method)}</span>`).join("")}</div>
          </div>
        </div>
        <div class="price-cell"><strong>${formatInr(ad.rateInr)}</strong><span>ገደብ ${formatInr(Number(ad.minUsdt) * ad.rateInr)} – ${formatInr(Number(ad.maxUsdt) * ad.rateInr)}</span></div>
        <div class="available-cell"><strong>${escapeHtml(ad.availableUsdt)} USDT</strong><span>${escapeHtml(ad.network)} · ${ad.marginPct >= 0 ? "+" : ""}${Number(ad.marginPct).toFixed(2)}%</span></div>
        <button type="button" class="sell-offer-button" data-ad-id="${ad.id}">${state.intent === "buy" ? "ግዛ" : "ሽጥ"}</button>
      </article>
    `;
  }).join("");
}

function updateQuote() {
  const ad = state.selectedAd;
  const amount = Number(elements.amount.value);
  $("#payout").textContent = ad && Number.isFinite(amount) && amount > 0 ? formatInr(amount * ad.rateInr) : "₹ —";
  $("#rate-label").textContent = ad ? `1 USDT ≈ ${formatInr(ad.rateInr)}` : copy.chooseAd;
  $("#amount-hint").textContent = ad
    ? `${ad.minUsdt}–${ad.maxUsdt} USDT · ${ad.availableUsdt} ይገኛል`
    : "ገደቡን ለማየት ማስታወቂያ ይምረጡ";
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
    status.querySelector(".price-status-text").textContent = result.stale ? "የተቀመጠ ዋጋ · ማደስ አልተሳካም" : "የቀጥታ የገበያ ዋጋ";
    status.classList.toggle("price-stale", result.stale);
  } catch (error) {
    $("#market-price").textContent = "አልተገኘም";
    $("#hero-rate").textContent = "አልተገኘም";
    $("#price-updated").textContent = "የAPI ምላሽ የለም";
    status.querySelector(".price-status-text").textContent = "ዋጋው አልተገኘም";
    status.classList.add("price-stale");
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isRegister = mode === "register";
  const isReset = mode === "reset";
  const isRecover = mode === "recover";
  elements.authDialog.dataset.mode = mode;
  $("#auth-title").textContent = isRegister ? "መለያ ይፍጠሩ" : isReset ? "አዲስ የይለፍ ቃል ይምረጡ" : isRecover ? "የይለፍ ቃልዎን ያድሱ" : "እንኳን ደህና መጡ";
  $("#auth-copy").textContent = isRegister
    ? "ከማህበረሰቡ ጋር ይቀላቀሉና P2P ግብይት ይጀምሩ።"
    : isReset
      ? "ከዚህ በፊት ያልተጠቀሙበትን ጠንካራ የይለፍ ቃል ይምረጡ።"
      : isRecover
        ? "ኢሜይልዎን ያስገቡ፤ የማደሻ አገናኝ እንልክልዎታለን።"
        : "ማስታወቂያዎችዎንና የP2P ትዕዛዞችዎን ለማስተዳደር ይግቡ።";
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
  $("#auth-submit").innerHTML = `${isRegister ? "መለያ ፍጠር" : isReset ? "የይለፍ ቃሉን አድስ" : isRecover ? "የማደሻ አገናኝ ላክ" : "ግባ"} <span>←</span>`;
  $("#auth-visual-kicker").textContent = isRegister ? "ቀድሞውኑ ተጠቃሚ ነዎት?" : "አዲስ ተጠቃሚ ነዎት?";
  $("#auth-visual-title").textContent = isRegister ? "እንኳን ተመለሱ!" : "ሰላም ነጋዴ!";
  $("#auth-visual-copy").textContent = isRegister
    ? "ማስታወቂያዎችዎንና የP2P ግብይቶችዎን ለማስተዳደር ይግቡ።"
    : "ማስታወቂያ ለማስገባትና ገበያውን ለመጠቀም መለያ ይፍጠሩ።";
  $("#auth-mode-button").textContent = isRegister ? copy.signIn : copy.createAccount;
  $("#auth-error").textContent = "";
}

function showAuth(mode = "login") {
  setAuthMode(mode);
  if (!elements.authDialog.open) elements.authDialog.showModal();
}

function setUser(user, csrfToken = "") {
  state.user = user;
  state.csrfToken = csrfToken;
  $("#auth-button").textContent = user ? `${copy.signOut} · ${user.displayName}` : copy.signIn;
  $("#post-ad-button").textContent = copy.postAd;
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
    else showToast(translateError(error.message));
  }
}

function renderWorkspace() {
  $("#my-ad-count").textContent = `${state.myAds.length} ማስታወቂያ`;
  $("#my-order-count").textContent = `${state.orders.length} ትዕዛዝ`;
  $("#my-ads").innerHTML = state.myAds.length ? state.myAds.map((ad) => `
    <article class="workspace-item">
      <div><strong>${ad.side === "buy" ? copy.buy : copy.sell} · ${escapeHtml(ad.network)}</strong><small>${escapeHtml(ad.availableUsdt)} USDT ይገኛል · ${ad.rateInr === null ? "ዋጋው አልተገኘም" : formatInr(ad.rateInr)} · ${ad.active ? "የታተመ" : "የታገደ"}</small></div>
      <div class="workspace-actions"><button type="button" data-edit-ad="${ad.id}">አርትዕ</button>${ad.active ? `<button type="button" data-deactivate-ad="${ad.id}">አቁም</button>` : ""}</div>
    </article>
  `).join("") : '<p class="workspace-empty">ማስታወቂያ የለም። በገበያው ለመታየት ማስታወቂያ ያስገቡ።</p>';
  $("#my-orders").innerHTML = state.orders.length ? state.orders.map((order) => `
    <button type="button" class="workspace-item order-link" data-open-order="${order.id}">
      <span><strong>${order.intent === "buy" ? copy.buy : copy.sell} ${escapeHtml(order.amountUsdt)} USDT · ${escapeHtml(order.counterpartyName)}</strong><small>${formatInr(order.payoutInr)} · ${escapeHtml(order.network)}</small></span>
      <span class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</span>
    </button>
  `).join("") : '<p class="workspace-empty">የP2P ትዕዛዞችዎ እዚህ ይታያሉ።</p>';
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
  $("#ad-dialog h2").textContent = ad ? "ማስታወቂያውን ያርትዑ" : "ማስታወቂያ ያስገቡ";
  $("#ad-submit").innerHTML = `${ad ? "ለውጦቹን አስቀምጥ" : "ማስታወቂያውን አትም"} <span>←</span>`;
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
    showToast("የP2P ትዕዛዝ ለመፍጠር ይግቡ።");
    showAuth("login");
    return;
  }
  $("#order-error").textContent = "";
  const form = $("#order-form");
  form.reset();
  $("#order-create-panel").hidden = false;
  $("#order-progress").hidden = true;
  $("#order-title").textContent = `${state.intent === "buy" ? copy.buy : copy.sell}.`;
  const detailsLabel = state.intent === "buy" ? "የሻጭ የክፍያ ዘዴ" : "የገዢ መቀበያ wallet";
  $("#order-ad-summary").innerHTML = `
    <div><span>ግብይት አጋር</span><strong>${escapeHtml(ad.displayName)}</strong></div>
    <div><span>ዋጋ</span><strong>${formatInr(ad.rateInr)} / USDT</strong></div>
    <div><span>ኔትወርክ</span><strong>${escapeHtml(ad.network)}</strong></div>
    <div><span>${detailsLabel}</span><strong>ትዕዛዙ ከተፈጠረ በኋላ ይታያል</strong></div>
  `;
  $("#order-method").innerHTML = ad.methods.map((method) => `<option value="${escapeHtml(method)}">${method === "Bank Transfer" ? "የባንክ ዝውውር" : escapeHtml(method)}</option>`).join("");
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
  if (order.intent === "buy" && actorBuyer && order.status === "awaiting_fiat") buttons.push(["fiat_paid", "የINR ክፍያውን ልኬያለሁ"]);
  if (order.intent === "sell" && !actorBuyer && order.status === "awaiting_crypto") buttons.push(["crypto_sent", "USDT ልኬያለሁ"]);
  if (order.intent === "buy" && !actorBuyer && order.status === "fiat_paid") buttons.push(["crypto_sent", "USDT ልኬያለሁ"]);
  if (order.intent === "sell" && actorBuyer && order.status === "crypto_sent") buttons.push(["fiat_paid", "የINR ክፍያውን ልኬያለሁ"]);
  if (order.intent === "buy" && actorBuyer && order.status === "crypto_sent") buttons.push(["complete", "USDT ደርሶኛል ብዬ አረጋግጣለሁ"]);
  if (order.intent === "sell" && !actorBuyer && order.status === "fiat_paid") buttons.push(["complete", "INR ደርሶኛል ብዬ አረጋግጣለሁ"]);
  if (((order.intent === "buy" && actorBuyer && order.status === "awaiting_fiat") ||
    (order.intent === "sell" && !actorBuyer && order.status === "awaiting_crypto"))) buttons.push(["cancel", "ትዕዛዙን ሰርዝ"]);
  if (!["completed", "cancelled", "disputed"].includes(order.status)) buttons.push(["dispute", "ችግር ሪፖርት አድርግ"]);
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
  $("#order-title").textContent = `ትዕዛዝ ${order.id.slice(0, 8)}።`;
  $("#order-details").innerHTML = `
    <div><span>ግብይት አጋር</span><strong>${escapeHtml(order.counterpartyName)}</strong></div>
    <div><span>ግብይት</span><strong>${order.intent === "buy" ? copy.buy : copy.sell} ${escapeHtml(order.amountUsdt)} USDT</strong></div>
    <div><span>ግምታዊ INR</span><strong>${formatInr(order.payoutInr)}</strong></div>
    <div><span>የክፍያ ዘዴ</span><strong>${order.method === "Bank Transfer" ? "የባንክ ዝውውር" : escapeHtml(order.method)}</strong></div>
    <div><span>የUSDT ኔትወርክ</span><strong>${escapeHtml(order.network)}</strong></div>
    <div><span>USDT የሚላክለት</span><strong class="wallet-address">${escapeHtml(order.walletAddress)}</strong></div>
    <div><span>የሻጭ የክፍያ ዝርዝር</span><strong>${escapeHtml(payoutDisplay)}</strong></div>
    <div><span>ሁኔታ</span><strong class="status-pill" data-status="${escapeHtml(order.status)}">${escapeHtml(statusLabel(order.status))}</strong></div>
    ${order.txHash ? `<div><span>የግብይት ሃሽ</span><strong class="wallet-address">${escapeHtml(order.txHash)}</strong></div>` : ""}
  `;
  const actionContainer = $("#order-actions");
  const actions = orderActionButtons(order);
  actionContainer.innerHTML = actions.map(([action, label]) => {
    if (action === "crypto_sent") return `
      <form class="tx-form order-action-form" data-action="crypto_sent">
        <label class="input-label">የUSDT ግብይት ሃሽ<input class="form-control" name="txHash" minlength="64" maxlength="66" pattern="(0x)?[a-fA-F0-9]{64}" required placeholder="የብሎክቼይን ሃሽ ያስገቡ" /></label>
        <button class="primary-button" type="submit">${label} <span>→</span></button>
      </form>`;
    return `<button type="button" class="${action === "dispute" || action === "cancel" ? "secondary-button" : "primary-button"}" data-order-action="${action}">${label}${action === "dispute" ? "" : " →"}</button>`;
  }).join("");
  if (!actions.length) actionContainer.innerHTML = '<p class="dialog-copy">በዚህ ደረጃ ለእርስዎ የሚገኝ እርምጃ የለም። ሁኔታውን ለማየት ገጹን ያድሱ።</p>';
  $("#order-copy").textContent = isBuyer
    ? "ከመክፈልዎ በፊት የሻጩን የክፍያ መረጃ ያረጋግጡ። በwallet ላይ ከተቀበሉ ብቻ ያረጋግጡ።"
    : "ከመላክዎ በፊት የተቀባዩን wallet እና ኔትወርክ ያረጋግጡ። በባንክዎ ላይ ከደረሰ ብቻ የINR ክፍያን ያረጋግጡ።";
  elements.orderDialog.showModal();
}

async function createOrder(event) {
  event.preventDefault();
  if (!$("#order-risk-check").checked) return showToast("የቀጥታ ዝውውር አደጋውን መረዳትዎን ያረጋግጡ።");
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
    showToast("ትዕዛዙ ተፈጥሯል። የቀጥታ ዝውውሩን ዝርዝር በጥንቃቄ ይመልከቱ።");
  } catch (error) {
    $("#order-error").textContent = translateError(error.message);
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
    showToast("ትዕዛዙ ተዘምኗል።");
  } catch (error) {
    showToast(translateError(error.message));
  }
}

async function openSavedOrder(id) {
  try {
    const result = await api(`/api/user/orders/${id}`);
    showOrder(result.order);
  } catch (error) {
    showToast(translateError(error.message));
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
    showToast("ከመለያዎ ወጥተዋል።");
  } catch (error) {
    showToast(translateError(error.message));
  }
});

$("#auth-mode-button").addEventListener("click", () => setAuthMode(state.authMode === "register" ? "login" : "register"));
$("#auth-forgot-button").addEventListener("click", () => setAuthMode("recover"));
$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.authMode === "register" && $("#auth-password").value !== $("#auth-confirm-password").value) {
    $("#auth-error").textContent = "የይለፍ ቃሎቹ አይዛመዱም።";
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
      showToast("መለያዎን ለማረጋገጥ የኢሜይል አገናኙን ይክፈቱ።");
    } else if (recover) {
      const result = await api("/api/auth/recover", {
        method: "POST",
        body: JSON.stringify({ email: body.email }),
      });
      elements.authDialog.close();
      showToast("የይለፍ ቃል ማደሻ አገናኝ ከተላከ ኢሜይልዎን ይመልከቱ።");
    } else if (reset) {
      const result = await api("/api/auth/password", { method: "PUT", body: JSON.stringify({ password: body.password }) });
      elements.authDialog.close();
      showToast("የይለፍ ቃልዎ ተዘምኗል።");
      setAuthMode("login");
    } else {
      const result = await api("/api/auth/login", { method: "POST", body: JSON.stringify(body) });
      setUser(result.user, result.csrfToken);
      elements.authDialog.close();
      showToast(`እንኳን ደህና መጡ፣ ${result.user.displayName}።`);
    }
  } catch (error) {
    $("#auth-error").textContent = translateError(error.message);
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
    showToast(id ? "ማስታወቂያዎ ተዘምኗል።" : "ማስታወቂያዎ ታትሟል።");
    await Promise.all([loadWorkspace(), loadMarket()]);
    if (result.ad) state.myAds = [result.ad, ...state.myAds.filter((ad) => ad.id !== result.ad.id)];
    renderWorkspace();
  } catch (error) {
    $("#ad-error").textContent = translateError(error.message);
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
      showToast("ማስታወቂያዎ ታግዷል።");
    } catch (error) { showToast(translateError(error.message)); }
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
  if (!state.selectedAd) return showToast("መጀመሪያ ማስታወቂያ ይምረጡ።");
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
        showToast("ኢሜይልዎ ተረጋግጧል። አዲስ የይለፍ ቃል ይምረጡ።");
      } else {
        showToast("ኢሜይልዎ ተረጋግጧል። ወደ Orbit P2P እንኳን ደህና መጡ።");
      }
    } catch (error) {
      showToast(translateError(error.message));
      history.replaceState(null, "", "/");
    }
  } else if (location.pathname === "/verify" && callbackParams.get("error_description")) {
    showToast("የኢሜይል ማረጋገጫው አልተሳካም። አገናኙን ይፈትሹ።");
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
