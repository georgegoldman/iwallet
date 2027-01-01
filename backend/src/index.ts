import { currentUser } from './auth/user-context.js';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import 'dotenv/config';
import { execSync } from 'child_process';
import fs from 'fs';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import {
    getProtocolObjectId,
    saveProtocolObjectId,
    savePolicyToDb,
    recordVaultTransaction,
    updateTokenTunnelClosed,
    updateTokenGraduationVault,
    updateTokenCetusLive,
    getRecentAssetTransfers,
} from './db.js';
import {
    getIWalletVaultPortfolio,
    withdrawWithIWalletZkProof,
    buildIWalletZkWithdrawalInTx,
    prepareZkIntentForAction,
    assembleIWalletZkWithdrawalWithClientProof,
    getAgentCustodyMode,
    isPasskeyManagedCustodyMode,
    resolveIWalletAgent,
    stageIWalletReceivedCoins,
    allowlistIWalletRecipient,
    provisionNewIWalletAgent,
    findIWalletAgentStrict,
    fetchOnChainIWalletForAddress,
    deriveDefaultBotNameForUser,
    getOwnedIWalletAgentsForUser,
    registerSuiNSForIWallet,
    onboardGooglePasskeyUser,
    resolveSuiNSName,
    resolveExternalSuiNSName,
    normalizeAndValidateSuiAddress,
    inspectSuiAddressOnChain,
    ensurePlatformParentSuiNS,
    PLATFORM_SUINS_PARENT_DOMAIN,
    IWALLET_PACKAGE_ID,
    IWALLET_STRUCT_PACKAGE_ID,
    USDC_TESTNET_TYPE,
    resolveIWalletCoinType,
    attachIWalletTraceLink,
} from './iwallet_zk.js';
import {
    gasStationClient,
    gasStationKeypair,
    gasStationAddress,
    selectGasCoinInMist,
    sponsorAndSignTransaction,
    GasStationService,
} from './gas-station/gas-station.service.js';

export type ClientProofSubmission = {
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
};

export async function executePendingZkIntentOnServer(params: {
    intentToken: string;
    nonceHex: string;
    proofBytesHex: string;
    publicInputsBytesHex: string;
}) {
    const { executePendingZkIntentOnServer: exec } = await import('./zk/zk-executor.js');
    return exec(params);
}

export {
    getIWalletVaultPortfolio,
    withdrawWithIWalletZkProof,
    buildIWalletZkWithdrawalInTx,
    prepareZkIntentForAction,
    assembleIWalletZkWithdrawalWithClientProof,
    getAgentCustodyMode,
    isPasskeyManagedCustodyMode,
    resolveIWalletAgent,
    stageIWalletReceivedCoins,
    allowlistIWalletRecipient,
    provisionNewIWalletAgent,
    findIWalletAgentStrict,
    fetchOnChainIWalletForAddress,
    deriveDefaultBotNameForUser,
    getOwnedIWalletAgentsForUser,
    registerSuiNSForIWallet,
    onboardGooglePasskeyUser,
    resolveSuiNSName,
    resolveExternalSuiNSName,
    normalizeAndValidateSuiAddress,
    inspectSuiAddressOnChain,
    ensurePlatformParentSuiNS,
    PLATFORM_SUINS_PARENT_DOMAIN,
    IWALLET_PACKAGE_ID,
    IWALLET_STRUCT_PACKAGE_ID,
    USDC_TESTNET_TYPE,
    resolveIWalletCoinType,
    attachIWalletTraceLink,
    selectGasCoinInMist,
    sponsorAndSignTransaction,
    GasStationService,
};

import {
  CETUS_GLOBAL_CONFIG_ID_ENV,
  CETUS_POOLS_ID_ENV,
  LAUNCHPAD_PACKAGE_ID_ENV,
} from './utils/constants.js';

// Pulled dynamically from .env (via utils/constants.ts) or Supabase protocol_objects table
export const LAUNCHPAD_PACKAGE_ID =
    LAUNCHPAD_PACKAGE_ID_ENV ||
    (await getProtocolObjectId('launchpad_package_id', ''));

export async function resolveMemcoinPackageForObject(
    objectId?: string | null,
    fallbackPackageId: string = LAUNCHPAD_PACKAGE_ID
): Promise<string> {
    if (!objectId || !objectId.startsWith('0x')) return fallbackPackageId;
    try {
        const obj = await client.getObject({ objectId });
        const typeStr = (obj as any)?.object?.type || (obj as any)?.data?.type || '';
        const pkgPrefix = typeof typeStr === 'string' ? typeStr.split('::')[0] : '';
        if (pkgPrefix && /^0x[0-9a-fA-F]{16,}$/.test(pkgPrefix)) {
            return pkgPrefix;
        }
    } catch {
        // Fallback to active LAUNCHPAD_PACKAGE_ID
    }
    return fallbackPackageId;
}
export const CETUS_GLOBAL_CONFIG_ID =
    CETUS_GLOBAL_CONFIG_ID_ENV ||
    (await getProtocolObjectId('cetus_global_config_id', ''));
export const CETUS_POOLS_ID =
    CETUS_POOLS_ID_ENV ||
    (await getProtocolObjectId('cetus_pools_id', ''));

// Re-export the Sui gRPC Client & Gas Station signer from gas-station.service.ts
export const client = gasStationClient;
export const agentKeypair = gasStationKeypair;
export const agentAddress = gasStationAddress;

/**
 * 1. The Backend Compiler
 * Dynamically injects strings into the template and compiles the Move bytecode.
 */
export function compileDynamicToken(tokenSymbol: string, tokenName: string, tokenDesc: string, logoUrl: string) {
    console.error(`\n⚙️ Compiling dynamic token: ${tokenSymbol}...`);

    // Enforce Sui's strict naming rules
    const cleanSymbol = tokenSymbol.replace(/[^a-zA-Z0-9]/g, '');
    const moduleName = cleanSymbol.toLowerCase();
    const otwName = cleanSymbol.toUpperCase();

    // Read the raw templates
    let moveConfig = fs.readFileSync('./move_templates/Move.toml', 'utf8');
    let moveCode = fs.readFileSync('./move_templates/sources/coin.move', 'utf8');

    // Inject variables
    moveConfig = moveConfig.replace(/{{PACKAGE_NAME}}/g, moduleName);
    moveCode = moveCode.replace(/{{MODULE_NAME}}/g, moduleName);
    moveCode = moveCode.replace(/{{OTW_NAME}}/g, otwName);
    moveCode = moveCode.replace(/{{TOKEN_SYMBOL}}/g, tokenSymbol);
    moveCode = moveCode.replace(/{{TOKEN_NAME}}/g, tokenName);
    moveCode = moveCode.replace(/{{TOKEN_DESCRIPTION}}/g, tokenDesc);
    moveCode = moveCode.replace(/{{TOKEN_ICON_URL}}/g, logoUrl);

    // Write to a temporary build directory
    fs.mkdirSync('./build_dir/sources', { recursive: true });
    fs.writeFileSync('./build_dir/Move.toml', moveConfig);
    fs.writeFileSync('./build_dir/sources/coin.move', moveCode);

    // Execute the Sui CLI compiler natively
    const output = execSync('sui move build --dump-bytecode-as-base64 --path ./build_dir', { encoding: 'utf-8' });
    const { modules, dependencies } = JSON.parse(output);

    return { modules, dependencies };
}

/**
 * 2. The Deployment & Tunnel Sequence
 * Requires `policyObjectId` (the User Seal) and atomically validates the budget before opening the tunnel.
 */
export async function launchAndTunnel(
    policyObjectId: string,
    tokenSymbol: string = "PEPE",
    tokenName: string = "Pepe Coin",
    tokenDesc: string = "The most memeable coin on Sui",
    logoUrl: string = "https://example.com/pepe.png",
    suiFundingObjectId?: string,
    fundingAmountSui: number = 0.1,
    clientProof?: ClientProofSubmission
) {
    const { prepareOrExecuteLaunchAndTunnel } = await import('./zk/zk-executor.js');
    return prepareOrExecuteLaunchAndTunnel(
        policyObjectId,
        tokenSymbol,
        tokenName,
        tokenDesc,
        logoUrl,
        suiFundingObjectId,
        fundingAmountSui,
        clientProof
    );
}

/**
 * 3. The Settlement Sequence
 * Called by the AI agent when it finishes trading and settles final SUI and tokens back into the user's IIdentityV2 vault.
 */
export async function closeTunnel(tunnelObjectId: string, coinType: string) {
    console.error(`\n🛑 Closing Tunnel: ${tunnelObjectId}...`);
    const [portfolio, pkgId] = await Promise.all([
        getIWalletVaultPortfolio().catch(() => null),
        resolveMemcoinPackageForObject(tunnelObjectId),
    ]);
    const settlementAddress = portfolio?.identityId || agentAddress;
    const closeTx = new Transaction();

    // Call the Move function that unpacks the shared object by value
    closeTx.moveCall({
        target: `${pkgId}::agent_tunnel::close_tunnel`,
        typeArguments: [coinType],
        arguments: [
            closeTx.object(tunnelObjectId),          // Passed by value to trigger deletion
            closeTx.pure.address(settlementAddress)  // Sent back to user's IIdentityV2 shared vault
        ]
    });
    attachIWalletTraceLink(closeTx, portfolio?.identityId, 'memcoin', 'close_tunnel', `${coinType} (${tunnelObjectId})`);

    const closeResult = await sponsorAndSignTransaction(closeTx);

    if (closeResult.$kind === 'FailedTransaction') {
        throw new Error(`Close tunnel transaction failed: ${closeResult.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result: closeResult });
    if (portfolio?.identityId && portfolio?.agentName) {
        await stageIWalletReceivedCoins({ agentName: portfolio.agentName }).catch(() => null);
    }
    await updateTokenTunnelClosed(tunnelObjectId);
    await recordVaultTransaction({
        txDigest: closeResult.Transaction.digest,
        identityId: settlementAddress,
        userAddress: currentUser()?.address || null,
        userGmail: currentUser()?.gmail || null,
        protocol: 'memcoin',
        action: 'close_tunnel',
        category: 'launchpad',
        direction: 'IN',
        assetSymbol: (coinType.split('::').pop() || 'TOKEN').toUpperCase(),
        coinType,
        counterpartyAddress: tunnelObjectId,
        summary: `Closed bonding curve tunnel ${tunnelObjectId.slice(0, 10)}... and settled into vault`,
        metadata: { tunnelObjectId },
    });
    console.error(`✅ Tunnel Deleted & Settled into IIdentityV2 (${settlementAddress})! Digest: ${closeResult.Transaction.digest}`);

    return {
        closeDigest: closeResult.Transaction.digest,
        tunnelObjectId,
        coinType,
        recipientAddress: settlementAddress,
        identityId: settlementAddress,
    };
}

/**
 * 4. Pillar 3 (Guardrails): Create an on-chain AgentPolicy capping the bot's maximum SUI risk exposure.
 */
export async function createRiskPolicy(maxExposureMist: string | number | bigint) {
    console.error(`\n🛡️ Creating AgentPolicy with max exposure: ${maxExposureMist} MIST...`);
    const portfolio = await getIWalletVaultPortfolio().catch(() => null);
    const tx = new Transaction();

    const [policy] = tx.moveCall({
        target: `${LAUNCHPAD_PACKAGE_ID}::agent_policy::create_risk_policy`,
        arguments: [
            tx.pure.vector('u8', agentKeypair.getPublicKey().toRawBytes()),
            tx.pure.u64(BigInt(maxExposureMist)),
        ],
    });

    tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: [`${LAUNCHPAD_PACKAGE_ID}::agent_policy::AgentPolicy`],
        arguments: [policy],
    });
    attachIWalletTraceLink(tx, portfolio?.identityId, 'memcoin', 'create_risk_policy', String(maxExposureMist));

    const result = await sponsorAndSignTransaction(tx, {
        include: {
            effects: true,
            objectTypes: true,
        },
    });

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Create risk policy failed: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });

    let policyObjectId: string | null = null;
    for (const change of result.Transaction.effects.changedObjects) {
        const objectType = result.Transaction.objectTypes[change.objectId];
        if (change.idOperation === 'Created' && objectType?.includes('::agent_policy::AgentPolicy')) {
            policyObjectId = change.objectId;
        }
    }

    if (policyObjectId) {
        await savePolicyToDb(agentAddress, policyObjectId, String(maxExposureMist), result.Transaction.digest);
    }

    console.error(`✅ AgentPolicy Created & Saved to DB! Object ID: ${policyObjectId}`);
    return {
        digest: result.Transaction.digest,
        policyObjectId,
        maxExposureMist: String(maxExposureMist),
        agentAddress,
    };
}

/**
 * 4B. On-Chain Policy Source-of-Truth Resolver:
 * Fetches and verifies the active `AgentPolicy` (`${LAUNCHPAD_PACKAGE_ID}::agent_policy::AgentPolicy`)
 * directly from the Sui blockchain via `client.getObject` and `client.listTransactions`.
 */
export async function fetchActivePolicyFromChain(
    userAddress?: string,
    candidatePolicyId?: string
): Promise<{
    policyObjectId: string;
    sender: string;
    maxSuiExposure: string;
    currentExposure: string;
    txDigest: string;
} | null> {
    // Identity comes from the authenticated caller only: never look up (or scan for) another user's policy.
    const caller = currentUser()?.address?.toLowerCase();
    const requested = userAddress?.trim().toLowerCase();
    if (!caller || (requested && requested !== caller)) return null;
    userAddress = caller;

    // 0. IIdentityV2 is the single source-of-truth wallet & policy layer!
    const iwallet = await fetchOnChainIWalletForAddress(userAddress).catch(() => null);
    if (iwallet && iwallet.identityId) {
        return {
            policyObjectId: iwallet.identityId,
            sender: iwallet.userOwnerAddress || iwallet.owner,
            maxSuiExposure: iwallet.activePolicy?.budgetCapMist || '500000000',
            currentExposure: iwallet.activePolicy?.amountSpentMist || '0',
            txDigest: '',
        };
    }

    const expectedType = `${LAUNCHPAD_PACKAGE_ID}::agent_policy::AgentPolicy`;
    const cleanUser = userAddress?.trim().toLowerCase() || '';

    // Helper to verify any candidate policyObjectId directly on-chain
    const verifyPolicyObjectOnChain = async (
        objectId: string,
        requireSender?: string
    ) => {
        if (!objectId || !objectId.startsWith('0x')) return null;
        try {
            const objRes = await client.getObject({
                objectId,
                include: { json: true, previousTransaction: true },
            });
            const obj = objRes.object;
            if (!obj || obj.type !== expectedType) return null;

            const json = (obj.json as Record<string, any>) || {};
            const maxSuiExposure = String(json.max_sui_exposure ?? '0');
            const currentExposure = String(json.current_exposure ?? '0');
            const prevTx = obj.previousTransaction || '';

            let sender = '';
            if (prevTx) {
                try {
                    const txRes = await client.getTransaction({
                        digest: prevTx,
                        include: { transaction: true },
                    });
                    sender = txRes.Transaction?.transaction?.sender || '';
                } catch {
                    // ignore
                }
            }
            if (requireSender && sender.toLowerCase() !== requireSender.toLowerCase()) {
                return null;
            }
            return {
                policyObjectId: obj.objectId,
                sender,
                maxSuiExposure,
                currentExposure,
                txDigest: prevTx,
            };
        } catch {
            return null;
        }
    };

    // 1. If an explicit candidatePolicyId was passed, verify it live on-chain first
    if (candidatePolicyId && candidatePolicyId.trim().startsWith('0x')) {
        const verified = await verifyPolicyObjectOnChain(candidatePolicyId.trim(), cleanUser);
        if (verified) return verified;
    }

    // 2. Query the Sui blockchain directly for `agent_policy::create_risk_policy` transactions
    try {
        const listRes = await client.listTransactions({
            filter: {
                function: `${LAUNCHPAD_PACKAGE_ID}::agent_policy::create_risk_policy`,
            },
            limit: 25,
            include: { transaction: true, effects: true, objectTypes: true },
        });

        const txs = [...(listRes.transactions || [])].reverse();

        for (const item of txs) {
            const tx = (item as any).Transaction || item;
            if (!tx?.status?.success) continue;
            const sender = String(tx.transaction?.sender || '');
            const types = (tx.objectTypes as Record<string, string>) || {};

            for (const ch of tx.effects?.changedObjects || []) {
                if (ch.idOperation === 'Created' && types[ch.objectId] === expectedType) {
                    if (cleanUser && sender.toLowerCase() === cleanUser) {
                        const verified = await verifyPolicyObjectOnChain(ch.objectId);
                        if (verified) {
                            await savePolicyToDb(
                                sender,
                                verified.policyObjectId,
                                verified.maxSuiExposure,
                                tx.digest || verified.txDigest
                            );
                            return { ...verified, sender };
                        }
                    }
                }
            }
        }

    } catch {
        // Fallback to verifying DB candidate on-chain if listTransactions is unavailable
    }

    return null;
}

/**
 * Verifies on-chain that `policyObjectId` is an AgentPolicy that was created by `ownerAddress`.
 * Used before registering a client-supplied policy ID for a user.
 */
export async function verifyAgentPolicyOwnership(
    policyObjectId: string,
    ownerAddress: string
): Promise<boolean> {
    try {
        const obj = (await client.getObject({
            objectId: policyObjectId,
            include: { previousTransaction: true },
        })).object;
        if (!obj || obj.type !== `${LAUNCHPAD_PACKAGE_ID}::agent_policy::AgentPolicy`) return false;
        const prevTx = obj.previousTransaction || '';
        if (!prevTx) return false;
        const txRes = await client.getTransaction({ digest: prevTx, include: { transaction: true } });
        const sender = txRes.Transaction?.transaction?.sender || '';
        return sender.toLowerCase() === ownerAddress.trim().toLowerCase();
    } catch {
        return false;
    }
}

/**
 * 5. Pillar 3 (Guardrails): Validate a trade against the on-chain AgentPolicy before execution.
 */
export async function validateAgentTrade(policyObjectId: string, tradeAmountMist: string | number | bigint) {
    console.error(`\n🔍 Validating trade of ${tradeAmountMist} MIST against policy ${policyObjectId}...`);
    const [portfolio, pkgId] = await Promise.all([
        getIWalletVaultPortfolio().catch(() => null),
        resolveMemcoinPackageForObject(policyObjectId),
    ]);
    const tx = new Transaction();

    tx.moveCall({
        target: `${pkgId}::agent_policy::validate_agent_trade`,
        arguments: [
            tx.object(policyObjectId),
            tx.pure.u64(BigInt(tradeAmountMist)),
        ],
    });
    attachIWalletTraceLink(tx, portfolio?.identityId, 'memcoin', 'validate_agent_trade', `${policyObjectId}:${tradeAmountMist}`);

    const result = await sponsorAndSignTransaction(tx);

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Trade rejected by AgentPolicy guardrail: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });
    console.error(`✅ Trade validated within risk limits! Digest: ${result.Transaction.digest}`);

    return {
        digest: result.Transaction.digest,
        policyObjectId,
        tradeAmountMist: String(tradeAmountMist),
    };
}

/**
 * 6. Pillar 3 (Cetus Graduation - Step A): Create the Cetus CLMM Pool and lock reserves in GraduationVault.
 */
export async function initiateGraduation(
    coinType: string,
    cetusGlobalConfigId: string,
    cetusPoolsId: string,
    suiReservesObjectId: string,
    tokenReservesObjectId: string
) {
    console.error(`\n🎓 Initiating Cetus Graduation (Step A) for ${coinType}...`);
    const portfolio = await getIWalletVaultPortfolio().catch(() => null);
    const tx = new Transaction();

    tx.moveCall({
        target: `${LAUNCHPAD_PACKAGE_ID}::cetus_graduation::initiate_graduation`,
        typeArguments: [coinType],
        arguments: [
            tx.object(cetusGlobalConfigId),
            tx.object(cetusPoolsId),
            tx.object(suiReservesObjectId),
            tx.object(tokenReservesObjectId),
            tx.object('0x6'), // Sui System Clock
        ],
    });
    attachIWalletTraceLink(tx, portfolio?.identityId, 'memcoin', 'initiate_graduation', coinType);

    const result = await sponsorAndSignTransaction(tx, {
        include: {
            effects: true,
            objectTypes: true,
        },
    });

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Initiate graduation failed: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });

    let graduationVaultId: string | null = null;
    let cetusPoolId: string | null = null;
    for (const change of result.Transaction.effects.changedObjects) {
        const objectType = result.Transaction.objectTypes[change.objectId];
        if (change.idOperation === 'Created' && objectType?.includes('::cetus_graduation::GraduationVault<')) {
            graduationVaultId = change.objectId;
        }
        if (change.idOperation === 'Created' && objectType?.includes('::pool::Pool<')) {
            cetusPoolId = change.objectId;
        }
    }

    await updateTokenGraduationVault({ coinType, graduationVaultId, cetusPoolId });
    if (portfolio?.identityId) {
        await recordVaultTransaction({
            txDigest: result.Transaction.digest,
            identityId: portfolio.identityId,
            userAddress: currentUser()?.address || null,
            userGmail: currentUser()?.gmail || null,
            protocol: 'memcoin',
            action: 'initiate_graduation',
            category: 'launchpad',
            direction: 'SELF',
            assetSymbol: (coinType.split('::').pop() || 'TOKEN').toUpperCase(),
            coinType,
            counterpartyAddress: cetusPoolId || graduationVaultId,
            summary: `Initiated Cetus graduation for ${coinType.split('::').pop() || coinType}`,
            metadata: { graduationVaultId, cetusPoolId },
        });
    }
    console.error(`✅ Cetus Pool spawned & reserves locked in GraduationVault (saved to DB): ${graduationVaultId}`);
    return {
        digest: result.Transaction.digest,
        graduationVaultId,
        cetusPoolId,
        coinType,
    };
}

/**
 * 7. Pillar 3 (Cetus Graduation - Step B): Inject GraduationVault liquidity into Cetus Pool & permanently freeze Position NFT.
 */
export async function executeGraduation(
    coinType: string,
    cetusGlobalConfigId: string,
    graduationVaultId: string,
    cetusPoolId: string,
    positionNftId: string
) {
    console.error(`\n🔒 Executing Cetus Graduation Liquidity Lock (Step B) for ${coinType}...`);
    const [portfolio, pkgId] = await Promise.all([
        getIWalletVaultPortfolio().catch(() => null),
        resolveMemcoinPackageForObject(graduationVaultId),
    ]);
    const tx = new Transaction();

    tx.moveCall({
        target: `${pkgId}::cetus_graduation::execute_graduation`,
        typeArguments: [coinType],
        arguments: [
            tx.object(cetusGlobalConfigId),
            tx.object(graduationVaultId),
            tx.object(cetusPoolId),
            tx.object(positionNftId),
            tx.object('0x6'), // Sui System Clock
        ],
    });
    attachIWalletTraceLink(tx, portfolio?.identityId, 'memcoin', 'execute_graduation', `${coinType} (${graduationVaultId})`);

    const result = await sponsorAndSignTransaction(tx);

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Execute graduation failed: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });
    await updateTokenCetusLive({ coinType, cetusPoolId, positionNftId });
    if (portfolio?.identityId) {
        await recordVaultTransaction({
            txDigest: result.Transaction.digest,
            identityId: portfolio.identityId,
            userAddress: currentUser()?.address || null,
            userGmail: currentUser()?.gmail || null,
            protocol: 'memcoin',
            action: 'execute_graduation',
            category: 'launchpad',
            direction: 'SELF',
            assetSymbol: (coinType.split('::').pop() || 'TOKEN').toUpperCase(),
            coinType,
            counterpartyAddress: cetusPoolId,
            summary: `Executed Cetus graduation liquidity lock for ${coinType.split('::').pop() || coinType}`,
            metadata: { graduationVaultId, cetusPoolId, positionNftId },
        });
    }
    console.error(`✅ Liquidity permanently locked in Cetus & Position NFT frozen (saved to DB)! Digest: ${result.Transaction.digest}`);

    return {
        digest: result.Transaction.digest,
        graduationVaultId,
        cetusPoolId,
        positionNftId,
        coinType,
    };
}

/**
 * 8. Phase 1 (Bonding Curve < 500 SUI): Buy tokens from the BondingCurveTunnel using constant-product (x * y = k).
 * Withdraws SUI directly from the user's IIdentityV2 shared object via BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2<SUI>`)
 * and stages the bought Coin<T> into `IIdentityV2.staged_balances: bag::Bag`.
 */
export async function buyFromCurve(
    policyObjectId: string,
    tunnelObjectId: string,
    coinType: string,
    suiAmountMist: string | number | bigint,
    suiPaymentObjectId?: string,
    clientProof?: ClientProofSubmission
) {
    const { prepareOrExecuteBuyFromCurve } = await import('./zk/zk-executor.js');
    return prepareOrExecuteBuyFromCurve(
        policyObjectId,
        tunnelObjectId,
        coinType,
        suiAmountMist,
        suiPaymentObjectId,
        clientProof
    );
}

/**
 * 9. Phase 1 (Bonding Curve < 500 SUI): Sell tokens back to the BondingCurveTunnel using constant-product (x * y = k).
 * Withdraws Coin<T> from the user's IIdentityV2 `staged_balances: bag::Bag` via BN254 Groth16 ZK Proof (`prototype::withdraw_with_proof_v2<T>`)
 * and stages the SUI payout back into `IIdentityV2.staged_balances: bag::Bag`.
 */
export async function sellToCurve(
    tunnelObjectId: string,
    coinType: string,
    tokenCoinObjectId?: string,
    clientProof?: ClientProofSubmission
) {
    const { prepareOrExecuteSellToCurve } = await import('./zk/zk-executor.js');
    return prepareOrExecuteSellToCurve(
        tunnelObjectId,
        coinType,
        tokenCoinObjectId,
        clientProof
    );
}

/**
 * 10. Phase 2 Hand-off: Graduate a BondingCurveTunnel (>= 500 SUI) directly into a Cetus Pool + GraduationVault.
 */
export async function graduateTunnelToVault(
    coinType: string,
    cetusGlobalConfigId: string,
    cetusPoolsId: string,
    tunnelObjectId: string
) {
    console.error(`\n🎓 Graduating BondingCurveTunnel (${tunnelObjectId}) to Cetus Pool & GraduationVault...`);
    const [portfolio, pkgId] = await Promise.all([
        getIWalletVaultPortfolio().catch(() => null),
        resolveMemcoinPackageForObject(tunnelObjectId),
    ]);
    const tx = new Transaction();

    tx.moveCall({
        target: `${pkgId}::cetus_graduation::graduate_tunnel_to_vault`,
        typeArguments: [coinType],
        arguments: [
            tx.object(cetusGlobalConfigId),
            tx.object(cetusPoolsId),
            tx.object(tunnelObjectId),
            tx.object('0x6'),
        ],
    });
    attachIWalletTraceLink(tx, portfolio?.identityId, 'memcoin', 'graduate_tunnel_to_vault', `${coinType} (${tunnelObjectId})`);

    const result = await sponsorAndSignTransaction(tx, {
        include: {
            effects: true,
            objectTypes: true,
        },
    });

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Graduate tunnel to vault failed: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });

    let graduationVaultId: string | null = null;
    let cetusPoolId: string | null = null;
    for (const change of result.Transaction.effects.changedObjects) {
        const objectType = result.Transaction.objectTypes[change.objectId];
        if (change.idOperation === 'Created' && objectType?.includes('::cetus_graduation::GraduationVault<')) {
            graduationVaultId = change.objectId;
        }
        if (change.idOperation === 'Created' && objectType?.includes('::pool::Pool<')) {
            cetusPoolId = change.objectId;
        }
    }

    await updateTokenGraduationVault({ coinType, graduationVaultId, cetusPoolId });
    if (portfolio?.identityId) {
        await recordVaultTransaction({
            txDigest: result.Transaction.digest,
            identityId: portfolio.identityId,
            userAddress: currentUser()?.address || null,
            userGmail: currentUser()?.gmail || null,
            protocol: 'memcoin',
            action: 'graduate_tunnel',
            category: 'launchpad',
            direction: 'SELF',
            assetSymbol: (coinType.split('::').pop() || 'TOKEN').toUpperCase(),
            coinType,
            counterpartyAddress: cetusPoolId || graduationVaultId,
            summary: `Graduated bonding curve tunnel to Cetus pool for ${coinType.split('::').pop() || coinType}`,
            metadata: { tunnelObjectId, graduationVaultId, cetusPoolId },
        });
    }
    console.error(`✅ Tunnel graduated to GraduationVault (saved to DB): ${graduationVaultId}`);
    return {
        digest: result.Transaction.digest,
        tunnelObjectId,
        graduationVaultId,
        cetusPoolId,
        coinType,
    };
}

/**
 * 11. Receive Assets & Portfolio Inspection (Powered by iWallet IIdentityV2 ZK Vault):
 * Returns the agent's on-chain IIdentityV2 vault ID, Poseidon identity hash, active policy,
 * staged Bag balances + Transfer-to-Object Receiving<Coin<T>> balances (SUI, USDC, and launched tokens),
 * and recent incoming/outgoing asset transfers.
 */
export async function getAgentPortfolio(agentNameOrAddress?: string) {
    const vault = await getIWalletVaultPortfolio(agentNameOrAddress?.trim() || undefined);

    return {
        ...vault,
        // Set agentAddress to the IIdentityV2 shared object ID so deposits go straight into the ZK vault
        agentAddress: vault.identityId || '',
        suiscanAccountUrl: vault.suiscanVaultUrl || vault.suiscanAccountUrl,
        recentTransfers: vault.identityId
            ? (await getRecentAssetTransfers(15, vault.identityId))
            : [],
    };
}

/**
 * 12. Send Assets (SUI, USDC, or any Custom/Launched Token) via iWallet Groth16 ZK-SNARK Proof
 * (`0x50b57ed8...::prototype::withdraw_with_proof_v2<T>`).
 */
export async function sendAgentAsset(params: {
    recipientAddress: string;
    recipientSuinsName?: string;
    asset?: string; // 'SUI', 'USDC', token symbol (e.g. 'GOLDMAN'), or full Move coinType
    amount?: number | string; // Human-readable amount (e.g. 0.05 SUI, 2 USDC)
    amountRaw?: string | number | bigint; // Base units (MIST or micro-USDC)
    agentName?: string;
    policyObjectId?: string;
    enforcePolicy?: boolean;
    platformFeeService?: import('./fees/platform-fee.js').PlatformFeeServiceKind;
    platformFeePctOverride?: number;
    clientProof?: ClientProofSubmission;
}) {
    return withdrawWithIWalletZkProof({
        recipientAddress: params.recipientAddress,
        recipientSuinsName: params.recipientSuinsName,
        asset: params.asset,
        amount: params.amount,
        amountInBaseUnits: params.amountRaw,
        agentName: params.agentName,
        autoAllowlist: true,
        platformFeeService: params.platformFeeService,
        platformFeePctOverride: params.platformFeePctOverride,
        clientProof: params.clientProof,
    });
}


