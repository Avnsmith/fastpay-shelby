export interface InvoiceChallenge {
  error: string;
  status: number;
  network: string;
  program: string;
  receiver: string;
  amount: string;
  asset: string;
  nonce: string;
  expires_at: number;
  resource: string;
}

/**
 * v0.2: FastPayReceipt now carries all invoice fields needed for
 * stateless Ed25519 signature verification at the bridge layer.
 *
 * Required fields for signature verification:
 *   public_key, signature, expires_at, amount, receiver, resource, program
 *
 * If FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true, public_key and signature
 * may be omitted — but the response will be development_unsigned_receipt_accepted,
 * never verified_by_thru_program.
 */
export interface FastPayReceipt {
  // Core fields (v0.1)
  nonce: string;
  transaction_hash: string;
  signature: string;
  agent_id?: string;
  max_spend?: number;

  // v0.2: cryptographic verification fields
  public_key?: string;    // 64-char lowercase hex (32-byte Ed25519 public key)
  expires_at?: number;    // unix milliseconds — from invoice, must match signed payload
  amount?: string;        // from invoice, must match signed payload
  receiver?: string;      // from invoice, must match signed payload
  resource?: string;      // from invoice, must match signed payload
  program?: string;       // from invoice, must match signed payload
}
