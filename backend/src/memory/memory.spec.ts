import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHybridMemoryScore,
  cosineSimilarity,
  EMBEDDING_DIMENSIONS,
  formatPgVectorLiteral,
  normalizeVector,
  parsePgVectorLiteral,
} from './embedding.service.js';
import {
  assertSafeMemoryText,
  buildAgentMemoryScopeFromResolved,
  computeSemanticContentHash,
  containsSensitiveSecretMaterial,
  normalizeFactCategory,
  normalizeFactKey,
} from './memory.scope.js';
import { formatMemoryPromptBlock } from './memory.service.js';
import { InMemoryScopedMemoryBank } from './memory.store.js';
import { MCP_TOOLS, MEMORY_TOOLS } from '../mcp/tools/index.js';
import { runToolInIsolatedSessionSubprocess } from '../mcp/worker/session-runner.js';

function syntheticBasisVector(axisIndex: number, secondaryIndex?: number): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  vec[axisIndex % EMBEDDING_DIMENSIONS] = 1.0;
  if (secondaryIndex !== undefined) {
    vec[secondaryIndex % EMBEDDING_DIMENSIONS] = 0.5;
  }
  return normalizeVector(vec);
}

describe('Per-Agent -> Per-User Memory Scope Isolation', () => {
  it('binds verified agent vault strictly to its owning user and blocks cross-user agent hijacking', () => {
    const userAScope = buildAgentMemoryScopeFromResolved({
      user: {
        address: '0xAAAA000000000000000000000000000000000000000000000000000000000001',
        gmail: 'alice@example.com',
        agentId: '0x1111000000000000000000000000000000000000000000000000000000000001',
        agentName: 'alice_agent',
      },
      agentRow: {
        identity_id: '0x1111000000000000000000000000000000000000000000000000000000000001',
        user_address: '0xAAAA000000000000000000000000000000000000000000000000000000000001',
        authorized_gmail: 'alice@example.com',
        suins_name: 'alice.iwallet.sui',
      },
    });

    assert.equal(
      userAScope.agentIdentityId,
      '0x1111000000000000000000000000000000000000000000000000000000000001'
    );
    assert.equal(
      userAScope.userKey,
      '0xaaaa000000000000000000000000000000000000000000000000000000000001'
    );
    assert.equal(userAScope.agentLabel, 'alice.iwallet.sui');

    // User B cannot inherit User A's agentRow if ownership does not match
    const userBWithForeignRow = buildAgentMemoryScopeFromResolved({
      user: {
        address: '0xBBBB000000000000000000000000000000000000000000000000000000000002',
        gmail: 'bob@example.com',
      },
      agentRow: {
        identity_id: '0x1111000000000000000000000000000000000000000000000000000000000001',
        user_address: '0xAAAA000000000000000000000000000000000000000000000000000000000001',
        authorized_gmail: 'alice@example.com',
      },
    });

    assert.notEqual(userBWithForeignRow.agentIdentityId, userAScope.agentIdentityId);
    assert.equal(
      userBWithForeignRow.agentIdentityId,
      'unassigned:0xbbbb000000000000000000000000000000000000000000000000000000000002'
    );
  });

  it('keeps SQL facts and vector memories completely disjoint across users and across rotated agents', () => {
    const bank = new InMemoryScopedMemoryBank();

    const aliceAgent1 = buildAgentMemoryScopeFromResolved({
      user: {
        address: '0xaaaa1',
        gmail: 'alice@example.com',
        agentId: '0xagent_alice_1',
      },
    });
    const aliceAgent2 = buildAgentMemoryScopeFromResolved({
      user: {
        address: '0xaaaa1',
        gmail: 'alice@example.com',
        agentId: '0xagent_alice_2',
      },
    });
    const davidAgent = buildAgentMemoryScopeFromResolved({
      user: {
        address: '0xdddd1',
        gmail: 'david@example.com',
        agentId: '0xagent_david_1',
      },
    });

    bank.upsertFact(aliceAgent1, {
      category: 'contact',
      factKey: 'brother',
      factValue: '@david (david.iwallet.sui)',
      importance: 5,
    });
    bank.upsertFact(davidAgent, {
      category: 'contact',
      factKey: 'brother',
      factValue: '@chinedu (chinedu.iwallet.sui)',
      importance: 5,
    });

    const goldmanVec = syntheticBasisVector(10, 11);
    const suiVec = syntheticBasisVector(40, 41);

    bank.insertSemantic(
      aliceAgent1,
      {
        memoryType: 'strategy',
        content: 'Alice accumulates GOLDMAN tokens below 0.05 SUI before Cetus graduation.',
        importance: 5,
      },
      goldmanVec
    );
    bank.insertSemantic(
      davidAgent,
      {
        memoryType: 'strategy',
        content: 'David only holds native SUI and USDC and never buys memecoins.',
        importance: 5,
      },
      goldmanVec // Even with an identical query vector, scopes must NEVER cross-contaminate!
    );
    bank.insertSemantic(
      aliceAgent2,
      {
        memoryType: 'preference',
        content: 'Alice rotated vault prefers concise voice receipts.',
        importance: 3,
      },
      suiVec
    );

    // 1) Alice Agent 1 sees ONLY Alice Agent 1's brother & GOLDMAN memory
    const aliceFacts = bank.listFacts(aliceAgent1);
    assert.equal(aliceFacts.length, 1);
    assert.equal(aliceFacts[0].factKey, 'contact:brother');
    assert.equal(aliceFacts[0].factValue, '@david (david.iwallet.sui)');

    const aliceVecHits = bank.searchSemantic(aliceAgent1, goldmanVec, { threshold: 0.5 });
    assert.equal(aliceVecHits.length, 1);
    assert.match(aliceVecHits[0].content, /Alice accumulates GOLDMAN/);

    // 2) David sees ONLY David's brother & David's semantic memory
    const davidFacts = bank.listFacts(davidAgent);
    assert.equal(davidFacts.length, 1);
    assert.equal(davidFacts[0].factValue, '@chinedu (chinedu.iwallet.sui)');

    const davidVecHits = bank.searchSemantic(davidAgent, goldmanVec, { threshold: 0.5 });
    assert.equal(davidVecHits.length, 1);
    assert.match(davidVecHits[0].content, /David only holds native SUI/);

    // 3) Alice Agent 2 (rotated vault) has its own isolated slate
    assert.equal(bank.listFacts(aliceAgent2).length, 0);
    assert.equal(bank.searchSemantic(aliceAgent2, goldmanVec, { threshold: 0.5 }).length, 0);

    // 4) Deleting Alice Agent 1 purges ONLY Alice Agent 1, leaving Alice Agent 2 and David intact
    const purged = bank.purgeAgent('0xagent_alice_1');
    assert.deepEqual(purged, { deletedFacts: 1, deletedSemantic: 1 });
    assert.equal(bank.listFacts(aliceAgent1).length, 0);
    assert.equal(bank.searchSemantic(aliceAgent1, goldmanVec, { threshold: 0.1 }).length, 0);
    assert.equal(bank.listFacts(davidAgent).length, 1);
    assert.equal(bank.searchSemantic(aliceAgent2, suiVec, { threshold: 0.5 }).length, 1);
  });

  it('atomically overwrites updated SQL facts on key collision and deduplicates identical semantic memories', () => {
    const bank = new InMemoryScopedMemoryBank();
    const scope = buildAgentMemoryScopeFromResolved({
      user: { address: '0x1234', gmail: 'u@example.com', agentId: '0x9999' },
    });

    bank.upsertFact(scope, {
      category: 'preference',
      factKey: 'default_send_asset',
      factValue: 'SUI',
    });
    bank.upsertFact(scope, {
      category: 'preference',
      factKey: 'default_send_asset',
      factValue: 'USDC',
    });

    const facts = bank.listFacts(scope);
    assert.equal(facts.length, 1);
    assert.equal(facts[0].factKey, 'preference:default_send_asset');
    assert.equal(facts[0].factValue, 'USDC');

    const vec = syntheticBasisVector(7);
    const m1 = bank.insertSemantic(
      scope,
      { memoryType: 'preference', content: 'User prefers sending USDC on Fridays.', importance: 3 },
      vec
    );
    const m2 = bank.insertSemantic(
      scope,
      {
        memoryType: 'preference',
        content: '  user prefers sending usdc on fridays. ',
        importance: 5,
      },
      vec
    );
    assert.equal(m1.id, m2.id);
    assert.equal(m2.importance, 5);
  });
});

describe('Vector Math, pgvector Serialization, Secret Redaction & Prompt Formatting', () => {
  it('round-trips pgvector literals and ranks closer + higher-importance memories ahead', () => {
    const vA = syntheticBasisVector(0, 1);
    const vNear = syntheticBasisVector(0, 2);
    const vOrthogonal = syntheticBasisVector(55);

    const literal = formatPgVectorLiteral(vA);
    const parsed = parsePgVectorLiteral(literal);
    assert.equal(parsed.length, EMBEDDING_DIMENSIONS);
    assert.ok(cosineSimilarity(vA, parsed) > 0.99999);
    assert.ok(cosineSimilarity(vA, vNear) > 0.75);
    assert.equal(cosineSimilarity(vA, vOrthogonal), 0);

    const highScore = computeHybridMemoryScore({
      similarity: 0.85,
      importance: 5,
      createdAtIso: new Date().toISOString(),
    });
    const lowScore = computeHybridMemoryScore({
      similarity: 0.85,
      importance: 1,
      createdAtIso: new Date(Date.now() - 30 * 86400 * 1000).toISOString(),
    });
    assert.ok(highScore > lowScore);
  });

  it('blocks secret keys, JWTs, backup files, and zk_secret strings from entering memory', () => {
    assert.equal(
      containsSensitiveSecretMaterial('suiprivkey1qp3w5g8v9m0abcde1234567890abcdefghijklmno'),
      true
    );
    assert.equal(containsSensitiveSecretMaterial('zk_secret: 918273918273918273'), true);
    assert.equal(
      containsSensitiveSecretMaterial(
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890defghijk'
      ),
      true
    );
    assert.throws(
      () => assertSafeMemoryText('My backup passphrase=supersecret123'),
      /MEMORY_SECRET_BLOCKED/
    );
    assert.equal(
      assertSafeMemoryText('Send 2 USDC to @david every Friday'),
      'Send 2 USDC to @david every Friday'
    );
  });

  it('normalizes fact keys, content hashes, and formats prompt blocks cleanly', () => {
    assert.equal(normalizeFactCategory('Person'), 'contact');
    assert.equal(normalizeFactKey('@Brother Name!', 'contact'), 'contact:brother_name');
    assert.equal(
      computeSemanticContentHash('Hello   World'),
      computeSemanticContentHash('hello world')
    );

    const scope = buildAgentMemoryScopeFromResolved({
      user: { address: '0xabc', gmail: 'g@test.com', agentId: '0xdef' },
    });
    const block = formatMemoryPromptBlock({
      scope,
      facts: [
        {
          id: 1,
          agentIdentityId: scope.agentIdentityId,
          userKey: scope.userKey,
          category: 'contact',
          factKey: 'contact:brother',
          factValue: '@david (david.iwallet.sui)',
          confidence: 1,
          importance: 5,
          pinned: true,
          source: 'explicit_tool',
          metadata: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
      semanticMemories: [
        {
          id: 2,
          agentIdentityId: scope.agentIdentityId,
          userKey: scope.userKey,
          memoryType: 'strategy',
          content: 'Accumulates GOLDMAN below 0.05 SUI.',
          summary: 'GOLDMAN thesis',
          tags: ['goldman'],
          importance: 4,
          accessCount: 1,
          similarity: 0.91,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    assert.match(block, /KNOWN EXACT USER FACTS \(SQL\)/);
    assert.match(block, /contact:brother = @david/);
    assert.match(block, /RELEVANT CONTEXTUAL UNDERSTANDING \(VECTOR\)/);
    assert.match(block, /91% match/);
  });

  it('registers all 5 memory & voice persona MCP tools and executes list_user_facts in an isolated user subprocess', async () => {
    const names = MEMORY_TOOLS.map((t) => t.name);
    assert.deepEqual(names, [
      'remember_user_fact',
      'recall_agent_memory',
      'list_user_facts',
      'forget_user_memory',
      'update_voice_persona',
    ]);
    assert.ok(MCP_TOOLS.length >= 35);

    const { result } = await runToolInIsolatedSessionSubprocess({
      sessionId: `memtest-${Date.now()}`,
      user: {
        address: '0xaaaa000000000000000000000000000000000000000000000000000000000099',
        gmail: 'memtest@example.com',
        sub: 'memtest@example.com',
        kind: 'user',
        method: 'google',
        agentId: '0x1111000000000000000000000000000000000000000000000000000000000099',
      },
      toolName: 'list_user_facts',
      args: { limit: 5 },
      autoSpinDown: true,
    });

    assert.ok(Array.isArray(result.content));
    const parsed = JSON.parse((result.content[0] as { text: string }).text);
    // Either schemaReady=false (graceful degradation pre-migration) or scoped facts array (post-migration)
    assert.ok(Array.isArray(parsed.facts));
    if (parsed.scope) {
      assert.equal(
        parsed.scope.agentIdentityId,
        '0x1111000000000000000000000000000000000000000000000000000000000099'
      );
      assert.equal(
        parsed.scope.userKey,
        '0xaaaa000000000000000000000000000000000000000000000000000000000099'
      );
    }
  });
});
