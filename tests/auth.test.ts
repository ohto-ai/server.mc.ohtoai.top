import assert from "node:assert/strict";
import { test } from "node:test";
import {
  randomToken,
  sha256Hex,
  signPayload,
  timingSafeEqual,
  verifySignedPayload,
} from "../worker/lib/crypto.ts";
import { isCrossSiteMutation, isSecureRequest } from "../worker/lib/http.ts";
import { adminPermission, hasSsoPermission } from "../worker/lib/sso.ts";

test("签名载荷可验证，篡改或过期后失效", async () => {
  const secret = "a-very-long-test-secret-0123456789";
  const payload = { v: 1, sub: "sso", exp: Date.now() + 60_000, email: "a@example.com" };
  const token = await signPayload(payload, secret);
  assert.deepEqual(await verifySignedPayload(token, secret), payload);
  assert.equal(await verifySignedPayload(token, "another-secret-0123456789"), null);
  assert.equal(await verifySignedPayload(`${token}x`, secret), null);
  assert.equal(await verifySignedPayload("garbage", secret), null);

  const expired = await signPayload({ ...payload, exp: Date.now() - 1 }, secret);
  assert.equal(await verifySignedPayload(expired, secret), null);
});

test("随机 token 与 SHA-256 输出稳定", async () => {
  const a = randomToken(32);
  const b = randomToken(32);
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.match(await sha256Hex("admin@example.com"), /^[0-9a-f]{64}$/);
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
});

test("SSO 权限匹配支持通配符", () => {
  assert.equal(hasSsoPermission({ permissions: ["server:admin:access"] }, "server:admin:access"), true);
  assert.equal(hasSsoPermission({ permissions: ["server:*"] }, "server:admin:access"), true);
  assert.equal(hasSsoPermission({ permissions: ["*"] }, "server:admin:access"), true);
  assert.equal(hasSsoPermission({ permissions: ["server:admin:read"] }, "server:admin:access"), false);
  assert.equal(hasSsoPermission({ permissions: [] }, "server:admin:access"), false);
  assert.equal(hasSsoPermission(null, "server:admin:access"), false);
  assert.equal(adminPermission({ SSO_CLIENT_ID: "server" }), "server:admin:access");
});

test("跨站写请求会被拒绝，同源与只读请求放行", () => {
  const request = (method: string, origin?: string, site?: string) => {
    const headers = new Headers();
    if (origin) headers.set("origin", origin);
    if (site) headers.set("sec-fetch-site", site);
    return new Request("https://server.mc.ohtoai.top/api/admin/servers", { method, headers });
  };

  assert.equal(isCrossSiteMutation(request("GET", "https://evil.example"), {}), false);
  assert.equal(isCrossSiteMutation(request("POST", "https://server.mc.ohtoai.top"), {}), false);
  assert.equal(isCrossSiteMutation(request("POST", "https://evil.example"), {}), true);
  assert.equal(isCrossSiteMutation(request("POST", undefined, "cross-site"), {}), true);
  assert.equal(isCrossSiteMutation(request("POST", undefined, "same-origin"), {}), false);
  assert.equal(isCrossSiteMutation(request("DELETE", undefined), {}), false);
  assert.equal(isCrossSiteMutation(request("POST", "not a url"), {}), true);

  // 本地 wrangler dev：请求 URL 被重写为自定义域名时允许 loopback 来源。
  const local = request("POST", "http://127.0.0.1:8788");
  assert.equal(isCrossSiteMutation(local, {}), true);
  assert.equal(isCrossSiteMutation(local, { DEV_MODE: "true" }), false);
});

test("Cookie Secure 判定兼容本地 wrangler dev", () => {
  const localRequest = new Request("https://server.mc.ohtoai.top/api/admin/sso/callback", {
    headers: { host: "127.0.0.1:8788" },
  });
  assert.equal(isSecureRequest(localRequest), false);

  const edgeRequest = new Request("https://server.mc.ohtoai.top/api/admin/sso/callback", {
    headers: { host: "server.mc.ohtoai.top", "cf-ray": "abc-HKG" },
  });
  assert.equal(isSecureRequest(edgeRequest), true);
});
