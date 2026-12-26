import assert from "node:assert/strict";
import { test } from "node:test";
import { motdToPlainText, normalizeMotd } from "../worker/lib/motd.ts";

test("传统 § 颜色与格式代码", () => {
  const segments = normalizeMotd("\u00a7aHello \u00a7lWorld\u00a7r!");
  assert.deepEqual(segments, [
    { text: "Hello ", color: "#55ff55" },
    { text: "World", color: "#55ff55", bold: true },
    { text: "!" },
  ]);
  assert.equal(motdToPlainText(segments), "Hello World!");
});

test("颜色代码按 Java 版规则重置格式", () => {
  const segments = normalizeMotd("\u00a7lBold\u00a7cRed");
  assert.deepEqual(segments, [
    { text: "Bold", bold: true },
    { text: "Red", color: "#ff5555" },
  ]);
});

test("支持 §#RRGGBB 与 Bungee 风格十六进制颜色", () => {
  const modern = normalizeMotd("\u00a7#F75D55\u00a7o备\u00a7r\u00a7x\u00a7f\u00a70\u00a7f\u00a7f\u00a70\u00a70用");
  assert.deepEqual(modern, [
    { text: "备", color: "#f75d55", italic: true },
    { text: "用", color: "#f0ff00" },
  ]);
});

test("未知或末尾孤立的格式字符不会抛错", () => {
  const segments = normalizeMotd("Hi \u00a7zthere\u00a7");
  assert.equal(motdToPlainText(segments), "Hi there");
});

test("JSON Chat Component：继承与覆盖样式", () => {
  const description = {
    text: "Xcon",
    color: "blue",
    extra: [
      { text: "我的世界服务器", color: "red", bold: true },
      "\n",
      {
        text: "",
        italic: true,
        underlined: true,
        extra: [{ text: "备", color: "#F75D55" }, { text: "用", color: "green" }],
      },
    ],
  };
  const segments = normalizeMotd(description);
  assert.equal(motdToPlainText(segments), "Xcon我的世界服务器\n备用");
  assert.deepEqual(segments[0], { text: "Xcon", color: "#5555ff" });
  assert.deepEqual(segments[1], { text: "我的世界服务器", color: "#ff5555", bold: true });
  const newline = segments.find((segment) => segment.text === "\n");
  assert.ok(newline);
  const bei = segments.find((segment) => segment.text === "备");
  assert.deepEqual(bei, { text: "备", color: "#f75d55", italic: true, underlined: true });
  const yong = segments.find((segment) => segment.text === "用");
  assert.equal(yong?.color, "#55ff55");
  assert.equal(yong?.italic, true);
});

test("数组、嵌套 extra 与字符串中的 § 代码", () => {
  const segments = normalizeMotd([
    { text: "\u00a7aGreen " },
    { text: "Gold", color: "gold", extra: [{ text: " Bold", bold: true }] },
  ]);
  assert.deepEqual(segments, [
    { text: "Green ", color: "#55ff55" },
    { text: "Gold", color: "#ffaa00" },
    { text: " Bold", color: "#ffaa00", bold: true },
  ]);
});

test("裁剪首尾空白但保留中间换行与缩进", () => {
  const segments = normalizeMotd("  \u00a7aLine 1\n  Line 2  ");
  assert.equal(motdToPlainText(segments), "Line 1\n  Line 2");
});

test("超长 MOTD 会被截断，且总量受控", () => {
  const segments = normalizeMotd("\u00a7a" + "x".repeat(5000));
  assert.equal(motdToPlainText(segments).length, 600);
  const many = normalizeMotd(
    Array.from({ length: 500 }, (_, index) => ({ text: `t${index}`, color: index % 2 ? "red" : "blue" })),
  );
  assert.ok(many.length <= 120);
});

test("控制字符被移除，HTML 仅作为文本保留", () => {
  const segments = normalizeMotd("<script>alert(1)</script>\u0000\u0007\u001b[31m");
  const text = motdToPlainText(segments);
  assert.equal(text, "<script>alert(1)</script>[31m");
  assert.deepEqual(normalizeMotd(null), []);
  assert.deepEqual(normalizeMotd(undefined), []);
  assert.deepEqual(normalizeMotd({ text: "" }), []);
});
