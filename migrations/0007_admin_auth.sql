CREATE TABLE IF NOT EXISTS admin_passkeys (
 id TEXT PRIMARY KEY NOT NULL,
 public_key TEXT NOT NULL,
 counter INTEGER NOT NULL,
 transports TEXT NOT NULL,
 name TEXT NOT NULL,
 created_at TEXT NOT NULL,
 last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_password (
 id INTEGER PRIMARY KEY CHECK(id=1),
 salt TEXT NOT NULL,
 password_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
 id_hash TEXT PRIMARY KEY NOT NULL,
 password_salt TEXT,
 passkey_id TEXT,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_session_expiry ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_challenges (
 challenge TEXT PRIMARY KEY NOT NULL,
 purpose TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_challenge_expiry ON admin_challenges(expires_at);
