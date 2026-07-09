import { McpServer } from './server.js';
import { runPreflightChecks } from '@fastpay/sdk';

const server = new McpServer();

runPreflightChecks('FASTPAY_SETTLEMENT_PROGRAM_ID').then((preflight) => {
  if (!preflight.success) {
    console.error('Preflight check failed. Exiting.');
    process.exit(1);
  }

  process.stdin.setEncoding('utf8');

  process.stdin.on('data', (chunk: string) => {
    server.handleInput(chunk, (data: string) => {
      process.stdout.write(data);
    });
  });
});

process.on('SIGINT', () => {
  process.exit(0);
});
