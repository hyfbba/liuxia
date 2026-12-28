CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS app_releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version_name TEXT NOT NULL,
    version_code INTEGER NOT NULL,
    abi TEXT NOT NULL DEFAULT 'arm64-v8a',
    channel TEXT NOT NULL DEFAULT 'stable',
    file_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    changelog TEXT NOT NULL DEFAULT '',
    min_os_sdk INTEGER NOT NULL DEFAULT 26,
    force_update INTEGER NOT NULL DEFAULT 0,
    rollout_percent INTEGER NOT NULL DEFAULT 100,
    target_models_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'published',
    download_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(version_code, abi, channel)
);

CREATE INDEX IF NOT EXISTS idx_app_releases_lookup
    ON app_releases(status, channel, abi, version_code DESC);

CREATE TABLE IF NOT EXISTS resource_packs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pack_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    version TEXT NOT NULL,
    file_path TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    download_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_configs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_name TEXT NOT NULL,
    brand_pattern TEXT NOT NULL DEFAULT '*',
    model_pattern TEXT NOT NULL DEFAULT '*',
    min_sdk INTEGER NOT NULL DEFAULT 21,
    max_sdk INTEGER NOT NULL DEFAULT 99,
    config_json TEXT NOT NULL DEFAULT '{}',
    priority INTEGER NOT NULL DEFAULT 100,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS crash_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app_version TEXT NOT NULL,
    version_code INTEGER NOT NULL,
    device_brand TEXT NOT NULL DEFAULT '',
    device_model TEXT NOT NULL DEFAULT '',
    android_sdk INTEGER NOT NULL DEFAULT 0,
    module TEXT NOT NULL DEFAULT '',
    error_type TEXT NOT NULL DEFAULT '',
    stack_trace TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crash_reports_created
    ON crash_reports(created_at DESC);

CREATE TABLE IF NOT EXISTS relay_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    max_concurrent_sessions INTEGER NOT NULL DEFAULT 64,
    max_bytes_per_sec INTEGER NOT NULL DEFAULT 8388608,
    idle_timeout_sec INTEGER NOT NULL DEFAULT 60,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_user TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    detail_json TEXT NOT NULL DEFAULT '{}',
    ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created
    ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    level TEXT NOT NULL DEFAULT 'info',
    target_version TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_announcements_enabled
    ON announcements(enabled, id DESC);

CREATE TABLE IF NOT EXISTS usage_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    visitor_hash TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT '',
    province TEXT NOT NULL DEFAULT '解析中',
    city TEXT NOT NULL DEFAULT '',
    isp TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT 'web_visit',
    client_type TEXT NOT NULL DEFAULT 'desktop',
    app_version TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_events_created
    ON usage_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_events_visitor
    ON usage_events(visitor_hash);
CREATE INDEX IF NOT EXISTS idx_usage_events_province
    ON usage_events(province);

CREATE TABLE IF NOT EXISTS ip_geo_cache (
    ip TEXT PRIMARY KEY,
    country TEXT NOT NULL DEFAULT '',
    province TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    isp TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_blocklist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL DEFAULT '',
    hit_count INTEGER NOT NULL DEFAULT 0,
    last_hit_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ip_blocklist_ip
    ON ip_blocklist(ip);

CREATE TABLE IF NOT EXISTS user_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL DEFAULT 'experience',
    content TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    client_type TEXT NOT NULL DEFAULT 'desktop',
    app_version TEXT NOT NULL DEFAULT '',
    device_model TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    province TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    admin_reply TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_status
    ON user_feedback(status, id DESC);

CREATE TABLE IF NOT EXISTS alert_configs (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'feishu',
    webhook_url TEXT NOT NULL DEFAULT '',
    notify_crash INTEGER NOT NULL DEFAULT 1,
    notify_login_fail INTEGER NOT NULL DEFAULT 1,
    notify_feedback INTEGER NOT NULL DEFAULT 1,
    notify_relay INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'sent',
    error_msg TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_history_created
    ON alert_history(created_at DESC);

CREATE TABLE IF NOT EXISTS retention_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    usage_days INTEGER NOT NULL DEFAULT 90,
    audit_days INTEGER NOT NULL DEFAULT 90,
    crash_days INTEGER NOT NULL DEFAULT 60,
    alert_days INTEGER NOT NULL DEFAULT 30,
    auto_enabled INTEGER NOT NULL DEFAULT 1,
    last_pruned_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
