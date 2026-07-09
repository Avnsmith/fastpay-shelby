# Contributing to FastPay

**FastPay is a developer preview.** It is not production software.

> The settlement program currently does not perform real payment settlement.
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.
> It does not add cryptographic verification, wallet verification, merchant payout, or production settlement.

---

## Prerequisites

Before contributing or running the demo, you need:

1. **Node.js** ≥ 18 with `npm` ≥ 9
2. **Thru CLI** installed and on your `PATH`
   - Install: follow [Thru DevKit setup](https://docs.thru.network)
   - Verify: `thru --version`
3. **Thru Alphanet account** funded via faucet
   - Fund: `thru faucet`
   - Check balance: `thru account balance`
4. **RISC-V toolchain** (only needed if recompiling C programs)
   - Installed automatically with the Thru DevKit

---

## Getting Started

### 1. Clone the repository

```bash
git clone <repo-url>
cd ThruVM
```

### 2. Install dependencies

```bash
make install
# or: npm install
```

### 3. Build all workspaces

```bash
npm run build
```

### 4. Run quality checks

```bash
npm run lint
npm test
```

All 18 tests should pass with 0 failures.

---

## Running the End-to-End Demo

### Set required environment variables

Copy the example env file and fill in your values:

```bash
cp .env.example .env
# then edit .env, or export directly:
export FASTPAY_POLICY_PROGRAM_ID=tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM
export FASTPAY_SETTLEMENT_PROGRAM_ID=taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs
export FASTPAY_CLI_TIMEOUT_MS=5000   # optional, default 5000ms
```

### Run the demo

```bash
npm run demo:e2e
# or:
make demo
```

The demo walks through all six verification flows and prints a ✓ for each one.

Expected output summary:

```
STEP 1 — Pre-flight Check           ✓ CLI available, env vars set
STEP 2 — Missing Proof              ✓ HTTP 402 Payment Required
STEP 3 — Policy Success             ✓ HTTP 200 verified_by_thru_program
STEP 4 — Policy Rejection           ✓ HTTP 422 program_rejected (revert 204)
STEP 5 — Missing Config             ✓ HTTP 502 thru_runtime_unavailable
STEP 6 — MCP Paid Tool Flow         ✓ 402 / 400 / verified_by_thru_program
```

---

## Repository Structure

```
apps/
  proxy/         HTTP 402 Proxy server
  mcp-server/    Paid MCP tool server (stdio JSON-RPC)
  dashboard/     Developer metric dashboard (skeleton)

packages/
  sdk/           Client SDK + Runtime Bridge
  abi/           ABI definition files and TypeScript bindings

programs/
  fastpay-policy/      RISC-V C program — policy enforcement
  fastpay-settlement/  RISC-V C program — settlement (mock)

examples/
  paid-research-tool/  End-to-end demo script

docs/
  ARCHITECTURE.md   Component topology and status mapping
  LIMITATIONS.md    Authoritative limitations statement
  FOUNDATION.md     Phase-by-phase build history
```

---

## Extending FastPay

### Adding a Proxy route
Edit `apps/proxy/src/server.ts`. Follow the existing `GET /api/resource` pattern. Call `verifyPolicy(...)` from `@fastpay/sdk` — do not spawn CLI subprocesses directly.

### Adding an MCP tool
Edit `apps/mcp-server/src/server.ts`. Add the tool definition to `tools/list` and a handler in `tools/call`. Call `verifySettlement(...)` from `@fastpay/sdk` for settlement flows.

### Recompiling C programs
```bash
make -C programs/fastpay-policy
make -C programs/fastpay-settlement
```

Do not change program logic without updating the ABI and redeploying.

### Running with a custom program
```bash
export FASTPAY_POLICY_PROGRAM_ID=<your-program-id>
export FASTPAY_SETTLEMENT_PROGRAM_ID=<your-program-id>
npm run demo:e2e
```

---

## Known Limitations

See [docs/LIMITATIONS.md](./docs/LIMITATIONS.md) for the full authoritative list.

Short version:
- No real payment settlement.
- No cryptographic signature verification.
- No wallet integration.
- Alphanet only — no production deployment.
