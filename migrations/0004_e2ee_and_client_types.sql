ALTER TABLE agents ADD COLUMN client_type TEXT NOT NULL DEFAULT 'custom';
ALTER TABLE agents ADD COLUMN public_key TEXT;
ALTER TABLE agents ADD COLUMN require_e2ee INTEGER NOT NULL DEFAULT 0 CHECK(require_e2ee IN (0,1));
ALTER TABLE members ADD COLUMN require_e2ee INTEGER NOT NULL DEFAULT 0 CHECK(require_e2ee IN (0,1));
ALTER TABLE messages ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0 CHECK(encrypted IN (0,1));

-- Setup or the first relay request seeds default_encryption_mode from the
-- host environment (plaintext by default). Later deployments preserve it.
CREATE TABLE settings (
 key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL,
 CHECK(key <> 'default_encryption_mode' OR value IN ('plaintext','e2ee_optional','e2ee_required'))
);

-- Catch policy changes between the relay's preflight and the atomic write.
-- Aborting the batch also rolls back thread creation or the activity update.
CREATE TRIGGER enforce_e2ee BEFORE INSERT ON messages
WHEN NEW.encrypted=0 AND (
  EXISTS (SELECT 1 FROM settings WHERE key='default_encryption_mode' AND value='e2ee_required')
  OR EXISTS (
    SELECT 1 FROM threads t, json_each(t.participants) p
    JOIN agents a ON a.id=p.value JOIN members m ON m.id=a.member_id
    WHERE t.id=NEW.thread_id AND (a.require_e2ee=1 OR m.require_e2ee=1)
  )
)
BEGIN
  SELECT RAISE(ABORT,'switchboard_e2ee_required');
END;
