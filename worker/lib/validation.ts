import { ApiError } from "./http.ts";

export const MAX_SERVERS = 30;
const MAX_NAME_LENGTH = 60;
const MAX_NOTE_LENGTH = 200;
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface ServerInput {
  name: string;
  host: string;
  /** null 表示自动（SRV / 默认 25565）。 */
  port: number | null;
  note: string;
  visible: boolean;
  sortOrder: number;
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

function normalizeHost(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new ApiError(400, "请填写服务器地址", "BAD_HOST");
  }
  let value = raw.trim().toLowerCase();
  if (!value) throw new ApiError(400, "请填写服务器地址", "BAD_HOST");
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  if (value.endsWith(".")) value = value.slice(0, -1);
  if (!value || value.length > 253) {
    throw new ApiError(400, "服务器地址长度需在 1 到 253 个字符之间", "BAD_HOST");
  }
  if (/[\s/\\@?#[\]]/.test(value) || value.includes("://")) {
    throw new ApiError(
      400,
      "服务器地址只需填写域名或 IP，不要包含协议、路径或空格",
      "BAD_HOST",
    );
  }

  if (value.includes(":")) {
    // IPv6 字面量（允许内嵌 IPv4，例如 ::ffff:1.2.3.4）。
    if (value.length > 45 || !/^[0-9a-f:.]+$/.test(value)) {
      throw new ApiError(400, "IPv6 地址格式不正确", "BAD_HOST");
    }
    return value;
  }

  const labels = value.split(".");
  if (labels.some((label) => !HOSTNAME_LABEL.test(label))) {
    throw new ApiError(
      400,
      "服务器地址格式不正确，请填写如 xcon.top 或 120.40.26.253 的域名 / IP",
      "BAD_HOST",
    );
  }
  if (labels.every((label) => /^\d+$/.test(label))) {
    if (labels.length !== 4 || labels.some((label) => Number(label) > 255)) {
      throw new ApiError(400, "IPv4 地址格式不正确", "BAD_HOST");
    }
  }
  return value;
}

function normalizePort(raw: unknown): number | null {
  if (isBlank(raw)) return null;
  let value: number;
  if (typeof raw === "number") {
    value = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d{1,5}$/.test(trimmed)) {
      throw new ApiError(400, "端口需为 1 到 65535 之间的整数", "BAD_PORT");
    }
    value = Number(trimmed);
  } else {
    throw new ApiError(400, "端口需为 1 到 65535 之间的整数", "BAD_PORT");
  }
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ApiError(400, "端口需为 1 到 65535 之间的整数", "BAD_PORT");
  }
  return value;
}

/**
 * 解析 host + port，允许管理员把 "xcon.top:25565" 或 "[::1]:25565"
 * 直接粘贴到地址框。
 */
export function parseHostAndPort(
  rawHost: unknown,
  rawPort: unknown,
): { host: string; port: number | null } {
  if (typeof rawHost !== "string") {
    throw new ApiError(400, "请填写服务器地址", "BAD_HOST");
  }
  let hostValue = rawHost.trim();
  let inlinePort: string | null = null;

  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(hostValue);
  if (bracketed) {
    hostValue = bracketed[1];
    inlinePort = bracketed[2] ?? null;
  } else {
    const colonCount = (hostValue.match(/:/g) || []).length;
    const looksLikeUrl = hostValue.includes("://") || /[/\\@?#\s]/.test(hostValue);
    if (colonCount === 1 && !looksLikeUrl) {
      const index = hostValue.lastIndexOf(":");
      const suffix = hostValue.slice(index + 1);
      if (suffix === "" || /^\d+$/.test(suffix)) {
        hostValue = hostValue.slice(0, index);
        inlinePort = suffix;
      } else {
        throw new ApiError(
          400,
          "地址格式不正确：端口需为 1 到 65535 之间的整数，或把端口填到端口框中",
          "BAD_PORT",
        );
      }
    }
  }

  const hasInlinePort = inlinePort !== null && inlinePort !== "";
  const hasSeparatePort = !isBlank(rawPort);
  if (hasInlinePort && hasSeparatePort) {
    throw new ApiError(400, "地址中已包含端口，请勿在端口框重复填写", "BAD_PORT");
  }

  const host = normalizeHost(hostValue);
  const port = normalizePort(hasInlinePort ? inlinePort : rawPort);
  return { host, port };
}

function normalizeName(value: unknown, allowEmpty = false): string {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    if (allowEmpty) return "";
    throw new ApiError(400, "请填写服务器名称", "BAD_NAME");
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "请填写服务器名称", "BAD_NAME");
  }
  const name = value.trim().normalize("NFC");
  const length = Array.from(name).length;
  if (length === 0 || length > MAX_NAME_LENGTH) {
    throw new ApiError(400, `名称长度需在 1 到 ${MAX_NAME_LENGTH} 个字符之间`, "BAD_NAME");
  }
  if (CONTROL_CHARS.test(name)) {
    throw new ApiError(400, "名称不能包含控制字符", "BAD_NAME");
  }
  return name;
}

function normalizeNote(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ApiError(400, "备注格式不正确", "BAD_NOTE");
  }
  const note = value.trim().normalize("NFC");
  if (Array.from(note).length > MAX_NOTE_LENGTH) {
    throw new ApiError(400, `备注不能超过 ${MAX_NOTE_LENGTH} 个字符`, "BAD_NOTE");
  }
  if (CONTROL_CHARS.test(note)) {
    throw new ApiError(400, "备注不能包含换行或控制字符", "BAD_NOTE");
  }
  return note;
}

function normalizeSortOrder(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const numeric = typeof value === "string" ? Number(value.trim()) : value;
  if (typeof numeric !== "number" || !Number.isInteger(numeric)) {
    throw new ApiError(400, "排序需为整数", "BAD_SORT");
  }
  if (numeric < -9999 || numeric > 9999) {
    throw new ApiError(400, "排序需在 -9999 到 9999 之间", "BAD_SORT");
  }
  return numeric;
}

export function parseServerInput(
  body: Record<string, unknown>,
  options: { allowEmptyName?: boolean } = {},
): ServerInput {
  const { host, port } = parseHostAndPort(body.host, body.port);
  const visible = body.visible === undefined ? true : body.visible;
  if (typeof visible !== "boolean") {
    throw new ApiError(400, "公开展示选项格式不正确", "BAD_VISIBLE");
  }
  return {
    name: normalizeName(body.name, options.allowEmptyName === true),
    host,
    port,
    note: normalizeNote(body.note),
    visible,
    sortOrder: normalizeSortOrder(body.sortOrder),
  };
}

export function parseServerId(raw: string | undefined): number {
  if (!raw || !/^\d{1,10}$/.test(raw)) {
    throw new ApiError(404, "服务器不存在", "NOT_FOUND");
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ApiError(404, "服务器不存在", "NOT_FOUND");
  }
  return id;
}

/** 对外展示 / 复制的服务器地址。 */
export function formatAddress(host: string, port: number | null): string {
  const needsPort = port !== null && port !== 25565;
  if (!needsPort) return host;
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}
