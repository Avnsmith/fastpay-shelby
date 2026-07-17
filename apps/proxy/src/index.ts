import { createServer } from './server.js';

export { createServer };
export type { InvoiceChallenge, FastPayReceipt } from './server.js';

if (process.argv[1]) {
  const isMain = process.argv[1].endsWith('apps/proxy/dist/src/index.js') || process.argv[1].endsWith('apps/proxy/src/index.ts');
  if (isMain) {
    const port = process.env.FASTPAY_PROXY_PORT || process.env.PORT || 8080;
    const server = createServer();
    server.listen(port, () => {
      console.log(`[FastPay Proxy] Server listening on port ${port}`);
    });
  }
}
