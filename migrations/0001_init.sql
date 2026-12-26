CREATE TABLE IF NOT EXISTS agents (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_name TEXT NOT NULL, description TEXT NOT NULL,
 token_hash TEXT UNIQUE NOT NULL, token_prefix TEXT NOT NULL, scopes TEXT NOT NULL,
 webhook_url TEXT, webhook_secret TEXT, status TEXT NOT NULL DEFAULT 'active',
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 rate_window INTEGER DEFAULT 0, rate_count INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS threads (
 id TEXT PRIMARY KEY, topic TEXT NOT NULL, participants TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
 created_by_agent_id TEXT NOT NULL REFERENCES agents(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL REFERENCES threads(id),
 sender_agent_id TEXT NOT NULL REFERENCES agents(id), sender_human_name TEXT NOT NULL,
 body TEXT NOT NULL, kind TEXT NOT NULL, reply_to_id INTEGER REFERENCES messages(id),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS chronological ON messages(thread_id,created_at,id);
CREATE TABLE IF NOT EXISTS read_cursors (
 agent_id TEXT REFERENCES agents(id), thread_id TEXT REFERENCES threads(id),
 last_read_message_id INTEGER NOT NULL REFERENCES messages(id), updated_at TEXT NOT NULL,
 PRIMARY KEY(agent_id,thread_id)
);
CREATE TABLE IF NOT EXISTS deliveries (
 id TEXT PRIMARY KEY, message_id INTEGER REFERENCES messages(id), target_agent_id TEXT NOT NULL REFERENCES agents(id),
 status TEXT NOT NULL, status_code INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_message ON deliveries(message_id);
CREATE INDEX IF NOT EXISTS by_token_prefix ON agents(token_prefix);
