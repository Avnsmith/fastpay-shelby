# Contributing to FastPay

## Release Status: FastPay v1.0.0-rc.1

This document outlines the rules, guidelines, and onboarding steps for contributing to the FastPay project.

---

## 1. Contributor Rules & Architecture Constraints

To maintain architectural integrity and prevent code quality issues, all contributions must respect the following rules:

1. **Preserve Component Boundaries**:
   - **Runtime Bridge** (`packages/sdk/src/bridge.ts`) remains the **sole owner** of settlement execution, balance-movement validation, on-chain state verification, and transaction submission.
   - **Proxy** (`apps/proxy`) and **MCP Server** (`apps/mcp-server`) must remain **thin adapters**. They must only parse incoming requests, validate signatures/headers, and delegate all on-chain settlement work directly to the Runtime Bridge.
2. **No Direct CLI Execution**:
   - Do not invoke `thru` CLI subprocesses (`execFile('thru', ...)`) directly from Proxy, MCP, or tests. All network operations must go through the Runtime Bridge APIs.
3. **No Fabricated Test Fields**:
   - Tests must not manufacture or inject mock fields (like `receiver_balance_before`/`receiver_balance_after` in Proxy retry interceptors) that production code is required to return. Tests must assert the actual returned production payloads.
4. **Testing Classifications**:
   - The default CI test pipeline (`npm run test:ci`) must remain deterministic, fast, and entirely offline. No live networks or CLI commands are run during normal PR/branch CI.
   - Live integration checks requiring on-chain credentials or CLI connections must remain opt-in via `FASTPAY_RUN_LIVE_TESTS=true` and manually triggered `workflow_dispatch` workflows (`.github/workflows/live-settlement.yml`).
   - Adding a new network profile to manual verification requires only configuring new GitHub repository variables and secrets, without changing code.
5. **Documentation Integrity**:
   - Update all truthfulness and disclaimer statements in README, Status, and Security docs when any runtime behavior or limitation changes.

---

## 2. Onboarding & Getting Started

### Prerequisites

- **Node.js** ≥ 22 with `npm`
- **Thru CLI** (only required for live test executions)

### Setting Up a Development Workspace

1. **Clone the repository**:
   ```bash
   git clone <repo-url>
   cd ThruVM
   ```
2. **Install dependencies**:
   ```bash
   npm install
   ```
3. **Build the workspaces**:
   ```bash
   npm run build
   ```
4. **Execute local validation checks**:
   ```bash
   npm run lint
   npm run test:ci
   ```
   All 65 local tests must pass successfully.
