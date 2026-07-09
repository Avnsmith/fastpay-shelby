import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import http from 'http';
import { createServer } from '../src/server.js';
import { generateKeyPair, signReceipt } from '@fastpay/sdk';
import type { InvoiceChallenge } from '@fastpay/sdk';
import { _resetNonceStore } from '@fastpay/sdk';

const PORT = 4003;
const BASE_URL = `http://localhost:${PORT}`;

function fetchUrl(
  url: string,
  options: http.RequestOptions = {},
): Promise<{ statusCode: number; data: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => { resolve({ statusCode: res.statusCode || 0, data }); });
    });
    req.on('error', reject);
  });
}

/** Issue a 402 challenge from the proxy and return the InvoiceChallenge. */
async function issueChallengeFromServer(): Promise<InvoiceChallenge> {
  const res = await fetchUrl(`${BASE_URL}/api/resource`);
  assert.strictEqual(res.statusCode, 402);
  return JSON.parse(res.data) as InvoiceChallenge;
}

/** Build a base64-encoded signed proof header. */
function buildSignedProof(
  challenge: InvoiceChallenge,
  kp: { publicKey: string; privateKey: string },
  overrides: Record<string, unknown> = {},
  maxSpend = 1000,
): string {
  const agentId = kp.publicKey; // use publicKey as agentId when no explicit agent_id
  const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);
  const receipt = {
    nonce: challenge.nonce,
    transaction_hash: 'dev-tx-hash',
    signature: sig,
    public_key: kp.publicKey,
    agent_id: agentId,
    max_spend: maxSpend,
    expires_at: challenge.expires_at,
    amount: challenge.amount,
    receiver: challenge.receiver,
    resource: challenge.resource,
    program: challenge.program,
    ...overrides,
  };
  return Buffer.from(JSON.stringify(receipt)).toString('base64');
}

describe('FastPay Proxy Server Tests', () => {
  let server: http.Server;

  before(() => {
    return new Promise<void>((resolve) => {
      server = createServer();
      server.listen(PORT, () => resolve());
    });
  });

  after(() => {
    return new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  beforeEach(() => {
    // Reset nonce store between tests to avoid replay false-positives
    _resetNonceStore();
    // Ensure dev bypass is off by default
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
  });

  // ---------------------------------------------------------------------------
  // Existing tests (preserved, updated for v0.2 strictness)
  // ---------------------------------------------------------------------------

  test('GET /health returns 200 OK with status ok', async () => {
    const res = await fetchUrl(`${BASE_URL}/health`);
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.data);
    assert.deepStrictEqual(body, { status: 'ok' });
  });

  test('GET /api/resource without proof returns 402 with invoice challenge', async () => {
    const res = await fetchUrl(`${BASE_URL}/api/resource`);
    assert.strictEqual(res.statusCode, 402);
    const challenge = JSON.parse(res.data);
    assert.strictEqual(challenge.error, 'payment_required');
    assert.strictEqual(challenge.status, 402);
    assert.strictEqual(challenge.network, 'thru');
    assert.strictEqual(challenge.receiver, 'DEMO_MERCHANT_ACCOUNT');
    assert.strictEqual(challenge.amount, '1000');
    assert.strictEqual(challenge.asset, 'THRU');
    assert.strictEqual(typeof challenge.nonce, 'string');
    assert.strictEqual(challenge.nonce.length, 32);
    assert.strictEqual(typeof challenge.expires_at, 'number');
    assert.strictEqual(challenge.resource, '/api/resource');
  });

  test('GET /api/resource with malformed base64 returns 400 bad_request', async () => {
    const options = { headers: { 'X-FastPay-Proof': 'not-base64-json-at-all' } };
    const res = await fetchUrl(`${BASE_URL}/api/resource`, options);
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'bad_request');
  });

  test('GET /api/resource with missing program id returns 502', async () => {
    delete process.env.FASTPAY_POLICY_PROGRAM_ID;
    process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
    const wellFormedReceipt = { nonce: 'dummy', transaction_hash: '0x1', signature: '0x2' };
    const base64Proof = Buffer.from(JSON.stringify(wellFormedReceipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': base64Proof },
    });
    assert.strictEqual(res.statusCode, 502);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'thru_runtime_unavailable');
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
  });

  test('GET /api/resource with valid signed proof returns 200 verified_by_thru_program', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.status, 'verified_by_thru_program');
  });

  test('GET /api/resource with valid signed proof (max_spend: 0) returns 422 program_rejected', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp, {}, 0); // max_spend: 0 triggers revert
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 422);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'program_rejected');
    assert.ok(body.message.includes('204'));
  });

  test('GET /api/resource with timeout returns 502', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    process.env.FASTPAY_CLI_TIMEOUT_MS = '1'; // Force immediate timeout
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);
    try {
      const res = await fetchUrl(`${BASE_URL}/api/resource`, {
        headers: { 'X-FastPay-Proof': proof },
      });
      assert.strictEqual(res.statusCode, 502);
      const body = JSON.parse(res.data);
      assert.strictEqual(body.error, 'thru_runtime_unavailable');
      assert.ok(body.message.includes('timed out') || body.message.includes('ETIMEDOUT'));
    } finally {
      delete process.env.FASTPAY_CLI_TIMEOUT_MS;
    }
  });

  // ---------------------------------------------------------------------------
  // v0.2: Strict mode signature validation
  // ---------------------------------------------------------------------------

  test('v0.2: missing public_key returns 400 bad_request', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const challenge = await issueChallengeFromServer();
    const receipt = {
      nonce: challenge.nonce,
      transaction_hash: 'dev-tx',
      signature: 'a'.repeat(128), // valid format, but no public_key
    };
    const proof = Buffer.from(JSON.stringify(receipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'bad_request');
    assert.ok(body.message.toLowerCase().includes('public_key'));
  });

  test('v0.2: invalid signature format returns 400 bad_request', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const receipt = {
      nonce: challenge.nonce,
      transaction_hash: 'dev-tx',
      signature: 'not-hex-at-all',  // invalid format
      public_key: kp.publicKey,
    };
    const proof = Buffer.from(JSON.stringify(receipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'bad_request');
    assert.ok(body.message.toLowerCase().includes('signature'));
  });

  test('v0.2: invalid Ed25519 signature returns 401 invalid_signature', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    // Valid hex format but not a real signature over the canonical payload
    const badSig = 'f'.repeat(128);
    const receipt = {
      nonce: challenge.nonce,
      transaction_hash: 'dev-tx',
      signature: badSig,
      public_key: kp.publicKey,
      agent_id: kp.publicKey,
      max_spend: 1000,
      expires_at: challenge.expires_at,
      amount: challenge.amount,
      receiver: challenge.receiver,
      resource: challenge.resource,
      program: challenge.program,
    };
    const proof = Buffer.from(JSON.stringify(receipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'invalid_signature');
  });

  test('v0.2: expired invoice returns 408 invoice_expired', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    // Create an already-expired invoice (in the past)
    const expiredInvoice: InvoiceChallenge = {
      error: 'payment_required', status: 402, network: 'thru',
      program: 'FASTPAY_SETTLEMENT_PROGRAM_PENDING',
      receiver: 'DEMO_MERCHANT_ACCOUNT', amount: '1000', asset: 'THRU',
      nonce: 'expired-nonce-' + Date.now().toString(16),
      expires_at: Date.now() - 120_000, // 2 minutes in the past
      resource: '/api/resource',
    };
    const agentId = kp.publicKey;
    const sig = signReceipt(kp.privateKey, expiredInvoice, kp.publicKey, agentId);
    const receipt = {
      nonce: expiredInvoice.nonce,
      transaction_hash: 'dev-tx',
      signature: sig,
      public_key: kp.publicKey,
      agent_id: agentId,
      max_spend: 1000,
      expires_at: expiredInvoice.expires_at,
      amount: expiredInvoice.amount,
      receiver: expiredInvoice.receiver,
      resource: expiredInvoice.resource,
      program: expiredInvoice.program,
    };
    const proof = Buffer.from(JSON.stringify(receipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 408);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'invoice_expired');
  });

  test('v0.2: replayed nonce returns 409 replay_detected', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);

    // First use — should succeed
    const first = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.ok([200, 422, 502].includes(first.statusCode), `Unexpected first status: ${first.statusCode}`);

    // Second use (same proof / same nonce) — must be rejected as replay
    const second = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(second.statusCode, 409);
    const body = JSON.parse(second.data);
    assert.strictEqual(body.error, 'replay_detected');
  });

  test('v0.2: dev bypass returns 200 development_unsigned_receipt_accepted, not verified_by_thru_program', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
    const unsignedReceipt = {
      nonce: 'dev-bypass-nonce',
      transaction_hash: 'dev-tx',
      signature: 'development-only-unsigned-signature',
      max_spend: 1000,
    };
    const proof = Buffer.from(JSON.stringify(unsignedReceipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.status, 'development_unsigned_receipt_accepted');
    assert.notStrictEqual(body.status, 'verified_by_thru_program');
    assert.ok(typeof body.warning === 'string', 'Response must include a warning field');
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
  });

  test('v0.2: unsigned receipt rejected by default (no bypass flag)', async () => {
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    // Ensure bypass is OFF
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
    const challenge = await issueChallengeFromServer();
    const unsignedReceipt = {
      nonce: challenge.nonce,
      transaction_hash: 'dev-tx',
      signature: 'development-only-unsigned-signature',
      max_spend: 1000,
      // no public_key
    };
    const proof = Buffer.from(JSON.stringify(unsignedReceipt)).toString('base64');
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    // Must be rejected — not 200
    assert.notStrictEqual(res.statusCode, 200, 'Unsigned receipt must never return 200 in strict mode');
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.data);
    assert.notStrictEqual(body.status, 'verified_by_thru_program');
  });
});
