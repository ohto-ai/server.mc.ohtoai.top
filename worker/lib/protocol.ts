/**
 * Minecraft Java Edition Server List Ping 协议的纯函数部分。
 *
 * 不依赖任何 Workers API，便于在 Node 测试中直接验证封包与解析。
 * 参考协议：https://wiki.vg/Server_List_Ping
 */

import { normalizeMotd, type MotdSegment } from "./motd.ts";

export const DEFAULT_PROTOCOL_VERSION = 765; // 1.20.4；仅用于握手，服务器仍会返回自身版本
export const MAX_PACKET_BYTES = 512 * 1024;
export const MAX_FAVICON_CHARS = 160_000;
export const MAX_SAMPLE_PLAYERS = 40;

const PNG_PREFIX = "data:image/png;base64,";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

export type PingSource = "socket" | "api";

export interface PlayerSample {
  name: string;
  id: string | null;
}

export interface ParsedStatus {
  versionName: string | null;
  protocolVersion: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  playersSample: PlayerSample[];
  motd: MotdSegment[];
  favicon: string | null;
}

export interface PingResult extends ParsedStatus {
  online: boolean;
  latencyMs: number | null;
  error: string | null;
  source: PingSource;
  /** 使用 SRV 解析时的实际连接目标；未使用或回退 API 时为 null。 */
  srv: { host: string; port: number } | null;
  checkedAt: number;
}

export type ProtocolErrorCode =
  | "bad_varint"
  | "bad_packet"
  | "too_large"
  | "bad_json"
  | "closed";

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;

  constructor(message: string, code: ProtocolErrorCode = "bad_packet") {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
  }
}

export function offlineResult(
  source: PingSource,
  error: string,
  checkedAt: number = Date.now(),
): PingResult {
  return {
    online: false,
    latencyMs: null,
    versionName: null,
    protocolVersion: null,
    playersOnline: null,
    playersMax: null,
    playersSample: [],
    motd: [],
    favicon: null,
    error,
    source,
    srv: null,
    checkedAt,
  };
}

// ---------------------------------------------------------------------------
// VarInt 与数据包构造
// ---------------------------------------------------------------------------

export function encodeVarInt(value: number): Uint8Array {
  if (!Number.isFinite(value) || Math.floor(value) !== value || value < 0) {
    throw new RangeError("VarInt 只能编码非负整数");
  }
  let remaining = value >>> 0;
  const bytes: number[] = [];
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining !== 0);
  return Uint8Array.from(bytes);
}

/**
 * 解码 VarInt。数据不完整时返回 null；超过 5 字节视为协议错误。
 */
export function decodeVarInt(
  input: Uint8Array,
  offset = 0,
): { value: number; next: number } | null {
  let result = 0;
  let shift = 0;
  for (let index = 0; index < 5; index += 1) {
    const position = offset + index;
    if (position >= input.length) return null;
    const byte = input[position];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: position + 1 };
    }
    shift += 7;
  }
  throw new ProtocolError("VarInt 超过 5 字节", "bad_varint");
}

export function encodeString(value: string): Uint8Array {
  const encoded = textEncoder.encode(value);
  const prefix = encodeVarInt(encoded.length);
  const out = new Uint8Array(prefix.length + encoded.length);
  out.set(prefix, 0);
  out.set(encoded, prefix.length);
  return out;
}

export function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function frame(payload: Uint8Array): Uint8Array {
  return concatBytes(encodeVarInt(payload.length), payload);
}

/**
 * Handshake 包，next state = 1（status）。
 * 注意：即使通过 SRV 连接，握手里的 host / port 仍然是用户填写的原始值。
 */
export function buildHandshakePacket(
  host: string,
  port: number,
  protocolVersion: number = DEFAULT_PROTOCOL_VERSION,
): Uint8Array {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RangeError("端口必须在 1-65535 之间");
  }
  const hostBytes = textEncoder.encode(host);
  if (hostBytes.length > 255) {
    throw new RangeError("握手主机名过长");
  }
  const portBytes = Uint8Array.of((port >>> 8) & 0xff, port & 0xff);
  const payload = concatBytes(
    encodeVarInt(0x00),
    encodeVarInt(protocolVersion),
    encodeVarInt(hostBytes.length),
    hostBytes,
    portBytes,
    encodeVarInt(1),
  );
  return frame(payload);
}

/** Status Request：长度为 1 的包，packet id = 0x00。 */
export function buildStatusRequestPacket(): Uint8Array {
  return Uint8Array.of(0x01, 0x00);
}

/** Ping：packet id = 0x01，后跟 8 字节大端时间戳。 */
export function buildPingPacket(timestamp: bigint): Uint8Array {
  const time = new Uint8Array(8);
  const view = new DataView(time.buffer);
  view.setBigInt64(0, timestamp, false);
  return frame(concatBytes(encodeVarInt(0x01), time));
}

export interface ExtractedPacket {
  id: number;
  /** packet id 之后的数据。 */
  data: Uint8Array;
  /** 同一个缓冲区里剩余的字节。 */
  rest: Uint8Array;
}

/**
 * 尝试从缓冲区头部取出一个完整数据包。数据不完整时返回 null。
 * 对长度或 packet id 异常的数据抛出 ProtocolError。
 */
export function tryExtractPacket(buffer: Uint8Array): ExtractedPacket | null {
  if (buffer.length === 0) return null;
  const lengthInfo = decodeVarInt(buffer, 0);
  if (!lengthInfo) return null;
  const length = lengthInfo.value;
  if (length <= 0 || length > MAX_PACKET_BYTES) {
    throw new ProtocolError("数据包长度异常", length > MAX_PACKET_BYTES ? "too_large" : "bad_packet");
  }
  const end = lengthInfo.next + length;
  if (buffer.length < end) return null;

  const payload = buffer.subarray(lengthInfo.next, end);
  const idInfo = decodeVarInt(payload, 0);
  if (!idInfo) {
    throw new ProtocolError("数据包缺少 packet id", "bad_packet");
  }
  return {
    id: idInfo.value,
    data: payload.subarray(idInfo.next),
    rest: buffer.subarray(end),
  };
}

// ---------------------------------------------------------------------------
// 响应解析
// ---------------------------------------------------------------------------

function readStringFromData(data: Uint8Array, offset = 0): { value: string; next: number } {
  const lengthInfo = decodeVarInt(data, offset);
  if (!lengthInfo) {
    throw new ProtocolError("字符串长度不完整", "bad_packet");
  }
  const maxStringBytes = Math.min(MAX_PACKET_BYTES, 1024 * 1024);
  if (lengthInfo.value > maxStringBytes) {
    throw new ProtocolError("字符串过长", "too_large");
  }
  const end = lengthInfo.next + lengthInfo.value;
  if (end > data.length) {
    throw new ProtocolError("字符串数据不完整", "bad_packet");
  }
  return {
    value: textDecoder.decode(data.subarray(lengthInfo.next, end)),
    next: end,
  };
}

/** 解析 status 响应包的 data 部分（packet id 之后的 JSON 字符串）。 */
export function parseStatusData(data: Uint8Array): ParsedStatus {
  const { value } = readStringFromData(data, 0);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ProtocolError("status 响应不是合法 JSON", "bad_json");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ProtocolError("status 响应结构无效", "bad_json");
  }
  return normalizeStatusJson(parsed);
}

/** 解析 Pong 包的 data 部分：8 字节大端时间戳。 */
export function parsePongData(data: Uint8Array): bigint {
  if (data.length < 8) {
    throw new ProtocolError("Pong 数据长度不足", "bad_packet");
  }
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigInt64(0, false);
}

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (!cleaned) return null;
  const points = Array.from(cleaned);
  return points.length > maxLength ? points.slice(0, maxLength).join("") : cleaned;
}

export function toNonNegativeInt(value: unknown, max = 2_147_483_647): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.trunc(value);
  if (rounded < 0) return 0;
  return Math.min(rounded, max);
}

function normalizeSample(value: unknown): PlayerSample[] {
  if (!Array.isArray(value)) return [];
  const sample: PlayerSample[] = [];
  for (const item of value.slice(0, MAX_SAMPLE_PLAYERS)) {
    if (typeof item === "string") {
      const name = cleanText(item, 40);
      if (name) sample.push({ name, id: null });
      continue;
    }
    const record = toRecord(item);
    if (!record) continue;
    const name = cleanText(record.name, 40);
    if (!name) continue;
    sample.push({ name, id: cleanText(record.id, 64) });
  }
  return sample;
}

/**
 * 校验并限制 favicon，只接受真正的 PNG data URI。
 * 这样前端可以安全地把它放进 <img src>，也避免超大字段写入 D1。
 */
export function normalizeFavicon(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > MAX_FAVICON_CHARS) return null;
  if (!trimmed.toLowerCase().startsWith(PNG_PREFIX)) return null;
  const base64 = trimmed.slice(PNG_PREFIX.length);
  if (!base64 || base64.length > MAX_FAVICON_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return null;
  }
  try {
    const binary = atob(base64);
    if (binary.length < 8) return null;
    for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
      if (binary.charCodeAt(index) !== PNG_SIGNATURE[index]) return null;
    }
  } catch {
    return null;
  }
  return `${PNG_PREFIX}${base64}`;
}

/** 把 status JSON 对象规范化为前端使用的受限结构（不信任任何字段长度）。 */
export function normalizeStatusJson(raw: unknown): ParsedStatus {
  const record = toRecord(raw) ?? {};
  const version = toRecord(record.version);
  const players = toRecord(record.players);

  const protocolVersion = toNonNegativeInt(version?.protocol);
  let versionName = cleanText(version?.name, 80);

  // 某些代理会返回字符串版本；做兼容处理。
  if (!versionName && typeof record.version === "string") {
    versionName = cleanText(record.version, 80);
  }

  let playersOnline = toNonNegativeInt(players?.online);
  let playersMax = toNonNegativeInt(players?.max);

  // 极少数服务器用字符串数字。
  if (playersOnline === null && typeof players?.online === "string") {
    playersOnline = toNonNegativeInt(Number(players.online));
  }
  if (playersMax === null && typeof players?.max === "string") {
    playersMax = toNonNegativeInt(Number(players.max));
  }

  return {
    versionName,
    protocolVersion,
    playersOnline,
    playersMax,
    playersSample: normalizeSample(players?.sample),
    motd: normalizeMotd(record.description),
    favicon: normalizeFavicon(record.favicon),
  };
}
