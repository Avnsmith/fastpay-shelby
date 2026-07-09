import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert';
import { McpServer, JsonRpcResponse, JsonRpcRequest } from '../src/server.js';
import { generateKeyPair, signReceipt, _resetNonceStore } from '@fastpay/sdk';
import type { InvoiceChallenge } from '@fastpay/sdk';

function executeRequest(server: McpServer, request: JsonRpcRequest): Promise<JsonRpcResponse> {
  return new Promise((resolve) => {
    server.handleInput(JSON.stringify(request) + '\n', (data: string) => {
      resolve(JSON.parse(data.trim()) as JsonRpcResponse);
    });
  });
}

/** Issue a challenge via fastpay_prepare_payment and return it. */
async function prepareChallenge(server: McpServer, resource = '/summarize-doc', agentId = 'agent-1'): Promise<InvoiceChallenge> {
  const req: JsonRpcRequest = {
    jsonrpc: '2.0',
    method: 'tools/call',
    params: { name: 'fastpay_prepare_payment', arguments: { resource, agent_id: agentId } },
    id: 99,
  };
  const res = await executeRequest(server, req);
  const result = res.result as { challenge: InvoiceChallenge };
  return result.challenge;
}

/** Build a signed receipt for a given challenge and keypair. */
function buildSignedReceipt(
  challenge: InvoiceChallenge,
  kp: { publicKey: string; privateKey: string },
  maxSpend = 1000,
): Record<string, unknown> {
  const agentId = kp.publicKey;
  const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);
  return {
    nonce: challenge.nonce,
    transaction_hash: 'dev-tx-hash',
    signature: sig,
    public_key: kp.publicKey,
    agent_id: agentId,
    max_spend: maxSpend,
    expires_at: challenge.expires_at,
    amount: challenge.amount,
    receiver: challenge.receiver,
    resource: challenge.resource,
    program: challenge.program,
  };
}

describe('FastPay MCP Server Tests', () => {

  beforeEach(() => {
    _resetNonceStore();
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
  });

  // --------------------------------------------------------------------------
  // Protocol tests (unchanged)
  // --------------------------------------------------------------------------

  test('initialize returns protocol capabilities and info', async () => {
    const server = new McpServer();
    const req: JsonRpcRequest = { jsonrpc: '2.0', method: 'initialize', id: 1 };
    const res = await executeRequest(server, req);
    assert.strictEqual(res.id, 1);
    assert.ok(res.result);
    const result = res.result as { serverInfo: { name: string } };
    assert.strictEqual(result.serverInfo.name, 'fastpay-mcp-server');
  });

  test('tools/list returns fastpay tools', async () => {
    const server = new McpServer();
    const req: JsonRpcRequest = { jsonrpc: '2.0', method: 'tools/list', id: 2 };
    const res = await executeRequest(server, req);
    assert.strictEqual(res.id, 2);
    const result = res.result as { tools: Array<{ name: string }> };
    const names = result.tools.map((t) => t.name);
    assert.ok(names.includes('fastpay_get_price'));
    assert.ok(names.includes('fastpay_prepare_payment'));
    assert.ok(names.includes('fastpay_verify_receipt'));
    assert.ok(names.includes('fastpay_call_paid_tool'));
  });

  test('tools/call fastpay_get_price returns cost details', async () => {
    const server = new McpServer();
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_get_price', arguments: { resource: '/summarize-doc' } },
      id: 3,
    };
    const res = await executeRequest(server, req);
    assert.strictEqual(res.id, 3);
    assert.deepStrictEqual(res.result, { price: '1000', asset: 'THRU', resource: '/summarize-doc' });
  });

  test('tools/call fastpay_prepare_payment yields nonced challenge', async () => {
    const server = new McpServer();
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_prepare_payment', arguments: { resource: '/summarize-doc', agent_id: 'agent-1' } },
      id: 4,
    };
    const res = await executeRequest(server, req);
    assert.strictEqual(res.id, 4);
    const result = res.result as { challenge: Record<string, unknown> };
    assert.ok(result.challenge);
    const challenge = result.challenge;
    assert.strictEqual(challenge.error, 'payment_required');
    assert.strictEqual(challenge.status, 402);
    assert.strictEqual(challenge.asset, 'THRU');
    assert.strictEqual(challenge.amount, '1000');
    assert.strictEqual(challenge.resource, '/summarize-doc');
    assert.strictEqual(challenge.agent_id, 'agent-1');
    assert.strictEqual(typeof challenge.nonce, 'string');
    assert.strictEqual((challenge.nonce as string).length, 32);
  });

  // --------------------------------------------------------------------------
  // fastpay_verify_receipt — v0.2 strict mode
  // --------------------------------------------------------------------------

  test('fastpay_verify_receipt returns thru_runtime_unavailable when unconfigured', async () => {
    const server = new McpServer();
    delete process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: {
        name: 'fastpay_verify_receipt',
        arguments: { receipt: { nonce: 'n1', transaction_hash: 'tx1', signature: 'sig1' } },
      },
      id: 5,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'thru_runtime_unavailable');
  });

  test('fastpay_verify_receipt with valid signed receipt returns verified_by_thru_program', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_verify_receipt', arguments: { receipt } },
      id: 6,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { status: string };
    assert.strictEqual(result.status, 'verified_by_thru_program');
  });

  test('fastpay_verify_receipt with missing core fields returns bad_request', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: {
        name: 'fastpay_verify_receipt',
        arguments: { receipt: { nonce: 'n1' } }, // missing signature & tx_hash
      },
      id: 7,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'bad_request');
  });

  // --------------------------------------------------------------------------
  // fastpay_call_paid_tool — v0.2 strict mode
  // --------------------------------------------------------------------------

  test('fastpay_call_paid_tool missing receipt returns payment_required challenge', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {} } },
      id: 8,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'payment_required');
    assert.strictEqual(body.status, 402);
    assert.ok(body.challenge);
  });

  test('fastpay_call_paid_tool malformed receipt (missing core fields) returns bad_request', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: {
        name: 'fastpay_call_paid_tool',
        arguments: { resource: '/summarize-doc', args: {}, receipt: { nonce: 'n1' } },
      },
      id: 9,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'bad_request');
  });

  test('fastpay_call_paid_tool with valid signed receipt returns verified_by_thru_program', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 10,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { status: string };
    assert.strictEqual(result.status, 'verified_by_thru_program');
  });

  test('fastpay_call_paid_tool with invalid signature returns invalid_signature error', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);
    // Replace signature with all-zeros (valid hex format, but wrong signature)
    (receipt as Record<string, unknown>).signature = '0'.repeat(128);
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 11,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'invalid_signature');
  });

  test('fastpay_call_paid_tool missing public_key in strict mode returns bad_request', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    const receipt = {
      nonce: 'some-nonce',
      transaction_hash: 'tx1',
      signature: 'a'.repeat(128),
      // no public_key
    };
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 12,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'bad_request');
    assert.ok(body.message.toLowerCase().includes('public_key'));
  });

  test('fastpay_call_paid_tool with dev bypass returns development_unsigned_receipt_accepted, not verified_by_thru_program', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
    const receipt = {
      nonce: 'dev-bypass-nonce',
      transaction_hash: 'dev-tx',
      signature: 'development-only-unsigned-signature',
      max_spend: 1000,
      // no public_key
    };
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 13,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { status: string; warning: string };
    assert.strictEqual(result.status, 'development_unsigned_receipt_accepted');
    assert.notStrictEqual(result.status, 'verified_by_thru_program');
    assert.ok(typeof result.warning === 'string');
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
  });

  test('fastpay_call_paid_tool returns thru_runtime_unavailable on timeout (dev bypass)', async () => {
    const server = new McpServer();
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
    process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS = 'true';
    process.env.FASTPAY_CLI_TIMEOUT_MS = '1';
    const receipt = {
      nonce: 'timeout-nonce',
      transaction_hash: 'tx1',
      signature: 'dev-sig',
    };
    try {
      const req: JsonRpcRequest = {
        jsonrpc: '2.0', method: 'tools/call',
        params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
        id: 14,
      };
      const res = await executeRequest(server, req);
      const result = res.result as { isError: boolean; content: Array<{ text: string }> };
      assert.strictEqual(result.isError, true);
      const body = JSON.parse(result.content[0].text);
      assert.strictEqual(body.error, 'thru_runtime_unavailable');
      assert.ok(body.message.includes('timed out') || body.message.includes('ETIMEDOUT'));
    } finally {
      delete process.env.FASTPAY_CLI_TIMEOUT_MS;
      delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
    }
  });
});
