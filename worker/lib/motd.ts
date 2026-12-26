/**
 * Minecraft MOTD（服务器列表描述）解析与安全规范化。
 *
 * 支持两类输入：
 *  - 传统 § 格式代码（含 §#RRGGBB 与 Bungee 风格的 §x§R§R§G§G§B§B）
 *  - 现代 JSON Chat Component（text / extra，带 color 与格式标志）
 *
 * 输出是纯文本 + 样式片段，不包含任何 HTML。前端用 textContent 渲染，
 * 因此服务器返回的 MOTD 无法注入脚本或标签。
 */

export interface MotdStyle {
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underlined?: boolean;
  strikethrough?: boolean;
  obfuscated?: boolean;
}

export interface MotdSegment extends MotdStyle {
  text: string;
}

const MAX_MOTD_CHARS = 600;
const MAX_MOTD_SEGMENTS = 120;
const MAX_COMPONENT_DEPTH = 16;
const SECTION = "\u00a7";

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  dark_blue: "#0000aa",
  dark_green: "#00aa00",
  dark_aqua: "#00aaaa",
  dark_red: "#aa0000",
  dark_purple: "#aa00aa",
  gold: "#ffaa00",
  gray: "#aaaaaa",
  grey: "#aaaaaa",
  dark_gray: "#555555",
  dark_grey: "#555555",
  blue: "#5555ff",
  green: "#55ff55",
  aqua: "#55ffff",
  red: "#ff5555",
  light_purple: "#ff55ff",
  yellow: "#ffff55",
  white: "#ffffff",
};

const LEGACY_COLORS: Record<string, string> = {
  "0": "#000000",
  "1": "#0000aa",
  "2": "#00aa00",
  "3": "#00aaaa",
  "4": "#aa0000",
  "5": "#aa00aa",
  "6": "#ffaa00",
  "7": "#aaaaaa",
  "8": "#555555",
  "9": "#5555ff",
  a: "#55ff55",
  b: "#55ffff",
  c: "#ff5555",
  d: "#ff55ff",
  e: "#ffff55",
  f: "#ffffff",
};

const FORMAT_CODES: Record<string, keyof Omit<MotdStyle, "color">> = {
  k: "obfuscated",
  l: "bold",
  m: "strikethrough",
  n: "underlined",
  o: "italic",
};

const HEX_PAIR = `${SECTION}[0-9a-fA-F]`;
const BUNGEE_HEX_RE = new RegExp(`^${SECTION}x(?:${HEX_PAIR}){6}$`);

interface ParseState {
  chars: number;
}

function styleFrom(value: MotdStyle): MotdStyle {
  const style: MotdStyle = {};
  if (value.color) style.color = value.color;
  if (value.bold !== undefined) style.bold = value.bold;
  if (value.italic !== undefined) style.italic = value.italic;
  if (value.underlined !== undefined) style.underlined = value.underlined;
  if (value.strikethrough !== undefined) style.strikethrough = value.strikethrough;
  if (value.obfuscated !== undefined) style.obfuscated = value.obfuscated;
  return style;
}

function sameStyle(a: MotdStyle, b: MotdStyle): boolean {
  return (
    (a.color || "") === (b.color || "") &&
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underlined) === Boolean(b.underlined) &&
    Boolean(a.strikethrough) === Boolean(b.strikethrough) &&
    Boolean(a.obfuscated) === Boolean(b.obfuscated)
  );
}

function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function pushSegment(
  out: MotdSegment[],
  rawText: string,
  style: MotdStyle,
  state: ParseState,
): void {
  if (!rawText || state.chars >= MAX_MOTD_CHARS || out.length >= MAX_MOTD_SEGMENTS) {
    return;
  }
  const cleaned = cleanText(rawText);
  if (!cleaned) return;

  // 按码点截断，避免截断代理对。
  const points = Array.from(cleaned);
  const room = MAX_MOTD_CHARS - state.chars;
  const text = points.length > room ? points.slice(0, room).join("") : cleaned;
  if (!text) return;

  const normalized = styleFrom(style);
  const last = out[out.length - 1];
  if (last && sameStyle(last, normalized)) {
    last.text += text;
  } else {
    out.push({ text, ...normalized });
  }
  state.chars += Array.from(text).length;
}

function normalizeJsonColor(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, raw)) {
    return NAMED_COLORS[raw];
  }
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
  if (/^#[0-9a-f]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
  }
  return undefined;
}

/**
 * 解析传统 § 文本并追加到 out。颜色代码按 Java 版规则会重置格式，
 * 但保留调用方传入的继承样式（JSON 外层节点的样式）。
 */
function parseLegacyInto(
  text: string,
  inherited: MotdStyle,
  out: MotdSegment[],
  state: ParseState,
): void {
  if (!text) return;
  let style: MotdStyle = { ...inherited };
  let buffer = "";
  let index = 0;

  const flush = () => {
    if (buffer) {
      pushSegment(out, buffer, style, state);
      buffer = "";
    }
  };

  while (index < text.length) {
    const char = text[index];
    if (char !== SECTION) {
      buffer += char;
      index += 1;
      continue;
    }

    // §#RRGGBB
    if (text[index + 1] === "#") {
      const hex = text.slice(index + 2, index + 8);
      if (/^[0-9a-fA-F]{6}$/.test(hex)) {
        flush();
        style = { ...inherited, color: `#${hex.toLowerCase()}` };
        index += 8;
        continue;
      }
    }

    // §x§R§R§G§G§B§B
    const bungee = text.slice(index, index + 14);
    if (BUNGEE_HEX_RE.test(bungee)) {
      const digits = bungee.replace(new RegExp(SECTION, "g"), "").slice(1);
      flush();
      style = { ...inherited, color: `#${digits.toLowerCase()}` };
      index += 14;
      continue;
    }

    const code = text[index + 1]?.toLowerCase();
    if (!code) {
      // 末尾孤立的 § 直接丢弃。
      index += 1;
      continue;
    }

    const legacyColor = LEGACY_COLORS[code];
    if (legacyColor) {
      flush();
      style = { ...inherited, color: legacyColor };
      index += 2;
      continue;
    }

    const formatKey = FORMAT_CODES[code];
    if (formatKey) {
      flush();
      style = { ...style, [formatKey]: true };
      index += 2;
      continue;
    }

    if (code === "r") {
      flush();
      style = { ...inherited };
      index += 2;
      continue;
    }

    // 未知代码：丢弃 § 与代码字符，保留后续文本。
    index += 2;
  }

  flush();
}

function visitComponent(
  node: unknown,
  inherited: MotdStyle,
  depth: number,
  out: MotdSegment[],
  state: ParseState,
): void {
  if (
    depth > MAX_COMPONENT_DEPTH ||
    out.length >= MAX_MOTD_SEGMENTS ||
    state.chars >= MAX_MOTD_CHARS
  ) {
    return;
  }

  if (typeof node === "string") {
    parseLegacyInto(node, inherited, out, state);
    return;
  }
  if (typeof node === "number" || typeof node === "boolean") {
    parseLegacyInto(String(node), inherited, out, state);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      visitComponent(child, inherited, depth + 1, out, state);
    }
    return;
  }
  if (!node || typeof node !== "object") return;

  const record = node as Record<string, unknown>;
  const style: MotdStyle = { ...inherited };
  const color = normalizeJsonColor(record.color);
  if (color) style.color = color;
  for (const flag of ["bold", "italic", "underlined", "strikethrough", "obfuscated"] as const) {
    if (typeof record[flag] === "boolean") style[flag] = record[flag] as boolean;
  }

  if (typeof record.text === "string") {
    parseLegacyInto(record.text, style, out, state);
  } else if (typeof record.text === "number") {
    parseLegacyInto(String(record.text), style, out, state);
  } else if (typeof record.translate === "string") {
    parseLegacyInto(record.translate, style, out, state);
  }

  if (Array.isArray(record.extra)) {
    for (const child of record.extra) {
      visitComponent(child, style, depth + 1, out, state);
    }
  }
}

function trimSegments(segments: MotdSegment[]): MotdSegment[] {
  const result = segments
    .filter((segment) => segment.text.length > 0)
    .map((segment) => ({ ...segment }));
  if (result.length === 0) return [];

  // 只裁剪整体首尾空白，保留后续行的缩进。
  while (result.length > 0) {
    const trimmed = result[0].text.trimStart();
    if (trimmed) {
      result[0].text = trimmed;
      break;
    }
    result.shift();
  }
  while (result.length > 0) {
    const last = result[result.length - 1];
    const trimmed = last.text.trimEnd();
    if (trimmed) {
      last.text = trimmed;
      break;
    }
    result.pop();
  }
  return result;
}

/**
 * 把服务器返回的 description 字段规范化为 MOTD 片段数组。
 * 任意非法结构都返回空数组，不会抛出异常。
 */
export function normalizeMotd(description: unknown): MotdSegment[] {
  const segments: MotdSegment[] = [];
  const state: ParseState = { chars: 0 };
  try {
    if (typeof description === "string") {
      parseLegacyInto(description, {}, segments, state);
    } else if (description && typeof description === "object") {
      visitComponent(description, {}, 0, segments, state);
    }
  } catch {
    return [];
  }
  return trimSegments(segments);
}

/** 把 MOTD 片段转成纯文本（用于测试或无障碍描述）。 */
export function motdToPlainText(segments: MotdSegment[]): string {
  return segments.map((segment) => segment.text).join("");
}
