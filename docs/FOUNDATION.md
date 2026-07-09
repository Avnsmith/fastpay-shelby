# FastPay — Build History (Phases 1–10)

**FastPay is a developer preview.** It is not production software and does not perform real payment settlement.

---

## Phase 1: Repository Foundation

- Established npm workspaces monorepo structure.
- Configured linting, formatting, and TypeScript compiler options across all packages.
- Implemented a local verification script `scripts/ci-check.sh` to emulate CI pipelines.
- Installed and verified the official Thru CLI, compiler toolchain, and C SDK.

---

## Phase 2: FastPay Proxy Foundation

- Implemented the HTTP challenge-response proxy server under `apps/proxy` using native Node.js `http` and `crypto` modules.
- Designed the `/health` and `/api/resource` endpoints.
- Built unit tests covering challenge responses, malformed receipts, and pending-verification states.

---

## Phase 3: FastPay SDK Foundation

- Implemented parsing logic (`parseInvoice`) validating the challenge response.
- Implemented serialization logic (`serializeReceipt`) converting receipts to base64.
- Implemented `requestWithPay(...)` wrapping native HTTP requests, detecting 402 errors, capturing challenges, invoking payment callbacks, and retrying.
- Created a paid research tool example app validating full roundtrip integration.

---

## Phase 4: MCP Server Foundation

- Implemented stdio-based JSON-RPC 2.0 Model Context Protocol (MCP) server under `apps/mcp-server`.
- Supported tools list and call operations:
  - `fastpay_get_price` — Pricing metadata lookup.
  - `fastpay_prepare_payment` — Prepares invoice challenges.
  - `fastpay_verify_receipt` — Format validation.
  - `fastpay_call_paid_tool` — Checks receipt existence, structure, and delegates to Thru VM.
- Added 6 unit tests executing mock JSON-RPC stdio calls.

---

## Phase 5: C Programs and ABI

- Compiled RISC-V C programs (`fastpay-policy`, `fastpay-settlement`) using the official toolchain.
- Authored and validated ABI specification files using `thru abi analyze` and `thru abi reflect`.
- Layout structures verified locally against struct alignments.

---

## Phase 6: Thru Alphanet Integration

### 6A — Environment and Funding
- Verified Thru CLI installation, version, and active network configuration.
- Funded Alphanet account via `thru faucet`.
- Confirmed RPC endpoint reachability.

### 6B — Program Lifecycle Verification
- Verified `thru program create` creates a program and returns a Program ID.
- Verified `thru txn execute` submits instruction hex to a deployed program.
- Verified `thru txn get` retrieves execution receipts.

### 6C — FastPay Runtime Bridge (Initial)
- Replaced 501 Not Implemented placeholders with real `thru txn execute` subprocess invocations.
- Implemented error mapping: exit 0 → 200, user_error → 422, CLI failure → 502, malformed → 400.
- Deployed policy program: `tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM`
- Deployed settlement program: `taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs`

---

## Phase 7: Centralized Runtime Bridge

- Refactored all Thru CLI subprocess execution into a single Runtime Bridge module (`packages/sdk/src/bridge.ts`).
- Exposed two stable bridge functions: `verifyPolicy(...)` and `verifySettlement(...)`.
- Updated Proxy to call `verifyPolicy(...)` only — no raw CLI calls.
- Updated MCP Server to call `verifySettlement(...)` only — no raw CLI calls.
- All 18 tests pass with 0 failures.

---

## Phase 8: Runtime Configuration Hardening

- Added configurable subprocess execution timeout (`FASTPAY_CLI_TIMEOUT_MS`, default 5000ms).
- Added `verifyCliAvailable()` helper checking `thru --version` before invocation.
- Added `runPreflightChecks(envVarName)` running at server startup.
- Added request-time env var and CLI availability validation in Proxy and MCP server.
- Added CLI timeout test cases to Proxy and MCP test suites.
- All 18 tests pass with 0 failures.

---

## Phase 9: End-to-End Developer Demo

- Replaced the SDK-only example stub with a comprehensive e2e demo script.
- Demo covers 6 flows: pre-flight, 402, 200, 422, 502, and MCP paid tool.
- Added `npm run demo:e2e` root script.
- Updated `README.md` with demo instructions and required env vars.
- All 18 tests pass. Demo runs to completion with all checkmarks ✓.

---

## Phase 10: Developer Preview Package Cleanup

- Created `docs/ARCHITECTURE.md` — verified component topology and status mapping.
- Created `docs/LIMITATIONS.md` — authoritative single-source limitations statement.
- Updated `docs/FOUNDATION.md` — covers Phases 1–10 (this file).
- Created `CONTRIBUTING.md` — step-by-step onboarding for new developers.
- Created `.env.example` — all supported environment variables with descriptions.
- Updated `README.md` — added Limitations section, Architecture reference, Contributing link.
- Updated `Makefile` — added `make demo` target.

---

## Phase 11: v0.2 Wallet Integration (Ed25519 Cryptographic Verification)

- Implemented client-side Ed25519 key generation (`generateKeyPair`), deterministic sorted JSON signing payload (`buildSigningPayload`), and receipt signature signing (`signReceipt`) inside `@fastpay/sdk/wallet`. Key representation is a raw 32-byte cryptographic seed (hex-encoded).
- Built 19 unit tests validating keypair creation, sorting, signing, and signature formats.
- Implemented a robust 7-gate validation pipeline inside `bridge.ts` to perform format checks, skew-tolerant expiration checks, in-memory nonce replay cache, and cryptographic Ed25519 checks.
- Refactored Proxy server (`apps/proxy`) and MCP server (`apps/mcp-server`) to enforce signature validation by default.
- Added explicit developer bypass gate `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true` returning a distinct `development_unsigned_receipt_accepted` code (does not invoke Thru VM).
- Added `.unref()` calls to long-running map pruning timers to ensure Node test suites terminate automatically.
- Refactored E2E developer demo (`make demo`) to negotiate HTTP 402 challenge dynamically and execute signed requests.

---


## Persistent Limitations (All Phases)

> The settlement program currently does not perform real payment settlement.
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.
> It does not add cryptographic verification, wallet verification, merchant payout, or production settlement.

See [LIMITATIONS.md](./LIMITATIONS.md) for the full authoritative statement.
