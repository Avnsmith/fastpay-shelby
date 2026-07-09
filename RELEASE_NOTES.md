# FastPay — Release Notes

## v0.2.0-developer-preview — 2026-07-09

**FastPay is a developer preview. It is not production software.**

> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.
> The Runtime Bridge only invokes the deployed Thru programs and maps their execution results.

### Summary of Changes in v0.2.0

* **Cryptographic Signatures Verification**: Client-side Ed25519 key generation (`generateKeyPair`), invoice signing (`signReceipt`), and verification (`verifyReceiptSignature`) added to `@fastpay/sdk/wallet`. Key representation is a raw 32-byte cryptographic seed (hex-encoded).
* **Robust Verification Gates**: Implemented 7-gate validation pipeline in `bridge.ts` rejecting unsigned, malformed, expired, or replayed receipts.
* **Nonce Replay & Expiration Checks**: In-memory nonce cache with automatic TTL pruning, skew tolerance expiry validation.
* **HTTP Status Code Mapping**: Updated Proxy HTTP responses to map specific verification failures to:
  * 400 `bad_request` (missing/invalid public key or signature format)
  * 401 `invalid_signature` (cryptographic check failed)
  * 408 `invoice_expired` (expiry window exceeded)
  * 409 `replay_detected` (nonce reused)
* **Dev Bypass Mode**: Explicit bypass with flag `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true` returning `development_unsigned_receipt_accepted` (never returns `verified_by_thru_program` for unsigned proofs).
* **E2E Developer Demo**: Cleaned up the E2E demo (`make demo`) to support full Ed25519 signing flow showing success and rejection cases.

---

## v0.1.0-developer-preview — 2026-07-08


---

## Overview

This release represents the completion of FastPay's Developer Preview phase. FastPay is a proof-of-concept payment infrastructure demonstrating how AI Agents can pay per API call or per Model Context Protocol (MCP) Tool invocation on the Thru Network.

This release is suitable for:
- Developer review and evaluation
- Demonstration of the HTTP 402 payment challenge-response pattern
- Demonstration of MCP paid tool flows
- Study of Thru Alphanet program invocation via CLI subprocess

This release is **not** suitable for:
- Production deployment
- Real payment processing
- Any use case involving real funds

---

## What's Included

### HTTP 402 Proxy Server (`apps/proxy`)
Implements the HTTP 402 challenge-response flow. Issues signed invoice challenges. Validates base64-encoded payment receipts. Delegates policy verification to the Runtime Bridge. Returns standard HTTP status codes.

### MCP Server (`apps/mcp-server`)
Implements stdio-based JSON-RPC 2.0 Model Context Protocol server. Exposes four tools:
- `fastpay_get_price` — returns pricing metadata
- `fastpay_prepare_payment` — issues a nonce-stamped invoice challenge
- `fastpay_verify_receipt` — validates receipt format and delegates to Thru settlement program
- `fastpay_call_paid_tool` — full paid tool invocation flow

### Client SDK (`packages/sdk`)
TypeScript SDK for client-side 402 payment flows:
- `parseInvoice(body)` — parses a 402 invoice challenge
- `serializeReceipt(receipt)` — encodes a receipt as base64
- `requestWithPay(url, options, callback)` — handles 402 detect → pay → retry flow

### Runtime Bridge (`packages/sdk/src/bridge.ts`)
Centralized Thru CLI subprocess manager:
- `verifyPolicy(programId, agentId, maxSpend, timeoutMs)` — invokes policy program
- `verifySettlement(programId, nonce, receiver, amount, signature, timeoutMs)` — invokes settlement program
- `verifyCliAvailable()` — checks `thru` CLI is on PATH
- `runPreflightChecks(envVarName)` — validates config at startup

### Deployed Programs (Thru Alphanet)
| Program | ID |
|---------|----|
| Policy | `tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM` |
| Settlement | `taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs` |

### End-to-End Demo (`examples/paid-research-tool`)
Single-command demo: `make demo`

Demonstrates all flows:
- Pre-flight check (CLI + env vars)
- HTTP 402 (missing proof)
- HTTP 200 (policy success)
- HTTP 422 (policy rejection, revert code 204)
- HTTP 502 (missing configuration)
- MCP missing receipt → payment_required
- MCP malformed receipt → bad_request
- MCP well-formed receipt → verified_by_thru_program

### Documentation
- `README.md` — project overview and getting started
- `CONTRIBUTING.md` — step-by-step onboarding
- `.env.example` — environment variable template
- `docs/ARCHITECTURE.md` — verified component topology
- `docs/LIMITATIONS.md` — authoritative limitations statement
- `docs/FOUNDATION.md` — phase-by-phase build history

---

## Status Map

| HTTP Status | Meaning | Trigger |
|-------------|---------|---------|
| 200 | `verified_by_thru_program` | Policy program exit status 0 |
| 400 | `bad_request` | Malformed proof / invalid input |
| 402 | `payment_required` | Missing X-FastPay-Proof header |
| 422 | `program_rejected` | Program reverts with `user_error` code |
| 502 | `thru_runtime_unavailable` | Missing env var / CLI unavailable / timeout |

---

## Known Issues

1. **Alphanet resets**: If Thru Alphanet resets, deployed program IDs become invalid. Redeploy using `thru program create`.
2. **`thru` CLI required locally**: The Runtime Bridge spawns CLI subprocesses. No SDK-native transaction path exists yet.
3. **Demo receiver is a placeholder**: `DEMO_MERCHANT_ACCOUNT` is a string placeholder with no wallet association.
4. **No signature verification**: Receipt signatures are forwarded to the C program as raw bytes, not cryptographically validated at the bridge layer.

---

## Upgrade Path

This is `v0.1.0-developer-preview`. There is no production version. Future work recommendations are documented in `PROJECT_STATUS.md`.
