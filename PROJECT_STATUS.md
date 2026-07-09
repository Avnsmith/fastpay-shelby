# FastPay — Project Status

**Version**: `0.2.0-wallet-integration`
**Date**: 2026-07-09
**Status**: ACTIVE — v0.2 Wallet Integration

> **FastPay is a developer preview. It is not production software.**
>
> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program does not transfer funds, debit a wallet, or credit a receiver.

---

## Current Version

| Field | Value |
|-------|-------|
| Version | `0.2.0-wallet-integration` |
| Phase | v0.2 (complete) |
| Network | Thru Alphanet (testnet) |
| Policy Program ID | `tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM` |
| Settlement Program ID | `taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs` |
| Node.js runtime | TypeScript → ESM (NodeNext) |
| Cryptography | Node.js native `crypto` — Ed25519 (RFC 8032) |
| RISC-V toolchain | `riscv64-unknown-elf-gcc` 15.2.0 |

---

## Supported Capabilities

These capabilities are implemented, tested, and verified on Thru Alphanet:

| Capability | Component | Status |
|------------|-----------|--------|
| HTTP 402 invoice challenge | `apps/proxy` | ✓ Implemented |
| Base64 receipt validation | `apps/proxy` | ✓ Implemented |
| **Ed25519 keypair generation** | `packages/sdk/wallet.ts` | ✓ **NEW v0.2** |
| **Canonical signing payload** | `packages/sdk/wallet.ts` | ✓ **NEW v0.2** |
| **Ed25519 sign receipt** | `packages/sdk/wallet.ts` | ✓ **NEW v0.2** |
| **Ed25519 verify signature** | `packages/sdk/bridge.ts` | ✓ **NEW v0.2** |
| **Invoice expiry check** | `packages/sdk/bridge.ts` | ✓ **NEW v0.2** |
| **Nonce replay protection** | `packages/sdk/bridge.ts` | ✓ **NEW v0.2** |
| **Strict default mode** | Proxy + MCP | ✓ **NEW v0.2** |
| **Dev bypass flag** | Proxy + MCP | ✓ **NEW v0.2** |
| MCP `fastpay_get_price` | `apps/mcp-server` | ✓ Implemented |
| MCP `fastpay_prepare_payment` | `apps/mcp-server` | ✓ Implemented |
| MCP `fastpay_verify_receipt` | `apps/mcp-server` | ✓ Implemented |
| MCP `fastpay_call_paid_tool` | `apps/mcp-server` | ✓ Implemented |
| SDK `parseInvoice` | `packages/sdk` | ✓ Implemented |
| SDK `serializeReceipt` | `packages/sdk` | ✓ Implemented |
| SDK `requestWithPay` | `packages/sdk` | ✓ Implemented |
| Runtime Bridge `verifyPolicy` | `packages/sdk/bridge` | ✓ Implemented |
| Runtime Bridge `verifySettlement` | `packages/sdk/bridge` | ✓ Implemented |
| CLI availability pre-flight check | `packages/sdk/bridge` | ✓ Implemented |
| Configurable subprocess timeout | `packages/sdk/bridge` | ✓ Implemented |
| On-chain policy program execution | Thru Alphanet | ✓ Verified |
| On-chain settlement program execution | Thru Alphanet | ✓ Verified (mock payload) |
| Policy revert detection (user_error) | `packages/sdk/bridge` | ✓ Verified (code 204) |
| End-to-end demo (`make demo`) | `examples/` | ✓ All 9 checkmarks pass |

---

## Unsupported Capabilities

These capabilities are explicitly NOT implemented in this release:

| Capability | Reason |
|------------|--------|
| Real payment settlement | No wallet integration; no fund transfer |
| Cryptographic signature verification | Signatures forwarded as raw bytes only |
| Wallet address validation | No wallet SDK connected |
| On-chain balance checks | Not implemented |
| Real merchant payout | `DEMO_MERCHANT_ACCOUNT` placeholder only |
| Production deployment | Alphanet only; no mainnet programs |
| Authentication on Proxy server | No auth middleware implemented |
| Multi-program policy routing | Single program ID per server instance |
| Receipt replay protection | No nonce deduplication store |
| Webhook / callback on settlement | Not implemented |
| Dashboard (functional) | Skeleton only |

---

## Known Limitations

1. **Thru Alphanet resets**: If the network resets, program IDs become invalid. Redeploy using `thru program create` and update env vars.
2. **`thru` CLI dependency**: The Runtime Bridge spawns CLI subprocesses. No SDK-native transaction path is available yet.
3. **Demo receiver placeholder**: `DEMO_MERCHANT_ACCOUNT` is a hardcoded string; no wallet is associated.
4. **No signature validation at bridge**: Receipt signatures are passed through to the C program without Ed25519 or ECDSA verification.
5. **Single program per server**: `FASTPAY_POLICY_PROGRAM_ID` and `FASTPAY_SETTLEMENT_PROGRAM_ID` configure one program each. No routing to multiple programs.
6. **No nonce replay protection**: The same nonce can be submitted multiple times; there is no deduplication.
7. **No audit log**: Execution results are not persisted anywhere.

---

## Test Status

| Suite | Tests | Pass | Fail | Status |
|-------|-------|------|------|--------|
| `@fastpay/proxy` | 7 | 7 | 0 | ✓ PASS |
| `@fastpay/mcp-server` | 7 | 7 | 0 | ✓ PASS |
| `@fastpay/sdk` | 4 | 4 | 0 | ✓ PASS |
| `@fastpay/abi` | — | — | — | No tests |
| `@fastpay/dashboard` | — | — | — | No tests |
| `@fastpay/program-policy` | — | — | — | No tests |
| `@fastpay/program-settlement` | — | — | — | No tests |
| **Total** | **18** | **18** | **0** | ✓ **PASS** |

Command: `npm test`

---

## Demo Status

| Step | Flow | Expected | Status |
|------|------|----------|--------|
| 1 | Pre-flight check | CLI ✓, env vars ✓ | ✓ PASS |
| 2 | Missing proof | HTTP 402 | ✓ PASS |
| 3 | Policy success | HTTP 200 `verified_by_thru_program` | ✓ PASS |
| 4 | Policy rejection | HTTP 422 `program_rejected` (code 204) | ✓ PASS |
| 5 | Missing config | HTTP 502 `thru_runtime_unavailable` | ✓ PASS |
| 6a | MCP missing receipt | `payment_required` | ✓ PASS |
| 6b | MCP malformed receipt | `bad_request` | ✓ PASS |
| 6c | MCP well-formed receipt | `verified_by_thru_program` | ✓ PASS |

Command: `make demo`

---

## Runtime Status

| Component | Status | Notes |
|-----------|--------|-------|
| Thru CLI | ✓ Available | `thru --version` responds |
| Thru Alphanet RPC | ✓ Reachable | `rpc.alphanet.thru.org` |
| Policy program | ✓ Active | `tafmJsPj7vz…` on Alphanet |
| Settlement program | ✓ Active | `taYOO1zB049…` on Alphanet |
| Subprocess timeout | ✓ Configured | Default 5000ms; override via `FASTPAY_CLI_TIMEOUT_MS` |
| Pre-flight checks | ✓ Enabled | Runs at Proxy and MCP server startup |

---

## Recommendation for Future Work

The following work is recommended before this project is extended beyond a developer preview. **None of these are implemented or claimed in the current release.**

### Priority 1 — Minimum for Trustworthy Demo
- [ ] **Nonce deduplication**: Store used nonces in memory or persistent store to prevent replay.
- [ ] **Structured audit log**: Persist execution results (program, payload hash, status, timestamp) for review.

### Priority 2 — Required for Any Production Path
- [ ] **Cryptographic signature verification**: Implement Ed25519 or secp256k1 signature validation at the bridge layer before forwarding to the Thru program.
- [ ] **Wallet SDK integration**: Connect to a wallet SDK to verify sender balance before accepting proof.
- [ ] **Real settlement program logic**: Replace the C program settlement stub with actual payment transfer logic using Thru's native token or a stablecoin.
- [ ] **Proxy authentication**: Add API key or bearer token authentication to the Proxy server.

### Priority 3 — Required for Production Infrastructure
- [ ] **SDK-native transaction submission**: Replace CLI subprocess spawning with the official Thru SDK transaction API to eliminate CLI dependency and improve reliability.
- [ ] **Mainnet deployment**: Deploy programs on Thru mainnet with real program IDs.
- [ ] **Security audit**: Conduct a formal security review of the bridge, serialization, and C programs.
- [ ] **Receipt replay protection**: Implement time-bounded nonce windows.

### Priority 4 — Developer Experience
- [ ] **Dashboard**: Implement the `apps/dashboard` skeleton with real metrics.
- [ ] **Multi-program routing**: Allow the Proxy to route different resources to different policy programs.
- [ ] **SDK npm package**: Publish `@fastpay/sdk` to npm for external consumption.

---

## Freeze Statement

This project is frozen at `v0.1.0-developer-preview` as of 2026-07-08.

No further changes will be made to source code, runtime behavior, C programs, ABI files, or tests under this freeze. Documentation corrections only are permitted if factual errors are discovered.

This concludes the FastPay Developer Preview.
