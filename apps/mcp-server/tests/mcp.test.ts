import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert';
import { McpServer, JsonRpcResponse, JsonRpcRequest } from '../src/server.js';
import { generateKeyPair, signReceipt, createInvoiceHash, saveInvoiceState } from '@fastpay/sdk';
import type { InvoiceChallenge } from '@fastpay/sdk';
import { _resetNonceStore } from '@fastpay/sdk';

function executeRequest(server: McpServer, request: JsonRpcRequest): Promise<JsonRpcResponse> {
  return new Promise((resolve) => {
    server.handleInput(JSON.stringify(request) + '\n', (data: string) => {
      resolve(JSON.parse(data.trim()) as JsonRpcResponse);
    });
  });
}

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

function buildSignedReceipt(
  challenge: InvoiceChallenge,
  kp: { publicKey: string; privateKey: string },
  overrides: Record<string, unknown> = {},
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
    ...overrides,
  };
}

describe('FastPay MCP Server Tests', () => {

  beforeEach(() => {
    _resetNonceStore();
    delete process.env.FASTPAY_ALLOW_UNSIGNED_DEV_RECEIPTS;
    delete process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE;
    delete process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT;
    process.env.FASTPAY_POLICY_PROGRAM_ID = 'tafmJsPj7vzTzUONLzJsPOzSw1-dXUIp56qOPNm4JuPxiM';
    process.env.FASTPAY_SETTLEMENT_PROGRAM_ID = 'taYOO1zB0496tzU5rdoyc_94ESSa07lFFQ6CZRu7DHpwMs';
  });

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

  test('1. Missing receipt returns payment required', async () => {
    const server = new McpServer();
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
  });

  test('2. Malformed receipt returns bad request', async () => {
    const server = new McpServer();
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

  test('3. Invalid signature prevents settlement', async () => {
    const server = new McpServer();
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp, { signature: 'f'.repeat(128) });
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

  test('4. Policy rejection prevents settlement', async () => {
    const server = new McpServer();
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp, {}, 0); // max_spend = 0 triggers policy reject
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 12,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'program_rejected');
  });

  test('5. Settlement success returns receipt', async () => {
    const server = new McpServer();
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);
    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 10,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { status: string; receipt: Record<string, unknown> };
    assert.strictEqual(result.status, 'settled');
    assert.ok(result.receipt);
    assert.strictEqual(result.receipt.status, 'settled');
  });

  test('6. Repeated invoice returns already settled', async () => {
    const server = new McpServer();
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);

    const req1: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 13,
    };
    const res1 = await executeRequest(server, req1);
    const result1 = res1.result as { status: string };
    assert.strictEqual(result1.status, 'settled');

    const req2: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 14,
    };
    const res2 = await executeRequest(server, req2);
    const result2 = res2.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result2.isError, true);
    const body = JSON.parse(result2.content[0].text);
    assert.strictEqual(body.error, 'already_settled');
  });

  test('7. Concurrent request returns settlement in progress', async () => {
    const server = new McpServer();
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);

    const hash = createInvoiceHash(challenge.nonce, challenge.receiver, challenge.amount);
    saveInvoiceState(hash, {
      invoice_hash: hash,
      state: 'settling',
      reserved_at: Date.now(),
      reservation_expires_at: Date.now() + 10000,
      updated_at: Date.now()
    });

    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 15,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'settlement_in_progress');
  });

  test('8. Ambiguous settlement returns settlement unknown', async () => {
    const server = new McpServer();
    process.env.FASTPAY_TEST_SIMULATE_TRANSFER_TIMEOUT = 'true';
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);

    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 16,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'settlement_unknown');
  });

  test('9. Runtime failure is mapped correctly', async () => {
    const server = new McpServer();
    process.env.FASTPAY_TEST_SIMULATE_PRE_SUBMIT_FAILURE = 'true';
    const kp = generateKeyPair();
    const challenge = await prepareChallenge(server);
    const receipt = buildSignedReceipt(challenge, kp);

    const req: JsonRpcRequest = {
      jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'fastpay_call_paid_tool', arguments: { resource: '/summarize-doc', args: {}, receipt } },
      id: 17,
    };
    const res = await executeRequest(server, req);
    const result = res.result as { isError: boolean; content: Array<{ text: string }> };
    assert.strictEqual(result.isError, true);
    const body = JSON.parse(result.content[0].text);
    assert.strictEqual(body.error, 'thru_runtime_unavailable');
  });
});
