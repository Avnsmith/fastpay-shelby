# FastPay — Changelog

All notable changes are documented in this file.

**FastPay v1.0.0 is stable. The APIs are frozen, but it remains process-local.**

---

## [1.0.0] — 2026-07-13

### Added

- **API Stability**: Frozen public SDK index, types, and the structural contract of `SettlementReceipt`.
- **Local Ed25519 Receipt Verification**: Strict default signature verification gates.
- **Secure Transport Selection**: Enforced standard HTTP/HTTPS client dynamic selection with strict TLS check.
- **HTTP 402 Flow**: Intercepts unauthenticated resource requests with challenge invoice maps.
- **MCP Stdio Server Flow**: Integrates paid tool executions with JSON-RPC stdio bindings.
- **Runtime Bridge Settlement**: Promoted Runtime Bridge as single owner of native THRU transactions execution and payer/receiver post-settlement balance audits.
- **Invoice Lifecycle Machine**: Integrated process-local locks (`available`, `settling`, `settled`, `settlement_unknown`) to prevent double-settlement.
- **Opt-In Live GHA Verification**: Manually triggered workflow for live staging validations.

---

## [1.0.0-rc.1] — 2026-07-12

### Added

- **Native THRU Settlement**: Supports real payment settlement in native THRU token.
- **Payer-Authorized Settlement**: Integrated signature verification and transaction execution using real value movement on-chain.
- **Balance Evidence Validation**: Runtime Bridge queries and verifies exact payer/receiver balance changes post-transaction.
- **Frozen SettlementReceipt**: Secure metadata output proving transaction hashes and balance deltas.
- **Invoice Hash Lifecycle State Machine**: Implements `available`, `settling`, `settled`, and `settlement_unknown` status tracks.
- **Replay Protection**: Persistent file-based cache (`settled_nonces.json`) to prevent double-settlement.
- **Secure HTTPS Client**: Selected dynamically based on protocol and enforces strict TLS certificate checking.
- **Opt-In Live CI Workflow**: Adds manual `workflow_dispatch` Action for live verification separate from local offline testing.

### Changed

- **Response Contract Alignment**: Final payment success status changed from `verified_by_thru_program` (an internal program result) to `settled`.
- **Versioning Synchronization**: Standardized all package manifests, lockfiles, and server initialize responses to `1.0.0-rc.1`.

### Security

- **Local Ed25519 Signature Verification**: Locally signs and validates all receipts before any execution.
- **Strict Default Rejection**: Unsigned receipts are rejected unless `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true` is explicitly set in development.
- **TLS Certificate Enforcement**: Rejects invalid hostname AltName or self-signed certs by default.

---

## [0.2.0-wallet-integration] — 2026-07-09

### Added (v0.2 — Wallet Integration / Ed25519 Signature Verification)

- `packages/sdk/src/wallet.ts` — Ed25519 helpers using Node.js native crypto.
- `packages/sdk/tests/wallet.test.ts` — 19 unit tests covering all crypto operations.
- `packages/sdk/tsconfig.src.json` — Source-only tsconfig for correct monorepo build order.

### Changed (v0.2)

- `packages/sdk/src/bridge.ts` — 7-gate signature pipeline: dev-bypass → public_key format → signature format → expiry → nonce replay → Ed25519 verify → CLI. New result types: `invalid_signature`, `invoice_expired`, `replay_detected`, `development_unsigned_receipt_accepted`.
- `packages/sdk/src/types.ts` — `FastPayReceipt` extended with `public_key`, `expires_at`, `amount`, `receiver`, `resource`, `program` fields.
- `apps/proxy/src/server.ts` — Challenge store, strict signature gates, new HTTP status codes 401/408/409, dev bypass support.
- `apps/mcp-server/src/server.ts` — Signature enforcement for all paid tool calls, new status mapping.
- All test files updated to use real Ed25519 signatures.
- `docs/LIMITATIONS.md` — Truthfulness statement updated.

### Security Behavior (v0.2 Default)

| Error                                                   | HTTP Status                               |
| ------------------------------------------------------- | ----------------------------------------- |
| Missing `public_key`                                    | 400 bad_request                           |
| Invalid `public_key` format                             | 400 bad_request                           |
| Missing/invalid `signature` format                      | 400 bad_request                           |
| Expired invoice                                         | 408 invoice_expired                       |
| Replayed nonce                                          | 409 replay_detected                       |
| Invalid Ed25519 signature                               | 401 invalid_signature                     |
| Dev bypass (`FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true`) | 200 development_unsigned_receipt_accepted |

### Truthfulness

> FastPay v0.2 performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
> FastPay does not yet perform real payment settlement.

---

## [0.1.0-developer-preview] — 2026-07-08

### Added (Phase 10 — Developer Preview Package Cleanup)

- `docs/ARCHITECTURE.md` — verified component topology, program IDs, and status mapping table
- `docs/LIMITATIONS.md` — authoritative single-source limitations statement with verbatim disclaimer
- `CONTRIBUTING.md` — step-by-step onboarding guide for new developers
- `.env.example` — environment variable template with Alphanet program IDs pre-filled
- `RELEASE_NOTES.md` — this project's release notes
- `CHANGELOG.md` — this file
- `PROJECT_STATUS.md` — current project status, capabilities, and future work recommendations
- `make demo` target in Makefile

### Changed (Phase 10)

- `README.md` — updated to Phase 10 status; added Limitations, Architecture, Contributing links; corrected Getting Started section
- `docs/FOUNDATION.md` — updated to cover Phases 1–10; removed stale "unauthorized Phase 5" label

---

## [0.1.0-phase9] — 2026-07-08

### Added (Phase 9 — End-to-End Developer Demo)

- `examples/paid-research-tool/src/index.ts` — comprehensive 6-flow e2e demo script (replaces SDK-only stub)
- `npm run demo:e2e` root script
- `@fastpay/proxy` and `@fastpay/mcp-server` as dependencies of the example package
- `exports` field in `apps/mcp-server/package.json` to expose `McpServer` as library import

### Changed (Phase 9)

- `README.md` — added End-to-End Developer Demo section with flow table and env vars
- `examples/paid-research-tool/package.json` — added `demo` script and new dependencies

---

## [0.1.0-phase8] — 2026-07-08

### Added (Phase 8 — Runtime Configuration Hardening)

- `verifyCliAvailable()` — checks `thru` CLI availability before subprocess invocation
- `runPreflightChecks(envVarName)` — validates env vars and CLI at server startup
- `FASTPAY_CLI_TIMEOUT_MS` environment variable support (default 5000ms)
- CLI timeout test case in `apps/proxy/tests/server.test.ts`
- CLI timeout test case in `apps/mcp-server/tests/mcp.test.ts`

### Changed (Phase 8)

- `packages/sdk/src/bridge.ts` — added timeout support, `verifyCliAvailable`, `runPreflightChecks`
- `packages/sdk/src/index.ts` — exported new bridge helpers
- `apps/proxy/src/server.ts` — added request-time CLI + env var checks; startup preflight; `FASTPAY_CLI_TIMEOUT_MS` usage
- `apps/mcp-server/src/server.ts` — added request-time CLI + env var checks; `FASTPAY_CLI_TIMEOUT_MS` usage
- `apps/mcp-server/src/index.ts` — added startup preflight check

---

## [0.1.0-phase7] — 2026-07-08

### Changed (Phase 7 — Centralized Runtime Bridge)

- `packages/sdk/src/bridge.ts` — consolidated all Thru CLI subprocess execution; exposed `verifyPolicy` and `verifySettlement`
- `packages/sdk/src/index.ts` — exported bridge verification routines and types
- `apps/proxy/src/server.ts` — removed direct subprocess calls; delegates to `verifyPolicy` only
- `apps/mcp-server/src/server.ts` — removed direct subprocess calls; delegates to `verifySettlement` only

---

## [0.1.0-phase6c] — 2026-07-08

### Added (Phase 6C — FastPay Runtime Bridge Initial)

- Initial CLI subprocess execution replacing 501 Not Implemented stubs
- Error mapping: exit 0 → 200, `user_error` → 422, CLI failure → 502, malformed → 400
- `FASTPAY_POLICY_PROGRAM_ID` and `FASTPAY_SETTLEMENT_PROGRAM_ID` environment variable support

### Deployed

- Policy program: `tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM` (Thru Alphanet)
- Settlement program: `taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs` (Thru Alphanet)

---

## [0.1.0-phase6b] — 2026-07-08

### Verified (Phase 6B — Program Lifecycle Verification)

- `thru program create` lifecycle documented
- `thru txn execute` payload format verified
- `thru txn get` receipt retrieval verified

---

## [0.1.0-phase6a] — 2026-07-08

### Added (Phase 6A — Environment and Funding)

- Thru Alphanet account funded via `thru faucet`
- Environment readiness audit documented in `docs/`

---

## [0.1.0-phase5] — Prior

### Added (Phase 5 — C Programs and ABI)

- RISC-V C programs: `programs/fastpay-policy/`, `programs/fastpay-settlement/`
- ABI specification files validated via `thru abi analyze` and `thru abi reflect`
- `packages/abi/` TypeScript ABI definitions

---

## [0.1.0-phase4] — Prior

### Added (Phase 4 — MCP Server Foundation)

- `apps/mcp-server/` — stdio JSON-RPC 2.0 MCP server
- Tools: `fastpay_get_price`, `fastpay_prepare_payment`, `fastpay_verify_receipt`, `fastpay_call_paid_tool`
- 6 unit tests

---

## [0.1.0-phase3] — Prior

### Added (Phase 3 — SDK Foundation)

- `packages/sdk/` — `parseInvoice`, `serializeReceipt`, `requestWithPay`
- Integration test: full 402 → pay → retry roundtrip

---

## [0.1.0-phase2] — Prior

### Added (Phase 2 — Proxy Foundation)

- `apps/proxy/` — HTTP 402 challenge-response proxy
- Endpoints: `GET /health`, `GET /api/resource`
- 4 unit tests

---

## [0.1.0-phase1] — Prior

### Added (Phase 1 — Repository Foundation)

- npm workspaces monorepo structure
- TypeScript, ESLint, Prettier configuration
- `scripts/ci-check.sh`
- Thru CLI, compiler toolchain, and C SDK installation
