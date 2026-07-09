import crypto from 'crypto';
import type { InvoiceChallenge } from './types.js';

// Ed25519 DER prefix constants (standard ASN.1 encoding)
// SPKI public key: 30 2a 30 05 06 03 2b 65 70 03 21 00 + 32 raw bytes = 44 bytes
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
// PKCS8 private key: 30 2e 02 01 00 30 05 06 03 2b 65 70 04 22 04 20 + 32 byte seed = 48 bytes
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Hex-encoded 32-byte Ed25519 public key (64 hex chars). */
export type PublicKeyHex = string;
/** Hex-encoded Ed25519 signature (128 hex chars = 64 bytes). */
export type SignatureHex = string;

export interface KeyPair {
  publicKey: PublicKeyHex;
  privateKey: string; // 64-char hex seed (32 bytes)
}

/**
 * Generate a fresh Ed25519 keypair.
 * Returns hex-encoded raw bytes (no DER headers).
 * Uses Node.js native crypto — zero npm dependencies.
 */
export function generateKeyPair(): KeyPair {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  // Export DER, strip prefix to get raw bytes
  const pubDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
  return {
    publicKey: pubDer.slice(ED25519_SPKI_PREFIX.length).toString('hex'),
    privateKey: privDer.slice(ED25519_PKCS8_PREFIX.length).toString('hex'),
  };
}

/**
 * Reconstruct a Node.js PublicKeyObject from a 64-char hex string.
 */
function publicKeyObjectFromHex(publicKeyHex: string): crypto.KeyObject {
  const raw = Buffer.from(publicKeyHex, 'hex');
  const der = Buffer.concat([ED25519_SPKI_PREFIX, raw]);
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/**
 * Reconstruct a Node.js PrivateKeyObject from a 64-char hex seed string.
 */
function privateKeyObjectFromHex(privateKeyHex: string): crypto.KeyObject {
  const raw = Buffer.from(privateKeyHex, 'hex');
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, raw]);
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

/**
 * Build the canonical signing payload for an invoice.
 *
 * Fields are sorted alphabetically and serialized as compact JSON (no whitespace).
 * The payer signs this payload; the bridge verifies it.
 *
 * Canonical field set:
 *   agent_id, amount, expires_at, nonce, program, public_key, receiver, resource
 */
export function buildSigningPayload(
  invoice: InvoiceChallenge,
  publicKeyHex: string,
  agentId: string,
): string {
  const raw: Record<string, string | number> = {
    agent_id:   agentId,
    amount:     invoice.amount,
    expires_at: invoice.expires_at,
    nonce:      invoice.nonce,
    program:    invoice.program,
    public_key: publicKeyHex,
    receiver:   invoice.receiver,
    resource:   invoice.resource,
  };
  // Alphabetical key sort → deterministic output across any implementation
  const sorted: Record<string, string | number> = {};
  for (const key of Object.keys(raw).sort()) {
    sorted[key] = raw[key];
  }
  return JSON.stringify(sorted);
}

/**
 * Sign an invoice with an Ed25519 private key seed.
 *
 * @param privateKeyHex - 64-char hex seed (32 bytes)
 * @param invoice       - InvoiceChallenge issued by the server
 * @param publicKeyHex  - matching public key (64-char hex)
 * @param agentId       - payer agent identifier
 * @returns 128-char lowercase hex signature (64 bytes)
 */
export function signReceipt(
  privateKeyHex: string,
  invoice: InvoiceChallenge,
  publicKeyHex: string,
  agentId: string,
): SignatureHex {
  const payload = buildSigningPayload(invoice, publicKeyHex, agentId);
  const message = Buffer.from(payload, 'utf-8');
  const privKey = privateKeyObjectFromHex(privateKeyHex);
  const sig = crypto.sign(null, message, privKey);
  return Buffer.from(sig).toString('hex');
}

/**
 * Verify that a signature was produced by the holder of publicKeyHex over
 * the canonical payload derived from invoice + agentId.
 *
 * @param publicKeyHex  - 64-char hex (32-byte raw Ed25519 public key)
 * @param signatureHex  - 128-char hex (64-byte Ed25519 signature)
 * @param invoice       - original InvoiceChallenge
 * @param agentId       - agent identifier used during signing
 * @returns true if the signature is cryptographically valid
 */
export function verifyReceiptSignature(
  publicKeyHex: string,
  signatureHex: string,
  invoice: InvoiceChallenge,
  agentId: string,
): boolean {
  try {
    const payload = buildSigningPayload(invoice, publicKeyHex, agentId);
    const message = Buffer.from(payload, 'utf-8');
    const pubKey = publicKeyObjectFromHex(publicKeyHex);
    const sig = Buffer.from(signatureHex, 'hex');
    return crypto.verify(null, message, pubKey, sig);
  } catch {
    // Any key reconstruction or verification error → false
    return false;
  }
}

/** Validate that a string is a 64-char lowercase hex (32-byte public key). */
export function isValidPublicKeyHex(s: string): boolean {
  return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

/** Validate that a string is a 128-char lowercase hex (64-byte signature). */
export function isValidSignatureHex(s: string): boolean {
  return typeof s === 'string' && /^[0-9a-f]{128}$/.test(s);
}
