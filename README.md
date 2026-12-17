# Orbit P2P — Buy and sell USDT

Orbit is an independent, non-custodial P2P marketplace for users to post USDT buy/sell ads and arrange INR transfers directly with each other. It is not affiliated with Binance and does not connect to Binance's APIs.

## Run

Requires Node.js 22.13 or newer.

1. Copy `.env.example` to `.env`.
2. Set a unique admin password of at least 14 characters.
3. Generate two separate secrets:

   ```sh
   openssl rand -hex 32
   openssl rand -base64 32
   ```

   Use the hex output for `APP_SECRET` and the base64 output for `PII_ENCRYPTION_KEY`.
4. Configure `PUBLIC_BASE_URL` and SMTP credentials. SMTP is required for registration and email verification. Use an HTTPS public URL in production; for local development use `NODE_ENV=development`, `COOKIE_SECURE=0`, and a local HTTP `PUBLIC_BASE_URL`.
5. In production, set `NODE_ENV=production`, `COOKIE_SECURE=1`, and serve behind HTTPS. Set `TRUST_PROXY=1` only when a trusted reverse proxy overwrites `X-Forwarded-For`.
6. Start the server:

   ```sh
   npm install
   npm start
   ```

Open `/` for the marketplace. The operator console is available at `/admin` and requires the configured admin password; it is not linked in customer navigation. There is no default admin account or seeded marketplace data.

## Accounts and ads

- Users register with a display name, email, and password. Passwords are individually salted and hashed with scrypt. Registration requires SMTP email verification; only verified accounts can publish ads, trade, or manage orders.
- User ads publish immediately after verified users submit them. Ads can be paused or edited by their owners. Operators can deactivate suspicious ads from the private console.
- Users can post buy ads (a USDT receive address and accepted payment methods) or sell ads (encrypted INR payout details and accepted payment methods). Sensitive payout details are encrypted at rest with AES-256-GCM using `PII_ENCRYPTION_KEY` and revealed only to order participants and operators.
- Ad prices float against CoinGecko's public USDT/INR spot price. Each ad sets an uncapped percentage margin; values must be finite, result in a positive INR rate, and stay within safe integer arithmetic. The public spot is indicative, not a guaranteed executable quote.

## Settlement and limits

The platform never holds USDT or INR. A buyer and seller transfer assets directly to each other. Order states, payment confirmations, and submitted transaction hashes are user-reported; Orbit does not verify blockchain transactions, contact banks or UPI, guarantee a counterparty, reverse transfers, or provide escrow or dispute arbitration. Email verification is not identity verification or KYC. Users must independently verify recipients, network, payment details, and actual receipts before proceeding.

SQLite stores accounts, ads, orders, and inventory. Protect the database, encryption key, SMTP credentials, backups, and hosting environment; back up the database and key separately. User login sessions are held in memory and end when the server restarts. The app does not include password recovery, KYC/AML, moderation automation, fiat payment processing, or blockchain monitoring.

This software is an operational starting point, not a declaration of production, legal, or financial-services readiness. Before accepting real customers or funds, obtain jurisdiction-specific legal/compliance advice, establish KYC/AML and support procedures, assess non-custodial settlement risks, and configure hardened hosting, monitoring, backups, and data-retention controls.
