# FastPay — Known Limitations

## Release Status: FastPay v1.0.0-rc.1

This document serves as the authoritative limitations record for FastPay v1.0.0-rc.1.

---

## What FastPay Does NOT Do

1. **No Multi-Token Settlement**: FastPay settles payments exclusively using native THRU tokens. Custom tokens, stablecoins, or multi-asset routing are not supported.
2. **No Distributed Lifecycle State**: Lock files and double-settlement nonce caches (`settled_nonces.json`) are process-local and file-based. They do not support distributed clustering, load balancers, or multi-instance proxy configurations.
3. **No On-Chain Invoice Persistence**: The invoice settlement status and double-settlement prevention records are held entirely at the application middleware layer. They are not written or persisted on-chain.
4. **No Browser Wallet Connections**: FastPay uses locally generated Ed25519 key seeds. It does not integrate with Phantom, MetaMask, Solflare, or other browser wallet extensions.
5. **No Functional Dashboard**: The developer metrics dashboard (`apps/dashboard`) remains a skeleton placeholder.
6. **No Agent-to-Agent Protocols**: FastPay focuses on Client-to-API and Client-to-MCP pay-per-call. Direct peer-to-peer Agent negotiation is out of scope.
7. **No Production Deployment Guarantee**: Deployed programs are hosted on Thru test networks (Alphanet/Devnet), which are subject to periodic wipes and resets.
8. **No Completed External Audit**: The codebase has not undergone an independent external security audit and must not be used to manage high-value production funds.

---

## What FastPay DOES Do (Verified)

- **HTTP 402 challenge negotiation**: Intercepts requests and issues challenges.
- **Local Ed25519 Signature Verification**: Signs and locally verifies challenges via RFC 8032 Ed25519 crypto.
- **On-Chain Native Transfers**: Runtime Bridge executes `thru txn execute` to submit real native THRU token transfers.
- **Balance Verification Evidence**: Asserts balance changes on-chain before finalizing status.
- **Process-Local Replay Protection**: Acquires synchronizing state locks and records settled nonces to prevent double-settlement.
- **Dynamic Secure HTTPS client**: Enforces native Node.js TLS verification.
- **Opt-in Live Integration Checks**: Supports optional on-chain test runs.
