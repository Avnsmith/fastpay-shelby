import fs from 'node:fs';
import path from 'node:path';

function getPaddedBuffer(text, length) {
  const buf = Buffer.alloc(length);
  buf.write(text, 'utf8');
  return buf;
}

const fixturesDir = path.resolve('fixtures');
if (!fs.existsSync(fixturesDir)) {
  fs.mkdirSync(fixturesDir);
}

// ==========================================
// 1. SettlePayment (4-byte tag + 136-byte args = 140 bytes)
// ==========================================
const settleBuf = Buffer.alloc(140);
settleBuf.writeUInt32LE(1, 0); // tag = 1 (u32)

const nonceBuf = getPaddedBuffer('nonce123456789012345678901234567', 32);
nonceBuf.copy(settleBuf, 4);

const receiverBuf = Buffer.alloc(32);
receiverBuf.fill(0x0a); // receiver = 0x0a repeat 32
receiverBuf.copy(settleBuf, 36);

settleBuf.writeBigUInt64LE(1000n, 68);

const signatureBuf = Buffer.alloc(64);
signatureBuf.fill(0x0b); // signature = 0x0b repeat 64
signatureBuf.copy(settleBuf, 76);

fs.writeFileSync(path.join(fixturesDir, 'settle_payment.bin'), settleBuf);
console.log('Generated settle_payment.bin (140 bytes)');

// Tagless inner struct: SettlePaymentArgs (136 bytes)
const settleArgsBuf = settleBuf.subarray(4);
fs.writeFileSync(path.join(fixturesDir, 'settle_payment_args.bin'), settleArgsBuf);
console.log('Generated settle_payment_args.bin (136 bytes)');

// ==========================================
// 2. VerifyPolicy (4-byte tag + 40-byte args = 44 bytes)
// ==========================================
const policyBuf = Buffer.alloc(44);
policyBuf.writeUInt32LE(1, 0); // tag = 1 (u32)

const agentIdBuf = getPaddedBuffer('agent-1-id-value-goes-here-32b', 32);
agentIdBuf.copy(policyBuf, 4);

policyBuf.writeBigUInt64LE(5000n, 36);

fs.writeFileSync(path.join(fixturesDir, 'verify_policy.bin'), policyBuf);
console.log('Generated verify_policy.bin (44 bytes)');

// Tagless inner struct: VerifyPolicyArgs (40 bytes)
const policyArgsBuf = policyBuf.subarray(4);
fs.writeFileSync(path.join(fixturesDir, 'verify_policy_args.bin'), policyArgsBuf);
console.log('Generated verify_policy_args.bin (40 bytes)');
