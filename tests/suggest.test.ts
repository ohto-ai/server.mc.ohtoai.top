import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestServerName } from "../worker/lib/suggest.ts";

test("从 MOTD 第一行提取建议名称", () => {
  assert.equal(
    suggestServerName("Xcon我的世界服务器\n备用IP: frp-web.com:18420", "xcon.top"),
    "Xcon我的世界服务器",
  );
});

test("MOTD 带 | 时取第一段，空行会被跳过", () => {
  assert.equal(
    suggestServerName("\n\nTianxia | MultiPaper Core R1 | 1.21.11", "119.114.103.202"),
    "Tianxia",
  );
});

test("MOTD 为空时回退到地址", () => {
  assert.equal(suggestServerName("", "xcon.top"), "xcon.top");
  assert.equal(suggestServerName(null, "xcon.top:25570"), "xcon.top:25570");
  assert.equal(suggestServerName("   \n  ", "xcon.top"), "xcon.top");
});

test("过长的名称按字符截断并加省略号", () => {
  const suggestion = suggestServerName("非".repeat(40) + "\n第二行", "xcon.top");
  assert.equal(Array.from(suggestion).length, 28);
  assert.ok(suggestion.endsWith("…"));
});
