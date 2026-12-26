import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_PACKET_BYTES,
  ProtocolError,
  buildHandshakePacket,
  buildPingPacket,
  buildStatusRequestPacket,
  concatBytes,
  decodeVarInt,
  encodeString,
  encodeVarInt,
  normalizeFavicon,
  normalizeStatusJson,
  parsePongData,
  parseStatusData,
  tryExtractPacket,
} from "../worker/lib/protocol.ts";

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const PNG_DATA_URI = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`;

test("VarInt 编码与解码往返", () => {
  for (const value of [0, 1, 127, 128, 255, 300, 25565, 765, 2_147_483_647]) {
    const encoded = encodeVarInt(value);
    const decoded = decodeVarInt(encoded);
    assert.deepEqual(decoded, { value, next: encoded.length });
  }
});

test("VarInt 边界：不完整返回 null，超过 5 字节抛错", () => {
  assert.equal(decodeVarInt(Uint8Array.of(0x80)), null);
  assert.equal(decodeVarInt(Uint8Array.of(0x80, 0x80, 0x80), 0), null);
  assert.throws(
    () => decodeVarInt(Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x01)),
    ProtocolError,
  );
  assert.deepEqual(decodeVarInt(Uint8Array.of(0x00, 0xfd, 0x05), 1), { value: 765, next: 3 });
});

test("Handshake 包与 status request 包字节正确", () => {
  const handshake = buildHandshakePacket("localhost", 25565, 765);
  const expectedPayload = concatBytes(
    Uint8Array.of(0x00),
    encodeVarInt(765),
    encodeString("localhost"),
    Uint8Array.of(0x63, 0xdd),
    Uint8Array.of(0x01),
  );
  const expected = concatBytes(encodeVarInt(expectedPayload.length), expectedPayload);
  assert.deepEqual(handshake, expected);
  assert.deepEqual([...handshake.slice(0, 5)], [0x10, 0x00, 0xfd, 0x05, 0x09]);
  assert.deepEqual([...buildStatusRequestPacket()], [0x01, 0x00]);
});

test("Ping / Pong 包编码与解析", () => {
  const timestamp = 1_766_000_000_123n;
  const packet = buildPingPacket(timestamp);
  assert.equal(packet[0], 0x09);
  assert.equal(packet[1], 0x01);
  assert.equal(parsePongData(packet.subarray(2)), timestamp);
  assert.throws(() => parsePongData(Uint8Array.of(1, 2, 3)), ProtocolError);
});

test("从粘包缓冲区依次提取数据包", () => {
  const first = concatBytes(encodeVarInt(3), Uint8Array.of(0x00, 0xaa, 0xbb));
  const second = concatBytes(encodeVarInt(2), Uint8Array.of(0x01, 0xcc));
  const buffer = concatBytes(first, second);

  const packet1 = tryExtractPacket(buffer);
  assert.ok(packet1);
  assert.equal(packet1.id, 0);
  assert.deepEqual([...packet1.data], [0xaa, 0xbb]);
  assert.deepEqual(packet1.rest, second);

  const packet2 = tryExtractPacket(packet1.rest);
  assert.ok(packet2);
  assert.equal(packet2.id, 1);
  assert.deepEqual([...packet2.data], [0xcc]);
  assert.equal(packet2.rest.length, 0);
});

test("不完整数据包返回 null，异常长度抛错", () => {
  assert.equal(tryExtractPacket(Uint8Array.of()), null);
  assert.equal(tryExtractPacket(Uint8Array.of(0x05, 0x00, 0x01)), null);
  assert.equal(tryExtractPacket(Uint8Array.of(0x80)), null);
  assert.throws(() => tryExtractPacket(Uint8Array.of(0x00)), ProtocolError);
  assert.throws(
    () => tryExtractPacket(concatBytes(encodeVarInt(MAX_PACKET_BYTES + 1), Uint8Array.of(0))),
    ProtocolError,
  );
});

test("解析 status 响应 JSON 并限制字段", () => {
  const json = JSON.stringify({
    version: { name: "Paper 1.21.4", protocol: 769 },
    players: {
      online: 12,
      max: 100,
      sample: [
        { name: "Steve", id: "11111111-1111-1111-1111-111111111111" },
        { name: "\u0000Bad", id: 123 },
        "Alex",
      ],
    },
    description: { text: "Hello ", extra: [{ text: "World", color: "gold", bold: true }] },
    favicon: PNG_DATA_URI,
    extraIgnored: "x".repeat(10000),
  });
  const parsed = parseStatusData(encodeString(json));

  assert.equal(parsed.versionName, "Paper 1.21.4");
  assert.equal(parsed.protocolVersion, 769);
  assert.equal(parsed.playersOnline, 12);
  assert.equal(parsed.playersMax, 100);
  assert.equal(parsed.playersSample.length, 3);
  assert.equal(parsed.playersSample[0].name, "Steve");
  assert.equal(parsed.playersSample[1].id, null);
  assert.equal(parsed.playersSample[2].name, "Alex");
  assert.equal(parsed.motd.map((segment) => segment.text).join(""), "Hello World");
  assert.equal(parsed.motd.at(-1)?.color, "#ffaa00");
  assert.equal(parsed.motd.at(-1)?.bold, true);
  assert.equal(parsed.favicon, PNG_DATA_URI);
});

test("status 响应非法数据会抛错", () => {
  assert.throws(() => parseStatusData(encodeString("not json")), ProtocolError);
  assert.throws(() => parseStatusData(encodeString("[]")), ProtocolError);
  assert.throws(() => parseStatusData(encodeString('{"a":1}').subarray(0, 3)), ProtocolError);
});

test("favicon 只接受真正的 PNG data URI", () => {
  assert.equal(normalizeFavicon(PNG_DATA_URI), PNG_DATA_URI);
  assert.equal(normalizeFavicon(PNG_DATA_URI.replace("data:image/png", "DATA:IMAGE/PNG")), PNG_DATA_URI);
  assert.equal(normalizeFavicon("https://example.com/icon.png"), null);
  assert.equal(normalizeFavicon("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(
    normalizeFavicon(`data:image/png;base64,${Buffer.from("not a png").toString("base64")}`),
    null,
  );
  assert.equal(normalizeFavicon(null), null);
});

test("normalizeStatusJson 对畸形字段返回空值", () => {
  const parsed = normalizeStatusJson({
    version: { name: "x".repeat(500), protocol: -5 },
    players: { online: "3", max: "not-a-number", sample: "bad" },
    description: 42,
    favicon: 12,
  });
  assert.equal(parsed.versionName?.length, 80);
  assert.equal(parsed.protocolVersion, 0);
  assert.equal(parsed.playersOnline, 3);
  assert.equal(parsed.playersMax, null);
  assert.deepEqual(parsed.playersSample, []);
  assert.deepEqual(parsed.motd, []);
  assert.equal(parsed.favicon, null);
});
