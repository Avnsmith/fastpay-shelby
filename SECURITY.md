# Security Policy — FastPay

**FastPay is a developer preview. It is not production-ready software.**

This document outlines the security model, unsupported assumptions, and disclosure process for FastPay v0.2.

---

## Verbatim Truthfulness Statement

> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
> The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.

---

## Supported Security Model (v0.2)

The current developer preview supports the following local verification mechanisms:
1. **Ed25519 Signature Verification**: Senders must cryptographically sign invoice challenges using an Ed25519 keypair. The bridge verifies this signature locally before executing the Thru program.
2. **Deterministic Payload Binding**: The signing payload binds to the `agent_id`, `amount`, `expires_at`, `nonce`, `program`, `public_key`, `receiver`, and `resource` parameters in alphabetical sorted order.
3. **Nonce Replay Prevention**: A local in-memory nonce cache rejects replayed transactions.
4. **Invoice Expiration check**: Invoices with expired `expires_at` timestamps (subject to a clock skew buffer) are rejected.
5. **Strict Gates**: By default, unsigned or malformed requests fail at the proxy and MCP tool boundary.

---

## Unsupported Security Assumptions

FastPay does **not** protect against the following attacks, which are out of scope for the current developer preview:
1. **Double Spending**: Because there is no real ledger balance check or wallet state tracking, double-spending or signing multiple receipts exceeding actual on-chain balances is not blocked.
2. **Sybil/Replay after Restart**: The nonce cache is in-memory; restarting the proxy or MCP server resets the cache, allowing nonces to be replayed.
3. **On-Chain Cryptographic Execution**: Signature checking is performed entirely at the Node.js middleware layer. The deployed C smart contract (`fastpay_policy` or `fastpay_settlement`) does not cryptographically check the signature internally.
4. **Denial of Service**: The local RPC connection to the Thru node is not rate-limited or protected against exhaustion.

---

## Responsible Disclosure

If you discover a security vulnerability in the FastPay codebase, please contact the development team privately. Do not open public GitHub issues.

Please submit detailed report steps to `security@fastpay-preview.internal`.
