import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createResilientSuiGrpcFetch } from './sui-grpc-fetch.js';

test('createResilientSuiGrpcFetch resets wedged sockets and retries read-only RPCs once on timeout', async () => {
  let attempts = 0;
  const server = http.createServer((req, res) => {
    attempts += 1;
    if (attempts === 1) {
      // Simulate a half-open / stalled socket on attempt 1 (never responds)
      return;
    }
    res.writeHead(200, { 'content-type': 'application/grpc-web+proto' });
    res.end('ok-after-reset');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const resilientFetch = createResilientSuiGrpcFetch({
      unaryIdleTimeoutMs: 2_000,
      unaryTotalTimeoutMs: 2_500,
    });
    const res = await resilientFetch(
      `http://127.0.0.1:${port}/sui.rpc.v2.LedgerService/GetObject`,
      { method: 'POST', body: 'hello' }
    );
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'ok-after-reset');
    assert.equal(attempts, 2);
  } finally {
    server.close();
  }
});

test('createResilientSuiGrpcFetch never double-retries ExecuteTransaction mutations on timeout', async () => {
  let attempts = 0;
  const server = http.createServer(() => {
    attempts += 1;
    // Never responds
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  try {
    const resilientFetch = createResilientSuiGrpcFetch({
      unaryIdleTimeoutMs: 2_000,
      unaryTotalTimeoutMs: 2_500,
    });
    await assert.rejects(
      () =>
        resilientFetch(
          `http://127.0.0.1:${port}/sui.rpc.v2.TransactionExecutionService/ExecuteTransaction`,
          { method: 'POST', body: 'signed-tx' }
        ),
      /timed out|deadline exceeded/i
    );
    assert.equal(attempts, 1);
  } finally {
    server.close();
  }
});
