import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AdminIdentity, AppContext, Env } from "../env.ts";
import { sha256Hex, signPayload, verifySignedPayload } from "./crypto.ts";
import { ApiError, isSecureRequest } from "./http.ts";
import { adminPermission, checkSsoUserPermission, ssoConfigured } from "./sso.ts";

const ADMIN_COOKIE = "server_admin";
const AVATAR_BASE_URL = "https://avatar.ohtoai.top";

interface AdminCookiePayload {
  v: 1;
  sub: "sso";
  exp: number;
  email: string;
  name?: string;
  userId: string;
}

export function sessionConfigured(env: Env): boolean {
  const secret = env.SESSION_SECRET?.trim();
  return Boolean(secret && secret.length >= 16);
}

function sessionSecret(env: Env): string | null {
  const secret = env.SESSION_SECRET?.trim();
  return secret && secret.length >= 16 ? secret : null;
}

function secureCookie(c: Context<AppContext>): boolean {
  return isSecureRequest(c.req.raw);
}

async function readAdminCookie(c: Context<AppContext>): Promise<AdminIdentity | null> {
  const secret = sessionSecret(c.env);
  if (!secret) return null;
  const token = getCookie(c, ADMIN_COOKIE);
  if (!token) return null;

  const payload = await verifySignedPayload<AdminCookiePayload>(token, secret);
  if (
    !payload ||
    payload.v !== 1 ||
    payload.sub !== "sso" ||
    typeof payload.userId !== "string" ||
    !payload.userId ||
    typeof payload.email !== "string" ||
    !payload.email
  ) {
    return null;
  }

  return {
    email: payload.email,
    name:
      typeof payload.name === "string" && payload.name.trim()
        ? payload.name.trim()
        : undefined,
    userId: payload.userId,
  };
}

export async function readAdminIdentity(c: Context<AppContext>): Promise<AdminIdentity | null> {
  return readAdminCookie(c);
}

export async function adminIdentityHasAccess(
  env: Env,
  admin: AdminIdentity,
): Promise<boolean> {
  return checkSsoUserPermission(env, admin.userId, adminPermission(env));
}

/** 登录成功后签发本站自己的签名会话 Cookie，到期时间与 SSO 会话一致。 */
export async function issueSsoAdminSession(
  c: Context<AppContext>,
  user: { sub: string; email?: string; name?: string },
  sessionExpiresAt: number,
): Promise<AdminIdentity> {
  const secret = sessionSecret(c.env);
  if (!secret) {
    throw new ApiError(
      503,
      "SESSION_SECRET 未配置或过短，请先使用 wrangler secret put 配置",
      "SECRET_NOT_CONFIGURED",
    );
  }
  const now = Date.now();
  const expiresAt = sessionExpiresAt * 1000;
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new ApiError(401, "SSO 会话已过期，请重新登录", "SSO_SESSION_EXPIRED");
  }
  const email = user.email?.trim() || user.sub;
  const name = user.name?.trim() || undefined;
  const token = await signPayload<AdminCookiePayload>(
    { v: 1, sub: "sso", exp: expiresAt, email, name, userId: user.sub },
    secret,
  );
  setCookie(c, ADMIN_COOKIE, token, {
    httpOnly: true,
    secure: secureCookie(c),
    sameSite: "Lax",
    path: "/",
    maxAge: Math.max(60, Math.floor((expiresAt - now) / 1000)),
  });
  return { email, name, userId: user.sub };
}

export function clearAdminSession(c: Context<AppContext>): void {
  deleteCookie(c, ADMIN_COOKIE, {
    path: "/",
    secure: secureCookie(c),
    httpOnly: true,
    sameSite: "Lax",
  });
}

export async function requireAdminAccess(c: Context<AppContext>): Promise<AdminIdentity> {
  if (!ssoConfigured(c.env) || !sessionConfigured(c.env)) {
    throw new ApiError(
      503,
      "管理登录尚未配置：请完成 ohtoai SSO 与 SESSION_SECRET 配置",
      "ADMIN_AUTH_NOT_CONFIGURED",
    );
  }

  const identity = await readAdminCookie(c);
  if (!identity) {
    throw new ApiError(401, "请使用 ohtoai SSO 登录", "UNAUTHORIZED");
  }

  const allowed = await adminIdentityHasAccess(c.env, identity);
  if (!allowed) {
    throw new ApiError(
      403,
      `当前账户（${identity.email}）没有管理后台权限，请联系管理员分配 ${adminPermission(c.env)} 权限组`,
      "FORBIDDEN",
    );
  }
  return identity;
}

export const requireAdmin: MiddlewareHandler<AppContext> = async (c, next) => {
  c.set("admin", await requireAdminAccess(c));
  await next();
};

export function publicAdminIdentity(admin: AdminIdentity) {
  return {
    email: admin.email,
    name: admin.name ?? null,
    userId: admin.userId,
  };
}

export async function avatarUrlForEmail(email: string, size = 96): Promise<string | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  return `${AVATAR_BASE_URL}/avatar/${await sha256Hex(normalized)}?s=${size}&d=identicon`;
}
