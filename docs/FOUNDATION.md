# FastPay — Build History

## Release Status: FastPay v1.0.0-rc.1

---

## Phase 1: Repository Foundation

- Established npm workspaces monorepo structure.
- Configured TypeScript compiler options, ESLint, and Prettier rules.
- Configured local verification pipelines and installed the official Thru CLI toolchain.

## Phase 2: Proxy Foundation

- Implemented the HTTP 402 challenge-response proxy server under `apps/proxy`.
- Developed `/health` and `/api/resource` endpoints.
- Built unit tests validating challenge responses, malformed receipts, and pending-verification states.

## Phase 3: SDK Foundation

- Implemented `parseInvoice`, `serializeReceipt`, and `requestWithPay` helpers in `packages/sdk`.
- Built local integration tests validating client-side 402 retry roundtrips.

## Phase 4: MCP Server Foundation

- Implemented the stdio JSON-RPC 2.0 Model Context Protocol (MCP) server under `apps/mcp-server`.
- Developed paid tools: `fastpay_get_price`, `fastpay_prepare_payment`, `fastpay_verify_receipt`, and `fastpay_call_paid_tool`.

## Phase 5: C Programs and ABI

- Compiled RISC-V C programs (`fastpay-policy`, `fastpay-settlement`) using the official compiler.
- Generated and validated ABI specification files using `thru abi analyze` and `thru abi reflect`.

## Phase 6: Thru Alphanet Integration

- Set up account funding via the network faucet.
- Verified `thru program create`, `thru txn execute`, and `thru txn get` operations.
- Implemented the initial Runtime Bridge executing subprocesses and mapping exit codes.

## Phase 7: Centralized Runtime Bridge

- Refactored all subprocess calls into a single Runtime Bridge module (`packages/sdk/src/bridge.ts`).
- Exposed stable `verifyPolicy` and `verifySettlement` helper routines.

## Phase 8: Runtime Configuration Hardening

- Implemented configurable timeouts (`FASTPAY_CLI_TIMEOUT_MS`).
- Developed startup pre-flight checks (`verifyCliAvailable`, `runPreflightChecks`).

## Phase 9: End-to-End Developer Demo

- Developed a comprehensive E2E demo script (`examples/paid-research-tool`).
- Covered all flows: preflight check, HTTP 402, HTTP 200, HTTP 422, HTTP 502, and MCP tools.

## Phase 10: Developer Preview Package Cleanup

- Generated architectural diagrams and limitations statements.
- Authored `CONTRIBUTING.md` and `.env.example` templates.

## Phase 11: v0.2 Wallet Integration

- Integrated client-side Ed25519 key generation and payload signing in `packages/sdk/wallet`.
- Added a 7-gate validation pipeline to verify signatures, expiration skew, and nonces.
- Implemented the development bypass flag `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true`.

## Phase 12: v0.3B Settlement Lifecycle & Hardening (v1.0.0-rc.1)

- **Real Payment Settlement**: Implemented native THRU value movement using Thru program execution.
- **Balance Evidence Checks**: Developed post-settlement balance checks asserting exact payer/receiver balance changes.
- **Persistent Replay Cache**: Upgraded process-local replay prevention to record settled nonces in `settled_nonces.json`.
- **Invoice State Machine**: Developed state locks (`available`, `settling`, `settled`, `settlement_unknown`) to prevent double-settlement.
- **Secure HTTPS Client**: Implemented dynamic `https` protocol selection and strict TLS verification.
- **Opt-in Live CI Integration**: Added manual `workflow_dispatch` workflows for on-chain tests.
