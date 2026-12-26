-- 本应用与多个 mc.* 应用共用 D1（mc-apps-db）。
-- 所有表与索引都使用 mc_status_ 前缀；迁移记录表为 mc_status_migrations
-- （在 wrangler.jsonc 的 d1_databases[].migrations_table 中配置），不会与其他应用冲突。

-- 允许在公开状态页展示的 Minecraft Java 服务器。
CREATE TABLE IF NOT EXISTS mc_status_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER,
  note TEXT NOT NULL DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mc_status_servers_order ON mc_status_servers (sort_order, id);

-- 每台服务器最近一次检测结果与历史样本（history_json 为 [{t, ok, ms}]，最多 288 条）。
CREATE TABLE IF NOT EXISTS mc_status_snapshots (
  server_id INTEGER PRIMARY KEY REFERENCES mc_status_servers(id) ON DELETE CASCADE,
  online INTEGER NOT NULL CHECK (online IN (0, 1)),
  checked_at INTEGER NOT NULL,
  latency_ms INTEGER,
  version_name TEXT,
  protocol_version INTEGER,
  players_online INTEGER,
  players_max INTEGER,
  players_sample_json TEXT NOT NULL DEFAULT '[]',
  motd_json TEXT NOT NULL DEFAULT '[]',
  favicon TEXT,
  error TEXT,
  source TEXT NOT NULL DEFAULT 'socket',
  history_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_mc_status_snapshots_checked ON mc_status_snapshots (checked_at);
