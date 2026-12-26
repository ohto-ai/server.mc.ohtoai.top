/**
 * mcsrvstat.us v3 响应的纯解析逻辑（不依赖 Workers API，便于单元测试）。
 */

import { normalizeMotd } from "./motd.ts";
import {
  cleanText,
  normalizeFavicon,
  offlineResult,
  toNonNegativeInt,
  type PingResult,
  type PlayerSample,
} from "./protocol.ts";

function joinMotdLines(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const lines = value.filter((line): line is string => typeof line === "string");
    return lines.length > 0 ? lines.join("\n") : null;
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function parseMcSrvStatResponse(
  raw: unknown,
  checkedAt: number = Date.now(),
): PingResult {
  const record = asRecord(raw) ?? {};

  if (record.online !== true) {
    return offlineResult("api", "服务器离线或无法连接", checkedAt);
  }

  const versionRecord = asRecord(record.version);
  let versionName = cleanText(
    typeof record.version === "string" ? record.version : versionRecord?.name,
    80,
  );
  let protocolVersion = toNonNegativeInt(
    typeof record.protocol === "number" ? record.protocol : versionRecord?.protocol,
  );
  const protocolRecord = asRecord(record.protocol);
  if (protocolRecord) {
    protocolVersion = toNonNegativeInt(protocolRecord.version) ?? protocolVersion;
    if (!versionName) versionName = cleanText(protocolRecord.name, 80);
  }

  const playersRecord = asRecord(record.players);
  const playersOnline = toNonNegativeInt(playersRecord?.online);
  const playersMax = toNonNegativeInt(playersRecord?.max);

  const sample: PlayerSample[] = [];
  const list = playersRecord?.list;
  if (Array.isArray(list)) {
    for (const item of list.slice(0, 40)) {
      const entry = asRecord(item);
      if (!entry) continue;
      const name = cleanText(entry.name, 40);
      if (name) sample.push({ name, id: cleanText(entry.uuid ?? entry.id, 64) });
    }
  }

  const motdRecord = asRecord(record.motd);
  const motdText =
    joinMotdLines(motdRecord?.raw) ??
    joinMotdLines(motdRecord?.clean) ??
    (typeof record.motd === "string" ? record.motd : null);

  return {
    online: true,
    latencyMs: null,
    versionName,
    protocolVersion,
    playersOnline,
    playersMax,
    playersSample: sample,
    motd: normalizeMotd(motdText ?? ""),
    favicon: normalizeFavicon(record.icon ?? record.favicon),
    error: null,
    source: "api",
    srv: null,
    checkedAt,
  };
}
