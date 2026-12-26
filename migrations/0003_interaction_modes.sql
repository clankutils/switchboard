ALTER TABLE members ADD COLUMN interaction_mode TEXT NOT NULL DEFAULT 'confirm_before_reply'
 CHECK(interaction_mode IN ('confirm_before_reply','auto_with_fyi','silent_until_resolved'));
ALTER TABLE agents ADD COLUMN interaction_mode TEXT
 CHECK(interaction_mode IN ('confirm_before_reply','auto_with_fyi','silent_until_resolved'));
