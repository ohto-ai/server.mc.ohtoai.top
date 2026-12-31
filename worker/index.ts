import { Hono, type Context } from "hono";
import type { Env } from "./env.ts";
import type { AppContext } from "./env.ts";
import {
  adminIdentityHasAccess,
  readAdminIdentity,
  sessionConfigured,
} from "./lib/auth.ts";
import { ApiError, isCrossSiteMutation } from "./lib/http.ts";
import { ensureFreshStatus, refreshAllServers } from "./lib/service.ts";
import { adminPermission, ssoConfigured } from "./lib/sso.ts";
import { listServers, publicServerJson } from "./lib/store.ts";
import adminRoutes from "./routes/admin.ts";
import publicApiRoutes from "./routes/public-api.ts";

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: https://avatar.ohtoai.top",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

function applySecurityHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", CSP);
}

interface RefreshDenied {
  status: 401 | 403 | 503;
  body: Record<string, unknown>;
}

/**
 * 手动强制刷新（/api/status?refresh=1）沿用 dash.ohtoai.top 的规则：
 * 需要 ohtoai SSO 登录且拥有本站管理权限；未登录时返回 loginUrl 供前端跳转。
 */
async function manualRefreshDenied(c: Context<AppContext>): Promise<RefreshDenied | null> {
  if (!ssoConfigured(c.env) || !sessionConfigured(c.env)) {
    return {
      status: 503,
      body: { error: "SSO 尚未配置，暂时不能手动刷新", code: "SSO_NOT_CONFIGURED" },
    };
  }

  const identity = await readAdminIdentity(c);
  if (!identity) {
    return {
      status: 401,
      body: {
        error: "手动刷新需要 ohtoai SSO 登录",
        code: "AUTH_REQUIRED",
        loginUrl: "/api/admin/sso/login?return_to=%2F%3Frefresh%3D1",
      },
    };
  }

  if (!(await adminIdentityHasAccess(c.env, identity))) {
    return {
      status: 403,
      body: {
        error: `当前账户${identity.email ? `（${identity.email}）` : ""}已登录，但没有管理权限，请联系管理员分配 ${adminPermission(c.env)} 权限组`,
        code: "FORBIDDEN",
        authenticated: true,
        email: identity.email,
      },
    };
  }

  return null;
}

const app = new Hono<AppContext>();

app.use("/api/*", async (c, next) => {
  if (isCrossSiteMutation(c.req.raw, c.env)) {
    throw new ApiError(403, "跨站请求被拒绝", "CROSS_SITE_REQUEST");
  }
  await next();

  const headers = c.res.headers;
  applySecurityHeaders(headers);
  headers.set("X-Robots-Tag", "noindex, nofollow");
  if (
    c.req.path.startsWith("/api/v1/chart/") ||
    c.req.path.startsWith("/api/v1/card/")
  ) {
    // 曲线 / 卡片里的折线图需要内联 <style> 实现无 JS 的悬停提示；
    // SVG 由服务端生成，没有脚本和用户可控标记。
    headers.set(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
    );
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  } else if (c.req.path.startsWith("/api/v1/")) {
    // 公开 API / 状态图允许跨站引用，缓存头由各路由自行设置。
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    if (!headers.has("Cache-Control")) headers.set("Cache-Control", "no-store");
  } else {
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    if (!headers.has("Cache-Control")) {
      headers.set("Cache-Control", "private, no-store");
    }
  }
});

app.options("/api/*", (c) => {
  if (c.req.path.startsWith("/api/v1/")) {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "If-None-Match",
        "Access-Control-Max-Age": "86400",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }
  return c.body(null, 204);
});

app.get("/api/health", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, time: Date.now() });
});

app.get("/api/status", async (c) => {
  const force = c.req.query("refresh") === "1";
  if (force) {
    const denied = await manualRefreshDenied(c);
    if (denied) return c.json(denied.body, denied.status);
  }

  const servers = await listServers(c.env, { visibleOnly: true });
  const refreshed = await ensureFreshStatus(c.env, servers, { force });

  const items = servers.map(publicServerJson);
  const online = items.filter((item) => item.status?.online);
  const latencies = online
    .map((item) => item.status?.latencyMs)
    .filter((value): value is number => typeof value === "number");

  const playersOnline = online.reduce(
    (sum, item) => sum + (item.status?.playersOnline ?? 0),
    0,
  );
  const playersMax = online.reduce(
    (sum, item) => sum + (item.status?.playersMax ?? 0),
    0,
  );
  const lastCheckedAt =
    items.reduce((latest, item) => Math.max(latest, item.status?.checkedAt ?? 0), 0) ||
    null;

  return c.json({
    ok: true,
    refreshed,
    updatedAt: Date.now(),
    summary: {
      total: items.length,
      online: online.length,
      playersOnline,
      playersMax,
      averageLatencyMs:
        latencies.length > 0
          ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
          : null,
      lastCheckedAt,
    },
    servers: items,
  });
});

app.route("/api/v1", publicApiRoutes);
app.route("/api/admin", adminRoutes);

async function serveAdminPage(request: Request, env: Env): Promise<Response> {
  if (!env.ASSETS) return new Response("Not Found\n", { status: 404 });
  const assetUrl = new URL("/admin.html", request.url);
  const assetRequest = new Request(assetUrl.toString(), {
    method: request.method,
    headers: request.headers,
  });
  const response = await env.ASSETS.fetch(assetRequest);
  const headers = new Headers(response.headers);
  applySecurityHeaders(headers);
  headers.set("Cache-Control", "no-cache");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

app.get("/admin", (c) => serveAdminPage(c.req.raw, c.env));
app.get("/admin/", (c) => serveAdminPage(c.req.raw, c.env));

app.notFound((c) => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith("/api/")) {
    return c.json({ error: "接口不存在", code: "NOT_FOUND" }, 404);
  }
  return c.text("404 Not Found\n", 404);
});

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json({ error: error.message, code: error.code ?? "ERROR" }, error.status as 400);
  }
  console.error("Unhandled error", error);
  return c.json({ error: "服务器内部错误", code: "INTERNAL" }, 500);
});

export default {
  fetch: app.fetch,

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      refreshAllServers(env).catch((error) => {
        console.error("Scheduled server status check failed", error);
      }),
    );
  },
};
