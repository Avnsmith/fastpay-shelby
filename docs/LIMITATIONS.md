# FastPay — Known Limitations

**FastPay is a developer preview.** This document is the authoritative record of what FastPay does not do.

---

## Verbatim Truthfulness Statement

> **v0.2:** FastPay performs local Ed25519 receipt signature verification before invoking the Thru Runtime Bridge.
>
> FastPay does **not** yet perform real payment settlement.
>
> The settlement program currently does not transfer funds, debit a wallet, or credit a receiver.
>
> The Runtime Bridge only invokes deployed Thru programs and maps their execution results.

---

## What FastPay Does NOT Do

### Payment Settlement
- The settlement program does **not** transfer funds.
- The settlement program does **not** debit a sender wallet.
- The settlement program does **not** credit a receiver wallet.
- No payout occurs when `verified_by_thru_program` is returned.

### Wallet Integration
- No wallet SDK (e.g., Phantom, MetaMask) is connected.
- No on-chain wallet balance is checked.
- The Ed25519 keypair used in v0.2 is generated locally by the client — it is not tied to any blockchain wallet.

### Production Readiness
- FastPay is running on Thru **Alphanet** (testnet). Alphanet resets periodically.
- Program IDs are testnet-only and carry no monetary value.
- No production deployment has been performed.
- No security audit has been conducted.

### Real Merchant Payout
- The `receiver` field in the settlement payload is a placeholder (`DEMO_MERCHANT_ACCOUNT`).
- No real merchant account receives funds.

---

## What FastPay DOES Do (Verified, v0.2)

| Claim | Evidence |
|-------|----------|
| HTTP 402 invoice challenge is issued on missing proof | Proxy test passes |
| Malformed proofs return 400 bad_request | Proxy test passes |
| Missing public_key returns 400 bad_request | v0.2 proxy test passes |
| Invalid signature format returns 400 bad_request | v0.2 proxy test passes |
| Invalid Ed25519 signature returns 401 invalid_signature | v0.2 proxy test passes |
| Expired invoice returns 408 invoice_expired | v0.2 proxy test passes |
| Replay nonce returns 409 replay_detected | v0.2 proxy test passes |
| Valid Ed25519 signature proceeds to Thru CLI | v0.2 proxy test passes (200) |
| Policy program reverts with code 204 on zero spend | Proxy test passes (422) |
| Dev bypass returns development_unsigned_receipt_accepted | v0.2 proxy test passes |
| Dev bypass never returns verified_by_thru_program | Assertion proven in tests |
| Unsigned receipt rejected by default | v0.2 proxy test passes |
| MCP tools enforce signature in strict mode | v0.2 MCP tests pass |
| Ed25519 crypto: generateKeyPair, sign, verify | 19 wallet unit tests pass |
| Policy program is deployed on Thru Alphanet | Program ID `tafmJsPj7vz…` active |
| Settlement program is deployed on Thru Alphanet | Program ID `taYOO1zB049…` active |

---

## Environment

- **Network**: Thru Alphanet
- **RPC Endpoint**: `rpc.alphanet.thru.org` (as configured by `thru` CLI)
- **Toolchain**: RISC-V gcc 15.2.0 (`riscv64-unknown-elf-gcc`)
- **Node.js**: TypeScript compiled to ESM (NodeNext)
- **Cryptography**: Node.js native `crypto` module — Ed25519 (RFC 8032)

