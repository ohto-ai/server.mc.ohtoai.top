import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../worker/lib/http.ts";
import {
  formatAddress,
  parseHostAndPort,
  parseServerId,
  parseServerInput,
} from "../worker/lib/validation.ts";

test("解析合法的服务器输入并补全默认值", () => {
  const input = parseServerInput({
    name: "  Xcon 服务器 ",
    host: "XCON.top.",
    port: "",
    note: " 生存服 ",
  });
  assert.deepEqual(input, {
    name: "Xcon 服务器",
    host: "xcon.top",
    port: null,
    note: "生存服",
    visible: true,
    sortOrder: 0,
  });
});

test("允许直接把 主机:端口 粘贴到地址框", () => {
  assert.deepEqual(parseHostAndPort("play.example.com:25570", null), {
    host: "play.example.com",
    port: 25570,
  });
  assert.deepEqual(parseHostAndPort("[2001:db8::1]:25570", ""), {
    host: "2001:db8::1",
    port: 25570,
  });
  assert.deepEqual(parseHostAndPort("2001:db8::1", null), {
    host: "2001:db8::1",
    port: null,
  });
  assert.deepEqual(parseHostAndPort("120.40.26.253", 25565), {
    host: "120.40.26.253",
    port: 25565,
  });
});

test("地址与端口重复、越界或格式错误会被拒绝", () => {
  assert.throws(() => parseHostAndPort("xcon.top:25565", 25565), ApiError);
  assert.throws(() => parseHostAndPort("xcon.top", 70000), ApiError);
  assert.throws(() => parseHostAndPort("xcon.top", 0), ApiError);
  assert.throws(() => parseHostAndPort("xcon.top", "abc"), ApiError);
  assert.throws(() => parseHostAndPort("xcon.top:abc", null), ApiError);
  assert.deepEqual(parseHostAndPort("xcon.top:", null), { host: "xcon.top", port: null });
  assert.throws(() => parseHostAndPort("https://xcon.top", null), ApiError);
  assert.throws(() => parseHostAndPort("xcon.top/play", null), ApiError);
  assert.throws(() => parseHostAndPort("bad_host.top", null), ApiError);
  assert.throws(() => parseHostAndPort("999.1.1.1", null), ApiError);
  assert.throws(() => parseHostAndPort("-bad.top", null), ApiError);
  assert.throws(() => parseHostAndPort("a".repeat(64) + ".top", null), ApiError);
  assert.throws(() => parseHostAndPort("", null), ApiError);
});

test("名称、备注、排序与公开展示字段校验", () => {
  assert.throws(() => parseServerInput({ name: "", host: "xcon.top" }), ApiError);
  assert.throws(() => parseServerInput({ name: "x".repeat(61), host: "xcon.top" }), ApiError);
  assert.throws(() => parseServerInput({ name: "bad\nname", host: "xcon.top" }), ApiError);
  assert.throws(
    () => parseServerInput({ name: "ok", host: "xcon.top", note: "x".repeat(201) }),
    ApiError,
  );
  assert.throws(
    () => parseServerInput({ name: "ok", host: "xcon.top", note: "line1\nline2" }),
    ApiError,
  );
  assert.throws(
    () => parseServerInput({ name: "ok", host: "xcon.top", sortOrder: 1.5 }),
    ApiError,
  );
  assert.throws(
    () => parseServerInput({ name: "ok", host: "xcon.top", sortOrder: 10000 }),
    ApiError,
  );
  assert.throws(
    () => parseServerInput({ name: "ok", host: "xcon.top", visible: "yes" }),
    ApiError,
  );
  const input = parseServerInput({
    name: "ok",
    host: "xcon.top",
    sortOrder: -3,
    visible: false,
  });
  assert.equal(input.sortOrder, -3);
  assert.equal(input.visible, false);

  // 后台允许名称留空（由前端预览或后端回退到地址生成）。
  assert.equal(parseServerInput({ name: "", host: "xcon.top" }, { allowEmptyName: true }).name, "");
  assert.equal(parseServerInput({ host: "xcon.top" }, { allowEmptyName: true }).name, "");
});

test("展示地址：默认端口或 SRV 模式不显示端口", () => {
  assert.equal(formatAddress("xcon.top", null), "xcon.top");
  assert.equal(formatAddress("xcon.top", 25565), "xcon.top");
  assert.equal(formatAddress("xcon.top", 25570), "xcon.top:25570");
  assert.equal(formatAddress("2001:db8::1", 25570), "[2001:db8::1]:25570");
  assert.equal(formatAddress("2001:db8::1", null), "2001:db8::1");
});

test("服务器 ID 解析只接受正整数", () => {
  assert.equal(parseServerId("12"), 12);
  for (const bad of ["0", "-1", "abc", "1.5", "", undefined]) {
    assert.throws(() => parseServerId(bad), ApiError);
  }
});
