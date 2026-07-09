import http from 'http';
import { parseInvoice } from './parser.js';
import { serializeReceipt } from './serializer.js';
import { InvoiceChallenge, FastPayReceipt } from './types.js';

function performRequest(
  url: string,
  options: http.RequestOptions,
): Promise<{ statusCode: number; data: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const combinedOptions: http.RequestOptions = {
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: parsedUrl.pathname + parsedUrl.search,
      method: options.method || 'GET',
      headers: { ...options.headers },
    };

    const req = http.request(combinedOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode || 0,
          data,
          headers: res.headers,
        });
      });
    });

    req.on('error', reject);
    req.end();
  });
}

export async function requestWithPay(
  url: string,
  options: http.RequestOptions,
  getReceipt: (challenge: InvoiceChallenge) => Promise<FastPayReceipt>,
): Promise<{ statusCode: number; data: string }> {
  // 1. Make first request
  const firstResult = await performRequest(url, options);

  // 2. Detect 402 Payment Required
  if (firstResult.statusCode === 402) {
    // 3. Parse invoice
    const challenge = parseInvoice(firstResult.data);

    // 4. Invoke callback to get receipt
    const receipt = await getReceipt(challenge);

    // 5. Serialize receipt
    const base64Proof = serializeReceipt(receipt);

    // 6. Retry request with proof header
    const retryHeaders = {
      ...options.headers,
      'X-FastPay-Proof': base64Proof,
    };

    const retryOptions: http.RequestOptions = {
      ...options,
      headers: retryHeaders,
    };

    const retryResult = await performRequest(url, retryOptions);
    return {
      statusCode: retryResult.statusCode,
      data: retryResult.data,
    };
  }

  // If not 402, return the first result directly
  return {
    statusCode: firstResult.statusCode,
    data: firstResult.data,
  };
}
