import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { openWallet, WalletError } from './wallet.js';

const MAX_BODY_BYTES = 4096;

function sendJSON(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function invalidBody() {
  return new WalletError(400, 'invalid_json', 'Send a JSON object.');
}

async function readJSON(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      request.resume();
      throw new WalletError(413, 'body_too_large', 'The request body exceeds 4096 bytes.');
    }
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'), (key, value, context) => {
      // Validate the original number spelling before rounding can turn a fraction into an integer.
      if (key === 'amountPaise' && typeof value === 'number' && !/^[0-9]+$/.test(context.source)) {
        return null;
      }
      return value;
    });
  } catch {
    throw invalidBody();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalidBody();
  return body;
}

function accountId(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new WalletError(400, 'invalid_account_id', 'Account IDs must be non-empty strings.');
  }
  return value;
}

export function createWalletServer(filename) {
  const wallet = openWallet(filename);
  const server = createServer(async (request, response) => {
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      const account = /^\/accounts\/([^/]+)$/.exec(path);
      const deposit = /^\/accounts\/([^/]+)\/deposits$/.exec(path);

      if (request.method === 'POST' && path === '/accounts') {
        const created = wallet.createAccount();
        sendJSON(response, 201, created, { Location: `/accounts/${created.id}` });
      } else if (request.method === 'GET' && account) {
        sendJSON(response, 200, wallet.getAccount(account[1]));
      } else if (request.method === 'POST' && deposit) {
        const { amountPaise } = await readJSON(request);
        sendJSON(response, 200, wallet.deposit(deposit[1], amountPaise));
      } else if (request.method === 'POST' && path === '/transfers') {
        const { fromAccountId, toAccountId, amountPaise } = await readJSON(request);
        const result = wallet.transfer(accountId(fromAccountId), accountId(toAccountId), amountPaise);
        sendJSON(response, 200, result);
      } else {
        throw new WalletError(404, 'route_not_found', 'Route does not exist.');
      }
    } catch (error) {
      if (error instanceof WalletError) {
        sendJSON(response, error.status, { error: { code: error.code, message: error.message } });
      } else {
        console.error(error);
        sendJSON(response, 500, { error: { code: 'internal_error', message: 'Unexpected server error.' } });
      }
    }
  });
  server.once('close', () => wallet.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 3000);
  const server = createWalletServer(process.env.WALLET_DB ?? 'wallet.sqlite');
  server.listen(port, '127.0.0.1', () => {
    console.log(`Wallet service listening on http://127.0.0.1:${server.address().port}`);
  });
}
