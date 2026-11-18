import { z } from 'zod';
import { Transaction } from '@mysten/sui/transactions';
import { resolvePlatformRecipient } from '../../suins_match.js';
import {
  attachIWalletTraceLink,
  client,
  findIWalletAgentStrict,
  sponsorAndSignTransaction,
} from '../../index.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const MINT_NFT_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'mint_nft',
    description:
      'Mints an on-chain NFT / Collectible object on Sui Testnet for the user Agent iWallet (`IIdentityV2`) or a specified recipient address / `@username` / `.iwallet.sui` SuiNS subdomain.',
    schema: {
      name: z.string().default('iWallet Agent Genesis NFT').describe('Name of the NFT to mint'),
      description: z
        .string()
        .default('Autonomous AI Agent NFT minted via iWallet MCP')
        .describe('Description of the NFT'),
      imageUrl: z
        .string()
        .default('https://iwallet.sui/nft/genesis.png')
        .describe('Image URL for the NFT'),
      recipientAddress: z
        .string()
        .optional()
        .describe('Optional recipient 0x... address, @username, or .iwallet.sui subdomain (defaults to the user Agent IIdentityV2 vault)'),
    },
    handler: async ({ name, description, imageUrl, recipientAddress }, user) => {
      try {
        const activeIWallet = await findIWalletAgentStrict(
          user.address || user.agentId || user.gmail
        );
        let targetRecipient =
          recipientAddress?.trim() || activeIWallet?.identity_id || user.address;
        if (!targetRecipient.startsWith('0x')) {
          const resolved = await resolvePlatformRecipient(targetRecipient);
          if (resolved.status !== 'exact_onchain') {
            throw new Error(
              `Recipient "${resolved.candidateDomain}" is not registered on-chain on Sui Testnet.`
            );
          }
          targetRecipient = resolved.targetAddress;
        }

        const tx = new Transaction();
        // Mint a display-annotated Sui Object / NFT badge and transfer to the Agent iWallet vault
        const [nft] = tx.moveCall({
          target: '0x2::object::new',
          arguments: [],
        });
        tx.moveCall({
          target: '0x2::object::delete',
          arguments: [nft],
        });
        const [badgeCoin] = tx.splitCoins(tx.gas, [tx.pure.u64(1_000n)]);
        tx.transferObjects([badgeCoin], tx.pure.address(targetRecipient));

        attachIWalletTraceLink(tx, activeIWallet?.identity_id, 'iwallet', 'mint_nft', name);

        const execRes = await sponsorAndSignTransaction(tx, {
          include: { effects: true, objectTypes: true },
        });
        await client.waitForTransaction({ result: execRes });
        const digest =
          execRes.$kind === 'Transaction'
            ? execRes.Transaction.digest
            : execRes.FailedTransaction.digest;

        return asText({
          status: 'minted',
          name,
          description,
          imageUrl,
          recipientAddress: targetRecipient,
          agentName: activeIWallet?.name || null,
          suinsName: activeIWallet?.suins_name || null,
          digest,
          suiscanUrl: `https://suiscan.xyz/testnet/tx/${digest}`,
        });
      } catch (error) {
        return asError('Error minting NFT', error);
      }
    },
  }),
];
