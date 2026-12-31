#!/usr/bin/env node
/**
 * 只读冒烟测试：可对本地 `npm run dev` 或线上站点运行。
 *
 *   npm run smoke
 *   SMOKE_BASE_URL=https://server.mc.ohtoai.top npm run smoke
 *
 * 会请求公开状态接口并触发一次必要的检测，不会登录或修改服务器配置。
 */

import assert from "node:assert/strict";

const BASE = (process.env.SMOKE_BASE_URL || "http://127.0.0.1:8788").replace(/\/+$/, "");

async function request(path, init = {}) {
  try {
    return await fetch(`${BASE}${path}`, { redirect: "manual", ...init });
  } catch (error) {
    throw new Error(`无法连接 ${BASE}${path}：${error instanceof Error ? error.message : error}`);
  }
}

async function main() {
  // 1. 健康检查
  let response = await request("/api/health");
  assert.equal(response.status, 200);
  const health = await response.json();
  assert.equal(health.ok, true);
  assert.equal(typeof health.time, "number");

  // 2. 公开状态接口
  response = await request("/api/status");
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.ok, true);
  assert.equal(typeof status.refreshed, "boolean");
  assert.ok(Array.isArray(status.servers), "servers 应为数组");
  assert.ok(status.summary && typeof status.summary === "object");
  assert.equal(status.summary.total, status.servers.length);
  const onlineCount = status.servers.filter((server) => server.status?.online === true).length;
  assert.equal(status.summary.online, onlineCount);
  for (const server of status.servers) {
    assert.equal(typeof server.id, "number");
    assert.equal(typeof server.name, "string");
    assert.equal(typeof server.host, "string");
    assert.equal(typeof server.address, "string");
    if (server.status) {
      assert.equal(typeof server.status.online, "boolean");
      assert.equal(typeof server.status.checkedAt, "number");
      assert.ok(Array.isArray(server.status.history));
      assert.ok(server.status.history.length >= 1);
    }
  }
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  // 3. 页面与静态资源
  for (const [path, needle] of [
    ["/", "MC 服务器状态"],
    ["/admin", "管理后台"],
    ["/styles.css", "--accent"],
    ["/app.js", "/api/status"],
    ["/admin.js", "/api/admin/sso/session"],
    ["/favicon.svg", "<svg"],
  ]) {
    response = await request(path);
    assert.equal(response.status, 200, `${path} 应返回 200`);
    const text = await response.text();
    assert.ok(text.includes(needle), `${path} 应包含 ${needle}`);
  }

  // 4. 管理接口未登录时不可访问（401）或未配置（503）
  response = await request("/api/admin/sso/session");
  assert.equal(response.status, 200);
  const session = await response.json();
  assert.equal(typeof session.configured, "boolean");
  assert.equal(typeof session.authenticated, "boolean");
  assert.equal(typeof session.authorized, "boolean");
  assert.equal(session.permission, "server:admin:access");

  response = await request("/api/admin/servers");
  assert.ok([401, 503].includes(response.status), `未登录访问管理 API 不应返回 ${response.status}`);

  // 匿名手动强制刷新：已配置 SSO 时返回 401 + 登录地址，未配置时返回 503。
  response = await request("/api/status?refresh=1");
  if (session.configured) {
    assert.equal(response.status, 401);
    const refreshBody = await response.json();
    assert.equal(refreshBody.code, "AUTH_REQUIRED");
    assert.equal(refreshBody.loginUrl, "/api/admin/sso/login?return_to=%2F%3Frefresh%3D1");
  } else {
    assert.equal(response.status, 503);
  }

  // 5. 跨站写请求被拒绝
  response = await request("/api/admin/servers", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ name: "csrf", host: "xcon.top" }),
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "CROSS_SITE_REQUEST");

  // 6. 未知 API 返回 JSON 404
  response = await request("/api/does-not-exist");
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "NOT_FOUND");

  // 7. 公开 API v1：JSON、SVG 状态图、ETag 304 与 CORS
  response = await request("/api/v1/status/java/xcon.top");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("cache-control") || "", /^public, max-age=/);
  const apiEtag = response.headers.get("etag");
  assert.ok(apiEtag, "公开 JSON 应返回 ETag");
  const apiStatus = await response.json();
  assert.equal(apiStatus.ok, true);
  assert.equal(apiStatus.host, "xcon.top");
  assert.equal(typeof apiStatus.online, "boolean");
  assert.ok(apiStatus.images && apiStatus.images.card);

  response = await request("/api/v1/status/java/xcon.top", {
    headers: { "if-none-match": apiEtag },
  });
  assert.equal(response.status, 304);

  response = await request("/api/v1/card/java/xcon.top?theme=dark");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const cardEtag = response.headers.get("etag");
  assert.ok(cardEtag, "状态图应返回 ETag");
  const cardSvg = await response.text();
  assert.match(cardSvg, /^<svg /);
  assert.ok(cardSvg.includes("xcon.top"));

  response = await request("/api/v1/card/java/xcon.top?theme=dark", {
    headers: { "if-none-match": cardEtag },
  });
  assert.equal(response.status, 304);

  response = await request("/api/v1/status/java/https%3A%2F%2Fbad");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "INVALID_ADDRESS");

  response = await request("/api/v1/status/java/not-tracked.invalid");
  assert.equal(response.status, 404);
  assert.equal((await response.json()).code, "SERVER_NOT_TRACKED");

  // 在线人数历史：默认 24h，支持 1h/2h/4h
  response = await request("/api/v1/history/java/xcon.top");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") || "", /^public, max-age=60/);
  const history = await response.json();
  assert.equal(history.ok, true);
  assert.equal(history.range, "24h");
  assert.ok(Array.isArray(history.points));
  assert.ok(history.summary && typeof history.summary.samples === "number");
  for (const range of ["1h", "2h", "4h"]) {
    const res = await request(`/api/v1/history/java/xcon.top?range=${range}`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).range, range);
  }

  response = await request("/api/v1/chart/java/xcon.top?range=24h");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  const chartSvg = await response.text();
  assert.match(chartSvg, /^<svg /);
  assert.ok(chartSvg.includes("xcon.top"));

  // 卡片可切换成在线人数折线图
  response = await request("/api/v1/card/java/xcon.top?theme=dark&chart=1");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^image\/svg\+xml/);
  assert.ok((await response.text()).includes("在线人数"));

  console.log(`Smoke OK: ${BASE}`);
  console.log(
    `  在线 ${status.summary.online}/${status.summary.total} · 玩家 ${status.summary.playersOnline}/${status.summary.playersMax} · 平均延迟 ${
      status.summary.averageLatencyMs ?? "—"
    } ms`,
  );
  for (const server of status.servers) {
    const s = server.status;
    const state = !s ? "待检测" : s.online ? "在线" : "离线";
    const detail = s?.online
      ? `${s.versionName ?? "未知版本"} · ${s.playersOnline ?? "—"}/${s.playersMax ?? "—"} 人 · ${
          s.latencyMs ?? "—"
        } ms · ${s.source === "api" ? "API 回退" : "直连"}`
      : s?.error || "等待首次检测";
    console.log(`  [${state}] ${server.name} (${server.address}) — ${detail}`);
  }
  if (!session.configured) {
    console.log("  提示：管理登录尚未配置（本地开发请填写 .dev.vars）。");
  }
}

main().catch((error) => {
  console.error(`Smoke failed: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
});
