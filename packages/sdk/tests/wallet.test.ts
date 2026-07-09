import { test, describe } from 'node:test';
import assert from 'node:assert';
import {
  generateKeyPair,
  buildSigningPayload,
  signReceipt,
  verifyReceiptSignature,
  isValidPublicKeyHex,
  isValidSignatureHex,
} from '../src/wallet.js';
import type { InvoiceChallenge } from '../src/types.js';

const DEMO_INVOICE: InvoiceChallenge = {
  error: 'payment_required',
  status: 402,
  network: 'thru',
  program: 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM',
  receiver: 'DEMO_MERCHANT_ACCOUNT',
  amount: '1000',
  asset: 'THRU',
  nonce: 'abcdef1234567890abcdef1234567890',
  expires_at: Date.now() + 5 * 60 * 1000,
  resource: '/api/resource',
};

describe('FastPay Wallet (Ed25519) Tests', () => {

  // -------------------------------------------------------------------------
  // generateKeyPair
  // -------------------------------------------------------------------------

  test('generateKeyPair returns 64-char hex public key and 32-byte private seed encoded as 64-char hex', () => {
    const kp = generateKeyPair();
    assert.strictEqual(typeof kp.publicKey, 'string', 'publicKey must be a string');
    assert.strictEqual(typeof kp.privateKey, 'string', 'privateKey must be a string');
    assert.strictEqual(kp.publicKey.length, 64, 'publicKey must be 64 hex chars (32 bytes)');
    assert.strictEqual(kp.privateKey.length, 64, 'privateKey must be 64 hex chars (32 bytes)');
    assert.ok(/^[0-9a-f]{64}$/.test(kp.publicKey), 'publicKey must be lowercase hex');
    assert.ok(/^[0-9a-f]{64}$/.test(kp.privateKey), 'privateKey must be lowercase hex');
  });

  test('generateKeyPair produces unique keypairs on each call', () => {
    const kp1 = generateKeyPair();
    const kp2 = generateKeyPair();
    assert.notStrictEqual(kp1.publicKey, kp2.publicKey);
    assert.notStrictEqual(kp1.privateKey, kp2.privateKey);
  });

  // -------------------------------------------------------------------------
  // buildSigningPayload
  // -------------------------------------------------------------------------

  test('buildSigningPayload is deterministic for same inputs', () => {
    const kp = generateKeyPair();
    const p1 = buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'agent-1');
    const p2 = buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'agent-1');
    assert.strictEqual(p1, p2);
  });

  test('buildSigningPayload keys are sorted alphabetically', () => {
    const kp = generateKeyPair();
    const payload = JSON.parse(buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'agent-1'));
    const keys = Object.keys(payload);
    const sorted = [...keys].sort();
    assert.deepStrictEqual(keys, sorted, 'Keys must be in alphabetical order');
  });

  test('buildSigningPayload includes agent_id and public_key fields', () => {
    const kp = generateKeyPair();
    const payload = JSON.parse(buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'test-agent'));
    assert.strictEqual(payload.agent_id, 'test-agent');
    assert.strictEqual(payload.public_key, kp.publicKey);
  });

  test('buildSigningPayload includes all 8 required fields', () => {
    const kp = generateKeyPair();
    const payload = JSON.parse(buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'agent-x'));
    const requiredFields = ['agent_id', 'amount', 'expires_at', 'nonce', 'program', 'public_key', 'receiver', 'resource'];
    for (const field of requiredFields) {
      assert.ok(Object.prototype.hasOwnProperty.call(payload, field), `Missing field: ${field}`);
    }
    assert.strictEqual(Object.keys(payload).length, 8, 'Payload must have exactly 8 fields');
  });

  test('buildSigningPayload binds all invoice values', () => {
    const kp = generateKeyPair();
    const payload = JSON.parse(buildSigningPayload(DEMO_INVOICE, kp.publicKey, 'agent-y'));
    assert.strictEqual(payload.nonce, DEMO_INVOICE.nonce);
    assert.strictEqual(payload.amount, DEMO_INVOICE.amount);
    assert.strictEqual(payload.expires_at, DEMO_INVOICE.expires_at);
    assert.strictEqual(payload.program, DEMO_INVOICE.program);
    assert.strictEqual(payload.receiver, DEMO_INVOICE.receiver);
    assert.strictEqual(payload.resource, DEMO_INVOICE.resource);
  });

  // -------------------------------------------------------------------------
  // signReceipt + verifyReceiptSignature
  // -------------------------------------------------------------------------

  test('signReceipt produces a 128-char lowercase hex signature', () => {
    const kp = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    assert.strictEqual(typeof sig, 'string');
    assert.strictEqual(sig.length, 128, 'Signature must be 128 hex chars (64 bytes)');
    assert.ok(/^[0-9a-f]{128}$/.test(sig), 'Signature must be lowercase hex');
  });

  test('verifyReceiptSignature returns true for valid signature', () => {
    const kp = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    const valid = verifyReceiptSignature(kp.publicKey, sig, DEMO_INVOICE, 'agent-1');
    assert.strictEqual(valid, true);
  });

  test('verifyReceiptSignature returns false for tampered amount', () => {
    const kp = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    const tamperedInvoice = { ...DEMO_INVOICE, amount: '9999999' };
    const valid = verifyReceiptSignature(kp.publicKey, sig, tamperedInvoice, 'agent-1');
    assert.strictEqual(valid, false);
  });

  test('verifyReceiptSignature returns false for tampered nonce', () => {
    const kp = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    const tamperedInvoice = { ...DEMO_INVOICE, nonce: 'ffffffffffffffffffffffffffffffff' };
    const valid = verifyReceiptSignature(kp.publicKey, sig, tamperedInvoice, 'agent-1');
    assert.strictEqual(valid, false);
  });

  test('verifyReceiptSignature returns false for tampered public_key in payload', () => {
    const kp = generateKeyPair();
    const kp2 = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    // Verify with a different publicKey → canonical payload changes → sig invalid
    const valid = verifyReceiptSignature(kp2.publicKey, sig, DEMO_INVOICE, 'agent-1');
    assert.strictEqual(valid, false);
  });

  test('verifyReceiptSignature returns false for wrong keypair (different private seed)', () => {
    const kp1 = generateKeyPair();
    const kp2 = generateKeyPair();
    const sig = signReceipt(kp1.privateKey, DEMO_INVOICE, kp1.publicKey, 'agent-1');
    // Verify with kp2's public key → mismatch
    const valid = verifyReceiptSignature(kp2.publicKey, sig, DEMO_INVOICE, 'agent-1');
    assert.strictEqual(valid, false);
  });

  test('verifyReceiptSignature returns false for tampered agent_id', () => {
    const kp = generateKeyPair();
    const sig = signReceipt(kp.privateKey, DEMO_INVOICE, kp.publicKey, 'agent-1');
    // Verify with different agent_id → canonical payload changes
    const valid = verifyReceiptSignature(kp.publicKey, sig, DEMO_INVOICE, 'agent-EVIL');
    assert.strictEqual(valid, false);
  });

  test('verifyReceiptSignature returns false for truncated (invalid) signature', () => {
    const kp = generateKeyPair();
    const truncatedSig = 'a'.repeat(64); // 32 bytes — too short
    const valid = verifyReceiptSignature(kp.publicKey, truncatedSig, DEMO_INVOICE, 'agent-1');
    assert.strictEqual(valid, false);
  });

  // -------------------------------------------------------------------------
  // isValidPublicKeyHex / isValidSignatureHex
  // -------------------------------------------------------------------------

  test('isValidPublicKeyHex returns true for valid 64-char lowercase hex', () => {
    assert.strictEqual(isValidPublicKeyHex('a'.repeat(64)), true);
    assert.strictEqual(isValidPublicKeyHex('0123456789abcdef'.repeat(4)), true);
  });

  test('isValidPublicKeyHex returns false for invalid inputs', () => {
    assert.strictEqual(isValidPublicKeyHex(''), false);
    assert.strictEqual(isValidPublicKeyHex('A'.repeat(64)), false); // uppercase
    assert.strictEqual(isValidPublicKeyHex('a'.repeat(63)), false); // too short
    assert.strictEqual(isValidPublicKeyHex('a'.repeat(65)), false); // too long
    assert.strictEqual(isValidPublicKeyHex('zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz'), false);
  });

  test('isValidSignatureHex returns true for valid 128-char lowercase hex', () => {
    assert.strictEqual(isValidSignatureHex('b'.repeat(128)), true);
  });

  test('isValidSignatureHex returns false for invalid inputs', () => {
    assert.strictEqual(isValidSignatureHex('b'.repeat(64)), false);  // too short (public key length)
    assert.strictEqual(isValidSignatureHex('B'.repeat(128)), false); // uppercase
    assert.strictEqual(isValidSignatureHex('b'.repeat(127)), false); // too short
    assert.strictEqual(isValidSignatureHex('b'.repeat(129)), false); // too long
  });
});
