CREATE TABLE monitor_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    model TEXT,
    effort TEXT,
    minutes INTEGER CHECK(minutes > 0)
) STRICT;
CREATE TABLE group_members (
    account_key TEXT PRIMARY KEY REFERENCES accounts(account_key) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES monitor_groups(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX group_members_by_group ON group_members(group_id);
PRAGMA user_version = 3;
