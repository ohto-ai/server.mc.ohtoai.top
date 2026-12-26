import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_MINECRAFT_PORT,
  isIpLiteral,
  lookupMinecraftSrv,
  resolveJavaTarget,
} from "../worker/lib/srv.ts";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("isIpLiteral 识别 IPv4 与 IPv6，不误判域名", () => {
  assert.equal(isIpLiteral("120.40.26.253"), true);
  assert.equal(isIpLiteral("2001:db8::1"), true);
  assert.equal(isIpLiteral("xcon.top"), false);
  assert.equal(isIpLiteral("123.example.com"), false);
});

test("显式端口直接连接，不查询 SRV", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({});
  };
  const resolved = await resolveJavaTarget("play.example.com", 25570, 1000, fetchImpl);
  assert.deepEqual(resolved, {
    connectHost: "play.example.com",
    connectPort: 25570,
    srv: false,
    handshakeHost: "play.example.com",
    handshakePort: 25570,
  });
  assert.equal(called, false);
});

test("IP 地址跳过 SRV，直接使用默认端口", async () => {
  let called = false;
  const fetchImpl: typeof fetch = async () => {
    called = true;
    return jsonResponse({});
  };
  const resolved = await resolveJavaTarget("120.40.26.253", null, 1000, fetchImpl);
  assert.deepEqual(resolved, {
    connectHost: "120.40.26.253",
    connectPort: DEFAULT_MINECRAFT_PORT,
    srv: false,
    handshakeHost: "120.40.26.253",
    handshakePort: DEFAULT_MINECRAFT_PORT,
  });
  assert.equal(called, false);
});

test("SRV 查询参数与最低优先级选择", async () => {
  let requestedUrl = "";
  let requestedHeaders: Headers | undefined;
  const fetchImpl: typeof fetch = async (input, init) => {
    requestedUrl = String(input);
    requestedHeaders = new Headers(init?.headers);
    return jsonResponse({
      Status: 0,
      Answer: [
        { name: "_minecraft._tcp.play.example.com", type: 33, data: "20 5 25566 backup.example.com." },
        { name: "_minecraft._tcp.play.example.com", type: 33, data: "5 1 25570 slow.example.com." },
        { name: "_minecraft._tcp.play.example.com", type: 33, data: "5 9 25571 fast.example.com." },
        { name: "_minecraft._tcp.play.example.com", type: 5, data: "alias.example.com." },
      ],
    });
  };

  const originalRandom = Math.random;
  try {
    Math.random = () => 0;
    const first = await lookupMinecraftSrv("play.example.com", 1000, fetchImpl);
    assert.deepEqual(first, { target: "slow.example.com", port: 25570 });

    Math.random = () => 0.99;
    const second = await lookupMinecraftSrv("play.example.com", 1000, fetchImpl);
    assert.deepEqual(second, { target: "fast.example.com", port: 25571 });
  } finally {
    Math.random = originalRandom;
  }

  assert.match(requestedUrl, /^https:\/\/cloudflare-dns\.com\/dns-query\?name=_minecraft\._tcp\.play\.example\.com&type=SRV$/);
  assert.equal(requestedHeaders?.get("accept"), "application/dns-json");
});

test("SRV 成功时连接目标为 SRV 记录，握手保留原始主机名与默认端口", async () => {
  const fetchImpl: typeof fetch = async () =>
    jsonResponse({ Answer: [{ type: 33, data: "0 0 25570 mc.example.com." }] });
  const resolved = await resolveJavaTarget("play.example.com", null, 1000, fetchImpl);
  assert.deepEqual(resolved, {
    connectHost: "mc.example.com",
    connectPort: 25570,
    srv: true,
    handshakeHost: "play.example.com",
    handshakePort: DEFAULT_MINECRAFT_PORT,
  });
});

test("SRV 无记录、非法记录或查询失败时回退默认端口", async () => {
  const noAnswer: typeof fetch = async () => jsonResponse({ Status: 0 });
  assert.equal(await lookupMinecraftSrv("example.com", 1000, noAnswer), null);

  const invalid: typeof fetch = async () =>
    jsonResponse({
      Answer: [
        { type: 33, data: "0 0 0 bad-port.example.com." },
        { type: 33, data: "0 0 70000 too-big.example.com." },
        { type: 33, data: "0 0 25565 ." },
        { type: 33, data: "0 0 25565 bad_host.example.com." },
        { type: 33, data: "not enough" },
        { type: 1, data: "1.2.3.4" },
        null,
      ],
    });
  assert.equal(await lookupMinecraftSrv("example.com", 1000, invalid), null);

  const failing: typeof fetch = async () => {
    throw new Error("network down");
  };
  const resolved = await resolveJavaTarget("play.example.com", null, 1000, failing);
  assert.deepEqual(resolved, {
    connectHost: "play.example.com",
    connectPort: DEFAULT_MINECRAFT_PORT,
    srv: false,
    handshakeHost: "play.example.com",
    handshakePort: DEFAULT_MINECRAFT_PORT,
  });

  const httpError: typeof fetch = async () => jsonResponse({}, 500);
  assert.equal(await lookupMinecraftSrv("example.com", 1000, httpError), null);
});
