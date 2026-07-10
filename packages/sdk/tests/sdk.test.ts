import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import http from 'http';
import { parseInvoice } from '../src/parser.js';
import { serializeReceipt } from '../src/serializer.js';
import { requestWithPay } from '../src/client.js';
import { InvoiceChallenge, FastPayReceipt } from '../src/types.js';
import {
  generateKeyPair,
  signReceipt,
  _resetNonceStore,
  createInvoiceHash,
  createSettlementReceipt,
  verifyAndSettlePayment,
  SettlementReceipt,
} from '../src/index.js';
import { createServer } from '@fastpay/proxy';

const PORT = 4004;
const BASE_URL = `http://localhost:${PORT}`;

describe('FastPay SDK Tests', () => {
  // ---------------------------------------------------------------------------
  // Unit tests for parser
  // ---------------------------------------------------------------------------

  test('parseInvoice parses valid challenge correctly', () => {
    const raw = {
      error: 'payment_required',
      status: 402,
      network: 'thru',
      program: 'FASTPAY_SETTLEMENT_PROGRAM_PENDING',
      receiver: 'DEMO_MERCHANT_ACCOUNT',
      amount: '1000',
      asset: 'THRU',
      nonce: 'dummy-nonce',
      expires_at: Date.now() + 10000,
      resource: '/api/resource',
    };
    const parsed = parseInvoice(raw);
    assert.deepStrictEqual(parsed, raw);
  });

  test('parseInvoice throws on missing field', () => {
    const raw = {
      error: 'payment_required',
      status: 402,
      network: 'thru',
      // Missing fields...
    };
    assert.throws(() => parseInvoice(raw), /Missing required field/);
  });

  // ---------------------------------------------------------------------------
  // Unit tests for serializer
  // ---------------------------------------------------------------------------

  test('serializeReceipt serializes receipt into base64 correctly (includes v0.2 fields)', () => {
    const receipt: FastPayReceipt = {
      nonce: 'dummy-nonce',
      transaction_hash: 'dev-tx-hash',
      signature: 'a'.repeat(128),
      public_key: 'b'.repeat(64),
      expires_at: Date.now() + 60000,
      amount: '1000',
      receiver: 'DEMO_MERCHANT_ACCOUNT',
      resource: '/api/resource',
      program: 'FASTPAY_SETTLEMENT_PROGRAM_PENDING',
    };
    const base64 = serializeReceipt(receipt);
    const decoded = JSON.parse(Buffer.from(base64, 'base64').toString('utf-8'));
    assert.deepStrictEqual(decoded, receipt);
  });

  // ---------------------------------------------------------------------------
  // Unit tests for settlement
  // ---------------------------------------------------------------------------

  test('createInvoiceHash is deterministic', () => {
    const h1 = createInvoiceHash('nonce-1', 'receiver-1', 10);
    const h2 = createInvoiceHash('nonce-1', 'receiver-1', 10);
    assert.strictEqual(h1, h2);
    assert.strictEqual(h1.length, 64);
  });

  test('createInvoiceHash changes when inputs change', () => {
    const h1 = createInvoiceHash('nonce-1', 'receiver-1', 10);
    const h2 = createInvoiceHash('nonce-2', 'receiver-1', 10);
    const h3 = createInvoiceHash('nonce-1', 'receiver-2', 10);
    const h4 = createInvoiceHash('nonce-1', 'receiver-1', 20);

    assert.notStrictEqual(h1, h2);
    assert.notStrictEqual(h1, h3);
    assert.notStrictEqual(h1, h4);
  });

  test('createSettlementReceipt creates valid schema', () => {
    const receipt = createSettlementReceipt(
      'hash-123',
      'tx-123',
      'payer-123',
      'receiver-123',
      10,
      100,
      90,
    );

    assert.strictEqual(receipt.invoice_hash, 'hash-123');
    assert.strictEqual(receipt.settlement_tx, 'tx-123');
    assert.strictEqual(receipt.payer, 'payer-123');
    assert.strictEqual(receipt.receiver, 'receiver-123');
    assert.strictEqual(receipt.amount, 10);
    assert.strictEqual(receipt.asset, 'THRU');
    assert.strictEqual(receipt.status, 'settled');
    assert.strictEqual(receipt.payer_balance_before, 100);
    assert.strictEqual(receipt.payer_balance_after, 90);
    assert.ok(receipt.timestamp > 0);
  });

  test('verifyAndSettlePayment invokes Runtime Bridge correctly in mock mode', async () => {
    process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'dummy-program';
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-program';
    const origLive = process.env.FASTPAY_RUN_LIVE_TESTS;
    process.env.FASTPAY_RUN_LIVE_TESTS = 'false';

    try {
      const res = (await verifyAndSettlePayment(
        'dummy-program',
        'nonce-verify-settle',
        'receiver-verify-settle',
        10,
        'dummy-sig',
        'payer-verify-settle',
      )) as SettlementReceipt;

      assert.ok('invoice_hash' in res);
      assert.strictEqual(res.status, 'settled');
      assert.strictEqual(res.amount, 10);
      assert.strictEqual(res.payer, 'payer-verify-settle');
      assert.strictEqual(res.receiver, 'receiver-verify-settle');
    } finally {
      if (origLive !== undefined) {
        process.env.FASTPAY_RUN_LIVE_TESTS = origLive;
      } else {
        delete process.env.FASTPAY_RUN_LIVE_TESTS;
      }
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
      delete process.env.FASTPAY_POLICY_PROGRAM_ID;
      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
    }
  });

  // ---------------------------------------------------------------------------
  // Integration tests with proxy server
  // ---------------------------------------------------------------------------

  describe('Proxy Server Integration', () => {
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
    });

    test('requestWithPay handles 402, signs receipt with Ed25519, retries, and yields 200 verified_by_thru_program', async () => {
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';

      const kp = generateKeyPair();
      let callbackCalled = false;
      let capturedChallenge: InvoiceChallenge | null = null;

      const getReceiptCallback = async (challenge: InvoiceChallenge): Promise<FastPayReceipt> => {
        callbackCalled = true;
        capturedChallenge = challenge;
        const agentId = kp.publicKey;
        const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);
        return {
          nonce: challenge.nonce,
          transaction_hash: 'dev-tx-hash',
          signature: sig,
          public_key: kp.publicKey,
          agent_id: agentId,
          max_spend: 1000,
          expires_at: challenge.expires_at,
          amount: challenge.amount,
          receiver: challenge.receiver,
          resource: challenge.resource,
          program: challenge.program,
        };
      };

      const result = await requestWithPay(
        `${BASE_URL}/api/resource`,
        { method: 'GET' },
        getReceiptCallback,
      );

      assert.strictEqual(callbackCalled, true);
      assert.ok(capturedChallenge);
      const challenge = capturedChallenge as unknown as InvoiceChallenge;
      assert.strictEqual(challenge.error, 'payment_required');
      assert.strictEqual(challenge.status, 402);
      assert.strictEqual(result.statusCode, 200);
      const body = JSON.parse(result.data);
      assert.strictEqual(body.status, 'verified_by_thru_program');
    });

    test('requestWithPay with dev bypass flag yields development_unsigned_receipt_accepted', async () => {
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
      process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';

      const getReceiptCallback = async (challenge: InvoiceChallenge): Promise<FastPayReceipt> => {
        return {
          nonce: challenge.nonce,
          transaction_hash: 'development-only-unsigned-tx-hash',
          signature: 'development-only-unsigned-signature',
          max_spend: 1000,
        };
      };

      const result = await requestWithPay(
        `${BASE_URL}/api/resource`,
        { method: 'GET' },
        getReceiptCallback,
      );

      assert.strictEqual(result.statusCode, 200);
      const body = JSON.parse(result.data);
      assert.strictEqual(body.status, 'development_unsigned_receipt_accepted');
      assert.notStrictEqual(body.status, 'verified_by_thru_program');
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
    });

    test('requestWithPay unsigned receipt rejected by default (no bypass flag)', async () => {
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;

      const getReceiptCallback = async (challenge: InvoiceChallenge): Promise<FastPayReceipt> => {
        return {
          nonce: challenge.nonce,
          transaction_hash: 'unsigned-tx',
          signature: 'unsigned-sig',
          max_spend: 1000,
          // no public_key
        };
      };

      const result = await requestWithPay(
        `${BASE_URL}/api/resource`,
        { method: 'GET' },
        getReceiptCallback,
      );

      // Unsigned receipts must be rejected in strict mode
      assert.notStrictEqual(result.statusCode, 200, 'Unsigned receipt must not return 200 in strict mode');
      assert.strictEqual(result.statusCode, 400);
      const body = JSON.parse(result.data);
      assert.notStrictEqual(body.status, 'verified_by_thru_program');
    });
  });
});
