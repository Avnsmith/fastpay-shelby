# FastPay

FastPay is a payment infrastructure enabling AI Agents to pay per API call or per Model Context Protocol (MCP) Tool invocation on the Thru Network.

## Current Project Status: v0.2 Complete (Wallet Integration)

FastPay is a developer preview. It is not production software.

FastPay v0.2 performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge. FastPay does not yet perform real payment settlement. The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.

See [docs/LIMITATIONS.md](./docs/LIMITATIONS.md) for the full authoritative limitations statement.

### Implementation Matrix

#### Completed

- Thru DevKit installation
- C Program compilation
- ABI authoring and layout verification
- Local build verification
- On-chain deployment of policy program (`tafmJsPj7vz…`)
- On-chain deployment of settlement program (`taYOO1zB049…`)
- On-chain VM execution of policy program (verified)
- On-chain VM execution of settlement program (verified, mock payload)
- Centralized Runtime Bridge (`packages/sdk/src/bridge.ts`)
- Runtime configuration hardening (timeouts, pre-flight checks)
- Client-side Ed25519 keypair generation and signing helpers (v0.2)
- Local cryptographic receipt signature verification (v0.2)
- Nonce replay protection and invoice expiration checks (v0.2)
- Strict default verification gates and explicit dev bypass (v0.2)
- End-to-end developer demo (`npm run demo:e2e` / `make demo`)

#### Not Completed

- Real production settlement protocol (real fund movement/payouts)
- Phantom, MetaMask, or other third-party wallet provider integrations

## Repository Structure

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full component topology and status mapping.

- **`apps/proxy`**: FastPay HTTP 402 Proxy server.
- **`apps/mcp-server`**: Paid MCP tool server (stdio JSON-RPC 2.0).
- **`apps/dashboard`**: Developer metric dashboard (skeleton).
- **`packages/sdk`**: Client SDK + Runtime Bridge + Ed25519 Wallet.
- **`packages/abi`**: ABI definition files and TypeScript bindings (skeleton).
- **`programs/fastpay-settlement`**: Thru VM C contract for settlement (mock payload, Alphanet deployed).
- **`programs/fastpay-policy`**: Thru VM C contract for spend limits (Alphanet deployed).
- **`examples/paid-research-tool`**: End-to-End demo script.

## Getting Started

See [CONTRIBUTING.md](./CONTRIBUTING.md) for full onboarding instructions.

1. Install dependencies:
   ```bash
   make install
   ```
2. Build all workspaces:
   ```bash
   npm run build
   ```
3. Run quality checks:
   ```bash
   npm run lint
   npm test
   ```
4. Run the end-to-end demo:
   ```bash
   # Set env vars first (see .env.example)
   make demo
   ```
5. Run example MCP stdio server manually:
   ```bash
   node apps/mcp-server/dist/src/index.js
   ```
6. Compile C programs manually:
   ```bash
   make -C programs/fastpay-settlement
   make -C programs/fastpay-policy
   ```

## End-to-End Developer Demo

The `demo:e2e` script runs a structured walkthrough of all FastPay flows against the live Thru Alphanet.

### Prerequisites

- `thru` CLI installed and configured on your PATH.
- Alphanet account funded via `thru faucet`.
- Programs deployed (Program IDs are already recorded below).

### Required Environment Variables

```bash
export FASTPAY_POLICY_PROGRAM_ID=tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM
export FASTPAY_SETTLEMENT_PROGRAM_ID=taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs
export FASTPAY_CLI_TIMEOUT_MS=5000   # optional, default 5000ms
export FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=false # optional, default false
```

### Running the Demo

```bash
make demo
```

### Demo Flow

| Step | Action | Expected Result |
|------|--------|-----------------|
| 1 | Pre-flight check | CLI available, env vars printed |
| 2 | GET /api/resource (no proof) | HTTP 402 Payment Required + invoice challenge |
| 3 | GET /api/resource (max_spend: 1000, valid signed receipt) | HTTP 200 verified\_by\_thru\_program |
| 4 | GET /api/resource (max_spend: 0, valid signed receipt) | HTTP 422 program\_rejected (revert 204) |
| 5 | GET /api/resource (no env var) | HTTP 502 thru\_runtime\_unavailable |
| 6 | MCP tool flows (tools/call) | missing→402, malformed→400, valid signed→program result |

### Disclaimer

> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.
> The Runtime Bridge only invokes the deployed Thru programs and maps their execution results.

