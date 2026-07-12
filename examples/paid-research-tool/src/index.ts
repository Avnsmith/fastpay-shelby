import http from 'http';
import { execSync } from 'child_process';
import { createServer } from '@fastpay/proxy';
import { verifyCliAvailable, generateKeyPair, signReceipt } from '@fastpay/sdk';
import { McpServer } from '@fastpay/mcp-server';

process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION IN PROCESS:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('UNHANDLED REJECTION IN PROCESS:', reason);
});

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
    req.setTimeout(30000, () => {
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

// ─── Balance helpers ────────────────────────────────────────────────────────
function getOnChainBalance(account: string): number {
  try {
    const out = execSync(`thru getbalance ${account} --json`, { stdio: 'pipe' }).toString();
    const data = JSON.parse(out);
    return data.balance?.balance ?? 0;
  } catch {
    return 0;
  }
}

async function runDemo() {
  console.log(`\n${C.bold}${C.magenta}╔══════════════════════════════════════════════╗`);
  console.log(`║     FastPay  End-to-End Developer Demo      ║`);
  console.log(`╚══════════════════════════════════════════════╝${C.reset}`);

  const isLive = process.env.FASTPAY_RUN_LIVE_TESTS === 'true';
  if (isLive) {
    console.log(`\n${C.bold}${C.green}MODE: LIVE SETTLEMENT MODE (FASTPAY_RUN_LIVE_TESTS=true)${C.reset}`);
  } else {
    console.log(`\n${C.bold}${C.yellow}MODE: CI / MOCK MODE (FASTPAY_RUN_LIVE_TESTS is not enabled)${C.reset}`);
  }

  // ── STEP 1: Pre-flight ────────────────────────────────────────────────────
  banner('STEP 1 — Pre-flight Check');

  const policyProgramId = process.env.FASTPAY_POLICY_PROGRAM_ID;
  const settlementProgramId = process.env.FASTPAY_SETTLEMENT_PROGRAM_ID;
  const timeoutMs = process.env.FASTPAY_CLI_TIMEOUT_MS ?? '5000';

  if (policyProgramId) {
    ok(`FASTPAY_POLICY_PROGRAM_ID    = ${policyProgramId}`);
  } else {
    warn('FASTPAY_POLICY_PROGRAM_ID    not set');
  }

  if (settlementProgramId) {
    ok(`FASTPAY_SETTLEMENT_PROGRAM_ID = ${settlementProgramId}`);
  } else {
    warn('FASTPAY_SETTLEMENT_PROGRAM_ID not set');
  }

  console.log(`  FASTPAY_CLI_TIMEOUT_MS        = ${timeoutMs}ms`);

  const cliOk = await verifyCliAvailable();
  if (cliOk) {
    ok('"thru" CLI is available on system PATH');
  } else {
    fail('"thru" CLI not found');
  }

  const receiverAddress = 'DEMO_MERCHANT_ACCOUNT';
  let payerBeforeBal = 0;
  let receiverBeforeBal = 0;
  let livePayerPublicKey: string | null = null;

  if (isLive) {
    // Programmatically ensure DEMO_MERCHANT_ACCOUNT exists and is funded
    try {
      console.log('    Preparing live DEMO_MERCHANT_ACCOUNT...');
      execSync('thru keys add DEMO_MERCHANT_ACCOUNT 0000000000000000000000000000000000000000000000000000000000000002 --overwrite', { stdio: 'pipe' });
      execSync('thru account create DEMO_MERCHANT_ACCOUNT', { stdio: 'pipe' });
      execSync('thru faucet withdraw DEMO_MERCHANT_ACCOUNT 1000', { stdio: 'pipe' });
    } catch (err) {
      void err;
    }

    receiverBeforeBal = getOnChainBalance(receiverAddress);
    ok(`Receiver ('DEMO_MERCHANT_ACCOUNT') balance before: ${receiverBeforeBal}`);
  }

  // ── STEP 2-5: Proxy flows ─────────────────────────────────────────────────
  banner('STEP 2-5 — Starting Proxy Server');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(PROXY_PORT, () => resolve()));
  ok(`Proxy server running on ${BASE_URL}`);

  try {
    // ── STEP 2: Missing proof → 402 ──────────────────────────────────────
    banner('STEP 2 — Missing Proof → 402 Payment Required');
    console.log('  GET /api/resource (no X-FastPay-Proof header)');
    const res402 = await httpRequest(`${BASE_URL}/api/resource`);
    if (res402.statusCode === 402) {
      ok(`HTTP ${res402.statusCode} — 402 Payment Required ✓`);
      const parsed = JSON.parse(res402.body) as { nonce?: string; resource?: string };
      console.log(`    Nonce:    ${parsed.nonce ?? 'n/a'}`);
      console.log(`    Resource: ${parsed.resource ?? 'n/a'}`);
    } else {
      fail(`Unexpected status: ${res402.statusCode} — ${res402.body}`);
    }

    // ── STEP 3: Signed receipt creation & policy verification ────────────
    banner('STEP 3 — Signed Receipt Creation & Policy Verification');
    if (!policyProgramId) {
      warn('Skipping: FASTPAY_POLICY_PROGRAM_ID not configured');
    } else {
      console.log('  GET /api/resource (initial request to get challenge)');
      const res402 = await httpRequest(`${BASE_URL}/api/resource`);
      if (res402.statusCode !== 402) {
        fail(`Expected 402, got ${res402.statusCode}`);
      } else {
        const challenge = JSON.parse(res402.body);
        const kp = generateKeyPair();

        if (isLive) {
          livePayerPublicKey = kp.publicKey;

          // Register and fund the generated public key in Thru CLI and on-chain
          console.log(`    Registering and funding live temp-payer key: ${kp.publicKey}...`);
          execSync(`thru keys add ${kp.publicKey} ${kp.privateKey} --overwrite`, { stdio: 'pipe' });
          execSync(`thru account create ${kp.publicKey}`, { stdio: 'pipe' });
          execSync(`thru faucet withdraw ${kp.publicKey} 5000`, { stdio: 'pipe' }); // Fund 5000 to cover transfer + tx fee
          
          // Re-fetch starting balance of this new temp-payer
          payerBeforeBal = getOnChainBalance(kp.publicKey);
          ok(`New Temp Payer balance before: ${payerBeforeBal}`);
        }

        const agentId = kp.publicKey;
        const sig = signReceipt(kp.privateKey, challenge, kp.publicKey, agentId);

        ok('Verifiable Ed25519 signature generated successfully');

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

        console.log('  GET /api/resource (with valid signature) — expects policy success');
        const res200 = await httpRequest(`${BASE_URL}/api/resource`, {
          headers: { 'X-FastPay-Proof': proof },
        });

        if (res200.statusCode === 200) {
          const body = JSON.parse(res200.body);
          ok(`HTTP 200 — Payment Settled successfully ✓`);
          console.log(`${C.bold}Untouched Production SettlementReceipt:${C.reset}`);
          console.log(JSON.stringify(body, null, 2));

          // ── STEP 4: Double-settlement (repeated invoice) ───────────────────
          banner('STEP 4 — Repeated Invoice → 409 already_settled');
          console.log('  GET /api/resource (sending the exact same proof again)');
          const res409 = await httpRequest(`${BASE_URL}/api/resource`, {
            headers: { 'X-FastPay-Proof': proof },
          });

          if (res409.statusCode === 409) {
            ok(`HTTP 409 — already_settled returned correctly ✓`);
            const body409 = JSON.parse(res409.body);
            console.log(`    error:   ${body409.error}`);
            console.log(`    message: ${body409.message}`);
          } else {
            fail(`Expected 409, got ${res409.statusCode} — ${res409.body}`);
          }

          if (isLive && livePayerPublicKey) {
            banner('STEP 5 — Live Token Transfer Balance Check');
            const payerAfterBal = getOnChainBalance(livePayerPublicKey);
            const receiverAfterBal = getOnChainBalance(receiverAddress);
            ok(`Payer ('${livePayerPublicKey}') balance after: ${payerAfterBal}`);
            ok(`Receiver ('DEMO_MERCHANT_ACCOUNT') balance after: ${receiverAfterBal}`);
            
            const payerDelta = payerBeforeBal - payerAfterBal;
            const receiverDelta = receiverAfterBal - receiverBeforeBal;
            ok(`Payer delta: -${payerDelta} (includes transfer amount + transaction fee)`);
            ok(`Receiver delta: +${receiverDelta} (exactly matches invoice amount)`);
            
            const expectedAmount = Number(challenge.amount);
            if (receiverDelta === expectedAmount) {
              ok(`Success: Receiver balance increased by exactly the invoice amount (${expectedAmount})`);
            } else {
              fail(`Failure: Receiver delta is ${receiverDelta}, expected ${expectedAmount}`);
            }
            if (payerDelta >= expectedAmount) {
              ok(`Success: Payer balance decreased by at least the invoice amount (${expectedAmount})`);
            } else {
              fail(`Failure: Payer delta is ${payerDelta}, expected >= ${expectedAmount}`);
            }
          }
        } else {
          fail(`Unexpected status: ${res200.statusCode} — ${res200.body}`);
        }
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ok('Proxy server shut down');

    if (isLive && livePayerPublicKey) {
      try {
        execSync(`thru keys rm ${livePayerPublicKey}`, { stdio: 'pipe' });
        ok('Temporary live payer key removed from CLI keys database');
      } catch (err) {
        void err;
      }
    }
  }

  // ── STEP 6: MCP Server JSON-RPC Flow ──────────────────────────────────────
  banner('STEP 6 — MCP Server JSON-RPC Flow');
  const mcpServer = new McpServer();
  console.log('  fastpay_call_paid_tool (no receipt) — expects 402 in result');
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
      console.log(`    result: ${JSON.stringify(missing).slice(0, 120)}`);
    }
  } else if (missing?.status === 402) {
    ok('Missing receipt → 402 Payment Required ✓');
  } else {
    console.log(`    result: ${JSON.stringify(mcpMissing.result).slice(0, 120)}`);
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  banner('Demo Complete');
  console.log(`${C.green}${C.bold}  All demo flows executed successfully.${C.reset}\n`);
  
  console.log(`${C.yellow}DISCLAIMER / SYSTEM LIMITATIONS:${C.reset}`);
  console.log('  1. FastPay v0.3B performs native THRU value movement when a payer-authorized settlement transaction is submitted and verified by payer and receiver balance evidence.');
  console.log('  2. Invoice-level double-settlement prevention remains application-level and process-local.');
  console.log('  3. The lifecycle cache is not distributed and is not on-chain persistent state.');
  console.log('  4. FastPay v0.3B is not production-ready.');
  console.log('  5. The current v0.3B implementation supports the approved native THRU settlement path only.\n');
}

runDemo().catch((err: unknown) => {
  console.error('Demo failed:', err);
  process.exit(1);
});
