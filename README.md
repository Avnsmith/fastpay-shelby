# FastPay

[![Version](https://img.shields.io/github/v/release/Avnsmith/fastpay-shelby?label=stable)](https://github.com/Avnsmith/fastpay-shelby/releases)
[![FastPay CI](https://github.com/Avnsmith/fastpay-shelby/actions/workflows/ci.yml/badge.svg)](https://github.com/Avnsmith/fastpay-shelby/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

FastPay is a payment infrastructure enabling AI Agents to pay per API call or per Model Context Protocol (MCP) Tool invocation on the Thru Network.

## Release Status: FastPay v1.0.0

> [!WARNING]
> FastPay v1.0.0 is a Stable Release Candidate designation.
> FastPay remains limited to the documented native THRU settlement model and process-local settlement lifecycle protections.

---

## Product Description

FastPay provides developers with:

- **HTTP 402 payment flow**: Intercepts unauthenticated client requests with a `402 Payment Required` challenge and resolves them via signed payment receipts.
- **MCP pay-per-call flow**: Plugs into the Model Context Protocol stdio server to restrict tool usage to clients who attach valid proof of payment.
- **SDK for signed receipts**: Simplifies Ed25519 keypair generation, receipt payload signing, and deserialization.
- **Centralized Runtime Bridge**: Coordinates pre-flight checks, local invoice lifecycle tracking, and invokes the `thru` CLI toolchain to perform transactions on-chain.
- **Native THRU settlement**: Settles payments on-chain using native THRU assets via Thru smart contract execution.
- **Payer and receiver balance verification**: Queries and asserts exact balance changes on-chain to confirm successful asset transfer.

---

## Architecture Summary

```
Client / Agent
     ↓
Proxy or MCP
     ↓
SDK receipt signing
     ↓
Runtime Bridge
     ↓
Policy verification
     ↓
Settlement verification
     ↓
Native THRU settlement
     ↓
SettlementReceipt
```

---

## Getting Started

### Installation & Builds

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Build all workspaces**:
   ```bash
   npm run build
   ```
3. **Run quality checks**:
   ```bash
   npm run lint
   ```

### Running Tests

- **Deterministic CI-safe Tests** (uses mocked Runtime Bridge behavior, run automatically on PRs):
  ```bash
  npm run test:ci
  ```
- **Optional Live Integration Tests** (requires on-chain access, run locally):
  ```bash
  FASTPAY_RUN_LIVE_TESTS=true npm run test:live
  ```
- **Manual Live Network Verification Workflow** (manually triggered via GitHub Actions):
  Uses `.github/workflows/live-settlement.yml` to run verification on Devnet, Testnet, or Mainnet with dynamic RPC/Explorer config. Check [SUPPORT.md](./SUPPORT.md) for required repository variables and secrets.

### Developer Demo

- **Mock Mode Demonstration**:
  ```bash
  npm run demo:e2e
  ```
- **Live Native THRU Settlement Demonstration**:
  ```bash
  FASTPAY_RUN_LIVE_TESTS=true npm run demo:e2e
  ```

### Required Environment Variables

To run live integration tests or the live demo, set the following environment variables:

```bash
export FASTPAY_POLICY_PROGRAM_ID=<your-deployed-policy-program-id>
export FASTPAY_SETTLEMENT_PROGRAM_ID=<your-deployed-settlement-program-id>
export FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=false
export FASTPAY_RUN_LIVE_TESTS=true
```

---

## Limitations

- **Native THRU Only**: FastPay supports native THRU as the sole settlement asset. Multi-token settlement is not supported.
- **Process-Local Lifecycle Cache**: Replay protection and double-settlement checks are process-local and stored in a local file-based JSON cache.
- **No Distributed Lock**: Locking is process-local and is not suitable for clustered or load-balanced proxy deployments.
- **No On-Chain Invoice State**: Invoice state is not stored or persisted on-chain.
- **Not Production-Ready**: Lacks production-grade key management, administrative dashboards, or external audits.
- **Live Verification Prerequisites**: Requires the `thru` CLI installed locally, program deployment, and funded test accounts on the active network.
