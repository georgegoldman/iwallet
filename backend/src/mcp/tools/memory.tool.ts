import { z } from 'zod';
import {
  normalizeFactCategory,
  normalizeSemanticMemoryType,
  resolveAgentMemoryScope,
} from '../../memory/memory.scope.js';
import {
  rememberFactAndUnderstanding,
  searchHybridAgentMemory,
} from '../../memory/memory.service.js';
import {
  checkMemorySchemaReady,
  deleteAgentFactFromDb,
  deleteSemanticMemoryFromDb,
  listAgentFactsFromDb,
} from '../../memory/memory.store.js';
import { saveUserVoicePersonaToDb } from '../../user_data.js';
import { defineTool, asText, asError, type McpToolDefinition } from './types.js';

export const MEMORY_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'remember_user_fact',
    agent: 'memory',
    risk: 'S',
    description:
      'Saves a personalized fact (contact alias, preference, trading rule, profile detail, goal, or Sui object bookmark) strictly into this Agent -> User SQL fact store, and optionally embeds a semantic understanding note into pgvector.',
    schema: {
      category: z
        .enum([
          'contact',
          'preference',
          'trading_rule',
          'profile',
          'bookmark',
          'goal',
          'general',
        ])
        .default('general')
        .describe('Fact category (e.g. contact for "@david is my brother", preference, trading_rule)'),
      factKey: z
        .string()
        .describe('Concise key slug, e.g. "brother", "default_send_asset", "max_slippage"'),
      factValue: z
        .string()
        .describe('Exact value to remember, e.g. "@david (david.iwallet.sui)", "USDC", "1%"'),
      semanticContext: z
        .string()
        .optional()
        .describe(
          'Optional self-contained sentence explaining the broader meaning/context for vector semantic search'
        ),
      importance: z
        .number()
        .int()
        .min(1)
        .max(5)
        .default(4)
        .describe('Importance weight from 1 (minor) to 5 (critical rule/relationship)'),
    },
    handler: async ({ category, factKey, factValue, semanticContext, importance }, user) => {
      try {
        const readiness = await checkMemorySchemaReady();
        if (!readiness.schemaReady) {
          return asText({
            saved: false,
            schemaReady: false,
            reason: readiness.missingReason,
          });
        }

        const saved = await rememberFactAndUnderstanding(user, {
          category: normalizeFactCategory(category),
          factKey,
          factValue,
          importance,
          pinned: true,
          source: 'explicit_tool',
          semanticContext: semanticContext || null,
        });

        return asText({
          saved: true,
          scope: {
            agentIdentityId: saved.scope.agentIdentityId,
            userKey: saved.scope.userKey,
          },
          fact: saved.fact,
          semanticMemory: saved.semanticMemory,
        });
      } catch (error) {
        return asError('Error saving user fact to memory', error);
      }
    },
  }),

  defineTool({
    name: 'recall_agent_memory',
    agent: 'memory',
    risk: 'R',
    readOnly: true,
    description:
      'Searches this Agent -> User personal memory across BOTH the pgvector semantic understanding store (embedding similarity) AND the relational SQL fact store.',
    schema: {
      query: z
        .string()
        .describe('Natural-language question or topic to recall (e.g. "brother", "GOLDMAN strategy")'),
      category: z
        .enum([
          'contact',
          'preference',
          'trading_rule',
          'profile',
          'bookmark',
          'goal',
          'general',
        ])
        .optional(),
      memoryType: z
        .enum(['episodic', 'preference', 'relationship', 'strategy', 'context'])
        .optional(),
      limit: z.number().int().min(1).max(20).default(8),
    },
    handler: async ({ query, category, memoryType, limit }, user) => {
      try {
        const readiness = await checkMemorySchemaReady();
        if (!readiness.schemaReady) {
          return asText({
            schemaReady: false,
            reason: readiness.missingReason,
            facts: [],
            semanticMemories: [],
          });
        }

        const results = await searchHybridAgentMemory(user, {
          query,
          category: category ? normalizeFactCategory(category) : undefined,
          memoryType: memoryType ? normalizeSemanticMemoryType(memoryType) : undefined,
          limit,
        });

        return asText({
          scope: {
            agentIdentityId: results.scope.agentIdentityId,
            userKey: results.scope.userKey,
          },
          facts: results.facts,
          semanticMemories: results.semanticMemories,
        });
      } catch (error) {
        return asError('Error recalling agent memory', error);
      }
    },
  }),

  defineTool({
    name: 'list_user_facts',
    agent: 'memory',
    risk: 'R',
    readOnly: true,
    description:
      'Lists all structured SQL facts currently stored exclusively for this Agent -> User pair (contacts, preferences, trading rules, goals, bookmarks).',
    schema: {
      category: z
        .enum([
          'contact',
          'preference',
          'trading_rule',
          'profile',
          'bookmark',
          'goal',
          'general',
        ])
        .optional(),
      limit: z.number().int().min(1).max(100).default(40),
    },
    handler: async ({ category, limit }, user) => {
      try {
        const scope = await resolveAgentMemoryScope(user);
        const readiness = await checkMemorySchemaReady();
        if (!readiness.schemaReady) {
          return asText({
            schemaReady: false,
            reason: readiness.missingReason,
            facts: [],
          });
        }
        const facts = await listAgentFactsFromDb(scope, {
          category: category ? normalizeFactCategory(category) : undefined,
          limit,
        });
        return asText({
          scope: {
            agentIdentityId: scope.agentIdentityId,
            userKey: scope.userKey,
          },
          count: facts.length,
          facts,
        });
      } catch (error) {
        return asError('Error listing user facts', error);
      }
    },
  }),

  defineTool({
    name: 'forget_user_memory',
    agent: 'memory',
    risk: 'S',
    description:
      'Deletes a specific SQL fact (by factKey or factId) and/or semantic vector memory (by semanticId) from this Agent -> User memory when the user asks to forget or remove outdated info.',
    schema: {
      factKey: z
        .string()
        .optional()
        .describe('Fact key or slug to delete (e.g. "contact:brother" or "brother")'),
      factId: z.number().int().optional().describe('Numeric SQL fact ID to delete'),
      semanticId: z.number().int().optional().describe('Numeric semantic vector memory ID to delete'),
    },
    handler: async ({ factKey, factId, semanticId }, user) => {
      try {
        const scope = await resolveAgentMemoryScope(user);
        let deletedFacts = 0;
        let deletedSemantic = 0;

        if (factId !== undefined || (factKey && factKey.trim())) {
          deletedFacts = await deleteAgentFactFromDb(scope, {
            id: factId,
            factKey,
          });
        }
        if (semanticId !== undefined) {
          deletedSemantic = await deleteSemanticMemoryFromDb(scope, semanticId);
        }

        return asText({
          ok: true,
          scope: {
            agentIdentityId: scope.agentIdentityId,
            userKey: scope.userKey,
          },
          deletedFacts,
          deletedSemantic,
        });
      } catch (error) {
        return asError('Error forgetting user memory', error);
      }
    },
  }),

  defineTool({
    name: 'update_voice_persona',
    agent: 'memory',
    risk: 'S',
    description:
      'Updates this user\'s personal Gemini Live voice timbre (masculine or feminine voice), diction/delivery style, English accent, or custom speaking persona instructions.',
    schema: {
      voiceName: z
        .enum(['Aoede', 'Kore', 'Leda', 'Zephyr', 'Charon', 'Orus', 'Fenrir', 'Puck'])
        .optional()
        .describe(
          'Specific Gemini voice: Masculine = Charon (deep/authoritative), Orus (crisp executive), Fenrir (confident/dynamic), Puck (friendly/upbeat). Feminine = Aoede (warm), Kore (poised), Leda (calm), Zephyr (energetic).'
        ),
      gender: z
        .enum(['masculine', 'feminine'])
        .optional()
        .describe('Desired voice timbre ("masculine" or "feminine") if the user asked by gender'),
      dictionStyle: z
        .enum([
          'conversational',
          'articulate_executive',
          'eloquent_refined',
          'concise_direct',
          'warm_casual',
        ])
        .optional()
        .describe('Desired diction and delivery style'),
      accentLocale: z
        .enum(['en-US', 'en-GB', 'en-AU', 'en-NG'])
        .optional()
        .describe('Desired English accent locale (en-US, en-GB, en-AU, or en-NG)'),
      customPersona: z
        .string()
        .optional()
        .describe('Optional personalized instruction for how Gemini should address or speak to this user'),
    },
    handler: async ({ voiceName, gender, dictionStyle, accentLocale, customPersona }, user) => {
      try {
        const updated = await saveUserVoicePersonaToDb(user.address, user.gmail, {
          ...(voiceName !== undefined ? { voiceName } : {}),
          ...(gender !== undefined ? { gender } : {}),
          ...(dictionStyle !== undefined ? { dictionStyle } : {}),
          ...(accentLocale !== undefined ? { accentLocale } : {}),
          ...(customPersona !== undefined ? { customPersona } : {}),
        });

        return asText({
          ok: true,
          status: 'VOICE_PERSONA_UPDATED',
          voicePersona: updated,
        });
      } catch (error) {
        return asError('Error updating voice & diction persona', error);
      }
    },
  }),
];
