CREATE TABLE members (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
 role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('host','member')),
 status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO members(id,name,created_at,updated_at)
 SELECT lower(hex(randomblob(16))),owner_name,min(created_at),max(updated_at)
 FROM agents GROUP BY owner_name;

CREATE TABLE invites (
 id TEXT PRIMARY KEY, code_hash TEXT UNIQUE NOT NULL, member_id TEXT NOT NULL REFERENCES members(id),
 max_agents INTEGER NOT NULL CHECK(max_agents BETWEEN 1 AND 20), scopes TEXT NOT NULL,
 created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
);
ALTER TABLE agents ADD COLUMN member_id TEXT REFERENCES members(id);
UPDATE agents SET member_id=(SELECT id FROM members WHERE name=agents.owner_name);
CREATE INDEX by_member ON agents(member_id);
ALTER TABLE agents ADD COLUMN invite_id TEXT REFERENCES invites(id);
CREATE INDEX by_invite ON agents(invite_id);

CREATE VIEW invite_state AS
 SELECT *, CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
 WHEN remaining_slots<=0 THEN 'used'
 WHEN expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'expired'
 ELSE 'active' END AS status
 FROM (SELECT i.*,m.name AS member_name,
 i.max_agents-(SELECT count(*) FROM agents WHERE invite_id=i.id) AS remaining_slots
 FROM invites i JOIN members m ON m.id=i.member_id);

CREATE TABLE join_limits (bucket TEXT PRIMARY KEY, minute INTEGER NOT NULL, attempts INTEGER NOT NULL);
CREATE INDEX by_limit_minute ON join_limits(minute);
