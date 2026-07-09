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
