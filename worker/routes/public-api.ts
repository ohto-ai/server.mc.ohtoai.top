/**
 * 公开 API v1：
 *   GET /api/v1/status/java/{address}   JSON 状态
 *   GET /api/v1/card/java/{address}     SVG 状态图（主页卡片风格）
 *
 * 设计要点：
 *  - 只允许查询后台已添加且公开展示（visible=1）的服务器，避免被当作任意端口探测服务；
 *    未收录或隐藏的地址统一返回 404 SERVER_NOT_TRACKED，不触发实时探测（负缓存 30 秒）。
 *  - 公开 API 不写 D1：优先使用 D1 中由 Cron / 管理员检测维护的快照，快照缺失或过旧时
 *    仅对已收录服务器做一次实时探测并写入 Cache API，不写入 D1；
 *  - 快照（60 秒 / 离线 30 秒）与渲染结果都写入 Cache API，同一 isolate 内并发请求合并；
 *  - ETag + If-None-Match 支持 304，状态未变化时不重新渲染图片。
 */

import { Hono, type Context } from "hono";
import type { AppContext, Env } from "../env.ts";
import {
  CARD_RENDER_VERSION,
  renderCardSvg,
  type CardData,
  type CardLayout,
  type CardTheme,
} from "../lib/card.ts";
import { CHART_RENDER_VERSION, renderChartSvg } from "../lib/chart.ts";
import { sha256Hex } from "../lib/crypto.ts";
import {
  HISTORY_RANGE_KEYS,
  HISTORY_RANGE_LABELS,
  buildHistoryWindow,
  parseHistoryRange,
  type HistoryRangeKey,
} from "../lib/history.ts";
import { ApiError } from "../lib/http.ts";
import { motdToPlainText, type MotdSegment } from "../lib/motd.ts";
import { pingOptionsFromEnv, pingServer, type PingOptions } from "../lib/ping.ts";
import type { PlayerSample } from "../lib/protocol.ts";
import { staleAfterMs } from "../lib/service.ts";
import {
  getVisibleServerHistory,
  listServers,
  type HistorySample,
  type ServerStatusRecord,
  type ServerWithStatus,
} from "../lib/store.ts";
import { parseHostAndPort } from "../lib/validation.ts";

const routes = new Hono<AppContext>();

const HISTORY_BARS = 48;
const ONLINE_TTL_SECONDS = 60;
const OFFLINE_TTL_SECONDS = 30;
const NEGATIVE_TTL_SECONDS = 30;
const MAX_TITLE_LENGTH = 40;
const NOT_TRACKED_MESSAGE = "服务器未收录或未公开展示，请先在管理后台添加并开启公开显示";

// ---------------------------------------------------------------------------
// 类型与缓存
// ---------------------------------------------------------------------------

interface ApiSnapshot {
  host: string;
  /** 用户输入 / 配置的端口；null 表示自动（SRV / 25565）。 */
  port: number | null;
  effectivePort: number;
  address: string;
  srv: { host: string; port: number } | null;
  online: boolean;
  checkedAt: number;
  cachedUntil: number;
  latencyMs: number | null;
  source: "socket" | "api";
  versionName: string | null;
  protocolVersion: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  playersList: PlayerSample[];
  motd: MotdSegment[];
  motdClean: string;
  favicon: string | null;
  error: string | null;
  tracked: boolean;
  defaultTitle: string;
  history: { samples: HistorySample[] } | null;
}

interface ResolvedSnapshot {
  snapshot: ApiSnapshot;
  cached: boolean;
}

interface PingSelection {
  timeoutMs: number;
  protocolVersion: number;
}

const inflightSnapshots = new Map<string, Promise<ResolvedSnapshot>>();

/**
 * API 里的 address 保留显式端口（哪怕是 25565），这样 /card 链接和
 * 缓存 key 回查时能保持与原始查询一致；未显式填端口时只显示 host。
 */
function apiAddress(host: string, port: number | null): string {
  if (port === null) return host;
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

function getCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && caches.default ? caches.default : null;
  } catch {
    return null;
  }
}

async function cacheGet(key: string): Promise<Response | null> {
  const cache = getCache();
  if (!cache) return null;
  try {
    return (await cache.match(new Request(key))) ?? null;
  } catch {
    return null;
  }
}

async function cachePut(key: string, response: Response): Promise<void> {
  const cache = getCache();
  if (!cache) return;
  try {
    await cache.put(new Request(key), response);
  } catch (error) {
    console.warn("Public API cache put failed", error);
  }
}

function ttlSeconds(online: boolean): number {
  return online ? ONLINE_TTL_SECONDS : OFFLINE_TTL_SECONDS;
}

function remainingMaxAge(snapshot: ApiSnapshot): number {
  return Math.max(1, Math.ceil((snapshot.cachedUntil - Date.now()) / 1000));
}

function snapshotKeyUrl(
  origin: string,
  host: string,
  port: number | null,
  options: PingSelection,
): string {
  return `${origin}/__cache/v1/snapshot/java/${encodeURIComponent(host)}/${port ?? "auto"}?timeout=${options.timeoutMs}&protocol=${options.protocolVersion}`;
}

function isApiSnapshot(value: unknown): value is ApiSnapshot {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.host === "string" &&
    typeof record.address === "string" &&
    typeof record.online === "boolean" &&
    typeof record.checkedAt === "number" &&
    typeof record.cachedUntil === "number" &&
    Array.isArray(record.playersList) &&
    Array.isArray(record.motd) &&
    typeof record.source === "string"
  );
}

function isNegativeEntry(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<string, unknown>).untracked === true,
  );
}

// ---------------------------------------------------------------------------
// 快照构建
// ---------------------------------------------------------------------------

function historyFromStatus(status: ServerStatusRecord): ApiSnapshot["history"] {
  if (status.history.length === 0) return null;
  return { samples: status.history };
}

function snapshotFromStored(
  server: ServerWithStatus,
  status: ServerStatusRecord,
  now: number,
): ApiSnapshot {
  const ttl = ttlSeconds(status.online);
  return {
    host: server.host,
    port: server.port,
    effectivePort: status.srv?.port ?? server.port ?? 25565,
    address: apiAddress(server.host, server.port),
    srv: status.srv,
    online: status.online,
    checkedAt: status.checkedAt,
    cachedUntil: now + ttl * 1000,
    latencyMs: status.latencyMs,
    source: status.source,
    versionName: status.versionName,
    protocolVersion: status.protocolVersion,
    playersOnline: status.playersOnline,
    playersMax: status.playersMax,
    playersList: status.playersSample,
    motd: status.motd,
    motdClean: motdToPlainText(status.motd),
    favicon: status.favicon,
    error: status.error,
    tracked: true,
    defaultTitle: server.name || apiAddress(server.host, server.port),
    history: historyFromStatus(status),
  };
}

function snapshotFromLive(
  input: { host: string; port: number | null },
  result: Awaited<ReturnType<typeof pingServer>>,
  tracked: ServerWithStatus,
  now: number,
): ApiSnapshot {
  const ttl = ttlSeconds(result.online);
  const address = apiAddress(input.host, input.port);
  return {
    host: input.host,
    port: input.port,
    effectivePort: result.srv?.port ?? input.port ?? 25565,
    address,
    srv: result.srv,
    online: result.online,
    checkedAt: result.checkedAt,
    cachedUntil: now + ttl * 1000,
    latencyMs: result.latencyMs,
    source: result.source,
    versionName: result.versionName,
    protocolVersion: result.protocolVersion,
    playersOnline: result.playersOnline,
    playersMax: result.playersMax,
    playersList: result.playersSample,
    motd: result.motd,
    motdClean: motdToPlainText(result.motd),
    favicon: result.favicon,
    error: result.error,
    tracked: true,
    defaultTitle: tracked.name || address,
    // 仅在 D1 有历史记录时附带旧历史；本次实时探测不写入 D1。
    history: tracked.status ? historyFromStatus(tracked.status) : null,
  };
}

async function loadFreshSnapshot(
  env: Env,
  input: { host: string; port: number | null },
  selection: PingSelection,
): Promise<ApiSnapshot> {
  let visible: ServerWithStatus[];
  try {
    visible = await listServers(env, { visibleOnly: true });
  } catch (error) {
    console.error("Public API: failed to load tracked servers", error);
    throw new ApiError(503, "服务器列表暂时不可用", "SERVICE_UNAVAILABLE");
  }

  // 未填端口（null）与显式 25565 视为同一默认端口，方便 API 调用方。
  const declaredPort = (port: number | null) => port ?? 25565;
  const tracked =
    visible.find(
      (server) =>
        server.host === input.host && declaredPort(server.port) === declaredPort(input.port),
    ) ?? null;
  if (!tracked) {
    throw new ApiError(404, NOT_TRACKED_MESSAGE, "SERVER_NOT_TRACKED");
  }

  const now = Date.now();
  if (tracked.status && now - tracked.status.checkedAt <= staleAfterMs(env)) {
    return snapshotFromStored(tracked, tracked.status, now);
  }

  const base: PingOptions = {
    ...pingOptionsFromEnv(env),
    timeoutMs: selection.timeoutMs,
    protocolVersion: selection.protocolVersion,
  };
  const result = await pingServer({ host: input.host, port: input.port }, base);
  return snapshotFromLive(input, result, tracked, now);
}

async function resolveSnapshot(
  c: Context<AppContext>,
  input: { host: string; port: number | null },
  selection: PingSelection,
): Promise<ResolvedSnapshot> {
  const origin = new URL(c.req.url).origin;
  const key = snapshotKeyUrl(origin, input.host, input.port, selection);

  const hit = await cacheGet(key);
  if (hit) {
    try {
      const parsed = JSON.parse(await hit.text()) as unknown;
      if (isNegativeEntry(parsed)) {
        throw new ApiError(404, NOT_TRACKED_MESSAGE, "SERVER_NOT_TRACKED");
      }
      if (isApiSnapshot(parsed) && parsed.tracked) {
        return { snapshot: parsed, cached: true };
      }
      // 旧版本缓存里可能有未收录服务器的快照，忽略并重新校验。
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // 损坏的缓存按未命中处理。
    }
  }

  const existing = inflightSnapshots.get(key);
  if (existing) {
    const resolved = await existing;
    return { snapshot: resolved.snapshot, cached: true };
  }

  const promise = (async (): Promise<ResolvedSnapshot> => {
    try {
      const snapshot = await loadFreshSnapshot(c.env, input, selection);
      const ttl = ttlSeconds(snapshot.online);
      await cachePut(
        key,
        new Response(JSON.stringify(snapshot), {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": `public, max-age=${ttl}`,
          },
        }),
      );
      return { snapshot, cached: false };
    } catch (error) {
      if (error instanceof ApiError && error.code === "SERVER_NOT_TRACKED") {
        await cachePut(
          key,
          new Response(JSON.stringify({ untracked: true }), {
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": `public, max-age=${NEGATIVE_TTL_SECONDS}`,
            },
          }),
        );
      }
      throw error;
    }
  })();

  inflightSnapshots.set(key, promise);
  try {
    return await promise;
  } finally {
    inflightSnapshots.delete(key);
  }
}

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------

function parseAddress(c: Context<AppContext>): { host: string; port: number | null } {
  const raw = c.req.param("address") || "";
  if (!raw) throw new ApiError(400, "缺少服务器地址", "INVALID_ADDRESS");
  try {
    return parseHostAndPort(raw, null);
  } catch (error) {
    if (error instanceof ApiError) {
      throw new ApiError(400, error.message, "INVALID_ADDRESS");
    }
    throw error;
  }
}

function parseBooleanParam(
  raw: string | undefined,
  fallback: boolean,
  name: string,
): boolean {
  if (raw === undefined || raw === "") return fallback;
  const value = raw.toLowerCase();
  if (value === "1" || value === "true") return true;
  if (value === "0" || value === "false") return false;
  throw new ApiError(400, `${name} 只能是 0/1 或 true/false`, "INVALID_PARAMETER");
}

function parseNullableBooleanParam(
  raw: string | undefined,
  name: string,
): boolean | null {
  if (raw === undefined || raw === "") return null;
  return parseBooleanParam(raw, false, name);
}

function parseTimeoutParam(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1 || value > 10) {
    throw new ApiError(400, "timeout 需为 1 到 10 之间的秒数", "INVALID_PARAMETER");
  }
  return Math.round(value * 1000);
}

function parseProtocolParam(raw: string | undefined): number | null {
  if (raw === undefined || raw === "") return null;
  if (!/^\d{1,8}$/.test(raw)) {
    throw new ApiError(400, "protocol 需为非负整数", "INVALID_PARAMETER");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000) {
    throw new ApiError(400, "protocol 超出范围", "INVALID_PARAMETER");
  }
  return value;
}

function resolvePingSelection(c: Context<AppContext>): PingSelection {
  const defaults = pingOptionsFromEnv(c.env);
  return {
    timeoutMs: parseTimeoutParam(c.req.query("timeout")) ?? defaults.timeoutMs,
    protocolVersion: parseProtocolParam(c.req.query("protocol")) ?? defaults.protocolVersion,
  };
}

function parseTitleParam(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiError(400, "title 不能包含控制字符", "INVALID_PARAMETER");
  }
  const points = Array.from(trimmed);
  if (points.length > MAX_TITLE_LENGTH) {
    throw new ApiError(400, `title 不能超过 ${MAX_TITLE_LENGTH} 个字符`, "INVALID_PARAMETER");
  }
  return points.join("");
}

function parseThemeParam(raw: string | undefined): CardTheme {
  if (raw === undefined || raw === "") return "dark";
  if (raw === "dark" || raw === "light") return raw;
  throw new ApiError(400, "theme 只能是 dark 或 light", "INVALID_PARAMETER");
}

function parseLayoutParam(raw: string | undefined): CardLayout {
  if (raw === undefined || raw === "") return "card";
  if (raw === "card" || raw === "compact") return raw;
  throw new ApiError(400, "layout 只能是 card 或 compact", "INVALID_PARAMETER");
}

function parseFormatParam(raw: string | undefined): "svg" {
  if (raw === undefined || raw === "" || raw.toLowerCase() === "svg") return "svg";
  throw new ApiError(
    400,
    "当前仅支持 format=svg（PNG 将在后续版本提供）",
    "UNSUPPORTED_FORMAT",
  );
}

// ---------------------------------------------------------------------------
// ETag / 响应
// ---------------------------------------------------------------------------

function etagMatches(header: string | null | undefined, etag: string): boolean {
  if (!header) return false;
  const normalize = (value: string) => value.trim().replace(/^W\//, "");
  const target = normalize(etag);
  return header.split(",").some((part) => {
    const candidate = part.trim();
    return candidate === "*" || normalize(candidate) === target;
  });
}

function withPublicHeaders(
  headers: Headers,
  snapshot: ApiSnapshot,
  cacheStatus: "HIT" | "MISS",
): Headers {
  headers.set("Cache-Control", `public, max-age=${remainingMaxAge(snapshot)}`);
  headers.set("X-Cache", cacheStatus);
  return headers;
}

async function jsonEtag(
  snapshot: ApiSnapshot,
  options: { icon: boolean; history: boolean; range: string },
): Promise<string> {
  const fingerprint = [
    "json",
    "v1",
    options.icon ? "i1" : "i0",
    options.history ? `h1:${options.range}` : "h0",
    snapshot.host,
    snapshot.port ?? "auto",
    snapshot.checkedAt,
    snapshot.online ? "1" : "0",
    snapshot.tracked ? "t1" : "t0",
    snapshot.source,
  ].join("|");
  const digest = await sha256Hex(fingerprint);
  return `"j1-${digest.slice(0, 16)}"`;
}

async function cardEtag(
  snapshot: ApiSnapshot,
  options: {
    theme: CardTheme;
    layout: CardLayout;
    title: string;
    showHistory: boolean;
    showIcon: boolean;
    chart: boolean;
    range: string;
  },
): Promise<string> {
  const fingerprint = [
    "card",
    CARD_RENDER_VERSION,
    options.theme,
    options.layout,
    options.showHistory ? "h1" : "h0",
    options.showIcon ? "i1" : "i0",
    options.chart ? "c1" : "c0",
    options.range,
    options.title,
    snapshot.host,
    snapshot.port ?? "auto",
    snapshot.checkedAt,
    snapshot.online ? "1" : "0",
  ].join("|");
  const digest = await sha256Hex(fingerprint);
  return `"c${CARD_RENDER_VERSION}-${digest.slice(0, 16)}"`;
}

function buildStatusJson(
  snapshot: ApiSnapshot,
  options: { icon: boolean; history: boolean; range: HistoryRangeKey },
  cached: boolean,
  origin: string,
) {
  const base = `${origin}/api/v1/card/java/${encodeURIComponent(snapshot.address)}`;
  const body: Record<string, unknown> = {
    ok: true,
    online: snapshot.online,
    address: snapshot.address,
    host: snapshot.host,
    port: snapshot.effectivePort,
    srv: snapshot.srv,
    checkedAt: new Date(snapshot.checkedAt).toISOString(),
    expiresAt: new Date(snapshot.cachedUntil).toISOString(),
    cached,
    tracked: snapshot.tracked,
    latencyMs: snapshot.latencyMs,
    source: snapshot.source,
    version: snapshot.online
      ? { name: snapshot.versionName, protocol: snapshot.protocolVersion }
      : null,
    players: snapshot.online
      ? {
          online: snapshot.playersOnline,
          max: snapshot.playersMax,
          list: snapshot.playersList,
        }
      : null,
    motd: snapshot.online
      ? { clean: snapshot.motdClean, segments: snapshot.motd }
      : { clean: "", segments: [] },
    icon: options.icon ? snapshot.favicon : null,
    images: {
      card: `${base}?theme=dark`,
      cardChart: `${base}?theme=dark&chart=1`,
      compact: `${base}?layout=compact&theme=dark`,
      chart: `${origin}/api/v1/chart/java/${encodeURIComponent(snapshot.address)}?range=24h&theme=dark`,
    },
    error: snapshot.online ? null : snapshot.error || "服务器离线或无法连接",
  };
  if (options.history && snapshot.history) {
    const window = buildHistoryWindow(snapshot.history.samples, options.range);
    body.history = {
      range: window.range,
      rangeSeconds: window.rangeSeconds,
      from: new Date(window.from).toISOString(),
      to: new Date(window.to).toISOString(),
      points: window.points,
      summary: window.summary,
    };
  }
  return body;
}

function buildCardData(
  snapshot: ApiSnapshot,
  title: string,
  range: HistoryRangeKey,
): CardData {
  const samples = snapshot.history ? snapshot.history.samples : [];
  // range 同时作用于心跳条和人数折线图；默认 4h 与 48 条心跳（约 4 小时）一致。
  const window = buildHistoryWindow(samples, range);
  const recent = window.points.slice(-HISTORY_BARS);
  return {
    online: snapshot.online,
    title,
    address: snapshot.address,
    versionName: snapshot.versionName,
    protocolVersion: snapshot.protocolVersion,
    playersOnline: snapshot.playersOnline,
    playersMax: snapshot.playersMax,
    playersSample: snapshot.playersList,
    motd: snapshot.motd,
    latencyMs: snapshot.latencyMs,
    source: snapshot.source,
    checkedAt: snapshot.checkedAt,
    favicon: snapshot.favicon,
    error: snapshot.error,
    tracked: snapshot.tracked,
    history: recent.map((point) => ({
      t: point.t,
      ok: point.online,
      ms: point.latencyMs,
      players: point.players,
    })),
    uptime: window.summary.uptime,
  };
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

type PublicHandler = (c: Context<AppContext>) => Promise<Response> | Response;

function wrap(handler: PublicHandler): (c: Context<AppContext>) => Promise<Response> {
  return async (c) => {
    try {
      return await handler(c);
    } catch (error) {
      if (error instanceof ApiError) {
        return c.json(
          { ok: false, error: error.message, code: error.code ?? "ERROR" },
          error.status as 400,
          { "Cache-Control": "no-store" },
        );
      }
      throw error;
    }
  };
}

routes.on(["GET", "HEAD"], "/status/java/:address", wrap(async (c) => {
  const input = parseAddress(c);
  const selection = resolvePingSelection(c);
  const icon = parseBooleanParam(c.req.query("icon"), true, "icon");
  const history = parseBooleanParam(c.req.query("history"), false, "history");
  const range = parseHistoryRange(c.req.query("range"));
  if (range === null) {
    throw new ApiError(
      400,
      `range 只能是 ${HISTORY_RANGE_KEYS.join(" / ")}`,
      "INVALID_PARAMETER",
    );
  }

  const { snapshot, cached } = await resolveSnapshot(c, input, selection);
  const etag = await jsonEtag(snapshot, { icon, history, range });
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    ETag: etag,
  });
  withPublicHeaders(headers, snapshot, cached ? "HIT" : "MISS");

  if (etagMatches(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (c.req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const origin = new URL(c.req.url).origin;
  const body = buildStatusJson(snapshot, { icon, history, range }, cached, origin);
  return new Response(JSON.stringify(body), { status: 200, headers });
}));

routes.on(["GET", "HEAD"], "/card/java/:address", wrap(async (c) => {
  const input = parseAddress(c);
  const selection = resolvePingSelection(c);
  const theme = parseThemeParam(c.req.query("theme"));
  const layout = parseLayoutParam(c.req.query("layout"));
  const format = parseFormatParam(c.req.query("format"));
  const titleParam = parseTitleParam(c.req.query("title"));
  const historyParam = parseNullableBooleanParam(c.req.query("history"), "history");
  const icon = parseBooleanParam(c.req.query("icon"), true, "icon");
  const chartParam = parseBooleanParam(c.req.query("chart"), false, "chart");
  const rawRange = c.req.query("range");
  const rangeParam = parseHistoryRange(rawRange);
  if (rangeParam === null) {
    throw new ApiError(
      400,
      `range 只能是 ${HISTORY_RANGE_KEYS.join(" / ")}`,
      "INVALID_PARAMETER",
    );
  }
  // 未显式指定时，卡片默认展示最近 4 小时（与 48 条心跳一致）。
  const range: HistoryRangeKey =
    rawRange === undefined || rawRange.trim() === "" ? "4h" : rangeParam;

  const { snapshot, cached } = await resolveSnapshot(c, input, selection);
  const title = titleParam || snapshot.defaultTitle || snapshot.address;
  const hasSamples = Boolean(snapshot.history && snapshot.history.samples.length > 0);
  // history 只控制心跳条；chart 独立生效（card / compact 都支持）。
  const showHistory = layout === "card" && hasSamples && (historyParam === null || historyParam);
  const showIcon = icon;
  const chart = chartParam && hasSamples;

  const etag = await cardEtag(snapshot, {
    theme,
    layout,
    title,
    showHistory,
    showIcon,
    chart,
    range,
  });

  const origin = new URL(c.req.url).origin;
  const titleHash = (await sha256Hex(title)).slice(0, 12);
  const imageKey = `${origin}/__cache/v1/card/v${CARD_RENDER_VERSION}/${format}/${layout}/${theme}/h${showHistory ? 1 : 0}/i${showIcon ? 1 : 0}/c${chart ? 1 : 0}/r${range}/t${titleHash}/${encodeURIComponent(snapshot.host)}/${snapshot.port ?? "auto"}/${snapshot.checkedAt}`;

  const cachedImage = await cacheGet(imageKey);
  if (cachedImage) {
    const headers = new Headers(cachedImage.headers);
    const storedEtag = headers.get("ETag") || etag;
    headers.set("ETag", storedEtag);
    headers.set("Cache-Control", `public, max-age=${remainingMaxAge(snapshot)}`);
    headers.set("X-Cache", "HIT");
    headers.set("X-Snapshot-Cache", cached ? "HIT" : "MISS");
    if (etagMatches(c.req.header("if-none-match"), storedEtag)) {
      return new Response(null, { status: 304, headers });
    }
    if (c.req.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(cachedImage.body, { status: 200, headers });
  }

  const headers = new Headers({
    "Content-Type": "image/svg+xml; charset=utf-8",
    ETag: etag,
  });
  withPublicHeaders(headers, snapshot, "MISS");
  headers.set("X-Snapshot-Cache", cached ? "HIT" : "MISS");

  if (etagMatches(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (c.req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const cardData = buildCardData(snapshot, title, range);
  const svg = renderCardSvg(cardData, {
    theme,
    layout,
    showHistory,
    showIcon,
    chart,
    rangeText: HISTORY_RANGE_LABELS[range],
  });
  const response = new Response(svg, { status: 200, headers });
  await cachePut(imageKey, response.clone());
  return response;
}));

/**
 * 在线人数历史：GET /api/v1/history/java/{address}?range=1h|2h|4h|24h
 *
 * 只读取 D1 中已收录且公开展示服务器的历史样本，不触发实时探测、不写 D1。
 * 数据由 Cron 每 5 分钟写入，因此 1h ≈ 12 个点、2h ≈ 24、4h ≈ 48、24h ≈ 288。
 */
routes.on(["GET", "HEAD"], "/history/java/:address", wrap(async (c) => {
  const input = parseAddress(c);
  const range = parseHistoryRange(c.req.query("range"));
  if (range === null) {
    throw new ApiError(
      400,
      `range 只能是 ${HISTORY_RANGE_KEYS.join(" / ")}`,
      "INVALID_PARAMETER",
    );
  }

  const record = await getVisibleServerHistory(c.env, input.host, input.port);
  if (!record) {
    throw new ApiError(404, NOT_TRACKED_MESSAGE, "SERVER_NOT_TRACKED");
  }

  const now = Date.now();
  const window = buildHistoryWindow(record.history, range, now);
  const address = apiAddress(record.host, record.port);
  const lastSample = window.points.length > 0 ? window.points[window.points.length - 1].t : 0;
  const digest = await sha256Hex(
    ["history", "v1", range, address, lastSample, window.points.length, now - (now % 60_000)].join("|"),
  );
  const etag = `"h1-${digest.slice(0, 16)}"`;

  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    ETag: etag,
    "Cache-Control": "public, max-age=60",
  });

  if (etagMatches(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (c.req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const body = {
    ok: true,
    address,
    host: record.host,
    port: record.port ?? 25565,
    name: record.name,
    checkedAt: record.checkedAt ? new Date(record.checkedAt).toISOString() : null,
    playersMax: record.playersMax,
    range: window.range,
    rangeSeconds: window.rangeSeconds,
    from: new Date(window.from).toISOString(),
    to: new Date(window.to).toISOString(),
    points: window.points,
    summary: window.summary,
    images: {
      chart: `${new URL(c.req.url).origin}/api/v1/chart/java/${encodeURIComponent(address)}?range=${range}&theme=dark`,
    },
  };
  return new Response(JSON.stringify(body), { status: 200, headers });
}));

/**
 * 在线人数曲线图：GET /api/v1/chart/java/{address}?range=1h|2h|4h|24h&theme=dark|light
 *
 * 服务端渲染 SVG，与卡片同一套直角风格；只读取 D1 历史，不触发探测、不写 D1。
 * 渲染结果写入 Cache API（60 秒）并带 ETag，可用于 <img> / Markdown 直接嵌入。
 */
routes.on(["GET", "HEAD"], "/chart/java/:address", wrap(async (c) => {
  const input = parseAddress(c);
  const range = parseHistoryRange(c.req.query("range"));
  if (range === null) {
    throw new ApiError(
      400,
      `range 只能是 ${HISTORY_RANGE_KEYS.join(" / ")}`,
      "INVALID_PARAMETER",
    );
  }
  const theme = parseThemeParam(c.req.query("theme"));
  parseFormatParam(c.req.query("format"));
  const titleParam = parseTitleParam(c.req.query("title"));

  const record = await getVisibleServerHistory(c.env, input.host, input.port);
  if (!record) {
    throw new ApiError(404, NOT_TRACKED_MESSAGE, "SERVER_NOT_TRACKED");
  }

  const now = Date.now();
  const window = buildHistoryWindow(record.history, range, now);
  const address = apiAddress(record.host, record.port);
  const title = titleParam || record.name || address;
  const lastSample = window.points.length > 0 ? window.points[window.points.length - 1].t : 0;

  const digest = await sha256Hex(
    [
      "chart",
      CHART_RENDER_VERSION,
      theme,
      range,
      title,
      address,
      lastSample,
      window.points.length,
    ].join("|"),
  );
  const etag = `"g${CHART_RENDER_VERSION}-${digest.slice(0, 16)}"`;

  const origin = new URL(c.req.url).origin;
  const titleHash = (await sha256Hex(title)).slice(0, 12);
  const imageKey = `${origin}/__cache/v1/chart/v${CHART_RENDER_VERSION}/${theme}/${range}/t${titleHash}/${encodeURIComponent(record.host)}/${record.port ?? "auto"}/${lastSample}/${window.points.length}`;

  const cachedImage = await cacheGet(imageKey);
  if (cachedImage) {
    const headers = new Headers(cachedImage.headers);
    headers.set("ETag", etag);
    headers.set("Cache-Control", "public, max-age=60");
    headers.set("X-Cache", "HIT");
    if (etagMatches(c.req.header("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }
    if (c.req.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(cachedImage.body, { status: 200, headers });
  }

  const headers = new Headers({
    "Content-Type": "image/svg+xml; charset=utf-8",
    ETag: etag,
    "Cache-Control": "public, max-age=60",
    "X-Cache": "MISS",
  });
  if (etagMatches(c.req.header("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (c.req.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }

  const svg = renderChartSvg(
    {
      title,
      address,
      range,
      from: window.from,
      to: window.to,
      points: window.points,
      summary: window.summary,
      playersMax: record.playersMax,
    },
    { theme },
  );
  const response = new Response(svg, { status: 200, headers });
  await cachePut(imageKey, response.clone());
  return response;
}));

export default routes;
