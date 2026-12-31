import assert from "node:assert/strict";
import { test } from "node:test";
import { CHART_RENDER_VERSION, renderChartSvg, type ChartSvgData } from "../worker/lib/chart.ts";
import type { HistoryPoint } from "../worker/lib/history.ts";

const NOW = Date.UTC(2026, 11, 31, 15, 0, 0);
const MINUTE = 60_000;

function point(minutesAgo: number, players: number | null, online = true): HistoryPoint {
  return {
    t: NOW - minutesAgo * MINUTE,
    online,
    players: online ? players : 0,
    latencyMs: online ? 30 : null,
  };
}

function makeData(overrides: Partial<ChartSvgData> = {}): ChartSvgData {
  return {
    title: "Xcon 服务器",
    address: "xcon.top",
    range: "4h",
    from: NOW - 4 * 60 * MINUTE,
    to: NOW,
    points: [point(120, 6), point(60, 12), point(5, 9)],
    summary: {
      samples: 3,
      uptime: 1,
      peakPlayers: 12,
      averagePlayers: 9,
      currentPlayers: 9,
    },
    playersMax: 100,
    ...overrides,
  };
}

test("曲线 SVG 输出 720×340，包含标题、坐标与统计", () => {
  const svg = renderChartSvg(makeData(), { theme: "dark" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="720" height="340"/);
  assert.equal(CHART_RENDER_VERSION, "1");
  assert.ok(svg.includes("Xcon 服务器"));
  assert.ok(svg.includes("xcon.top · 最近 4 小时"));
  assert.ok(svg.includes("当前 9 · 峰值 12 · 平均 9 · 在线率 100%"));
  assert.ok(svg.includes("容量 100"));
  assert.ok(svg.includes("server.mc.ohtoai.top"));
  assert.ok(svg.includes('fill="#63d471"'), "面积使用强调色填充");
  // 3 个数据点 → 至少一条曲线与点
  assert.ok((svg.match(/<path /g) || []).length >= 2);
  assert.ok((svg.match(/<circle /g) || []).length === 3);
  assert.ok(!svg.includes("rx="), "保持直角风格");
});

test("时间范围标签与主题切换", () => {
  const oneHour = renderChartSvg(makeData({ range: "1h" }), { theme: "light" });
  assert.ok(oneHour.includes("最近 1 小时"));
  assert.ok(oneHour.includes('stop-color="#ffffff"'), "浅色主题背景");

  const day = renderChartSvg(makeData({ range: "24h", points: [] }), { theme: "dark" });
  assert.ok(day.includes("最近 24 小时"));
});

test("未知人数会断开曲线，离线点仍计入曲线（人数 0）", () => {
  const svg = renderChartSvg(
    makeData({
      points: [point(90, 4), point(80, null), point(70, 0, false), point(60, 5)],
      summary: { samples: 4, uptime: 0.75, peakPlayers: 5, averagePlayers: 3, currentPlayers: 5 },
    }),
    { theme: "dark" },
  );
  // 两个线段：单点段不画线，因此只有后面 0→5 的一段
  assert.ok(svg.includes('stroke="#63d471"'));
  assert.ok(svg.includes("#ff8181"), "离线点使用危险色");
});

test("没有人数数据时显示占位说明", () => {
  const svg = renderChartSvg(
    makeData({
      points: [point(30, null), point(20, null)],
      summary: { samples: 2, uptime: 1, peakPlayers: null, averagePlayers: null, currentPlayers: null },
    }),
    { theme: "dark" },
  );
  assert.ok(svg.includes("暂无在线人数数据"));
  assert.ok(svg.includes("当前 — · 峰值 — · 平均 — · 在线率 100%"));
});

test("标题与地址会被 XML 转义并截断", () => {
  const svg = renderChartSvg(
    makeData({ title: `<script>alert("x")</script>`, address: "x".repeat(120) + ".top" }),
    { theme: "dark" },
  );
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(svg.includes("…"));
});
