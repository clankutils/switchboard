CREATE TABLE IF NOT EXISTS attachments (
 id TEXT PRIMARY KEY,
 uploader_id TEXT NOT NULL REFERENCES agents(id),
 message_id INTEGER REFERENCES messages(id),
 position INTEGER,
 filename TEXT NOT NULL, content_type TEXT NOT NULL,
 size_bytes INTEGER NOT NULL CHECK(size_bytes>0),
 sha256 TEXT NOT NULL, encrypted INTEGER NOT NULL CHECK(encrypted IN (0,1)),
 e2ee_meta TEXT, created_at TEXT NOT NULL,
 storage TEXT NOT NULL CHECK(storage IN ('db','r2','disk')),
 ready INTEGER NOT NULL DEFAULT 0, retry_after TEXT NOT NULL DEFAULT '',
 UNIQUE(message_id,position)
);
CREATE INDEX IF NOT EXISTS attachment_sizes_by_uploader ON attachments(uploader_id,size_bytes);
CREATE INDEX IF NOT EXISTS unattached ON attachments(created_at) WHERE message_id IS NULL;

CREATE TABLE IF NOT EXISTS attachment_chunks (
 attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
 part INTEGER NOT NULL, data BLOB NOT NULL CHECK(length(data)<=524288),
 PRIMARY KEY(attachment_id,part)
) WITHOUT ROWID;

-- Charge at least one page per upload so tiny files cannot bypass the quota.
-- Maintain the total in constant time, including reservations in progress.
CREATE TABLE IF NOT EXISTS attachment_usage (
 id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL
);
INSERT OR IGNORE INTO attachment_usage VALUES(1,0);
CREATE TRIGGER IF NOT EXISTS charge_upload AFTER INSERT ON attachments BEGIN
 UPDATE attachment_usage SET bytes=bytes+max(NEW.size_bytes,4096);
END;
CREATE TRIGGER IF NOT EXISTS release_upload AFTER DELETE ON attachments BEGIN
 UPDATE attachment_usage SET bytes=bytes-max(OLD.size_bytes,4096);
END;

-- Even a sealed message can carry plaintext files. Check the policy again
-- while binding, in the same batch as the thread and message writes.
CREATE TRIGGER IF NOT EXISTS enforce_attachment_e2ee BEFORE UPDATE OF message_id ON attachments
WHEN NEW.message_id IS NOT NULL AND NEW.encrypted=0 AND (
 EXISTS (SELECT 1 FROM settings WHERE key='default_encryption_mode' AND value='e2ee_required')
 OR EXISTS (
   SELECT 1 FROM messages msg JOIN threads t ON t.id=msg.thread_id, json_each(t.participants) p
   JOIN agents a ON a.id=p.value JOIN members m ON m.id=a.member_id
   WHERE msg.id=NEW.message_id AND (a.require_e2ee=1 OR m.require_e2ee=1)
 )
)
BEGIN
 SELECT RAISE(ABORT,'switchboard_attachment_e2ee_required');
END;
