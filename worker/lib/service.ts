import type { Env } from "../env.ts";
import { pingOptionsFromEnv, pingServer } from "./ping.ts";
import {
  listServers,
  savePingResult,
  type ServerStatusRecord,
  type ServerWithStatus,
} from "./store.ts";

/** 同时最多 4 个检测任务，低于 Workers 每次调用 6 个并发出站连接的限制。 */
const MAX_CONCURRENCY = 4;
/** 与 dash.ohtoai.top 一致：数据超过 15 分钟才由访问自动补测（正常情况下 Cron 每 5 分钟已更新）。 */
const DEFAULT_STALE_SECONDS = 900;
/** 已登录管理员手动强制刷新的最小间隔，避免连续点击重复检测。 */
export const FORCE_REFRESH_MIN_INTERVAL_MS = 45_000;

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      try {
        await worker(items[index]);
      } catch (error) {
        console.error("Server check task failed", error);
      }
    }
  });
  await Promise.all(runners);
}

export async function refreshServers(
  env: Env,
  servers: ServerWithStatus[],
): Promise<void> {
  if (servers.length === 0) return;
  const options = pingOptionsFromEnv(env);
  await mapWithConcurrency(servers, MAX_CONCURRENCY, async (server) => {
    const result = await pingServer({ host: server.host, port: server.port }, options);
    await savePingResult(env, server, result);
  });
}

export async function refreshAllServers(env: Env): Promise<ServerWithStatus[]> {
  const servers = await listServers(env);
  await refreshServers(env, servers);
  return servers;
}

export function staleAfterMs(env: Pick<Env, "STATUS_STALE_SECONDS">): number {
  const raw = Number.parseInt(env.STATUS_STALE_SECONDS || "", 10);
  const seconds = Number.isFinite(raw)
    ? Math.min(3600, Math.max(60, raw))
    : DEFAULT_STALE_SECONDS;
  return seconds * 1000;
}

/**
 * 公开接口访问时按需补测：
 *  - 普通访问：状态缺失或超过 STATUS_STALE_SECONDS（默认 15 分钟）才补测；
 *  - force（已登录管理员手动刷新）：只重测距上次检测超过 45 秒的服务器。
 * 返回本次是否真正触发了检测。
 */
export async function ensureFreshStatus(
  env: Env,
  servers: ServerWithStatus[],
  options: { force?: boolean } = {},
): Promise<boolean> {
  const now = Date.now();
  const maxAge = options.force ? FORCE_REFRESH_MIN_INTERVAL_MS : staleAfterMs(env);
  const stale = servers.filter(
    (server) => !server.status || now - server.status.checkedAt > maxAge,
  );
  if (stale.length === 0) return false;
  await refreshServers(env, stale);
  return true;
}

export async function checkServerNow(
  env: Env,
  server: ServerWithStatus,
): Promise<ServerStatusRecord> {
  const options = pingOptionsFromEnv(env);
  const result = await pingServer({ host: server.host, port: server.port }, options);
  return savePingResult(env, server, result);
}
