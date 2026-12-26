const n=`<!DOCTYPE html>
<html lang="zh-CN" data-initial-locale="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quick Start</title>
<style>
  :root {
    color-scheme: light dark;
    --fg: #171717;
    --bg: #fafafa;
    --line: color-mix(in srgb, var(--fg) 12%, transparent);
    --surface: color-mix(in srgb, var(--fg) 5.5%, transparent);
    --surface-hover: color-mix(in srgb, var(--fg) 11%, transparent);
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --fg: #fafafa;
      --bg: #171717;
    }
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --fg: #171717;
    --bg: #fafafa;
  }

  :root[data-theme="dark"] {
    color-scheme: dark;
    --fg: #fafafa;
    --bg: #171717;
  }

  html, body {
    background: transparent;
  }

  * {
    box-sizing: border-box;
  }

  body {
    margin: 0;
    padding: 16px 12px 18px;
    color: var(--fg);
    font: 13px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    overflow-y: auto;
  }

  #app {
    display: flex;
    flex-direction: column;
    gap: 8px;
    animation: rise .32s ease both;
  }

  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(5px);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  .hint {
    padding: 0 3px 2px;
    font-size: 11.5px;
    opacity: .6;
  }

  .cta {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 11px 12px;
    border: 0;
    border-radius: 10px;
    background: var(--fg);
    color: var(--bg);
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
    transition: opacity .15s ease, transform .12s ease;
  }

  .cta:hover {
    opacity: .9;
  }

  .cta:active {
    transform: scale(.985);
  }

  .cta .label {
    flex: 1;
    min-width: 0;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cta svg {
    flex: none;
  }

  .section {
    margin: 10px 3px 0;
    font-size: 11px;
    letter-spacing: .02em;
    opacity: .48;
  }

  .prompts {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .prompt {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 9px 10px;
    border: 1px solid transparent;
    border-radius: 10px;
    background: var(--surface);
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background .15s ease, border-color .15s ease;
  }

  .prompt:hover {
    background: var(--surface-hover);
    border-color: var(--line);
  }

  .prompt .txt {
    flex: 1;
    min-width: 0;
  }

  .prompt .go {
    flex: none;
    opacity: .32;
    transition: opacity .15s ease, transform .15s ease;
  }

  .prompt:hover .go {
    opacity: .65;
    transform: translateX(1px);
  }

  .note {
    display: flex;
    gap: 7px;
    margin-top: 12px;
    padding-top: 11px;
    border-top: 1px solid var(--line);
    font-size: 11.5px;
    line-height: 1.5;
    opacity: .64;
  }

  .note svg {
    flex: none;
    margin-top: 2px;
    opacity: .8;
  }

  .note b {
    font-weight: 600;
  }

  #app.busy .cta,
  #app.busy .prompt {
    pointer-events: none;
    opacity: .55;
  }

  @media (prefers-reduced-motion: reduce) {
    #app {
      animation: none;
    }
    .cta,
    .prompt,
    .prompt .go {
      transition: none;
    }
  }
</style>
</head>
<body>
  <div id="app">
    <div class="hint" id="hint"></div>

    <button class="cta" id="cta" type="button">
      <span class="label" id="ctaLabel"></span>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 12h13M12 5l7 7-7 7"/>
      </svg>
    </button>

    <div class="section" id="sectionTitle"></div>
    <div class="prompts" id="prompts"></div>

    <div class="note">
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="8" cy="15" r="4"/><path d="M10.8 12.2 20 3M16 7l3 3"/>
      </svg>
      <div id="noteText"></div>
    </div>
  </div>

<script>
(function () {
  "use strict";

  const STATE_FILE = "quick-start/state.data.json";
  const STATE_KEY = "binding";

  const COPY = {
    "zh-CN": {
      title: "快速开始",
      hint: "改主题、写页面、做挂件——说一声就动手",
      cta: "和小助手对话",
      section: "试试这些",
      sessionTitle: "快速开始",
      notePrefix: "首次对话前，请先点左下角 ",
      noteHighlight: "设置",
      noteSuffix: " 登录账号或手动添加 API Key。",
      busyToast: "小助手正在回复中，请稍候再试",
      noAgentToast: "当前空间还没有可用的 Agent，请先新建一个 Agent",
      openFailedToast: "没能打开对话，请稍后再试",
      sendFailedToast: "没能发送消息，请稍后再试",
      prompts: [
        {
          label: "帮我换一个新粗野主义风格的主题",
          prompt: "帮我给当前空间换一套新粗野主义风格的主题并直接应用，也顺便把左侧的快速开始侧边面板一起换成同样的风格。不要只改颜色，要有明显的复古粗黑描边、硬朗的实心偏移阴影、高饱和撞色点缀（比如明黄、珊瑚粉配暖白底），按钮和卡片要有漫画贴纸般的实体按下感，整体做到一眼像换了个软件。",
        },
        {
          label: "帮我做一个本地待办清单小应用",
          prompt: "帮我做一个简洁好用的待办清单，支持勾选、添加、删除并保存记录，做好后直接打开。",
        },
        {
          label: "做一个小巧的番茄钟放到悬浮挂件",
          prompt: "帮我做一个小巧简洁的番茄钟，尺寸做得小一点、界面尽量紧凑，做好后作为浮动挂件放在屏幕右上方。",
        },
        {
          label: "给右下角的悬浮小助手换个造型",
          prompt: "帮我把右下角的悬浮小助手换一个更有创意、更可爱的造型和气泡样式，保留它原本点击对话和切换灵感气泡的功能。",
        },
        {
          label: "给这个空间做一个好看的首页",
          prompt: "帮我给这个空间做一个好看的首页，放上几个常用快捷入口，并设为空间首页。",
        },
      ],
    },
    "zh-TW": {
      title: "快速開始",
      hint: "換主題、寫頁面、做掛件——說一聲就動手",
      cta: "和小助手對話",
      section: "試試這些",
      sessionTitle: "快速開始",
      notePrefix: "首次對話前，請先點左下角 ",
      noteHighlight: "設定",
      noteSuffix: " 登入帳號或手動新增 API Key。",
      busyToast: "小助手正在回覆中，請稍後再試",
      noAgentToast: "目前空間還沒有可用的 Agent，請先建立一個 Agent",
      openFailedToast: "無法開啟對話，請稍後再試",
      sendFailedToast: "無法傳送訊息，請稍後再試",
      prompts: [
        {
          label: "幫我換一個新粗野主義風格的主題",
          prompt: "幫我為目前空間換一套新粗野主義風格的主題並直接套用，也順便把左側的快速開始側邊面板一起換成同樣的風格。不要只改顏色，要有明顯的復古粗黑描邊、硬朗的實心偏移陰影、高飽和撞色點綴（例如明黃、珊瑚粉配暖白底），按鈕與卡片要有漫畫貼紙般的實體按下感，整體做到一眼像換了個軟體。",
        },
        {
          label: "幫我做一個本地待辦清單小應用",
          prompt: "幫我做一個簡潔好用的待辦清單，支援勾選、新增、刪除並保存紀錄，做好後直接開啟。",
        },
        {
          label: "做一個小巧的番茄鐘放到懸浮掛件",
          prompt: "幫我做一個小巧簡潔的番茄鐘，尺寸做小一點、介面盡量緊湊，做好後作為浮動掛件放在畫面右上方。",
        },
        {
          label: "幫右下角的懸浮小助手換個造型",
          prompt: "幫我把右下角的懸浮小助手換一個更有創意、更可愛的造型和氣泡樣式，保留它原本點擊對話和切換靈感氣泡的功能。",
        },
        {
          label: "為這個空間做一個好看的首頁",
          prompt: "幫我為這個空間做一個好看的首頁，放上幾個常用快捷入口，並設為空間首頁。",
        },
      ],
    },
    en: {
      title: "Quick Start",
      hint: "Themes, pages, floating widgets — just ask",
      cta: "Chat with Assistant",
      section: "Try these",
      sessionTitle: "Quick Start",
      notePrefix: "Before chatting, open ",
      noteHighlight: "Settings",
      noteSuffix: " at the bottom-left to sign in or add an API key.",
      busyToast: "Assistant is still replying, please wait a moment",
      noAgentToast: "No available agent in this space. Create an agent first.",
      openFailedToast: "Couldn't open the conversation, please try again",
      sendFailedToast: "Couldn't send the message, please try again",
      prompts: [
        {
          label: "Switch to a Neo-Brutalist theme",
          prompt: "Create and apply a Neo-Brutalist theme for this space right away, and restyle the Quick Start side panel to match. Don't just change colors—give it bold ink-black outlines, crisp solid offset shadows, vibrant high-contrast accents (like bright yellow and coral pink on warm off-white), and tactile comic-sticker button press feedback so the whole app feels completely transformed.",
        },
        {
          label: "Create a local to-do list mini app",
          prompt: "Build a clean to-do list where I can add, check off, delete, and save items, then open it for me.",
        },
        {
          label: "Make a compact Pomodoro floating widget",
          prompt: "Build a compact, minimal Pomodoro timer with a small, tight layout, then add it as a floating widget in the top-right corner.",
        },
        {
          label: "Give the floating assistant a fresh new look",
          prompt: "Give the floating assistant in the bottom-right corner a more creative, cute character and speech bubble look while keeping its click-to-chat and rotating idea bubbles.",
        },
        {
          label: "Build a sleek home page for this space",
          prompt: "Build a polished home page for this space with handy quick shortcuts, and set it as the space home page.",
        },
      ],
    },
  };

  const appEl = document.getElementById("app");
  const hintEl = document.getElementById("hint");
  const ctaEl = document.getElementById("cta");
  const ctaLabelEl = document.getElementById("ctaLabel");
  const sectionTitleEl = document.getElementById("sectionTitle");
  const promptsEl = document.getElementById("prompts");
  const noteTextEl = document.getElementById("noteText");

  let currentLocale = normalizeLocale(document.documentElement.getAttribute("data-initial-locale"));
  let cachedBinding = null;
  let inFlight = null;

  function normalizeLocale(raw) {
    const val = String(raw || "").trim().toLowerCase();
    if (val.startsWith("en")) return "en";
    if (val === "zh-tw" || val === "zh-hk" || val === "zh-mo" || val.includes("hant")) return "zh-TW";
    return "zh-CN";
  }

  function t() {
    return COPY[currentLocale] || COPY["zh-CN"];
  }

  function setBusy(busy) {
    appEl.classList.toggle("busy", busy);
    ctaEl.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function render() {
    const c = t();
    document.documentElement.lang = currentLocale;
    document.title = c.title;
    hintEl.textContent = c.hint;
    ctaLabelEl.textContent = c.cta;
    sectionTitleEl.textContent = c.section;

    noteTextEl.textContent = "";
    noteTextEl.appendChild(document.createTextNode(c.notePrefix));
    const bold = document.createElement("b");
    bold.textContent = c.noteHighlight;
    noteTextEl.appendChild(bold);
    noteTextEl.appendChild(document.createTextNode(c.noteSuffix));

    promptsEl.textContent = "";
    c.prompts.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "prompt";
      btn.setAttribute("data-prompt-index", String(index));

      const txt = document.createElement("span");
      txt.className = "txt";
      txt.textContent = item.label;
      btn.appendChild(txt);

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "go");
      svg.setAttribute("width", "14");
      svg.setAttribute("height", "14");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M9 6l6 6-6 6");
      svg.appendChild(path);
      btn.appendChild(svg);

      btn.addEventListener("click", () => {
        void handleSendPrompt(item.prompt);
      });
      promptsEl.appendChild(btn);
    });
  }

  function getSdk() {
    return window.spherse || window.Spherse || null;
  }

  function toast(variant, message) {
    const sdk = getSdk();
    if (!sdk || !sdk.toast) return;
    try {
      sdk.toast({ variant, message });
    } catch (_) {}
  }

  function pickList(res) {
    if (Array.isArray(res)) return res;
    if (res && typeof res === "object") {
      for (const key of ["items", "agents", "sessions", "data"]) {
        if (Array.isArray(res[key])) return res[key];
      }
    }
    return [];
  }

  function normalizeBinding(val) {
    if (!val || typeof val !== "object") return null;
    const agentId = typeof val.agentId === "string" && val.agentId ? val.agentId : "";
    const sessionId = typeof val.sessionId === "string" && val.sessionId ? val.sessionId : "";
    if (!agentId && !sessionId) return null;
    return {
      ...(agentId ? { agentId } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
  }

  async function readBinding(sdk) {
    try {
      const value = await sdk.data.get({ file: STATE_FILE, key: STATE_KEY });
      cachedBinding = normalizeBinding(value);
      return cachedBinding;
    } catch (_) {
      return cachedBinding;
    }
  }

  async function writeBinding(sdk, binding) {
    cachedBinding = binding;
    try {
      await sdk.data.set({ file: STATE_FILE, key: STATE_KEY, value: binding });
    } catch (_) {}
  }

  async function resolveAgent(sdk, preferredAgentId) {
    const list = pickList(await sdk.api.agents.list()).filter((a) => a && typeof a.id === "string" && a.id);
    if (!list.length) return null;
    if (preferredAgentId) {
      const exact = list.find((a) => a.id === preferredAgentId);
      if (exact) return exact;
    }
    return (
      list.find((a) => typeof a.slug === "string" && a.slug.startsWith("assistant-")) ||
      list[0]
    );
  }

  async function sessionExists(sdk, binding) {
    try {
      const s = await sdk.api.sessions.get(binding.agentId, binding.sessionId);
      return Boolean(s && (s.id || s.sessionId));
    } catch (_) {
      return false;
    }
  }

  async function resolveExistingBoundSession(sdk) {
    const existing = await readBinding(sdk);
    if (existing && existing.agentId && existing.sessionId && (await sessionExists(sdk, existing))) {
      return existing;
    }
    return {
      existing: null,
      preferredAgentId: existing && existing.agentId ? existing.agentId : null,
    };
  }

  function errorCodeOf(err) {
    if (!err) return "";
    if (typeof err === "string") return err;
    if (typeof err.message === "string") return err.message;
    return String(err);
  }

  function runExclusive(task) {
    if (inFlight) return inFlight;
    setBusy(true);
    inFlight = Promise.resolve()
      .then(task)
      .finally(() => {
        inFlight = null;
        setBusy(false);
      });
    return inFlight;
  }

  function handleOpenConversation() {
    return runExclusive(async () => {
      const sdk = getSdk();
      if (!sdk) return;
      try {
        const resolved = await resolveExistingBoundSession(sdk);
        if (resolved && resolved.sessionId) {
          sdk.openSession(resolved.sessionId);
          return;
        }
        const agent = await resolveAgent(sdk, resolved ? resolved.preferredAgentId : null);
        if (!agent) {
          toast("warning", t().noAgentToast);
          return;
        }
        const created = await sdk.createSession({
          agentId: agent.id,
          name: t().sessionTitle,
        });
        await writeBinding(sdk, { agentId: agent.id, sessionId: created.sessionId });
      } catch (_) {
        toast("error", t().openFailedToast);
      }
    });
  }

  function handleSendPrompt(promptText) {
    if (!promptText) return;
    return runExclusive(async () => {
      const sdk = getSdk();
      if (!sdk) return;
      try {
        const resolved = await resolveExistingBoundSession(sdk);
        if (!resolved || !resolved.sessionId) {
          const agent = await resolveAgent(sdk, resolved ? resolved.preferredAgentId : null);
          if (!agent) {
            toast("warning", t().noAgentToast);
            return;
          }
          const created = await sdk.createSession({
            agentId: agent.id,
            message: promptText,
            name: t().sessionTitle,
          });
          await writeBinding(sdk, { agentId: agent.id, sessionId: created.sessionId });
          return;
        }
        try {
          await sdk.sendMessage({
            sessionId: resolved.sessionId,
            message: promptText,
            open: true,
          });
        } catch (err) {
          const code = errorCodeOf(err);
          if (code.includes("session_busy")) {
            toast("info", t().busyToast);
            return;
          }
          if (code.includes("session_not_found")) {
            cachedBinding = resolved.agentId ? { agentId: resolved.agentId } : null;
            const agent = await resolveAgent(sdk, resolved.agentId);
            if (!agent) {
              toast("warning", t().noAgentToast);
              return;
            }
            const recreated = await sdk.createSession({
              agentId: agent.id,
              message: promptText,
              name: t().sessionTitle,
            });
            await writeBinding(sdk, { agentId: agent.id, sessionId: recreated.sessionId });
            return;
          }
          throw err;
        }
      } catch (_) {
        toast("error", t().sendFailedToast);
      }
    });
  }

  function applyHost(host) {
    if (!host || typeof host !== "object") return;
    if (host.colorScheme === "light" || host.colorScheme === "dark") {
      document.documentElement.dataset.theme = host.colorScheme;
    }
    const nextLocale = normalizeLocale(host.locale);
    if (nextLocale !== currentLocale) {
      currentLocale = nextLocale;
      render();
    }
  }

  function initSdk() {
    const sdk = getSdk();
    if (!sdk) return;
    try {
      sdk.events.on("host:change", applyHost);
    } catch (_) {}
    try {
      sdk.getHost().then(applyHost).catch(() => {});
    } catch (_) {}
    try {
      sdk.events.on("file:update", { path: STATE_FILE }, () => {
        void readBinding(sdk);
      });
    } catch (_) {}
    try {
      sdk.events.on("session:update", (ev) => {
        if (ev && ev.action === "deleted" && cachedBinding && ev.sessionId === cachedBinding.sessionId) {
          cachedBinding = cachedBinding.agentId ? { agentId: cachedBinding.agentId } : null;
        }
      });
    } catch (_) {}
    void readBinding(sdk);
  }

  ctaEl.addEventListener("click", () => {
    void handleOpenConversation();
  });

  render();
  if (getSdk()) {
    initSdk();
  } else {
    window.addEventListener("load", initSdk, { once: true });
  }
})();
<\/script>
</body>
</html>
`,e=`<!DOCTYPE html>
<html lang="zh-CN" data-initial-locale="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quick Start Assistant</title>
<style>
  :root {
    color-scheme: light dark;
    --fg: #171717;
    --bubble-bg: rgba(255, 255, 255, 0.96);
    --bubble-border: rgba(23, 23, 23, 0.12);
    --bubble-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
    --avatar-bg: #171717;
    --avatar-fg: #fafafa;
    --avatar-ring: rgba(23, 23, 23, 0.16);
    --avatar-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
    --dismiss-hover: rgba(23, 23, 23, 0.08);
  }

  @media (prefers-color-scheme: dark) {
    :root:not([data-theme="light"]) {
      --fg: #fafafa;
      --bubble-bg: rgba(38, 38, 38, 0.96);
      --bubble-border: rgba(255, 255, 255, 0.14);
      --bubble-shadow: 0 4px 12px rgba(0, 0, 0, 0.42);
      --avatar-bg: #fafafa;
      --avatar-fg: #171717;
      --avatar-ring: rgba(255, 255, 255, 0.2);
      --avatar-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
      --dismiss-hover: rgba(255, 255, 255, 0.12);
    }
  }

  :root[data-theme="light"] {
    color-scheme: light;
    --fg: #171717;
    --bubble-bg: rgba(255, 255, 255, 0.96);
    --bubble-border: rgba(23, 23, 23, 0.12);
    --bubble-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
    --avatar-bg: #171717;
    --avatar-fg: #fafafa;
    --avatar-ring: rgba(23, 23, 23, 0.16);
    --avatar-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
    --dismiss-hover: rgba(23, 23, 23, 0.08);
  }

  :root[data-theme="dark"] {
    color-scheme: dark;
    --fg: #fafafa;
    --bubble-bg: rgba(38, 38, 38, 0.96);
    --bubble-border: rgba(255, 255, 255, 0.14);
    --bubble-shadow: 0 4px 12px rgba(0, 0, 0, 0.42);
    --avatar-bg: #fafafa;
    --avatar-fg: #171717;
    --avatar-ring: rgba(255, 255, 255, 0.2);
    --avatar-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
    --dismiss-hover: rgba(255, 255, 255, 0.12);
  }

  html, body {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    background: transparent;
    overflow: hidden;
  }

  * {
    box-sizing: border-box;
  }

  body {
    color: var(--fg);
    font: 12.5px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
    user-select: none;
  }

  #widget {
    width: 100%;
    height: 100%;
    padding: 16px 18px 22px 18px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    justify-content: flex-end;
    gap: 10px;
  }

  .bubble-shell {
    position: relative;
    max-width: 100%;
    display: flex;
    align-items: center;
    gap: 2px;
    border-radius: 14px;
    border: 1px solid var(--bubble-border);
    background: var(--bubble-bg);
    box-shadow: var(--bubble-shadow);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    transition: opacity .22s ease, transform .22s ease;
  }

  .bubble-shell.hidden {
    opacity: 0;
    visibility: hidden;
    transform: translateY(6px) scale(.96);
    pointer-events: none;
  }

  .bubble-shell.swapping {
    opacity: 0;
    transform: translateY(3px);
  }

  .bubble-shell::after {
    content: "";
    position: absolute;
    right: 19px;
    bottom: -5px;
    width: 9px;
    height: 9px;
    background: var(--bubble-bg);
    border-right: 1px solid var(--bubble-border);
    border-bottom: 1px solid var(--bubble-border);
    transform: rotate(45deg);
    pointer-events: none;
  }

  .bubble-action {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 8px 6px 8px 11px;
    border: 0;
    border-radius: 13px 0 0 13px;
    background: transparent;
    color: var(--fg);
    font: inherit;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
  }

  .bubble-action:focus-visible,
  .bubble-dismiss:focus-visible,
  .avatar-btn:focus-visible,
  .reopen-chip:focus-visible {
    outline: 2px solid var(--fg);
    outline-offset: 1px;
  }

  .bubble-text {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .bubble-go {
    flex: none;
    opacity: .45;
    transition: transform .15s ease, opacity .15s ease;
  }

  .bubble-action:hover .bubble-go {
    opacity: .85;
    transform: translateX(1px);
  }

  .bubble-dismiss {
    flex: none;
    width: 24px;
    height: 24px;
    margin-right: 4px;
    padding: 0;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--fg);
    opacity: .45;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background .15s ease, opacity .15s ease;
  }

  .bubble-dismiss:hover {
    opacity: .9;
    background: var(--dismiss-hover);
  }

  .dock {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .reopen-chip {
    display: none;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid var(--bubble-border);
    background: var(--bubble-bg);
    color: var(--fg);
    font: inherit;
    font-size: 11px;
    box-shadow: var(--bubble-shadow);
    cursor: pointer;
    opacity: .88;
    transition: opacity .15s ease, transform .15s ease;
  }

  .reopen-chip.visible {
    display: inline-flex;
  }

  .reopen-chip:hover {
    opacity: 1;
    transform: translateY(-1px);
  }

  .avatar-btn {
    position: relative;
    flex: none;
    width: 48px;
    height: 48px;
    padding: 0;
    border: 1px solid var(--avatar-ring);
    border-radius: 999px;
    background: var(--avatar-bg);
    color: var(--avatar-fg);
    box-shadow: var(--avatar-shadow);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform .16s ease, opacity .16s ease;
  }

  .avatar-btn svg {
    animation: floaty 3.6s ease-in-out infinite;
  }

  .avatar-btn:hover {
    transform: scale(1.06);
  }

  .avatar-btn:active {
    transform: scale(.96);
  }

  @keyframes floaty {
    0%, 100% {
      transform: translateY(0);
    }
    50% {
      transform: translateY(-2.5px);
    }
  }

  #widget.busy .bubble-action,
  #widget.busy .avatar-btn {
    pointer-events: none;
    opacity: .6;
  }

  @media (prefers-reduced-motion: reduce) {
    .avatar-btn svg {
      animation: none;
    }
    .bubble-shell,
    .bubble-go,
    .bubble-dismiss,
    .avatar-btn,
    .reopen-chip {
      transition: none;
    }
  }
</style>
</head>
<body>
  <div id="widget">
    <div class="bubble-shell" id="bubbleShell">
      <button class="bubble-action" id="bubbleAction" type="button">
        <span class="bubble-text" id="bubbleText"></span>
        <svg class="bubble-go" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6"/>
        </svg>
      </button>
      <button class="bubble-dismiss" id="bubbleDismiss" type="button">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12"/>
        </svg>
      </button>
    </div>

    <div class="dock">
      <button class="reopen-chip" id="reopenChip" type="button"></button>
      <button class="avatar-btn" id="avatarBtn" type="button">
        <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M16 4.5v3" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
          <circle cx="16" cy="3.5" r="1.8" fill="currentColor"/>
          <rect x="6" y="8.5" width="20" height="17" rx="8.5" stroke="currentColor" stroke-width="2.2"/>
          <circle cx="12.2" cy="16.2" r="1.8" fill="currentColor"/>
          <circle cx="19.8" cy="16.2" r="1.8" fill="currentColor"/>
          <path d="M13 20.5c1 .9 2 .9 3 .9s2 0 3-.9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </button>
    </div>
  </div>

<script>
(function () {
  "use strict";

  const STATE_FILE = "quick-start/state.data.json";
  const STATE_KEY = "binding";
  const ROTATE_MS = 5500;
  const SWAP_MS = 180;

  const COPY = {
    "zh-CN": {
      title: "小助手",
      avatarLabel: "打开小助手对话",
      dismissLabel: "收起灵感气泡",
      reopenLabel: "灵感",
      sessionTitle: "快速开始",
      busyToast: "小助手正在回复中，请稍候再试",
      noAgentToast: "当前空间还没有可用的 Agent，请先新建一个 Agent",
      openFailedToast: "没能打开对话，请稍后再试",
      sendFailedToast: "没能发送消息，请稍后再试",
      bubbles: [
        {
          short: "✨ 换个新粗野主义主题？",
          prompt: "帮我给当前空间换一套新粗野主义风格的主题并直接应用，也顺便把左侧的快速开始侧边面板一起换成同样的风格。不要只改颜色，要有明显的复古粗黑描边、硬朗的实心偏移阴影、高饱和撞色点缀（比如明黄、珊瑚粉配暖白底），按钮和卡片要有漫画贴纸般的实体按下感，整体做到一眼像换了个软件。",
        },
        {
          short: "✅ 建个本地待办清单",
          prompt: "帮我做一个简洁好用的待办清单，支持勾选、添加、删除并保存记录，做好后直接打开。",
        },
        {
          short: "🍅 加个小巧的番茄钟挂件",
          prompt: "帮我做一个小巧简洁的番茄钟，尺寸做得小一点、界面尽量紧凑，做好后作为浮动挂件放在屏幕右上方。",
        },
        {
          short: "🎨 给小助手换个新造型",
          prompt: "帮我把右下角的悬浮小助手换一个更有创意、更可爱的造型和气泡样式，保留它原本点击对话和切换灵感气泡的功能。",
        },
        {
          short: "🏠 做一个好看的首页",
          prompt: "帮我给这个空间做一个好看的首页，放上几个常用快捷入口，并设为空间首页。",
        },
      ],
    },
    "zh-TW": {
      title: "小助手",
      avatarLabel: "開啟小助手對話",
      dismissLabel: "收合靈感氣泡",
      reopenLabel: "靈感",
      sessionTitle: "快速開始",
      busyToast: "小助手正在回覆中，請稍後再試",
      noAgentToast: "目前空間還沒有可用的 Agent，請先建立一個 Agent",
      openFailedToast: "無法開啟對話，請稍後再試",
      sendFailedToast: "無法傳送訊息，請稍後再試",
      bubbles: [
        {
          short: "✨ 換個新粗野主義主題？",
          prompt: "幫我為目前空間換一套新粗野主義風格的主題並直接套用，也順便把左側的快速開始側邊面板一起換成同樣的風格。不要只改顏色，要有明顯的復古粗黑描邊、硬朗的實心偏移陰影、高飽和撞色點綴（例如明黃、珊瑚粉配暖白底），按鈕與卡片要有漫畫貼紙般的實體按下感，整體做到一眼像換了個軟體。",
        },
        {
          short: "✅ 建個本地待辦清單",
          prompt: "幫我做一個簡潔好用的待辦清單，支援勾選、新增、刪除並保存紀錄，做好後直接開啟。",
        },
        {
          short: "🍅 加個小巧的番茄鐘掛件",
          prompt: "幫我做一個小巧簡潔的番茄鐘，尺寸做小一點、介面盡量緊湊，做好後作為浮動掛件放在畫面右上方。",
        },
        {
          short: "🎨 幫小助手換個新造型",
          prompt: "幫我把右下角的懸浮小助手換一個更有創意、更可愛的造型和氣泡樣式，保留它原本點擊對話和切換靈感氣泡的功能。",
        },
        {
          short: "🏠 做一個好看的首頁",
          prompt: "幫我為這個空間做一個好看的首頁，放上幾個常用快捷入口，並設為空間首頁。",
        },
      ],
    },
    en: {
      title: "Assistant",
      avatarLabel: "Open Assistant chat",
      dismissLabel: "Hide prompt bubble",
      reopenLabel: "Ideas",
      sessionTitle: "Quick Start",
      busyToast: "Assistant is still replying, please wait a moment",
      noAgentToast: "No available agent in this space. Create an agent first.",
      openFailedToast: "Couldn't open the conversation, please try again",
      sendFailedToast: "Couldn't send the message, please try again",
      bubbles: [
        {
          short: "✨ Try a Neo-Brutalist theme?",
          prompt: "Create and apply a Neo-Brutalist theme for this space right away, and restyle the Quick Start side panel to match. Don't just change colors—give it bold ink-black outlines, crisp solid offset shadows, vibrant high-contrast accents (like bright yellow and coral pink on warm off-white), and tactile comic-sticker button press feedback so the whole app feels completely transformed.",
        },
        {
          short: "✅ Make a local to-do app",
          prompt: "Build a clean to-do list where I can add, check off, delete, and save items, then open it for me.",
        },
        {
          short: "🍅 Add a mini Pomodoro widget",
          prompt: "Build a compact, minimal Pomodoro timer with a small, tight layout, then add it as a floating widget in the top-right corner.",
        },
        {
          short: "🎨 Restyle this assistant",
          prompt: "Give the floating assistant in the bottom-right corner a more creative, cute character and speech bubble look while keeping its click-to-chat and rotating idea bubbles.",
        },
        {
          short: "🏠 Build a sleek home page",
          prompt: "Build a polished home page for this space with handy quick shortcuts, and set it as the space home page.",
        },
      ],
    },
  };

  const widgetEl = document.getElementById("widget");
  const bubbleShellEl = document.getElementById("bubbleShell");
  const bubbleActionEl = document.getElementById("bubbleAction");
  const bubbleTextEl = document.getElementById("bubbleText");
  const bubbleDismissEl = document.getElementById("bubbleDismiss");
  const reopenChipEl = document.getElementById("reopenChip");
  const avatarBtnEl = document.getElementById("avatarBtn");

  let currentLocale = normalizeLocale(document.documentElement.getAttribute("data-initial-locale"));
  let currentIndex = 0;
  let dismissed = false;
  let paused = false;
  let rotateTimer = null;
  let swapTimer = null;
  let cachedBinding = null;
  let inFlight = null;

  function normalizeLocale(raw) {
    const val = String(raw || "").trim().toLowerCase();
    if (val.startsWith("en")) return "en";
    if (val === "zh-tw" || val === "zh-hk" || val === "zh-mo" || val.includes("hant")) return "zh-TW";
    return "zh-CN";
  }

  function t() {
    return COPY[currentLocale] || COPY["zh-CN"];
  }

  function currentBubble() {
    const list = t().bubbles;
    return list[currentIndex % list.length];
  }

  function setBusy(busy) {
    widgetEl.classList.toggle("busy", busy);
    avatarBtnEl.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function render() {
    const c = t();
    const item = currentBubble();
    document.documentElement.lang = currentLocale;
    document.title = c.title;
    bubbleTextEl.textContent = item.short;
    bubbleDismissEl.setAttribute("aria-label", c.dismissLabel);
    bubbleDismissEl.setAttribute("title", c.dismissLabel);
    avatarBtnEl.setAttribute("aria-label", c.avatarLabel);
    avatarBtnEl.setAttribute("title", c.avatarLabel);
    reopenChipEl.textContent = c.reopenLabel;
    bubbleShellEl.classList.toggle("hidden", dismissed);
    bubbleShellEl.setAttribute("aria-hidden", dismissed ? "true" : "false");
    bubbleShellEl.inert = dismissed;
    bubbleActionEl.tabIndex = dismissed ? -1 : 0;
    bubbleDismissEl.tabIndex = dismissed ? -1 : 0;
    reopenChipEl.classList.toggle("visible", dismissed);
  }

  function scheduleRotate() {
    if (rotateTimer) {
      clearInterval(rotateTimer);
      rotateTimer = null;
    }
    if (swapTimer) {
      clearTimeout(swapTimer);
      swapTimer = null;
    }
    bubbleShellEl.classList.remove("swapping");
    if (dismissed) return;
    rotateTimer = setInterval(() => {
      if (paused || dismissed || document.hidden) return;
      bubbleShellEl.classList.add("swapping");
      if (swapTimer) clearTimeout(swapTimer);
      swapTimer = setTimeout(() => {
        swapTimer = null;
        currentIndex = (currentIndex + 1) % t().bubbles.length;
        bubbleTextEl.textContent = currentBubble().short;
        bubbleShellEl.classList.remove("swapping");
      }, SWAP_MS);
    }, ROTATE_MS);
  }

  function getSdk() {
    return window.spherse || window.Spherse || null;
  }

  function toast(variant, message) {
    const sdk = getSdk();
    if (!sdk || !sdk.toast) return;
    try {
      sdk.toast({ variant, message });
    } catch (_) {}
  }

  function pickList(res) {
    if (Array.isArray(res)) return res;
    if (res && typeof res === "object") {
      for (const key of ["items", "agents", "sessions", "data"]) {
        if (Array.isArray(res[key])) return res[key];
      }
    }
    return [];
  }

  function normalizeBinding(val) {
    if (!val || typeof val !== "object") return null;
    const agentId = typeof val.agentId === "string" && val.agentId ? val.agentId : "";
    const sessionId = typeof val.sessionId === "string" && val.sessionId ? val.sessionId : "";
    if (!agentId && !sessionId) return null;
    return {
      ...(agentId ? { agentId } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
  }

  async function readBinding(sdk) {
    try {
      const value = await sdk.data.get({ file: STATE_FILE, key: STATE_KEY });
      cachedBinding = normalizeBinding(value);
      return cachedBinding;
    } catch (_) {
      return cachedBinding;
    }
  }

  async function writeBinding(sdk, binding) {
    cachedBinding = binding;
    try {
      await sdk.data.set({ file: STATE_FILE, key: STATE_KEY, value: binding });
    } catch (_) {}
  }

  async function resolveAgent(sdk, preferredAgentId) {
    const list = pickList(await sdk.api.agents.list()).filter((a) => a && typeof a.id === "string" && a.id);
    if (!list.length) return null;
    if (preferredAgentId) {
      const exact = list.find((a) => a.id === preferredAgentId);
      if (exact) return exact;
    }
    return (
      list.find((a) => typeof a.slug === "string" && a.slug.startsWith("assistant-")) ||
      list[0]
    );
  }

  async function sessionExists(sdk, binding) {
    try {
      const s = await sdk.api.sessions.get(binding.agentId, binding.sessionId);
      return Boolean(s && (s.id || s.sessionId));
    } catch (_) {
      return false;
    }
  }

  async function resolveExistingBoundSession(sdk) {
    const existing = await readBinding(sdk);
    if (existing && existing.agentId && existing.sessionId && (await sessionExists(sdk, existing))) {
      return existing;
    }
    return {
      existing: null,
      preferredAgentId: existing && existing.agentId ? existing.agentId : null,
    };
  }

  function errorCodeOf(err) {
    if (!err) return "";
    if (typeof err === "string") return err;
    if (typeof err.message === "string") return err.message;
    return String(err);
  }

  function runExclusive(task) {
    if (inFlight) return inFlight;
    setBusy(true);
    inFlight = Promise.resolve()
      .then(task)
      .finally(() => {
        inFlight = null;
        setBusy(false);
      });
    return inFlight;
  }

  function handleOpenConversation() {
    return runExclusive(async () => {
      const sdk = getSdk();
      if (!sdk) return;
      try {
        const resolved = await resolveExistingBoundSession(sdk);
        if (resolved && resolved.sessionId) {
          sdk.openSession(resolved.sessionId);
          return;
        }
        const agent = await resolveAgent(sdk, resolved ? resolved.preferredAgentId : null);
        if (!agent) {
          toast("warning", t().noAgentToast);
          return;
        }
        const created = await sdk.createSession({
          agentId: agent.id,
          name: t().sessionTitle,
        });
        await writeBinding(sdk, { agentId: agent.id, sessionId: created.sessionId });
      } catch (_) {
        toast("error", t().openFailedToast);
      }
    });
  }

  function handleBubbleClick() {
    const promptText = currentBubble().prompt;
    if (!promptText) return;
    return runExclusive(async () => {
      const sdk = getSdk();
      if (!sdk) return;
      try {
        const resolved = await resolveExistingBoundSession(sdk);
        if (!resolved || !resolved.sessionId) {
          const agent = await resolveAgent(sdk, resolved ? resolved.preferredAgentId : null);
          if (!agent) {
            toast("warning", t().noAgentToast);
            return;
          }
          const created = await sdk.createSession({
            agentId: agent.id,
            message: promptText,
            name: t().sessionTitle,
          });
          await writeBinding(sdk, { agentId: agent.id, sessionId: created.sessionId });
          return;
        }
        try {
          await sdk.sendMessage({
            sessionId: resolved.sessionId,
            message: promptText,
            open: true,
          });
        } catch (err) {
          const code = errorCodeOf(err);
          if (code.includes("session_busy")) {
            toast("info", t().busyToast);
            return;
          }
          if (code.includes("session_not_found")) {
            cachedBinding = resolved.agentId ? { agentId: resolved.agentId } : null;
            const agent = await resolveAgent(sdk, resolved.agentId);
            if (!agent) {
              toast("warning", t().noAgentToast);
              return;
            }
            const recreated = await sdk.createSession({
              agentId: agent.id,
              message: promptText,
              name: t().sessionTitle,
            });
            await writeBinding(sdk, { agentId: agent.id, sessionId: recreated.sessionId });
            return;
          }
          throw err;
        }
      } catch (_) {
        toast("error", t().sendFailedToast);
      }
    });
  }

  function applyHost(host) {
    if (!host || typeof host !== "object") return;
    if (host.colorScheme === "light" || host.colorScheme === "dark") {
      document.documentElement.dataset.theme = host.colorScheme;
    }
    const nextLocale = normalizeLocale(host.locale);
    if (nextLocale !== currentLocale) {
      currentLocale = nextLocale;
      render();
    }
  }

  function initSdk() {
    const sdk = getSdk();
    if (!sdk) return;
    try {
      sdk.events.on("host:change", applyHost);
    } catch (_) {}
    try {
      sdk.getHost().then(applyHost).catch(() => {});
    } catch (_) {}
    try {
      sdk.events.on("file:update", { path: STATE_FILE }, () => {
        void readBinding(sdk);
      });
    } catch (_) {}
    try {
      sdk.events.on("session:update", (ev) => {
        if (ev && ev.action === "deleted" && cachedBinding && ev.sessionId === cachedBinding.sessionId) {
          cachedBinding = cachedBinding.agentId ? { agentId: cachedBinding.agentId } : null;
        }
      });
    } catch (_) {}
    void readBinding(sdk);
  }

  bubbleActionEl.addEventListener("click", () => {
    void handleBubbleClick();
  });

  bubbleDismissEl.addEventListener("click", (e) => {
    e.stopPropagation();
    dismissed = true;
    render();
    scheduleRotate();
  });

  reopenChipEl.addEventListener("click", () => {
    dismissed = false;
    render();
    scheduleRotate();
  });

  avatarBtnEl.addEventListener("click", () => {
    void handleOpenConversation();
  });

  bubbleShellEl.addEventListener("mouseenter", () => {
    paused = true;
  });
  bubbleShellEl.addEventListener("mouseleave", () => {
    paused = false;
  });
  bubbleShellEl.addEventListener("focusin", () => {
    paused = true;
  });
  bubbleShellEl.addEventListener("focusout", () => {
    paused = false;
  });

  render();
  scheduleRotate();
  if (getSdk()) {
    initSdk();
  } else {
    window.addEventListener("load", initSdk, { once: true });
  }
})();
<\/script>
</body>
</html>
`;export{e as QUICKSTART_FLOATING_ASSISTANT_HTML,n as QUICKSTART_SIDE_PANEL_HTML};
