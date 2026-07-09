# Support — FastPay

This document explains the support scope for FastPay v0.2, how to run tests, and how to execute the developer demo.

---

## Verbatim Truthfulness Statement

> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.

---

## Developer Preview Scope

FastPay is a **developer preview** and is provided "as-is" without official production support. It is intended for:
* Evaluation of the HTTP 402 challenge-response pattern.
* Testing Model Context Protocol (MCP) paid tool integration.
* Demonstrating local cryptographic signing and verification gates.

Official support channels, production service level agreements (SLAs), and bug bounties for live assets are **not available** for this release.

---

## How to Reproduce Tests

The test suite validates the wallet helpers, proxy server, and MCP tool handlers.

### 1. Build the Monorepo
Clean and compile all packages in the correct dependency order:
```bash
# Clear old builds
find . -name "dist" -type d -exec rm -rf {} +

# Build SDK src, proxy, MCP server, and tests in sequence
npx tsc -p packages/sdk/tsconfig.src.json
npx tsc -p apps/proxy/tsconfig.json
npx tsc -p apps/mcp-server/tsconfig.json
rm -rf packages/sdk/dist/src
npx tsc -p packages/sdk/tsconfig.json
```

### 2. Run Tests
To run all test suites across workspaces:
```bash
npm test
```
All tests run to completion and exit automatically.

---

## How to Run the Demo

The end-to-end demo performs a full simulation of the 402 negotiation, Ed25519 payload signature signing, policy execution, and MCP paid tool flows against live Thru Alphanet.

### 1. Set Up Environment Variables
Configure the deployed program IDs (see `.env.example`):
```bash
export FASTPAY_POLICY_PROGRAM_ID=tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM
export FASTPAY_SETTLEMENT_PROGRAM_ID=taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs
export FASTPAY_CLI_TIMEOUT_MS=5000
export FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=false
```

### 2. Run the Demo
```bash
make demo
```
This runs the full 6-step walkthrough demonstrating:
1. Pre-flight config check.
2. HTTP 402 challenge on missing receipt.
3. HTTP 200 policy success using key generation and valid Ed25519 signing.
4. HTTP 422 program rejection (revert 204) using a valid signature but setting `max_spend` to 0.
5. HTTP 502 unavailable runtime mock check.
6. MCP tool server paid flows (missing, malformed, and valid signed receipt tool calls).
