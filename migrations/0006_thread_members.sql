-- Keep the same roster for the post authorization and encryption checks.
-- Older writers also maintain this lookup within the thread transaction.
CREATE TABLE thread_members (
 agent_id TEXT NOT NULL REFERENCES agents(id),
 thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
 PRIMARY KEY(agent_id,thread_id)
) WITHOUT ROWID;

INSERT OR IGNORE INTO thread_members(agent_id,thread_id)
 SELECT p.value,t.id FROM threads t, json_each(t.participants) p WHERE p.type='text';

CREATE TRIGGER index_thread_members AFTER INSERT ON threads BEGIN
 INSERT OR IGNORE INTO thread_members(agent_id,thread_id)
 SELECT value,NEW.id FROM json_each(NEW.participants) WHERE type='text';
END;

CREATE TRIGGER replace_thread_members AFTER UPDATE OF participants ON threads BEGIN
 DELETE FROM thread_members WHERE thread_id=OLD.id
   AND agent_id IN (SELECT value FROM json_each(OLD.participants));
 INSERT OR IGNORE INTO thread_members(agent_id,thread_id)
 SELECT value,NEW.id FROM json_each(NEW.participants) WHERE type='text';
END;
