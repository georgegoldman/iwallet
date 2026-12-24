# iWallet Mainnet, Passkey & Domain Recovery FAQ

Quick guide for users migrating to **`https://www.iwallet.finance`** (Sui Mainnet + Stellar Mainnet V2 live) or recovering Passkeys and balances across domains.

---

### 1. Why did my Passkey stop working after switching domains?
Browsers cryptographically lock WebAuthn Passkeys (Face ID, Touch ID, Windows Hello, Android Biometrics) to the exact domain (`rpId`) where they were created. A Passkey created on an older URL (such as `iwalet.vercel.app` or `iwalletfi.vercel.app`) cannot sign on `iwallet.finance` or `localhost`.

Starting on **`iwallet.finance`**, iWallet pins the Passkey `rpId` to the root domain **`iwallet.finance`** and publishes `https://iwallet.finance/.well-known/webauthn` (W3C Related Origin Requests), so your Passkey works permanently across `iwallet.finance`, `www.iwallet.finance`, and `app.iwallet.finance`.

---

### 2. How do I claim my reserved `@username` (`<name>.iwallet.sui`) on `iwallet.finance`?
1. Open **`https://www.iwallet.finance`** and sign in with the **same Google email** you used on Testnet.
2. You will see **`✓ Reserved from Testnet: <name>.iwallet.sui`** pre-filled automatically (no one else can claim your handle).
3. Click **Continue** and confirm Face ID / Touch ID — iWallet creates your new **`iwallet.finance`** Passkey, generates your device-only ZK key, deploys your Mainnet Vault, and links `<name>.iwallet.sui` with **0 gas**.

---

### 3. I have a balance in an old-domain Sui Vault — will it be lost?
**No.** Re-binding a Passkey never deletes or burns your previous Vault on-chain. Before creating a new Passkey on `iwallet.finance`, sweep 100% of your balance out with **0 gas** using either option below:

#### Option A — Sweep via Original Passkey (0 Gas, No ZK Key Needed)
1. Find which domain & device holds the old Passkey:
   - **iPhone:** open **Passwords** and search `iwallet`.
   - **Android / Chrome:** open **Google Password Manager** (`chrome://password-manager/passwords`) and search `iwallet`.
2. Open **that exact old domain directly on that device** (no QR code needed) and sign in with your Google email.
3. In the amber **`Existing Mainnet Vault Balance Detected`** card (or in **Settings → Security → Passkey & Domain Recovery**), paste your external Sui wallet (`0x…`, e.g. Slush) and tap **`🔑 Sweep with Original Passkey (0 Gas)`**.
4. Confirm with Face ID / Fingerprint — Gas Station sponsors gas and 100% of your coins transfer directly out via `iwallet::vault::owner_withdraw`.

#### Option B — Sweep via Device ZK Key (0 Gas, Works on Any Domain)
1. If you have your exported `.iwallet-key.json` (or click **`💾 Sync Browser ZK Key to Machine Vault`** / **`⬇ Download Browser ZK Key (.json)`** on the old domain's onboarding modal or Settings → Security), import it in **Settings → Security**.
2. In **Settings → Security → Passkey & Domain Recovery**, enter a destination Sui address (`0x…`) or `@username` and click **`⚡ Recover Balance via ZK (0 Gas)`** — no Passkey prompt is needed.

---

### 4. How do I re-bind a Passkey to my current domain if I'm already signed in?
1. Sign in with Google on your target domain (`https://www.iwallet.finance` or `http://localhost:3000`).
2. Go to **Settings → Security → Passkey & Domain Recovery**.
3. If a balance is detected on the old Vault, sweep it out first (or tick the confirmation checkbox if you plan to sweep later).
4. Click **`🔑 Re-bind Passkey for <domain> (0 Gas)`** and approve the two Passkey prompts (create + verify). Your `<name>.iwallet.sui` handle moves automatically to your new Vault with 0 gas while preserving your chat history.

---

### 5. Why didn't scanning Chrome's Passkey QR code work from `localhost`?
- **Domain lock:** If the Passkey on your phone was created for `iwalet.vercel.app` or `iwalletfi.vercel.app`, your phone will not show it for a `localhost` QR prompt.
- **Bluetooth required:** Cross-device Passkey QR codes (FIDO Hybrid / caBLE) require Bluetooth ON on both devices and must be scanned with your phone's built-in Camera app.
- **Fastest workaround:** Open the exact domain (`https://iwalet.vercel.app` or `https://www.iwallet.finance`) directly in your phone's browser — no QR code or Bluetooth needed.

---

### 6. How do Stellar On-Chain Passkey Guardrails (Soroban CAP-0051) work?
1. Go to **Settings → Security → Stellar On-Chain Passkey Guardrail (CAP-0051)** and click **`🛡️ Enable On-Chain Stellar Passkey Guardrail (0 Gas)`**.
2. iWallet deploys your personal Soroban `IWalletPasskeyAccount` (`C…`) using Stellar's native **CAP-0051 `secp256r1_verify`** (`__check_auth`) and sets it as the owner of your Stellar Mainnet V2 Vault.
3. Every XLM/USDC spending limit change (`update_vault_policy`, `set_token_policy`), pause (`set_paused`), ZK key rotation, and `owner_withdraw` is cryptographically enforced by your hardware Passkey directly inside the Soroban VM.
4. **Domain-change safe:** Your Passkey Smart-Account includes a strictly scoped Recovery signer that cannot raise spending limits, but can call `add_passkey` if you ever move domains or add a new device — keeping your **exact same Stellar Vault and 100% of your balance**.

---

### 7. How do cross-chain swaps (Sui ↔ Stellar ↔ other chains) work?
Open **Portfolio → `⇄ Swap`** or simply ask the AI/Voice assistant (e.g. *"swap 10 SUI to XLM"*, *"swap 50 XLM to SUI"*, or *"bridge 5 USDC from Sui to Stellar"*). Swaps route non-custodially through **NEAR Intents 1Click** with automatic Stellar `MEMO` handling and USDC trustline pre-checks.
