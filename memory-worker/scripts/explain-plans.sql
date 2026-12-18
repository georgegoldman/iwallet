-- EXPLAIN QUERY PLAN for every hot Worker query. Run:  pnpm run explain   (wrangler d1 execute --local)
-- Each query must show SEARCH ... USING INDEX (no `SCAN agent_user_facts|agent_semantic_memories|chat_search_index`).
EXPLAIN QUERY PLAN SELECT * FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' ORDER BY importance DESC, updated_at DESC LIMIT 40;
EXPLAIN QUERY PLAN SELECT * FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND category = 'contact' ORDER BY importance DESC, updated_at DESC LIMIT 40;
EXPLAIN QUERY PLAN SELECT * FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND pinned = 1 ORDER BY importance DESC, updated_at DESC LIMIT 40;
EXPLAIN QUERY PLAN SELECT * FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND (fact_key LIKE '%x%' ESCAPE '\' OR fact_value LIKE '%x%' ESCAPE '\' OR category LIKE '%x%' ESCAPE '\') ORDER BY importance DESC, updated_at DESC LIMIT 10;
EXPLAIN QUERY PLAN INSERT INTO agent_user_facts (agent_identity_id, user_key, category, fact_key, fact_value, created_at, updated_at) VALUES ('a','u','c','k','v',1,1) ON CONFLICT (agent_identity_id, user_key, fact_key) DO UPDATE SET fact_value = excluded.fact_value RETURNING *;
EXPLAIN QUERY PLAN DELETE FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND id = 1 RETURNING id;
EXPLAIN QUERY PLAN DELETE FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND fact_key = 'k' RETURNING id;
EXPLAIN QUERY PLAN DELETE FROM agent_user_facts WHERE agent_identity_id = 'a' AND user_key = 'u' AND fact_key LIKE '%:k' ESCAPE '\' RETURNING id;
EXPLAIN QUERY PLAN DELETE FROM agent_user_facts WHERE agent_identity_id = 'a' RETURNING id;
EXPLAIN QUERY PLAN UPDATE OR IGNORE agent_user_facts SET agent_identity_id = 'n', user_key = 'o' WHERE agent_identity_id = 'unassigned:0x1' RETURNING id;

EXPLAIN QUERY PLAN SELECT id FROM agent_semantic_memories WHERE agent_identity_id = 'a' AND user_key = 'u' ORDER BY created_at DESC LIMIT 25;
EXPLAIN QUERY PLAN SELECT id FROM agent_semantic_memories WHERE agent_identity_id = 'a' AND user_key = 'u' AND id IN (1,2,3);
EXPLAIN QUERY PLAN INSERT INTO agent_semantic_memories (agent_identity_id, user_key, memory_type, content, content_hash, created_at) VALUES ('a','u','t','c','h',1) ON CONFLICT (agent_identity_id, user_key, content_hash) DO UPDATE SET content = excluded.content RETURNING id;
EXPLAIN QUERY PLAN UPDATE agent_semantic_memories SET last_accessed_at = 1 WHERE agent_identity_id = 'a' AND user_key = 'u' AND id IN (1,2);
EXPLAIN QUERY PLAN DELETE FROM agent_semantic_memories WHERE agent_identity_id = 'a' AND user_key = 'u' AND id = 1 RETURNING id;
EXPLAIN QUERY PLAN DELETE FROM agent_semantic_memories WHERE agent_identity_id = 'a' RETURNING id;
EXPLAIN QUERY PLAN DELETE FROM agent_semantic_memories WHERE agent_identity_id = 'a' AND user_key = 'u' RETURNING id;
EXPLAIN QUERY PLAN UPDATE OR IGNORE agent_semantic_memories SET agent_identity_id = 'n', user_key = 'o' WHERE agent_identity_id = 'unassigned:0x1' RETURNING id;

EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND i.lamport_clock < 99 AND 1 = 1 ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT 30;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND i.has_transaction = 1 ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT 30;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND i.has_chart = 1 ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT 30;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND EXISTS (SELECT 1 FROM json_each(i.tx_types) t WHERE t.value IN ('SWAP','BUY')) ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT 30;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND (EXISTS (SELECT 1 FROM json_each(i.tx_digests) d WHERE lower(d.value) LIKE 'abc%' ESCAPE '\') OR EXISTS (SELECT 1 FROM json_each(i.object_ids) o WHERE lower(o.value) LIKE 'abc%' ESCAPE '\')) ORDER BY i.lamport_clock DESC LIMIT 50;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND i.trigram_text LIKE '%ab%' ESCAPE '\' ORDER BY i.lamport_clock DESC, i.created_at_ms DESC LIMIT 200;
EXPLAIN QUERY PLAN SELECT i.node_id, -bm25(chat_search_fts, 0.0, 10.0, 4.0, 2.0) AS bm FROM chat_search_fts JOIN chat_search_index i ON i.doc_id = chat_search_fts.rowid WHERE chat_search_fts MATCH 'room_tag : "rzx" AND {weight_a weight_b weight_c} : "abc"' AND i.room_key = 'r' ORDER BY bm DESC LIMIT 200;
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND i.node_id IN ('a','b','c');
EXPLAIN QUERY PLAN SELECT COUNT(*), COALESCE(SUM(i.has_transaction), 0), COALESCE(SUM(i.has_chart), 0) FROM chat_search_index i WHERE i.room_key = 'r';
EXPLAIN QUERY PLAN SELECT COUNT(*) FROM chat_search_index WHERE room_key = 'r';
EXPLAIN QUERY PLAN SELECT i.node_id FROM chat_search_index i WHERE i.room_key = 'r' AND EXISTS (SELECT 1 FROM json_each(i.tx_digests) d WHERE d.value = 'dig') LIMIT 5;
EXPLAIN QUERY PLAN SELECT room_key, lamport_clock, created_at_ms FROM chat_search_index WHERE node_id = 'n';
EXPLAIN QUERY PLAN INSERT INTO chat_search_index (node_id, room_key, room_tag, role, node_kind, lamport_clock, created_at_ms) VALUES ('n','r','t','user','k',1,1) ON CONFLICT (node_id) DO UPDATE SET role = excluded.role;
