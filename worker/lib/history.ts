/**
 * 在线人数历史：时间窗过滤、补齐与统计（纯函数，便于测试）。
 *
 * 历史样本由 Cron 每 5 分钟写入一条，每台保留 288 条（约 24 小时）。
 * 支持的时间范围与样本密度：
 *   1h  → 最多 12 个点
 *   2h  → 最多 24 个点
 *   4h  → 最多 48 个点
 *   24h → 最多 288 个点
 */

import type { HistorySample } from "./store.ts";

export const HISTORY_RANGES = {
  "1h": 3600,
  "2h": 7200,
  "4h": 14_400,
  "24h": 86_400,
} as const;

export type HistoryRangeKey = keyof typeof HISTORY_RANGES;

export const HISTORY_RANGE_KEYS = Object.keys(HISTORY_RANGES) as HistoryRangeKey[];
export const DEFAULT_HISTORY_RANGE: HistoryRangeKey = "24h";

export const HISTORY_RANGE_LABELS: Record<HistoryRangeKey, string> = {
  "1h": "最近 1 小时",
  "2h": "最近 2 小时",
  "4h": "最近 4 小时",
  "24h": "最近 24 小时",
};

export interface HistoryPoint {
  /** Unix 毫秒时间戳。 */
  t: number;
  online: boolean;
  /** 在线人数；离线为 0，未知为 null。 */
  players: number | null;
  latencyMs: number | null;
}

export interface HistorySummary {
  samples: number;
  /** 在线率 0–1；没有样本时为 null。 */
  uptime: number | null;
  /** 时间窗内的峰值在线人数（忽略未知点）。 */
  peakPlayers: number | null;
  /** 平均在线人数，保留一位小数（忽略未知点）。 */
  averagePlayers: number | null;
  /** 最后一个点的在线人数。 */
  currentPlayers: number | null;
}

export interface HistoryWindow {
  range: HistoryRangeKey;
  rangeSeconds: number;
  from: number;
  to: number;
  points: HistoryPoint[];
  summary: HistorySummary;
}

/**
 * 解析 range 参数：空值使用默认 24h；非法值返回 null，由调用方返回 400。
 */
export function parseHistoryRange(raw: string | undefined): HistoryRangeKey | null {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return DEFAULT_HISTORY_RANGE;
  }
  const key = raw.trim().toLowerCase();
  return (HISTORY_RANGE_KEYS as string[]).includes(key)
    ? (key as HistoryRangeKey)
    : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function buildHistoryWindow(
  samples: HistorySample[],
  range: HistoryRangeKey,
  now: number = Date.now(),
): HistoryWindow {
  const rangeSeconds = HISTORY_RANGES[range];
  const from = now - rangeSeconds * 1000;

  const points: HistoryPoint[] = samples
    .filter((sample) => Number.isFinite(sample.t) && sample.t >= from && sample.t <= now + 60_000)
    .sort((a, b) => a.t - b.t)
    .map((sample) => ({
      t: sample.t,
      online: sample.ok,
      players: sample.ok ? (sample.players ?? null) : 0,
      latencyMs: sample.ms ?? null,
    }));

  let onlineCount = 0;
  let knownCount = 0;
  let playersSum = 0;
  let peak: number | null = null;

  for (const point of points) {
    if (point.online) onlineCount += 1;
    if (point.players === null) continue;
    knownCount += 1;
    playersSum += point.players;
    if (peak === null || point.players > peak) peak = point.players;
  }

  const last = points.length > 0 ? points[points.length - 1] : null;

  return {
    range,
    rangeSeconds,
    from,
    to: now,
    points,
    summary: {
      samples: points.length,
      uptime: points.length > 0 ? onlineCount / points.length : null,
      peakPlayers: peak,
      averagePlayers: knownCount > 0 ? round1(playersSum / knownCount) : null,
      currentPlayers: last ? last.players : null,
    },
  };
}
