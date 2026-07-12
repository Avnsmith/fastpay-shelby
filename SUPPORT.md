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

---

## 4. Live GitHub Actions Workflow

FastPay provides a manually triggered GitHub Actions workflow for on-chain verification across different environment stages.

- **Workflow File**: `.github/workflows/live-settlement.yml`
- **Trigger**: Manual invocation via `workflow_dispatch` on the GitHub Actions tab.

### Required GitHub Variables

Configure the following repository variables for non-sensitive network configuration:

- `FASTPAY_DEVNET_RPC_URL` / `FASTPAY_TESTNET_RPC_URL` / `FASTPAY_MAINNET_RPC_URL`
- `FASTPAY_DEVNET_EXPLORER_URL` / `FASTPAY_TESTNET_EXPLORER_URL` / `FASTPAY_MAINNET_EXPLORER_URL`
- `FASTPAY_DEVNET_POLICY_PROGRAM_ID` / `FASTPAY_TESTNET_POLICY_PROGRAM_ID` / `FASTPAY_MAINNET_POLICY_PROGRAM_ID`
- `FASTPAY_DEVNET_SETTLEMENT_PROGRAM_ID` / `FASTPAY_TESTNET_SETTLEMENT_PROGRAM_ID` / `FASTPAY_MAINNET_SETTLEMENT_PROGRAM_ID`

### Required GitHub Secrets

Configure these repository secrets for signing credentials:

- `FASTPAY_LIVE_PAYER_PRIVATE_SEED`: The private key seed of the test payer account.
- `FASTPAY_LIVE_PAYER_PUBLIC_KEY`: The public key of the test payer account.
- `FASTPAY_LIVE_RECEIVER_ACCOUNT`: The receiver account address.
- `FASTPAY_THRU_CONFIG_B64`: Optional base64-encoded custom `config.yaml` file for the Thru CLI.

### Mainnet Safety Gate

Mainnet runs require strict safety checks:

1. You must provide `confirm_mainnet` input exactly as `I_UNDERSTAND_THIS_MOVES_REAL_FUNDS`.
2. Settlement transaction execution is disabled on Mainnet by default in this candidate release (returns `LIVE TESTS MISCONFIGURED`).
3. Running live developer demos is forced to `false` on Mainnet.

### Result Classifications

- **`LIVE TESTS PASSED`**: All builds, offline checks, live test executions, and balance delta assertions completed with zero errors.
- **`LIVE TESTS FAILED`**: A test assertion failed, accounting verification failed, or signature checks failed.
- **`LIVE TESTS BLOCKED BY EXTERNAL NETWORK`**: Endpoint was unreachable or connection dropped during execution.
- **`LIVE TESTS MISCONFIGURED`**: Required variables or signing secrets were missing, or Mainnet safety gates were triggered.

### Evidence Artifacts

A sanitized evidence artifact named `fastpay-live-settlement-${network}-${run_id}` is produced and uploaded at the end of each run. It includes:

- Git SHA and run metadata
- Deployed program IDs
- Public sender/receiver addresses
- Initial/final balances and deltas
- Settlement transaction status and verified Explorer URLs (if available)

> [!CAUTION]
> Private seeds, signing keys, and raw credentials are **never** uploaded, printed, or recorded in log outputs. All credentials are automatically wiped from the runner during the cleanup phase.
