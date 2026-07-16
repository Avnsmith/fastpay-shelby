import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert';
import { createClient } from 'redis';
import {
  RedisSettlementLifecycleStore,
  _forceSetLifecycleStore,
  getLifecycleStore
} from '../src/bridge.js';
import {
  createSettlementReceipt,
} from '../src/index.js';

describe('Real Redis Lifecycle Integration Tests', () => {
  const REDIS_URL = process.env.FASTPAY_REDIS_URL || 'redis://127.0.0.1:6389';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;
  let store: RedisSettlementLifecycleStore;

  before(async () => {
    client = createClient({ url: REDIS_URL });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client.on('error', (err: any) => console.error('Redis client error in tests:', err));
    await client.connect();
    store = new RedisSettlementLifecycleStore(REDIS_URL, client);
  });

  after(async () => {
    if (client) {
      await client.disconnect();
    }
  });

  beforeEach(async () => {
    // Clean up test keys only
    const keys = await client.keys('fastpay:settlement:*');
    if (keys.length > 0) {
      await client.del(keys);
    }
  });

  test('1. Redis client connects successfully', async () => {
    assert.strictEqual(client.isOpen, true);
  });

  test('2. First atomic reservation succeeds', async () => {
    const reserved = await store.tryReserveInvoice('hash-1', 10000, 'token-1');
    assert.strictEqual(reserved, true);
  });

  test('3. Second concurrent reservation fails', async () => {
    const r1 = await store.tryReserveInvoice('hash-2', 10000, 'token-1');
    assert.strictEqual(r1, true);
    const r2 = await store.tryReserveInvoice('hash-2', 10000, 'token-2');
    assert.strictEqual(r2, false);
  });

  test('4. Exactly one of multiple concurrent reservations succeeds', async () => {
    const p1 = store.tryReserveInvoice('hash-3', 10000, 'token-1');
    const p2 = store.tryReserveInvoice('hash-3', 10000, 'token-2');
    const results = await Promise.all([p1, p2]);
    const succeededCount = results.filter((r: boolean) => r === true).length;
    const failedCount = results.filter((r: boolean) => r === false).length;
    assert.strictEqual(succeededCount, 1);
    assert.strictEqual(failedCount, 1);
  });

  test('5. Settled state persists after store recreation', async () => {
    await store.saveInvoiceState('hash-4', {
      invoice_hash: 'hash-4',
      state: 'settled',
      updated_at: Date.now()
    });

    const store2 = new RedisSettlementLifecycleStore(REDIS_URL, client);
    const state = await store2.getInvoiceState('hash-4');
    assert.strictEqual(state.state, 'settled');
  });

  test('6. Settled state persists after Redis reconnect', async () => {
    await store.saveInvoiceState('hash-5', {
      invoice_hash: 'hash-5',
      state: 'settled',
      updated_at: Date.now()
    });

    // Simulate reconnect
    const store2 = new RedisSettlementLifecycleStore(REDIS_URL);
    const state = await store2.getInvoiceState('hash-5');
    assert.strictEqual(state.state, 'settled');
    await store2.close();
  });

  test('7. SettlementReceipt persists and is returned', async () => {
    const receipt = createSettlementReceipt('hash-6', 'tx-1', 'payer', 'receiver', 10, 100, 90, 50, 60);
    await store.saveInvoiceState('hash-6', {
      invoice_hash: 'hash-6',
      state: 'settled',
      settlement_tx: 'tx-1',
      receipt,
      updated_at: Date.now()
    });

    const state = await store.getInvoiceState('hash-6');
    assert.deepStrictEqual(state.receipt, receipt);
  });

  test('8. settlement_unknown persists after reconnect', async () => {
    await store.saveInvoiceState('hash-7', {
      invoice_hash: 'hash-7',
      state: 'settlement_unknown',
      updated_at: Date.now()
    });

    const store2 = new RedisSettlementLifecycleStore(REDIS_URL);
    const state = await store2.getInvoiceState('hash-7');
    assert.strictEqual(state.state, 'settlement_unknown');
    await store2.close();
  });

  test('9. Known pre-submission release succeeds', async () => {
    await store.tryReserveInvoice('hash-8', 10000, 'token-1');
    const r = await store.releaseReservation('hash-8', 'token-1');
    assert.strictEqual(r, true);

    const state = await store.getInvoiceState('hash-8');
    assert.strictEqual(state.state, 'available');
  });

  test('10. Wrong reservation owner cannot release', async () => {
    await store.tryReserveInvoice('hash-9', 10000, 'token-1');
    const r = await store.releaseReservation('hash-9', 'token-2');
    assert.strictEqual(r, false);

    const state = await store.getInvoiceState('hash-9');
    assert.strictEqual(state.state, 'settling');
  });

  test('11. Redis outage returns runtime unavailable', async () => {
    // Simulate outage by using an invalid port
    const brokenStore = new RedisSettlementLifecycleStore('redis://127.0.0.1:19999');
    _forceSetLifecycleStore(brokenStore);

    process.env.FASTPAY_LIFECYCLE_STORE = 'redis';
    process.env.FASTPAY_REDIS_URL = 'redis://127.0.0.1:19999';

    try {
      await getLifecycleStore().getInvoiceState('hash-outage');
      assert.fail('Should fail due to Redis connection error');
    } catch (err: unknown) {
      assert.ok(err instanceof Error);
    } finally {
      _forceSetLifecycleStore(null);
      process.env.FASTPAY_LIFECYCLE_STORE = 'memory';
    }
  });

  test('12. Redis mode does not fall back to memory', async () => {
    process.env.FASTPAY_LIFECYCLE_STORE = 'redis';
    process.env.FASTPAY_REDIS_URL = 'redis://127.0.0.1:19999'; // broken URL
    _forceSetLifecycleStore(null); // Clear singleton to force re-instantiation

    try {
      await getLifecycleStore().getInvoiceState('hash-10');
      assert.fail('Should throw Redis connection error, not fall back to memory');
    } catch (err: unknown) {
      const error = err as Error;
      assert.ok(error.message.includes('ECONNREFUSED') || error.message.includes('connection lost') || error.message.includes('connect'));
    } finally {
      process.env.FASTPAY_LIFECYCLE_STORE = 'memory';
      _forceSetLifecycleStore(null);
    }
  });

  test('13. Expired reservation is not blindly reopened', async () => {
    await store.saveInvoiceState('hash-11', {
      invoice_hash: 'hash-11',
      state: 'settling',
      reservation_expires_at: Date.now() - 5000,
      updated_at: Date.now() - 5000
    });

    delete process.env.FASTPAY_PROVE_NOT_SUBMITTED;
    const state = await store.getInvoiceState('hash-11');
    assert.strictEqual(state.state, 'settlement_unknown');
  });

  test('14. Keys use the documented prefix', async () => {
    await store.tryReserveInvoice('hash-12', 10000, 'token-1');
    const value = await client.get('fastpay:settlement:hash-12');
    assert.ok(value !== null);
    const decoded = JSON.parse(value);
    assert.strictEqual(decoded.reservation_token, 'token-1');
  });

  test('15. Test cleanup removes test keys only', async () => {
    // Write a non-fastpay key
    await client.set('otherkey', 'val');
    // Run beforeEach clean logic
    const keys = await client.keys('fastpay:settlement:*');
    if (keys.length > 0) {
      await client.del(keys);
    }
    const val = await client.get('otherkey');
    assert.strictEqual(val, 'val');
    await client.del('otherkey');
  });
});
