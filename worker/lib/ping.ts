/**
 * Minecraft Java 服务器状态检测。
 *
 * 主路径：通过 cloudflare:sockets 直接建立 TCP 连接，完成 Server List Ping
 *        （握手 → status → ping/pong 延迟测量）；端口留空时通过 Cloudflare
 *        DNS-over-HTTPS 查询 _minecraft._tcp SRV 记录（见 srv.ts）。
 * 回退路径：mcsrvstat.us 公共 API，用于 Workers 免费套餐未开放原始 TCP
 *        或直连失败时的自动兜底（响应解析见 mcsrvstat.ts）。
 */

import { connect } from "cloudflare:sockets";
import { parseMcSrvStatResponse } from "./mcsrvstat.ts";
import {
  DEFAULT_PROTOCOL_VERSION,
  MAX_PACKET_BYTES,
  ProtocolError,
  buildHandshakePacket,
  buildPingPacket,
  buildStatusRequestPacket,
  concatBytes,
  offlineResult,
  parsePongData,
  parseStatusData,
  tryExtractPacket,
  type ExtractedPacket,
  type PingResult,
  type PingSource,
} from "./protocol.ts";
import { resolveJavaTarget } from "./srv.ts";

export type PingMode = "auto" | "socket" | "api";

export interface PingTarget {
  host: string;
  port: number | null;
}

export interface PingOptions {
  mode: PingMode;
  timeoutMs: number;
  protocolVersion: number;
}

export const PING_DEFAULTS: PingOptions = {
  mode: "auto",
  timeoutMs: 4500,
  protocolVersion: DEFAULT_PROTOCOL_VERSION,
};

const PONG_TIMEOUT_MS = 800;
const API_TIMEOUT_MS = 6000;
const API_BASE_URL = "https://api.mcsrvstat.us/3";

class PingTimeoutError extends Error {
  constructor(message = "timed out") {
    super(message);
    this.name = "PingTimeoutError";
  }
}

function clampInt(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function pingOptionsFromEnv(env: {
  PING_MODE?: string;
  PING_TIMEOUT_MS?: string;
  MINECRAFT_PROTOCOL?: string;
}): PingOptions {
  const modeRaw = (env.PING_MODE || "auto").trim().toLowerCase();
  const mode: PingMode = modeRaw === "socket" || modeRaw === "api" ? modeRaw : "auto";
  return {
    mode,
    timeoutMs: clampInt(env.PING_TIMEOUT_MS, 1500, 15000, PING_DEFAULTS.timeoutMs),
    protocolVersion: clampInt(
      env.MINECRAFT_PROTOCOL,
      0,
      10_000_000,
      PING_DEFAULTS.protocolVersion,
    ),
  };
}

// ---------------------------------------------------------------------------
// 原始 TCP 协议
// ---------------------------------------------------------------------------

export async function pingViaSocket(
  target: PingTarget,
  options: PingOptions,
): Promise<PingResult> {
  const resolved = await resolveJavaTarget(target.host, target.port);
  const deadline = Date.now() + options.timeoutMs;
  const socket = connect(
    { hostname: resolved.connectHost, port: resolved.connectPort },
    { secureTransport: "off", allowHalfOpen: false },
  );

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let buffer: Uint8Array = new Uint8Array(0);

  const closeSocket = () => {
    try {
      void socket.close();
    } catch {
      // Socket 可能尚未建立或已关闭。
    }
  };

  const withDeadline = async <T>(promise: Promise<T>, limitAt: number): Promise<T> => {
    const remaining = limitAt - Date.now();
    if (remaining <= 0) {
      closeSocket();
      throw new PingTimeoutError();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<T>((resolvePromise, rejectPromise) => {
        timer = setTimeout(() => {
          closeSocket();
          rejectPromise(new PingTimeoutError());
        }, remaining);
        promise.then(resolvePromise, rejectPromise);
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  try {
    await withDeadline(socket.opened, deadline);
    reader = socket.readable.getReader();
    writer = socket.writable.getWriter();

    const readPacket = async (limitAt: number): Promise<ExtractedPacket> => {
      for (;;) {
        const packet = tryExtractPacket(buffer);
        if (packet) {
          buffer = packet.rest;
          return packet;
        }
        const { value, done } = await withDeadline(reader!.read(), limitAt);
        if (done) {
          throw new ProtocolError("服务器关闭了连接", "closed");
        }
        if (value && value.byteLength > 0) {
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          buffer = concatBytes(buffer, chunk);
          if (buffer.length > MAX_PACKET_BYTES + 8) {
            throw new ProtocolError("服务器返回的数据过大", "too_large");
          }
        }
      }
    };

    const requestSentAt = Date.now();
    const handshake = buildHandshakePacket(
      resolved.handshakeHost,
      resolved.handshakePort,
      options.protocolVersion,
    );
    await withDeadline(
      writer.write(concatBytes(handshake, buildStatusRequestPacket())),
      deadline,
    );

    const statusPacket = await readPacket(deadline);
    const statusReceivedAt = Date.now();
    if (statusPacket.id !== 0x00) {
      throw new ProtocolError("服务器返回了非 status 数据包");
    }
    const parsed = parseStatusData(statusPacket.data);
    let latencyMs = Math.max(0, statusReceivedAt - requestSentAt);

    // Ping/Pong 用于更精确的延迟；部分服务端不响应 pong，此时沿用 status 往返耗时。
    try {
      const pingSentAt = Date.now();
      const pingDeadline = Math.min(deadline, pingSentAt + PONG_TIMEOUT_MS);
      await withDeadline(writer.write(buildPingPacket(BigInt(pingSentAt))), pingDeadline);
      const pongPacket = await readPacket(pingDeadline);
      if (pongPacket.id === 0x01) {
        parsePongData(pongPacket.data);
        latencyMs = Math.max(0, Date.now() - pingSentAt);
      }
    } catch {
      // 忽略 pong 失败，status 已经成功。
    }

    return {
      online: true,
      latencyMs,
      error: null,
      source: "socket",
      srv: resolved.srv ? { host: resolved.connectHost, port: resolved.connectPort } : null,
      checkedAt: Date.now(),
      ...parsed,
    };
  } finally {
    closeSocket();
    try {
      reader?.releaseLock();
    } catch {
      // 可能仍有未完成的 read。
    }
    try {
      writer?.releaseLock();
    } catch {
      // 忽略锁释放错误。
    }
  }
}

// ---------------------------------------------------------------------------
// mcsrvstat.us 回退
// ---------------------------------------------------------------------------

function mcsrvstatPath(host: string, port: number | null): string {
  const hostPart = host.includes(":") ? `[${host}]` : host;
  return `${hostPart}${port !== null ? `:${port}` : ""}`;
}

export async function pingViaApi(
  target: PingTarget,
  timeoutMs: number = API_TIMEOUT_MS,
): Promise<PingResult> {
  const url = `${API_BASE_URL}/${mcsrvstatPath(target.host, target.port)}`;
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "ohtoai-mc-server-status/1.0 (+https://server.mc.ohtoai.top)",
    },
    signal: AbortSignal.timeout(Math.min(Math.max(timeoutMs, 1000), 10000)),
  });
  if (!response.ok) {
    throw new Error(`mcsrvstat returned HTTP ${response.status}`);
  }
  const text = await response.text();
  if (text.length > 1_000_000) {
    throw new Error("mcsrvstat response too large");
  }
  return parseMcSrvStatResponse(JSON.parse(text) as unknown, Date.now());
}

// ---------------------------------------------------------------------------
// 统一入口与错误分类
// ---------------------------------------------------------------------------

export function classifyPingError(error: unknown): string {
  if (error instanceof PingTimeoutError) return "连接超时";
  const raw = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const message = raw.toLowerCase();
  if (message.includes("timeout") || message.includes("timed out")) return "连接超时";
  if (message.includes("refused")) return "连接被拒绝（服务器未启动或端口错误）";
  if (
    message.includes("dns") ||
    message.includes("resolve") ||
    message.includes("getaddrinfo") ||
    message.includes("no such host") ||
    message.includes("not found")
  ) {
    return "无法解析服务器地址";
  }
  if (message.includes("closed") || message.includes("eof")) return "服务器提前关闭了连接";
  if (
    message.includes("json") ||
    message.includes("数据包") ||
    message.includes("protocol") ||
    message.includes("varint") ||
    message.includes("status")
  ) {
    return "服务器返回了无法解析的状态数据";
  }
  if (
    message.includes("not allowed") ||
    message.includes("not enabled") ||
    message.includes("not permitted") ||
    message.includes("paid") ||
    message.includes("disallowed") ||
    message.includes("cannot connect to the specified address")
  ) {
    return "当前环境无法建立 TCP 直连";
  }
  return "无法连接到服务器";
}

/**
 * 检测一个 Java 服务器。
 *  - auto：先直连，失败后回退到 mcsrvstat.us
 *  - socket：只直连
 *  - api：只用 mcsrvstat.us
 */
export async function pingServer(
  target: PingTarget,
  options: PingOptions = PING_DEFAULTS,
): Promise<PingResult> {
  if (options.mode === "api") {
    try {
      return await pingViaApi(target, options.timeoutMs);
    } catch {
      return offlineResult("api", "检测服务暂时不可用");
    }
  }

  try {
    return await pingViaSocket(target, options);
  } catch (error) {
    const directError = classifyPingError(error);
    if (options.mode === "socket") {
      return offlineResult("socket", directError);
    }
    try {
      return await pingViaApi(target, Math.min(Math.max(options.timeoutMs, 3000), 8000));
    } catch {
      return offlineResult("socket", directError);
    }
  }
}

export type { PingResult, PingSource };
