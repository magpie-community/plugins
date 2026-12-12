PRAGMA foreign_keys = ON;
BEGIN IMMEDIATE;

CREATE TABLE app_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    config_rev INTEGER NOT NULL DEFAULT 1,
    policy_rev INTEGER NOT NULL DEFAULT 1,
    history_epoch INTEGER NOT NULL DEFAULT 0,
    image_epoch INTEGER NOT NULL DEFAULT 0,
    worker_epoch INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
    settings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings_json)),
    feed_cursor TEXT
) STRICT;
INSERT INTO app_state(singleton) VALUES (1);

CREATE TABLE accounts (
    account_key TEXT PRIMARY KEY,
    host_instance TEXT NOT NULL,
    provider TEXT NOT NULL,
    host_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('oauth','key','unknown')),
    label TEXT NOT NULL,
    present INTEGER NOT NULL DEFAULT 1 CHECK (present IN (0,1)),
    quality TEXT NOT NULL DEFAULT 'pending' CHECK (quality IN ('pending','healthy','degraded')),
    observed_on INTEGER CHECK (observed_on IN (0,1)),
    owner TEXT NOT NULL DEFAULT 'none' CHECK (owner IN ('none','plugin','external','uncertain')),
    manual TEXT NOT NULL DEFAULT 'auto' CHECK (manual IN ('auto','manual_on','manual_off')),
    intent_rev INTEGER NOT NULL DEFAULT 0,
    risk_rev INTEGER NOT NULL DEFAULT 0,
    override_risk_rev INTEGER,
    rest_until INTEGER,
    quota_check_at INTEGER,
    limit_check_at INTEGER,
    UNIQUE(host_instance,provider,host_id)
) STRICT;

CREATE TABLE rules (
    rule_id TEXT PRIMARY KEY,
    account_key TEXT NOT NULL UNIQUE REFERENCES accounts(account_key),
    rule_rev INTEGER NOT NULL DEFAULT 1,
    selected INTEGER NOT NULL DEFAULT 1 CHECK (selected IN (0,1)),
    max401 INTEGER NOT NULL DEFAULT 6 CHECK (max401 BETWEEN 0 AND 100),
    count401 INTEGER NOT NULL DEFAULT 0 CHECK (count401 >= 0),
    credential_epoch TEXT,
    revoked_epoch TEXT,
    next_quality INTEGER,
    next_html INTEGER,
    UNIQUE(account_key,rule_id)
) STRICT;
CREATE TABLE holds (
    account_key TEXT NOT NULL REFERENCES accounts(account_key),
    reason TEXT NOT NULL CHECK (reason IN ('quality','baseline','limit','quota')),
    rule_id TEXT,
    since_at INTEGER NOT NULL,
    PRIMARY KEY(account_key,reason),
    FOREIGN KEY(account_key,rule_id) REFERENCES rules(account_key,rule_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE commands (
    request_id TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    reply_json TEXT CHECK (reply_json IS NULL OR json_valid(reply_json))
) STRICT;
CREATE TABLE jobs (
    job_id TEXT PRIMARY KEY,
    account_key TEXT NOT NULL REFERENCES accounts(account_key),
    rule_id TEXT REFERENCES rules(rule_id) ON DELETE SET NULL,
    request_id TEXT REFERENCES commands(request_id) ON DELETE SET NULL,
    dedupe_key TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL CHECK (source IN ('manual','batch','scheduled','event')),
    mode TEXT NOT NULL CHECK (mode IN ('quality','html')),
    state TEXT NOT NULL CHECK (state IN ('queued','running','done','cancelled','interrupted')),
    config_rev INTEGER NOT NULL,
    policy_rev INTEGER NOT NULL DEFAULT 1,
    rule_rev INTEGER,
    intent_rev INTEGER NOT NULL,
    history_epoch INTEGER NOT NULL,
    image_epoch INTEGER NOT NULL,
    options_json TEXT NOT NULL CHECK (json_valid(options_json)),
    due_at INTEGER NOT NULL,
    worker_epoch INTEGER,
    lease_until INTEGER,
    finished_at INTEGER,
    UNIQUE(account_key,job_id),
    FOREIGN KEY(account_key,rule_id) REFERENCES rules(account_key,rule_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX job_one_running ON jobs(account_key) WHERE state='running';
CREATE INDEX job_due ON jobs(state,due_at);
CREATE TABLE attempts (
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    item TEXT NOT NULL CHECK (item IN ('probe','candy','html')),
    reserved_at INTEGER NOT NULL,
    result TEXT,
    wire_request_count INTEGER CHECK (wire_request_count >= 0),
    CHECK (wire_request_count IS NULL OR wire_request_count <= 1 OR result IS 'budget_violation'),
    PRIMARY KEY(job_id,item)
) STRICT;
CREATE TABLE seen_events (
    event_key TEXT PRIMARY KEY,
    job_id TEXT REFERENCES jobs(job_id) ON DELETE SET NULL,
    observed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE route_actions (
    action_id TEXT PRIMARY KEY,
    account_key TEXT NOT NULL REFERENCES accounts(account_key),
    rule_id TEXT,
    job_id TEXT REFERENCES jobs(job_id) ON DELETE SET NULL,
    request_id TEXT UNIQUE REFERENCES commands(request_id),
    origin TEXT NOT NULL CHECK (origin IN ('auto','user')),
    intent_rev INTEGER NOT NULL,
    worker_epoch INTEGER NOT NULL,
    before_on INTEGER CHECK (before_on IN (0,1)),
    desired_on INTEGER NOT NULL CHECK (desired_on IN (0,1)),
    status TEXT NOT NULL CHECK (status IN ('queued','prepared','sent','confirmed','refused','uncertain','conflict','cancelled')),
    readback_on INTEGER CHECK (readback_on IN (0,1)),
    created_at INTEGER NOT NULL,
    reason_code TEXT,
    CHECK (origin <> 'user' OR request_id IS NOT NULL),
    CHECK (status NOT IN ('prepared','sent','confirmed') OR before_on IS NOT NULL),
    FOREIGN KEY(account_key,rule_id) REFERENCES rules(account_key,rule_id) ON DELETE RESTRICT,
    FOREIGN KEY(account_key,job_id) REFERENCES jobs(account_key,job_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE UNIQUE INDEX action_one_unsettled ON route_actions(account_key) WHERE status IN ('prepared','sent','uncertain');
CREATE INDEX action_waiting ON route_actions(account_key,intent_rev,created_at) WHERE status='queued';

CREATE TABLE deletions (
    batch_id TEXT PRIMARY KEY,
    target TEXT NOT NULL CHECK (target IN ('history','image')),
    epoch INTEGER NOT NULL,
    item_count INTEGER NOT NULL CHECK (item_count > 0),
    expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE history (
    run_id TEXT PRIMARY KEY,
    account_key TEXT NOT NULL REFERENCES accounts(account_key),
    rule_id TEXT,
    label TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    source TEXT NOT NULL,
    mode TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('pass','fail','limit','skip','unknown','html')),
    before_quality TEXT NOT NULL,
    after_quality TEXT NOT NULL,
    before_on INTEGER CHECK (before_on IN (0,1)),
    after_on INTEGER CHECK (after_on IN (0,1)),
    action_status TEXT NOT NULL,
    evidence_json TEXT NOT NULL CHECK (json_valid(evidence_json)),
    deleted_by TEXT REFERENCES deletions(batch_id) ON DELETE RESTRICT,
    UNIQUE(account_key,run_id),
    FOREIGN KEY(account_key,rule_id) REFERENCES rules(account_key,rule_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX history_by_account ON history(account_key,finished_at DESC,run_id DESC) WHERE deleted_by IS NULL;
CREATE INDEX history_by_category ON history(category,finished_at DESC,run_id DESC) WHERE deleted_by IS NULL;
CREATE TABLE pictures (
    picture_id TEXT PRIMARY KEY,
    account_key TEXT NOT NULL REFERENCES accounts(account_key),
    run_id TEXT REFERENCES history(run_id) ON DELETE SET NULL,
    captured_at INTEGER NOT NULL,
    source TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    webp BLOB NOT NULL CHECK (length(webp) > 0),
    deleted_by TEXT REFERENCES deletions(batch_id) ON DELETE RESTRICT,
    FOREIGN KEY(account_key,run_id) REFERENCES history(account_key,run_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX pictures_by_account ON pictures(account_key,captured_at DESC,picture_id DESC) WHERE deleted_by IS NULL;
PRAGMA user_version = 1;
COMMIT;
