const offers = [
  { name: "Arjun Mehta", initials: "AM", rating: "99.8%", trades: "2,481 trades", rate: { INR: 83.42, USD: 1.001, EUR: 0.929 }, limits: { INR: "₹ 5,000 – 2,00,000", USD: "$ 100 – 5,000", EUR: "€ 100 – 4,500" }, available: { INR: "12,450 USDT", USD: "8,200 USDT", EUR: "6,100 USDT" }, methods: ["UPI", "IMPS"], verified: true, colors: ["#14372e", "#81e8bc"] },
  { name: "Neha Kapoor", initials: "NK", rating: "99.6%", trades: "1,936 trades", rate: { INR: 83.38, USD: 0.999, EUR: 0.927 }, limits: { INR: "₹ 2,000 – 1,50,000", USD: "$ 50 – 3,000", EUR: "€ 50 – 2,800" }, available: { INR: "8,800 USDT", USD: "4,400 USDT", EUR: "3,900 USDT" }, methods: ["Bank Transfer", "UPI"], verified: true, colors: ["#332c4b", "#c5a9ff"] },
  { name: "TradeWithRavi", initials: "TR", rating: "98.9%", trades: "4,102 trades", rate: { INR: 83.31, USD: 0.997, EUR: 0.925 }, limits: { INR: "₹ 10,000 – 5,00,000", USD: "$ 250 – 10,000", EUR: "€ 250 – 9,000" }, available: { INR: "24,600 USDT", USD: "19,000 USDT", EUR: "14,000 USDT" }, methods: ["IMPS", "Bank Transfer"], verified: true, colors: ["#3d2927", "#ffae91"] },
  { name: "Mira Finance", initials: "MF", rating: "97.5%", trades: "863 trades", rate: { INR: 83.26, USD: 0.995, EUR: 0.923 }, limits: { INR: "₹ 1,000 – 80,000", USD: "$ 25 – 1,500", EUR: "€ 25 – 1,300" }, available: { INR: "3,250 USDT", USD: "2,100 USDT", EUR: "1,800 USDT" }, methods: ["UPI"], verified: false, colors: ["#273747", "#8ecaf5"] },
  { name: "Karan Exchange", initials: "KE", rating: "99.2%", trades: "1,207 trades", rate: { INR: 83.20, USD: 0.993, EUR: 0.921 }, limits: { INR: "₹ 3,000 – 3,00,000", USD: "$ 75 – 7,000", EUR: "€ 70 – 6,000" }, available: { INR: "15,000 USDT", USD: "12,500 USDT", EUR: "10,000 USDT" }, methods: ["Bank Transfer", "IMPS"], verified: true, colors: ["#3b3524", "#e7d17c"] },
];

const currencyNames = { INR: "₹", USD: "$", EUR: "€" };
const currencyLabels = { INR: "INR", USD: "USD", EUR: "EUR" };
const list = document.querySelector("#offer-list");
const amountInput = document.querySelector("#amount");
const currencySelect = document.querySelector("#currency");
const searchInput = document.querySelector("#offer-search");
const verifiedFilter = document.querySelector("#verified-filter");
const paymentMethod = document.querySelector("#payment-method");
const payout = document.querySelector("#payout");
const rateLabel = document.querySelector("#rate-label");
const dialog = document.querySelector("#review-dialog");
const toast = document.querySelector("#toast");
let onlyVerified = false;
let toastTimeout;

function getVisibleOffers() {
  const currency = currencySelect.value;
  const query = searchInput.value.trim().toLowerCase();
  const method = paymentMethod.value;
  return offers
    .map((offer) => ({ ...offer, rate: offer.rate[currency] }))
    .filter((offer) => !onlyVerified || offer.verified)
    .filter((offer) => method === "Any method" || offer.methods.includes(method))
    .filter((offer) => !query || `${offer.name} ${offer.methods.join(" ")}`.toLowerCase().includes(query))
    .sort((a, b) => b.rate - a.rate);
}

function renderOffers() {
  const currency = currencySelect.value;
  const symbol = currencyNames[currency];
  const filtered = getVisibleOffers();

  if (filtered.length === 0) {
    list.innerHTML = '<div class="empty-state"><strong>No matching buyers just yet</strong>Try another payment method or search term.</div>';
    return;
  }

  list.innerHTML = filtered.map((offer, index) => `
    <article class="offer-card" style="animation-delay:${index * 55}ms">
      <div class="buyer-cell">
        <span class="buyer-avatar" style="--avatar-bg:${offer.colors[0]};--avatar-color:${offer.colors[1]}">${offer.initials}</span>
        <div class="buyer-info">
          <div class="buyer-name">${offer.name}${offer.verified ? '<span class="verified" aria-label="Verified buyer">✓</span>' : ""}</div>
          <div class="buyer-stats">★ ${offer.rating} <span>·</span> ${offer.trades}</div>
          <div class="payment-tags">${offer.methods.map((method) => `<span class="payment-tag">${method}</span>`).join("")}</div>
        </div>
      </div>
      <div class="price-cell"><strong>${symbol} ${offer.rate.toFixed(currency === "INR" ? 2 : 3)}</strong><span>Limit ${offer.limits[currency]}</span></div>
      <div class="available-cell"><strong>${offer.available[currency]}</strong><span>Available</span></div>
      <button type="button" class="sell-offer-button" data-buyer="${offer.name}">Sell USDT</button>
    </article>
  `).join("");
}

function updatePayout() {
  const currency = currencySelect.value;
  const rate = getVisibleOffers()[0]?.rate ?? offers[0].rate[currency];
  const amount = Math.max(0, Number(amountInput.value) || 0);
  const formatted = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount * rate);
  payout.textContent = `${currencyNames[currency]} ${formatted}`;
  rateLabel.textContent = `1 USDT ≈ ${currencyNames[currency]} ${rate.toFixed(currency === "INR" ? 2 : 3)}`;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function showReview() {
  const amount = Number(amountInput.value);
  if (!Number.isFinite(amount) || amount < 10 || amount > 50000) {
    showToast("Enter an amount between 10 and 50,000 USDT.");
    amountInput.focus();
    return;
  }
  document.querySelector("#dialog-amount").textContent = `${new Intl.NumberFormat("en-IN").format(amount)} USDT`;
  document.querySelector("#dialog-payout").textContent = payout.textContent;
  document.querySelector("#dialog-method").textContent = paymentMethod.value;
  dialog.showModal();
}

amountInput.addEventListener("input", updatePayout);
currencySelect.addEventListener("change", () => {
  renderOffers();
  updatePayout();
});
searchInput.addEventListener("input", renderOffers);
paymentMethod.addEventListener("change", renderOffers);
verifiedFilter.addEventListener("click", () => {
  onlyVerified = !onlyVerified;
  verifiedFilter.setAttribute("aria-pressed", String(onlyVerified));
  renderOffers();
});
document.querySelector("#max-button").addEventListener("click", () => {
  amountInput.value = "50000";
  updatePayout();
});
document.querySelector("#review-button").addEventListener("click", showReview);
document.querySelector("#dialog-done").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});
list.addEventListener("click", (event) => {
  const button = event.target.closest("[data-buyer]");
  if (!button) return;
  const buyer = button.dataset.buyer;
  showToast(`Demo preview for ${buyer} — no order was placed.`);
});

renderOffers();
updatePayout();
