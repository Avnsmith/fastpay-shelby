import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import http from 'http';
import { createServer } from '../src/server.js';
import { generateKeyPair, signReceipt, createInvoiceHash, saveInvoiceState } from '@fastpay/sdk';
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

async function issueChallengeFromServer(): Promise<InvoiceChallenge> {
  const res = await fetchUrl(`${BASE_URL}/api/resource`);
  assert.strictEqual(res.statusCode, 402);
  return JSON.parse(res.data) as InvoiceChallenge;
}

function buildSignedProof(
  challenge: InvoiceChallenge,
  kp: { publicKey: string; privateKey: string },
  overrides: Record<string, unknown> = {},
  maxSpend = 1000,
): string {
  const agentId = kp.publicKey;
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
    _resetNonceStore();
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
    delete process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE;
    delete process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT;
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    process.env.FASTPAY_RUN_LIVE_TESTS = 'false';
  });

  test('GET /health returns 200 OK with status ok', async () => {
    const res = await fetchUrl(`${BASE_URL}/health`);
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.data);
    assert.deepStrictEqual(body, { status: 'ok' });
  });

  test('1. Missing proof returns 402', async () => {
    const res = await fetchUrl(`${BASE_URL}/api/resource`);
    assert.strictEqual(res.statusCode, 402);
    const challenge = JSON.parse(res.data);
    assert.strictEqual(challenge.error, 'payment_required');
    assert.strictEqual(challenge.status, 402);
    assert.strictEqual(challenge.network, 'thru');
  });

  test('2. Malformed proof returns 400', async () => {
    const options = { headers: { 'X-FastPay-Proof': 'not-base64-json-at-all' } };
    const res = await fetchUrl(`${BASE_URL}/api/resource`, options);
    assert.strictEqual(res.statusCode, 400);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'bad_request');
  });

  test('3. Invalid signature prevents settlement', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp, { signature: 'f'.repeat(128) });
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'invalid_signature');
  });

  test('4. Expired invoice prevents settlement', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const expiredChallenge = { ...challenge, nonce: 'expired-nonce', expires_at: Date.now() - 60000 };
    const proof = buildSignedProof(expiredChallenge, kp);
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 408);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'invoice_expired');
  });

  test('5. Policy rejection prevents settlement', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp, {}, 0); // max_spend: 0 triggers revert
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 422);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'program_rejected');
  });

  test('6. Settlement success returns settled with receipt', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);
    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.status, 'settled');
    assert.ok(body.receipt);
    assert.strictEqual(body.receipt.status, 'settled');
  });

  test('7. Repeated settled invoice returns already_settled', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);

    const first = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(first.statusCode, 200);

    const second = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(second.statusCode, 409);
    const body = JSON.parse(second.data);
    assert.strictEqual(body.error, 'already_settled');
  });

  test('8. Concurrent request returns settlement_in_progress', async () => {
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);

    const hash = createInvoiceHash(challenge.nonce, challenge.receiver, challenge.amount);
    saveInvoiceState(hash, {
      invoice_hash: hash,
      state: 'settling',
      reserved_at: Date.now(),
      reservation_expires_at: Date.now() + 10000,
      updated_at: Date.now()
    });

    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 409);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'settlement_in_progress');
  });

  test('9. Ambiguous settlement returns settlement_unknown', async () => {
    process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT = 'true';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);

    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 202);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'settlement_unknown');
  });

  test('10. Pre-submission runtime failure returns 502', async () => {
    process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE = 'true';
    const kp = generateKeyPair();
    const challenge = await issueChallengeFromServer();
    const proof = buildSignedProof(challenge, kp);

    const res = await fetchUrl(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    assert.strictEqual(res.statusCode, 502);
    const body = JSON.parse(res.data);
    assert.strictEqual(body.error, 'thru_runtime_unavailable');
  });
});
