import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createFailoverSorobanServer,
  resetSorobanRpcPoolForTest,
  withSorobanRpcFailover,
} from './soroban-rpc-pool.js';

describe('Soroban RPC Failover Pool', () => {
  it('fails over immediately on dead primary timeout/fetch-failed and pins healthy fallback during cooldown', async () => {
    resetSorobanRpcPoolForTest();
    const deadUrl = 'https://dead-soroban.example.invalid';
    const healthyUrl = 'https://healthy-soroban.example.valid';

    const attempted: string[] = [];
    const result1 = await withSorobanRpcFailover(
      'mainnet',
      async (_server, url) => {
        attempted.push(url);
        if (url === deadUrl) {
          throw new Error('AxiosError: fetch failed');
        }
        return 'ok-from-fallback';
      },
      {
        timeoutMs: 2000,
        candidateUrls: [deadUrl, healthyUrl],
        serverFactory: () => ({} as any),
      }
    );

    assert.equal(result1, 'ok-from-fallback');
    assert.deepEqual(attempted, [deadUrl, healthyUrl]);

    // Second call skips degraded primary immediately and goes straight to healthy fallback!
    attempted.length = 0;
    const result2 = await withSorobanRpcFailover(
      'mainnet',
      async (_server, url) => {
        attempted.push(url);
        return `fast-${url}`;
      },
      {
        timeoutMs: 2000,
        candidateUrls: [deadUrl, healthyUrl],
        serverFactory: () => ({} as any),
      }
    );

    assert.equal(result2, `fast-${healthyUrl}`);
    assert.deepEqual(attempted, [healthyUrl]);

    // Non-transport contract/logic errors must NOT degrade the healthy endpoint
    await assert.rejects(
      withSorobanRpcFailover(
        'mainnet',
        async () => {
          throw new Error('ContractError #7: spending cap exceeded');
        },
        {
          timeoutMs: 2000,
          candidateUrls: [healthyUrl, deadUrl],
          serverFactory: () => ({} as any),
        }
      ),
      /spending cap exceeded/
    );
  });

  it('createFailoverSorobanServer transparently fails over getAccount & simulateTransaction calls', async () => {
    resetSorobanRpcPoolForTest();
    const deadUrl = 'https://dead-passkey-rpc.example.invalid';
    const healthyUrl = 'https://healthy-passkey-rpc.example.valid';
    const calls: string[] = [];

    const proxy = createFailoverSorobanServer('mainnet', {
      timeoutMs: 2000,
      candidateUrls: [deadUrl, healthyUrl],
      serverFactory: (url) =>
        ({
          getAccount: async (addr: string) => {
            calls.push(`getAccount:${url}:${addr}`);
            if (url === deadUrl) throw new Error('ETIMEDOUT fetch failed');
            return { accountId: () => addr, sequenceNumber: () => '1' };
          },
          simulateTransaction: async () => {
            calls.push(`simulate:${url}`);
            return { result: { auth: [] }, latestLedger: 123 };
          },
        }) as any,
    });

    const acc = await proxy.getAccount('GABC');
    assert.equal(acc.accountId(), 'GABC');
    assert.deepEqual(calls, [`getAccount:${deadUrl}:GABC`, `getAccount:${healthyUrl}:GABC`]);

    // Subsequent simulateTransaction immediately routes to healthy fallback without retrying deadUrl
    calls.length = 0;
    const sim = await proxy.simulateTransaction({} as any);
    assert.equal((sim as any).latestLedger, 123);
    assert.deepEqual(calls, [`simulate:${healthyUrl}`]);
  });

  it('createFailoverSorobanServer getAccount uses getLedgerEntry so dead RPCs fail over instead of masking as Account not found', async () => {
    resetSorobanRpcPoolForTest();
    const deadUrl = 'https://dead-getaccount.example.invalid';
    const healthyUrl = 'https://healthy-getaccount.example.valid';
    const addr = 'GCCVEOEFOO5VPQGBOCSHPBDVJZ3IHTGTQAVNVDKR7M7VWB22UI6DPTDX';
    const calls: string[] = [];

    const proxy = createFailoverSorobanServer('mainnet', {
      timeoutMs: 2000,
      candidateUrls: [deadUrl, healthyUrl],
      serverFactory: (url) =>
        ({
          getLedgerEntry: async () => {
            calls.push(`getLedgerEntry:${url}`);
            if (url === deadUrl) throw new TypeError('fetch failed');
            return {
              val: {
                account: () => ({ seqNum: () => '987654321' }),
              },
            };
          },
          getAccount: async () => {
            throw new Error(`Account not found: ${addr}`);
          },
        }) as any,
    });

    const acc = await proxy.getAccount(addr);
    assert.equal(acc.accountId(), addr);
    assert.equal(acc.sequenceNumber(), '987654321');
    assert.deepEqual(calls, [`getLedgerEntry:${deadUrl}`, `getLedgerEntry:${healthyUrl}`]);

    // When a healthy RPC reports the entry truly missing, translate cleanly to Account not found without degrading
    const missingProxy = createFailoverSorobanServer('mainnet', {
      timeoutMs: 2000,
      candidateUrls: [healthyUrl],
      serverFactory: () =>
        ({
          getLedgerEntry: async () => {
            throw new Error('failed to find an entry for key AAAA...');
          },
        }) as any,
    });
    await assert.rejects(missingProxy.getAccount(addr), new RegExp(`Account not found: ${addr}`));
  });
});
