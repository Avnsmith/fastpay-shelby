import { FastPayReceipt } from './types.js';

export function serializeReceipt(receipt: FastPayReceipt): string {
  if (!receipt.nonce || !receipt.transaction_hash || !receipt.signature) {
    throw new Error('Failed to serialize receipt: Missing required receipt fields.');
  }

  const jsonString = JSON.stringify(receipt);
  return Buffer.from(jsonString, 'utf-8').toString('base64');
}
