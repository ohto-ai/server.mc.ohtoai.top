/**
 * 公开 API 的 SVG 状态图渲染（纯函数，不依赖 Workers API）。
 *
 * 视觉与主页卡片一致：直角、深/浅主题、MOTD 彩色片段、玩家进度、版本、延迟、
 * 可选 48 次心跳条。默认 SVG，不依赖字体文件或 wasm 光栅化。
 */

import type { MotdSegment } from "./motd.ts";
import type { PlayerSample } from "./protocol.ts";

export const CARD_RENDER_VERSION = "4";

export type CardTheme = "dark" | "light";
export type CardLayout = "card" | "compact";

export interface CardHistorySample {
  t: number;
  ok: boolean;
  ms: number | null;
  /** 当次检测的在线人数；未知为 null，离线为 0。 */
  players?: number | null;
}

export interface CardData {
  online: boolean;
  title: string;
  address: string;
  versionName: string | null;
  protocolVersion: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  playersSample: PlayerSample[];
  motd: MotdSegment[];
  latencyMs: number | null;
  source: "socket" | "api";
  checkedAt: number;
  favicon: string | null;
  error: string | null;
  tracked: boolean;
  history: CardHistorySample[];
  uptime: number | null;
}

export interface CardOptions {
  theme: CardTheme;
  layout: CardLayout;
  /** 是否显示心跳条（chart 开启时由 chart 取代）。 */
  showHistory: boolean;
  showIcon: boolean;
  /** true 时改为显示在线人数折线图，card / compact 布局都支持。 */
  chart?: boolean;
  /** 图表时间范围文案，例如「最近 4 小时」。 */
  rangeText?: string;
}

export interface Palette {
  bgTop: string;
  bgBottom: string;
  border: string;
  borderOpacity: number;
  borderSoftOpacity: number;
  text: string;
  textSoft: string;
  muted: string;
  faint: string;
  accent: string;
  accentStrong: string;
  danger: string;
  grid: string;
  gridOpacity: number;
  iconBg: string;
  panelBg: string;
  panelBorder: string;
  panelText: string;
  barBg: string;
  barEmptyOpacity: number;
}

export const PALETTES: Record<CardTheme, Palette> = {
  dark: {
    bgTop: "#132018",
    bgBottom: "#0f1711",
    border: "#aadcb2",
    borderOpacity: 0.24,
    borderSoftOpacity: 0.12,
    text: "#eef5ef",
    textSoft: "#c6d5c9",
    muted: "#8ca292",
    faint: "#607567",
    accent: "#8df09a",
    accentStrong: "#63d471",
    danger: "#ff8181",
    grid: "#aadcb2",
    gridOpacity: 0.045,
    iconBg: "#1a2b20",
    panelBg: "#0b120d",
    panelBorder: "#aadcb2",
    panelText: "#e8f0ea",
    barBg: "#1a2b20",
    barEmptyOpacity: 0.5,
  },
  light: {
    bgTop: "#ffffff",
    bgBottom: "#f7faf5",
    border: "#183a23",
    borderOpacity: 0.22,
    borderSoftOpacity: 0.11,
    text: "#122117",
    textSoft: "#2f4737",
    muted: "#5d7366",
    faint: "#819588",
    accent: "#1d7c33",
    accentStrong: "#2e9d45",
    danger: "#cc4242",
    grid: "#183a23",
    gridOpacity: 0.05,
    iconBg: "#edf3e9",
    panelBg: "#0f1812",
    panelBorder: "#000000",
    panelText: "#e8f0ea",
    barBg: "#e3ece0",
    barEmptyOpacity: 0.55,
  },
};

export const FONT_SANS =
  "Inter, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif";
export const FONT_MONO =
  "'JetBrains Mono', 'Cascadia Mono', 'SFMono-Regular', Consolas, 'Liberation Mono', monospace";
const HISTORY_BARS = 48;

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function escapeXml(value: string): string {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}

function charUnits(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function displayUnits(text: string): number {
  let units = 0;
  for (const char of text) units += charUnits(char);
  return units;
}

function cleanSingleLine(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncateUnits(value: string, maxUnits: number): string {
  const clean = cleanSingleLine(value);
  if (maxUnits <= 0) return "";
  if (displayUnits(clean) <= maxUnits) return clean;
  let out = "";
  let units = 0;
  for (const char of clean) {
    const width = charUnits(char);
    if (units + width > maxUnits - 1) break;
    out += char;
    units += width;
  }
  return `${out.trimEnd()}…`;
}

function isSafeHexColor(value: string | undefined): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

interface MotdRun {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underlined?: boolean;
  strikethrough?: boolean;
}

function sameRunStyle(a: Omit<MotdRun, "text">, b: Omit<MotdRun, "text">): boolean {
  return (
    (a.color || "") === (b.color || "") &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underlined) === Boolean(b.underlined) &&
    Boolean(a.strikethrough) === Boolean(b.strikethrough)
  );
}

function wrapMotd(segments: MotdSegment[], maxUnits: number, maxLines: number): MotdRun[][] {
  const lines: MotdRun[][] = [[]];
  let lineUnits = 0;
  let truncated = false;

  outer: for (const segment of segments) {
    const style = {
      color: isSafeHexColor(segment.color) ? segment.color : undefined,
      bold: segment.bold,
      italic: segment.italic,
      underlined: segment.underlined,
      strikethrough: segment.strikethrough,
    };
    for (const char of Array.from(segment.text || "")) {
      if (char === "\n") {
        if (lines.length >= maxLines) {
          truncated = true;
          break outer;
        }
        lines.push([]);
        lineUnits = 0;
        continue;
      }
      const width = charUnits(char);
      if (lineUnits + width > maxUnits && lineUnits > 0) {
        if (lines.length >= maxLines) {
          truncated = true;
          break outer;
        }
        lines.push([]);
        lineUnits = 0;
      }
      const current = lines[lines.length - 1];
      const last = current[current.length - 1];
      if (last && sameRunStyle(last, style)) {
        last.text += char;
      } else {
        current.push({ text: char, ...style });
      }
      lineUnits += width;
    }
  }

  while (lines.length > 1 && lines[lines.length - 1].length === 0) lines.pop();

  if (truncated) {
    const lastLine = lines[lines.length - 1];
    const lastRun = lastLine[lastLine.length - 1];
    if (lastRun) lastRun.text = `${lastRun.text.replace(/\s+$/, "")}…`;
    else lastLine.push({ text: "…" });
  }
  return lines;
}

function renderMotdLines(
  lines: MotdRun[][],
  x: number,
  firstBaseline: number,
  lineHeight: number,
  defaultFill: string,
): string {
  const out: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length === 0) continue;
    const spans = line
      .map((run) => {
        const attrs: string[] = [];
        if (isSafeHexColor(run.color)) attrs.push(`fill="${run.color}"`);
        if (run.bold) attrs.push('font-weight="700"');
        if (run.italic) attrs.push('font-style="italic"');
        const decoration = [
          run.underlined ? "underline" : "",
          run.strikethrough ? "line-through" : "",
        ]
          .filter(Boolean)
          .join(" ");
        if (decoration) attrs.push(`text-decoration="${decoration}"`);
        return `<tspan${attrs.length ? ` ${attrs.join(" ")}` : ""}>${escapeXml(run.text)}</tspan>`;
      })
      .join("");
    out.push(
      `<text x="${x}" y="${firstBaseline + index * lineHeight}" fill="${defaultFill}" xml:space="preserve">${spans}</text>`,
    );
  }
  return out.join("");
}

function fallbackCube(x: number, y: number, size: number): string {
  const scale = size / 64;
  return `<g transform="translate(${x},${y}) scale(${scale})">
    <polygon points="32,9 56,22 32,35 8,22" fill="#6fd35f"/>
    <polygon points="8,22 32,35 32,57 8,44" fill="#8a5a36"/>
    <polygon points="56,22 32,35 32,57 56,44" fill="#6b4428"/>
    <polygon points="8,22 32,35 32,41 24,37 18,41 8,28" fill="#54bd4f"/>
    <polygon points="56,22 32,35 32,41 40,37 46,41 56,28" fill="#46a443"/>
  </g>`;
}

function renderIcon(data: CardData, options: CardOptions, x: number, y: number, size: number, p: Palette): string {
  const hasFavicon =
    options.showIcon &&
    typeof data.favicon === "string" &&
    data.favicon.startsWith("data:image/png;base64,");
  const inner = hasFavicon
    ? `<image href="${data.favicon}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="xMidYMid slice" style="image-rendering:pixelated"/>`
    : fallbackCube(x, y, size);
  return `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="${p.iconBg}"/>
    <g clip-path="url(#clip-icon)">${inner}</g>
    <rect x="${x + 0.5}" y="${y + 0.5}" width="${size - 1}" height="${size - 1}" fill="none" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>`;
}

function renderBadge(data: CardData, x: number, y: number, p: Palette): string {
  const width = 72;
  const height = 28;
  const color = data.online ? p.accent : p.danger;
  const fillBase = data.online ? p.accentStrong : p.danger;
  const label = data.online ? "在线" : "离线";
  return `<g>
    <rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${fillBase}" fill-opacity="0.14" stroke="${fillBase}" stroke-opacity="0.4"/>
    <rect x="${x + 11}" y="${y + 11}" width="6" height="6" fill="${color}"/>
    <text x="${x + 23}" y="${y + 19}" font-size="12" font-weight="700" fill="${color}">${label}</text>
  </g>`;
}

function playerPercent(data: CardData): number {
  if (!data.online) return 0;
  const online = data.playersOnline;
  const max = data.playersMax;
  if (online === null || max === null || max <= 0) return 0;
  return Math.min(100, Math.max(0, (online / max) * 100));
}

function playersText(data: CardData): string {
  if (!data.online || data.playersOnline === null) return "—";
  if (data.playersMax !== null) return `${data.playersOnline} / ${data.playersMax}`;
  return String(data.playersOnline);
}

function versionText(data: CardData): string {
  if (!data.online) return "—";
  if (data.versionName) return data.versionName;
  if (data.protocolVersion !== null) return `协议 ${data.protocolVersion}`;
  return "—";
}

function latencyText(data: CardData): string {
  if (!data.online || data.latencyMs === null) return "—";
  return `${Math.round(data.latencyMs)} ms`;
}

function sourceLabel(data: CardData): string {
  return data.source === "api" ? "API 回退" : "直连检测";
}

function renderHistory(data: CardData, x: number, y: number, width: number, p: Palette): string {
  const samples = data.history.slice(-HISTORY_BARS);
  const emptySlots = Math.max(0, HISTORY_BARS - samples.length);
  const gap = 2;
  const barWidth = (width - (HISTORY_BARS - 1) * gap) / HISTORY_BARS;
  const bars: string[] = [];
  for (let index = 0; index < HISTORY_BARS; index += 1) {
    const bx = x + index * (barWidth + gap);
    const isEmpty = index < emptySlots;
    bars.push(
      `<rect x="${bx.toFixed(2)}" y="${y}" width="${barWidth.toFixed(2)}" height="22" fill="${p.barBg}"${isEmpty ? ` opacity="${p.barEmptyOpacity}"` : ""}/>`,
    );
    if (isEmpty) continue;
    const sample = samples[index - emptySlots];
    if (sample.ok) {
      bars.push(
        `<rect x="${bx.toFixed(2)}" y="${y}" width="${barWidth.toFixed(2)}" height="22" fill="${p.accentStrong}" opacity="0.85"/>`,
      );
    } else {
      bars.push(
        `<rect x="${bx.toFixed(2)}" y="${(y + 14.08).toFixed(2)}" width="${barWidth.toFixed(2)}" height="7.92" fill="${p.danger}" opacity="0.85"/>`,
      );
    }
  }
  const uptime = data.uptime === null ? "—" : `${Math.max(0, Math.min(100, Math.round(data.uptime * 100)))}%`;
  return `<text x="${x}" y="${y - 10}" font-size="11" fill="${p.faint}">近期状态</text>
    <text x="${x + width}" y="${y - 10}" text-anchor="end" font-family="${FONT_MONO}" font-size="11" fill="${p.muted}">在线率 ${uptime}</text>
    ${bars.join("")}`;
}

/** 紧凑的在线人数折线图，替换卡片里的心跳条。 */
const CHART_TOOLTIP_STYLE = `<style>
    .chart-hits .hit-area { fill: transparent; pointer-events: all; }
    .chart-hits .tip { opacity: 0; pointer-events: none; transition: opacity 80ms linear; }
    .chart-hits .hit:hover .tip { opacity: 1; }
  </style>`;

function tipWidth(label: string): number {
  let units = 0;
  for (const char of label) {
    units += /[\u2e80-\u9fff\uff00-\uffef]/.test(char) ? 2 : 1;
  }
  return units * 5.8 + 14;
}

function renderHistoryChart(
  data: CardData,
  x: number,
  y: number,
  width: number,
  height: number,
  p: Palette,
  rangeText?: string,
): string {
  const samples = data.history.slice(-HISTORY_BARS);
  const uptime =
    data.uptime === null
      ? "—"
      : `${Math.max(0, Math.min(100, Math.round(data.uptime * 100)))}%`;
  const label = rangeText ? `在线人数 · ${rangeText}` : "在线人数";
  const header =
    `<text x="${x}" y="${y - 10}" font-size="11" fill="${p.faint}">${escapeXml(label)}</text>` +
    `<text x="${x + width}" y="${y - 10}" text-anchor="end" font-family="${FONT_MONO}" font-size="11" fill="${p.muted}">在线率 ${uptime}</text>`;

  const known = samples.filter((sample) => typeof sample.players === "number");
  if (known.length === 0) {
    return `${header}<text x="${x}" y="${y + height / 2 + 4}" font-size="11" fill="${p.faint}">暂无在线人数数据</text>`;
  }

  const maxPlayers = Math.max(1, ...known.map((sample) => sample.players ?? 0));
  const pow = 10 ** Math.floor(Math.log10(maxPlayers));
  const ratio = maxPlayers / pow;
  const step = ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10;
  const yMax = Math.max(5, step * pow);

  const first = samples[0].t;
  const last = samples[samples.length - 1].t;
  const span = Math.max(1, last - first);
  const xOf = (t: number) => x + Math.min(1, Math.max(0, (t - first) / span)) * width;
  const yOf = (players: number) => y + height - (Math.min(players, yMax) / yMax) * height;

  // 网格：0 / 一半 / 上限
  const grid = [0, 0.5, 1]
    .map((r) => {
      const gy = y + height * r;
      return `<line x1="${x}" y1="${gy.toFixed(1)}" x2="${x + width}" y2="${gy.toFixed(1)}" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>`;
    })
    .join("");

  const segments: CardHistorySample[][] = [];
  let current: CardHistorySample[] = [];
  for (const sample of samples) {
    if (typeof sample.players === "number") {
      current.push(sample);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);

  const shapes: string[] = [];
  for (const segment of segments) {
    const coords = segment.map((sample) => [xOf(sample.t), yOf(sample.players ?? 0)] as const);
    if (coords.length < 2) continue;
    const line = coords
      .map(([px, py], index) => `${index === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`)
      .join(" ");
    const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${(y + height).toFixed(1)} L${coords[0][0].toFixed(1)},${(y + height).toFixed(1)} Z`;
    shapes.push(`<path d="${area}" fill="${p.accentStrong}" fill-opacity="0.14"/>`);
    shapes.push(
      `<path d="${line}" fill="none" stroke="${p.accentStrong}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`,
    );
  }

  // 无 JS 悬停提示：按列生成透明命中区，命中区里用 CSS :hover 显示 SVG 内部提示框。
  // Chrome 不会在独立 SVG 文档里显示原生 <title>，所以不依赖它。
  const columns = Math.min(48, Math.max(1, samples.length));
  const bandWidth = width / columns;
  const byColumn = new Map<number, CardHistorySample>();
  for (const sample of samples) {
    const ratio = span > 0 ? (sample.t - first) / span : 0;
    const column = Math.min(columns - 1, Math.max(0, Math.floor(ratio * columns)));
    const existing = byColumn.get(column);
    if (!existing || sample.t >= existing.t) byColumn.set(column, sample);
  }
  const hits: string[] = [];
  for (const [column, sample] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
    const players = sample.players;
    const labelText =
      players === null || players === undefined
        ? `${TIME_FORMAT.format(new Date(sample.t))} · 人数未知`
        : `${TIME_FORMAT.format(new Date(sample.t))} · ${players} 人${sample.ok ? "" : "（离线）"}`;
    const boxWidth = tipWidth(labelText);
    const tipHeight = 18;
    const px = xOf(sample.t);
    const py = yOf(players ?? 0);
    const boxX = Math.min(Math.max(x, px - boxWidth / 2), x + width - boxWidth);
    // 优先放在点上方，空间不足时放下方，并保证提示框始终留在图表区域内。
    let boxY = py - tipHeight - 6;
    if (boxY < y + 2) boxY = py + 6;
    if (boxY + tipHeight > y + height) {
      boxY = Math.max(y + 2, y + height - tipHeight);
    }
    hits.push(
      `<g class="hit"><rect class="hit-area" x="${(x + column * bandWidth).toFixed(1)}" y="${y - 4}" width="${bandWidth.toFixed(1)}" height="${height + 8}" fill="transparent" pointer-events="all"><title>${escapeXml(labelText)}</title></rect>` +
        `<g class="tip" transform="translate(${boxX.toFixed(1)},${boxY.toFixed(1)})">` +
        `<rect width="${boxWidth.toFixed(1)}" height="18" fill="${p.panelBg}" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>` +
        `<text x="7" y="13" font-family="${FONT_MONO}" font-size="10.5" fill="${p.panelText}">${escapeXml(labelText)}</text>` +
        `</g></g>`,
    );
  }

  return `${header}<g>${grid}${shapes.join("")}</g><g class="chart-hits">${hits.join("")}</g>`;
}

function sampleRowText(data: CardData): string {
  const sample = Array.isArray(data.playersSample)
    ? data.playersSample.filter((item) => item && typeof item.name === "string" && item.name)
    : [];
  if (!data.online || sample.length === 0) return "";
  const names = sample.slice(0, 8).map((item) => item.name);
  const suffix = sample.length > 8 ? ` +${sample.length - 8}` : "";
  return `${names.join(" · ")}${suffix}`;
}

function renderCardLayout(data: CardData, options: CardOptions, p: Palette): string {
  const width = 720;
  const height = 420;
  const onlineColor = data.online ? p.accentStrong : p.danger;
  const title = truncateUnits(data.title || data.address, 38);
  const address = truncateUnits(data.address, 68);

  const motdMaxUnits = 74;
  let motdLines: MotdRun[][];
  if (!data.online) {
    const message = cleanSingleLine(data.error || "服务器离线或无法连接") || "服务器离线或无法连接";
    motdLines = wrapMotd([{ text: message, color: p.danger }], motdMaxUnits, 3);
  } else if (data.motd.length === 0) {
    motdLines = wrapMotd([{ text: "服务器没有提供 MOTD", color: p.muted }], motdMaxUnits, 3);
  } else {
    motdLines = wrapMotd(data.motd, motdMaxUnits, 3);
  }

  const percent = playerPercent(data);
  const samples = sampleRowText(data);
  const showHistory = options.showHistory && data.history.length > 0;
  const checkedLabel = `检测于 ${DATE_TIME_FORMAT.format(new Date(data.checkedAt))}`;
  const rightFooter = `server.mc.ohtoai.top · ${sourceLabel(data)}`;

  const defs = `<defs>
    <linearGradient id="card-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.bgTop}"/>
      <stop offset="1" stop-color="${p.bgBottom}"/>
    </linearGradient>
    <pattern id="card-grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="${p.grid}" stroke-opacity="${p.gridOpacity}" stroke-width="1"/>
    </pattern>
    <clipPath id="clip-icon"><rect x="28" y="26" width="64" height="64"/></clipPath>
    <clipPath id="clip-title"><rect x="108" y="26" width="492" height="32"/></clipPath>
    <clipPath id="clip-address"><rect x="108" y="62" width="560" height="24"/></clipPath>
    <clipPath id="clip-motd"><rect x="44" y="112" width="632" height="82"/></clipPath>
    <clipPath id="clip-version"><rect x="238" y="244" width="300" height="26"/></clipPath>
    <clipPath id="clip-sample"><rect x="28" y="286" width="664" height="20"/></clipPath>
    <clipPath id="clip-footer-left"><rect x="28" y="378" width="300" height="20"/></clipPath>
    <clipPath id="clip-footer-right"><rect x="360" y="378" width="332" height="20"/></clipPath>
  </defs>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(`${data.title || data.address} 服务器状态`)}">
  <title>${escapeXml(`${data.title || data.address} · ${data.online ? "在线" : "离线"}`)}</title>
  ${defs}
  ${options.chart ? CHART_TOOLTIP_STYLE : ""}
  <rect width="${width}" height="${height}" fill="url(#card-bg)"/>
  <rect width="${width}" height="${height}" fill="url(#card-grid)"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>
  <rect x="0" y="0" width="${width}" height="2" fill="${onlineColor}"/>

  ${renderIcon(data, options, 28, 26, 64, p)}
  <text x="108" y="51" font-family="${FONT_SANS}" font-size="24" font-weight="700" fill="${p.text}" clip-path="url(#clip-title)">${escapeXml(title)}</text>
  <text x="108" y="79" font-family="${FONT_MONO}" font-size="13" fill="${p.muted}" clip-path="url(#clip-address)">${escapeXml(address)}</text>
  ${renderBadge(data, 620, 30, p)}

  <rect x="28" y="104" width="664" height="94" fill="${p.panelBg}" stroke="${p.panelBorder}" stroke-opacity="${p.borderSoftOpacity}"/>
  <g font-family="${FONT_MONO}" font-size="14" clip-path="url(#clip-motd)">
    ${renderMotdLines(motdLines, 44, 135, 22, p.panelText)}
  </g>

  <line x1="28" y1="214" x2="692" y2="214" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>
  <text x="28" y="236" font-family="${FONT_SANS}" font-size="11" letter-spacing="1" fill="${p.faint}">玩家</text>
  <text x="238" y="236" font-family="${FONT_SANS}" font-size="11" letter-spacing="1" fill="${p.faint}">版本</text>
  <text x="552" y="236" font-family="${FONT_SANS}" font-size="11" letter-spacing="1" fill="${p.faint}">延迟</text>
  <text x="28" y="262" font-family="${FONT_MONO}" font-size="18" font-weight="700" fill="${p.text}">${escapeXml(playersText(data))}</text>
  <rect x="28" y="274" width="160" height="4" fill="${p.barBg}"/>
  ${percent > 0 ? `<rect x="28" y="274" width="${((160 * percent) / 100).toFixed(2)}" height="4" fill="${p.accentStrong}"/>` : ""}
  <text x="238" y="262" font-family="${FONT_MONO}" font-size="15" font-weight="700" fill="${p.text}" clip-path="url(#clip-version)">${escapeXml(truncateUnits(versionText(data), 38))}</text>
  <text x="552" y="262" font-family="${FONT_MONO}" font-size="18" font-weight="700" fill="${p.text}">${escapeXml(latencyText(data))}</text>

  ${
    samples
      ? `<text x="28" y="298" font-family="${FONT_SANS}" font-size="12" fill="${p.faint}" clip-path="url(#clip-sample)">在线玩家  <tspan fill="${p.textSoft}" font-family="${FONT_MONO}">${escapeXml(truncateUnits(samples, 76))}</tspan></text>`
      : ""
  }
  ${
    options.chart
      ? renderHistoryChart(data, 28, 322, 664, 44, p, options.rangeText)
      : showHistory
        ? renderHistory(data, 28, 332, 664, p)
        : ""
  }

  <line x1="28" y1="370" x2="692" y2="370" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>
  <text x="28" y="392" font-family="${FONT_SANS}" font-size="11" fill="${p.faint}" clip-path="url(#clip-footer-left)">${escapeXml(checkedLabel)}</text>
  <text x="692" y="392" text-anchor="end" font-family="${FONT_SANS}" font-size="11" fill="${p.faint}" clip-path="url(#clip-footer-right)">${escapeXml(rightFooter)}</text>
</svg>`;
}

function renderCompactLayout(data: CardData, options: CardOptions, p: Palette): string {
  const width = 640;
  const hasChart = Boolean(options.chart);
  const height = hasChart ? 252 : 180;
  const footerY = hasChart ? 238 : 168;
  const onlineColor = data.online ? p.accentStrong : p.danger;
  const title = truncateUnits(data.title || data.address, 36);
  const address = truncateUnits(data.address, 70);
  const checkedLabel = `检测于 ${TIME_FORMAT.format(new Date(data.checkedAt))}`;
  const rightFooter = `server.mc.ohtoai.top · ${sourceLabel(data)}`;

  const defs = `<defs>
    <linearGradient id="card-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${p.bgTop}"/>
      <stop offset="1" stop-color="${p.bgBottom}"/>
    </linearGradient>
    <pattern id="card-grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="${p.grid}" stroke-opacity="${p.gridOpacity}" stroke-width="1"/>
    </pattern>
    <clipPath id="clip-icon"><rect x="24" y="30" width="64" height="64"/></clipPath>
    <clipPath id="clip-title"><rect x="104" y="24" width="424" height="32"/></clipPath>
    <clipPath id="clip-address"><rect x="104" y="60" width="500" height="24"/></clipPath>
    <clipPath id="clip-players"><rect x="104" y="124" width="120" height="22"/></clipPath>
    <clipPath id="clip-version"><rect x="244" y="124" width="270" height="22"/></clipPath>
    <clipPath id="clip-latency"><rect x="532" y="124" width="84" height="22"/></clipPath>
    <clipPath id="clip-footer-left"><rect x="24" y="${footerY - 14}" width="240" height="18"/></clipPath>
    <clipPath id="clip-footer-right"><rect x="300" y="${footerY - 14}" width="316" height="18"/></clipPath>
  </defs>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(`${data.title || data.address} 服务器状态`)}">
  <title>${escapeXml(`${data.title || data.address} · ${data.online ? "在线" : "离线"}`)}</title>
  ${defs}
  ${options.chart ? CHART_TOOLTIP_STYLE : ""}
  <rect width="${width}" height="${height}" fill="url(#card-bg)"/>
  <rect width="${width}" height="${height}" fill="url(#card-grid)"/>
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="${p.border}" stroke-opacity="${p.borderOpacity}"/>
  <rect x="0" y="0" width="${width}" height="2" fill="${onlineColor}"/>

  ${renderIcon(data, options, 24, 30, 64, p)}
  <text x="104" y="50" font-family="${FONT_SANS}" font-size="22" font-weight="700" fill="${p.text}" clip-path="url(#clip-title)">${escapeXml(title)}</text>
  <text x="104" y="76" font-family="${FONT_MONO}" font-size="13" fill="${p.muted}" clip-path="url(#clip-address)">${escapeXml(address)}</text>
  ${renderBadge(data, 544, 24, p)}

  <line x1="24" y1="100" x2="616" y2="100" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>
  <text x="104" y="118" font-family="${FONT_SANS}" font-size="10" letter-spacing="1" fill="${p.faint}">玩家</text>
  <text x="244" y="118" font-family="${FONT_SANS}" font-size="10" letter-spacing="1" fill="${p.faint}">版本</text>
  <text x="532" y="118" font-family="${FONT_SANS}" font-size="10" letter-spacing="1" fill="${p.faint}">延迟</text>
  <text x="104" y="140" font-family="${FONT_MONO}" font-size="14" font-weight="700" fill="${p.text}" clip-path="url(#clip-players)">${escapeXml(playersText(data))}</text>
  <text x="244" y="140" font-family="${FONT_MONO}" font-size="14" font-weight="700" fill="${p.text}" clip-path="url(#clip-version)">${escapeXml(truncateUnits(versionText(data), 34))}</text>
  <text x="532" y="140" font-family="${FONT_MONO}" font-size="14" font-weight="700" fill="${p.text}" clip-path="url(#clip-latency)">${escapeXml(latencyText(data))}</text>

  ${
    hasChart
      ? `<line x1="24" y1="152" x2="616" y2="152" stroke="${p.border}" stroke-opacity="${p.borderSoftOpacity}"/>
  ${renderHistoryChart(data, 24, 176, 592, 50, p, options.rangeText)}`
      : ""
  }

  <text x="24" y="${footerY}" font-family="${FONT_SANS}" font-size="10.5" fill="${p.faint}" clip-path="url(#clip-footer-left)">${escapeXml(checkedLabel)}</text>
  <text x="616" y="${footerY}" text-anchor="end" font-family="${FONT_SANS}" font-size="10.5" fill="${p.faint}" clip-path="url(#clip-footer-right)">${escapeXml(rightFooter)}</text>
</svg>`;
}

export function renderCardSvg(data: CardData, options: CardOptions): string {
  const palette = PALETTES[options.theme] ?? PALETTES.dark;
  return options.layout === "compact"
    ? renderCompactLayout(data, options, palette)
    : renderCardLayout(data, options, palette);
}
