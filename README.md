# Orbit P2P — Sell USDT

Sell-only P2P marketplace with a public CoinGecko USDT spot-price feed, admin-managed buyer offers, persistent sell orders, and an authenticated operator console.

## Run

Requires Node.js 22.13 or newer. The backend uses Node's built-in SQLite support; there are no npm dependencies.

1. Copy `.env.example` to `.env`.
2. Set a unique admin password of at least 14 characters.
3. Generate and set the two independent secrets:

   ```sh
   openssl rand -hex 32
   openssl rand -base64 32
   ```

   Use the hex output for `APP_SECRET` and the base64 output for `PII_ENCRYPTION_KEY`. Do not reuse the same value.
4. For local HTTP development, set `NODE_ENV=development` and `COOKIE_SECURE=0`. For a public deployment, set `NODE_ENV=production`, keep `COOKIE_SECURE=1`, and serve the app behind HTTPS. Set `TRUST_PROXY=1` only when a trusted reverse proxy overwrites `X-Forwarded-For`; this is used for rate limiting.
5. Start the server:

   ```sh
   npm start
   ```

Open `http://localhost:3000` for the marketplace and `http://localhost:3000/admin` for the operator console. The server refuses to start without configured secrets. There is no default admin account or password.

## Live price and offers

The server reads USDT spot prices in INR, USD, and EUR from CoinGecko's public simple-price API. Results are cached for 60 seconds. If the API is unavailable before the first successful response, the UI reports that the live price is unavailable rather than showing a fabricated quote. Cached data is marked stale if a later refresh fails.

The public spot price is indicative only; it is not an executable P2P quote. Operators must add and maintain buyer offers, rates, recipient wallet addresses, networks, limits, and accepted payment methods in `/admin`. No sample offers are seeded.

## Order flow and limitations

- The platform is non-custodial: seller USDT goes directly to the buyer's configured wallet. The platform never stores signing keys, seed phrases, or USDT.
- Sellers enter the UPI ID or bank account where they want to receive INR. Payout information is encrypted in SQLite with AES-256-GCM using `PII_ENCRYPTION_KEY`; only authenticated admins can view it.
- Sellers submit an on-chain transaction hash. An operator must independently verify it on the correct network, coordinate the direct fiat payment, and update the order status. The seller confirms receipt. There is no blockchain watcher, escrow, bank/UPI integration, automatic settlement, or dispute arbitration.
- Orders and offer inventory are stored in SQLite. Protect the database, encryption key, backups, and hosting environment; back up the database and key separately. Rotate keys only with an explicit data re-encryption plan.

This code is an operational starting point, not a declaration of production, legal, or financial-services readiness. Before accepting real customers or funds, obtain jurisdiction-specific legal/compliance advice, establish KYC/AML and support procedures, review the manual settlement risks, and configure hardened HTTPS hosting, monitoring, backups, and data-retention controls. Do not describe manual status updates as automatic payment or blockchain verification.
