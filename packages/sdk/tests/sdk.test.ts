import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import http from 'http';
import https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import { parseInvoice } from '../src/parser.js';
import { serializeReceipt } from '../src/serializer.js';
import { requestWithPay } from '../src/client.js';
import { InvoiceChallenge, FastPayReceipt } from '../src/types.js';
import {
  _forceSetLifecycleStore,
  getLifecycleStore,
  RedisSettlementLifecycleStore
} from '../src/bridge.js';
import {
  generateKeyPair,
  signReceipt,
  _resetNonceStore,
  createInvoiceHash,
  createSettlementReceipt,
  verifyAndSettlePayment,
  SettlementReceipt,
  verifyPolicy,
  verifySettlement,
  getInvoiceState,
  saveInvoiceState,
  _resetLifecycleCache,
  InvoiceStateRecord,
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
      50,
      60,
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
    assert.strictEqual(receipt.receiver_balance_before, 50);
    assert.strictEqual(receipt.receiver_balance_after, 60);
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
  // v0.3B SDK Invoice Lifecycle Tests
  // ---------------------------------------------------------------------------

  describe('v0.3B Invoice Lifecycle', () => {
    beforeEach(async () => {
      await _resetLifecycleCache();
      process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'dummy-program';
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-program';
      process.env.FASTPAY_RUN_LIVE_TESTS = 'false';
    });

    afterEach(async () => {
      await _resetLifecycleCache();
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
      delete process.env.FASTPAY_POLICY_PROGRAM_ID;
      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
      delete process.env.FASTPAY_RUN_LIVE_TESTS;
      delete process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT;
      delete process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE;
      delete process.env.FASTPAY_PROVE_NOT_SUBMITTED;
      delete process.env.FASTPAY_TEST_SIMULATE_RECEIVER_BEFORE_FAILURE;
      delete process.env.FASTPAY_TEST_SIMULATE_RECEIVER_AFTER_FAILURE;
      delete process.env.FASTPAY_TEST_SIMULATE_INCORRECT_RECEIVER_DELTA;
      delete process.env.FASTPAY_TEST_ADD_PAYER_FEE;
    });

    test('1. verifyPolicy does not reserve an invoice', async () => {
      const nonce = 'nonce-policy-no-reserve';
      const receiver = 'receiver-policy';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const res = await verifyPolicy(
        'dummy-program',
        'agent-policy',
        1000,
        5000,
        undefined
      );
      assert.strictEqual(res.status, 'development_unsigned_receipt_accepted');

      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('2. verifySettlement does not reserve an invoice', async () => {
      const nonce = 'nonce-settle-no-reserve';
      const receiver = 'receiver-settle';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const res = await verifySettlement(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        5000,
        undefined
      );
      assert.strictEqual(res.status, 'development_unsigned_receipt_accepted');

      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('3. Validation then settlement succeeds for the same invoice', async () => {
      const nonce = 'nonce-sequential';
      const receiver = 'receiver-seq';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      await verifyPolicy('dummy-program', 'agent-seq', 1000, 5000, undefined);
      await verifySettlement('dummy-program', nonce, receiver, amount, 'dummy-sig', 5000, undefined);
      
      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      );
      assert.ok('invoice_hash' in res);
      assert.strictEqual(res.status, 'settled');

      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settled');
    });

    test('4. First settlement enters settling', async () => {
      const nonce = 'nonce-enters-settling';
      const receiver = 'receiver-enters';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const promise = verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'payer-delay'
      );

      // Yield event loop so verifyAndSettlePayment can run its first async steps and reserve the invoice
      await new Promise(resolve => setTimeout(resolve, 10));

      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settling');
      assert.ok(state.reserved_at !== undefined);
      assert.ok(state.reservation_expires_at !== undefined);

      await promise;

      const finalState = await getInvoiceState(hash);
      assert.strictEqual(finalState.state, 'settled');
    });

    test('5. Concurrent attempts cannot both execute', async () => {
      const nonce = 'nonce-concurrent';
      const receiver = 'receiver-con';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const firstRecord: InvoiceStateRecord = {
        invoice_hash: hash,
        state: 'settling',
        reserved_at: Date.now(),
        reservation_expires_at: Date.now() + 5000,
        updated_at: Date.now()
      };
      await saveInvoiceState(hash, firstRecord);

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'replay_detected');
      assert.ok((res.message as string).includes('settling'));
    });

    test('6. Successful settlement enters settled', async () => {
      const nonce = 'nonce-lifecycle-states';
      const receiver = 'receiver-life';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const res1 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res1.status, 'settled');

      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settled');
      assert.ok(state.settlement_tx !== undefined);
    });

    test('7. Settled invoice returns already_settled', async () => {
      const nonce = 'nonce-already-settled';
      const receiver = 'receiver-already';
      const amount = 10;

      const res1 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res1.status, 'settled');

      const res2 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res2.status, 'replay_detected');
      assert.ok((res2.message as string).includes('already been settled'));
    });

    test('8. Invalid signature creates no lifecycle state', async () => {
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
      const nonce = 'nonce-invalid-sig';
      const receiver = 'receiver-invalid';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const signatureData = {
        publicKey: '0'.repeat(64),
        signature: '0'.repeat(128),
        agentId: 'agent-123',
        invoiceSnapshot: {
          error: 'payment_required' as const,
          status: 402 as const,
          network: 'thru' as const,
          receiver,
          amount: String(amount),
          asset: 'THRU',
          nonce,
          expires_at: Date.now() + 60000,
          resource: '/res',
          program: 'prog'
        }
      };

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        '0'.repeat(128),
        'default',
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

       console.log('TEST 8 RESULT:', res);
      assert.strictEqual(res.status, 'invalid_signature');
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('9. Expired invoice creates no lifecycle state', async () => {
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
      const nonce = 'nonce-expired';
      const receiver = 'receiver-exp';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const signatureData = {
        publicKey: '0'.repeat(64),
        signature: '0'.repeat(128),
        agentId: 'agent-123',
        invoiceSnapshot: {
          error: 'payment_required' as const,
          status: 402 as const,
          network: 'thru' as const,
          receiver,
          amount: String(amount),
          asset: 'THRU',
          nonce,
          expires_at: Date.now() - 60000,
          resource: '/res',
          program: 'prog'
        }
      };

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        '0'.repeat(128),
        'default',
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'invoice_expired');
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('10. Policy rejection creates no lifecycle state', async () => {
      const nonce = 'nonce-rejected';
      const receiver = 'receiver-rej';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;

      const res = await verifyAndSettlePayment(
        undefined,
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'thru_runtime_unavailable');
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('11. Definite pre-submission failure releases reservation', async () => {
      const nonce = 'nonce-pre-fail';
      const receiver = 'receiver-pre';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'thru_runtime_unavailable');
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('12. Ambiguous timeout enters settlement_unknown', async () => {
      const nonce = 'nonce-timeout';
      const receiver = 'receiver-time';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'settlement_unknown');
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settlement_unknown');
    });

    test('13. settlement_unknown blocks immediate retry', async () => {
      const nonce = 'nonce-timeout-retry';
      const receiver = 'receiver-time-retry';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT = 'true';

      const res1 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res1.status, 'settlement_unknown');
      const state1 = await getInvoiceState(hash);
      assert.strictEqual(state1.state, 'settlement_unknown');

      const res2 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res2.status, 'settlement_unknown');
    });

    test('14. Expired reservation is not blindly reopened', async () => {
      const nonce = 'nonce-expired-reserve';
      const receiver = 'receiver-exp-res';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const expiredRecord: InvoiceStateRecord = {
        invoice_hash: hash,
        state: 'settling',
        reserved_at: Date.now() - 60000,
        reservation_expires_at: Date.now() - 30000,
        updated_at: Date.now() - 30000
      };
      await saveInvoiceState(hash, expiredRecord);

      const state1 = await getInvoiceState(hash);
      assert.strictEqual(state1.state, 'settlement_unknown');

      process.env.FASTPAY_PROVE_NOT_SUBMITTED = 'true';
      await saveInvoiceState(hash, expiredRecord);
      const state2 = await getInvoiceState(hash);
      assert.strictEqual(state2.state, 'available');
    });

    test('15. State is keyed by invoice hash', async () => {
      const nonce = 'common-nonce';
      
      const receiver1 = 'receiver-1';
      const amount1 = 10;
      const hash1 = createInvoiceHash(nonce, receiver1, amount1);

      const receiver2 = 'receiver-2';
      const amount2 = 20;
      const hash2 = createInvoiceHash(nonce, receiver2, amount2);

      assert.notStrictEqual(hash1, hash2);

      const res1 = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver1,
        amount1,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res1.status, 'settled');

      const state2 = await getInvoiceState(hash2);
      assert.strictEqual(state2.state, 'available');
    });

    test('16. Same nonce with different invoice data produces independent invoice hashes', async () => {
      const nonce = 'same-nonce';
      const receiver1 = 'receiver-a';
      const amount1 = 10;
      const hash1 = createInvoiceHash(nonce, receiver1, amount1);

      const receiver2 = 'receiver-b';
      const amount2 = 20;
      const hash2 = createInvoiceHash(nonce, receiver2, amount2);

      assert.notStrictEqual(hash1, hash2);
    });

    test('17. SettlementReceipt contains receiver balance evidence and delta matches exactly', async () => {
      const nonce = 'nonce-receiver-evidence';
      const receiver = 'receiver-evidence';
      const amount = 15;

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as SettlementReceipt;

      assert.strictEqual(res.status, 'settled');
      assert.strictEqual(res.receiver_balance_before, 100);
      assert.strictEqual(res.receiver_balance_after, 115);
      assert.strictEqual(res.payer_balance_before, 1000);
      assert.strictEqual(res.payer_balance_after, 985);
      assert.strictEqual(res.receiver_balance_after - res.receiver_balance_before, amount);
      assert.strictEqual(res.payer_balance_before - res.payer_balance_after, amount);
    });

    test('18. Payer delta allows network fees', async () => {
      const nonce = 'nonce-payer-fee';
      const receiver = 'receiver-fee';
      const amount = 10;

      process.env.FASTPAY_TEST_ADD_PAYER_FEE = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as SettlementReceipt;

      assert.strictEqual(res.status, 'settled');
      assert.strictEqual(res.receiver_balance_before, 100);
      assert.strictEqual(res.receiver_balance_after, 110);
      assert.strictEqual(res.payer_balance_before, 1000);
      assert.strictEqual(res.payer_balance_after, 988); // 1000 - 10 - 2 (fee) = 988
      assert.strictEqual(res.receiver_balance_after - res.receiver_balance_before, amount);
      assert.ok(res.payer_balance_before - res.payer_balance_after >= amount);
    });

    test('19. Missing receiver before balance fails before submission', async () => {
      const nonce = 'nonce-missing-before';
      const receiver = 'receiver-missing-before';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_RECEIVER_BEFORE_FAILURE = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'thru_runtime_unavailable');
      assert.ok((res.message as string).includes('receiver balance before'));
      
      // Reservation is released safely
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'available');
    });

    test('20. Missing receiver after balance after submission produces settlement_unknown', async () => {
      const nonce = 'nonce-missing-after';
      const receiver = 'receiver-missing-after';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_RECEIVER_AFTER_FAILURE = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'settlement_unknown');
      assert.ok((res.message as string).includes('receiver balance after'));

      // Reservation is preserved as settlement_unknown, not reopened automatically
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settlement_unknown');
    });

    test('21. Incorrect receiver delta produces settlement_unknown and fails', async () => {
      const nonce = 'nonce-incorrect-delta';
      const receiver = 'receiver-incorrect-delta';
      const amount = 10;
      const hash = createInvoiceHash(nonce, receiver, amount);

      process.env.FASTPAY_TEST_SIMULATE_INCORRECT_RECEIVER_DELTA = 'true';

      const res = await verifyAndSettlePayment(
        'dummy-program',
        nonce,
        receiver,
        amount,
        'dummy-sig',
        'default'
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res.status, 'thru_runtime_unavailable');
      assert.ok((res.message as string).includes('Balance verification failed'));

      // Reservation is preserved as settlement_unknown
      const state = await getInvoiceState(hash);
      assert.strictEqual(state.state, 'settlement_unknown');
    });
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

    beforeEach(async () => {
      await _resetNonceStore();
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
      process.env.FASTPAY_RUN_LIVE_TESTS = 'false';
    });

    test('requestWithPay handles 402, signs receipt with Ed25519, retries, and yields 200 settled', async () => {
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
      assert.strictEqual(body.status, 'settled');
      assert.ok(body.receipt);
      assert.strictEqual(typeof body.receipt.invoice_hash, 'string');
      assert.strictEqual(typeof body.receipt.settlement_tx, 'string');
      assert.strictEqual(typeof body.receipt.payer, 'string');
      assert.strictEqual(typeof body.receipt.receiver, 'string');
      assert.strictEqual(typeof body.receipt.amount, 'number');
      assert.strictEqual(typeof body.receipt.asset, 'string');
      assert.strictEqual(body.receipt.status, 'settled');
      assert.strictEqual(typeof body.receipt.timestamp, 'number');
      assert.strictEqual(typeof body.receipt.payer_balance_before, 'number');
      assert.strictEqual(typeof body.receipt.payer_balance_after, 'number');
      assert.strictEqual(typeof body.receipt.receiver_balance_before, 'number');
      assert.strictEqual(typeof body.receipt.receiver_balance_after, 'number');
    });

    test('requestWithPay with dev bypass flag yields development_unsigned_receipt_accepted', async () => {
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
      process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;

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
      assert.notStrictEqual(body.status, 'settled');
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

    test('requestWithPay repeated invoice returns 409 already_settled', async () => {
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';

      const kp = generateKeyPair();
      let firstReceipt: FastPayReceipt | null = null;

      const getReceiptCallback = async (challenge: InvoiceChallenge): Promise<FastPayReceipt> => {
        if (firstReceipt) {
          return firstReceipt;
        }
        const agentId = kp.publicKey;
        const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);
        firstReceipt = {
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
        return firstReceipt;
      };

      // First call succeeds
      const result1 = await requestWithPay(
        `${BASE_URL}/api/resource`,
        { method: 'GET' },
        getReceiptCallback,
      );
      assert.strictEqual(result1.statusCode, 200);

      // Second call with same nonce returns 409 already_settled
      const result2 = await requestWithPay(
        `${BASE_URL}/api/resource`,
        { method: 'GET' },
        getReceiptCallback,
      );
      assert.strictEqual(result2.statusCode, 409);
      const body = JSON.parse(result2.data);
      assert.strictEqual(body.error, 'already_settled');
    });
  });

  describe('Invoice Settlement Lifecycle - Production-Ready Integration & Replay Scenarios', () => {
    beforeEach(async () => {
      await _resetLifecycleCache();
      process.env.FASTPAY_POLICY_PROGRAM_ID = 'dummy-program';
      process.env.FASTPAY_RUN_LIVE_TESTS = 'false';
    });

    afterEach(async () => {
      await _resetLifecycleCache();
      delete process.env.FASTPAY_POLICY_PROGRAM_ID;
      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
      delete process.env.FASTPAY_RUN_LIVE_TESTS;
    });

    test('v0.2 compatibility mode: verifyPolicy consumes the nonce/hash when no settlement program is configured', async () => {
      delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
      
      const nonce = 'v02-nonce-compat';
      const receiver = 'v02-receiver';
      const amount = 50;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      const res1 = await verifyPolicy(
        'dummy-program',
        agentId,
        1000,
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res1.status, 'verified_by_thru_program');

      const state = await getInvoiceState(hash, nonce);
      assert.strictEqual(state.state, 'settled');

      const res2 = await verifyPolicy(
        'dummy-program',
        agentId,
        1000,
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res2.status, 'replay_detected');
    });

    test('v0.3B settlement mode: verifyPolicy remains completely read-only and validation does not mutate state', async () => {
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-settlement-program';
      
      const nonce = 'v03b-nonce-readonly';
      const receiver = 'v03b-receiver';
      const amount = 50;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      const res1 = await verifyPolicy(
        'dummy-program',
        agentId,
        1000,
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res1.status, 'verified_by_thru_program');

      const state = await getInvoiceState(hash, nonce);
      assert.strictEqual(state.state, 'available');
    });

    test('v0.3B settlement mode: verifySettlement is also completely read-only', async () => {
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-settlement-program';
      
      const nonce = 'v03b-nonce-settle-readonly';
      const receiver = 'v03b-receiver-settle';
      const amount = 50;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      const res1 = await verifySettlement(
        'dummy-settlement-program',
        nonce,
        receiver,
        amount,
        sig,
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(res1.status, 'verified_by_thru_program');

      const state = await getInvoiceState(hash, nonce);
      assert.strictEqual(state.state, 'available');
    });

    test('Validation -> Settlement -> Validation replay protection flow', async () => {
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-settlement-program';
      
      const nonce = 'val-settle-val-flow';
      const receiver = 'receiver-val-settle';
      const amount = 50;
      const hash = createInvoiceHash(nonce, receiver, amount);

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      // 1. Multiple validations before settlement
      const v1 = await verifyPolicy('dummy-program', agentId, 1000, 5000, signatureData) as unknown as Record<string, unknown>;
      assert.strictEqual(v1.status, 'verified_by_thru_program');

      const v2 = await verifySettlement('dummy-settlement-program', nonce, receiver, amount, sig, 5000, signatureData) as unknown as Record<string, unknown>;
      assert.strictEqual(v2.status, 'verified_by_thru_program');

      const stateBefore = await getInvoiceState(hash, nonce);
      assert.strictEqual(stateBefore.state, 'available');

      // 2. Settlement succeeds
      const settleRes = await verifyAndSettlePayment(
        'dummy-settlement-program',
        nonce,
        receiver,
        amount,
        sig,
        'default',
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;

      assert.strictEqual(settleRes.status, 'settled');

      const stateAfter = await getInvoiceState(hash, nonce);
      assert.strictEqual(stateAfter.state, 'settled');

      // 3. Validation after settlement returns replay_detected
      const v3 = await verifyPolicy('dummy-program', agentId, 1000, 5000, signatureData) as unknown as Record<string, unknown>;
      assert.strictEqual(v3.status, 'replay_detected');
    });

    test('Settlement using the same nonce twice is rejected', async () => {
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-settlement-program';
      
      const nonce = 'double-settle-nonce';
      const receiver = 'receiver-double';
      const amount = 50;

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      const res1 = await verifyAndSettlePayment(
        'dummy-settlement-program',
        nonce,
        receiver,
        amount,
        sig,
        'default',
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res1.status, 'settled');

      const res2 = await verifyAndSettlePayment(
        'dummy-settlement-program',
        nonce,
        receiver,
        amount,
        sig,
        'default',
        5000,
        signatureData
      ) as unknown as Record<string, unknown>;
      assert.strictEqual(res2.status, 'replay_detected');
    });

    test('Concurrent settlement attempts: exactly one succeeds and the other is rejected', async () => {
      process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'dummy-settlement-program';
      
      const nonce = 'concurrent-settle-nonce';
      const receiver = 'receiver-concurrent';
      const amount = 50;

      const kp = generateKeyPair();
      const agentId = kp.publicKey;
      const invoiceSnapshot = {
        error: 'payment_required' as const,
        status: 402 as const,
        network: 'thru' as const,
        receiver,
        amount: String(amount),
        asset: 'THRU',
        nonce,
        expires_at: Date.now() + 60000,
        resource: '/res',
        program: 'prog'
      };
      const sig = signReceipt(kp.privateKey, invoiceSnapshot, kp.publicKey, agentId);

      const signatureData = {
        publicKey: kp.publicKey,
        signature: sig,
        agentId,
        invoiceSnapshot
      };

      const [res1, res2] = await Promise.all([
        verifyAndSettlePayment('dummy-settlement-program', nonce, receiver, amount, sig, 'default', 5000, signatureData),
        verifyAndSettlePayment('dummy-settlement-program', nonce, receiver, amount, sig, 'default', 5000, signatureData)
      ]);

      const r1 = res1 as unknown as Record<string, unknown>;
      const r2 = res2 as unknown as Record<string, unknown>;

      const succeeded = (r1.status === 'settled' ? 1 : 0) + (r2.status === 'settled' ? 1 : 0);
      const rejected = (r1.status === 'replay_detected' ? 1 : 0) + (r2.status === 'replay_detected' ? 1 : 0);

      assert.strictEqual(succeeded, 1, 'Exactly one concurrent attempt must succeed');
      assert.strictEqual(rejected, 1, 'Exactly one concurrent attempt must be rejected as replay/settling');
    });

    test('Verify compatibility with existing settled_nonces.json (legacy boolean format)', async () => {
      const legacyNonce = 'legacy-nonce-from-file';
      const legacyCacheContent = {
        [legacyNonce]: true
      };
      
      const legacyCachePath = path.join(__dirname, '..', 'src', 'settled_nonces.json');
      fs.writeFileSync(legacyCachePath, JSON.stringify(legacyCacheContent, null, 2), 'utf8');

      const state = await getInvoiceState('some-invoice-hash', legacyNonce);
      assert.strictEqual(state.state, 'settled', 'Legacy boolean true must map to settled state');
    });
  });

  describe('HTTPS Transport Fix Tests', () => {
    let httpServer: http.Server;
    let httpsServer: https.Server;
    const HTTP_PORT = 4110;
    const HTTPS_PORT = 4111;
    let cert: Buffer;

    before(() => {
      // 1. Start HTTP Server
      httpServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'http-ok' }));
      });
      
      return new Promise<void>((resolve, reject) => {
        httpServer.listen(HTTP_PORT, () => {
          try {
            let fixturesDir = path.join(__dirname, 'fixtures');
            if (!fs.existsSync(fixturesDir)) {
              fixturesDir = path.join(__dirname, '..', '..', 'tests', 'fixtures');
            }
            const keyPath = path.join(fixturesDir, 'key.pem');
            const certPath = path.join(fixturesDir, 'cert.pem');
            const key = fs.readFileSync(keyPath);
            cert = fs.readFileSync(certPath);

            httpsServer = https.createServer({ key, cert }, (req, res) => {
              if (req.url === '/api/402') {
                if (!req.headers['x-fastpay-proof']) {
                  res.writeHead(402, { 'Content-Type': 'application/json' });
                  res.end(JSON.stringify({
                    error: 'payment_required',
                    status: 402,
                    network: 'thru',
                    program: 'prog',
                    receiver: 'receiver',
                    amount: '100',
                    asset: 'THRU',
                    nonce: 'test-nonce-https',
                    expires_at: Date.now() + 60000,
                    resource: '/api/402'
                  }));
                  return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ status: 'https-paid-ok' }));
                return;
              }
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ status: 'https-ok' }));
            });

            httpsServer.listen(HTTPS_PORT, () => resolve());
          } catch (err) {
            reject(err);
          }
        });
      });
    });

    after(() => {
      return new Promise<void>((resolve) => {
        httpServer.close(() => {
          if (httpsServer) {
            httpsServer.close(() => resolve());
          } else {
            resolve();
          }
        });
      });
    });

    test('1. HTTP localhost still works', async () => {
      const res = await requestWithPay(
        `http://localhost:${HTTP_PORT}/`,
        { method: 'GET' },
        async () => { throw new Error('Should not be called'); }
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(JSON.parse(res.data).status, 'http-ok');
    });

    test('2. HTTPS endpoint with a trusted test CA works', async () => {
      const res = await requestWithPay(
        `https://localhost:${HTTPS_PORT}/`,
        {
          method: 'GET',
          ca: cert
        } as http.RequestOptions & { ca?: Buffer },
        async () => { throw new Error('Should not be called'); }
      );
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(JSON.parse(res.data).status, 'https-ok');
    });

    test('3. HTTPS endpoint with an untrusted certificate fails', async () => {
      try {
        await requestWithPay(
          `https://localhost:${HTTPS_PORT}/`,
          { method: 'GET' },
          async () => { throw new Error('Should not be called'); }
        );
        assert.fail('Should fail due to untrusted self-signed certificate');
      } catch (err: unknown) {
        const error = err as Error & { code?: string };
        assert.ok(
          error.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
          error.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
          error.message.includes('self-signed certificate') ||
          error.message.includes('self signed certificate'),
          `Expected TLS verify error, got: ${error.message} (code: ${error.code})`
        );
      }
    });

    test('4. Invalid hostname certificate fails', async () => {
      try {
        await requestWithPay(
          `https://127.0.0.1:${HTTPS_PORT}/`,
          {
            method: 'GET',
            ca: cert
          } as http.RequestOptions & { ca?: Buffer },
          async () => { throw new Error('Should not be called'); }
        );
        assert.fail('Should fail due to hostname mismatch');
      } catch (err: unknown) {
        const error = err as Error & { code?: string };
        assert.ok(
          error.code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
          error.message.includes('ERR_TLS_CERT_ALTNAME_INVALID') ||
          error.message.includes('host name mismatch') ||
          error.message.includes('hostname mismatch') ||
          error.message.includes('does not match'),
          `Expected hostname mismatch error, got: ${error.message} (code: ${error.code})`
        );
      }
    });

    test('5. Receipt retry over HTTPS works', async () => {
      let challengeReceived = false;
      const getReceiptCallback = async (challenge: InvoiceChallenge): Promise<FastPayReceipt> => {
        challengeReceived = true;
        return {
          nonce: challenge.nonce,
          transaction_hash: 'tx-hash-https',
          signature: 'dummy-signature',
          public_key: 'dummy-pubkey',
          expires_at: challenge.expires_at,
          amount: challenge.amount,
          receiver: challenge.receiver,
          resource: challenge.resource,
          program: challenge.program
        };
      };

      const res = await requestWithPay(
        `https://localhost:${HTTPS_PORT}/api/402`,
        {
          method: 'GET',
          ca: cert
        } as http.RequestOptions & { ca?: Buffer },
        getReceiptCallback
      );

      assert.strictEqual(challengeReceived, true);
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(JSON.parse(res.data).status, 'https-paid-ok');
    });

    test('6. No global TLS bypass exists', async () => {
      assert.notStrictEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
    });

    test('7. Unsupported protocol fails immediately', async () => {
      try {
        await requestWithPay(
          'ftp://localhost/resource',
          { method: 'GET' },
          async () => { throw new Error('Should not be called'); }
        );
        assert.fail('Should fail due to unsupported protocol');
      } catch (err: unknown) {
        const error = err as Error;
        assert.ok(error.message.includes('Unsupported protocol'), `Expected unsupported protocol error, got: ${error.message}`);
      }
    });
  });

  describe('Redis Lifecycle Adapter & Storage Tests', () => {
    class MockRedisClient {
      public store = new Map<string, string>();
      public isConnected = false;
      public forceError = false;

      async connect() {
        this.isConnected = true;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      on(_event: string, _callback: any) {}

      async get(key: string): Promise<string | null> {
        if (this.forceError) throw new Error('Redis connection lost');
        return this.store.get(key) || null;
      }

      async set(key: string, value: string, options?: { NX?: boolean; PX?: number }): Promise<string | null> {
        if (this.forceError) throw new Error('Redis connection lost');
        if (options?.NX && this.store.has(key)) {
          return null;
        }
        this.store.set(key, value);
        return 'OK';
      }

      async del(key: string): Promise<number> {
        if (this.forceError) throw new Error('Redis connection lost');
        const deleted = this.store.delete(key);
        return deleted ? 1 : 0;
      }

      async flushDb(): Promise<void> {
        if (this.forceError) throw new Error('Redis connection lost');
        this.store.clear();
      }

      async eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<number> {
        if (this.forceError) throw new Error('Redis connection lost');
        const key = options.keys[0];
        const token = options.arguments[0];
        const val = this.store.get(key);
        if (!val) return 0;
        const decoded = JSON.parse(val);
        if (decoded.reservation_token === token) {
          this.store.delete(key);
          return 1;
        }
        return 0;
      }
    }

    let mockRedis: MockRedisClient;
    let originalEnvStore: string | undefined;
    let originalEnvUrl: string | undefined;

    before(() => {
      originalEnvStore = process.env.FASTPAY_LIFECYCLE_STORE;
      originalEnvUrl = process.env.FASTPAY_REDIS_URL;
    });

    after(() => {
      process.env.FASTPAY_LIFECYCLE_STORE = originalEnvStore;
      process.env.FASTPAY_REDIS_URL = originalEnvUrl;
      _forceSetLifecycleStore(null);
    });

    beforeEach(() => {
      mockRedis = new MockRedisClient();
    });

    afterEach(() => {
      _forceSetLifecycleStore(null);
    });

    test('1. Memory adapter retains current deterministic CI behavior', async () => {
      _forceSetLifecycleStore(null);
      const store = getLifecycleStore();
      await store.reset();
      
      const reserved = await store.tryReserveInvoice('hash-mem-1', 5000, 'token-mem');
      assert.strictEqual(reserved, true);
      const state = await store.getInvoiceState('hash-mem-1');
      assert.strictEqual(state.state, 'settling');
    });

    test('2. Redis reservation is atomic', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      const reserved1 = await store.tryReserveInvoice('hash-atomic-1', 5000, 'token-1');
      assert.strictEqual(reserved1, true);

      const reserved2 = await store.tryReserveInvoice('hash-atomic-1', 5000, 'token-2');
      assert.strictEqual(reserved2, false);
    });

    test('3. Two concurrent reservations cannot both succeed', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      const p1 = store.tryReserveInvoice('hash-concurrent-1', 5000, 'token-1');
      const p2 = store.tryReserveInvoice('hash-concurrent-1', 5000, 'token-2');
      
      const results = await Promise.all([p1, p2]);
      const succeededCount = results.filter((r: boolean) => r === true).length;
      const failedCount = results.filter((r: boolean) => r === false).length;

      assert.strictEqual(succeededCount, 1);
      assert.strictEqual(failedCount, 1);
    });

    test('4. Settled invoice survives adapter recreation', async () => {
      const store1 = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      await store1.saveInvoiceState('hash-recreate-1', {
        invoice_hash: 'hash-recreate-1',
        state: 'settled',
        updated_at: Date.now()
      });

      const store2 = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      const state = await store2.getInvoiceState('hash-recreate-1');
      assert.strictEqual(state.state, 'settled');
    });

    test('5. Settled invoice survives Redis reconnect', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      await store.saveInvoiceState('hash-reconnect-1', {
        invoice_hash: 'hash-reconnect-1',
        state: 'settled',
        updated_at: Date.now()
      });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (store as any).client = null;
      
      const state = await store.getInvoiceState('hash-reconnect-1');
      assert.strictEqual(state.state, 'settled');
    });

    test('6. settlement_unknown survives restart', async () => {
      const store1 = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      await store1.saveInvoiceState('hash-unknown-1', {
        invoice_hash: 'hash-unknown-1',
        state: 'settlement_unknown',
        updated_at: Date.now()
      });

      const store2 = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      const state = await store2.getInvoiceState('hash-unknown-1');
      assert.strictEqual(state.state, 'settlement_unknown');
    });

    test('7. Expired settling reservation is not blindly reopened', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      await store.saveInvoiceState('hash-expire-1', {
        invoice_hash: 'hash-expire-1',
        state: 'settling',
        reservation_expires_at: Date.now() - 5000,
        updated_at: Date.now() - 5000
      });

      delete process.env.FASTPAY_PROVE_NOT_SUBMITTED;
      const state1 = await store.getInvoiceState('hash-expire-1');
      assert.strictEqual(state1.state, 'settlement_unknown');

      process.env.FASTPAY_PROVE_NOT_SUBMITTED = 'true';
      await store.saveInvoiceState('hash-expire-2', {
        invoice_hash: 'hash-expire-2',
        state: 'settling',
        reservation_expires_at: Date.now() - 5000,
        updated_at: Date.now() - 5000
      });
      const state2 = await store.getInvoiceState('hash-expire-2');
      assert.strictEqual(state2.state, 'available');
      delete process.env.FASTPAY_PROVE_NOT_SUBMITTED;
    });

    test('8. A known pre-submission failure may safely release', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      await store.tryReserveInvoice('hash-release-1', 5000, 'token-1');
      let state = await store.getInvoiceState('hash-release-1');
      assert.strictEqual(state.state, 'settling');

      await store.releaseReservation('hash-release-1', 'token-1');
      state = await store.getInvoiceState('hash-release-1');
      assert.strictEqual(state.state, 'available');
    });

    test('9. Already-settled receipt is returned consistently', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      const receipt = createSettlementReceipt('hash-receipt-1', 'tx-sig-1', 'payer', 'receiver', 100, 1000, 900, 100, 200);
      await store.saveInvoiceState('hash-receipt-1', {
        invoice_hash: 'hash-receipt-1',
        state: 'settled',
        settlement_tx: 'tx-sig-1',
        receipt,
        updated_at: Date.now()
      });

      const state = await store.getInvoiceState('hash-receipt-1');
      assert.deepStrictEqual(state.receipt, receipt);
    });

    test('10. Redis outage maps to runtime unavailable and never silently falls back to memory in production Redis mode', async () => {
      const store = new RedisSettlementLifecycleStore('redis://localhost:6379', mockRedis);
      _forceSetLifecycleStore(store);

      mockRedis.forceError = true;

      try {
        await store.getInvoiceState('hash-outage-1');
        assert.fail('Should throw Redis connection error');
      } catch (err: unknown) {
        assert.ok((err as Error).message.includes('connection lost'));
      }
    });
  });
});
