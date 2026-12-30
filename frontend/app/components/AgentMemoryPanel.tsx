'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  addAgentMemoryFact,
  type AgentMemoryFactItem,
  type AgentMemorySnapshot,
  type AgentSemanticMemoryItem,
  clearAllAgentMemory,
  deleteAgentMemoryFact,
  deleteAgentSemanticMemory,
  fetchAgentMemorySnapshot,
  searchAgentMemory,
} from '../lib/googleAuth';
import {
  loadSettingsWorkspace,
  resolveWorkspaceUserKey,
  saveSettingsWorkspace,
} from '../lib/workspaceState';

interface AgentMemoryPanelProps {
  isOpen: boolean;
  agentHandle?: string | null;
  userStorageKey?: string | null;
}

const CATEGORIES = [
  { value: 'contact', label: 'Contact' },
  { value: 'preference', label: 'Preference' },
  { value: 'trading_rule', label: 'Trading Rule' },
  { value: 'goal', label: 'Goal' },
  { value: 'bookmark', label: 'Bookmark' },
  { value: 'general', label: 'General' },
];

export default function AgentMemoryPanel({
  isOpen,
  agentHandle,
  userStorageKey,
}: AgentMemoryPanelProps) {
  const effectiveUserKey = userStorageKey || resolveWorkspaceUserKey();
  const initialSaved =
    typeof window !== 'undefined' ? loadSettingsWorkspace(effectiveUserKey)?.memoryPanel : undefined;

  const [snapshot, setSnapshot] = useState<AgentMemorySnapshot | null>(
    () => (initialSaved?.cachedSnapshot as AgentMemorySnapshot | null) || null
  );
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'facts' | 'vector'>(
    () => (initialSaved?.activeTab === 'vector' ? 'vector' : 'facts')
  );
  const [searchQuery, setSearchQuery] = useState(() => initialSaved?.searchQuery || '');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<{
    facts: AgentMemoryFactItem[];
    semanticMemories: AgentSemanticMemoryItem[];
  } | null>(null);

  const [showAddForm, setShowAddForm] = useState(() => Boolean(initialSaved?.showAddForm));
  const [category, setCategory] = useState(() => initialSaved?.category || 'contact');
  const [factKey, setFactKey] = useState(() => initialSaved?.factKey || '');
  const [factValue, setFactValue] = useState(() => initialSaved?.factValue || '');
  const [semanticContext, setSemanticContext] = useState(
    () => initialSaved?.semanticContext || ''
  );
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const data = await fetchAgentMemorySnapshot();
      setSnapshot(data);
      saveSettingsWorkspace(effectiveUserKey, {
        memoryPanel: { cachedSnapshot: data as unknown as Record<string, any> },
      });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not load agent memory');
    } finally {
      setLoading(false);
    }
  }, [effectiveUserKey]);

  useEffect(() => {
    const saved = loadSettingsWorkspace(effectiveUserKey)?.memoryPanel;
    if (!saved) return;
    if (saved.activeTab === 'facts' || saved.activeTab === 'vector') {
      setActiveTab(saved.activeTab);
    }
    if (typeof saved.searchQuery === 'string') setSearchQuery(saved.searchQuery);
    if (typeof saved.showAddForm === 'boolean') setShowAddForm(saved.showAddForm);
    if (typeof saved.category === 'string' && saved.category) setCategory(saved.category);
    if (typeof saved.factKey === 'string') setFactKey(saved.factKey);
    if (typeof saved.factValue === 'string') setFactValue(saved.factValue);
    if (typeof saved.semanticContext === 'string') setSemanticContext(saved.semanticContext);
    if (saved.cachedSnapshot) {
      setSnapshot((prev) => prev || (saved.cachedSnapshot as AgentMemorySnapshot));
    }
  }, [effectiveUserKey]);

  useEffect(() => {
    saveSettingsWorkspace(effectiveUserKey, {
      memoryPanel: {
        activeTab,
        searchQuery,
        showAddForm,
        category,
        factKey,
        factValue,
        semanticContext,
      },
    });
  }, [
    effectiveUserKey,
    activeTab,
    searchQuery,
    showAddForm,
    category,
    factKey,
    factValue,
    semanticContext,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    setConfirmClear(false);
    void loadSnapshot();
    const persistedQuery = (
      loadSettingsWorkspace(effectiveUserKey)?.memoryPanel?.searchQuery || ''
    ).trim();
    if (persistedQuery) {
      searchAgentMemory(persistedQuery)
        .then((res) => setSearchResults(res))
        .catch(() => {});
    }
  }, [isOpen, loadSnapshot, effectiveUserKey]);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setStatusMsg(null);
    try {
      const res = await searchAgentMemory(q);
      setSearchResults(res);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Memory search failed');
    } finally {
      setSearching(false);
    }
  }

  async function handleAddFact(e: React.FormEvent) {
    e.preventDefault();
    if (!factKey.trim() || !factValue.trim()) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      await addAgentMemoryFact({
        category,
        factKey: factKey.trim(),
        factValue: factValue.trim(),
        ...(semanticContext.trim() ? { semanticContext: semanticContext.trim() } : {}),
      });
      setFactKey('');
      setFactValue('');
      setSemanticContext('');
      setShowAddForm(false);
      setSearchResults(null);
      await loadSnapshot();
      setStatusMsg('✓ Saved to your Agent -> User memory');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to save fact');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteFact(id: number) {
    try {
      await deleteAgentMemoryFact(id);
      setSearchResults((prev) =>
        prev ? { ...prev, facts: prev.facts.filter((f) => f.id !== id) } : null
      );
      await loadSnapshot();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function handleDeleteSemantic(id: number) {
    try {
      await deleteAgentSemanticMemory(id);
      setSearchResults((prev) =>
        prev
          ? { ...prev, semanticMemories: prev.semanticMemories.filter((m) => m.id !== id) }
          : null
      );
      await loadSnapshot();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function handleClearAll() {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setSaving(true);
    try {
      await clearAllAgentMemory();
      setConfirmClear(false);
      setSearchResults(null);
      await loadSnapshot();
      setStatusMsg('✓ Cleared all SQL facts and vector memories for this agent');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Clear failed');
    } finally {
      setSaving(false);
    }
  }

  const displayedFacts = searchResults ? searchResults.facts : snapshot?.facts || [];
  const displayedVector = searchResults
    ? searchResults.semanticMemories
    : snapshot?.semanticMemories || [];

  return (
    <div
      style={{
        background: 'var(--hig-surface)',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        borderRadius: 14,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 9,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: '#fff1ec' }}>
            Saved Details &amp; Notes
          </span>
          {agentHandle && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--hig-tint-soft)',
                border: '1px solid var(--hig-tint-border)',
                color: 'var(--hig-tint)',
              }}
            >
              {agentHandle}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            disabled={snapshot?.schemaReady === false}
            style={{
              background: 'rgba(251, 52, 1, 0.2)',
              border: '1px solid var(--hig-tint-border)',
              color: '#fff1ec',
              borderRadius: 7,
              padding: '4px 10px',
              fontSize: 11,
              fontWeight: 600,
              cursor: snapshot?.schemaReady === false ? 'not-allowed' : 'pointer',
            }}
          >
            {showAddForm ? 'Cancel' : '+ Add'}
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={loading}
            style={{
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              color: 'var(--hig-label-secondary)',
              borderRadius: 7,
              padding: '3px 7px',
              fontSize: 10.5,
              cursor: 'pointer',
            }}
            title="Refresh memory"
          >
            {loading ? '...' : '↻'}
          </button>
        </div>
      </div>

      <div style={{ fontSize: 11.5, color: 'rgba(255, 221, 209, 0.72)', lineHeight: 1.45 }}>
        Contacts, preferences, and helpful notes your assistant remembers privately for you.
      </div>

      {snapshot && !snapshot.schemaReady && (
        <div
          style={{
            background: 'var(--hig-tint-soft)',
            border: '1px solid var(--hig-tint-border)',
            borderRadius: 9,
            padding: '8px 10px',
            fontSize: 10.5,
            color: 'var(--hig-tint)',
            lineHeight: 1.45,
          }}
        >
          <strong>SQL Migration Pending:</strong>{' '}
          {snapshot.missingReason ||
            'Run backend/supabase/migrations/20261119_agent_user_memory.sql once in Supabase SQL Editor.'}
        </div>
      )}

      {showAddForm && snapshot?.schemaReady !== false && (
        <form
          onSubmit={handleAddFact}
          style={{
            background: 'var(--hig-surface-secondary)',
            border: '1px solid var(--hig-separator)',
            borderRadius: 10,
            padding: 9,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              style={{
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 7,
                padding: '5px 7px',
                color: 'var(--hig-label)',
                fontSize: 11,
              }}
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={factKey}
              onChange={(e) => setFactKey(e.target.value)}
              placeholder="Key (e.g. brother, default_asset)"
              style={{
                flex: 1,
                minWidth: 120,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 7,
                padding: '5px 8px',
                color: 'var(--hig-label)',
                fontSize: 11,
              }}
            />
          </div>
          <input
            type="text"
            value={factValue}
            onChange={(e) => setFactValue(e.target.value)}
            placeholder="Exact fact value (e.g. @david, USDC)"
            style={{
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 7,
              padding: '5px 8px',
              color: 'var(--hig-label)',
              fontSize: 11,
            }}
          />
          <input
            type="text"
            value={semanticContext}
            onChange={(e) => setSemanticContext(e.target.value)}
            placeholder="Optional note (e.g. Send family gifts in USDC)"
            style={{
              background: 'var(--hig-surface-secondary)',
              border: '1px solid var(--hig-separator)',
              borderRadius: 7,
              padding: '5px 8px',
              color: 'var(--hig-label-secondary)',
              fontSize: 11,
            }}
          />
          <button
            type="submit"
            disabled={saving || !factKey.trim() || !factValue.trim()}
            style={{
              alignSelf: 'flex-end',
              background: '#d42b00',
              border: '1px solid #d42b00',
              color: '#ffffff',
              borderRadius: 7,
              padding: '5px 12px',
              fontSize: 11,
              fontWeight: 600,
              cursor: saving ? 'wait' : 'pointer',
            }}
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </form>
      )}

      {snapshot?.schemaReady !== false && (
        <>
          <form onSubmit={handleSearch} style={{ display: 'flex', gap: 6 }}>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (!e.target.value.trim()) setSearchResults(null);
              }}
              placeholder="Search contacts, notes, or preferences (e.g. who is my brother?)"
              style={{
                flex: 1,
                background: 'var(--hig-surface-secondary)',
                border: '1px solid var(--hig-separator)',
                borderRadius: 8,
                padding: '5px 9px',
                color: 'var(--hig-label)',
                fontSize: 11,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              disabled={searching}
              style={{
                background: 'var(--hig-tint-soft)',
                border: '1px solid var(--hig-tint-border)',
                color: 'var(--hig-tint)',
                borderRadius: 8,
                padding: '5px 11px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {searching ? '...' : 'Search'}
            </button>
          </form>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setActiveTab('facts')}
                style={{
                  background:
                    activeTab === 'facts' ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.04)',
                  border:
                    activeTab === 'facts'
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid rgba(255,255,255,0.1)',
                  color: activeTab === 'facts' ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                  borderRadius: 999,
                  padding: '5px 11px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Saved Details · {displayedFacts.length}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('vector')}
                style={{
                  background:
                    activeTab === 'vector' ? 'var(--hig-tint-soft)' : 'rgba(255,255,255,0.04)',
                  border:
                    activeTab === 'vector'
                      ? '1px solid var(--hig-tint-border)'
                      : '1px solid rgba(255,255,255,0.1)',
                  color: activeTab === 'vector' ? 'var(--hig-label)' : 'var(--hig-label-secondary)',
                  borderRadius: 999,
                  padding: '5px 11px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Notes &amp; Context · {displayedVector.length}
              </button>
            </div>

            {(displayedFacts.length > 0 || displayedVector.length > 0) && (
              <button
                type="button"
                onClick={() => void handleClearAll()}
                disabled={saving}
                style={{
                  background: confirmClear ? 'rgba(239, 68, 68, 0.25)' : 'transparent',
                  border: confirmClear ? '1px solid rgba(248, 113, 113, 0.5)' : 'none',
                  color: confirmClear ? '#fecaca' : 'rgba(248, 113, 113, 0.8)',
                  borderRadius: 6,
                  padding: confirmClear ? '2px 7px' : '2px 4px',
                  fontSize: 10,
                  cursor: 'pointer',
                }}
              >
                {confirmClear ? 'Confirm Clear All?' : 'Clear Memory'}
              </button>
            )}
          </div>

          <div
            className="iwallet-settings-scroll"
            style={{
              maxHeight: 280,
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {loading && !snapshot ? (
              <div
                role="status"
                aria-label="Loading saved memory"
                style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '4px 0' }}
              >
                {[0, 1, 2].map((row) => (
                  <div
                    key={row}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 10,
                      border: '1px solid var(--iw-border, #e5e7eb)',
                    }}
                  >
                    <div className="iw-shimmer" style={{ width: row === 1 ? 68 : 84, height: 10, borderRadius: 999, flexShrink: 0 }} />
                    <div className="iw-shimmer" style={{ flex: 1, height: 11, borderRadius: 6 }} />
                  </div>
                ))}
              </div>
            ) : activeTab === 'facts' ? (
              displayedFacts.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', padding: '6px 2px' }}>
                  No saved details yet. Tell your assistant e.g.{' '}
                  <em>&ldquo;Remember @david is my brother&rdquo;</em> or click <strong>+ Add</strong>.
                </div>
              ) : (
                displayedFacts.map((f) => (
                  <div
                    key={f.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      background: 'var(--hig-surface-secondary)',
                      border: '1px solid var(--hig-separator)',
                      borderRadius: 8,
                      padding: '5px 8px',
                      fontSize: 11,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <span
                        style={{
                          color: '#a5b4fc',
                          fontFamily: 'monospace',
                          fontSize: 10.5,
                          marginRight: 6,
                        }}
                      >
                        {f.factKey}
                      </span>
                      <span style={{ color: 'var(--hig-label)', wordBreak: 'break-word' }}>{f.factValue}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteFact(f.id)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--hig-label-tertiary)',
                        cursor: 'pointer',
                        fontSize: 13,
                        lineHeight: 1,
                        padding: '0 3px',
                      }}
                      title="Forget fact"
                    >
                      ×
                    </button>
                  </div>
                ))
              )
            ) : displayedVector.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--hig-label-tertiary)', padding: '6px 2px' }}>
                No saved notes yet. Helpful details are remembered automatically as you chat.
              </div>
            ) : (
              displayedVector.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 8,
                    background: 'var(--hig-surface-secondary)',
                    border: '1px solid var(--hig-separator)',
                    borderRadius: 8,
                    padding: '6px 8px',
                    fontSize: 11,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1, lineHeight: 1.4 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 2 }}>
                      <span
                        style={{
                          fontSize: 9.5,
                          textTransform: 'uppercase',
                          letterSpacing: '0.06em',
                          color: '#a5b4fc',
                        }}
                      >
                        {m.memoryType}
                      </span>
                      {m.similarity !== undefined && (
                        <span style={{ fontSize: 9.5, color: 'var(--hig-green)' }}>
                          {Math.round(m.similarity * 100)}% match
                        </span>
                      )}
                    </div>
                    <div style={{ color: 'var(--hig-label)', wordBreak: 'break-word' }}>{m.content}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSemantic(m.id)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--hig-label-tertiary)',
                      cursor: 'pointer',
                      fontSize: 13,
                      lineHeight: 1,
                      padding: '0 3px',
                    }}
                    title="Delete semantic memory"
                  >
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
        </>
      )}

      {statusMsg && (
        <div
          style={{
            fontSize: 10.5,
            color: statusMsg.startsWith('✓') ? 'var(--hig-green)' : 'var(--hig-red)',
          }}
        >
          {statusMsg}
        </div>
      )}
    </div>
  );
}
