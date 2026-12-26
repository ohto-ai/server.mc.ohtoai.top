import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMcSrvStatResponse } from "../worker/lib/mcsrvstat.ts";
import { motdToPlainText } from "../worker/lib/motd.ts";

const PNG_DATA_URI = `data:image/png;base64,${Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]).toString("base64")}`;

test("解析 xcon.top 形态的 mcsrvstat v3 响应", () => {
  const parsed = parseMcSrvStatResponse(
    {
      online: true,
      ip: "120.40.26.253",
      port: 25565,
      hostname: "xcon.top",
      version: "1.7.2-26.3",
      protocol: { version: 777, name: "26.3" },
      players: { online: 2, max: 100 },
      motd: {
        raw: [
          "\u00a7r\u00a79Xcon\u00a7r\u00a7c\u00a7l我的世界服务器\u00a7r",
          "\u00a7r\u00a7o\u00a7c\u00a7o备\u00a7r\u00a7#F75D55\u00a7o用\u00a7r\u00a7a0\u00a7r",
        ],
        clean: ["Xcon我的世界服务器", "备用0"],
      },
      debug: { cachehit: false },
    },
    1_700_000_000_000,
  );

  assert.equal(parsed.online, true);
  assert.equal(parsed.source, "api");
  assert.equal(parsed.latencyMs, null);
  assert.equal(parsed.error, null);
  assert.equal(parsed.checkedAt, 1_700_000_000_000);
  assert.equal(parsed.versionName, "1.7.2-26.3");
  assert.equal(parsed.protocolVersion, 777);
  assert.equal(parsed.playersOnline, 2);
  assert.equal(parsed.playersMax, 100);
  assert.equal(motdToPlainText(parsed.motd), "Xcon我的世界服务器\n备用0");
  const bei = parsed.motd.find((segment) => segment.text === "备");
  assert.equal(bei?.color, "#ff5555");
  assert.equal(bei?.italic, true);
  const yong = parsed.motd.find((segment) => segment.text === "用");
  assert.equal(yong?.color, "#f75d55");
  const zero = parsed.motd.find((segment) => segment.text === "0");
  assert.equal(zero?.color, "#55ff55");
  assert.equal(parsed.favicon, null);
});

test("兼容 version 对象、protocol 数字与 players.list", () => {
  const parsed = parseMcSrvStatResponse({
    online: true,
    version: { name: "Paper 1.21.4", protocol: 769 },
    protocol: 769,
    players: {
      online: 3,
      max: 20,
      list: [
        { name: "Steve", uuid: "11111111-1111-1111-1111-111111111111" },
        { name: "Alex" },
        { name: "" },
        "not-an-object",
      ],
    },
    motd: { raw: ["\u00a7aHello", "\u00a7lWorld"] },
    icon: PNG_DATA_URI,
  });

  assert.equal(parsed.versionName, "Paper 1.21.4");
  assert.equal(parsed.protocolVersion, 769);
  assert.equal(parsed.playersOnline, 3);
  assert.equal(parsed.playersMax, 20);
  assert.deepEqual(parsed.playersSample, [
    { name: "Steve", id: "11111111-1111-1111-1111-111111111111" },
    { name: "Alex", id: null },
  ]);
  assert.equal(motdToPlainText(parsed.motd), "Hello\nWorld");
  assert.equal(parsed.favicon, PNG_DATA_URI);
});

test("motd 只有 clean 或字符串时也能解析", () => {
  const withClean = parseMcSrvStatResponse({
    online: true,
    motd: { clean: ["Line 1", "Line 2"] },
  });
  assert.equal(motdToPlainText(withClean.motd), "Line 1\nLine 2");

  const withString = parseMcSrvStatResponse({ online: true, motd: "\u00a7bCyan" });
  assert.deepEqual(withString.motd, [{ text: "Cyan", color: "#55ffff" }]);
});

test("离线与畸形响应", () => {
  const offline = parseMcSrvStatResponse({ online: false, debug: { errors: ["x"] } }, 123);
  assert.equal(offline.online, false);
  assert.equal(offline.source, "api");
  assert.equal(offline.checkedAt, 123);
  assert.ok(offline.error);

  const malformed = parseMcSrvStatResponse(null, 456);
  assert.equal(malformed.online, false);
  assert.equal(malformed.checkedAt, 456);

  const onlineNoData = parseMcSrvStatResponse({ online: true, version: 42, players: [] });
  assert.equal(onlineNoData.online, true);
  assert.equal(onlineNoData.versionName, null);
  assert.equal(onlineNoData.protocolVersion, null);
  assert.equal(onlineNoData.playersOnline, null);
  assert.equal(onlineNoData.playersMax, null);
  assert.deepEqual(onlineNoData.motd, []);
});
