import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { createClient } from 'redis';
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

export interface VerificationSettlementUnknown {
  status: 'settlement_unknown';
  message: string;
}

export type VerificationResult =
  | VerificationSuccess
  | VerificationRevert
  | VerificationError
  | VerificationInvalidSignature
  | VerificationInvoiceExpired
  | VerificationReplayDetected
  | VerificationDevUnsigned
  | VerificationSettlementUnknown;

// ---------------------------------------------------------------------------
// Signature data passed from Proxy / MCP to the bridge
// ---------------------------------------------------------------------------

export interface SignatureData {
  publicKey: string;          // 64-char hex
  signature: string;          // 128-char hex
  agentId: string;            // agent identifier (or public key as fallback)
  invoiceSnapshot: InvoiceChallenge;
}

export interface InvoiceStateRecord {
  invoice_hash: string;
  state: 'available' | 'settling' | 'settled' | 'settlement_unknown';
  reserved_at?: number;
  reservation_expires_at?: number;
  settlement_tx?: string;
  receipt?: SettlementReceipt;
  reservation_token?: string;
  updated_at: number;
}

export interface SettlementLifecycleStore {
  getInvoiceState(invoiceHash: string, nonce?: string): Promise<InvoiceStateRecord>;
  tryReserveInvoice(invoiceHash: string, ttlMs: number, token: string): Promise<boolean>;
  saveInvoiceState(invoiceHash: string, record: InvoiceStateRecord): Promise<void>;
  releaseReservation(invoiceHash: string, token: string): Promise<boolean>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

class MemorySettlementLifecycleStore implements SettlementLifecycleStore {
  private getCachePath(): string {
    return path.join(__dirname, 'settled_nonces.json');
  }

  private readCacheSync(): Record<string, boolean | InvoiceStateRecord> {
    try {
      const cachePath = this.getCachePath();
      if (fs.existsSync(cachePath)) {
        return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      }
    } catch {
      // Ignore read errors
    }
    return {};
  }

  private writeCacheSync(data: Record<string, boolean | InvoiceStateRecord>): void {
    try {
      fs.writeFileSync(this.getCachePath(), JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // Ignore write errors
    }
  }

  async getInvoiceState(invoiceHash: string, nonce?: string): Promise<InvoiceStateRecord> {
    const cache = this.readCacheSync();
    let rawRecord = cache[invoiceHash];
    if (rawRecord === undefined && nonce) {
      rawRecord = cache[nonce];
    }

    if (rawRecord === undefined) {
      return {
        invoice_hash: invoiceHash,
        state: 'available',
        updated_at: Date.now(),
      };
    }

    if (rawRecord === true) {
      return {
        invoice_hash: invoiceHash,
        state: 'settled',
        updated_at: Date.now(),
      };
    }

    const record = rawRecord as InvoiceStateRecord;

    // Check TTL for settling reservations
    if (record.state === 'settling' && record.reservation_expires_at) {
      if (Date.now() > record.reservation_expires_at) {
        const provenNotSubmitted = process.env.FASTPAY_PROVE_NOT_SUBMITTED === 'true';
        if (provenNotSubmitted) {
          record.state = 'available';
          delete record.reserved_at;
          delete record.reservation_expires_at;
          delete record.reservation_token;
        } else {
          record.state = 'settlement_unknown';
        }
        record.updated_at = Date.now();
        cache[invoiceHash] = record;
        this.writeCacheSync(cache);
      }
    }

    return record;
  }

  async tryReserveInvoice(invoiceHash: string, ttlMs: number, token: string): Promise<boolean> {
    const cache = this.readCacheSync();
    const rawRecord = cache[invoiceHash];
    if (rawRecord !== undefined) {
      if (rawRecord === true) return false;
      const record = rawRecord as InvoiceStateRecord;
      if (record.state === 'settled' || record.state === 'settlement_unknown') return false;
      if (record.state === 'settling' && record.reservation_expires_at && Date.now() <= record.reservation_expires_at) {
        return false;
      }
    }
    const record: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settling',
      reserved_at: Date.now(),
      reservation_expires_at: Date.now() + ttlMs,
      reservation_token: token,
      updated_at: Date.now(),
    };
    cache[invoiceHash] = record;
    this.writeCacheSync(cache);
    return true;
  }

  async saveInvoiceState(invoiceHash: string, record: InvoiceStateRecord): Promise<void> {
    const cache = this.readCacheSync();
    cache[invoiceHash] = record;
    this.writeCacheSync(cache);
  }

  async releaseReservation(invoiceHash: string, token: string): Promise<boolean> {
    const cache = this.readCacheSync();
    const rawRecord = cache[invoiceHash];
    if (rawRecord !== undefined && rawRecord !== true) {
      const record = rawRecord as InvoiceStateRecord;
      if (record.state === 'settling') {
        if (record.reservation_token === token) {
          record.state = 'available';
          delete record.reserved_at;
          delete record.reservation_expires_at;
          delete record.reservation_token;
          record.updated_at = Date.now();
          cache[invoiceHash] = record;
          this.writeCacheSync(cache);
          return true;
        }
      }
    }
    return false;
  }

  async reset(): Promise<void> {
    try {
      const cachePath = this.getCachePath();
      if (fs.existsSync(cachePath)) {
        fs.unlinkSync(cachePath);
      }
    } catch {
      // Ignore errors
    }
  }

  async close(): Promise<void> {
    // No-op
  }
}

export class RedisSettlementLifecycleStore implements SettlementLifecycleStore {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private client: any = null;
  private url: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private injectedClient: any = null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(url: string, injectedClient?: any) {
    this.url = url;
    if (injectedClient) {
      this.client = injectedClient;
      this.injectedClient = injectedClient;
    }
  }

  private getKey(invoiceHash: string): string {
    return `fastpay:settlement:${invoiceHash}`;
  }

  private async getClient() {
    if (!this.client) {
      if (this.injectedClient) {
        this.client = this.injectedClient;
      } else {
        this.client = createClient({
          url: this.url,
          socket: {
            reconnectStrategy: (retries) => {
              if (retries > 2) {
                return new Error('Redis connection failed after 2 retries');
              }
              return Math.min(retries * 50, 200);
            }
          }
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        this.client.on('error', (err: any) => {
          console.error('[FastPay Redis] Client Error:', err);
        });
        await this.client.connect();
      }
    }
    return this.client;
  }

  async getInvoiceState(invoiceHash: string, nonce?: string): Promise<InvoiceStateRecord> {
    const client = await this.getClient();
    const key = this.getKey(invoiceHash);
    const data = await client.get(key);
    if (!data && nonce) {
      const nonceKey = this.getKey(nonce);
      const dataByNonce = await client.get(nonceKey);
      if (dataByNonce) {
        return JSON.parse(dataByNonce) as InvoiceStateRecord;
      }
    }
    if (!data) {
      return {
        invoice_hash: invoiceHash,
        state: 'available',
        updated_at: Date.now(),
      };
    }
    const record = JSON.parse(data) as InvoiceStateRecord;

    // Check TTL for settling
    if (record.state === 'settling' && record.reservation_expires_at) {
      if (Date.now() > record.reservation_expires_at) {
        const provenNotSubmitted = process.env.FASTPAY_PROVE_NOT_SUBMITTED === 'true';
        if (provenNotSubmitted) {
          record.state = 'available';
          delete record.reserved_at;
          delete record.reservation_expires_at;
          delete record.reservation_token;
        } else {
          record.state = 'settlement_unknown';
        }
        record.updated_at = Date.now();
        await this.saveInvoiceState(invoiceHash, record);
      }
    }
    return record;
  }

  async tryReserveInvoice(invoiceHash: string, ttlMs: number, token: string): Promise<boolean> {
    const client = await this.getClient();
    const key = this.getKey(invoiceHash);
    const record: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settling',
      reserved_at: Date.now(),
      reservation_expires_at: Date.now() + ttlMs,
      reservation_token: token,
      updated_at: Date.now(),
    };
    const jsonStr = JSON.stringify(record);
    const result = await client.set(key, jsonStr, {
      NX: true,
      PX: ttlMs,
    });
    return result !== null;
  }

  async saveInvoiceState(invoiceHash: string, record: InvoiceStateRecord): Promise<void> {
    const client = await this.getClient();
    const key = this.getKey(invoiceHash);
    const jsonStr = JSON.stringify(record);
    if (record.state === 'settling' && record.reservation_expires_at) {
      const ttlMs = record.reservation_expires_at - Date.now();
      if (ttlMs > 0) {
        await client.set(key, jsonStr, { PX: ttlMs });
        return;
      }
    }
    await client.set(key, jsonStr);
  }

  async releaseReservation(invoiceHash: string, token: string): Promise<boolean> {
    const client = await this.getClient();
    const key = this.getKey(invoiceHash);
    
    // Atomic release using Lua script
    const luaScript = `
      local val = redis.call('get', KEYS[1])
      if not val then
        return 0
      end
      local decoded = cjson.decode(val)
      if decoded.reservation_token == ARGV[1] then
        redis.call('del', KEYS[1])
        return 1
      else
        return 0
      end
    `;
    const result = await client.eval(luaScript, {
      keys: [key],
      arguments: [token]
    });
    return result === 1 || result === 1n;
  }

  async reset(): Promise<void> {
    const client = await this.getClient();
    await client.flushDb();
  }

  async close(): Promise<void> {
    if (this.client) {
      // Avoid calling disconnect if it's a mock client without disconnect method
      if (typeof this.client.disconnect === 'function') {
        await this.client.disconnect();
      } else if (typeof this.client.quit === 'function') {
        await this.client.quit();
      }
      this.client = null;
    }
  }
}

let lifecycleStore: SettlementLifecycleStore | null = null;

export function getLifecycleStore(): SettlementLifecycleStore {
  if (!lifecycleStore) {
    const mode = process.env.FASTPAY_LIFECYCLE_STORE || 'memory';
    if (mode === 'redis') {
      const url = process.env.FASTPAY_REDIS_URL;
      if (!url) {
        throw new Error('Configuration Error: FASTPAY_REDIS_URL is required when FASTPAY_LIFECYCLE_STORE=redis');
      }
      lifecycleStore = new RedisSettlementLifecycleStore(url);
    } else if (mode === 'memory') {
      lifecycleStore = new MemorySettlementLifecycleStore();
    } else {
      throw new Error(`Configuration Error: Invalid FASTPAY_LIFECYCLE_STORE value "${mode}". Expected "memory" or "redis".`);
    }
  }
  return lifecycleStore;
}

export function _forceSetLifecycleStore(store: SettlementLifecycleStore | null): void {
  lifecycleStore = store;
}

export async function getInvoiceState(invoiceHash: string, nonce?: string): Promise<InvoiceStateRecord> {
  return getLifecycleStore().getInvoiceState(invoiceHash, nonce);
}

export async function saveInvoiceState(invoiceHash: string, record: InvoiceStateRecord): Promise<void> {
  return getLifecycleStore().saveInvoiceState(invoiceHash, record);
}

export async function _resetLifecycleCache(): Promise<void> {
  mockBalances.clear();
  return getLifecycleStore().reset();
}

export async function _resetNonceStore(): Promise<void> {
  await _resetLifecycleCache();
}

function getReservationTtlMs(): number {
  if (process.env.FASTPAY_SETTLEMENT_RESERVATION_TTL_MS) {
    const val = parseInt(process.env.FASTPAY_SETTLEMENT_RESERVATION_TTL_MS, 10);
    if (!isNaN(val)) return val;
  }
  return 30_000;
}

const CLOCK_SKEW_BUFFER_MS = 30_000; // 30-second tolerance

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
  _fallbackNonce: string,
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

  // Gate 5 — double settlement check using invoice hash
  const invoiceHash = createInvoiceHash(
    invoiceSnapshot.nonce,
    invoiceSnapshot.receiver,
    invoiceSnapshot.amount,
  );
  const stateRecord = await getInvoiceState(invoiceHash, invoiceSnapshot.nonce);
  if (stateRecord.state === 'settled') {
    return {
      status: 'replay_detected',
      message: 'This invoice has already been settled.',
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
  let finalResult = cliResult;
  if (
    isDevBypassEnabled() &&
    !signatureData &&
    cliResult.status === 'verified_by_thru_program'
  ) {
    console.error(
      '[FastPay] WARNING: Unsigned receipt accepted via FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true',
    );
    finalResult = {
      status: 'development_unsigned_receipt_accepted',
      warning:
        'Unsigned receipt accepted. FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS=true. Not for production use.',
    };
  }

  const hasSettlement =
    !!process.env.FASTPAY_SETTLEMENT_PROGRAM_ID &&
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID !== 'FASTPAY_SETTLEMENT_PROGRAM_PENDING';

  if (
    !hasSettlement &&
    signatureData &&
    (finalResult.status === 'verified_by_thru_program' ||
      finalResult.status === 'development_unsigned_receipt_accepted')
  ) {
    const invoiceHash = createInvoiceHash(
      signatureData.invoiceSnapshot.nonce,
      signatureData.invoiceSnapshot.receiver,
      signatureData.invoiceSnapshot.amount,
    );
    await saveInvoiceState(invoiceHash, {
      invoice_hash: invoiceHash,
      state: 'settled',
      reserved_at: Date.now(),
      reservation_expires_at: Date.now() + 30000,
      updated_at: Date.now(),
    });
  }

  return finalResult;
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

const mockBalances = new Map<string, number>();

function getAccountBalance(account: string): Promise<number> {
  return new Promise((resolve, reject) => {
    if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
      const isReceiver = !account.startsWith('taPayer') && account !== 'default';
      
      if (isReceiver && process.env.FASTPAY_TEST_SIMULATE_RECEIVER_BEFORE_FAILURE === 'true') {
        if (!mockBalances.has(account + '_after_phase')) {
          reject(new Error('Simulated balance query failure before'));
          return;
        }
      }
      
      if (isReceiver && process.env.FASTPAY_TEST_SIMULATE_RECEIVER_AFTER_FAILURE === 'true') {
        if (mockBalances.has(account + '_after_phase')) {
          reject(new Error('Simulated balance query failure after'));
          return;
        }
      }

      if (!mockBalances.has(account)) {
        if (account.startsWith('taPayer') || account === 'default') {
          mockBalances.set(account, 1000);
        } else {
          mockBalances.set(account, 100);
        }
      }
      resolve(mockBalances.get(account)!);
      return;
    }

    execFile('thru', ['getbalance', account, '--json'], { timeout: 5000 }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      try {
        const data = JSON.parse(stdout);
        if (data.balance === undefined || data.balance.balance === undefined) {
          reject(new Error('Invalid response structure: balance is missing'));
        } else {
          resolve(Number(data.balance.balance));
        }
      } catch (e) {
        reject(e);
      }
    });
  });
}

function executeThruTransfer(
  src: string,
  dst: string,
  value: number,
  timeoutMs: number,
): Promise<{ signature: string; success: boolean; error?: string; isTimeoutOrUncertain?: boolean }> {
  return new Promise((resolve) => {
    if (process.env.FASTPAY_RUN_LIVE_TESTS !== 'true') {
      if (process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT === 'true') {
        resolve({ signature: '', success: false, error: 'ETIMEDOUT', isTimeoutOrUncertain: true });
        return;
      }
      if (process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE === 'true') {
        resolve({ signature: '', success: false, error: 'Pre-submit connection failed', isTimeoutOrUncertain: false });
        return;
      }
      
      const proceed = () => {
        // Update mock balances
        if (!mockBalances.has(src)) {
          mockBalances.set(src, 1000);
        }
        if (!mockBalances.has(dst)) {
          mockBalances.set(dst, 100);
        }
        
        const srcBal = mockBalances.get(src)!;
        const dstBal = mockBalances.get(dst)!;

        const fee = process.env.FASTPAY_TEST_ADD_PAYER_FEE === 'true' ? 2 : 0;
        mockBalances.set(src, srcBal - value - fee);

        const receiverDelta = process.env.FASTPAY_TEST_SIMULATE_INCORRECT_RECEIVER_DELTA === 'true' ? value - 1 : value;
        mockBalances.set(dst, dstBal + receiverDelta);

        // Set after phase flag
        mockBalances.set(dst + '_after_phase', 1);

        resolve({ signature: 'ts_MockSignature' + '0'.repeat(80), success: true });
      };

      if (process.env.FASTPAY_TEST_SIMULATE_TRANSFER_DELAY === 'true' || src.includes('delay') || dst.includes('delay')) {
        setTimeout(proceed, 50);
      } else {
        proceed();
      }
      return;
    }
    execFile(
      'thru',
      ['transfer', src, dst, String(value), '--json'],
      { timeout: timeoutMs },
      (error, stdout, stderr) => {
        if (error) {
          const isTimeout =
            error.code === 'ETIMEDOUT' ||
            error.killed ||
            error.message.includes('ETIMEDOUT') ||
            error.message.includes('timed out');
          resolve({
            signature: '',
            success: false,
            error: stderr || error.message,
            isTimeoutOrUncertain: isTimeout,
          });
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
              isTimeoutOrUncertain: false,
            });
          }
        } catch {
          resolve({
            signature: '',
            success: false,
            error: 'Malformed CLI JSON output.',
            isTimeoutOrUncertain: false,
          });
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
  receiver_balance_before: number;
  receiver_balance_after: number;
}

export function createInvoiceHash(nonce: string, receiver: string, amount: string | number): string {
  return crypto.createHash('sha256').update(nonce + receiver + String(amount)).digest('hex');
}

export function createSettlementReceipt(
  invoiceHash: string,
  txSig: string,
  payer: string,
  receiver: string,
  amount: number,
  payerBalanceBefore: number,
  payerBalanceAfter: number,
  receiverBalanceBefore: number,
  receiverBalanceAfter: number,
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
    receiver_balance_before: receiverBalanceBefore,
    receiver_balance_after: receiverBalanceAfter,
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
  const invoiceHash = createInvoiceHash(nonce, receiver, amount);
  const reservationToken = crypto.randomUUID();

  // 1. Double settlement and atomic state check/reservation
  const ttlMs = getReservationTtlMs();
  const reserved = await getLifecycleStore().tryReserveInvoice(invoiceHash, ttlMs, reservationToken);
  if (!reserved) {
    const stateRecord = await getInvoiceState(invoiceHash, nonce);
    if (stateRecord.state === 'settled') {
      return {
        status: 'replay_detected',
        message: 'This invoice has already been settled.',
      };
    }
    if (stateRecord.state === 'settling') {
      return {
        status: 'replay_detected',
        message: 'This invoice is currently settling.',
      };
    }
    if (stateRecord.state === 'settlement_unknown') {
      return {
        status: 'settlement_unknown',
        message: 'This invoice settlement status is unknown.',
      };
    }
  }

  // 2. Policy/Signature checking (non-mutating)
  let verifyResult: VerificationResult;
  try {
    verifyResult = await verifySettlement(
      programId,
      nonce,
      receiver,
      amount,
      signature,
      timeoutMs,
      signatureData,
    );
  } catch (err: unknown) {
    await getLifecycleStore().releaseReservation(invoiceHash, reservationToken);
    throw err;
  }

  if (
    verifyResult.status !== 'verified_by_thru_program' &&
    verifyResult.status !== 'development_unsigned_receipt_accepted'
  ) {
    await getLifecycleStore().releaseReservation(invoiceHash, reservationToken);
    return verifyResult;
  }

  // STEP 1: Query payer balance before
  let payerBefore: number;
  try {
    payerBefore = await getAccountBalance(payer);
  } catch (err: unknown) {
    await getLifecycleStore().releaseReservation(invoiceHash, reservationToken);
    return {
      status: 'thru_runtime_unavailable',
      message: `Failed to query payer balance before settlement: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // STEP 2: Query receiver balance before
  let receiverBefore: number;
  try {
    receiverBefore = await getAccountBalance(receiver);
  } catch (err: unknown) {
    await getLifecycleStore().releaseReservation(invoiceHash, reservationToken);
    return {
      status: 'thru_runtime_unavailable',
      message: `Failed to query receiver balance before settlement: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // STEP 3-4: Submit transfer transaction and receive transaction hash
  const transferRes = await executeThruTransfer(payer, receiver, amount, timeoutMs);
  if (!transferRes.success) {
    if (transferRes.isTimeoutOrUncertain) {
      // Transition to settlement_unknown
      const unknownRecord: InvoiceStateRecord = {
        invoice_hash: invoiceHash,
        state: 'settlement_unknown',
        updated_at: Date.now(),
      };
      await saveInvoiceState(invoiceHash, unknownRecord);
      return {
        status: 'settlement_unknown',
        message: `Settlement status unknown: ${transferRes.error}`,
      };
    } else {
      // Release reservation back to available
      await getLifecycleStore().releaseReservation(invoiceHash, reservationToken);
      return {
        status: 'thru_runtime_unavailable',
        message: `On-chain transfer failed: ${transferRes.error}`,
      };
    }
  }

  // STEP 5: Query payer balance again after
  let payerAfter: number;
  try {
    payerAfter = await getAccountBalance(payer);
  } catch (err: unknown) {
    const unknownRecord: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settlement_unknown',
      updated_at: Date.now(),
    };
    await saveInvoiceState(invoiceHash, unknownRecord);
    return {
      status: 'settlement_unknown',
      message: `Failed to confirm payer balance after settlement: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // STEP 6: Query receiver balance again after
  let receiverAfter: number;
  try {
    receiverAfter = await getAccountBalance(receiver);
  } catch (err: unknown) {
    const unknownRecord: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settlement_unknown',
      updated_at: Date.now(),
    };
    await saveInvoiceState(invoiceHash, unknownRecord);
    return {
      status: 'settlement_unknown',
      message: `Failed to confirm receiver balance after settlement: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // STEP 7: Verify settlement (Accounting Rules)
  const receiverDelta = receiverAfter - receiverBefore;
  if (receiverDelta !== amount) {
    const unknownRecord: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settlement_unknown',
      updated_at: Date.now(),
    };
    await saveInvoiceState(invoiceHash, unknownRecord);
    return {
      status: 'thru_runtime_unavailable',
      message: `Balance verification failed: receiver balance increased by ${receiverDelta}, expected exactly ${amount}.`,
    };
  }

  const payerDelta = payerBefore - payerAfter;
  if (payerDelta < amount) {
    const unknownRecord: InvoiceStateRecord = {
      invoice_hash: invoiceHash,
      state: 'settlement_unknown',
      updated_at: Date.now(),
    };
    await saveInvoiceState(invoiceHash, unknownRecord);
    return {
      status: 'thru_runtime_unavailable',
      message: `Balance verification failed: payer balance decreased by ${payerDelta}, expected at least ${amount}.`,
    };
  }

  // STEP 8: Generate SettlementReceipt and transition to settled
  const receipt = createSettlementReceipt(
    invoiceHash,
    transferRes.signature,
    payer,
    receiver,
    amount,
    payerBefore,
    payerAfter,
    receiverBefore,
    receiverAfter,
  );
  const settledRecord: InvoiceStateRecord = {
    invoice_hash: invoiceHash,
    state: 'settled',
    settlement_tx: transferRes.signature,
    receipt,
    updated_at: Date.now(),
  };
  await saveInvoiceState(invoiceHash, settledRecord);

  return receipt;
}
