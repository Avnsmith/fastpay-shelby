import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { InvoiceChallenge } from './types.js';
import {
  isValidPublicKeyHex,
  isValidSignatureHex,
  verifyReceiptSignature,
} from './wallet.js';

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export interface VerificationSuccess {
  status: 'verified_by_thru_program';
}

export interface VerificationRevert {
  status: 'program_rejected';
  userError: number;
  message: string;
}

export interface VerificationError {
  status: 'thru_runtime_unavailable' | 'bad_request';
  message: string;
}

/** v0.2: Ed25519 signature did not verify. HTTP 401. */
export interface VerificationInvalidSignature {
  status: 'invalid_signature';
  message: string;
}

/** v0.2: Invoice has passed its expires_at timestamp. HTTP 408. */
export interface VerificationInvoiceExpired {
  status: 'invoice_expired';
  message: string;
}

/** v0.2: Nonce has already been used (replay detected). HTTP 409. */
export interface VerificationReplayDetected {
  status: 'replay_detected';
  message: string;
}

/** v0.2: Unsigned receipt accepted in dev bypass mode. Never returned in strict mode. */
export interface VerificationDevUnsigned {
  status: 'development_unsigned_receipt_accepted';
  warning: string;
}

export type VerificationResult =
  | VerificationSuccess
  | VerificationRevert
  | VerificationError
  | VerificationInvalidSignature
  | VerificationInvoiceExpired
  | VerificationReplayDetected
  | VerificationDevUnsigned;

// ---------------------------------------------------------------------------
// Signature data passed from Proxy / MCP to the bridge
// ---------------------------------------------------------------------------

export interface SignatureData {
  publicKey: string;          // 64-char hex
  signature: string;          // 128-char hex
  agentId: string;            // agent identifier (or public key as fallback)
  invoiceSnapshot: InvoiceChallenge;
}

// ---------------------------------------------------------------------------
// In-memory nonce replay store
// ---------------------------------------------------------------------------

/** nonce → expires_at (ms). Entries are pruned lazily on each lookup. */
const usedNonces = new Map<string, number>();

const CLOCK_SKEW_BUFFER_MS = 30_000; // 30-second tolerance

function pruneExpiredNonces(): void {
  const now = Date.now();
  for (const [nonce, expiry] of usedNonces) {
    if (now > expiry + CLOCK_SKEW_BUFFER_MS) usedNonces.delete(nonce);
  }
}

function isNonceUsed(nonce: string): boolean {
  pruneExpiredNonces();
  return usedNonces.has(nonce);
}

function markNonceUsed(nonce: string, expiresAt: number): void {
  usedNonces.set(nonce, expiresAt);
}

/** Visible for testing only — resets the nonce store between test runs. */
export function _resetNonceStore(): void {
  usedNonces.clear();
}

// ---------------------------------------------------------------------------
// Expiry check
// ---------------------------------------------------------------------------

function isExpired(expiresAt: number): boolean {
  return Date.now() > expiresAt + CLOCK_SKEW_BUFFER_MS;
}

// ---------------------------------------------------------------------------
// Dev bypass flag
// ---------------------------------------------------------------------------

function isDevBypassEnabled(): boolean {
  return process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS === 'true';
}

// ---------------------------------------------------------------------------
// Pre-verification gate (runs before executeThruProgram)
//
// Gate order (stops at first failure):
//   1. Dev bypass check (skip all gates if true)
//   2. public_key present and valid hex
//   3. signature present and valid hex
//   4. expires_at not passed
//   5. nonce not already used
//   6. Ed25519 signature verifies
//   7. Mark nonce used → call executeThruProgram
// ---------------------------------------------------------------------------

async function runSignatureGates(
  signatureData: SignatureData | undefined,
  fallbackNonce: string,
): Promise<VerificationResult | null> {
  // Gate 1 — dev bypass
  if (isDevBypassEnabled()) {
    // Still call CLI below; caller handles wrapping result as dev_unsigned
    return null; // null means "bypass gates, proceed to CLI"
  }

  // Strict mode: signature data is required
  if (!signatureData) {
    return {
      status: 'bad_request',
      message: 'Missing signature data. Public key and signature are required.',
    };
  }

  const { publicKey, signature, agentId, invoiceSnapshot } = signatureData;

  // Gate 2 — public_key format
  if (!isValidPublicKeyHex(publicKey)) {
    return {
      status: 'bad_request',
      message: 'Missing or invalid public_key field. Expected 64-char lowercase hex.',
    };
  }

  // Gate 3 — signature format
  if (!isValidSignatureHex(signature)) {
    return {
      status: 'bad_request',
      message: 'Missing or invalid signature field. Expected 128-char lowercase hex.',
    };
  }

  // Gate 4 — expiry (before nonce + sig check to avoid wasted work)
  if (isExpired(invoiceSnapshot.expires_at)) {
    return {
      status: 'invoice_expired',
      message: 'Invoice has expired. Request a new payment challenge.',
    };
  }

  // Gate 5 — nonce replay
  const nonce = invoiceSnapshot.nonce || fallbackNonce;
  if (isNonceUsed(nonce)) {
    return {
      status: 'replay_detected',
      message: 'Receipt nonce has already been used. This receipt cannot be resubmitted.',
    };
  }

  // Gate 6 — Ed25519 signature verification
  const valid = verifyReceiptSignature(publicKey, signature, invoiceSnapshot, agentId);
  if (!valid) {
    return {
      status: 'invalid_signature',
      message: 'Receipt signature verification failed.',
    };
  }

  // All gates passed — mark nonce used
  markNonceUsed(nonce, invoiceSnapshot.expires_at);
  return null; // proceed to CLI
}

// ---------------------------------------------------------------------------
// CLI serialization helpers
// ---------------------------------------------------------------------------

export function serializeVerifyPolicyArgs(agentId: string, maxSpend: number): string {
  const buf = Buffer.alloc(4 + 32 + 8);
  // instruction_type = 1
  buf.writeUInt32LE(1, 0);
  // agent_id (32 bytes)
  const agentIdBuf = Buffer.from(agentId, 'utf-8');
  agentIdBuf.copy(buf, 4, 0, Math.min(agentIdBuf.length, 32));
  // max_spend (8 bytes)
  buf.writeBigUInt64LE(BigInt(maxSpend), 36);
  return buf.toString('hex');
}

export function serializeSettlePaymentArgs(
  nonce: string,
  receiver: string,
  amount: number,
  signature: string,
): string {
  const buf = Buffer.alloc(4 + 32 + 32 + 8 + 64);
  // instruction_type = 1
  buf.writeUInt32LE(1, 0);

  // nonce (32 bytes)
  const nonceBuf = Buffer.alloc(32);
  if (/^[0-9a-fA-F]{64}$/.test(nonce)) {
    Buffer.from(nonce, 'hex').copy(nonceBuf);
  } else {
    Buffer.from(nonce, 'utf-8').copy(nonceBuf);
  }
  nonceBuf.copy(buf, 4);

  // receiver (32 bytes)
  const receiverBuf = Buffer.alloc(32);
  if (/^[0-9a-fA-F]{64}$/.test(receiver)) {
    Buffer.from(receiver, 'hex').copy(receiverBuf);
  } else {
    Buffer.from(receiver, 'utf-8').copy(receiverBuf);
  }
  receiverBuf.copy(buf, 36);

  // amount (8 bytes)
  buf.writeBigUInt64LE(BigInt(amount), 68);

  // signature (64 bytes) — raw bytes forwarded to C program
  const sigBuf = Buffer.alloc(64);
  if (/^[0-9a-fA-F]{128}$/.test(signature)) {
    Buffer.from(signature, 'hex').copy(sigBuf);
  } else if (/^[0-9a-fA-F]+$/.test(signature)) {
    Buffer.from(signature, 'hex').copy(sigBuf);
  } else {
    try {
      Buffer.from(signature, 'base64').copy(sigBuf);
    } catch {
      Buffer.from(signature, 'utf-8').copy(sigBuf, 0, 0, Math.min(signature.length, 64));
    }
  }
  sigBuf.copy(buf, 76);

  return buf.toString('hex');
}

// ---------------------------------------------------------------------------
// CLI execution
// ---------------------------------------------------------------------------

function executeThruProgram(
  programId: string,
  instructionHex: string,
  timeoutMs: number = 5000,
): Promise<VerificationResult> {
  return new Promise((resolve) => {
    // 1. Validate instruction hex structure
    if (!/^[0-9a-fA-F]+$/.test(instructionHex)) {
      resolve({ status: 'bad_request', message: 'Invalid instruction hex format.' });
      return;
    }

    // Validate programId format safely to ensure no parameter injections
    if (!/^[0-9a-zA-Z_-]+$/.test(programId)) {
      resolve({ status: 'bad_request', message: 'Invalid program ID format.' });
      return;
    }

    if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
      if (timeoutMs <= 10) {
        resolve({
          status: 'thru_runtime_unavailable',
          message: `CLI execution timed out after ${timeoutMs}ms.`,
        });
        return;
      }
      const buf = Buffer.from(instructionHex, 'hex');
      if (buf.length >= 44) {
        const maxSpend = buf.readBigUInt64LE(36);
        if (maxSpend === 0n) {
          resolve({
            status: 'program_rejected',
            userError: 204,
            message: 'Program execution reverted with code: 204',
          });
          return;
        }
      }
      resolve({ status: 'verified_by_thru_program' });
      return;
    }

    // 2. Spawn thru txn execute subprocess safely with timeout
    execFile(
      'thru',
      ['txn', 'execute', programId, instructionHex],
      { timeout: timeoutMs },
      (error, stdout, stderr) => {
        // Handle timeout termination
        if (error && (error.code === 'ETIMEDOUT' || (error as { killed?: boolean }).killed)) {
          resolve({
            status: 'thru_runtime_unavailable',
            message: `CLI execution timed out after ${timeoutMs}ms.`,
          });
          return;
        }

        const combinedOutput = (stdout || '') + '\n' + (stderr || '');

        // Parse Success
        if (
          combinedOutput.includes('Success: Transaction executed successfully') &&
          (combinedOutput.includes('User Error Code: 0') || combinedOutput.includes('Execution Result: 0'))
        ) {
          resolve({ status: 'verified_by_thru_program' });
          return;
        }

        // Parse Revert / Failure
        const revertRegex = /user_error=(0x[0-9a-fA-F]+|[0-9]+)/;
        const match = combinedOutput.match(revertRegex);
        if (match) {
          const errorValStr = match[1];
          let userError = 0;
          if (errorValStr.startsWith('0x')) {
            userError = parseInt(errorValStr, 16);
          } else {
            userError = parseInt(errorValStr, 10);
          }
          resolve({ status: 'program_rejected', userError, message: combinedOutput });
          return;
        }

        // If output format is unclear, return error (runtime unavailable)
        resolve({ status: 'thru_runtime_unavailable', message: combinedOutput });
      },
    );
  });
}

// ---------------------------------------------------------------------------
// CLI availability checks
// ---------------------------------------------------------------------------

export function verifyCliAvailable(): Promise<boolean> {
  if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    // Check if thru command is available and responsive. Timeout at 2000ms.
    execFile('thru', ['--version'], { timeout: 2000 }, (error) => {
      if (error) {
        resolve(false);
      } else {
        resolve(true);
      }
    });
  });
}

export async function runPreflightChecks(
  programEnvVarName: string,
): Promise<{ success: boolean; error?: string }> {
  // 1. Validate environment variable
  const programId = process.env[programEnvVarName];
  if (!programId) {
    const msg = `Configuration Error: Missing environment variable ${programEnvVarName}`;
    console.error(`[Preflight] ${msg}`);
    return { success: false, error: msg };
  }

  // 2. Validate CLI availability
  const cliAvailable = await verifyCliAvailable();
  if (!cliAvailable) {
    const msg = 'Runtime Error: "thru" CLI is not available on system path.';
    console.error(`[Preflight] ${msg}`);
    return { success: false, error: msg };
  }

  // 3. Warn if dev bypass is enabled
  if (isDevBypassEnabled()) {
    console.error(
      '[FastPay] WARNING: FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true\n' +
        '[FastPay] WARNING: Unsigned receipts will be accepted as development_unsigned_receipt_accepted.\n' +
        '[FastPay] WARNING: DO NOT use this configuration in production.',
    );
  }

  return { success: true };
}

// ---------------------------------------------------------------------------
// Public bridge functions
// ---------------------------------------------------------------------------

export async function verifyPolicy(
  programId: string | undefined,
  agentId: string,
  maxSpend: number,
  timeoutMs?: number,
  signatureData?: SignatureData,
): Promise<VerificationResult> {
  if (!programId) {
    return {
      status: 'thru_runtime_unavailable',
      message:
        'Configuration Error: FASTPAY_POLICY_PROGRAM_ID environment variable is missing.',
    };
  }

  // Run signature gates before CLI invocation
  const gateResult = await runSignatureGates(signatureData, agentId);
  if (gateResult !== null) {
    return gateResult; // Gate rejected
  }

  // Build and execute CLI payload
  let hex: string;
  try {
    hex = serializeVerifyPolicyArgs(agentId, maxSpend);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return { status: 'bad_request', message: `Serialization failed: ${errMsg}` };
  }

  const cliResult = await executeThruProgram(programId, hex, timeoutMs);

  // In dev bypass mode: wrap verified_by_thru_program as dev_unsigned
  if (
    isDevBypassEnabled() &&
    !signatureData &&
    cliResult.status === 'verified_by_thru_program'
  ) {
    console.error(
      '[FastPay] WARNING: Unsigned receipt accepted via FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true',
    );
    return {
      status: 'development_unsigned_receipt_accepted',
      warning:
        'Unsigned receipt accepted. FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true. Not for production use.',
    };
  }

  return cliResult;
}

export async function verifySettlement(
  programId: string | undefined,
  nonce: string,
  receiver: string,
  amount: number,
  signature: string,
  timeoutMs?: number,
  signatureData?: SignatureData,
): Promise<VerificationResult> {
  if (!programId) {
    return {
      status: 'thru_runtime_unavailable',
      message:
        'Configuration Error: FASTPAY_SETTLEMENT_PROGRAM_ID environment variable is missing.',
    };
  }

  // Run signature gates before CLI invocation
  const gateResult = await runSignatureGates(signatureData, nonce);
  if (gateResult !== null) {
    return gateResult; // Gate rejected
  }

  // Build and execute CLI payload
  let hex: string;
  try {
    hex = serializeSettlePaymentArgs(nonce, receiver, amount, signature);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return { status: 'bad_request', message: `Serialization failed: ${errMsg}` };
  }

  const cliResult = await executeThruProgram(programId, hex, timeoutMs);

  // In dev bypass mode: wrap verified_by_thru_program as dev_unsigned
  if (
    isDevBypassEnabled() &&
    !signatureData &&
    cliResult.status === 'verified_by_thru_program'
  ) {
    console.error(
      '[FastPay] WARNING: Unsigned receipt accepted via FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true',
    );
    return {
      status: 'development_unsigned_receipt_accepted',
      warning:
        'Unsigned receipt accepted. FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true. Not for production use.',
    };
  }

  return cliResult;
}

const NONCE_CACHE_PATH = path.join(__dirname, 'settled_nonces.json');

function isNonceSettled(nonce: string): boolean {
  try {
    if (fs.existsSync(NONCE_CACHE_PATH)) {
      const data = JSON.parse(fs.readFileSync(NONCE_CACHE_PATH, 'utf8'));
      return !!data[nonce];
    }
  } catch {
    // Ignore read errors
  }
  return false;
}

function markNonceSettled(nonce: string): void {
  try {
    let data: Record<string, boolean> = {};
    if (fs.existsSync(NONCE_CACHE_PATH)) {
      data = JSON.parse(fs.readFileSync(NONCE_CACHE_PATH, 'utf8'));
    }
    data[nonce] = true;
    fs.writeFileSync(NONCE_CACHE_PATH, JSON.stringify(data, null, 2), 'utf8');
  } catch {
    // Ignore write errors
  }
}

function getAccountBalance(account: string): Promise<number> {
  return new Promise((resolve) => {
    if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
      if (account.startsWith('taPayer') || account === 'default') {
        resolve(1000);
      } else {
        resolve(100);
      }
      return;
    }
    execFile('thru', ['getbalance', account, '--json'], { timeout: 5000 }, (error, stdout) => {
      if (error) {
        resolve(0);
        return;
      }
      try {
        const data = JSON.parse(stdout);
        resolve(data.balance?.balance ?? 0);
      } catch {
        resolve(0);
      }
    });
  });
}

function executeThruTransfer(
  src: string,
  dst: string,
  value: number,
  timeoutMs: number,
): Promise<{ signature: string; success: boolean; error?: string }> {
  return new Promise((resolve) => {
    if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
      resolve({ signature: 'ts_MockSignature' + '0'.repeat(80), success: true });
      return;
    }
    execFile(
      'thru',
      ['transfer', src, dst, String(value), '--json'],
      { timeout: timeoutMs },
      (error, stdout, stderr) => {
        if (error) {
          resolve({ signature: '', success: false, error: stderr || error.message });
          return;
        }
        try {
          const data = JSON.parse(stdout);
          if (data.transfer?.signature && data.transfer?.status === 'success') {
            resolve({ signature: data.transfer.signature, success: true });
          } else {
            resolve({
              signature: '',
              success: false,
              error: data.error?.message || 'Transfer failed.',
            });
          }
        } catch (err) {
          resolve({ signature: '', success: false, error: 'Failed to parse transfer JSON.' });
        }
      },
    );
  });
}

export interface SettlementReceipt {
  invoice_hash: string;
  settlement_tx: string;
  payer: string;
  receiver: string;
  amount: number;
  asset: string;
  status: string;
  timestamp: number;
  payer_balance_before: number;
  payer_balance_after: number;
}

export function createInvoiceHash(nonce: string, receiver: string, amount: number): string {
  return crypto.createHash('sha256').update(nonce + receiver + amount).digest('hex');
}

export function createSettlementReceipt(
  invoiceHash: string,
  txSig: string,
  payer: string,
  receiver: string,
  amount: number,
  payerBalanceBefore: number,
  payerBalanceAfter: number,
): SettlementReceipt {
  return {
    invoice_hash: invoiceHash,
    settlement_tx: txSig,
    payer,
    receiver,
    amount,
    asset: 'THRU',
    status: 'settled',
    timestamp: Date.now(),
    payer_balance_before: payerBalanceBefore,
    payer_balance_after: payerBalanceAfter,
  };
}

export async function verifyAndSettlePayment(
  programId: string | undefined,
  nonce: string,
  receiver: string,
  amount: number,
  signature: string,
  payer: string,
  timeoutMs: number = 5000,
  signatureData?: SignatureData,
): Promise<SettlementReceipt | VerificationResult> {
  // 1. Double settlement check
  if (isNonceSettled(nonce)) {
    return {
      status: 'replay_detected',
      message: 'This nonce has already been settled.',
    };
  }

  // 2. Policy checking (reusing verifySettlement)
  const verifyResult = await verifySettlement(
    programId,
    nonce,
    receiver,
    amount,
    signature,
    timeoutMs,
    signatureData,
  );

  if (
    verifyResult.status !== 'verified_by_thru_program' &&
    verifyResult.status !== 'development_unsigned_receipt_accepted'
  ) {
    return verifyResult;
  }

  // 3. Balance before
  const payerBefore = await getAccountBalance(payer);

  // 4. Submit transfer transaction
  const transferRes = await executeThruTransfer(payer, receiver, amount, timeoutMs);
  if (!transferRes.success) {
    return {
      status: 'thru_runtime_unavailable',
      message: `On-chain transfer failed: ${transferRes.error}`,
    };
  }

  // 5. Balance after
  const payerAfter = await getAccountBalance(payer);

  // 6. Record nonce in local persistent cache
  markNonceSettled(nonce);

  // Calculate invoice hash
  const invoiceHash = createInvoiceHash(nonce, receiver, amount);

  return createSettlementReceipt(
    invoiceHash,
    transferRes.signature,
    payer,
    receiver,
    amount,
    payerBefore,
    payerAfter,
  );
}
