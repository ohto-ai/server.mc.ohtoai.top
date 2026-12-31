import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CARD_RENDER_VERSION,
  renderCardSvg,
  type CardData,
  type CardOptions,
} from "../worker/lib/card.ts";

const PNG_DATA_URI = `data:image/png;base64,${Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]).toString("base64")}`;

function makeData(overrides: Partial<CardData> = {}): CardData {
  return {
    online: true,
    title: "Xcon 服务器",
    address: "xcon.top",
    versionName: "Velocity 1.7.2-26.3",
    protocolVersion: 765,
    playersOnline: 2,
    playersMax: 100,
    playersSample: [{ name: "Steve", id: null }, { name: "Alex", id: null }],
    motd: [
      { text: "Xcon", color: "#5555ff" },
      { text: "我的世界服务器", color: "#ff5555", bold: true },
      { text: "\n" },
      { text: "备用IP: frp-web.com:18420", color: "#f75d55", italic: true, underlined: true },
    ],
    latencyMs: 252,
    source: "socket",
    checkedAt: Date.UTC(2026, 11, 26, 13, 45, 0),
    favicon: PNG_DATA_URI,
    error: null,
    tracked: true,
    history: [
      { t: 1, ok: true, ms: 200, players: 3 },
      { t: 2, ok: false, ms: null, players: 0 },
      { t: 3, ok: true, ms: 210, players: 5 },
    ],
    uptime: 0.667,
    ...overrides,
  };
}

const CARD_DARK: CardOptions = {
  theme: "dark",
  layout: "card",
  showHistory: true,
  showIcon: true,
};

test("card 布局输出 720×420 SVG，包含主页卡片元素", () => {
  const svg = renderCardSvg(makeData(), CARD_DARK);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="720" height="420"/);
  assert.match(CARD_RENDER_VERSION, /^[1-9]\d*$/);
  assert.ok(svg.includes("Xcon 服务器"));
  assert.ok(svg.includes("xcon.top"));
  assert.ok(svg.includes("Velocity 1.7.2-26.3"));
  assert.ok(svg.includes("2 / 100"));
  assert.ok(svg.includes("252 ms"));
  assert.ok(svg.includes("在线率 67%"));
  assert.ok(svg.includes("检测于"));
  assert.ok(svg.includes("server.mc.ohtoai.top · 直连检测"));
  assert.ok(svg.includes(`<image href="${PNG_DATA_URI}"`));
  assert.ok(!svg.includes("rx="), "状态图应保持直角，不应出现 rx");
});

test("MOTD 颜色、粗体、斜体、下划线与换行被正确渲染并转义", () => {
  const svg = renderCardSvg(
    makeData({
      title: '<script>alert("x")</script>',
      motd: [
        { text: "<b>Hello</b> & 'world'", color: "#55ff55", bold: true },
        { text: "\n第二行", color: "#ff5555", italic: true, underlined: true, strikethrough: true },
      ],
    }),
    CARD_DARK,
  );
  assert.ok(!svg.includes("<script>"), "标题必须 XML 转义");
  assert.ok(svg.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(svg.includes("&lt;b&gt;Hello&lt;/b&gt; &amp; &apos;world&apos;"));
  assert.ok(svg.includes('fill="#55ff55"'));
  assert.ok(svg.includes('font-weight="700"'));
  assert.ok(svg.includes('fill="#ff5555"'));
  assert.ok(svg.includes('font-style="italic"'));
  assert.ok(svg.includes('text-decoration="underline line-through"'));
  // 换行后的第二行生成单独的 <text> 行
  const lineCount = (svg.match(/<text [^>]*xml:space="preserve"/g) || []).length;
  assert.equal(lineCount, 2, `两行 MOTD 应生成两个 <text>，实际 ${lineCount}`);
});

test("离线状态显示离线徽标、错误原因与占位数据", () => {
  const svg = renderCardSvg(
    makeData({
      online: false,
      playersOnline: null,
      playersMax: null,
      playersSample: [],
      versionName: null,
      protocolVersion: null,
      latencyMs: null,
      favicon: null,
      motd: [],
      error: "连接超时",
      history: [{ t: 1, ok: false, ms: null }],
      uptime: 0,
      source: "api",
    }),
    CARD_DARK,
  );
  assert.ok(svg.includes("离线"));
  assert.ok(svg.includes("连接超时"));
  assert.ok(svg.includes("API 回退"));
  assert.ok(svg.includes("#ff8181"));
  assert.ok(svg.includes("在线率 0%"));
  assert.ok(!svg.includes("<image "), "没有 favicon 时使用默认方块图标");
});

test("chart=1 时用在线人数折线图替换心跳条", () => {
  const svg = renderCardSvg(makeData(), { ...CARD_DARK, chart: true, rangeText: "最近 1 小时" });
  assert.ok(svg.includes("在线人数 · 最近 1 小时"));
  assert.ok(svg.includes("在线率 67%"));
  assert.ok(svg.includes('stroke="#63d471"'), "折线使用强调色");
  assert.ok(svg.includes('fill-opacity="0.14"'), "折线下方有面积填充");
  assert.ok(!svg.includes("近期状态"), "不再显示心跳条标题");
  assert.ok(!svg.includes("height=\"22\""), "不再绘制心跳条");
  // 无 JS 悬停提示：CSS 提示框 + 命中区
  assert.match(svg, /<style>[\s\S]*\.hit:hover \.tip \{ opacity: 1; \}[\s\S]*<\/style>/);
  assert.match(svg, /<g class="chart-hits">/);
  assert.ok((svg.match(/<g class="hit">/g) || []).length >= 1);
  assert.ok((svg.match(/<g class="tip"/g) || []).length >= 1);
  assert.match(svg, /<g class="tip"[^>]*><rect[^>]*\/><text[^>]*>[^<]*人[^<]*<\/text><\/g>/);

  // 关闭时仍是心跳条
  const bars = renderCardSvg(makeData(), { ...CARD_DARK, chart: false });
  assert.ok(bars.includes("近期状态"));
  assert.ok(bars.includes("height=\"22\""));
});

test("chart 与 history 参数互不影响", () => {
  // history=0（showHistory=false）但 chart=1 仍应画折线图
  const svg = renderCardSvg(makeData(), {
    ...CARD_DARK,
    showHistory: false,
    chart: true,
  });
  assert.ok(svg.includes("在线人数"));
  assert.ok(!svg.includes("近期状态"));

  // chart=0 且 history=0 时不画历史区域
  const none = renderCardSvg(makeData(), { ...CARD_DARK, showHistory: false, chart: false });
  assert.ok(!none.includes("在线人数"));
  assert.ok(!none.includes("近期状态"));
});

test("compact 布局也能叠加人数折线图", () => {
  const svg = renderCardSvg(makeData(), { ...CARD_DARK, layout: "compact", chart: true, rangeText: "最近 4 小时" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="640" height="252"/);
  assert.ok(svg.includes("在线人数 · 最近 4 小时"));
  assert.ok(svg.includes('stroke="#63d471"'));
  assert.ok(svg.includes("在线率 67%"));
  assert.match(svg, /<g class="chart-hits">/);
  assert.ok((svg.match(/<g class="tip"/g) || []).length >= 1);

  const plain = renderCardSvg(makeData(), { ...CARD_DARK, layout: "compact", chart: false });
  assert.match(plain, /width="640" height="180"/);
  assert.ok(!plain.includes("在线人数"));
});

test("chart=1 但没有人数数据时显示占位文字", () => {
  const svg = renderCardSvg(
    makeData({ history: [{ t: 1, ok: true, ms: 200, players: null }] }),
    { ...CARD_DARK, chart: true },
  );
  assert.ok(svg.includes("暂无在线人数数据"));
});

test("compact 布局输出 640×180 SVG，包含玩家 / 版本 / 延迟", () => {
  const svg = renderCardSvg(makeData(), { ...CARD_DARK, layout: "compact" });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="640" height="180"/);
  assert.ok(svg.includes("2 / 100"));
  assert.ok(svg.includes("Velocity 1.7.2-26.3"));
  assert.ok(svg.includes("252 ms"));
  assert.ok(svg.includes("在线"));
  assert.ok(svg.includes("server.mc.ohtoai.top · 直连检测"));
  assert.ok(!svg.includes("近期状态"), "compact 不绘制心跳条");
});

test("浅色主题与关闭图标 / 历史参数生效", () => {
  const light = renderCardSvg(makeData(), {
    theme: "light",
    layout: "card",
    showHistory: false,
    showIcon: false,
  });
  assert.ok(light.includes("stop-color=\"#ffffff\""));
  assert.ok(!light.includes("<image "), "showIcon=false 时不嵌入服务器图标");
  assert.ok(!light.includes("近期状态"), "showHistory=false 时不绘制心跳条");
});

test("超长标题与地址会被截断，MOTD 最多三行并加省略号", () => {
  const svg = renderCardSvg(
    makeData({
      title: "这是一个非常非常非常非常非常非常非常非常非常非常长的服务器标题",
      address: "a".repeat(120) + ".example.com",
      motd: [{ text: Array.from({ length: 500 }, (_, i) => (i % 2 ? "字" : "a")).join("") }],
    }),
    CARD_DARK,
  );
  assert.ok(svg.includes("…"));
  const motdLines = (svg.match(/<text [^>]*xml:space="preserve"/g) || []).length;
  assert.ok(motdLines <= 3, `MOTD 不应超过 3 行，实际 ${motdLines}`);
});
