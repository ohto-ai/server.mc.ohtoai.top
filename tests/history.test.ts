import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_HISTORY_RANGE,
  HISTORY_RANGE_KEYS,
  buildHistoryWindow,
  parseHistoryRange,
} from "../worker/lib/history.ts";
import type { HistorySample } from "../worker/lib/store.ts";

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
const MINUTE = 60_000;

function sample(minutesAgo: number, players: number | null, ok = true): HistorySample {
  return {
    t: NOW - minutesAgo * MINUTE,
    ok,
    ms: ok ? 30 : null,
    players: ok ? players : 0,
  };
}

test("range 解析：默认 24h、大小写不敏感、非法值返回 null", () => {
  assert.deepEqual(HISTORY_RANGE_KEYS, ["1h", "2h", "4h", "24h"]);
  assert.equal(DEFAULT_HISTORY_RANGE, "24h");
  assert.equal(parseHistoryRange(undefined), "24h");
  assert.equal(parseHistoryRange(""), "24h");
  assert.equal(parseHistoryRange("4h"), "4h");
  assert.equal(parseHistoryRange(" 1H "), "1h");
  assert.equal(parseHistoryRange("12h"), null);
  assert.equal(parseHistoryRange("1d"), null);
});

test("按时间窗过滤，只保留范围内的样本并升序排列", () => {
  const samples: HistorySample[] = [
    sample(200, 5),
    sample(30, 3),
    sample(5, 7),
    sample(90, 4),
  ];
  const oneHour = buildHistoryWindow(samples, "1h", NOW);
  assert.deepEqual(oneHour.points.map((point) => point.players), [3, 7]);
  assert.equal(oneHour.rangeSeconds, 3600);

  // 200 分钟前的样本在 4 小时窗口内，但不在 1 小时窗口内
  const fourHours = buildHistoryWindow(samples, "4h", NOW);
  assert.deepEqual(fourHours.points.map((point) => point.players), [5, 4, 3, 7]);

  const day = buildHistoryWindow(samples, "24h", NOW);
  assert.deepEqual(day.points.map((point) => point.players), [5, 4, 3, 7]);
  assert.equal(day.points[0].t, NOW - 200 * MINUTE);
  assert.equal(day.to, NOW);
  assert.equal(day.from, NOW - 86_400_000);
});

test("离线样本人数记为 0，未知人数保留 null 且不参与统计", () => {
  const window = buildHistoryWindow(
    [
      sample(20, 4),
      sample(15, null),
      { t: NOW - 10 * MINUTE, ok: false, ms: null, players: 99 },
      sample(5, 6),
    ],
    "1h",
    NOW,
  );
  assert.deepEqual(
    window.points.map((point) => ({ players: point.players, online: point.online })),
    [
      { players: 4, online: true },
      { players: null, online: true },
      { players: 0, online: false },
      { players: 6, online: true },
    ],
  );
  assert.equal(window.summary.samples, 4);
  assert.equal(window.summary.peakPlayers, 6);
  assert.equal(window.summary.averagePlayers, 3.3);
  assert.equal(window.summary.currentPlayers, 6);
  assert.equal(window.summary.uptime, 0.75);
});

test("空窗口与全部未知时的统计为 null", () => {
  const empty = buildHistoryWindow([], "1h", NOW);
  assert.deepEqual(empty.points, []);
  assert.deepEqual(empty.summary, {
    samples: 0,
    uptime: null,
    peakPlayers: null,
    averagePlayers: null,
    currentPlayers: null,
  });

  const unknown = buildHistoryWindow([sample(10, null), sample(5, null)], "1h", NOW);
  assert.equal(unknown.summary.samples, 2);
  assert.equal(unknown.summary.peakPlayers, null);
  assert.equal(unknown.summary.averagePlayers, null);
  assert.equal(unknown.summary.currentPlayers, null);
  assert.equal(unknown.summary.uptime, 1);
});

test("旧样本没有 players 字段时按未知处理，不影响曲线绘制", () => {
  const legacy = [{ t: NOW - 10 * MINUTE, ok: true, ms: 20 } as unknown as HistorySample];
  const window = buildHistoryWindow(legacy, "1h", NOW);
  assert.equal(window.points.length, 1);
  assert.equal(window.points[0].players, null);
  assert.equal(window.points[0].latencyMs, 20);
});

test("未来时间（时钟偏差）不会越过 to + 1 分钟", () => {
  const future = { t: NOW + 30_000, ok: true, ms: 20, players: 3 };
  const tooFar = { t: NOW + 5 * MINUTE, ok: true, ms: 20, players: 9 };
  const window = buildHistoryWindow([future, tooFar], "1h", NOW);
  assert.deepEqual(window.points.map((point) => point.players), [3]);
});
