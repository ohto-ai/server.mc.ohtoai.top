#!/usr/bin/env node
/**
 * 本地 SSO 全流程端到端测试。
 *
 * 脚本会在 127.0.0.1:8789 启动一个临时的模拟 ohtoai SSO 授权服务器，并验证
 * 已启动的本地 Worker（默认 http://127.0.0.1:8788）的登录、权限、CRUD 与
 * 公开状态接口。运行前请保证 `npm run dev` 已启动，且 .dev.vars 中使用：
 *
 *   SSO_ISSUER=http://127.0.0.1:8789
 *   SSO_CLIENT_ID=server
 *   SSO_CLIENT_SECRET=mock-client-secret
 *   SSO_INTERNAL_SECRET=mock-internal-secret
 *   SSO_REDIRECT_URI=http://127.0.0.1:8788/api/admin/sso/callback
 *   SSO_STATE_SECRET / SESSION_SECRET = 任意至少 16 字符的随机值
 *   SSO_ALLOW_PUBLIC_FALLBACK=true
 *   DEV_MODE=true
 *
 * 测试结束时会删除自己添加的测试服务器，不修改示例服务器。
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

const WORKER_ORIGIN = process.env.E2E_WORKER_ORIGIN || "http://127.0.0.1:8788";
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT || 8789);
const MOCK_ORIGIN = `http://127.0.0.1:${MOCK_PORT}`;
const CLIENT_ID = "server";
const CLIENT_SECRET = "mock-client-secret";
const INTERNAL_SECRET = "mock-internal-secret";
const REDIRECT_URI = `${WORKER_ORIGIN}/api/admin/sso/callback`;
const REQUIRED_PERMISSION = `${CLIENT_ID}:admin:access`;

const mode = { sub: "user-allowed", allowed: true };
const issuedCodes = new Map();
let createdServerId = null;

function sha256Base64Url(value) {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", MOCK_ORIGIN);

  if (req.method === "GET" && url.pathname === "/authorize") {
    const clientId = url.searchParams.get("client_id");
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    const challenge = url.searchParams.get("code_challenge");
    if (
      clientId !== CLIENT_ID ||
      redirectUri !== REDIRECT_URI ||
      url.searchParams.get("response_type") !== "code" ||
      url.searchParams.get("code_challenge_method") !== "S256" ||
      !state ||
      !challenge
    ) {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }
    const code = crypto.randomBytes(18).toString("base64url");
    issuedCodes.set(code, { challenge, redirectUri, sub: mode.sub });
    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("state", state);
    target.searchParams.set("iss", MOCK_ORIGIN);
    res.writeHead(302, { location: target.toString() });
    res.end();
    return;
  }

  if (req.method === "POST" && url.pathname === "/token") {
    const params = new URLSearchParams(await readBody(req));
    const code = params.get("code") || "";
    const entry = issuedCodes.get(code);
    const verifier = params.get("code_verifier") || "";
    if (
      params.get("grant_type") !== "authorization_code" ||
      params.get("client_id") !== CLIENT_ID ||
      params.get("client_secret") !== CLIENT_SECRET ||
      params.get("redirect_uri") !== REDIRECT_URI ||
      !entry ||
      !verifier ||
      sha256Base64Url(verifier) !== entry.challenge
    ) {
      sendJson(res, 400, { error: "invalid_grant" });
      return;
    }
    issuedCodes.delete(code);
    sendJson(res, 200, {
      access_token: `mock-access-${entry.sub}`,
      token_type: "Bearer",
      expires_in: 900,
      scope: "openid profile email",
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/internal/validate") {
    if (
      req.headers["x-internal-secret"] !== INTERNAL_SECRET ||
      req.headers["x-expected-client-id"] !== CLIENT_ID
    ) {
      sendJson(res, 403, { active: false });
      return;
    }
    const auth = req.headers.authorization || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    const sub = token.startsWith("mock-access-") ? token.slice("mock-access-".length) : "";
    if (!sub) {
      sendJson(res, 401, { active: false });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    sendJson(res, 200, {
      active: true,
      sub,
      email: `${sub}@example.com`,
      name: sub === "user-allowed" ? "Allowed Admin" : "Denied User",
      scope: "openid profile email",
      permissions: mode.allowed && sub === mode.sub ? [REQUIRED_PERMISSION] : [],
      exp: now + 900,
      sso_session_exp: now + 3600,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/internal/user-permission") {
    if (
      req.headers["x-internal-secret"] !== INTERNAL_SECRET ||
      req.headers["x-expected-client-id"] !== CLIENT_ID
    ) {
      sendJson(res, 403, { allowed: false });
      return;
    }
    let body = {};
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      body = {};
    }
    sendJson(res, 200, {
      allowed:
        mode.allowed &&
        body.user_id === mode.sub &&
        body.permission === REQUIRED_PERMISSION,
      client_id: CLIENT_ID,
    });
    return;
  }

  sendJson(res, 404, { error: "not_found" });
});

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  store(response) {
    const values =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : response.headers.get("set-cookie")
          ? [response.headers.get("set-cookie")]
          : [];
    for (const raw of values) {
      const [pair, ...attributes] = raw.split(";").map((part) => part.trim());
      const index = pair.indexOf("=");
      if (index <= 0) continue;
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      const expired = attributes.some((attribute) => /^max-age=0$/i.test(attribute));
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header() {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  has(name) {
    return this.cookies.has(name);
  }
}

async function workerRequest(path, { method = "GET", jar, body, headers = {} } = {}) {
  const requestHeaders = new Headers(headers);
  if (jar && jar.header()) requestHeaders.set("cookie", jar.header());
  let payload = body;
  if (body !== undefined && typeof body !== "string") {
    requestHeaders.set("content-type", "application/json");
    payload = JSON.stringify(body);
  }
  const response = await fetch(new URL(path, WORKER_ORIGIN), {
    method,
    headers: requestHeaders,
    body: payload,
    redirect: "manual",
  });
  if (jar) jar.store(response);
  return response;
}

async function json(response) {
  return response.json();
}

async function login(jar, returnTo = "/admin") {
  const begin = await workerRequest(
    `/api/admin/sso/login?return_to=${encodeURIComponent(returnTo)}`,
    { jar },
  );
  assert.equal(begin.status, 302, "login should redirect to SSO authorize");
  const authorizeUrl = begin.headers.get("location");
  assert.ok(authorizeUrl?.startsWith(`${MOCK_ORIGIN}/authorize?`), "unexpected authorize URL");

  const authorize = await fetch(authorizeUrl, { redirect: "manual" });
  assert.equal(authorize.status, 302, "mock authorize should redirect back");
  const callbackUrl = new URL(authorize.headers.get("location"));
  assert.equal(`${callbackUrl.origin}${callbackUrl.pathname}`, REDIRECT_URI);

  const callback = await workerRequest(`${callbackUrl.pathname}${callbackUrl.search}`, { jar });
  assert.equal(callback.status, 303, "callback should redirect to app");
  const expectedReturnTo = returnTo.startsWith("/") ? returnTo : "/admin";
  assert.equal(callback.headers.get("location"), expectedReturnTo, "return_to must stay on-site");
  const setCookie = callback.headers.getSetCookie().join("\n");
  assert.match(setCookie, /server_admin=.*HttpOnly/i);
  assert.match(setCookie, /server_admin=.*SameSite=Lax/i);
  return callback;
}

async function main() {
  let health;
  try {
    health = await fetch(`${WORKER_ORIGIN}/api/health`);
  } catch {
    throw new Error(`无法连接 ${WORKER_ORIGIN}，请先启动 npm run dev`);
  }
  assert.equal(health.status, 200);

  const jar = new CookieJar();

  // 1. 未登录状态与基础防护
  let response = await workerRequest("/api/admin/sso/session", { jar });
  assert.equal(response.status, 200);
  let session = await json(response);
  if (!session.configured) {
    throw new Error(
      "Worker 的 SSO 未配置。请将 .dev.vars 的 SSO_ISSUER / SSO_CLIENT_SECRET 等指向本脚本的 mock 配置后重启 npm run dev。",
    );
  }
  assert.equal(session.authenticated, false);
  assert.equal(session.authorized, false);
  assert.equal(session.permission, REQUIRED_PERMISSION);

  response = await workerRequest("/api/admin/servers", { jar });
  assert.equal(response.status, 401);
  assert.equal((await json(response)).code, "UNAUTHORIZED");

  // 匿名的手动强制刷新应被拒绝并给出 SSO 登录地址。
  response = await workerRequest("/api/status?refresh=1", { jar });
  assert.equal(response.status, 401);
  const anonymousRefresh = await json(response);
  assert.equal(anonymousRefresh.code, "AUTH_REQUIRED");
  assert.equal(
    anonymousRefresh.loginUrl,
    "/api/admin/sso/login?return_to=%2F%3Frefresh%3D1",
  );

  response = await workerRequest("/api/admin/servers", {
    method: "POST",
    jar,
    body: { name: "x", host: "xcon.top" },
    headers: { origin: "https://evil.example" },
  });
  assert.equal(response.status, 403);
  assert.equal((await json(response)).code, "CROSS_SITE_REQUEST");

  // 2. 非法 state 回调不会建立会话
  response = await workerRequest("/api/admin/sso/callback?code=bad&state=bad", { jar });
  assert.equal(response.status, 302);
  assert.match(response.headers.get("location") || "", /^\/admin\?sso_error=invalid_state/);
  assert.equal(jar.has("server_admin"), false);

  // 3. return_to 外站会被丢弃
  await login(jar, "https://evil.example/steal");
  assert.equal(jar.has("server_admin"), true);
  assert.equal(jar.has("server_sso_state"), false);

  response = await workerRequest("/api/admin/sso/session", { jar });
  session = await json(response);
  assert.equal(session.authenticated, true);
  assert.equal(session.authorized, true);
  assert.equal(session.email, "user-allowed@example.com");
  assert.equal(session.name, "Allowed Admin");
  assert.match(session.avatarUrl, /^https:\/\/avatar\.ohtoai\.top\/avatar\/[0-9a-f]{64}\?/);

  // 已登录管理员可手动强制刷新；45 秒内连续刷新复用快照。
  response = await workerRequest("/api/status?refresh=1", { jar });
  assert.equal(response.status, 200);
  const firstRefresh = await json(response);
  assert.equal(firstRefresh.ok, true);
  assert.equal(typeof firstRefresh.refreshed, "boolean");
  response = await workerRequest("/api/status?refresh=1", { jar });
  assert.equal(response.status, 200);
  const secondRefresh = await json(response);
  assert.equal(secondRefresh.refreshed, false, "45 秒内重复刷新不应再次检测");

  // 后台“读取服务器信息”：建议名称并预览，不写 D1。
  response = await workerRequest("/api/admin/servers/preview", {
    method: "POST",
    jar,
    body: { host: "xcon.top", port: null },
    headers: { origin: WORKER_ORIGIN },
  });
  assert.equal(response.status, 200);
  const preview = await json(response);
  assert.equal(preview.host, "xcon.top");
  assert.equal(preview.address, "xcon.top");
  assert.equal(typeof preview.suggestedName, "string");
  assert.ok(preview.suggestedName.length > 0);
  assert.ok(Array.isArray(preview.motd?.segments));

  // 公开 API v1：JSON 状态（已收录服务器优先读取 D1 快照，带历史）。
  response = await workerRequest("/api/v1/status/java/xcon.top?history=1&icon=0&timeout=6");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("cache-control") || "", /^public, max-age=/);
  const jsonEtag = response.headers.get("etag");
  assert.ok(jsonEtag);
  const apiStatus = await json(response);
  assert.equal(apiStatus.ok, true);
  assert.equal(apiStatus.host, "xcon.top");
  assert.equal(apiStatus.address, "xcon.top");
  assert.equal(apiStatus.tracked, true);
  assert.equal(apiStatus.icon, null);
  assert.equal(apiStatus.history?.range, "24h");
  assert.ok(Array.isArray(apiStatus.history?.points));
  assert.ok(apiStatus.history.points.length >= 1);
  assert.equal(typeof apiStatus.history?.summary?.uptime, "number");
  assert.ok(apiStatus.history.points.every((point) => typeof point.t === "number"));
  assert.match(apiStatus.images.card, /\/api\/v1\/card\/java\/xcon\.top\?theme=dark$/);

  response = await workerRequest("/api/v1/status/java/xcon.top?history=1&icon=0&timeout=6");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-cache"), "HIT");
  assert.equal((await json(response)).cached, true);

  response = await workerRequest("/api/v1/status/java/xcon.top?history=1&icon=0&timeout=6", {
    headers: { "if-none-match": jsonEtag },
  });
  assert.equal(response.status, 304);

  // 公开 API v1：SVG 状态图 + ETag / 304。
  response = await workerRequest("/api/v1/card/java/xcon.top?theme=dark&timeout=6");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const cardEtag = response.headers.get("etag");
  assert.ok(cardEtag);
  const svg = await response.text();
  assert.match(svg, /^<svg /);
  assert.ok(svg.includes("Xcon 服务器"));
  assert.ok(svg.includes("近期状态"));
  assert.ok(!svg.includes("rx="));

  response = await workerRequest("/api/v1/card/java/xcon.top?theme=dark&timeout=6", {
    headers: { "if-none-match": cardEtag },
  });
  assert.equal(response.status, 304);

  // 公开 API 参数与错误处理
  response = await workerRequest("/api/v1/status/java/https%3A%2F%2Fbad");
  assert.equal(response.status, 400);
  assert.equal((await json(response)).code, "INVALID_ADDRESS");

  // 未在后台收录的地址不允许通过公开 API 实时探测。
  response = await workerRequest("/api/v1/status/java/example.com");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");
  response = await workerRequest("/api/v1/card/java/example.com");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");

  response = await workerRequest("/api/v1/card/java/xcon.top?format=png");
  assert.equal(response.status, 400);
  assert.equal((await json(response)).code, "UNSUPPORTED_FORMAT");

  response = await workerRequest("/api/v1/card/java/xcon.top", { method: "OPTIONS" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-methods"), "GET, HEAD, OPTIONS");

  // 在线人数历史：默认 24h、支持 1h/2h/4h、ETag/304、参数与权限
  response = await workerRequest("/api/v1/history/java/xcon.top");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("cache-control") || "", /^public, max-age=60/);
  const historyEtag = response.headers.get("etag");
  assert.ok(historyEtag);
  const history = await json(response);
  assert.equal(history.ok, true);
  assert.equal(history.range, "24h");
  assert.equal(history.rangeSeconds, 86400);
  assert.ok(Array.isArray(history.points));
  assert.equal(typeof history.summary.samples, "number");
  assert.ok(history.points.every((point) => typeof point.t === "number" && typeof point.online === "boolean"));

  response = await workerRequest("/api/v1/history/java/xcon.top", {
    headers: { "if-none-match": historyEtag },
  });
  assert.equal(response.status, 304);

  for (const range of ["1h", "2h", "4h"]) {
    response = await workerRequest(`/api/v1/history/java/xcon.top?range=${range}`);
    assert.equal(response.status, 200);
    assert.equal((await json(response)).range, range);
  }

  response = await workerRequest("/api/v1/history/java/xcon.top?range=12h");
  assert.equal(response.status, 400);
  assert.equal((await json(response)).code, "INVALID_PARAMETER");

  response = await workerRequest("/api/v1/history/java/example.com");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");

  // 服务端渲染的人数曲线 SVG
  response = await workerRequest("/api/v1/chart/java/xcon.top?range=4h&theme=dark");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const chartEtag = response.headers.get("etag");
  assert.ok(chartEtag);
  const chartSvg = await response.text();
  assert.match(chartSvg, /^<svg /);
  assert.ok(chartSvg.includes("最近 4 小时"));
  assert.ok(chartSvg.includes("server.mc.ohtoai.top"));

  response = await workerRequest("/api/v1/chart/java/xcon.top?range=4h&theme=dark", {
    headers: { "if-none-match": chartEtag },
  });
  assert.equal(response.status, 304);

  response = await workerRequest("/api/v1/card/java/xcon.top?theme=dark&chart=1&timeout=6");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  const cardChart = await response.text();
  assert.ok(cardChart.includes("在线人数"));
  assert.ok(!cardChart.includes("近期状态"));
  assert.ok(cardChart.includes('class="chart-hits"'));
  assert.ok(cardChart.includes('class="tip"'));

  response = await workerRequest("/api/v1/chart/java/xcon.top?range=3h");
  assert.equal(response.status, 400);

  response = await workerRequest("/api/v1/chart/java/example.com");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");

  // 4. 列表与新增（带同源 Origin，用于验证本地 DEV_MODE 下的 CSRF 判定）
  response = await workerRequest("/api/admin/servers", { jar });
  assert.equal(response.status, 200);
  const initial = (await json(response)).servers;
  assert.ok(Array.isArray(initial) && initial.length >= 1, "seed server should exist");
  assert.ok(initial.some((server) => server.host === "xcon.top"));

  const createBody = {
    name: "E2E 离线测试",
    host: "127.0.0.1",
    port: 1,
    note: "由 e2e-sso 创建，测试结束自动删除",
    sortOrder: 999,
    visible: false,
  };
  response = await workerRequest("/api/admin/servers", {
    method: "POST",
    jar,
    body: createBody,
    headers: { origin: WORKER_ORIGIN },
  });
  assert.equal(response.status, 201, "create should succeed with same-origin Origin");
  const created = (await json(response)).server;
  createdServerId = created.id;
  assert.equal(created.name, createBody.name);
  assert.equal(created.host, "127.0.0.1");
  assert.equal(created.port, 1);
  assert.equal(created.address, "127.0.0.1:1");
  assert.equal(created.visible, false);
  assert.equal(created.status, null);

  // 5. 参数校验
  response = await workerRequest(`/api/admin/servers/${created.id}`, {
    method: "PUT",
    jar,
    body: { ...createBody, host: "https://bad.example/path", port: null },
  });
  assert.equal(response.status, 400);
  assert.equal((await json(response)).code, "BAD_HOST");

  // 6. 修改 + 单台检测
  response = await workerRequest(`/api/admin/servers/${created.id}`, {
    method: "PUT",
    jar,
    body: { ...createBody, name: "E2E 离线测试（已改名）", note: "updated", sortOrder: -5 },
    headers: { origin: WORKER_ORIGIN },
  });
  assert.equal(response.status, 200);
  const updated = (await json(response)).server;
  assert.equal(updated.name, "E2E 离线测试（已改名）");
  assert.equal(updated.note, "updated");
  assert.equal(updated.sortOrder, -5);

  response = await workerRequest(`/api/admin/servers/${created.id}/check`, {
    method: "POST",
    jar,
  });
  assert.equal(response.status, 200);
  const checked = (await json(response)).server;
  assert.equal(checked.status.online, false);
  assert.ok(checked.status.error, "offline server should carry a friendly error");
  assert.equal(checked.status.history.length, 1);

  // 后台已添加但未公开展示的服务器同样不能被公开 API 查询。
  response = await workerRequest("/api/v1/status/java/127.0.0.1:1");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");
  response = await workerRequest("/api/v1/card/java/127.0.0.1:1");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");
  response = await workerRequest("/api/v1/history/java/127.0.0.1:1");
  assert.equal(response.status, 404);
  assert.equal((await json(response)).code, "SERVER_NOT_TRACKED");

  // 7. 公开接口不应暴露隐藏服务器
  response = await workerRequest("/api/status");
  assert.equal(response.status, 200);
  const publicStatus = await json(response);
  assert.equal(publicStatus.ok, true);
  assert.ok(publicStatus.servers.every((server) => server.host !== "127.0.0.1"));
  assert.ok(publicStatus.servers.some((server) => server.host === "xcon.top"));
  assert.equal(typeof publicStatus.summary.total, "number");

  // 8. 全部检测
  response = await workerRequest("/api/admin/refresh", { method: "POST", jar });
  assert.equal(response.status, 200);
  const refreshed = (await json(response)).servers;
  const refreshedTest = refreshed.find((server) => server.id === created.id);
  assert.ok(refreshedTest?.status);
  assert.equal(refreshedTest.status.history.length, 2);

  // 9. 无权限账户：已认证但 authorized=false，管理 API 返回 403
  response = await workerRequest("/api/admin/sso/logout", { method: "POST", jar, body: {} });
  assert.equal(response.status, 200);
  assert.equal(jar.has("server_admin"), false);

  mode.sub = "user-denied";
  mode.allowed = false;
  await login(jar);

  response = await workerRequest("/api/admin/sso/session", { jar });
  session = await json(response);
  assert.equal(session.authenticated, true);
  assert.equal(session.authorized, false);
  assert.equal(session.email, "user-denied@example.com");

  response = await workerRequest("/api/admin/servers", { jar });
  assert.equal(response.status, 403);
  const forbidden = await json(response);
  assert.equal(forbidden.code, "FORBIDDEN");
  assert.match(forbidden.error, /server:admin:access/);

  // 10. 恢复权限账户并清理测试数据
  await workerRequest("/api/admin/sso/logout", { method: "POST", jar, body: {} });
  mode.sub = "user-allowed";
  mode.allowed = true;
  await login(jar);

  response = await workerRequest(`/api/admin/servers/${created.id}`, {
    method: "DELETE",
    jar,
    headers: { origin: WORKER_ORIGIN },
  });
  assert.equal(response.status, 200);
  assert.equal((await json(response)).ok, true);
  createdServerId = null;

  response = await workerRequest(`/api/admin/servers/${created.id}`, { method: "DELETE", jar });
  assert.equal(response.status, 404);

  response = await workerRequest("/api/admin/servers", { jar });
  const remaining = (await json(response)).servers;
  assert.ok(remaining.every((server) => server.id !== created.id));
  await workerRequest("/api/admin/sso/logout", { method: "POST", jar, body: {} });

  console.log("E2E SSO OK: 登录、权限、CSRF、CRUD、检测与公开接口全部通过");
}

async function cleanupAfterFailure() {
  if (createdServerId === null) return;
  try {
    mode.sub = "user-allowed";
    mode.allowed = true;
    const jar = new CookieJar();
    await login(jar);
    await workerRequest(`/api/admin/servers/${createdServerId}`, {
      method: "DELETE",
      jar,
      headers: { origin: WORKER_ORIGIN },
    });
    createdServerId = null;
  } catch (cleanupError) {
    console.error("清理测试服务器失败：", cleanupError instanceof Error ? cleanupError.message : cleanupError);
  }
}

mockServer.listen(MOCK_PORT, "127.0.0.1", () => {
  console.log(`Mock SSO listening on ${MOCK_ORIGIN}`);
  main()
    .then(() => {
      mockServer.close();
      process.exit(0);
    })
    .catch(async (error) => {
      await cleanupAfterFailure();
      console.error(error);
      mockServer.close();
      process.exit(1);
    });
});
