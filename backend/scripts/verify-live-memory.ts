import '../src/bootstrap-env.js';
import assert from 'node:assert/strict';
import { embedMemoryText } from '../src/memory/embedding.service.js';
import {
  checkMemorySchemaReady,
  insertSemanticMemoryInDb,
  listAgentFactsFromDb,
  purgeAgentMemoriesInDb,
  searchSemanticMemoriesInDb,
  upsertAgentFactInDb,
} from '../src/memory/memory.store.js';
import type { AgentMemoryScope } from '../src/memory/memory.types.js';

async function main() {
  console.log('=== 1. Checking Live Supabase Memory Schema & pgvector RPC ===');
  const readiness = await checkMemorySchemaReady();
  console.log('Readiness:', readiness);
  assert.equal(readiness.schemaReady, true, 'Expected agent_user_facts & agent_semantic_memories tables to exist');
  assert.equal(readiness.pgvectorRpcReady, true, 'Expected match_agent_semantic_memories RPC to exist');

  const scopeA: AgentMemoryScope = {
    agentIdentityId: '0x00000000000000000000000000000000000000000000000000000memverify0a',
    userKey: '0x00000000000000000000000000000000000000000000000000000userverifya',
    userAddress: '0x00000000000000000000000000000000000000000000000000000userverifya',
    userGmail: 'verify_a@example.com',
    agentLabel: 'verify_a.iwallet.sui',
  };

  const scopeB: AgentMemoryScope = {
    agentIdentityId: '0x00000000000000000000000000000000000000000000000000000memverify0b',
    userKey: '0x00000000000000000000000000000000000000000000000000000userverifyb',
    userAddress: '0x00000000000000000000000000000000000000000000000000000userverifyb',
    userGmail: 'verify_b@example.com',
    agentLabel: 'verify_b.iwallet.sui',
  };

  try {
    console.log('\n=== 2. Verifying Live SQL Fact Store (agent_user_facts) + Atomic Upsert ===');
    const f1 = await upsertAgentFactInDb(scopeA, {
      category: 'contact',
      factKey: 'brother',
      factValue: '@david (david.iwallet.sui)',
      importance: 5,
      source: 'explicit_tool',
    });
    assert.equal(f1.factKey, 'contact:brother');
    assert.equal(f1.factValue, '@david (david.iwallet.sui)');

    const f2 = await upsertAgentFactInDb(scopeA, {
      category: 'preference',
      factKey: 'default_send_asset',
      factValue: 'USDC',
      importance: 4,
      source: 'explicit_tool',
    });
    assert.equal(f2.factKey, 'preference:default_send_asset');

    const factsA = await listAgentFactsFromDb(scopeA);
    const factsB = await listAgentFactsFromDb(scopeB);
    console.log(`Scope A SQL facts count: ${factsA.length} | Scope B SQL facts count: ${factsB.length}`);
    assert.equal(factsA.length, 2);
    assert.equal(factsB.length, 0, 'Cross-user SQL leak detected!');

    console.log('\n=== 3. Verifying Live 1536d OpenAI Embedding + Supabase pgvector HNSW RPC ===');
    const docVec = await embedMemoryText(
      'User accumulates GOLDMAN tokens on dips below 0.05 SUI ahead of Cetus DEX graduation.'
    );
    const insertedVec = await insertSemanticMemoryInDb(
      scopeA,
      {
        memoryType: 'strategy',
        content:
          'User accumulates GOLDMAN tokens on dips below 0.05 SUI ahead of Cetus DEX graduation.',
        summary: 'GOLDMAN dip-accumulation strategy',
        tags: ['goldman', 'cetus'],
        importance: 5,
      },
      docVec
    );
    console.log('Inserted pgvector row id:', insertedVec.id);

    const queryVec = await embedMemoryText('What is my GOLDMAN token strategy?');
    const hitsA = await searchSemanticMemoriesInDb(scopeA, queryVec, { topK: 5, threshold: 0.35 });
    const hitsB = await searchSemanticMemoriesInDb(scopeB, queryVec, { topK: 5, threshold: 0.1 });

    console.log(
      `Scope A pgvector hits: ${hitsA.length} (top similarity=${hitsA[0]?.similarity?.toFixed(4)}, hybridScore=${hitsA[0]?.hybridScore?.toFixed(4)})`
    );
    console.log(`Scope B pgvector hits: ${hitsB.length}`);
    assert.equal(hitsA.length, 1);
    assert.ok((hitsA[0].similarity ?? 0) > 0.55, 'Expected strong semantic cosine similarity');
    assert.equal(hitsB.length, 0, 'Cross-user pgvector leak detected!');

    console.log('\n✅ LIVE SUPABASE SQL FACTS + PGVECTOR HNSW ROUNDTRIP & ISOLATION VERIFIED!');
  } finally {
    console.log('\n=== 4. Cleaning Up Disposable Verification Scopes ===');
    const cleanedA = await purgeAgentMemoriesInDb({ agentIdentityId: scopeA.agentIdentityId });
    const cleanedB = await purgeAgentMemoriesInDb({ agentIdentityId: scopeB.agentIdentityId });
    console.log('Purged Scope A:', cleanedA, '| Purged Scope B:', cleanedB);
  }
}

await main();
