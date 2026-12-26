(function () {
  var KEY = "ohtoai-mcserver-theme";
  var COLORS = { dark: "#080d0a", light: "#f2f6ef" };

  function systemTheme() {
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    } catch (error) {
      return "dark";
    }
  }

  function storedTheme() {
    try {
      var value = localStorage.getItem(KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch (error) {
      return null;
    }
  }

  function updateButtons(theme) {
    var buttons = document.querySelectorAll("[data-theme-toggle]");
    for (var index = 0; index < buttons.length; index += 1) {
      var button = buttons[index];
      var next = theme === "dark" ? "浅色" : "深色";
      button.setAttribute("aria-label", "切换到" + next + "主题");
      button.setAttribute("title", "切换到" + next + "主题");
      button.setAttribute("aria-pressed", theme === "light" ? "true" : "false");
    }
  }

  function apply(theme, persist) {
    document.documentElement.dataset.theme = theme;
    var meta = document.getElementById("theme-color");
    if (meta) meta.setAttribute("content", COLORS[theme] || COLORS.dark);
    updateButtons(theme);
    if (persist) {
      try {
        localStorage.setItem(KEY, theme);
      } catch (error) {
        // 隐私模式下无法写入 localStorage，忽略即可。
      }
    }
  }

  function toggle() {
    var current = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    apply(current === "dark" ? "light" : "dark", true);
  }

  function bind() {
    updateButtons(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    var buttons = document.querySelectorAll("[data-theme-toggle]");
    for (var index = 0; index < buttons.length; index += 1) {
      buttons[index].addEventListener("click", toggle);
    }
  }

  apply(storedTheme() || systemTheme(), false);

  try {
    var query = window.matchMedia("(prefers-color-scheme: light)");
    var onChange = function (event) {
      if (!storedTheme()) apply(event.matches ? "light" : "dark", false);
    };
    if (query.addEventListener) query.addEventListener("change", onChange);
    else if (query.addListener) query.addListener(onChange);
  } catch (error) {
    // 老浏览器保持初始主题。
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }

  window.OhtoaiTheme = { toggle: toggle };
})();
