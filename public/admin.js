const NUMBER_FORMAT = new Intl.NumberFormat("zh-CN");
const FULL_DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const SSO_ERROR_MESSAGES = {
  sso_not_configured: "SSO 尚未配置，请先完成部署配置。",
  invalid_state: "登录请求已过期或状态校验失败，请重新登录。",
  invalid_issuer: "授权服务器 issuer 与配置不一致，请检查 SSO_ISSUER。",
  access_denied: "你取消了授权。",
  missing_code: "授权服务器没有返回授权码。",
  token_exchange_failed: "授权码换取令牌失败，请检查客户端密钥与回调地址。",
  invalid_token: "访问令牌校验失败，请确认 SSO 配置正确。",
  sso_unavailable: "认证服务暂时不可用，请稍后重试。",
  session_error: "创建本地会话失败，请检查 SESSION_SECRET 是否已配置。",
};

const state = {
  session: null,
  servers: [],
  editingId: null,
  deletingId: null,
  refreshAllBusy: false,
};

const dom = {
  adminUser: document.getElementById("admin-user"),
  adminAvatar: document.getElementById("admin-avatar"),
  adminAvatarFallback: document.getElementById("admin-avatar-fallback"),
  adminName: document.getElementById("admin-name"),
  adminEmail: document.getElementById("admin-email"),
  logoutButton: document.getElementById("logout-button"),

  loading: document.getElementById("admin-loading"),
  gate: document.getElementById("auth-gate"),
  gateTitle: document.getElementById("gate-title"),
  gateText: document.getElementById("gate-text"),
  gateUser: document.getElementById("gate-user"),
  gateAvatar: document.getElementById("gate-avatar"),
  gateAvatarFallback: document.getElementById("gate-avatar-fallback"),
  gateEmail: document.getElementById("gate-email"),
  gateLogin: document.getElementById("gate-login"),
  gateLogout: document.getElementById("gate-logout"),

  app: document.getElementById("admin-app"),
  summary: document.getElementById("admin-summary"),
  refreshAll: document.getElementById("refresh-all"),
  refreshAllLabel: document.getElementById("refresh-all-label"),
  addServer: document.getElementById("add-server"),
  notice: document.getElementById("admin-notice"),
  noticeText: document.getElementById("notice-text"),
  noticeRetry: document.getElementById("notice-retry"),
  empty: document.getElementById("admin-empty"),
  emptyAddButton: document.getElementById("empty-add-button"),
  list: document.getElementById("admin-list"),
  template: document.getElementById("admin-server-template"),
  toastRegion: document.getElementById("toast-region"),

  serverDialog: document.getElementById("server-dialog"),
  serverForm: document.getElementById("server-form"),
  dialogTitle: document.getElementById("dialog-title"),
  serverId: document.getElementById("server-id"),
  serverName: document.getElementById("server-name"),
  serverHost: document.getElementById("server-host"),
  serverPort: document.getElementById("server-port"),
  serverNote: document.getElementById("server-note"),
  serverSort: document.getElementById("server-sort"),
  serverVisible: document.getElementById("server-visible"),
  previewButton: document.getElementById("server-preview-button"),
  previewBox: document.getElementById("server-preview"),
  formError: document.getElementById("form-error"),
  serverCancel: document.getElementById("server-cancel"),
  serverSubmit: document.getElementById("server-submit"),

  deleteDialog: document.getElementById("delete-dialog"),
  deleteTarget: document.getElementById("delete-target"),
  deleteCancel: document.getElementById("delete-cancel"),
  deleteConfirm: document.getElementById("delete-confirm"),
};

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("accept", "application/json");
  if (options.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  let response;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers,
    });
  } catch {
    const networkError = new Error("无法连接到服务器，请检查网络后重试");
    networkError.status = 0;
    throw networkError;
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(
      data && typeof data.error === "string" ? data.error : `请求失败（HTTP ${response.status}）`,
    );
    error.status = response.status;
    error.code = data && typeof data.code === "string" ? data.code : "";
    throw error;
  }
  return data && typeof data === "object" ? data : {};
}

function isAuthError(error) {
  return (
    error &&
    (error.status === 401 ||
      error.status === 403 ||
      error.code === "ADMIN_AUTH_NOT_CONFIGURED" ||
      error.code === "UNAUTHORIZED")
  );
}

function handleAuthFailure(error) {
  showToast(error.message || "登录状态已失效，请重新登录", "error");
  loadSession();
}

// ---------------------------------------------------------------------------
// Session & views
// ---------------------------------------------------------------------------

function setView(view) {
  dom.loading.hidden = view !== "loading";
  dom.gate.hidden = view !== "gate";
  dom.app.hidden = view !== "app";
  dom.adminUser.hidden = view !== "app";
}

function ssoErrorFromUrl() {
  try {
    const code = new URLSearchParams(window.location.search).get("sso_error");
    if (!code) return null;
    return SSO_ERROR_MESSAGES[code] || `登录失败：${code}`;
  } catch {
    return null;
  }
}

function setAvatar(img, fallback, url, label) {
  const initial = String(label || "?").trim().charAt(0).toUpperCase() || "?";
  fallback.textContent = initial;
  fallback.hidden = false;
  img.hidden = true;
  img.onload = () => {
    img.hidden = false;
    fallback.hidden = true;
  };
  img.onerror = () => {
    img.hidden = true;
    fallback.hidden = false;
  };
  if (typeof url === "string" && url) {
    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      img.hidden = false;
      fallback.hidden = true;
    }
  } else {
    img.removeAttribute("src");
  }
}

function showGate({ mode, title, text, authenticated = false }) {
  setView("gate");
  dom.gate.classList.toggle("is-denied", mode === "denied");
  dom.gate.classList.toggle("is-error", mode === "error");
  dom.gateTitle.textContent = title;
  dom.gateText.textContent = text;

  const session = state.session;
  if (authenticated && session?.email) {
    dom.gateUser.hidden = false;
    dom.gateEmail.textContent = session.email;
    setAvatar(
      dom.gateAvatar,
      dom.gateAvatarFallback,
      session.avatarUrl,
      session.name || session.email,
    );
  } else {
    dom.gateUser.hidden = true;
  }

  dom.gateLogin.hidden = mode !== "login";
  dom.gateLogout.hidden = !(authenticated || mode === "denied");
}

function fillAdminUser(session) {
  const label = session.name || session.email || "管理员";
  dom.adminName.textContent = label;
  dom.adminEmail.textContent = session.email || "已登录";
  setAvatar(dom.adminAvatar, dom.adminAvatarFallback, session.avatarUrl, label);
}

async function loadSession() {
  setView("loading");
  hideNotice();

  let session;
  try {
    session = await api("/api/admin/sso/session");
  } catch (error) {
    state.session = null;
    showGate({
      mode: "error",
      title: "无法检查登录状态",
      text: error.message || "请稍后重试。",
    });
    return;
  }
  state.session = session;

  if (!session.configured) {
    showGate({
      mode: "error",
      title: "SSO 尚未配置",
      text: "请按照 README 完成 ohtoai SSO 客户端注册，并配置 SSO_CLIENT_SECRET、SSO_INTERNAL_SECRET、SSO_STATE_SECRET 与 SESSION_SECRET 后重试。",
    });
    return;
  }

  if (!session.authenticated) {
    const errorText = ssoErrorFromUrl();
    showGate({
      mode: "login",
      title: "使用 ohtoai SSO 登录",
      text: errorText || "管理后台需要 ohtoai SSO 登录，登录后即可管理服务器。",
    });
    return;
  }

  if (!session.authorized) {
    const permission = session.permission || "server:admin:access";
    showGate({
      mode: "denied",
      title: "没有管理权限",
      text: `当前账户已登录，但还没有 ${permission} 权限。请在 sso.ohtoai.top 管理台为账户分配包含该权限的权限组，然后重新登录。`,
      authenticated: true,
    });
    return;
  }

  setView("app");
  dom.adminUser.hidden = false;
  fillAdminUser(session);
  await loadServers();
}

async function logout() {
  try {
    await api("/api/admin/sso/logout", { method: "POST", body: "{}" });
  } catch {
    // 无论请求是否成功，都回到登录入口。
  }
  window.location.assign("/admin");
}

// ---------------------------------------------------------------------------
// Server list
// ---------------------------------------------------------------------------

function hideNotice() {
  dom.notice.hidden = true;
  dom.noticeText.textContent = "";
}

function showNotice(message) {
  dom.notice.hidden = false;
  dom.noticeText.textContent = message || "读取服务器列表失败";
}

async function loadServers({ silent = false } = {}) {
  if (!silent) hideNotice();
  try {
    const data = await api("/api/admin/servers");
    state.servers = Array.isArray(data.servers) ? data.servers : [];
    hideNotice();
    renderAdmin();
  } catch (error) {
    if (isAuthError(error)) {
      handleAuthFailure(error);
      return;
    }
    dom.adminEmpty.hidden = true;
    dom.list.replaceChildren();
    renderSummary([]);
    showNotice(error.message || "读取服务器列表失败");
  }
}

function makeSummaryChip(label, value, className = "") {
  const chip = document.createElement("span");
  chip.className = `summary-chip${className ? ` ${className}` : ""}`;
  const dot = document.createElement("span");
  dot.className = "dot";
  const text = document.createElement("span");
  text.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = String(value);
  chip.append(dot, text, strong);
  return chip;
}

function renderSummary(servers) {
  dom.summary.replaceChildren(
    makeSummaryChip("全部", servers.length),
    makeSummaryChip("公开", servers.filter((server) => server.visible).length, "is-visible"),
    makeSummaryChip("在线", servers.filter((server) => server.status?.online).length, "is-online"),
  );
}

function renderAdmin() {
  renderSummary(state.servers);
  if (state.servers.length === 0) {
    dom.empty.hidden = false;
    dom.list.replaceChildren();
    return;
  }
  dom.empty.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const server of state.servers) {
    fragment.appendChild(createAdminRow(server));
  }
  dom.list.replaceChildren(fragment);
  updateRelativeTimes();
}

function createAdminRow(server) {
  const fragment = dom.template.content.cloneNode(true);
  const row = fragment.querySelector(".admin-server");
  const status = server.status && typeof server.status === "object" ? server.status : null;
  const online = status?.online === true;
  const kind = !status ? "pending" : online ? "online" : "offline";

  row.dataset.serverId = String(server.id);
  if (!server.visible) row.classList.add("is-hidden-server");

  row.querySelector(".admin-server-name").textContent = server.name || "未命名服务器";

  const badge = row.querySelector(".visibility-badge");
  badge.textContent = server.visible ? "公开" : "隐藏";
  badge.classList.toggle("is-public", Boolean(server.visible));

  const pill = row.querySelector(".status-pill");
  pill.classList.add(`is-${kind}`);
  row.querySelector(".pill-text").textContent = !status
    ? "待检测"
    : online
      ? "在线"
      : "离线";

  const icon = row.querySelector(".admin-icon");
  const favicon =
    typeof status?.favicon === "string" && status.favicon.startsWith("data:image/png;base64,")
      ? status.favicon
      : null;
  icon.src = favicon || "/server-default.svg";
  icon.alt = `${server.name || "服务器"} 图标`;
  icon.addEventListener(
    "error",
    () => {
      icon.src = "/server-default.svg";
    },
    { once: true },
  );

  row.querySelector(".admin-address-text").textContent = server.address || server.host;
  const copyButton = row.querySelector('[data-action="copy"]');
  copyButton.dataset.address = server.address || server.host;
  copyButton.setAttribute("aria-label", `复制地址 ${server.address || server.host}`);

  const svgButton = row.querySelector('[data-action="svg"]');
  if (svgButton) {
    const address = server.address || server.host;
    svgButton.dataset.svgUrl = `${window.location.origin}/api/v1/card/java/${encodeURIComponent(address)}?theme=dark`;
    svgButton.title = server.visible
      ? "复制 SVG 状态图链接"
      : "未公开展示，无法通过公开 API 获取 SVG";
  }

  const noteEl = row.querySelector(".admin-server-note");
  if (typeof server.note === "string" && server.note.trim()) {
    noteEl.hidden = false;
    noteEl.textContent = server.note.trim();
  } else {
    noteEl.hidden = true;
  }

  const errorEl = row.querySelector(".admin-server-error");
  if (status && !online && typeof status.error === "string" && status.error.trim()) {
    errorEl.hidden = false;
    errorEl.textContent = status.error.trim();
  } else {
    errorEl.hidden = true;
  }

  const playersEl = row.querySelector(".metric-players");
  const versionEl = row.querySelector(".metric-version");
  const latencyEl = row.querySelector(".metric-latency");
  const checkedEl = row.querySelector(".metric-checked");

  if (status && online) {
    const pOnline = isFiniteNumber(status.playersOnline) ? Math.max(0, status.playersOnline) : null;
    const pMax = isFiniteNumber(status.playersMax) ? Math.max(0, status.playersMax) : null;
    playersEl.textContent =
      pOnline === null
        ? "—"
        : pMax !== null && pMax > 0
          ? `${NUMBER_FORMAT.format(pOnline)} / ${NUMBER_FORMAT.format(pMax)}`
          : NUMBER_FORMAT.format(pOnline);
    versionEl.textContent = status.versionName
      ? status.versionName
      : isFiniteNumber(status.protocolVersion)
        ? `协议 ${status.protocolVersion}`
        : "—";
    latencyEl.textContent = isFiniteNumber(status.latencyMs)
      ? `${NUMBER_FORMAT.format(Math.round(status.latencyMs))} ms`
      : status.source === "api"
        ? "API 无延迟"
        : "—";
  } else {
    playersEl.textContent = "—";
    versionEl.textContent = "—";
    latencyEl.textContent = "—";
  }
  playersEl.title = playersEl.textContent;
  versionEl.title = versionEl.textContent;
  latencyEl.title = latencyEl.textContent;

  if (status && isFiniteNumber(status.checkedAt)) {
    checkedEl.dataset.checkedAt = String(status.checkedAt);
    checkedEl.textContent = formatRelative(status.checkedAt);
    checkedEl.title = FULL_DATE_FORMAT.format(new Date(status.checkedAt));
  } else {
    checkedEl.dataset.checkedAt = "";
    checkedEl.textContent = "—";
    checkedEl.removeAttribute("title");
  }

  return fragment;
}

async function checkOne(server, button) {
  if (button.disabled) return;
  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = "检测中…";
  try {
    const data = await api(`/api/admin/servers/${server.id}/check`, { method: "POST" });
    const updated = data.server;
    if (updated) {
      const index = state.servers.findIndex((item) => item.id === updated.id);
      if (index >= 0) state.servers[index] = updated;
    }
    renderAdmin();
    const status = updated?.status;
    const label = updated?.name || server.name;
    if (status?.online) {
      showToast(`${label}：在线`);
    } else {
      showToast(`${label}：离线${status?.error ? `（${status.error}）` : ""}`, "error");
    }
  } catch (error) {
    if (isAuthError(error)) {
      handleAuthFailure(error);
      return;
    }
    button.disabled = false;
    button.textContent = originalLabel;
    showToast(error.message || "检测失败", "error");
  }
}

async function refreshAll() {
  if (state.refreshAllBusy) return;
  state.refreshAllBusy = true;
  dom.refreshAll.disabled = true;
  dom.refreshAll.classList.add("is-loading");
  dom.refreshAllLabel.textContent = "检测中…";
  try {
    const data = await api("/api/admin/refresh", { method: "POST" });
    state.servers = Array.isArray(data.servers) ? data.servers : [];
    hideNotice();
    renderAdmin();
    const onlineCount = state.servers.filter((server) => server.status?.online).length;
    showToast(`检测完成：${onlineCount} / ${state.servers.length} 台在线`);
  } catch (error) {
    if (isAuthError(error)) {
      handleAuthFailure(error);
      return;
    }
    showToast(error.message || "检测失败，请稍后重试", "error");
  } finally {
    state.refreshAllBusy = false;
    dom.refreshAll.disabled = false;
    dom.refreshAll.classList.remove("is-loading");
    dom.refreshAllLabel.textContent = "全部检测";
  }
}

// ---------------------------------------------------------------------------
// Add / edit dialog
// ---------------------------------------------------------------------------

function hideFormError() {
  dom.formError.hidden = true;
  dom.formError.textContent = "";
}

function showFormError(message) {
  dom.formError.hidden = false;
  dom.formError.textContent = message;
}

function setFormBusy(busy) {
  dom.serverSubmit.disabled = busy;
  dom.serverCancel.disabled = busy;
  if (dom.previewButton) dom.previewButton.disabled = busy;
  dom.serverSubmit.textContent = busy
    ? "保存中…"
    : state.editingId === null
      ? "保存并检测"
      : "保存修改";
}

function hidePreview() {
  if (!dom.previewBox) return;
  dom.previewBox.hidden = true;
  dom.previewBox.replaceChildren();
}

function renderPreviewMotd(container, segments) {
  const fragment = document.createDocumentFragment();
  for (const segment of segments) {
    if (!segment || typeof segment.text !== "string" || !segment.text) continue;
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

function renderPreview(result) {
  if (!dom.previewBox) return;
  const fragment = document.createDocumentFragment();

  const head = document.createElement("div");
  head.className = "preview-head";
  const iconWrap = document.createElement("div");
  iconWrap.className = "preview-icon-wrap";
  const icon = document.createElement("img");
  icon.className = "preview-icon";
  icon.alt = `${result.suggestedName || result.host || "服务器"} 图标`;
  icon.src =
    typeof result.favicon === "string" && result.favicon.startsWith("data:image/png;base64,")
      ? result.favicon
      : "/server-default.svg";
  icon.addEventListener("error", () => { icon.src = "/server-default.svg"; }, { once: true });
  iconWrap.appendChild(icon);

  const info = document.createElement("div");
  info.className = "preview-info";
  const titleRow = document.createElement("div");
  titleRow.className = "preview-title-row";
  const name = document.createElement("span");
  name.className = "preview-name";
  name.textContent = result.suggestedName || result.address || result.host || "服务器";
  const pill = document.createElement("span");
  pill.className = `status-pill ${result.online ? "is-online" : "is-offline"}`;
  const dot = document.createElement("span");
  dot.className = "dot";
  const pillText = document.createElement("span");
  pillText.className = "pill-text";
  pillText.textContent = result.online ? "在线" : "离线";
  pill.append(dot, pillText);
  titleRow.append(name, pill);

  const versionName = result.version?.name;
  const protocol = result.version?.protocol;
  const versionText = versionName
    ? versionName
    : isFiniteNumber(protocol)
      ? `协议 ${protocol}`
      : "—";
  const pOnline = isFiniteNumber(result.players?.online) ? result.players.online : null;
  const pMax = isFiniteNumber(result.players?.max) ? result.players.max : null;
  const playersText =
    pOnline === null ? "—" : pMax !== null ? `${pOnline} / ${pMax}` : String(pOnline);
  const latencyText = isFiniteNumber(result.latencyMs) ? ` · ${Math.round(result.latencyMs)} ms` : "";
  const meta = document.createElement("span");
  meta.className = "preview-meta";
  meta.textContent = `${result.address || result.host} · 版本 ${versionText} · 玩家 ${playersText}${latencyText}`;
  info.append(titleRow, meta);

  if (!result.online && result.error) {
    const errorEl = document.createElement("p");
    errorEl.className = "preview-error";
    errorEl.textContent = result.error;
    info.appendChild(errorEl);
  }
  head.append(iconWrap, info);
  fragment.appendChild(head);

  const segments = Array.isArray(result.motd?.segments) ? result.motd.segments : [];
  const clean = typeof result.motd?.clean === "string" ? result.motd.clean : "";
  if (segments.length > 0 || clean) {
    const motdBox = document.createElement("div");
    motdBox.className = "preview-motd";
    if (segments.length > 0) renderPreviewMotd(motdBox, segments);
    else motdBox.textContent = clean;
    fragment.appendChild(motdBox);
  }

  dom.previewBox.replaceChildren(fragment);
  dom.previewBox.hidden = false;
}

async function requestServerPreview() {
  const host = dom.serverHost.value.trim();
  const portRaw = dom.serverPort.value.trim();
  if (!host) throw new Error("请先填写服务器地址");
  if (portRaw !== "" && (!/^\d{1,5}$/.test(portRaw) || Number(portRaw) < 1 || Number(portRaw) > 65535)) {
    throw new Error("端口需为 1 到 65535 之间的整数，或留空自动检测");
  }
  return api("/api/admin/servers/preview", {
    method: "POST",
    body: JSON.stringify({ host, port: portRaw === "" ? null : Number(portRaw) }),
  });
}

async function handlePreviewClick() {
  if (dom.previewButton.disabled) return;
  hideFormError();
  const originalLabel = dom.previewButton.textContent;
  dom.previewButton.disabled = true;
  dom.previewButton.textContent = "读取中…";
  try {
    const result = await requestServerPreview();
    if (result.host) dom.serverHost.value = result.host;
    dom.serverPort.value =
      result.port === null || result.port === undefined ? "" : String(result.port);
    if (!dom.serverName.value.trim() && result.suggestedName) {
      dom.serverName.value = result.suggestedName;
    }
    renderPreview(result);
  } catch (error) {
    if (isAuthError(error)) {
      handleAuthFailure(error);
      return;
    }
    dom.previewBox.hidden = false;
    dom.previewBox.replaceChildren();
    const errorEl = document.createElement("p");
    errorEl.className = "preview-error";
    errorEl.textContent = error.message || "读取服务器信息失败";
    dom.previewBox.appendChild(errorEl);
  } finally {
    dom.previewButton.disabled = false;
    dom.previewButton.textContent = originalLabel;
  }
}

function openAddDialog() {
  state.editingId = null;
  dom.serverForm.reset();
  dom.serverId.value = "";
  dom.serverVisible.checked = true;
  dom.serverSort.value = "0";
  dom.dialogTitle.textContent = "添加服务器";
  hideFormError();
  hidePreview();
  setFormBusy(false);
  dom.serverDialog.showModal();
  dom.serverHost.focus();
}

function openEditDialog(server) {
  state.editingId = server.id;
  dom.serverId.value = String(server.id);
  dom.serverName.value = server.name || "";
  dom.serverHost.value = server.host || "";
  dom.serverPort.value = server.port === null || server.port === undefined ? "" : String(server.port);
  dom.serverNote.value = server.note || "";
  dom.serverSort.value = String(server.sortOrder ?? 0);
  dom.serverVisible.checked = Boolean(server.visible);
  dom.dialogTitle.textContent = "编辑服务器";
  hideFormError();
  hidePreview();
  setFormBusy(false);
  dom.serverDialog.showModal();
  dom.serverName.focus();
  dom.serverName.select();
}

async function submitServerForm(event) {
  event.preventDefault();
  if (dom.serverSubmit.disabled) return;
  hideFormError();

  let hostValue = dom.serverHost.value.trim();
  let portRaw = dom.serverPort.value.trim();
  const sortRaw = dom.serverSort.value.trim();
  let nameValue = dom.serverName.value.trim();

  if (!hostValue) {
    showFormError("请填写服务器地址");
    dom.serverHost.focus();
    return;
  }
  if (portRaw !== "" && (!/^\d{1,5}$/.test(portRaw) || Number(portRaw) < 1 || Number(portRaw) > 65535)) {
    showFormError("端口需为 1 到 65535 之间的整数，或留空自动检测");
    dom.serverPort.focus();
    return;
  }
  const sortOrder = sortRaw === "" ? 0 : Number(sortRaw);
  if (!Number.isInteger(sortOrder)) {
    showFormError("排序需为整数");
    dom.serverSort.focus();
    return;
  }

  const editingId = state.editingId;
  if (!nameValue) {
    // 名称留空：先读取服务器信息，用 MOTD 第一行（或地址）自动填名。
    setFormBusy(true);
    try {
      const preview = await requestServerPreview();
      hostValue = preview.host || hostValue;
      portRaw =
        preview.port === null || preview.port === undefined ? "" : String(preview.port);
      nameValue = preview.suggestedName || preview.address || hostValue;
      dom.serverHost.value = hostValue;
      dom.serverPort.value = portRaw;
      dom.serverName.value = nameValue;
      renderPreview(preview);
    } catch (error) {
      if (isAuthError(error)) {
        dom.serverDialog.close();
        handleAuthFailure(error);
        return;
      }
      if (error.status === 400) {
        showFormError(error.message || "请检查地址与端口");
        setFormBusy(false);
        return;
      }
      nameValue = hostValue;
      dom.serverName.value = nameValue;
    }
  }

  const payload = {
    name: nameValue,
    host: hostValue,
    port: portRaw === "" ? null : Number(portRaw),
    note: dom.serverNote.value.trim(),
    sortOrder,
    visible: dom.serverVisible.checked,
  };

  setFormBusy(true);

  let saved = null;
  try {
    const data = await api(
      editingId === null ? "/api/admin/servers" : `/api/admin/servers/${editingId}`,
      {
        method: editingId === null ? "POST" : "PUT",
        body: JSON.stringify(payload),
      },
    );
    saved = data.server;
  } catch (error) {
    if (isAuthError(error)) {
      dom.serverDialog.close();
      handleAuthFailure(error);
      return;
    }
    showFormError(error.message || "保存失败，请稍后重试");
    setFormBusy(false);
    return;
  }

  dom.serverDialog.close();
  showToast(editingId === null ? "服务器已添加，正在检测…" : "修改已保存，正在重新检测…");
  await loadServers({ silent: true });

  if (saved?.id) {
    try {
      const checked = await api(`/api/admin/servers/${saved.id}/check`, { method: "POST" });
      const updated = checked.server;
      if (updated) {
        const index = state.servers.findIndex((item) => item.id === updated.id);
        if (index >= 0) state.servers[index] = updated;
        renderAdmin();
      }
      const status = updated?.status;
      const label = updated?.name || saved.name;
      if (status?.online) {
        showToast(`${label}：在线`);
      } else {
        showToast(`${label}：离线${status?.error ? `（${status.error}）` : ""}`, "error");
      }
    } catch (error) {
      if (isAuthError(error)) {
        handleAuthFailure(error);
        return;
      }
      showToast(error.message || "首次检测失败，可稍后手动点击检测", "error");
    }
  }

  setFormBusy(false);
}

// ---------------------------------------------------------------------------
// Delete dialog
// ---------------------------------------------------------------------------

function openDeleteDialog(server) {
  state.deletingId = server.id;
  dom.deleteTarget.textContent = `${server.name}（${server.address || server.host}）`;
  dom.deleteConfirm.disabled = false;
  dom.deleteConfirm.textContent = "确认删除";
  dom.deleteDialog.showModal();
}

async function confirmDelete() {
  if (state.deletingId === null || dom.deleteConfirm.disabled) return;
  const id = state.deletingId;
  dom.deleteConfirm.disabled = true;
  dom.deleteConfirm.textContent = "删除中…";
  try {
    await api(`/api/admin/servers/${id}`, { method: "DELETE" });
    dom.deleteDialog.close();
    state.deletingId = null;
    showToast("服务器已删除");
    await loadServers({ silent: true });
  } catch (error) {
    if (isAuthError(error)) {
      dom.deleteDialog.close();
      handleAuthFailure(error);
      return;
    }
    dom.deleteConfirm.disabled = false;
    dom.deleteConfirm.textContent = "确认删除";
    showToast(error.message || "删除失败，请稍后重试", "error");
  }
}

// ---------------------------------------------------------------------------
// Time, toast, clipboard
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function formatRelative(timestamp, now = Date.now()) {
  if (!isFiniteNumber(timestamp)) return "—";
  const diff = Math.max(0, now - timestamp);
  if (diff < 10_000) return "刚刚";
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp));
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
  }, 3200);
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
  dom.logoutButton.addEventListener("click", logout);
  dom.gateLogout.addEventListener("click", logout);

  dom.addServer.addEventListener("click", openAddDialog);
  dom.emptyAddButton.addEventListener("click", openAddDialog);
  dom.refreshAll.addEventListener("click", refreshAll);
  dom.noticeRetry.addEventListener("click", () => loadServers());

  dom.serverCancel.addEventListener("click", () => dom.serverDialog.close());
  dom.serverForm.addEventListener("submit", submitServerForm);
  dom.previewButton?.addEventListener("click", handlePreviewClick);
  dom.serverHost.addEventListener("input", hidePreview);
  dom.serverPort.addEventListener("input", hidePreview);
  dom.deleteCancel.addEventListener("click", () => dom.deleteDialog.close());
  dom.deleteConfirm.addEventListener("click", confirmDelete);

  // 带输入框的添加/编辑弹窗不允许点击背景误关闭，只能通过「取消」或 Esc 关闭；
  // 删除确认框没有输入内容，保留点击背景关闭。
  dom.deleteDialog.addEventListener("click", (event) => {
    if (event.target === dom.deleteDialog) dom.deleteDialog.close();
  });

  dom.list.addEventListener("click", async (event) => {
    const button = event.target instanceof Element ? event.target.closest("button[data-action]") : null;
    if (!button) return;
    const row = button.closest(".admin-server");
    const id = Number(row?.dataset.serverId);
    const server = state.servers.find((item) => item.id === id);
    if (!server) return;

    const action = button.dataset.action;
    if (action === "copy") {
      const address = button.dataset.address || server.address || server.host;
      const copied = await copyText(address);
      showToast(copied ? `已复制地址：${address}` : "复制失败，请手动复制", copied ? "info" : "error");
    } else if (action === "svg") {
      if (!server.visible) {
        showToast(
          "该服务器未公开展示，复制 SVG 链接前请先编辑并勾选「在公开状态页展示」",
          "error",
        );
        return;
      }
      const url = button.dataset.svgUrl || "";
      if (!url) return;
      const copied = await copyText(url);
      showToast(copied ? "已复制 SVG 状态图链接" : "复制失败，请手动复制", copied ? "info" : "error");
    } else if (action === "check") {
      checkOne(server, button);
    } else if (action === "edit") {
      openEditDialog(server);
    } else if (action === "delete") {
      openDeleteDialog(server);
    }
  });
}

function startTimers() {
  window.setInterval(updateRelativeTimes, 15_000);
}

function init() {
  bindEvents();
  startTimers();
  loadSession();
}

init();
