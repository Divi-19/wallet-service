import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWalletServer } from './server.js';

async function startWallet(t, filename = ':memory:') {
  const server = createWalletServer(filename);
  t.after(async () => {
    if (server.listening) await stopWallet(server);
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const baseURL = `http://127.0.0.1:${server.address().port}`;

  return {
    async call(method, path, body) {
      const response = await fetch(baseURL + path, {
        method,
        ...(body === undefined ? {} : {
          headers: { 'Content-Type': 'application/json' },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    async close() {
      if (server.listening) await stopWallet(server);
    },
  };
}

async function stopWallet(server) {
  const closed = once(server, 'close');
  server.close();
  await closed;
}

async function fundedAccounts(api) {
  const from = await api.call('POST', '/accounts');
  const to = await api.call('POST', '/accounts');
  assert.equal(from.status, 201);
  assert.equal(to.status, 201);
  assert.equal(from.body.balancePaise, 0);
  assert.equal(to.body.balancePaise, 0);
  const fromAccountId = from.body.id;
  const toAccountId = to.body.id;
  const deposit = await api.call('POST', `/accounts/${fromAccountId}/deposits`, { amountPaise: 100 });
  assert.deepEqual(deposit, { status: 200, body: { id: fromAccountId, balancePaise: 100 } });
  return { fromAccountId, toAccountId };
}

async function readBalance(api, id) {
  const result = await api.call('GET', `/accounts/${id}`);
  assert.equal(result.status, 200);
  assert.equal(result.body.id, id);
  return result.body.balancePaise;
}

test('a transfer debits the source and credits the destination', async (t) => {
  const api = await startWallet(t);
  const accounts = await fundedAccounts(api);
  const result = await api.call('POST', '/transfers', { ...accounts, amountPaise: 40 });
  assert.deepEqual(result, {
    status: 200,
    body: {
      from: { id: accounts.fromAccountId, balancePaise: 60 },
      to: { id: accounts.toAccountId, balancePaise: 40 },
    },
  });
  assert.equal(await readBalance(api, accounts.fromAccountId), 60);
  assert.equal(await readBalance(api, accounts.toAccountId), 40);
});

test('an overdraft is refused and both balances stay the same', async (t) => {
  const api = await startWallet(t);
  const accounts = await fundedAccounts(api);
  const result = await api.call('POST', '/transfers', { ...accounts, amountPaise: 101 });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.code, 'insufficient_funds');
  assert.equal(await readBalance(api, accounts.fromAccountId), 100);
  assert.equal(await readBalance(api, accounts.toAccountId), 0);
});

test('concurrent transfer requests cannot overspend or change the combined balance', async (t) => {
  const api = await startWallet(t);
  const accounts = await fundedAccounts(api);
  const results = await Promise.all(Array.from({ length: 8 }, () =>
    api.call('POST', '/transfers', { ...accounts, amountPaise: 40 }),
  ));
  assert.equal(results.filter(({ status }) => status === 200).length, 2);
  const refused = results.filter(({ status }) => status === 409);
  assert.equal(refused.length, 6);
  assert.ok(refused.every(({ body }) => body.error.code === 'insufficient_funds'));
  const from = await readBalance(api, accounts.fromAccountId);
  const to = await readBalance(api, accounts.toAccountId);
  assert.equal(from, 20);
  assert.equal(to, 80);
  assert.equal(from + to, 100);
});

test('a fractional JSON value that rounds to an integer is refused', async (t) => {
  const api = await startWallet(t);
  const { fromAccountId } = await fundedAccounts(api);
  const result = await api.call('POST', `/accounts/${fromAccountId}/deposits`, '{"amountPaise":1.0000000000000001}');
  assert.equal(result.status, 400);
  assert.equal(result.body.error.code, 'invalid_amount');
  assert.equal(await readBalance(api, fromAccountId), 100);
});

test('committed balances survive closing and reopening the database', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'wallet-service-'));
  const filename = join(directory, 'wallet.sqlite');
  let api;
  try {
    api = await startWallet(t, filename);
    const accounts = await fundedAccounts(api);
    assert.equal((await api.call('POST', '/transfers', { ...accounts, amountPaise: 25 })).status, 200);
    await api.close();
    api = await startWallet(t, filename);
    assert.equal(await readBalance(api, accounts.fromAccountId), 75);
    assert.equal(await readBalance(api, accounts.toAccountId), 25);
  } finally {
    if (api) await api.close();
    await rm(directory, { recursive: true, force: true });
  }
});
