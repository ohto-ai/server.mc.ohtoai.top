/**
 * 在线人数曲线 SVG 渲染（服务端，纯函数）。
 *
 * 与卡片同一套配色与直角风格，用于 /api/v1/chart/java/{address}?range=1h|2h|4h|24h。
 */

import {
  FONT_MONO,
  FONT_SANS,
  PALETTES,
  escapeXml,
  truncateUnits,
  type CardTheme,
} from "./card.ts";
import type { HistoryPoint, HistoryRangeKey, HistorySummary } from "./history.ts";

// 渲染逻辑变更时必须 +1：同时失效 Cache API 图片缓存与 ETag。
export const CHART_RENDER_VERSION = "3";

export interface ChartSvgData {
  title: string;
  address: string;
  range: HistoryRangeKey;
  from: number;
  to: number;
  points: HistoryPoint[];
  summary: HistorySummary;
  playersMax: number | null;
}

export interface ChartSvgOptions {
  theme: CardTheme;
}

const WIDTH = 720;
const HEIGHT = 340;
const PAD_L = 46;
const PAD_R = 28;
const PLOT_TOP = 118;
const PLOT_BOTTOM = 268;

const RANGE_LABELS: Record<HistoryRangeKey, string> = {
  "1h": "最近 1 小时",
  "2h": "最近 2 小时",
  "4h": "最近 4 小时",
  "24h": "最近 24 小时",
};

const CLOCK_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function clock(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "—" : CLOCK_FORMAT.format(date);
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 5;
  const pow = 10 ** Math.floor(Math.log10(value));
  const n = value / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return Math.max(5, step * pow);
}

function tipWidth(label: string): number {
  let units = 0;
  for (const char of label) {
    units += /[\u2e80-\u9fff\uff00-\uffef]/.test(char) ? 2 : 1;
  }
  return units * 6.2 + 16;
}

function statsText(summary: HistorySummary): string {
  const current = summary.currentPlayers === null ? "—" : String(summary.currentPlayers);
  const peak = summary.peakPlayers === null ? "—" : String(summary.peakPlayers);
  const average = summary.averagePlayers === null ? "—" : String(summary.averagePlayers);
  const uptime =
    summary.uptime === null ? "—" : `${Math.round(summary.uptime * 100)}%`;
  return `当前 ${current} · 峰值 ${peak} · 平均 ${average} · 在线率 ${uptime}`;
}

/** 连续的有效点切成线段，遇到未知人数断开。 */
function segmentPoints(points: HistoryPoint[]): HistoryPoint[][] {
  const segments: HistoryPoint[][] = [];
  let current: HistoryPoint[] = [];
  for (const point of points) {
    if (typeof point.players === "number") {
      current.push(point);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

export function renderChartSvg(data: ChartSvgData, options: ChartSvgOptions): string {
  const p = PALETTES[options.theme] ?? PALETTES.dark;
  const plotW = WIDTH - PAD_L - PAD_R;
  const plotH = PLOT_BOTTOM - PLOT_TOP;

  const known = data.points.filter((point) => typeof point.players === "number");
  const yMax = niceMax(
    Math.max(data.summary.peakPlayers ?? 0, ...known.map((point) => point.players ?? 0), 1),
  );

  const span = Math.max(1, data.to - data.from);
  const xOf = (t: number) =>
    PAD_L + Math.min(1, Math.max(0, (t - data.from) / span)) * plotW;
  const yOf = (players: number) =>
    PLOT_TOP + plotH - (Math.min(players, yMax) / yMax) * plotH;

  const title = truncateUnits(data.title || data.address, 46);
  const subtitle = truncateUnits(`${data.address} · ${RANGE_LABELS[data.range]}`, 90);

  const grid: string[] = [];
  for (const [ratio, value] of [
    [0, yMax],
    [0.5, Math.round(yMax / 2)],
    [1, 0],
  ] as const) {
    const y = PLOT_TOP + plotH * ratio;
    grid.push(
      `<line x1="${PAD_L}" y1="${y}" x2="${WIDTH - PAD_R}" y2="${y}" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>`,
      `<text x="${PAD_L - 8}" y="${y + 4}" text-anchor="end" font-family="${FONT_MONO}" font-size="11" fill="${p.faint}">${value}</text>`,
    );
  }

  const xLabels: string[] = [];
  for (const [ratio, time] of [
    [0, data.from],
    [0.5, data.from + span / 2],
    [1, data.to],
  ] as const) {
    const anchor = ratio === 0 ? "start" : ratio === 1 ? "end" : "middle";
    xLabels.push(
      `<text x="${(PAD_L + plotW * ratio).toFixed(1)}" y="${PLOT_BOTTOM + 20}" text-anchor="${anchor}" font-family="${FONT_MONO}" font-size="11" fill="${p.faint}">${escapeXml(clock(time))}</text>`,
    );
  }

  const shapes: string[] = [];
  for (const segment of segmentPoints(data.points)) {
    const coords = segment.map((point) => [xOf(point.t), yOf(point.players ?? 0)] as const);
    if (coords.length > 1) {
      const line = coords
        .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
        .join(" ");
      const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${PLOT_BOTTOM} L${coords[0][0].toFixed(1)},${PLOT_BOTTOM} Z`;
      shapes.push(`<path d="${area}" fill="${p.accentStrong}" fill-opacity="0.14"/>`);
      shapes.push(
        `<path d="${line}" fill="none" stroke="${p.accentStrong}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
    }
    if (data.points.length <= 72) {
      for (const point of segment) {
        const x = xOf(point.t).toFixed(1);
        const y = yOf(point.players ?? 0).toFixed(1);
        const color = point.online ? p.accentStrong : p.danger;
        shapes.push(`<circle cx="${x}" cy="${y}" r="2.6" fill="${color}"/>`);
      }
    }
  }

  // 无 JS 悬停提示：按列生成透明命中区，每个命中区里嵌一个 <title>。
  // 浏览器只有在内联 SVG 或 <object>/<iframe> 嵌入时才会显示 <title>；<img> 引用的 SVG 不显示。
  const hits: string[] = [];
  if (data.points.length > 0) {
    const columns = Math.min(90, Math.max(1, data.points.length));
    const bandWidth = plotW / columns;
    const byColumn = new Map<number, HistoryPoint>();
    for (const point of data.points) {
      const ratio = span > 0 ? (point.t - data.from) / span : 0;
      const column = Math.min(columns - 1, Math.max(0, Math.floor(ratio * columns)));
      // 同一列取最新的样本
      const existing = byColumn.get(column);
      if (!existing || point.t >= existing.t) byColumn.set(column, point);
    }
    for (const [column, point] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
      const label =
        point.players === null
          ? `${clock(point.t)} · 人数未知`
          : `${clock(point.t)} · ${point.players} 人${point.online ? "" : "（离线）"}`;
      const x = PAD_L + column * bandWidth;
      const px = xOf(point.t);
      const py = yOf(point.players ?? 0);

      // Chrome 不会在独立 SVG 文档里显示原生 <title>，所以同时画一个 CSS :hover 提示框；
      // 内联/object 场景下 <title> 仍可作为后备与无障碍文本。
      const width = tipWidth(label);
      const boxX = Math.min(Math.max(PAD_L, px - width / 2), WIDTH - PAD_R - width);
      const boxY = py - 30 >= PLOT_TOP - 6 ? py - 30 : py + 12;
      hits.push(
        `<g class="hit"><rect class="hit-area" x="${x.toFixed(1)}" y="${PLOT_TOP - 6}" width="${bandWidth.toFixed(1)}" height="${plotH + 12}" fill="transparent" pointer-events="all"><title>${escapeXml(label)}</title></rect>` +
          `<g class="tip" transform="translate(${boxX.toFixed(1)},${boxY.toFixed(1)})">` +
          `<rect width="${width.toFixed(1)}" height="20" fill="${p.panelBg}" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>` +
          `<text x="8" y="14" font-family="${FONT_MONO}" font-size="11" fill="${p.panelText}">${escapeXml(label)}</text>` +
          `</g></g>`,
      );
    }
  }

  const emptyNote =
    known.length === 0
      ? `<text x="${PAD_L + plotW / 2}" y="${PLOT_TOP + plotH / 2}" text-anchor="middle" font-family="${FONT_SANS}" font-size="14" fill="${p.muted}">暂无在线人数数据，每 5 分钟记录一次</text>`
      : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeXml(`${data.title || data.address} 在线人数（${RANGE_LABELS[data.range]}）`)}">
  <title>${escapeXml(`${data.title || data.address} · 在线人数 · ${RANGE_LABELS[data.range]}`)}</title>
  <defs>
    <linearGradient id="chart-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.bgTop}"/>
      <stop offset="1" stop-color="${p.bgBottom}"/>
    </linearGradient>
    <pattern id="chart-grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="${p.grid}" stroke-opacity="${p.gridOpacity}" stroke-width="1"/>
    </pattern>
    <clipPath id="chart-clip"><rect x="${PAD_L}" y="${PLOT_TOP - 6}" width="${plotW}" height="${plotH + 12}"/></clipPath>
    <clipPath id="chart-title-clip"><rect x="${PAD_L - 18}" y="26" width="600" height="34"/></clipPath>
    <clipPath id="chart-subtitle-clip"><rect x="${PAD_L - 18}" y="60" width="660" height="22"/></clipPath>
  </defs>
  <style>
    .chart-hits .hit-area { fill: transparent; pointer-events: all; }
    .chart-hits .tip { opacity: 0; pointer-events: none; transition: opacity 80ms linear; }
    .chart-hits .hit:hover .tip { opacity: 1; }
  </style>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#chart-bg)"/>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#chart-grid)"/>
  <rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${HEIGHT - 1}" fill="none" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>
  <rect x="0" y="0" width="${WIDTH}" height="2" fill="${p.accentStrong}"/>

  <text x="${PAD_L - 18}" y="52" font-family="${FONT_SANS}" font-size="22" font-weight="700" fill="${p.text}" clip-path="url(#chart-title-clip)">${escapeXml(title)}</text>
  <text x="${PAD_L - 18}" y="76" font-family="${FONT_MONO}" font-size="12.5" fill="${p.muted}" clip-path="url(#chart-subtitle-clip)">${escapeXml(subtitle)}</text>
  <text x="${WIDTH - PAD_R}" y="52" text-anchor="end" font-family="${FONT_MONO}" font-size="12" fill="${p.faint}">${escapeXml(`容量 ${data.playersMax ?? "—"}`)}</text>

  ${grid.join("")}
  <g clip-path="url(#chart-clip)">${shapes.join("")}</g>
  <g class="chart-hits">${hits.join("")}</g>
  ${xLabels.join("")}
  ${emptyNote}

  <line x1="${PAD_L}" y1="${PLOT_BOTTOM + 30}" x2="${WIDTH - PAD_R}" y2="${PLOT_BOTTOM + 30}" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>
  <text x="${PAD_L - 18}" y="${PLOT_BOTTOM + 54}" font-family="${FONT_MONO}" font-size="12" fill="${p.textSoft}">${escapeXml(statsText(data.summary))}</text>
  <text x="${WIDTH - PAD_R}" y="${PLOT_BOTTOM + 54}" text-anchor="end" font-family="${FONT_SANS}" font-size="11" fill="${p.faint}">server.mc.ohtoai.top</text>
</svg>`;
}
