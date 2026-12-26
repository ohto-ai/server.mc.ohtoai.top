import { Hono } from "hono";
import type { AppContext } from "../env.ts";
import {
  adminIdentityHasAccess,
  avatarUrlForEmail,
  clearAdminSession,
  issueSsoAdminSession,
  readAdminIdentity,
  requireAdmin,
  sessionConfigured,
} from "../lib/auth.ts";
import { ApiError, readJson } from "../lib/http.ts";
import { motdToPlainText } from "../lib/motd.ts";
import { pingOptionsFromEnv, pingServer } from "../lib/ping.ts";
import { checkServerNow, refreshAllServers } from "../lib/service.ts";
import {
  adminPermission,
  beginSsoLogin,
  finishSsoLogin,
  ssoConfigured,
} from "../lib/sso.ts";
import {
  adminServerJson,
  countServers,
  createServer,
  deleteServer,
  getServer,
  listServers,
  updateServer,
} from "../lib/store.ts";
import { suggestServerName } from "../lib/suggest.ts";
import {
  formatAddress,
  MAX_SERVERS,
  parseHostAndPort,
  parseServerId,
  parseServerInput,
} from "../lib/validation.ts";

const routes = new Hono<AppContext>();

// ---------------------------------------------------------------------------
// ohtoai SSO 登录（必须在 requireAdmin 之前注册）
// ---------------------------------------------------------------------------

routes.get("/sso/session", async (c) => {
  const configured = ssoConfigured(c.env) && sessionConfigured(c.env);
  const identity = await readAdminIdentity(c);
  const authorized =
    identity && configured ? await adminIdentityHasAccess(c.env, identity) : false;
  c.header("Cache-Control", "no-store");
  return c.json({
    configured,
    authenticated: Boolean(identity),
    authorized: Boolean(authorized),
    email: identity?.email ?? null,
    name: identity?.name ?? null,
    avatarUrl: identity ? await avatarUrlForEmail(identity.email) : null,
    permission: adminPermission(c.env),
  });
});

routes.get("/sso/login", async (c) => {
  if (!ssoConfigured(c.env) || !sessionConfigured(c.env)) {
    return c.redirect("/admin?sso_error=sso_not_configured", 302);
  }
  try {
    const returnTo = c.req.query("return_to") || "/admin";
    return await beginSsoLogin(c.env, c.req.raw, returnTo, "/admin");
  } catch (error) {
    console.error("Failed to begin SSO login", error);
    return c.redirect("/admin?sso_error=sso_unavailable", 303);
  }
});

routes.get("/sso/callback", async (c) => {
  if (!ssoConfigured(c.env) || !sessionConfigured(c.env)) {
    const response = c.redirect("/admin?sso_error=sso_not_configured", 302);
    return response;
  }

  const result = await finishSsoLogin(c.env, c.req.raw);
  if (!result.ok) {
    const response = c.redirect(
      `/admin?sso_error=${encodeURIComponent(result.error)}`,
      302,
    );
    for (const cookie of result.setCookies) {
      response.headers.append("Set-Cookie", cookie);
    }
    return response;
  }

  let response: Response;
  try {
    await issueSsoAdminSession(c, result.user, result.sessionExpiresAt);
    response = c.redirect(result.returnTo || "/admin", 303);
  } catch (error) {
    console.error("Failed to issue admin session", error);
    response = c.redirect("/admin?sso_error=session_error", 303);
  }
  for (const cookie of result.setCookies) {
    response.headers.append("Set-Cookie", cookie);
  }
  return response;
});

routes.post("/sso/logout", (c) => {
  clearAdminSession(c);
  return c.json({ ok: true });
});

// 以下所有管理 API 都需要有效的管理员会话 + 实时权限检查。
routes.use("*", requireAdmin);

// ---------------------------------------------------------------------------
// 服务器管理
// ---------------------------------------------------------------------------

routes.get("/servers", async (c) => {
  const servers = await listServers(c.env);
  return c.json({ servers: servers.map(adminServerJson) });
});

/** 读取服务器信息用于后台自动建议名称与预览；不写 D1。 */
routes.post("/servers/preview", async (c) => {
  const body = await readJson(c);
  const { host, port } = parseHostAndPort(body.host, body.port);
  const result = await pingServer({ host, port }, pingOptionsFromEnv(c.env));
  const address = formatAddress(host, port);
  const motdClean = motdToPlainText(result.motd);
  return c.json({
    online: result.online,
    host,
    port,
    address,
    suggestedName: suggestServerName(motdClean, address),
    version: { name: result.versionName, protocol: result.protocolVersion },
    players: { online: result.playersOnline, max: result.playersMax },
    motd: { clean: motdClean, segments: result.motd },
    favicon: result.favicon,
    latencyMs: result.latencyMs,
    source: result.source,
    error: result.error,
  });
});

routes.post("/servers", async (c) => {
  const body = await readJson(c);
  const input = parseServerInput(body, { allowEmptyName: true });
  if (!input.name) input.name = formatAddress(input.host, input.port);
  const total = await countServers(c.env);
  if (total >= MAX_SERVERS) {
    throw new ApiError(409, `最多只能添加 ${MAX_SERVERS} 台服务器`, "TOO_MANY_SERVERS");
  }
  const server = await createServer(c.env, input);
  return c.json({ server: adminServerJson(server) }, 201);
});

routes.put("/servers/:id", async (c) => {
  const id = parseServerId(c.req.param("id"));
  const body = await readJson(c);
  const input = parseServerInput(body, { allowEmptyName: true });
  if (!input.name) input.name = formatAddress(input.host, input.port);
  const server = await updateServer(c.env, id, input);
  if (!server) throw new ApiError(404, "服务器不存在", "NOT_FOUND");
  return c.json({ server: adminServerJson(server) });
});

routes.delete("/servers/:id", async (c) => {
  const id = parseServerId(c.req.param("id"));
  const deleted = await deleteServer(c.env, id);
  if (!deleted) throw new ApiError(404, "服务器不存在", "NOT_FOUND");
  return c.json({ ok: true });
});

routes.post("/servers/:id/check", async (c) => {
  const id = parseServerId(c.req.param("id"));
  const server = await getServer(c.env, id);
  if (!server) throw new ApiError(404, "服务器不存在", "NOT_FOUND");
  await checkServerNow(c.env, server);
  return c.json({ server: adminServerJson(server) });
});

routes.post("/refresh", async (c) => {
  const servers = await refreshAllServers(c.env);
  return c.json({ servers: servers.map(adminServerJson) });
});

export default routes;
