# Security Policy — FastPay

## Release Status: FastPay v1.0.0

> [!WARNING]
> FastPay remains limited to the documented native THRU settlement model and process-local settlement lifecycle protections.

---

## Verified Security Controls

FastPay v1.0.0 implements the following security controls at the software layer:

1. **Local Ed25519 Signature Verification**: Senders must sign invoice challenges using an RFC 8032 compliant Ed25519 keypair. The SDK/Proxy/MCP layers verify this signature locally before executing any settlement.
2. **Canonical Signing Payload**: The signature binds the parameters (`agent_id`, `amount`, `expires_at`, `nonce`, `program`, `public_key`, `receiver`, and `resource`) in alphabetical sorted order to prevent tampering.
3. **Expiry Validation**: Rejects invoices that have exceeded their `expires_at` timestamp.
4. **Invoice Hash Lifecycle State Machine**: Tracks invoices via their hash key as `available`, `settling`, `settled`, or `settlement_unknown`.
5. **Already-Settled Rejection**: Once an invoice enters the `'settled'` state, further settlement attempts are immediately blocked.
6. **Settlement Unknown Handling**: If a network timeout or CLI subprocess failure occurs post-submission, the invoice enters `'settlement_unknown'` to block unsafe retries until state is verified.
7. **Secure HTTPS Client**: Selected dynamically based on protocol and enforces strict TLS certificate checks.
8. **No Global TLS Bypass**: Enforces standard hostname and certificate checking. Disabling via `rejectUnauthorized: false` or `NODE_TLS_REJECT_UNAUTHORIZED=0` is strictly forbidden.
9. **Mainnet Safety Gate**: The manual verification workflow disables live settlement transactions on Mainnet by default, requiring explicit input confirmation and blocking automatic demo execution to protect real funds.

---

## Known Security Limitations

FastPay does **not** protect against the following issues, which are out of scope:

1. **Process-Local Cache**: The lock files and nonce caches are process-local and stored in a local JSON file (`settled_nonces.json`). They are not distributed and do not support load-balanced setups.
2. **No On-Chain Invoice State Persistence**: The double-settlement check is not written or persisted on-chain.
3. **C Program Verification Boundary**: Signature validation is performed locally at the SDK/Proxy/MCP server layer. The deployed C smart contracts (`fastpay_policy.c` and `fastpay_settlement.c`) verify structural parameters but do not validate the cryptographic signature internally.
4. **Unsafe Development Bypass**: The debug flag `FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true` is unsafe and must never be used in any production-like environment.
5. **No Production Key Management**: FastPay does not store or manage private keys securely (e.g., using HSMs or secure enclaves). Key custody is the caller's responsibility.
6. **No External Audit**: FastPay has not undergone a formal external security audit.

---

## Secret-Handling Rules

To prevent accidental credentials exposure:
1. **No Hardcoded Keys**: Never check in private keys, seeds, or mnemonics.
2. **Environment Isolation**: Always use environment variables (`FASTPAY_PAYER_SEED`) or GitHub Action Secrets for private keys.
3. **Local Testing Exemption**: Test TLS certificate fixtures (like `key.pem`) used for localhost automated testing are allowed only when documented, and must be explicitly specified in `.gitleaks.toml`.
4. **History Audits**: Pre-commit hooks and automated CI check runs run `gitleaks` scan on push and pull request.

---

## Responsible Disclosure

If you discover a security vulnerability, please report it privately. Do not open public GitHub issues. Submit reports to `security@fastpay-preview.internal`.
