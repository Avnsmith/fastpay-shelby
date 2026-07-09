/**
 * FastPay End-to-End Developer Demo
 *
 * Demonstrates the verified Thru Alphanet integration across all 5 paths:
 *   1. Pre-flight check
 *   2. Proxy missing proof → 402
 *   3. Proxy success → 200 (verified_by_thru_program)
 *   4. Proxy rejection → 422 (program_rejected)
 *   5. Missing config / runtime unavailable → 502
 *   6. MCP paid tool flow via JSON-RPC
 *
 * DISCLAIMER:
 * The settlement program currently does not perform real payment settlement.
 * The Runtime Bridge only invokes the deployed Thru programs and maps their
 * execution results. It does not add cryptographic verification, wallet
 * verification, merchant payout, or production settlement.
 */

import http from 'http';
import { createServer } from '@fastpay/proxy';
import { verifyCliAvailable, generateKeyPair, signReceipt } from '@fastpay/sdk';
import { McpServer } from '@fastpay/mcp-server';

const PROXY_PORT = 4010;
const BASE_URL = `http://localhost:${PROXY_PORT}`;

// ─── ANSI colours ────────────────────────────────────────────────────────────
const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
};

function banner(text: string) {
  const line = '─'.repeat(60);
  console.log(`\n${C.bold}${C.cyan}${line}${C.reset}`);
  console.log(`${C.bold}${C.cyan}  ${text}${C.reset}`);
  console.log(`${C.bold}${C.cyan}${line}${C.reset}`);
}

function ok(msg: string) {
  console.log(`  ${C.green}✓${C.reset} ${msg}`);
}

function warn(msg: string) {
  console.log(`  ${C.yellow}⚠${C.reset} ${msg}`);
}

function fail(msg: string) {
  console.log(`  ${C.red}✗${C.reset} ${msg}`);
}

function info(msg: string) {
  console.log(`  ${C.dim}${msg}${C.reset}`);
}

// ─── HTTP helper ─────────────────────────────────────────────────────────────
function httpRequest(
  url: string,
  options: { headers?: Record<string, string> } = {},
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: options.headers || {} }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.setTimeout(8000, () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
  });
}

function buildProof(fields: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(fields)).toString('base64');
}

// ─── MCP helper ──────────────────────────────────────────────────────────────
interface JsonRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
  id: number;
}

interface JsonRpcResponse {
  jsonrpc: string;
  result?: unknown;
  id: number;
}

async function mcpRequest(server: McpServer, req: JsonRpcRequest): Promise<JsonRpcResponse> {
  return new Promise((resolve) => {
    const json = JSON.stringify(req) + '\n';
    server.handleInput(json, (data: string) => {
      resolve(JSON.parse(data) as JsonRpcResponse);
    });
  });
}

// ─── Main ────────────────────────────────────────────────────────────────────
async function runDemo() {
  console.log(`\n${C.bold}${C.magenta}╔══════════════════════════════════════════════╗`);
  console.log(`║     FastPay  End-to-End Developer Demo      ║`);
  console.log(`╚══════════════════════════════════════════════╝${C.reset}`);

  console.log(`\n${C.yellow}DISCLAIMER:${C.reset}`);
  console.log(
    '  The settlement program currently does not perform real payment settlement.',
  );
  console.log(
    '  The Runtime Bridge only invokes the deployed Thru programs and maps their',
  );
  console.log('  execution results. It does not add cryptographic verification,');
  console.log('  wallet verification, merchant payout, or production settlement.\n');

  // ── STEP 1: Pre-flight ────────────────────────────────────────────────────
  banner('STEP 1 — Pre-flight Check');

  const policyProgramId = process.env.FASTPAY_POLICY_PROGRAM_ID;
  const settlementProgramId = process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
  const timeoutMs = process.env.FASTPAY_CLI_TIMEOUT_MS ?? '5000';

  if (policyProgramId) {
    ok(`FASTPAY_POLICY_PROGRAM_ID    = ${policyProgramId}`);
  } else {
    warn('FASTPAY_POLICY_PROGRAM_ID    not set (502 paths will fire)');
  }

  if (settlementProgramId) {
    ok(`FASTPAY_SETTLEMENT_PROGRAM_ID = ${settlementProgramId}`);
  } else {
    warn('FASTPAY_SETTLEMENT_PROGRAM_ID not set (MCP paths will 502)');
  }

  info(`FASTPAY_CLI_TIMEOUT_MS        = ${timeoutMs}ms`);

  const cliOk = await verifyCliAvailable();
  if (cliOk) {
    ok('"thru" CLI is available on system PATH');
  } else {
    fail('"thru" CLI not found — runtime calls will return thru_runtime_unavailable');
  }

  // ── STEP 2-5: Proxy flows ─────────────────────────────────────────────────
  banner('STEP 2-5 — Starting Proxy Server');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(PROXY_PORT, () => resolve()));
  ok(`Proxy server running on ${BASE_URL}`);

  try {
    // ── STEP 2: Missing proof → 402 ──────────────────────────────────────
    banner('STEP 2 — Missing Proof → 402 Payment Required');
    info('GET /api/resource (no X-FastPay-Proof header)');
    const res402 = await httpRequest(`${BASE_URL}/api/resource`);
    if (res402.statusCode === 402) {
      ok(`HTTP ${res402.statusCode} — 402 Payment Required ✓`);
      const parsed = JSON.parse(res402.body) as { nonce?: string; resource?: string };
      info(`  Nonce:    ${parsed.nonce ?? 'n/a'}`);
      info(`  Resource: ${parsed.resource ?? 'n/a'}`);
    } else {
      fail(`Unexpected status: ${res402.statusCode} — ${res402.body}`);
    }

    // ── STEP 3: Success → 200 ────────────────────────────────────────────
    banner('STEP 3 — Policy Success → 200 verified_by_thru_program');
    if (!policyProgramId) {
      warn('Skipping: FASTPAY_POLICY_PROGRAM_ID not configured');
    } else {
      info('GET /api/resource (initial request to get challenge)');
      const res402 = await httpRequest(`${BASE_URL}/api/resource`);
      if (res402.statusCode !== 402) {
        fail(`Expected 402, got ${res402.statusCode}`);
      } else {
        const challenge = JSON.parse(res402.body);
        const kp = generateKeyPair();
        const agentId = kp.publicKey;
        const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);

        const proof = buildProof({
          nonce: challenge.nonce,
          transaction_hash: 'demo-tx-hash',
          signature: sig,
          public_key: kp.publicKey,
          agent_id: agentId,
          max_spend: 1000,
          expires_at: challenge.expires_at,
          amount: challenge.amount,
          receiver: challenge.receiver,
          resource: challenge.resource,
          program: challenge.program,
        });

        info('GET /api/resource (max_spend: 1000 with valid signature) — expects policy success');
        const res200 = await httpRequest(`${BASE_URL}/api/resource`, {
          headers: { 'X-FastPay-Proof': proof },
        });
        if (res200.statusCode === 200) {
          ok(`HTTP ${res200.statusCode} — 200 verified_by_thru_program ✓`);
          const parsed = JSON.parse(res200.body) as { status?: string };
          info(`  status: ${parsed.status ?? 'n/a'}`);
        } else {
          fail(`Unexpected status: ${res200.statusCode} — ${res200.body}`);
        }
      }
    }

    // ── STEP 4: Rejection → 422 ──────────────────────────────────────────
    banner('STEP 4 — Policy Rejection → 422 program_rejected');
    if (!policyProgramId) {
      warn('Skipping: FASTPAY_POLICY_PROGRAM_ID not configured');
    } else {
      info('GET /api/resource (initial request to get challenge)');
      const res402 = await httpRequest(`${BASE_URL}/api/resource`);
      if (res402.statusCode !== 402) {
        fail(`Expected 402, got ${res402.statusCode}`);
      } else {
        const challenge = JSON.parse(res402.body);
        const kp = generateKeyPair();
        const agentId = kp.publicKey;
        const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);

        const proof = buildProof({
          nonce: challenge.nonce,
          transaction_hash: 'demo-tx-hash',
          signature: sig,
          public_key: kp.publicKey,
          agent_id: agentId,
          max_spend: 0, // triggers ERR_POLICY_LIMIT_EXCEEDED (204)
          expires_at: challenge.expires_at,
          amount: challenge.amount,
          receiver: challenge.receiver,
          resource: challenge.resource,
          program: challenge.program,
        });

        info('GET /api/resource (max_spend: 0 with valid signature) — expects policy revert');
        const res422 = await httpRequest(`${BASE_URL}/api/resource`, {
          headers: { 'X-FastPay-Proof': proof },
        });
        if (res422.statusCode === 422) {
          ok(`HTTP ${res422.statusCode} — 422 program_rejected ✓`);
          const parsed = JSON.parse(res422.body) as { error?: string; message?: string };
          info(`  error:   ${parsed.error ?? 'n/a'}`);
          info(`  message: ${(parsed.message ?? '').slice(0, 120)}`);
        } else {
          fail(`Unexpected status: ${res422.statusCode} — ${res422.body}`);
        }
      }
    }

    // ── STEP 5: Missing config → 502 ─────────────────────────────────────
    banner('STEP 5 — Missing Config → 502 thru_runtime_unavailable');
    const savedId = process.env.FASTPAY_POLICY_PROGRAM_ID;
    delete process.env.FASTPAY_POLICY_PROGRAM_ID;
    const proof = buildProof({
      nonce: 'demo-nonce-noconfig',
      transaction_hash: 'demo-tx-hash',
      signature: 'demo-signature',
    });
    info('GET /api/resource (env var removed) — expects 502');
    const res502 = await httpRequest(`${BASE_URL}/api/resource`, {
      headers: { 'X-FastPay-Proof': proof },
    });
    if (res502.statusCode === 502) {
      ok(`HTTP ${res502.statusCode} — 502 thru_runtime_unavailable ✓`);
      const parsed = JSON.parse(res502.body) as { error?: string; message?: string };
      info(`  error:   ${parsed.error ?? 'n/a'}`);
      info(`  message: ${parsed.message ?? 'n/a'}`);
    } else {
      fail(`Unexpected status: ${res502.statusCode} — ${res502.body}`);
    }
    if (savedId) process.env.FASTPAY_POLICY_PROGRAM_ID = savedId;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ok('Proxy server shut down');
  }

  // ── STEP 6: MCP paid tool flow ────────────────────────────────────────────
  banner('STEP 6 — MCP Server JSON-RPC Paid Tool Flow');

  const mcpServer = new McpServer();

  // 6a. Missing receipt → 402
  info('fastpay_call_paid_tool (no receipt) — expects 402 in result');
  const mcpMissing = await mcpRequest(mcpServer, {
    jsonrpc: '2.0',
    method: 'tools/call',
    params: {
      name: 'fastpay_call_paid_tool',
      arguments: { resource: '/summarize-doc', args: {} },
    },
    id: 1,
  });
  const missing = mcpMissing.result as {
    isError?: boolean;
    content?: Array<{ text: string }>;
    status?: number;
  };
  if (missing?.isError) {
    const missingBody = JSON.parse(missing.content?.[0]?.text ?? '{}') as {
      error?: string;
      status?: number;
    };
    if (missingBody.error === 'payment_required' || missingBody.status === 402) {
      ok('Missing receipt → 402 Payment Required ✓');
    } else {
      info(`  result: ${JSON.stringify(missing).slice(0, 120)}`);
    }
  } else if (missing?.status === 402) {
    ok('Missing receipt → 402 Payment Required ✓');
  } else {
    info(`  result: ${JSON.stringify(mcpMissing.result).slice(0, 120)}`);
  }

  // 6b. Malformed receipt → 400
  info('fastpay_call_paid_tool (malformed receipt) — expects bad_request');
  const mcpMalformed = await mcpRequest(mcpServer, {
    jsonrpc: '2.0',
    method: 'tools/call',
    params: {
      name: 'fastpay_call_paid_tool',
      arguments: {
        resource: '/summarize-doc',
        args: {},
        receipt: { nonce: 'only-nonce' }, // missing signature & transaction_hash
      },
    },
    id: 2,
  });
  const malformedResult = mcpMalformed.result as {
    isError?: boolean;
    content?: Array<{ text: string }>;
  };
  if (malformedResult?.isError) {
    const bodyMalformed = JSON.parse(malformedResult.content?.[0]?.text ?? '{}') as {
      error?: string;
    };
    if (bodyMalformed.error === 'bad_request') {
      ok('Malformed receipt → 400 bad_request ✓');
    } else {
      info(`  result: ${JSON.stringify(malformedResult).slice(0, 120)}`);
    }
  }

  // 6c. Well-formed receipt → program result
  if (!settlementProgramId) {
    warn(
      'Skipping well-formed MCP flow: FASTPAY_SETTLEMENT_PROGRAM_ID not configured',
    );
  } else {
    info('fastpay_call_paid_tool (well-formed receipt) — expects verified_by_thru_program');
    
    // 1. Get real challenge by sending a request without receipt
    const mcpMissing = await mcpRequest(mcpServer, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'fastpay_call_paid_tool',
        arguments: { resource: '/summarize-doc', args: {} },
      },
      id: 10,
    });
    const missing = mcpMissing.result as { content: Array<{ text: string }> };
    const missingBody = JSON.parse(missing.content[0].text);
    const challenge = missingBody.challenge;

    // 2. Generate keypair and sign challenge
    const kp = generateKeyPair();
    const agentId = kp.publicKey;
    const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);

    // 3. Resend request with valid signed receipt
    const mcpWellFormed = await mcpRequest(mcpServer, {
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'fastpay_call_paid_tool',
        arguments: {
          resource: '/summarize-doc',
          args: {},
          receipt: {
            nonce: challenge.nonce,
            transaction_hash: 'demo-tx-hash',
            signature: sig,
            public_key: kp.publicKey,
            agent_id: agentId,
            expires_at: challenge.expires_at,
            amount: challenge.amount,
            receiver: challenge.receiver,
            resource: challenge.resource,
            program: challenge.program,
          },
        },
      },
      id: 11,
    });

    const wfResult = mcpWellFormed.result as {
      status?: string;
      isError?: boolean;
      content?: Array<{ text: string }>;
    };
    if (wfResult?.status === 'verified_by_thru_program') {
      ok('Well-formed receipt → verified_by_thru_program ✓');
    } else if (wfResult?.isError) {
      const wfBody = JSON.parse(wfResult.content?.[0]?.text ?? '{}') as {
        error?: string;
        message?: string;
      };
      fail(`Unexpected MCP error: ${wfBody.error} — ${wfBody.message}`);
    } else {
      info(`  result: ${JSON.stringify(wfResult).slice(0, 120)}`);
    }
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  banner('Demo Complete');
  console.log(`${C.green}${C.bold}  All demo flows executed.${C.reset}\n`);
  console.log(`${C.yellow}  REMINDER:${C.reset}`);
  console.log(
    '  The settlement program currently does not perform real payment settlement.',
  );
  console.log(
    '  The Runtime Bridge only invokes the deployed Thru programs and maps their',
  );
  console.log(
    '  execution results. It does not add cryptographic verification, wallet',
  );
  console.log('  verification, merchant payout, or production settlement.\n');
}

runDemo().catch((err: unknown) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
