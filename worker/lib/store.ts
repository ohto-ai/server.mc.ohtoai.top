import type { MotdSegment } from "./motd.ts";
import type { PingResult, PingSource, PlayerSample } from "./protocol.ts";
import { formatAddress, type ServerInput } from "./validation.ts";

export const HISTORY_LIMIT = 288; // 5 分钟一次检测 ≈ 24 小时

export interface HistorySample {
  t: number;
  ok: boolean;
  ms: number | null;
  /** 当次检测的在线人数；离线为 0，未知为 null（历史旧数据没有该字段）。 */
  players: number | null;
}

export interface ServerStatusRecord {
  online: boolean;
  checkedAt: number;
  latencyMs: number | null;
  versionName: string | null;
  protocolVersion: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  playersSample: PlayerSample[];
  motd: MotdSegment[];
  favicon: string | null;
  error: string | null;
  source: PingSource;
  srv: { host: string; port: number } | null;
  history: HistorySample[];
}

export interface ServerWithStatus {
  id: number;
  name: string;
  host: string;
  port: number | null;
  note: string;
  visible: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  status: ServerStatusRecord | null;
}

interface ServerRow {
  id: number;
  name: string;
  host: string;
  port: number | null;
  note: string;
  visible: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

interface StatusRow {
  server_id: number;
  online: number;
  checked_at: number;
  latency_ms: number | null;
  version_name: string | null;
  protocol_version: number | null;
  players_online: number | null;
  players_max: number | null;
  players_sample_json: string;
  motd_json: string;
  favicon: string | null;
  error: string | null;
  source: string;
  srv_host: string | null;
  srv_port: number | null;
  history_json: string;
}

const SERVER_COLUMNS =
  "id, name, host, port, note, visible, sort_order, created_at, updated_at";
const STATUS_COLUMNS =
  "server_id, online, checked_at, latency_ms, version_name, protocol_version, players_online, players_max, players_sample_json, motd_json, favicon, error, source, srv_host, srv_port, history_json";

function toServer(row: ServerRow): ServerWithStatus {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port ?? null,
    note: row.note ?? "",
    visible: Boolean(row.visible),
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: null,
  };
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseHistory(raw: string | null | undefined): HistorySample[] {
  const value = parseJson(raw);
  if (!Array.isArray(value)) return [];
  const history: HistorySample[] = [];
  for (const item of value.slice(-HISTORY_LIMIT)) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.t !== "number" || typeof record.ok !== "boolean") continue;
    history.push({
      t: record.t,
      ok: record.ok,
      ms: typeof record.ms === "number" && Number.isFinite(record.ms) ? record.ms : null,
      players:
        typeof record.players === "number" && Number.isFinite(record.players)
          ? Math.max(0, Math.trunc(record.players))
          : null,
    });
  }
  return history;
}

export interface ServerHistoryRecord {
  id: number;
  name: string;
  host: string;
  port: number | null;
  playersMax: number | null;
  checkedAt: number | null;
  history: HistorySample[];
}

interface HistoryRow {
  id: number;
  name: string;
  host: string;
  port: number | null;
  players_max: number | null;
  checked_at: number | null;
  history_json: string | null;
}

/**
 * 只读取公开展示服务器的历史样本，不加载 favicon / MOTD 等大字段，
 * 供公开历史 API 使用，避免每台服务器的 CPU 与 D1 读放大。
 */
export async function getVisibleServerHistory(
  env: { DB: D1Database },
  host: string,
  port: number | null,
): Promise<ServerHistoryRecord | null> {
  const row = await env.DB.prepare(
    `SELECT s.id, s.name, s.host, s.port, st.players_max, st.checked_at, st.history_json
     FROM mc_status_servers s
     LEFT JOIN mc_status_snapshots st ON st.server_id = s.id
     WHERE s.visible = 1 AND s.host = ? AND COALESCE(s.port, 25565) = ?
     LIMIT 1`,
  )
    .bind(host, port ?? 25565)
    .first<HistoryRow>();
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port ?? null,
    playersMax: row.players_max ?? null,
    checkedAt: row.checked_at ?? null,
    history: parseHistory(row.history_json),
  };
}

function toStatus(row: StatusRow): ServerStatusRecord {
  const sample = parseJson(row.players_sample_json);
  const motd = parseJson(row.motd_json);
  return {
    online: Boolean(row.online),
    checkedAt: row.checked_at,
    latencyMs: row.latency_ms ?? null,
    versionName: row.version_name ?? null,
    protocolVersion: row.protocol_version ?? null,
    playersOnline: row.players_online ?? null,
    playersMax: row.players_max ?? null,
    playersSample: Array.isArray(sample) ? (sample as PlayerSample[]) : [],
    motd: Array.isArray(motd) ? (motd as MotdSegment[]) : [],
    favicon: row.favicon ?? null,
    error: row.error ?? null,
    source: row.source === "api" ? "api" : "socket",
    srv:
      row.srv_host && typeof row.srv_port === "number"
        ? { host: row.srv_host, port: row.srv_port }
        : null,
    history: parseHistory(row.history_json),
  };
}

async function loadStatuses(env: { DB: D1Database }): Promise<Map<number, ServerStatusRecord>> {
  const result = await env.DB.prepare(
    `SELECT ${STATUS_COLUMNS} FROM mc_status_snapshots`,
  ).all<StatusRow>();
  const map = new Map<number, ServerStatusRecord>();
  for (const row of result.results ?? []) {
    map.set(row.server_id, toStatus(row));
  }
  return map;
}

export async function listServers(
  env: { DB: D1Database },
  options: { visibleOnly?: boolean } = {},
): Promise<ServerWithStatus[]> {
  const sql = options.visibleOnly
    ? `SELECT ${SERVER_COLUMNS} FROM mc_status_servers WHERE visible = 1 ORDER BY sort_order ASC, id ASC`
    : `SELECT ${SERVER_COLUMNS} FROM mc_status_servers ORDER BY sort_order ASC, id ASC`;
  const [serversResult, statuses] = await Promise.all([
    env.DB.prepare(sql).all<ServerRow>(),
    loadStatuses(env),
  ]);
  return (serversResult.results ?? []).map((row) => {
    const server = toServer(row);
    server.status = statuses.get(server.id) ?? null;
    return server;
  });
}

export async function getServer(
  env: { DB: D1Database },
  id: number,
): Promise<ServerWithStatus | null> {
  const row = await env.DB.prepare(
    `SELECT ${SERVER_COLUMNS} FROM mc_status_servers WHERE id = ?`,
  )
    .bind(id)
    .first<ServerRow>();
  if (!row) return null;
  const server = toServer(row);
  const statusRow = await env.DB.prepare(
    `SELECT ${STATUS_COLUMNS} FROM mc_status_snapshots WHERE server_id = ?`,
  )
    .bind(id)
    .first<StatusRow>();
  server.status = statusRow ? toStatus(statusRow) : null;
  return server;
}

export async function countServers(env: { DB: D1Database }): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM mc_status_servers").first<{
    count: number;
  }>();
  return Number(row?.count ?? 0);
}

export async function createServer(
  env: { DB: D1Database },
  input: ServerInput,
): Promise<ServerWithStatus> {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO mc_status_servers (name, host, port, note, visible, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING ${SERVER_COLUMNS}`,
  )
    .bind(
      input.name,
      input.host,
      input.port,
      input.note,
      input.visible ? 1 : 0,
      input.sortOrder,
      now,
      now,
    )
    .first<ServerRow>();
  if (!row) throw new Error("创建服务器失败");
  return toServer(row);
}

export async function updateServer(
  env: { DB: D1Database },
  id: number,
  input: ServerInput,
): Promise<ServerWithStatus | null> {
  const row = await env.DB.prepare(
    `UPDATE mc_status_servers
     SET name = ?, host = ?, port = ?, note = ?, visible = ?, sort_order = ?, updated_at = ?
     WHERE id = ?
     RETURNING ${SERVER_COLUMNS}`,
  )
    .bind(
      input.name,
      input.host,
      input.port,
      input.note,
      input.visible ? 1 : 0,
      input.sortOrder,
      Date.now(),
      id,
    )
    .first<ServerRow>();
  if (!row) return null;
  return getServer(env, id);
}

export async function deleteServer(
  env: { DB: D1Database },
  id: number,
): Promise<boolean> {
  const [, result] = await env.DB.batch([
    env.DB.prepare("DELETE FROM mc_status_snapshots WHERE server_id = ?").bind(id),
    env.DB.prepare("DELETE FROM mc_status_servers WHERE id = ?").bind(id),
  ]);
  return Number(result?.meta?.changes ?? 0) > 0;
}

/** 保存一次检测结果并追加历史样本，返回写入后的状态记录。 */
export async function savePingResult(
  env: { DB: D1Database },
  server: ServerWithStatus,
  result: PingResult,
): Promise<ServerStatusRecord> {
  const previous = server.status?.history ?? [];
  const history: HistorySample[] = [
    ...previous,
    {
      t: result.checkedAt,
      ok: result.online,
      ms: result.latencyMs,
      players: result.online ? result.playersOnline : 0,
    },
  ].slice(-HISTORY_LIMIT);

  await env.DB.prepare(
    `INSERT INTO mc_status_snapshots (
       server_id, online, checked_at, latency_ms, version_name, protocol_version,
       players_online, players_max, players_sample_json, motd_json, favicon,
       error, source, srv_host, srv_port, history_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(server_id) DO UPDATE SET
       online = excluded.online,
       checked_at = excluded.checked_at,
       latency_ms = excluded.latency_ms,
       version_name = excluded.version_name,
       protocol_version = excluded.protocol_version,
       players_online = excluded.players_online,
       players_max = excluded.players_max,
       players_sample_json = excluded.players_sample_json,
       motd_json = excluded.motd_json,
       favicon = excluded.favicon,
       error = excluded.error,
       source = excluded.source,
       srv_host = excluded.srv_host,
       srv_port = excluded.srv_port,
       history_json = excluded.history_json`,
  )
    .bind(
      server.id,
      result.online ? 1 : 0,
      result.checkedAt,
      result.latencyMs,
      result.versionName,
      result.protocolVersion,
      result.playersOnline,
      result.playersMax,
      JSON.stringify(result.playersSample),
      JSON.stringify(result.motd),
      result.favicon,
      result.error,
      result.source,
      result.srv?.host ?? null,
      result.srv?.port ?? null,
      JSON.stringify(history),
    )
    .run();

  const status: ServerStatusRecord = {
    online: result.online,
    checkedAt: result.checkedAt,
    latencyMs: result.latencyMs,
    versionName: result.versionName,
    protocolVersion: result.protocolVersion,
    playersOnline: result.playersOnline,
    playersMax: result.playersMax,
    playersSample: result.playersSample,
    motd: result.motd,
    favicon: result.favicon,
    error: result.error,
    source: result.source,
    srv: result.srv,
    history,
  };
  server.status = status;
  return status;
}

export function publicServerJson(server: ServerWithStatus) {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    address: formatAddress(server.host, server.port),
    note: server.note,
    sortOrder: server.sortOrder,
    status: server.status,
  };
}

export function adminServerJson(server: ServerWithStatus) {
  return {
    ...publicServerJson(server),
    visible: server.visible,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}
