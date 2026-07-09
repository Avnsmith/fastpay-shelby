import http from 'http';
import crypto from 'crypto';
import {
  verifyPolicy,
  verifyCliAvailable,
  isValidPublicKeyHex,
  isValidSignatureHex,
  SignatureData,
} from '@fastpay/sdk';
import type { InvoiceChallenge, FastPayReceipt } from '@fastpay/sdk';

export type { InvoiceChallenge, FastPayReceipt };

/** Default HTTP port, exported for callers that wire up the HTTP server. */
export const DEFAULT_PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 4002;

/**
 * Short-lived challenge store.
 * The Proxy stores each issued InvoiceChallenge by nonce so the bridge can
 * reconstruct the canonical signing payload for verification.
 * Entries are pruned when they expire.
 */
const issuedChallenges = new Map<string, InvoiceChallenge>();

function storeChallenge(challenge: InvoiceChallenge): void {
  issuedChallenges.set(challenge.nonce, challenge);
  // Schedule cleanup after TTL
  const ttl = challenge.expires_at - Date.now() + 60_000; // 60s grace
  const timer = setTimeout(() => issuedChallenges.delete(challenge.nonce), Math.max(ttl, 1000));
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

function lookupChallenge(nonce: string): InvoiceChallenge | undefined {
  return issuedChallenges.get(nonce);
}

/** Helper: write a JSON response */
function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  res.writeHead(statusCode);
  res.end(JSON.stringify(body));
}

export function createServer(): http.Server {
  return http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const path = parsedUrl.pathname;
    const method = req.method;

    // Set JSON headers
    res.setHeader('Content-Type', 'application/json');

    // 1. GET /health
    if (path === '/health' && method === 'GET') {
      res.writeHead(200);
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    // 2. GET /api/resource
    if (path === '/api/resource' && method === 'GET') {
      const proofHeader = req.headers['x-fastpay-proof'];

      // If missing X-FastPay-Proof header → issue invoice challenge
      if (!proofHeader) {
        const nonce = crypto.randomBytes(16).toString('hex');
        const expiresAt = Date.now() + 5 * 60 * 1000; // 5 minutes

        const challenge: InvoiceChallenge = {
          error: 'payment_required',
          status: 402,
          network: 'thru',
          program: 'FASTPAY_SETTLEMENT_PROGRAM_PENDING',
          receiver: 'DEMO_MERCHANT_ACCOUNT',
          amount: '1000',
          asset: 'THRU',
          nonce,
          expires_at: expiresAt,
          resource: '/api/resource',
        };

        storeChallenge(challenge);

        res.writeHead(402);
        res.end(JSON.stringify(challenge));
        return;
      }

      // X-FastPay-Proof header exists → decode and validate
      try {
        const proofString = typeof proofHeader === 'string' ? proofHeader : proofHeader[0];
        const decodedBuffer = Buffer.from(proofString, 'base64');
        const decodedText = decodedBuffer.toString('utf-8');
        const receipt = JSON.parse(decodedText) as FastPayReceipt;

        // Validate basic structure
        if (!receipt || typeof receipt !== 'object') {
          sendJson(res, 400, { error: 'bad_request', message: 'Malformed X-FastPay-Proof: not an object.' });
          return;
        }

        if (!receipt.nonce || !receipt.transaction_hash || !receipt.signature) {
          sendJson(res, 400, { error: 'bad_request', message: 'Malformed X-FastPay-Proof: missing receipt fields.' });
          return;
        }

        // Check runtime config before proceeding
        const policyProgramId = process.env.FASTPAY_POLICY_PROGRAM_ID;
        if (!policyProgramId) {
          sendJson(res, 502, {
            error: 'thru_runtime_unavailable',
            message: 'Configuration Error: FASTPAY_POLICY_PROGRAM_ID environment variable is missing.',
          });
          return;
        }

        const cliAvailable = await verifyCliAvailable();
        if (!cliAvailable) {
          sendJson(res, 502, {
            error: 'thru_runtime_unavailable',
            message: 'Runtime Error: "thru" CLI is not available on system path.',
          });
          return;
        }

        const agentId = receipt.agent_id || receipt.public_key || 'default-agent';
        const maxSpend = receipt.max_spend !== undefined ? Number(receipt.max_spend) : 1000;
        const timeoutMs = process.env.FASTPAY_CLI_TIMEOUT_MS
          ? parseInt(process.env.FASTPAY_CLI_TIMEOUT_MS, 10)
          : 5000;

        // Build signatureData if public_key is present
        let signatureData: SignatureData | undefined;

        const devBypass = process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS === 'true';

        if (!devBypass) {
          // Strict mode: require public_key
          if (!receipt.public_key) {
            sendJson(res, 400, { error: 'bad_request', message: 'Missing public_key field in receipt.' });
            return;
          }
          if (!isValidPublicKeyHex(receipt.public_key)) {
            sendJson(res, 400, { error: 'bad_request', message: 'Invalid public_key format. Expected 64-char lowercase hex.' });
            return;
          }
          if (!isValidSignatureHex(receipt.signature)) {
            sendJson(res, 400, { error: 'bad_request', message: 'Invalid signature format. Expected 128-char lowercase hex.' });
            return;
          }

          // Look up the original invoice challenge for canonical payload reconstruction
          let invoiceSnapshot = lookupChallenge(receipt.nonce);

          // Fallback: reconstruct from receipt-carried fields if challenge store expired
          if (!invoiceSnapshot && receipt.expires_at && receipt.amount && receipt.receiver && receipt.resource && receipt.program) {
            invoiceSnapshot = {
              error: 'payment_required',
              status: 402,
              network: 'thru',
              program: receipt.program,
              receiver: receipt.receiver,
              amount: receipt.amount,
              asset: 'THRU',
              nonce: receipt.nonce,
              expires_at: receipt.expires_at,
              resource: receipt.resource,
            };
          }

          if (!invoiceSnapshot) {
            sendJson(res, 400, { error: 'bad_request', message: 'Unknown invoice nonce. Request a new payment challenge.' });
            return;
          }

          signatureData = {
            publicKey: receipt.public_key,
            signature: receipt.signature,
            agentId,
            invoiceSnapshot,
          };
        }

        const result = await verifyPolicy(policyProgramId, agentId, maxSpend, timeoutMs, signatureData);

        // Map VerificationResult → HTTP response
        switch (result.status) {
          case 'verified_by_thru_program':
            sendJson(res, 200, {
              status: 'verified_by_thru_program',
              data: { resource: '/api/resource', message: 'Verification successful.' },
            });
            break;
          case 'development_unsigned_receipt_accepted':
            sendJson(res, 200, {
              status: 'development_unsigned_receipt_accepted',
              warning: result.warning,
            });
            break;
          case 'program_rejected':
            sendJson(res, 422, {
              error: 'program_rejected',
              message: `Program execution reverted with code: ${result.userError}`,
            });
            break;
          case 'invalid_signature':
            sendJson(res, 401, { error: 'invalid_signature', message: result.message });
            break;
          case 'invoice_expired':
            sendJson(res, 408, { error: 'invoice_expired', message: result.message });
            break;
          case 'replay_detected':
            sendJson(res, 409, { error: 'replay_detected', message: result.message });
            break;
          case 'bad_request':
            sendJson(res, 400, { error: 'bad_request', message: result.message });
            break;
          default:
            sendJson(res, 502, {
              error: 'thru_runtime_unavailable',
              message: (result as { message?: string }).message ?? 'Unknown runtime error.',
            });
        }
      } catch (_error) {
        // Any error during decoding/parsing means malformed proof
        sendJson(res, 400, {
          error: 'bad_request',
          message: 'Malformed X-FastPay-Proof: failed to parse JSON or invalid base64.',
        });
      }
      return;
    }

    // 404 Not Found for other routes
    res.writeHead(404);
    res.end(JSON.stringify({ error: 'not_found', message: 'Endpoint not found.' }));
  });
}



