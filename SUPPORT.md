# Support — FastPay

## Release Status: FastPay v1.0.0-rc.1

This document explains how to perform developer verification and execute demonstrations for FastPay.

---

## 1. Deterministic Local Verification

To perform deterministic offline checks of the SDK, Proxy, and MCP servers using mocked bridge executions:

1. **Compile all workspaces**:
   ```bash
   npm run build
   ```
2. **Lint the codebase**:
   ```bash
   npm run lint
   ```
3. **Execute local test suites**:
   ```bash
   npm run test:ci
   ```

---

## 2. Live Verification

To run integration tests against the live Thru Network (Devnet or Alphanet):

1. **Prerequisites**:
   - The `thru` CLI installed locally and available on your PATH.
   - Active network connectivity to a reachable Thru RPC node.
   - Deployed policy and settlement program IDs on the target network.
   - A funded payer account and a valid receiver account address.
2. **Configuration**:
   ```bash
   export FASTPAY_POLICY_PROGRAM_ID=<your-policy-program-id>
   export FASTPAY_SETTLEMENT_PROGRAM_ID=<your-settlement-program-id>
   export FASTPAY_RUN_LIVE_TESTS=true
   ```
3. **Execute Live Tests**:
   ```bash
   npm run test:live
   ```

> [!WARNING]
> **External Network Dependency**: Live verification connects to the external Thru network. Consensus delays, RPC timeouts, or network outages will block or fail these tests. If the network is unavailable, live tests should be skipped or run in mock mode.

---

## 3. Demo Modes

FastPay supports two distinct demonstration pathways:

### Mocked / Offline Demonstration

- **Command**: `npm run demo:e2e` (with `FASTPAY_RUN_LIVE_TESTS=false` or unset)
- **Behavior**: Runs the full HTTP 402, Proxy retry, and MCP Paid Tool flows using mocked Runtime Bridge responses. Does not perform real on-chain transactions or require external network access.

### Live Native THRU Settlement Demonstration

- **Command**: `FASTPAY_RUN_LIVE_TESTS=true npm run demo:e2e`
- **Behavior**: Connects to the active Thru network, automatically creates temporary test accounts, requests withdrawals from the network faucet, submits transactions on-chain via the `thru` CLI, and asserts exact payer/receiver balance changes.
