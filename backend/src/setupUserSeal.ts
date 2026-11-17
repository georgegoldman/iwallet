import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Transaction } from '@mysten/sui/transactions';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { LAUNCHPAD_PACKAGE_ID, agentKeypair, agentAddress } from './index.js';
import { savePolicyToDb } from './db.js';

// Initialize the Sui gRPC Client (2026 SDK standard)
const client = new SuiGrpcClient({
    baseUrl: 'https://fullnode.testnet.sui.io:443',
    network: 'testnet',
});

// Simulate the retail user's wallet (in production, this is signed in the Next.js frontend when clicking "Authorize Agent")
const userKeypair = process.env.USER_PRIVATE_KEY
    ? Ed25519Keypair.fromSecretKey(process.env.USER_PRIVATE_KEY)
    : agentKeypair;

/**
 * 1. The User Setup (Creating the Seal)
 * Simulates a retail user logging in and generating the AgentPolicy object ("User Seal").
 * In production, this runs on the Next.js frontend when the user clicks "Authorize Agent".
 */
export async function setupUserSeal(maxSuiBudget: number = 0.5) {
    const maxExposureMist = BigInt(Math.floor(maxSuiBudget * 1_000_000_000)); // Convert SUI to MIST (0.5 SUI -> 500_000_000 MIST)

    console.log(`\n🔐 [User Seal] Authorizing AI Agent (${agentAddress})...`);
    console.log(`💰 Max Allowed Exposure: ${maxSuiBudget} SUI (${maxExposureMist} MIST)`);

    const tx = new Transaction();

    // Call `agent_policy::create_risk_policy` to mint the cryptographic spending limit (AgentPolicy)
    const [policy] = tx.moveCall({
        target: `${LAUNCHPAD_PACKAGE_ID}::agent_policy::create_risk_policy`,
        arguments: [
            tx.pure.vector('u8', agentKeypair.getPublicKey().toRawBytes()),
            tx.pure.u64(maxExposureMist),
        ],
    });

    // Share the AgentPolicy object on-chain (`0x2::transfer::public_share_object`)
    // so both the user and the autonomous agent can access `&mut AgentPolicy` as a shared object.
    tx.moveCall({
        target: '0x2::transfer::public_share_object',
        typeArguments: [`${LAUNCHPAD_PACKAGE_ID}::agent_policy::AgentPolicy`],
        arguments: [policy],
    });

    const result = await client.signAndExecuteTransaction({
        signer: userKeypair,
        transaction: tx,
        include: {
            effects: true,
            objectTypes: true,
        },
    });

    if (result.$kind === 'FailedTransaction') {
        throw new Error(`Setup User Seal failed: ${result.FailedTransaction.status.error?.message}`);
    }

    await client.waitForTransaction({ result });

    let policyObjectId: string | null = null;
    for (const change of result.Transaction.effects.changedObjects) {
        const objectType = result.Transaction.objectTypes[change.objectId];
        if (change.idOperation === 'Created' && objectType?.includes('::agent_policy::AgentPolicy')) {
            policyObjectId = change.objectId;
        }
    }

    if (!policyObjectId) {
        throw new Error('Failed to extract AgentPolicy object ID from transaction effects.');
    }

    await savePolicyToDb(userKeypair.toSuiAddress(), policyObjectId, maxExposureMist.toString(), result.Transaction.digest);
    console.log(`✅ User Seal Created & Saved to DB! Digest: ${result.Transaction.digest}`);
    console.log(`🛡️ AgentPolicy Object ID (USER_POLICY_OBJECT_ID): ${policyObjectId}`);

    return {
        digest: result.Transaction.digest,
        policyObjectId,
        maxExposureMist: maxExposureMist.toString(),
        agentAddress,
    };
}

// Allow running directly via `npx tsx setupUserSeal.ts`
if (import.meta.url === `file://${process.argv[1]}`) {
    await setupUserSeal(10).catch(console.error);
}
