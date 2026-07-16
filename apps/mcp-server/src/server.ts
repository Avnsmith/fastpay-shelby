import crypto from 'crypto';
import {
  verifyPolicy,
  verifySettlement,
  verifyAndSettlePayment,
  createInvoiceHash,
  getInvoiceState,
  verifyReceiptSignature,
  verifyCliAvailable,
  SignatureData,
  isValidPublicKeyHex,
  isValidSignatureHex,
  InvoiceChallenge,
} from '@fastpay/sdk';

// ---------------------------------------------------------------------------
// JSON-RPC types
// ---------------------------------------------------------------------------

export interface JsonRpcRequest {
  jsonrpc: string;
  method: string;
  params?: Record<string, unknown>;
  id?: number | string;
}

export interface JsonRpcResponse {
  jsonrpc: string;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
  id: number | string | null;
}

// ---------------------------------------------------------------------------
// MCP challenge store (for fastpay_prepare_payment → fastpay_call_paid_tool)
// ---------------------------------------------------------------------------

const mcpChallenges = new Map<string, InvoiceChallenge>();

function storeMcpChallenge(challenge: InvoiceChallenge): void {
  mcpChallenges.set(challenge.nonce, challenge);
  const ttl = challenge.expires_at - Date.now() + 60_000;
  const timer = setTimeout(() => mcpChallenges.delete(challenge.nonce), Math.max(ttl, 1000));
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

function lookupMcpChallenge(nonce: string): InvoiceChallenge | undefined {
  return mcpChallenges.get(nonce);
}

// ---------------------------------------------------------------------------
// Dev bypass flag
// ---------------------------------------------------------------------------

function isDevBypassEnabled(): boolean {
  return process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS === 'true';
}

// ---------------------------------------------------------------------------
// MCP result helpers
// ---------------------------------------------------------------------------

function errorResult(id: number | string, error: string, message: string): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    result: {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ error, message }) }],
    },
    id,
  };
}

// ---------------------------------------------------------------------------
// McpServer
// ---------------------------------------------------------------------------

export class McpServer {
  private buffer: string = '';

  constructor() {}

  public handleInput(chunk: string, writeOut: (data: string) => void): void {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const request = JSON.parse(trimmed) as JsonRpcRequest;
        this.processRequest(request)
          .then((response) => {
            writeOut(JSON.stringify(response) + '\n');
          })
          .catch((err) => {
            const errResponse: JsonRpcResponse = {
              jsonrpc: '2.0',
              error: { code: -32603, message: `Internal error: ${err.message || err}` },
              id: request.id !== undefined ? request.id : null,
            };
            writeOut(JSON.stringify(errResponse) + '\n');
          });
      } catch (_err) {
        const errResponse: JsonRpcResponse = {
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error: Invalid JSON received.' },
          id: null,
        };
        writeOut(JSON.stringify(errResponse) + '\n');
      }
    }
  }

  private async processRequest(req: JsonRpcRequest): Promise<JsonRpcResponse> {
    const id = req.id !== undefined ? req.id : null;

    if (req.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' },
        id,
      };
    }

    switch (req.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            serverInfo: { name: 'fastpay-mcp-server', version: '1.0.0' },
          },
          id: id!,
        };

      case 'tools/list':
        return this.toolsList(id!);

      case 'tools/call': {
        const name = req.params?.name as string;
        const args = (req.params?.arguments || {}) as Record<string, unknown>;
        if (!name) {
          return {
            jsonrpc: '2.0',
            error: { code: -32602, message: 'Invalid params: "name" is required.' },
            id: id!,
          };
        }
        return this.handleToolCall(name, args, id!);
      }

      default:
        return {
          jsonrpc: '2.0',
          error: { code: -32601, message: `Method not found: ${req.method}` },
          id: id!,
        };
    }
  }

  private toolsList(id: number | string): JsonRpcResponse {
    return {
      jsonrpc: '2.0',
      result: {
        tools: [
          {
            name: 'fastpay_get_price',
            description: 'Get the pricing details for a specific resource.',
            inputSchema: {
              type: 'object',
              properties: { resource: { type: 'string' } },
              required: ['resource'],
            },
          },
          {
            name: 'fastpay_prepare_payment',
            description: 'Generate a payment challenge/invoice for a resource.',
            inputSchema: {
              type: 'object',
              properties: {
                resource: { type: 'string' },
                agent_id: { type: 'string' },
              },
              required: ['resource', 'agent_id'],
            },
          },
          {
            name: 'fastpay_verify_receipt',
            description: 'Verify a FastPay payment receipt (Ed25519 signature + Thru program).',
            inputSchema: {
              type: 'object',
              properties: {
                receipt: {
                  type: 'object',
                  properties: {
                    nonce: { type: 'string' },
                    transaction_hash: { type: 'string' },
                    signature: { type: 'string' },
                    public_key: { type: 'string' },
                    expires_at: { type: 'number' },
                    amount: { type: 'string' },
                    receiver: { type: 'string' },
                    resource: { type: 'string' },
                    program: { type: 'string' },
                  },
                  required: ['nonce', 'transaction_hash', 'signature'],
                },
              },
              required: ['receipt'],
            },
          },
          {
            name: 'fastpay_call_paid_tool',
            description:
              'Call a paid tool with the resource path, arguments, and required payment receipt.',
            inputSchema: {
              type: 'object',
              properties: {
                resource: { type: 'string' },
                args: { type: 'object' },
                receipt: {
                  type: 'object',
                  properties: {
                    nonce: { type: 'string' },
                    transaction_hash: { type: 'string' },
                    signature: { type: 'string' },
                    public_key: { type: 'string' },
                    expires_at: { type: 'number' },
                    amount: { type: 'string' },
                    receiver: { type: 'string' },
                    resource: { type: 'string' },
                    program: { type: 'string' },
                  },
                  required: ['nonce', 'transaction_hash', 'signature'],
                },
              },
              required: ['resource', 'args'],
            },
          },
        ],
      },
      id,
    };
  }

  private async handleToolCall(
    name: string,
    args: Record<string, unknown>,
    id: number | string,
  ): Promise<JsonRpcResponse> {
    switch (name) {
      case 'fastpay_get_price': {
        const resource = args.resource;
        if (!resource || typeof resource !== 'string') {
          return {
            jsonrpc: '2.0',
            error: { code: -32602, message: 'Invalid params: "resource" must be a string.' },
            id,
          };
        }
        return { jsonrpc: '2.0', result: { price: '1000', asset: 'THRU', resource }, id };
      }

      case 'fastpay_prepare_payment': {
        const resource = args.resource;
        const agent_id = args.agent_id;
        if (!resource || !agent_id) {
          return {
            jsonrpc: '2.0',
            error: {
              code: -32602,
              message: 'Invalid params: "resource" and "agent_id" are required.',
            },
            id,
          };
        }

        const nonce = crypto.randomBytes(16).toString('hex');
        const expiresAt = Date.now() + 5 * 60 * 1000;
        // Use real program ID if configured, else placeholder
        const settlementProgramId =
          process.env.FASTPAY_SETTLEMENT_PROGRAM_ID || 'FASTPAY_SETTLEMENT_PROGRAM_PENDING';

        const challenge: InvoiceChallenge = {
          error: 'payment_required',
          status: 402,
          network: 'thru',
          program: settlementProgramId,
          receiver: 'DEMO_MERCHANT_ACCOUNT',
          amount: '1000',
          asset: 'THRU',
          nonce,
          expires_at: expiresAt,
          resource: String(resource),
        };

        storeMcpChallenge(challenge);

        return {
          jsonrpc: '2.0',
          result: { challenge: { ...challenge, agent_id } },
          id,
        };
      }

      case 'fastpay_verify_receipt': {
        return this.handleVerifyReceipt(args, id);
      }

      case 'fastpay_call_paid_tool': {
        return this.handleCallPaidTool(args, id);
      }

      default:
        return {
          jsonrpc: '2.0',
          error: { code: -32601, message: `Tool not found: ${name}` },
          id,
        };
    }
  }

  private async performMcpVerifyAndSettle(
    receipt: Record<string, unknown>,
    id: number | string,
  ): Promise<JsonRpcResponse> {
    const nonce = String(receipt.nonce);
    const signature = String(receipt.signature);
    const receiver = String(receipt.receiver || 'DEMO_MERCHANT_ACCOUNT');
    const amount = receipt.amount ? Number(receipt.amount) : 1000;
    const timeoutMs = process.env.FASTPAY_CLI_TIMEOUT_MS
      ? parseInt(process.env.FASTPAY_CLI_TIMEOUT_MS, 10)
      : 5000;

    const signatureData = this.buildSignatureData(receipt, nonce);
    if (signatureData instanceof Error) {
      return errorResult(id, 'bad_request', signatureData.message);
    }

    const policyProgramId = process.env.FASTPAY_POLICY_PROGRAM_ID;
    if (!policyProgramId) {
      return errorResult(
        id,
        'thru_runtime_unavailable',
        'Configuration Error: FASTPAY_POLICY_PROGRAM_ID environment variable is missing.',
      );
    }

    const settlementProgramId = process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
    if (!settlementProgramId) {
      return errorResult(
        id,
        'thru_runtime_unavailable',
        'Configuration Error: FASTPAY_SETTLEMENT_PROGRAM_ID environment variable is missing.',
      );
    }

    const agentId = String(receipt.agent_id || receipt.public_key || 'default-agent');
    const maxSpend = receipt.max_spend !== undefined ? Number(receipt.max_spend) : 1000;

    const invoiceHash = createInvoiceHash(nonce, receiver, amount);

    // 2. Retrieve and validate invoice state
    const stateRecord = await getInvoiceState(invoiceHash, nonce);
    if (stateRecord.state === 'settled') {
      return errorResult(id, 'already_settled', 'This invoice has already been settled.');
    }
    if (stateRecord.state === 'settling') {
      return errorResult(id, 'settlement_in_progress', 'This invoice is currently settling.');
    }
    if (stateRecord.state === 'settlement_unknown') {
      return errorResult(id, 'settlement_unknown', 'This invoice settlement status is unknown.');
    }

    // 3. Validate expiration
    if (signatureData && Date.now() > signatureData.invoiceSnapshot.expires_at) {
      return errorResult(id, 'invoice_expired', 'Invoice has expired.');
    }

    // 4. Verify Ed25519 signature
    if (signatureData) {
      const valid = verifyReceiptSignature(
        signatureData.publicKey,
        signatureData.signature,
        signatureData.invoiceSnapshot,
        signatureData.agentId,
      );
      if (!valid) {
        return errorResult(id, 'invalid_signature', 'Receipt signature verification failed.');
      }
    }

    try {
      // 5. Run policy verification without mutating settlement state
      const policyRes = await verifyPolicy(
        policyProgramId,
        agentId,
        maxSpend,
        timeoutMs,
        signatureData ?? undefined,
      );
      if (
        policyRes.status !== 'verified_by_thru_program' &&
        policyRes.status !== 'development_unsigned_receipt_accepted'
      ) {
        if (policyRes.status === 'program_rejected') {
          return errorResult(
            id,
            'program_rejected',
            `Policy program execution reverted with code: ${policyRes.userError}`,
          );
        }
        if (policyRes.status === 'invalid_signature') {
          return errorResult(id, 'invalid_signature', policyRes.message);
        }
        if (policyRes.status === 'invoice_expired') {
          return errorResult(id, 'invoice_expired', policyRes.message);
        }
        if (policyRes.status === 'replay_detected') {
          return errorResult(id, 'already_settled', policyRes.message);
        }
        return errorResult(
          id,
          'thru_runtime_unavailable',
          (policyRes as { message?: string }).message ?? 'Policy verification failed.',
        );
      }

      // 6. Run settlement-program verification without mutating settlement state
      const settleRes = await verifySettlement(
        settlementProgramId,
        nonce,
        receiver,
        amount,
        signature,
        timeoutMs,
        signatureData ?? undefined,
      );
      if (
        settleRes.status !== 'verified_by_thru_program' &&
        settleRes.status !== 'development_unsigned_receipt_accepted'
      ) {
        if (settleRes.status === 'program_rejected') {
          return errorResult(
            id,
            'program_rejected',
            `Settlement program execution reverted with code: ${settleRes.userError}`,
          );
        }
        if (settleRes.status === 'invalid_signature') {
          return errorResult(id, 'invalid_signature', settleRes.message);
        }
        if (settleRes.status === 'invoice_expired') {
          return errorResult(id, 'invoice_expired', settleRes.message);
        }
        if (settleRes.status === 'replay_detected') {
          return errorResult(id, 'already_settled', settleRes.message);
        }
        return errorResult(
          id,
          'thru_runtime_unavailable',
          (settleRes as { message?: string }).message ?? 'Settlement verification failed.',
        );
      }

      // 7-9. Call verifyAndSettlePayment (reserves, submits, returns result)
      const settleFinalRes = await verifyAndSettlePayment(
        settlementProgramId,
        nonce,
        receiver,
        amount,
        signature,
        agentId,
        timeoutMs,
        signatureData ?? undefined,
      );

      if ('invoice_hash' in settleFinalRes) {
        return {
          jsonrpc: '2.0',
          result: {
            status: 'settled',
            receipt: settleFinalRes,
          },
          id,
        };
      } else {
        // Map final VerificationResult
        if (settleFinalRes.status === 'replay_detected') {
          const checkState = await getInvoiceState(invoiceHash, nonce);
          if (checkState.state === 'settled') {
            return errorResult(id, 'already_settled', settleFinalRes.message);
          } else {
            return errorResult(id, 'settlement_in_progress', settleFinalRes.message);
          }
        }
        if (settleFinalRes.status === 'settlement_unknown') {
          return errorResult(id, 'settlement_unknown', settleFinalRes.message);
        }
        if (settleFinalRes.status === 'thru_runtime_unavailable') {
          return errorResult(id, 'thru_runtime_unavailable', settleFinalRes.message);
        }
        return errorResult(
          id,
          'thru_runtime_unavailable',
          (settleFinalRes as { message?: string }).message ?? 'Settlement execution failed.',
        );
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return errorResult(id, 'bad_request', `Verification failed: ${errMsg}`);
    }
  }

  // ---------------------------------------------------------------------------
  // fastpay_verify_receipt
  // ---------------------------------------------------------------------------

  private async handleVerifyReceipt(
    args: Record<string, unknown>,
    id: number | string,
  ): Promise<JsonRpcResponse> {
    const receipt = args.receipt as Record<string, unknown>;
    if (!receipt || typeof receipt !== 'object') {
      return {
        jsonrpc: '2.0',
        error: { code: -32602, message: 'Invalid params: "receipt" object is required.' },
        id,
      };
    }

    if (!receipt.nonce || !receipt.transaction_hash || !receipt.signature) {
      return errorResult(id, 'bad_request', 'Malformed payment receipt: missing required fields.');
    }

    const cliAvailable = await verifyCliAvailable();
    if (!cliAvailable) {
      return errorResult(
        id,
        'thru_runtime_unavailable',
        'Runtime Error: "thru" CLI is not available on system path.',
      );
    }

    return this.performMcpVerifyAndSettle(receipt, id);
  }

  // ---------------------------------------------------------------------------
  // fastpay_call_paid_tool
  // ---------------------------------------------------------------------------

  private async handleCallPaidTool(
    args: Record<string, unknown>,
    id: number | string,
  ): Promise<JsonRpcResponse> {
    const resource = args.resource;
    const receipt = args.receipt as Record<string, unknown> | undefined;

    if (!resource) {
      return {
        jsonrpc: '2.0',
        error: { code: -32602, message: 'Invalid params: "resource" is required.' },
        id,
      };
    }

    // 1. Missing receipt → issue challenge
    if (!receipt) {
      const nonce = crypto.randomBytes(16).toString('hex');
      const expiresAt = Date.now() + 5 * 60 * 1000;
      const settlementProgramId =
        process.env.FASTPAY_SETTLEMENT_PROGRAM_ID || 'FASTPAY_SETTLEMENT_PROGRAM_PENDING';

      const challenge: InvoiceChallenge = {
        error: 'payment_required',
        status: 402,
        network: 'thru',
        program: settlementProgramId,
        receiver: 'DEMO_MERCHANT_ACCOUNT',
        amount: '1000',
        asset: 'THRU',
        nonce,
        expires_at: expiresAt,
        resource: String(resource),
      };

      storeMcpChallenge(challenge);

      return {
        jsonrpc: '2.0',
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: 'payment_required',
                status: 402,
                message: `Payment receipt is missing for resource: ${resource}`,
                challenge,
              }),
            },
          ],
        },
        id,
      };
    }

    // 2. Malformed receipt (missing core fields)
    if (!receipt.nonce || !receipt.transaction_hash || !receipt.signature) {
      return errorResult(id, 'bad_request', 'Malformed payment receipt: missing required fields.');
    }

    const cliAvailable = await verifyCliAvailable();
    if (!cliAvailable) {
      return errorResult(
        id,
        'thru_runtime_unavailable',
        'Runtime Error: "thru" CLI is not available on system path.',
      );
    }

    return this.performMcpVerifyAndSettle(receipt, id);
  }

  // ---------------------------------------------------------------------------
  // Build SignatureData from a receipt object
  // Returns null if dev bypass is enabled and no public_key is present.
  // Returns Error if strict mode and public_key/signature are invalid.
  // ---------------------------------------------------------------------------

  private buildSignatureData(
    receipt: Record<string, unknown>,
    nonce: string,
  ): SignatureData | null | Error {
    const devBypass = isDevBypassEnabled();

    if (!devBypass) {
      // Strict mode: public_key required
      if (!receipt.public_key) {
        return new Error('Missing public_key field in receipt.');
      }
      if (!isValidPublicKeyHex(String(receipt.public_key))) {
        return new Error('Invalid public_key format. Expected 64-char lowercase hex.');
      }
      if (!isValidSignatureHex(String(receipt.signature))) {
        return new Error('Invalid signature format. Expected 128-char lowercase hex.');
      }
    } else if (!receipt.public_key) {
      // Dev bypass + no public_key → pass no signatureData (bridge handles as dev_unsigned)
      return null;
    }

    // public_key is present (strict or bypass with key)
    if (!isValidPublicKeyHex(String(receipt.public_key))) {
      return new Error('Invalid public_key format. Expected 64-char lowercase hex.');
    }
    if (!isValidSignatureHex(String(receipt.signature))) {
      return new Error('Invalid signature format. Expected 128-char lowercase hex.');
    }

    const agentId = String(receipt.agent_id || receipt.public_key);

    // Try challenge store first, fallback to receipt-carried fields
    let invoiceSnapshot = lookupMcpChallenge(nonce);

    if (!invoiceSnapshot) {
      if (
        receipt.expires_at &&
        receipt.amount &&
        receipt.receiver &&
        receipt.resource &&
        receipt.program
      ) {
        invoiceSnapshot = {
          error: 'payment_required',
          status: 402,
          network: 'thru',
          program: String(receipt.program),
          receiver: String(receipt.receiver),
          amount: String(receipt.amount),
          asset: 'THRU',
          nonce,
          expires_at: Number(receipt.expires_at),
          resource: String(receipt.resource),
        };
      } else {
        return new Error(
          'Unknown invoice nonce. Request a new payment challenge via fastpay_prepare_payment.',
        );
      }
    }

    return {
      publicKey: String(receipt.public_key),
      signature: String(receipt.signature),
      agentId,
      invoiceSnapshot,
    };
  }
}
