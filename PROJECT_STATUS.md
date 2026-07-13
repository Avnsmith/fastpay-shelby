# FastPay — Project Status

**Version**: `1.0.0`
**Date**: 2026-07-13
**Status**: Stable Release

> [!WARNING]
> FastPay remains limited to the documented native THRU settlement model and process-local settlement lifecycle protections.

---

## 1. Release Milestones

- **v0.1 Developer Preview**: **Completed** (Thru DevKit setup, program compilation, and basic Proxy/MCP adapters).
- **v0.2 Wallet Integration**: **Completed** (Ed25519 key generation, receipt payload signing, and local signature validation).
- **v0.3A Settlement Architecture**: **Completed** (Architecture design, transaction flow mapping, and gap analysis).
- **v0.3B Real Settlement**: **Completed & Live-Verified** (Centralized Runtime Bridge, payer and receiver balance evidence checks, process-local replay protection, and HTTPS client transport).
- **v1.0.0-rc.1**: **Release Candidate** (Hardening, version synchronization, documentation alignment, and opt-in live test workflow).
- **v1.0.0 (Current)**: **Stable Release** (Frozen APIs, verified native THRU settlement, and automated offline/live verification separation).
- **Production Release**: **Incomplete** (Requires distributed locking, direct RPC/gRPC node integration, external security audits, and production key management).

---

## 2. Supported Capabilities

| Capability                      | Component      | Status        | Description                                         |
| ------------------------------- | -------------- | ------------- | --------------------------------------------------- |
| HTTP 402 invoice challenge      | `apps/proxy`   | ✓ Implemented | Intercepts requests and yields a 402 challenge      |
| Base64 receipt validation       | `apps/proxy`   | ✓ Implemented | Decodes and validates the `X-FastPay-Proof` header  |
| Ed25519 keypair generation      | `packages/sdk` | ✓ Implemented | Generates RFC 8032 compliant public/private keys    |
| Ed25519 sign & verify           | `packages/sdk` | ✓ Implemented | Computes and locally verifies receipt signatures    |
| Invoice expiry validation       | `packages/sdk` | ✓ Implemented | Rejects expired receipts before network execution   |
| Double-settlement locks         | `packages/sdk` | ✓ Implemented | Process-local locking to prevent concurrent retries |
| Nonce replay protection         | `packages/sdk` | ✓ Implemented | Persistent file-based cache (`settled_nonces.json`) |
| Runtime Bridge                  | `packages/sdk` | ✓ Implemented | Centralized executor invoking Thru CLI subprocesses |
| Payer & Receiver balance checks | `packages/sdk` | ✓ Implemented | Asserts balance movement on-chain post-settlement   |
| Native THRU transfers           | Thru VM        | ✓ Implemented | Settles payments using native THRU assets           |
| Secure HTTPS Client             | `packages/sdk` | ✓ Implemented | Protocol selection and strict TLS verification      |
| Opt-in Live CI Verification     | `.github`      | ✓ Implemented | Manual workflow_dispatch action for live testing    |

---

## 3. Unsupported Capabilities

| Capability                  | Reason                                                                     |
| --------------------------- | -------------------------------------------------------------------------- |
| Multi-Token Settlement      | Only native THRU token is supported.                                       |
| Distributed Locking         | Locks are process-local; does not support clustered proxy setups.          |
| On-Chain Invoice State      | Invoice state and double-settlement caches are not written on-chain.       |
| Browser Wallet Integrations | No Phantom, MetaMask, or Solflare browser wallet connections.              |
| Merchant Dashboard          | The dashboard package remains a skeleton placeholder.                      |
| RPC-Native SDK client       | Bridge spawns CLI subprocesses instead of executing native RPC/gRPC calls. |

---

## 4. Test Suite Status

| Suite                                    | Tests  | Pass   | Fail  | Status     |
| ---------------------------------------- | ------ | ------ | ----- | ---------- |
| `@fastpay/proxy`                         | 11     | 11     | 0     | ✓ PASS     |
| `@fastpay/mcp-server`                    | 11     | 11     | 0     | ✓ PASS     |
| `@fastpay/sdk` (includes Wallet & HTTPS) | 43     | 43     | 0     | ✓ PASS     |
| **Total**                                | **65** | **65** | **0** | ✓ **PASS** |

Command to run deterministic offline tests:

```bash
npm run test:ci
```
