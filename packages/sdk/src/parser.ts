import { InvoiceChallenge } from './types.js';

export function parseInvoice(raw: string | object): InvoiceChallenge {
  let parsed: Record<string, unknown>;

  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch (_error) {
      throw new Error('Failed to parse invoice: Invalid JSON format.');
    }
  } else if (typeof raw === 'object' && raw !== null) {
    parsed = raw as Record<string, unknown>;
  } else {
    throw new Error('Failed to parse invoice: Input must be a JSON string or object.');
  }

  // Check required fields
  const requiredFields: (keyof InvoiceChallenge)[] = [
    'error',
    'status',
    'network',
    'program',
    'receiver',
    'amount',
    'asset',
    'nonce',
    'expires_at',
    'resource',
  ];

  for (const field of requiredFields) {
    if (parsed[field] === undefined || parsed[field] === null) {
      throw new Error(`Failed to parse invoice: Missing required field "${field}".`);
    }
  }

  // Validate status is 402
  if (parsed.status !== 402) {
    throw new Error(`Failed to parse invoice: Expected status 402, got ${parsed.status}.`);
  }

  // Validate fields types
  if (typeof parsed.error !== 'string' || parsed.error !== 'payment_required') {
    throw new Error('Failed to parse invoice: Field "error" must be "payment_required".');
  }

  if (
    typeof parsed.network !== 'string' ||
    typeof parsed.program !== 'string' ||
    typeof parsed.receiver !== 'string' ||
    typeof parsed.amount !== 'string' ||
    typeof parsed.asset !== 'string' ||
    typeof parsed.nonce !== 'string' ||
    typeof parsed.expires_at !== 'number' ||
    typeof parsed.resource !== 'string'
  ) {
    throw new Error('Failed to parse invoice: Field type mismatch.');
  }

  return parsed as unknown as InvoiceChallenge;
}
