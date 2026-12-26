import type { Context } from "hono";
import type { AppContext } from "../env.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export async function readJson(
  c: Context<AppContext>,
  maxBytes = 16 * 1024,
): Promise<Record<string, unknown>> {
  const length = Number(c.req.header("content-length") ?? 0);
  if (Number.isFinite(length) && length > maxBytes) {
    throw new ApiError(413, "请求内容过大", "PAYLOAD_TOO_LARGE");
  }

  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new ApiError(400, "请求格式错误", "BAD_JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "请求格式错误", "BAD_JSON");
  }
  return value as Record<string, unknown>;
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

/**
 * 本地 wrangler dev 可能把请求 URL 重写为自定义域名，因此 HTTPS 判断优先看
 * 浏览器实际访问的 Host；本机 loopback 且没有 CF-Ray 时视为 HTTP。
 */
export function isSecureRequest(request: Request): boolean {
  const hostHeader = request.headers.get("host") || "";
  const hostname = hostHeader.replace(/:\d+$/, "");
  if (!request.headers.get("cf-ray") && isLoopbackHostname(hostname)) {
    return false;
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return true;
  }
}

export function isCrossSiteMutation(
  request: Request,
  env: { DEV_MODE?: string },
): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return true;
  }

  const origin = request.headers.get("origin");
  if (!origin) return false;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return true;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return true;

  try {
    if (originUrl.origin === new URL(request.url).origin) return false;
  } catch {
    return true;
  }

  // 仅本地开发：wrangler dev 可能把 request.url 重写为自定义域名。
  return !(
    env.DEV_MODE === "true" &&
    !request.headers.get("cf-ray") &&
    isLoopbackHostname(originUrl.hostname)
  );
}
