# FastPay — Architecture Overview

**FastPay is a developer preview.** It is not production software. It does not process real payments.

---

## Verified Component Topology

```
┌─────────────────────────────────────────────────────────────┐
│                        CLIENT                               │
│  (AI Agent / SDK / curl / MCP host)                        │
└──────────────────────────┬──────────────────────────────────┘
                           │  HTTP GET /api/resource
                           │  or JSON-RPC tools/call
                           ▼
┌─────────────────────────────────────────────────────────────┐
│              FASTPAY PROXY  /  MCP SERVER                   │
│                                                             │
│  Proxy  → apps/proxy/src/server.ts                         │
│  MCP    → apps/mcp-server/src/server.ts                    │
│                                                             │
│  • Issues HTTP 402 invoice challenge on missing proof       │
│  • Validates proof structure (400 on malformed)            │
│  • Checks env vars + CLI availability (502 if missing)     │
└──────────────────────────┬──────────────────────────────────┘
                           │  verifyPolicy(...)
                           │  verifySettlement(...)
                           ▼
┌─────────────────────────────────────────────────────────────┐
│              RUNTIME BRIDGE  (@fastpay/sdk)                 │
│                                                             │
│  packages/sdk/src/bridge.ts                                 │
│                                                             │
│  • Serializes instruction payload into hex buffer           │
│  • Spawns:  thru txn execute <programId> <hex>             │
│  • Enforces subprocess timeout (FASTPAY_CLI_TIMEOUT_MS)    │
│  • Parses CLI stdout/stderr for success / user_error       │
│  • Returns normalized VerificationResult                    │
└──────────────┬──────────────────────────┬───────────────────┘
               │                          │
               ▼                          ▼
┌──────────────────────┐    ┌─────────────────────────────────┐
│   POLICY PROGRAM     │    │       SETTLEMENT PROGRAM        │
│                      │    │                                 │
│  programs/           │    │  programs/                      │
│  fastpay-policy/     │    │  fastpay-settlement/            │
│                      │    │                                 │
│  Program ID:         │    │  Program ID:                    │
│  tafmJsPj7vz…       │    │  taYOO1zB049…                  │
│                      │    │                                 │
│  Network: Alphanet   │    │  Network: Alphanet              │
│  Language: C/RISC-V  │    │  Language: C/RISC-V             │
│  Status: DEPLOYED    │    │  Status: DEPLOYED               │
└──────────────────────┘    └─────────────────────────────────┘
               │                          │
               └──────────┬───────────────┘
                          ▼
┌─────────────────────────────────────────────────────────────┐
│                       RESULT                                │
│                                                             │
│  verified_by_thru_program  → HTTP 200 / MCP success        │
│  program_rejected          → HTTP 422 / MCP isError        │
│  thru_runtime_unavailable  → HTTP 502 / MCP isError        │
│  bad_request               → HTTP 400 / MCP isError        │
│  payment_required          → HTTP 402 / MCP isError        │
└─────────────────────────────────────────────────────────────┘
```

---

## Components

### `apps/proxy` — HTTP 402 Proxy Server
Receives HTTP requests. Issues 402 invoice challenges on missing proof. Validates base64-encoded receipt headers. Delegates policy verification to the Runtime Bridge. Returns HTTP status codes mapped from bridge results.

### `apps/mcp-server` — Paid MCP Tool Server
Implements the [Model Context Protocol](https://modelcontextprotocol.io) over stdio JSON-RPC 2.0. Exposes four tools: `fastpay_get_price`, `fastpay_prepare_payment`, `fastpay_verify_receipt`, `fastpay_call_paid_tool`. Delegates settlement verification to the Runtime Bridge.

### `packages/sdk` — Client SDK + Runtime Bridge
Two responsibilities:
1. **Client SDK**: `parseInvoice`, `serializeReceipt`, `requestWithPay` — used by clients to handle 402 flows.
2. **Runtime Bridge**: `verifyPolicy`, `verifySettlement`, `verifyCliAvailable`, `runPreflightChecks` — used by Proxy and MCP Server to invoke Thru programs.

### `packages/abi` — ABI Definitions
TypeScript-typed ABI schemas for policy and settlement program instructions.

### `programs/fastpay-policy` — Policy C Program
RISC-V C program deployed on Thru Alphanet. Validates spend limits. Reverts with `user_error=0xCC` (204) when `max_spend` is zero or below threshold.

### `programs/fastpay-settlement` — Settlement C Program
RISC-V C program deployed on Thru Alphanet. Accepts a settlement instruction payload. **Does not perform real payment settlement.** Validates payload structure and returns execution status only.

### `examples/paid-research-tool` — E2E Demo
Executable demo script (`npm run demo:e2e`) running all verification flows: 402, 200, 422, 502, and MCP paths.

---

## Deployed Program IDs (Thru Alphanet)

| Program | ID |
|---------|----|
| Policy | `tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM` |
| Settlement | `taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs` |

---

## Status Mapping

| Bridge Result | HTTP Proxy | MCP Response |
|---------------|-----------|-------------|
| `verified_by_thru_program` | 200 | `{ status: 'verified_by_thru_program' }` |
| `program_rejected` | 422 | `{ isError: true, error: 'program_rejected' }` |
| `thru_runtime_unavailable` | 502 | `{ isError: true, error: 'thru_runtime_unavailable' }` |
| `bad_request` | 400 | `{ isError: true, error: 'bad_request' }` |
| missing proof | 402 | `{ isError: true, error: 'payment_required' }` |

---

## Limitations

> **FastPay is a developer preview.**
>
> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program does not transfer funds, debit a wallet, or credit a receiver.
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.

See [LIMITATIONS.md](./LIMITATIONS.md) for the full limitations statement.

---

## v0.3B Settlement Lifecycle and Replay Protection

FastPay v0.3B separates receipt signature validation from invoice settlement state mutation, keying the lifecycle by `invoice_hash` as the primary identity.

### 1. Invoice State Machine
The state machine supports four states, stored in `settled_nonces.json`:
* `available`: The invoice has not been settled and is not currently undergoing settlement.
* `settling`: The invoice is currently undergoing settlement. A lock is placed with a configurable TTL (`FASTPAY_SETTLEMENT_RESERVATION_TTL_MS`, defaulting to 30 seconds).
* `settled`: The invoice settlement has been successfully completed.
* `settlement_unknown`: The settlement process timed out or encountered an ambiguous status.

### 2. Validation Lifecycle (verifyPolicy & verifySettlement)
* In **v0.3B mode** (when `FASTPAY_SETTLEMENT_PROGRAM_ID` is configured):
  * `verifyPolicy` and `verifySettlement` perform **read-only** validation of receipt signatures.
  * They verify Ed25519 cryptography, receipt schemas, and invoice expiration.
  * They **never** mutate the state cache or reserve nonces.
  * If the invoice is already in a finalized state (`settling`, `settled`, or `settlement_unknown`), they return `replay_detected` or `settlement_unknown` respectively.
* In **v0.2 Compatibility mode** (when `FASTPAY_SETTLEMENT_PROGRAM_ID` is absent):
  * `verifyPolicy` automatically consumes the nonce/hash upon successful validation (transitioning the state to `'settled'`), maintaining backwards compatibility and replay protection for legacy deployments.

### 3. Settlement Lifecycle (verifyAndSettlePayment)
* `verifyAndSettlePayment` is the **only** entrypoint allowed to transition an invoice's state.
* The state transitions follow:
  1. `available` &rarr; `settling`: Synchronously reserved at the very beginning of the call (process-local lock).
  2. Runs `verifySettlement` check. If it fails, transitions back to `available`.
  3. Spawns `thru txn execute` to submit the transaction.
  4. On success: transitions to `settled`.
  5. On timeout/ambiguity: transitions to `settlement_unknown`.
  6. On clear pre-submission failure: transitions to `available`.

### 4. Replay Protection
* Nonce reuse is strictly prohibited. Once settled, any subsequent validation or settlement attempt using the same nonce/invoice will be rejected with `replay_detected`.
* Process-local lock atomicity is guaranteed within a single Node.js process using synchronous I/O operations. Cross-process lock atomicity is not supported.

