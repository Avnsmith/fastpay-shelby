# FastPay — Release Notes

## v1.0.0 — 2026-07-13

FastPay v1.0.0 is the first stable release of the approved FastPay payment infrastructure. Stable means the public v1 SDK APIs and the structural contract of `SettlementReceipt` are completely frozen.

### What is Included

- **Client SDK**: Core APIs including `parseInvoice`, `serializeReceipt`, and `requestWithPay` for HTTP 402 integration.
- **Wallet helpers**: Keypair generation,Alphabetical sorted JSON signing payload generation, and Ed25519 verification.
- **Runtime Bridge**: Serves as the single coordinator for preflight environment validations, balance checks, transaction executions, and receipt outputs.
- **HTTP Proxy and MCP Adapters**: Proxy and MCP servers that acts as thin adapters routing verification directly to the Runtime Bridge.

### Differences from RC

- Stable promotion of version configuration across all workspaces and manifest registries.
- APIs are frozen.

### Known Limitations

- **Native THRU-only**: Settle payments strictly using native THRU token.
- **Process-Local Lifecycle**: Locks and nonce caches are file-based and process-local, not distributed.
- **Not Production-Ready**: Key management and infrastructure security remain deployment operator responsibilities.

### Security Model

- Local Ed25519 signature checks, expiration validation, already-settled state gates, and dynamic HTTPS verification with zero global TLS bypasses.

---

## v1.0.0-rc.1 — 2026-07-12

> [!WARNING]
> This is a Release Candidate and is **not production-ready**.
> FastPay remains limited to the documented native THRU settlement model and process-local settlement lifecycle protections.

### Overview

FastPay v1.0.0-rc.1 is the first Release Candidate for FastPay, implementing native THRU token payment settlement, double-settlement prevention, balance verification evidence, and secure HTTPS transport.

---

### Major Capabilities

1. **Native THRU Token Settlement**: Integrates actual value-movement on the Thru network. Payments are settled using native THRU assets via Thru program execution.
2. **Centralized Runtime Bridge**: Refactored to act as the single point of orchestration. Manages pre-flight checks, local locks, CLI executions, on-chain balance checks, and produces the frozen `SettlementReceipt`.
3. **Payer and Receiver Balance Evidence**: Queries and asserts exact balance changes on-chain before reporting a transaction as successful.
4. **Invoice Lifecycle State Machine**: Invoice states are tracked locally using hashes of their properties. Invoices transition through `available`, `settling`, `settled`, or `settlement_unknown`.
5. **Replay & Double-Settlement Prevention**: Process-local lock files protect concurrent settlement attempts. Settled nonces are recorded in a local JSON file cache (`settled_nonces.json`).
6. **Secure HTTPS Client**: Dynamically routes remote requests over standard Node.js `https` with strict certificate and hostname verification.
7. **Opt-in Live CI Integration**: Introduces a manual `workflow_dispatch` GitHub Action for live verification separate from deterministic mock-based PR checks.

---

### Settlement Flow & Response Contract

- **Payment Flow**:
  1. The proxy server intercepts requests and responds with an HTTP 402 challenge.
  2. The client SDK generates keypairs, signs the challenge, and submits the receipt.
  3. The proxy/MCP server validates the signature and forwards the receipt to the Runtime Bridge.
  4. The Runtime Bridge locks the invoice hash, checks balances, submits the transaction, checks final balances, updates the replay cache, and outputs a `SettlementReceipt`.
- **Verification vs. Settlement**:
  - `verified_by_thru_program` is an internal validation result returned during initial checks.
  - `settled` is the final successful payment status, accompanied by a complete `SettlementReceipt`.

---

### Migration Notes (from v0.2)

- **Status Change**: The success code returned by the SDK client changed from `verified_by_thru_program` to `settled`.
- **Receipt Formats**: Integration endpoints and test suites must adapt to receive a full `SettlementReceipt` object, which includes:
  - `invoice_hash`
  - `settlement_tx`
  - `payer`
  - `receiver`
  - `amount`
  - `asset` (hardcoded to `'THRU'`)
  - `status` (set to `'settled'`)
  - `timestamp`
  - `payer_balance_before` / `payer_balance_after`
  - `receiver_balance_before` / `receiver_balance_after`

---

### Security Model & Limitations

- **Ed25519 Cryptographic Verification**: Receipts are locally validated using RFC 8032 Ed25519 signature checks. Unsigned receipts are blocked by default unless the explicit debug bypass `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true` is enabled.
- **Process-Local Locking**: Because locks and double-settlement caches are file-based, they are not distributed and do not support load-balanced deployments.
- **No On-Chain Persistence**: Invoice settlement history is not written or persisted on-chain.
