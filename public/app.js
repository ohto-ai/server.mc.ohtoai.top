const RELATIVE_TIME_TICK_MS = 15_000;
const HISTORY_BARS = 48;
const MAX_SAMPLE_CHIPS = 8;
const SVG_NS = "http://www.w3.org/2000/svg";
const CHART_CACHE_MS = 90_000;
const chartCache = new Map();
const CHART_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const NUMBER_FORMAT = new Intl.NumberFormat("zh-CN");
const DATE_TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const FULL_DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const SKELETON_CARD_HTML = `
  <div class="skeleton-head">
    <div class="skeleton skeleton-avatar"></div>
    <div class="skeleton-lines">
      <div class="skeleton skeleton-line is-medium"></div>
      <div class="skeleton skeleton-line is-short"></div>
    </div>
  </div>
  <div class="skeleton skeleton-box"></div>
  <div class="skeleton-stats">
    <div class="skeleton skeleton-stat"></div>
    <div class="skeleton skeleton-stat"></div>
    <div class="skeleton skeleton-stat"></div>
  </div>
  <div class="skeleton skeleton-foot"></div>
`;

const state = {
  data: null,
  error: null,
  inFlight: null,
  loading: false,
  loadingForce: false,
  auth: "checking",
  authEmail: "",
};

const dom = {
  refreshButton: document.getElementById("refresh-button"),
  refreshLabel: document.getElementById("refresh-label"),
  retryButton: document.getElementById("retry-button"),
  grid: document.getElementById("server-grid"),
  emptyState: document.getElementById("empty-state"),
  errorState: document.getElementById("error-state"),
  errorMessage: document.getElementById("error-message"),
  lastUpdated: document.getElementById("last-updated"),
  template: document.getElementById("server-card-template"),
  toastRegion: document.getElementById("toast-region"),
  summaryOnline: document.getElementById("summary-online"),
  summaryOnlineTotal: document.getElementById("summary-online-total"),
  summaryOnlineSub: document.getElementById("summary-online-sub"),
  summaryPlayers: document.getElementById("summary-players"),
  summaryPlayersSub: document.getElementById("summary-players-sub"),
  summaryLatency: document.getElementById("summary-latency"),
  summaryLatencyUnit: document.getElementById("summary-latency-unit"),
  summaryLatencySub: document.getElementById("summary-latency-sub"),
  summaryChecked: document.getElementById("summary-checked"),
  summaryCheckedSub: document.getElementById("summary-checked-sub"),
};

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

function normalizePayload(payload) {
  const servers = Array.isArray(payload?.servers)
    ? payload.servers.filter((item) => item && typeof item === "object" && typeof item.id === "number")
    : [];
  const summary =
    payload?.summary && typeof payload.summary === "object" ? payload.summary : {};
  return {
    ok: true,
    updatedAt: typeof payload?.updatedAt === "number" ? payload.updatedAt : Date.now(),
    summary,
    servers,
  };
}

function authDescription() {
  switch (state.auth) {
    case "authenticated":
      return state.authEmail ? `刷新状态 · 已登录：${state.authEmail}` : "刷新状态 · 已登录";
    case "forbidden":
      return `已登录${state.authEmail ? `（${state.authEmail}）` : ""}，但没有管理权限，请联系管理员分配权限组`;
    case "anonymous":
      return "未登录 · 点击使用 ohtoai SSO 登录并刷新";
    case "unavailable":
      return "SSO 尚未配置，暂时不能手动刷新";
    case "unknown":
      return "登录状态未知 · 点击尝试刷新";
    default:
      return "正在检查 SSO 登录状态…";
  }
}

function syncRefreshButton() {
  const button = dom.refreshButton;
  if (!button) return;
  // 与 dash.ohtoai.top 一致：检查中、SSO 未配置、已登录但无权限时禁用刷新。
  const blocked =
    state.auth === "checking" || state.auth === "unavailable" || state.auth === "forbidden";
  button.disabled = state.loading || blocked;
  button.classList.toggle("is-loading", state.loading);
  if (dom.refreshLabel) {
    dom.refreshLabel.textContent = state.loading
      ? state.loadingForce
        ? "正在刷新…"
        : "正在获取…"
      : "刷新状态";
  }
  const title = authDescription();
  button.title = title;
  button.setAttribute("aria-label", title);
}

async function loadAuthState() {
  try {
    const response = await fetch("/api/admin/sso/session", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (!response.ok) throw new Error("session request failed");
    const data = await response.json();
    state.auth =
      data.configured === false
        ? "unavailable"
        : data.authenticated
          ? data.authorized
            ? "authenticated"
            : "forbidden"
          : "anonymous";
    state.authEmail = typeof data.email === "string" ? data.email : "";
  } catch {
    state.auth = "unknown";
    state.authEmail = "";
  }
  syncRefreshButton();
}

function handleRefreshClick() {
  if (state.loading) return;
  if (state.auth === "anonymous") {
    window.location.assign("/api/admin/sso/login?return_to=%2F%3Frefresh%3D1");
    return;
  }
  if (state.auth === "unavailable") {
    showToast("SSO 尚未配置，暂时不能手动刷新", "error");
    return;
  }
  if (state.auth === "forbidden" || state.auth === "checking") return;
  loadStatus({ force: true, manual: true });
}

async function loadStatus({ manual = false, force = false } = {}) {
  if (state.inFlight) return state.inFlight;

  const task = (async () => {
    state.loading = true;
    state.loadingForce = force;
    syncRefreshButton();
    try {
      const response = await fetch(force ? "/api/status?refresh=1" : "/api/status", {
        headers: { accept: "application/json" },
        cache: "no-store",
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.status === 401 && payload && typeof payload.loginUrl === "string") {
        window.location.assign(payload.loginUrl);
        return;
      }
      if (!response.ok || !payload || payload.ok !== true) {
        const message =
          payload && typeof payload.error === "string"
            ? payload.error
            : `状态接口返回 HTTP ${response.status}`;
        throw new Error(message);
      }

      const refreshed = payload.refreshed === true;
      state.data = normalizePayload(payload);
      state.error = null;
      render();
      if (manual) {
        if (force && !refreshed) showToast("刚刚已检测，无需重复刷新");
        else showToast("状态已刷新");
      }
    } catch (error) {
      state.error =
        error instanceof TypeError
          ? "无法连接到状态接口，请检查网络后重试"
          : error instanceof Error
            ? error.message
            : "无法读取状态";
      if (state.data) {
        showToast(state.error, "error");
      } else {
        renderError(state.error);
      }
    } finally {
      state.loading = false;
      state.loadingForce = false;
      state.inFlight = null;
      syncRefreshButton();
    }
  })();

  state.inFlight = task;
  return task;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderSkeletons() {
  dom.grid.replaceChildren();
  dom.emptyState.hidden = true;
  dom.errorState.hidden = true;
  for (let index = 0; index < 3; index += 1) {
    const card = document.createElement("article");
    card.className = "server-card is-skeleton";
    card.setAttribute("aria-hidden", "true");
    card.innerHTML = SKELETON_CARD_HTML;
    dom.grid.appendChild(card);
  }
}

function renderError(message) {
  dom.grid.replaceChildren();
  dom.emptyState.hidden = true;
  dom.errorState.hidden = false;
  dom.errorMessage.textContent = message || "无法连接到状态接口，请稍后重试。";
  dom.lastUpdated.textContent = "读取失败";
  dom.summaryOnline.textContent = "—";
  dom.summaryOnlineTotal.textContent = "";
  dom.summaryOnlineSub.textContent = "状态接口暂不可用";
  dom.summaryPlayers.textContent = "—";
  dom.summaryPlayersSub.textContent = "状态接口暂不可用";
  dom.summaryLatency.textContent = "—";
  dom.summaryLatencyUnit.textContent = "";
  dom.summaryLatencySub.textContent = "状态接口暂不可用";
  dom.summaryChecked.textContent = "—";
  dom.summaryChecked.dataset.checkedAt = "";
  dom.summaryCheckedSub.textContent = "状态接口暂不可用";
}

function render() {
  const data = state.data;
  if (!data) return;

  dom.errorState.hidden = true;
  renderSummary(data.summary, data.servers);
  renderServers(data.servers);
  dom.lastUpdated.textContent = `更新于 ${formatDateTime(data.updatedAt)}`;
}

function renderSummary(summary, servers) {
  const total = toCount(summary.total, servers.length);
  const online = toCount(summary.online, 0);
  dom.summaryOnline.textContent = total > 0 ? String(online) : "0";
  dom.summaryOnlineTotal.textContent = total > 0 ? `/ ${total}` : "";
  dom.summaryOnlineSub.textContent =
    total > 0 ? `${Math.round((online / total) * 100)}% 服务器在线` : "尚未配置服务器";

  const playersOnline = toCount(summary.playersOnline, 0);
  const playersMax = toCount(summary.playersMax, 0);
  dom.summaryPlayers.textContent = NUMBER_FORMAT.format(playersOnline);
  dom.summaryPlayersSub.textContent =
    playersMax > 0 ? `总容量 ${NUMBER_FORMAT.format(playersMax)} 人` : "在线服务器合计";

  const averageLatency =
    typeof summary.averageLatencyMs === "number" && Number.isFinite(summary.averageLatencyMs)
      ? Math.max(0, Math.round(summary.averageLatencyMs))
      : null;
  dom.summaryLatency.textContent =
    averageLatency === null ? "—" : NUMBER_FORMAT.format(averageLatency);
  dom.summaryLatencyUnit.textContent = averageLatency === null ? "" : "ms";
  dom.summaryLatencySub.textContent =
    averageLatency === null ? "暂无直连延迟数据" : "在线服务器平均往返耗时";

  const checkedAt =
    typeof summary.lastCheckedAt === "number" && summary.lastCheckedAt > 0
      ? summary.lastCheckedAt
      : null;
  if (checkedAt) {
    dom.summaryChecked.dataset.checkedAt = String(checkedAt);
    dom.summaryChecked.textContent = formatRelative(checkedAt);
    dom.summaryChecked.title = FULL_DATE_FORMAT.format(new Date(checkedAt));
    dom.summaryCheckedSub.textContent = formatDateTime(checkedAt);
  } else {
    dom.summaryChecked.dataset.checkedAt = "";
    dom.summaryChecked.textContent = "—";
    dom.summaryChecked.title = "";
    dom.summaryCheckedSub.textContent = "等待首次检测";
  }
}

function renderServers(servers) {
  if (servers.length === 0) {
    dom.grid.replaceChildren();
    dom.emptyState.hidden = false;
    dom.errorState.hidden = true;
    return;
  }
  dom.emptyState.hidden = true;
  dom.errorState.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const server of servers) {
    fragment.appendChild(createServerCard(server));
  }
  dom.grid.replaceChildren(fragment);
  updateRelativeTimes();
}

function svgCardUrl(address) {
  return `${window.location.origin}/api/v1/card/java/${encodeURIComponent(address)}?theme=dark`;
}

// ---------------------------------------------------------------------------
// 在线人数曲线
// ---------------------------------------------------------------------------

function svgNode(name, attrs = {}) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  return node;
}

function niceMax(value) {
  if (!Number.isFinite(value) || value <= 0) return 5;
  const pow = 10 ** Math.floor(Math.log10(value));
  const n = value / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return Math.max(5, step * pow);
}

function formatChartTime(timestamp) {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "—" : CHART_TIME_FORMAT.format(date);
}

function setChartNote(card, text) {
  const note = card.querySelector(".chart-note");
  if (!note) return;
  note.hidden = !text;
  note.textContent = text || "";
}

function renderChart(card, data) {
  const svg = card.querySelector(".chart");
  const summaryEl = card.querySelector(".chart-summary");
  if (!svg || !summaryEl) return;
  svg.replaceChildren();
  svg.classList.remove("is-loading");

  const points = Array.isArray(data.points) ? data.points : [];
  const known = points.filter((point) => typeof point.players === "number");
  if (known.length === 0) {
    setChartNote(card, "暂无在线人数数据（功能上线后每 5 分钟记录一次）");
    summaryEl.textContent = "";
    return;
  }
  setChartNote(card, "");

  // 卡片本身较窄，viewBox 用 320 宽保证文字接近 1:1，不会被缩得太小。
  const W = 320;
  const H = 150;
  const padL = 26;
  const padR = 6;
  const padT = 10;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const from = Date.parse(data.from);
  const to = Date.parse(data.to);
  const span = Math.max(1, (Number.isFinite(to) ? to : Date.now()) - (Number.isFinite(from) ? from : 0));
  const start = Number.isFinite(from) ? from : Date.now() - span;
  const yMax = niceMax(Math.max(...known.map((point) => point.players), 1));

  const xOf = (t) => padL + Math.min(1, Math.max(0, (t - start) / span)) * plotW;
  const yOf = (players) => padT + plotH - (Math.min(players, yMax) / yMax) * plotH;

  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

  // 横向网格与 Y 轴刻度
  for (const [ratio, value] of [
    [0, yMax],
    [0.5, Math.round(yMax / 2)],
    [1, 0],
  ]) {
    const y = padT + plotH * ratio;
    svg.appendChild(
      svgNode("line", { x1: padL, y1: y, x2: W - padR, y2: y, class: "chart-grid-line" }),
    );
    svg.appendChild(
      svgNode("text", { x: padL - 6, y: y + 3, "text-anchor": "end", class: "chart-axis-label" }),
    ).textContent = String(value);
  }

  // X 轴时间刻度
  for (const [ratio, time] of [
    [0, start],
    [0.5, start + span / 2],
    [1, start + span],
  ]) {
    const anchor = ratio === 0 ? "start" : ratio === 1 ? "end" : "middle";
    const text = svgNode("text", {
      x: padL + plotW * ratio,
      y: H - 6,
      "text-anchor": anchor,
      class: "chart-axis-label",
    });
    text.textContent = formatChartTime(time);
    svg.appendChild(text);
  }

  // 把连续的非空点切成线段，遇到未知值断开
  const segments = [];
  let current = [];
  for (const point of points) {
    if (typeof point.players === "number") {
      current.push(point);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);

  for (const segment of segments) {
    if (segment.length === 0) continue;
    const coords = segment.map((point) => [xOf(point.t), yOf(point.players)]);
    if (coords.length > 1) {
      const line = coords.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      const area = `${line} L${coords[coords.length - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
      svg.appendChild(svgNode("path", { d: area, class: "chart-area" }));
      svg.appendChild(svgNode("path", { d: line, class: "chart-line" }));
    }
    if (points.length <= 72) {
      for (const point of segment) {
        svg.appendChild(
          svgNode("circle", {
            cx: xOf(point.t).toFixed(1),
            cy: yOf(point.players).toFixed(1),
            r: 2,
            class: `chart-dot${point.online ? "" : " is-offline"}`,
          }),
        );
      }
    }
  }

  // 无 JS 悬停提示：按列生成透明命中区，每个命中区嵌一个 <title>。
  if (points.length > 0) {
    const columns = Math.min(40, Math.max(1, points.length));
    const bandWidth = plotW / columns;
    const byColumn = new Map();
    for (const point of points) {
      const ratio = span > 0 ? (point.t - start) / span : 0;
      const column = Math.min(columns - 1, Math.max(0, Math.floor(ratio * columns)));
      const existing = byColumn.get(column);
      if (!existing || point.t >= existing.t) byColumn.set(column, point);
    }
    const hits = svgNode("g", { class: "chart-hits" });
    for (const [column, point] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
      const rect = svgNode("rect", {
        x: (padL + column * bandWidth).toFixed(1),
        y: padT - 4,
        width: bandWidth.toFixed(1),
        height: plotH + 8,
        fill: "transparent",
        "pointer-events": "all",
      });
      const title = svgNode("title");
      title.textContent =
        point.players === null
          ? `${formatChartTime(point.t)} · 人数未知`
          : `${formatChartTime(point.t)} · ${point.players} 人${point.online ? "" : "（离线）"}`;
      rect.appendChild(title);
      hits.appendChild(rect);
    }
    svg.appendChild(hits);
  }

  const summary = data.summary || {};
  const parts = [
    ["当前", summary.currentPlayers],
    ["峰值", summary.peakPlayers],
    ["平均", summary.averagePlayers],
    [
      "在线率",
      typeof summary.uptime === "number" ? `${Math.round(summary.uptime * 100)}%` : null,
    ],
  ];
  summaryEl.replaceChildren();
  for (const [label, value] of parts) {
    const item = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = value === null || value === undefined ? "—" : String(value);
    item.append(`${label} `, strong);
    summaryEl.appendChild(item);
  }
  if (known.length < 2) {
    const hint = document.createElement("span");
    hint.textContent = "数据积累中，每 5 分钟记录一次";
    summaryEl.appendChild(hint);
  }
}

const chartRequestIds = new WeakMap();

async function loadChart(card, range) {
  const address = card.dataset.address || "";
  const svg = card.querySelector(".chart");
  const key = `${address}|${range}`;
  // 快速切换时间范围时，较慢的旧请求不应覆盖新范围的图。
  const requestId = (chartRequestIds.get(card) || 0) + 1;
  chartRequestIds.set(card, requestId);
  const isCurrent = () => chartRequestIds.get(card) === requestId;

  const cached = chartCache.get(key);
  if (cached && Date.now() - cached.at < CHART_CACHE_MS) {
    renderChart(card, cached.data);
    return;
  }

  svg?.classList.add("is-loading");
  setChartNote(card, "正在加载…");
  try {
    const response = await fetch(
      `/api/v1/history/java/${encodeURIComponent(address)}?range=${encodeURIComponent(range)}`,
      { headers: { accept: "application/json" } },
    );
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok || !payload || payload.ok !== true) {
      throw new Error(
        payload && typeof payload.error === "string"
          ? payload.error
          : `历史接口返回 HTTP ${response.status}`,
      );
    }
    if (!isCurrent()) return;
    chartCache.set(key, { at: Date.now(), data: payload });
    renderChart(card, payload);
  } catch (error) {
    if (!isCurrent()) return;
    svg?.replaceChildren();
    svg?.classList.remove("is-loading");
    card.querySelector(".chart-summary").textContent = "";
    setChartNote(
      card,
      error instanceof TypeError
        ? "无法连接到历史接口，请稍后重试"
        : error instanceof Error
          ? error.message
          : "读取在线人数失败",
    );
  }
}

function handleChartToggle(card, button) {
  const panel = card.querySelector(".chart-panel");
  if (!panel) return;
  const willShow = panel.hidden;
  panel.hidden = !willShow;
  button.classList.toggle("is-active", willShow);
  button.setAttribute("aria-expanded", String(willShow));
  if (!willShow) return;
  const range =
    panel.querySelector(".range-tab.is-active")?.dataset.range || "24h";
  loadChart(card, range);
}

function handleRangeTab(card, tab) {
  const panel = card.querySelector(".chart-panel");
  for (const button of panel.querySelectorAll(".range-tab")) {
    const active = button === tab;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  loadChart(card, tab.dataset.range || "24h");
}

function createServerCard(server) {
  const fragment = dom.template.content.cloneNode(true);
  const card = fragment.querySelector(".server-card");
  const status = server.status && typeof server.status === "object" ? server.status : null;
  const online = status?.online === true;
  const kind = !status ? "pending" : online ? "online" : "offline";

  card.classList.add(`is-${kind}`);
  card.dataset.serverId = String(server.id);

  const nameEl = card.querySelector(".server-name");
  nameEl.textContent = typeof server.name === "string" ? server.name : "未命名服务器";

  const icon = card.querySelector(".server-icon");
  const favicon =
    typeof status?.favicon === "string" && status.favicon.startsWith("data:image/png;base64,")
      ? status.favicon
      : null;
  icon.src = favicon || "/server-default.svg";
  icon.alt = `${nameEl.textContent} 图标`;
  icon.addEventListener(
    "error",
    () => {
      icon.src = "/server-default.svg";
    },
    { once: true },
  );

  const pill = card.querySelector(".status-pill");
  pill.classList.add(`is-${kind}`);
  card.querySelector(".pill-text").textContent = !status
    ? "待检测"
    : online
      ? "在线"
      : "离线";

  const address = typeof server.address === "string" ? server.address : server.host;
  card.dataset.address = address;
  const addressButton = card.querySelector(".address-copy");
  addressButton.dataset.address = address;
  addressButton.title = `复制服务器地址：${address}`;
  card.querySelector(".address-text").textContent = address;

  const svgButton = card.querySelector(".svg-copy");
  if (svgButton) {
    svgButton.dataset.svgUrl = svgCardUrl(address);
    svgButton.title = "复制 SVG 状态图链接";
  }

  renderMotd(card, status, online);
  renderNote(card, server, status, online);
  renderStats(card, status, online);
  renderSample(card, status, online);
  renderOfflineDetail(card, status);
  renderHistory(card, status);
  renderMeta(card, status);

  return fragment;
}

function renderMotd(card, status, online) {
  const motdEl = card.querySelector(".motd");
  const segments = Array.isArray(status?.motd) ? status.motd : [];
  if (status && online && segments.length > 0) {
    motdEl.classList.remove("is-placeholder");
    renderMotdSegments(motdEl, segments);
    return;
  }
  motdEl.classList.add("is-placeholder");
  motdEl.textContent = !status
    ? "等待首次检测…"
    : online
      ? "服务器没有提供 MOTD"
      : "服务器当前离线，无法读取 MOTD";
}

function renderMotdSegments(container, segments) {
  const fragment = document.createDocumentFragment();
  for (const segment of segments) {
    if (!segment || typeof segment.text !== "string" || segment.text.length === 0) continue;
    const span = document.createElement("span");
    span.textContent = segment.text;
    if (typeof segment.color === "string" && /^#[0-9a-fA-F]{6}$/.test(segment.color)) {
      span.style.color = segment.color;
    }
    if (segment.bold) span.classList.add("is-bold");
    if (segment.italic) span.classList.add("is-italic");
    if (segment.underlined) span.classList.add("is-underlined");
    if (segment.strikethrough) span.classList.add("is-strikethrough");
    fragment.appendChild(span);
  }
  container.replaceChildren(fragment);
}

function renderNote(card, server, status, online) {
  const noteEl = card.querySelector(".server-note");
  const hasNote = typeof server.note === "string" && server.note.trim().length > 0;
  if (hasNote) {
    noteEl.hidden = false;
    noteEl.textContent = server.note.trim();
  } else {
    noteEl.hidden = true;
  }
  void status;
  void online;
}

function renderStats(card, status, online) {
  const playersEl = card.querySelector(".players-value");
  const barEl = card.querySelector(".player-bar span");
  const versionEl = card.querySelector(".version-value");
  const latencyEl = card.querySelector(".latency-value");

  if (status && online) {
    const playersOnline = isFiniteNumber(status.playersOnline)
      ? Math.max(0, status.playersOnline)
      : null;
    const playersMax = isFiniteNumber(status.playersMax) ? Math.max(0, status.playersMax) : null;
    if (playersOnline !== null) {
      playersEl.textContent =
        playersMax !== null
          ? `${NUMBER_FORMAT.format(playersOnline)} / ${NUMBER_FORMAT.format(playersMax)}`
          : NUMBER_FORMAT.format(playersOnline);
      playersEl.title = `当前在线 ${NUMBER_FORMAT.format(playersOnline)} 人${
        playersMax !== null ? `，上限 ${NUMBER_FORMAT.format(playersMax)} 人` : ""
      }`;
      if (playersMax !== null && playersMax > 0) {
        const percent = Math.max(0, Math.min(100, (playersOnline / playersMax) * 100));
        barEl.style.width = `${percent.toFixed(1)}%`;
      }
    } else {
      playersEl.textContent = "—";
    }

    const versionName =
      typeof status.versionName === "string" && status.versionName.trim()
        ? status.versionName.trim()
        : null;
    if (versionName) {
      versionEl.textContent = versionName;
      versionEl.title = versionName;
    } else if (isFiniteNumber(status.protocolVersion)) {
      versionEl.textContent = `协议 ${status.protocolVersion}`;
      versionEl.title = `协议版本 ${status.protocolVersion}`;
    } else {
      versionEl.textContent = "—";
    }

    if (isFiniteNumber(status.latencyMs)) {
      latencyEl.textContent = `${NUMBER_FORMAT.format(Math.round(status.latencyMs))} ms`;
      latencyEl.title = "TCP 握手 / Ping 往返耗时";
    } else {
      latencyEl.textContent = "—";
      latencyEl.title =
        status.source === "api" ? "API 回退检测不提供延迟数据" : "本次检测未获取到延迟";
    }
    return;
  }

  playersEl.textContent = "—";
  playersEl.title = "";
  barEl.style.width = "0%";
  versionEl.textContent = "—";
  versionEl.title = "";
  latencyEl.textContent = "—";
  latencyEl.title = "";
}

function renderSample(card, status, online) {
  const row = card.querySelector(".sample-row");
  const list = card.querySelector(".sample-list");
  const sample = Array.isArray(status?.playersSample)
    ? status.playersSample.filter(
        (item) => item && typeof item === "object" && typeof item.name === "string" && item.name,
      )
    : [];
  if (!online || sample.length === 0) {
    row.hidden = true;
    list.replaceChildren();
    return;
  }

  row.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const player of sample.slice(0, MAX_SAMPLE_CHIPS)) {
    const chip = document.createElement("span");
    chip.className = "sample-chip";
    chip.textContent = player.name;
    chip.title = player.name;
    fragment.appendChild(chip);
  }
  if (sample.length > MAX_SAMPLE_CHIPS) {
    const more = document.createElement("span");
    more.className = "sample-chip";
    more.textContent = `+${sample.length - MAX_SAMPLE_CHIPS}`;
    fragment.appendChild(more);
  }
  list.replaceChildren(fragment);
}

function renderOfflineDetail(card, status) {
  const detail = card.querySelector(".offline-detail");
  if (!status || status.online) {
    detail.hidden = true;
    return;
  }
  detail.hidden = false;
  card.querySelector(".offline-text").textContent =
    typeof status.error === "string" && status.error.trim()
      ? status.error.trim()
      : "服务器离线或无法连接";
}

function renderHistory(card, status) {
  const bars = card.querySelector(".history-bars");
  const empty = card.querySelector(".history-empty");
  const uptime = card.querySelector(".uptime-value");
  const history = Array.isArray(status?.history) ? status.history.slice(-HISTORY_BARS) : [];

  if (history.length === 0) {
    bars.hidden = true;
    empty.hidden = false;
    uptime.textContent = "—";
    return;
  }

  bars.hidden = false;
  empty.hidden = true;
  const fragment = document.createDocumentFragment();
  const emptySlots = Math.max(0, HISTORY_BARS - history.length);
  let okCount = 0;
  for (let index = 0; index < HISTORY_BARS; index += 1) {
    const bar = document.createElement("span");
    bar.className = "history-bar";
    if (index < emptySlots) {
      bar.classList.add("is-empty");
      bar.setAttribute("aria-hidden", "true");
      fragment.appendChild(bar);
      continue;
    }
    const sample = history[index - emptySlots];
    const ok = sample?.ok === true;
    if (ok) okCount += 1;
    if (!ok) bar.classList.add("is-down");
    const fill = document.createElement("span");
    bar.appendChild(fill);
    const ms = isFiniteNumber(sample?.ms) ? `${Math.round(sample.ms)} ms` : "无延迟数据";
    bar.title = `${formatDateTime(sample?.t)} · ${ok ? "在线" : "离线"}${ok ? ` · ${ms}` : ""}`;
    fragment.appendChild(bar);
  }
  bars.replaceChildren(fragment);
  bars.setAttribute(
    "aria-label",
    `最近 ${history.length} 次检测：在线 ${okCount} 次，离线 ${history.length - okCount} 次`,
  );
  uptime.textContent = `在线率 ${Math.round((okCount / history.length) * 100)}%`;
}

function renderMeta(card, status) {
  const checkedEl = card.querySelector(".checked-at");
  const sourceEl = card.querySelector(".source-badge");

  if (!status || !isFiniteNumber(status.checkedAt)) {
    checkedEl.dataset.checkedAt = "";
    checkedEl.textContent = "等待首次检测";
    checkedEl.title = "";
    sourceEl.hidden = true;
    return;
  }

  checkedEl.dataset.checkedAt = String(status.checkedAt);
  checkedEl.textContent = formatRelative(status.checkedAt);
  checkedEl.title = `检测时间：${FULL_DATE_FORMAT.format(new Date(status.checkedAt))}`;

  sourceEl.hidden = false;
  if (status.source === "api") {
    sourceEl.textContent = "API 回退";
    sourceEl.title = "直连不可用时由 mcsrvstat.us 提供状态数据";
  } else {
    sourceEl.textContent = "直连检测";
    sourceEl.title = "由 Cloudflare 边缘节点通过 Minecraft TCP 协议直接检测";
  }
}

// ---------------------------------------------------------------------------
// Relative time & helpers
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function toCount(value, fallback) {
  return isFiniteNumber(value) ? Math.max(0, Math.trunc(value)) : fallback;
}

function formatDateTime(timestamp) {
  if (!isFiniteNumber(timestamp)) return "—";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_TIME_FORMAT.format(date);
}

function formatRelative(timestamp, now = Date.now()) {
  if (!isFiniteNumber(timestamp)) return "—";
  const diff = Math.max(0, now - timestamp);
  if (diff < 10_000) return "刚刚";
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return formatDateTime(timestamp);
}

function updateRelativeTimes() {
  const elements = document.querySelectorAll("[data-checked-at]");
  for (const element of elements) {
    const raw = element.dataset.checkedAt || "";
    if (!raw) continue;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
    element.textContent = formatRelative(timestamp);
  }
}

// ---------------------------------------------------------------------------
// Toast & clipboard
// ---------------------------------------------------------------------------

function showToast(message, kind = "info") {
  if (!dom.toastRegion || !message) return;
  const toast = document.createElement("div");
  toast.className = `toast${kind === "error" ? " is-error" : ""}`;
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  toast.textContent = message;
  dom.toastRegion.appendChild(toast);
  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 200);
  }, 2800);
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 继续尝试降级方案。
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-1000px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Events & init
// ---------------------------------------------------------------------------

function bindEvents() {
  dom.refreshButton?.addEventListener("click", handleRefreshClick);

  dom.retryButton?.addEventListener("click", () => {
    renderSkeletons();
    dom.errorState.hidden = true;
    dom.lastUpdated.textContent = "正在读取状态…";
    loadAuthState();
    loadStatus();
  });

  dom.grid.addEventListener("click", async (event) => {
    if (!(event.target instanceof Element)) return;

    const addressButton = event.target.closest(".address-copy");
    if (addressButton) {
      const address = addressButton.dataset.address || "";
      if (!address) return;
      const copied = await copyText(address);
      showToast(copied ? `已复制地址：${address}` : "复制失败，请手动复制", copied ? "info" : "error");
      return;
    }

    const svgButton = event.target.closest(".svg-copy");
    if (svgButton) {
      const url = svgButton.dataset.svgUrl || "";
      if (!url) return;
      const copied = await copyText(url);
      showToast(copied ? "已复制 SVG 状态图链接" : "复制失败，请手动复制", copied ? "info" : "error");
      return;
    }

    const chartButton = event.target.closest(".chart-toggle");
    if (chartButton) {
      const card = chartButton.closest(".server-card");
      if (card) handleChartToggle(card, chartButton);
      return;
    }

    const rangeTab = event.target.closest(".range-tab");
    if (rangeTab) {
      const card = rangeTab.closest(".server-card");
      if (card) handleRangeTab(card, rangeTab);
      return;
    }

    const chartSvgButton = event.target.closest(".chart-svg-copy");
    if (chartSvgButton) {
      const card = chartSvgButton.closest(".server-card");
      const address = card?.dataset.address || "";
      if (!address) return;
      const range =
        card.querySelector(".range-tab.is-active")?.dataset.range || "24h";
      const theme =
        document.documentElement.dataset.theme === "light" ? "light" : "dark";
      const url = `${window.location.origin}/api/v1/chart/java/${encodeURIComponent(address)}?range=${range}&theme=${theme}`;
      const copied = await copyText(url);
      showToast(
        copied ? `已复制 ${range} 人数曲线 SVG 链接` : "复制失败，请手动复制",
        copied ? "info" : "error",
      );
    }
  });
}

// 不再轮询接口：只刷新页面上的相对时间（“刚刚 / 2 分钟前”）。
function startClock() {
  window.setInterval(updateRelativeTimes, RELATIVE_TIME_TICK_MS);
}

function init() {
  const params = new URLSearchParams(window.location.search);
  const autoRefresh = params.get("refresh") === "1";
  const ssoError = params.get("sso_error") || "";

  if (autoRefresh || ssoError) {
    params.delete("refresh");
    params.delete("sso_error");
    const query = params.toString();
    history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  }

  renderSkeletons();
  bindEvents();
  syncRefreshButton();
  startClock();
  if (ssoError) showToast("SSO 登录失败，请重试", "error");
  loadAuthState();
  loadStatus({ force: autoRefresh });
}

init();
