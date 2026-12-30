import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Transaction } from '@solana/web3.js';
import {
  CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS,
  EVM_CHAINS,
  computeCreate2Address,
  decimalToEvmRawUnits,
  encodeErc20BalanceOfCalldata,
  encodeErc20TransferCalldata,
  formatEvmRawUnits,
  isValidEvmAddress,
  resolveEvmToken,
  toChecksumEvmAddress,
} from './evm-chains.js';
import { EvmRailService } from './evm-rail.service.js';
import {
  SQUADS_V4_MAINNET_PROGRAM_ID,
  SolanaVaultService,
} from '../solana/solana-vault.service.js';
import { CoinGeckoAnalystService } from '../solana/coingecko-analyst.service.js';

const USER_EVM_ADDR = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const SUI_32_BYTE_ADDR = '0x' + 'ab'.repeat(32);

describe('$0-Deployment Mainnet EVM Rail (Polygon, Base, BNB Chain, Arbitrum)', () => {
  it('validates EIP-55 checksums, strictly rejects 32-byte Sui addresses, and encodes ERC-20 calldata', () => {
    assert.equal(isValidEvmAddress(USER_EVM_ADDR), true);
    assert.equal(isValidEvmAddress(SUI_32_BYTE_ADDR), false);
    assert.equal(
      toChecksumEvmAddress('0xd8da6bf26964af9d7eed9e03e53415d37aa96045'),
      USER_EVM_ADDR
    );

    // BNB Chain USDC & USDT are 18 decimals (unlike 6-decimal USDC on Polygon/Base/Arbitrum)
    const bnbUsdc = resolveEvmToken('bnb', 'USDC');
    const baseUsdc = resolveEvmToken('base', 'USDC');
    assert.equal(bnbUsdc?.decimals, 18);
    assert.equal(baseUsdc?.decimals, 6);
    assert.equal(decimalToEvmRawUnits(25, 18), 25_000_000_000_000_000_000n);
    assert.equal(decimalToEvmRawUnits(25, 6), 25_000_000n);
    assert.equal(formatEvmRawUnits(25_500_000n, 6), 25.5);

    const balCalldata = encodeErc20BalanceOfCalldata(USER_EVM_ADDR);
    assert.equal(balCalldata.startsWith('0x70a08231'), true);
    assert.equal(balCalldata.length, 2 + 8 + 64);

    const txCalldata = encodeErc20TransferCalldata(USER_EVM_ADDR, 10_000_000n);
    assert.equal(txCalldata.startsWith('0xa9059cbb'), true);
    assert.equal(txCalldata.length, 2 + 8 + 64 + 64);

    // Counterfactual CREATE2 determinism
    const salt = '0x' + '11'.repeat(32);
    const initCodeHash = '0x' + '22'.repeat(32);
    const c1 = computeCreate2Address({
      factoryAddress: CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS.safeV141ProxyFactory,
      saltHex32: salt,
      initCodeHashHex32: initCodeHash,
    });
    const c2 = computeCreate2Address({
      factoryAddress: CANONICAL_ZERO_DEPLOY_EVM_CONTRACTS.safeV141ProxyFactory,
      saltHex32: salt,
      initCodeHashHex32: initCodeHash,
    });
    assert.equal(c1, c2);
    assert.equal(isValidEvmAddress(c1), true);
  });

  it('reports $0-deployment Mainnet status and aggregates live multi-chain balances from one 0x address', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.method === 'eth_getBalance') {
        // 1.5 native token (18 decimals)
        return new Response(
          JSON.stringify({ result: '0x14d1120d7b160000' }),
          { status: 200 }
        );
      }
      if (body.method === 'eth_call') {
        // Return 100 USDC (18 dec on BSC, 6 dec on Polygon/Base/Arbitrum)
        const isBsc = url.includes('bsc') || url.includes('binance');
        const val = isBsc ? 100n * 10n ** 18n : 100n * 10n ** 6n;
        const hex = '0x' + val.toString(16).padStart(64, '0');
        return new Response(JSON.stringify({ result: hex }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const svc = new EvmRailService({ fetchFn: mockFetch });
    const status = svc.getRailStatus();
    assert.equal(status.deploymentMode, 'zero_deploy_mainnet');
    assert.equal(status.deploymentCostUsd, 0);
    assert.equal(status.chains.length, 4);
    assert.deepEqual(
      status.chains.map((c) => c.chainId),
      [137, 8453, 56, 42161]
    );

    const portfolio = await svc.getMultiChainPortfolio(USER_EVM_ADDR);
    assert.equal(portfolio.address, USER_EVM_ADDR);
    assert.equal(portfolio.chains.length, 4);
    for (const snap of portfolio.chains) {
      assert.equal(snap.rpcHealthy, true);
      const usdc = snap.balances.find((b) => b.symbol === 'USDC');
      assert.equal(usdc?.balance, 100);
    }
  });

  it('prepares EIP-1559 (Base) & Legacy (BNB) transfers with @username resolution and progressive fees', async () => {
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      switch (body.method) {
        case 'eth_getTransactionCount':
          return new Response(JSON.stringify({ result: '0x7' }), { status: 200 });
        case 'eth_gasPrice':
          return new Response(JSON.stringify({ result: '0x3b9aca00' }), { status: 200 }); // 1 gwei
        case 'eth_maxPriorityFeePerGas':
          return new Response(JSON.stringify({ result: '0x5f5e100' }), { status: 200 }); // 0.1 gwei
        case 'eth_estimateGas':
          return new Response(JSON.stringify({ result: '0xfde8' }), { status: 200 }); // 65,000
        default:
          return new Response('{}', { status: 404 });
      }
    };

    const recipientChecksum = '0x000000000000000000000000000000000000dEaD';
    const svc = new EvmRailService({
      fetchFn: mockFetch,
      resolveRecipientFn: async ({ rawRecipient, chain }) => ({
        status: 'resolved',
        chain,
        network: 'mainnet',
        isPlatformUser: true,
        label: 'ada',
        handle: '@ada',
        domain: 'ada.iwallet.sui',
        targetAddress: recipientChecksum,
        ownerAddress: recipientChecksum,
        shortAddress: '0x0000…dEaD',
        displayLabel: '@ada (ada.iwallet.sui)',
      }),
    });

    // Base Mainnet EIP-1559 USDC transfer ($100 retail tier -> 0.10%)
    const baseTx = await svc.prepareZeroDeployTransfer({
      chain: 'base',
      fromAddress: USER_EVM_ADDR,
      recipient: '@ada',
      asset: 'USDC',
      amount: 100,
    });
    assert.equal(baseTx.deploymentMode, 'zero_deploy_mainnet');
    assert.equal(baseTx.deploymentCostUsd, 0);
    assert.equal(baseTx.chainId, EVM_CHAINS.base.chainId);
    assert.equal(baseTx.unsignedTx.type, 'eip1559');
    assert.equal(baseTx.unsignedTx.nonce, 7);
    assert.equal(baseTx.recipientHandle, '@ada');
    assert.equal(baseTx.recipientAddress, recipientChecksum);
    assert.equal(baseTx.platformFee.tierId, 'retail');
    assert.equal(baseTx.platformFee.ratePct, 0.1);
    assert.equal(baseTx.unsignedTx.to, resolveEvmToken('base', 'USDC')!.contractAddress);

    // BNB Mainnet Legacy USDC transfer ($5,000 pro tier -> progressive effective rate < 0.10%, 18 decimals)
    const bnbTx = await svc.prepareZeroDeployTransfer({
      chain: 'bnb',
      fromAddress: USER_EVM_ADDR,
      recipient: '@ada',
      asset: 'USDC',
      amount: 5000,
    });
    assert.equal(bnbTx.chainId, EVM_CHAINS.bnb.chainId);
    assert.equal(bnbTx.unsignedTx.type, 'legacy');
    assert.equal(bnbTx.decimals, 18);
    assert.equal(bnbTx.platformFee.tierId, 'pro');
    assert.ok(bnbTx.platformFee.ratePct < 0.1);
  });

  it('detects incoming ERC-20 Transfer logs with exact txHash for /pay/@username auto-close', async () => {
    const mockTxHash = '0x' + '9a'.repeat(32);
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ result: '0x10000' }), { status: 200 });
      }
      if (body.method === 'eth_getLogs') {
        return new Response(
          JSON.stringify({
            result: [
              {
                transactionHash: mockTxHash,
                data: '0x' + (50_000_000n).toString(16).padStart(64, '0'), // 50 USDC (6 dec)
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const svc = new EvmRailService({ fetchFn: mockFetch });
    const hit = await svc.detectIncomingTransfer({
      chain: 'polygon',
      recipientAddress: USER_EVM_ADDR,
      asset: 'USDC',
      expectedAmount: 50,
      baselineBalanceRaw: '0',
    });
    assert.ok(hit);
    assert.equal(hit.txHash, mockTxHash);
    assert.equal(hit.paidAmount, 50);
  });
});

describe('$0-Deployment Solana Mainnet Rail (Zero Custom Program Rent)', () => {
  it('exposes $0-deploy Mainnet status with Squads v4 and prepares unsigned SOL & USDC transfers without custom program ID', async () => {
    const solSvc = new SolanaVaultService(new CoinGeckoAnalystService());
    const status = await solSvc.getZeroDeployStatus({ cluster: 'mainnet-beta' });
    assert.equal(status.deploymentMode, 'zero_deploy_mainnet');
    assert.equal(status.deploymentCostUsd, 0);
    assert.equal(status.customProgramRequired, false);
    assert.equal(status.preDeployedInfrastructure.squadsV4ProgramId, SQUADS_V4_MAINNET_PROGRAM_ID);

    const sender = Keypair.generate().publicKey.toBase58();
    const recipient = Keypair.generate().publicKey.toBase58();
    const fakeBlockhash = Keypair.generate().publicKey.toBase58();

    // Native SOL transfer on mainnet-beta (zero custom program required)
    const solTx = await solSvc.prepareZeroDeployTransfer({
      fromAddress: sender,
      recipient,
      amount: 1.25,
      asset: 'SOL',
      cluster: 'mainnet-beta',
      blockhashOverride: { blockhash: fakeBlockhash, lastValidBlockHeight: 123456 },
    });
    assert.equal(solTx.deploymentMode, 'zero_deploy_mainnet');
    assert.equal(solTx.deploymentCostUsd, 0);
    assert.equal(solTx.asset, 'SOL');
    assert.equal(solTx.decimals, 9);
    const decodedSol = Transaction.from(Buffer.from(solTx.unsignedTxBase64, 'base64'));
    assert.ok(decodedSol.instructions.length >= 1);

    // SPL USDC transfer on mainnet-beta (creates dest ATA idempotently + TransferChecked)
    const usdcTx = await solSvc.prepareZeroDeployTransfer({
      fromAddress: sender,
      recipient,
      amount: 50,
      asset: 'USDC',
      cluster: 'mainnet-beta',
      blockhashOverride: { blockhash: fakeBlockhash, lastValidBlockHeight: 123456 },
    });
    assert.equal(usdcTx.asset, 'USDC');
    assert.equal(usdcTx.decimals, 6);
    assert.equal(usdcTx.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
    const decodedUsdc = Transaction.from(Buffer.from(usdcTx.unsignedTxBase64, 'base64'));
    assert.ok(decodedUsdc.instructions.length >= 2);
  });
});
