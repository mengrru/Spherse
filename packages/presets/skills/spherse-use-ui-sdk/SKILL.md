---
name: spherse-use-ui-sdk
description: 在 Spherse 的 HTML 内容中使用注入的 window.spherse SDK 调用 App 能力（宿主环境与能力探测、创建会话并获取会话 ID、静默后台发送消息、打开/浮窗/分栏打开文件与会话、向会话发消息、读写/查询/变更数据、上传与导出下载文件、剪贴板写入、宿主确认框、订阅文件/目录/导航/宿主/会话/Agent 变化、只读查询空间信息、弹 toast 提示）
---

# UI SDK — `window.spherse`

Spherse 中的 HTML 内容（空间首页、自定义侧边面板、浮动面板、Content Browser 预览、聊天 HtmlCard）都在 iframe 中展示。**App 会自动向每个 HTML 注入一个零依赖的 SDK 脚本**，暴露 `window.spherse`（另有别名 `window.Spherse`，其它大小写不可用）。你**不需要**手写 `postMessage`、不需要内联 Promise wrapper、不需要引入任何脚本标签 —— 直接用即可。（注：界面称「空间」，SDK 字段与方法名沿用 `project`，如 `host.project`、`rt.projectId`、`sessions.listProject`，切勿改写为 `space`。）

## 快速上手

```html
<button onclick="spherse.openFile('world/characters.md')">打开角色档案</button>
<button onclick="startWriting()">开始写作</button>

<script>
  function startWriting() {
    spherse.createSession({ agentId: "writer", message: "开始新的写作会话" });
  }
</script>
```

SDK 已由 App 注入，**不要**再自己写 `<script>` 加载它，也**不要**复制 `spherseCall` 之类的 wrapper —— 那些都已内置。

## API 总览

`window.spherse` 提供以下能力：

| 类别 | 方法 | 说明 |
|------|------|------|
| 触发型（fire-and-forget） | `openSession` / `openFile` / `openExternalLink` / `floatSession` / `unfloatSession` / `floatContent` / `unfloatContent` / `splitContent` / `unsplitContent` / `emitAgentTriggerEvent` / `toast` | 单向触发，无返回值 |
| 请求型（Promise） | `createSession(params)` → `Promise<{ sessionId }>` | 创建会话，返回新会话 ID |
| 请求型（Promise） | `sendMessage(params)` → `Promise<void>` | 等待发送结果 |
| 请求型（Promise） | `data.read` / `data.get` / `data.set` / `data.delete` / `data.keys` / `data.entries` / `data.mutate` / `data.query` | key-value 持久化 + 版本感知读/乐观锁写 + `$manifest` 命名查询与变更 |
| 请求型（Promise） | `uploadFile(params)` → `Promise<{ path, bytes, renamed }>` | 把 Blob/File 上传到空间目录 |
| 请求型（Promise） | `download(params)` → `Promise<void>` | 导出 Blob/文本文件给用户下载（替代沙箱禁用的 `<a download>`） |
| 请求型（Promise） | `clipboard.writeText(text)` → `Promise<void>` | 写入剪贴板（只写不读，替代沙箱禁用的 `navigator.clipboard`） |
| 请求型（Promise） | `ui.confirm(params)` → `Promise<boolean>` | 宿主原生确认弹窗（替代沙箱禁用的 `window.confirm`） |
| 请求型（Promise） | `api.call(op, args)` 及 `api.*` 命名方法 | 只读查询空间信息（agents / sessions / content / fileTree） |
| 事件型 | `events.on("file:update", { path \| prefix }, handler)` | 订阅指定文件或目录前缀的变化信号 |
| 事件型 | `events.on("navigate", handler)` | 感知宿主主视图跳转（sticky，订阅即回放） |
| 事件型 | `events.on("host:change", handler)` | 感知宿主主题/语言/视口/能力变化（sticky，订阅即回放） |
| 事件型 | `events.on("session:update" \| "agent:update", handler)` | 感知会话与 Agent 的创建/更新/删除 |
| 宿主与运行时 | `spherse.host` / `spherse.getHost()`（全容器可用）；`spherse.runtime` / `spherse.getRuntime()`（仅 HtmlCard）；`spherse.version` | 获取宿主环境能力快照与会话上下文 |

所有请求型方法都返回 Promise，内部已处理 `requestId` 匹配与超时（默认 10 秒，`uploadFile` / `download` 为 60 秒，`ui.confirm` 为 300 秒），失败时 reject（如 `bad_request` / `rate_limited` / `unknown_action`）。

## 宿主环境与能力探测（全容器可用）

`spherse.getHost()` 在**所有容器**（空间首页、自定义侧边面板、浮动面板、文件预览、浮窗、分栏、聊天 HtmlCard）都会 resolve，返回当前宿主环境快照：

```typescript
{
  surface: "desktop" | "web" | "browser",
  viewport: "wide" | "narrow",
  locale: string,                  // 如 "zh-CN" / "en"
  colorScheme: "light" | "dark",   // 跟随宿主浅色/深色外观
  container: "home" | "side-panel" | "floating-panel" | "chat-card" | "content-preview" | "floating-content" | "split-pane",
  project: { id: string, name: string },
  capabilities: {
    floatingChat: boolean,
    floatingContent: boolean,
    splitPane: boolean,
    fileUpload: boolean,
    fileDownload: boolean,
    agentTrigger: boolean,
    clipboardWrite: boolean,
  }
}
```

- **按需读取**：`const host = await spherse.getHost();`（同时会更新同步缓存 `spherse.host`）
- **实时响应**：用 `spherse.events.on("host:change", (host) => ...)` 监听暗色模式、语言、视口宽窄和能力变化（订阅即回放当前快照，并自动刷新 `spherse.host`）

## 运行时上下文（聊天 HtmlCard 专属）

当 HTML 作为**聊天 HtmlCard** 渲染时，`spherse.runtime` 携带当前会话信息；在空间首页、自定义侧边面板、浮动面板与 Content Browser 预览中，`spherse.runtime` 为 `null`，`await spherse.getRuntime()` 也会立即 resolve 为 `null`（不再挂起）。

- **交互式卡片**（用户点击才触发）：直接读 `spherse.runtime`
- **加载即使用**：用 `await spherse.getRuntime()`（内部已处理竞态；在非卡片容器中返回 `null`，判空即可安全复用）

```javascript
const rt = await spherse.getRuntime();
if (rt) {
  // rt.sessionId / rt.agentId / rt.projectId
  await spherse.sendMessage({ sessionId: rt.sessionId, message: "继续分析" });
}
```

## 触发型 Action

### `spherse.openFile(path)` / `spherse.openFile(params)`

在 Content Browser 中打开空间文件。`path` 可传字符串或对象 `{ path, float, split }`。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| path | string | 是 | 空间内文件路径 |
| float | boolean | 否 | 为 `true` 时在浮窗中打开（全端宽屏生效；窄屏自动回退到主面板导航；与 `split` 同给时以 `float` 优先） |
| split | boolean | 否 | 为 `true` 时在右侧分栏打开（全端宽屏生效；窄屏自动回退到主面板导航） |

```javascript
spherse.openFile("world/characters/主角设定.md");
// 以浮窗打开
spherse.openFile({ path: "world/characters/主角设定.md", float: true });
// 以右侧分栏打开
spherse.openFile({ path: "world/characters/主角设定.md", split: true });
```

### `spherse.splitContent(path)` / `spherse.unsplitContent()`

在右侧分栏打开空间文件 / 关闭当前分栏。宽屏视口生效，窄屏自动回落到主面板导航。

> 与 [`floatContent`](#sphersefloatcontentpath--spherseunfloatcontentpath) 的区别：`openFile({ float: true })` 是「一步直接浮窗打开」；`floatContent` 用于把文件浮窗化（可多窗口并存）。两者可按场景选用。

### `spherse.openSession(sessionId)`

打开**已有**会话并导航到聊天页面，**不发消息**。`sessionId` 可传字符串或 `{ sessionId, float }`。`float` 为 `true` 时在宽屏视口以浮窗打开（窄屏自动回退到主面板），否则在主面板打开。

> 这是「只跳转、不发消息」的正确方式。`sendMessage` 只用于发送消息。

```javascript
const rt = await spherse.getRuntime();
if (rt) {
  spherse.openSession(rt.sessionId);
  // 或浮窗打开
  spherse.openSession({ sessionId: rt.sessionId, float: true });
}
```

### `spherse.openExternalLink(url)`

打开外部链接（`http:`/`https:`/`mailto:`/`tel:`）。Desktop 端对非宿主/server 端口的 `localhost`/`127.0.0.1` loopback URL 会自动路由到内置简易浏览器浮窗/页面，其它外部链接在系统默认浏览器中打开。HTML 中的外部链接若用原生 `<a href>`，会在 iframe 内原地跳转，应改用本方法。`url` 可传字符串或 `{ url }`。

```javascript
spherse.openExternalLink("https://example.com/reference");
```

> 仅 http/https/mailto/tel 协议生效，其它协议会被静默忽略。

### `spherse.floatSession(sessionId)` / `spherse.unfloatSession()`

将指定会话显示为浮窗 / 关闭当前浮窗。`sessionId` 可传字符串或 `{ sessionId }`。一次只能有一个浮窗。

### `spherse.floatContent(path)` / `spherse.unfloatContent(path)`

将空间内文件以浮窗形式打开 / 关闭。多个文件可同时浮窗。

### `spherse.emitAgentTriggerEvent(params)`

触发自定义事件，激活配置了「事件触发器」的 agent。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| eventName | string | 是 | 自定义事件名（不能以 `sp:` 开头，该前缀为系统保留） |
| payload | string | 否 | 事件附带数据，会通过 `{{payload}}` 注入触发器消息模板 |

```javascript
spherse.emitAgentTriggerEvent({ eventName: "daily-review", payload: "第3章" });
```

### `spherse.toast(params)`

在 App 中弹出一条 toast 提示。`message` 必填，`variant` / `description` 可选。fire-and-forget，无返回值。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| message | string | 是 | 提示正文 |
| variant | string | 否 | `"default"` \| `"success"` \| `"error"` \| `"warning"` \| `"info"`，默认 `default` |
| description | string | 否 | 次要说明文字 |

```javascript
spherse.toast({ variant: "success", message: "已保存", description: "world/game.html" });
spherse.toast({ variant: "error", message: "保存失败，请重试" });
```

## 请求型 Action — 创建会话

### `spherse.createSession(params)` → `Promise<{ sessionId }>`

创建新会话，成功时 resolve `{ sessionId }`（新会话的 ID），默认导航到聊天页面。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| agentId | string | 否 | 目标 agent 的 ID（UUID，与 `agentSlug` 二选一，同时提供时以 `agentId` 为准） |
| agentSlug | string | 否 | 目标 agent 的 slug（即 agent 目录名，形如 `writer-a1b2c3`，可在 agent 右键菜单「复制 ID」获取） |
| message | string | 否 | 初始消息内容（`open: false` 时为排队语义：等会话被打开后才发出） |
| name | string | 否 | 会话名称（作为会话标题显示在会话列表中；空白字符串会被忽略） |
| open | boolean | 否 | 为 `false` 时只创建会话、不跳转不浮窗；省略即默认打开 |
| float | boolean | 否 | 为 `true` 时在浮窗中打开（与 `open: false` 同给时以 `open: false` 为准） |

- 成功：resolve `{ sessionId: string }`，可继续用于 `sendMessage` / `openSession` / `floatSession`
- 失败：reject（`agent_not_found` / `create_failed`）

```javascript
// 用 agentSlug（推荐，人类可读，如 "writer-a1b2c3"）
const { sessionId } = await spherse.createSession({ agentSlug: "writer-a1b2c3", message: "请帮我扩展这段设定" });
// 或用 api.agents.list() 返回的 UUID agentId
const agents = await spherse.api.agents.list();
await spherse.createSession({ agentId: agents[0].id, name: "角色设定整理" });
```

**后台会话 compose 模式**（创建即静默执行，不打开任何 UI）：

```javascript
const { sessionId } = await spherse.createSession({ agentSlug: "writer-a1b2c3", open: false });
await spherse.sendMessage({ sessionId, message: "后台整理设定集", open: false });
```

## 请求型 Action — 发送消息

### `spherse.sendMessage(params)` → `Promise<void>`

向已有会话**发送消息**，默认导航到聊天页面。`message` 必填 —— 这是发消息动作，**不能**省略 `message`。如需只打开已有会话不发消息，请用 [`spherse.openSession`](#spherseopensessionsessionid)。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| sessionId | string | 是 | 目标会话 ID |
| message | string | 是 | 消息内容 |
| open | boolean | 否 | 为 `false` 时静默发送：不跳转不浮窗，消息直接送达 server 立即执行（会话未打开也能发送） |
| float | boolean | 否 | 为 `true` 时在浮窗中打开（与 `open: false` 同给时以 `open: false` 为准） |

返回 Promise：

- resolve：消息**已发出**（目标会话已打开时走实时通道，未打开时由 server 直接执行并持久化）
- `session_busy`：目标会话正在生成中（含后台运行），消息不会被发送，应稍后重试
- `session_not_found` / `send_failed`：会话不存在或发送失败

```javascript
const rt = await spherse.getRuntime();
if (rt) {
  try {
    await spherse.sendMessage({ sessionId: rt.sessionId, message: "继续" });
  } catch (e) {
    // 会话忙碌或发送失败
  }
}
```

## 请求型 Action — key-value 数据

`data.*` 系列在空间内的 `.data.json` 文件中读写 key-value。通常将数据文件放在 HTML 同级并按页面命名；多个页面共用一份业务数据时也可以显式指定同一个文件。

需要设计页面与 Agent 共同读写的数据型应用时，加载 `spherse-build-data-app` skill；本节作为页面侧 API 参数与返回值参考。

### `spherse.data.read(params)` → `Promise<DataReadResult>`

带版本号（`version`，文件内容 sha256）读取数据文件，支持字面顶层 `key`、dot-path（含数组分页）、全文档 `path: "."`、缺省 outline 及 `ifVersion` 条件读。**不受限流计数**。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | string | 是 | 数据文件路径（如 `world/game.data.json`） |
| key | string | 否 | 字面顶层 key（与 `path` 互斥；`$` 前缀和原型键会被拒绝） |
| path | string | 否 | dot-path，如 `"."`（整文档，自动剥离 `$` 键）或 `"stats.hp"`（与 `key` 互斥；均省略时返回 outline） |
| offset | integer | 否 | 数组切片起始偏移（`>= 0`） |
| limit | integer | 否 | 数组切片大小（1–100） |
| ifVersion | string | 否 | 上次读取的 `version`；文件未变时返回 `{ version, unchanged: true }`（省去重复载荷），已变时直接返回最新数据与新 `version` |

返回值：`{ version, value?, unchanged?, total?, offset?, limit?, truncated?, note? }`。

```javascript
const { version, value: score } = await spherse.data.read({ file: "world/game.data.json", key: "score" });
// 条件刷新：未变化时 unchanged === true
const next = await spherse.data.read({ file: "world/game.data.json", path: ".", ifVersion: version });
if (!next.unchanged) render(next.value, next.version);
```

### `spherse.data.get(params)` → `Promise<any>`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | string | 是 | 数据文件路径（如 `world/game.data.json`） |
| key | string | 是 | 要读取的 key |

返回值：对应的 value（任意 JSON 类型），key 不存在时返回 `null`。需要同时获取 `version` 做并发保护时改用 `data.read`。

```javascript
const score = await spherse.data.get({ file: "world/game.data.json", key: "score" });
```

### `spherse.data.set(params)` → `Promise<any | { version, value }>`

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | string | 是 | 数据文件路径 |
| key | string | 是 | key 名 |
| value | any | 是 | 任意 JSON 可序列化值 |
| ifVersion | string | 否 | 乐观锁期望版本（来自 `data.read` / `data.query` 或前一次 `withVersion: true` 写入）；不匹配时 reject `version_conflict`（附 `e.currentVersion`） |
| withVersion | boolean | 否 | 设为 `true` 时返回 `{ version, value }` 便于连续受保护写入；省略或 `false` 时保持返回写入后的 `value` |

文件不存在时自动创建。

```javascript
await spherse.data.set({ file: "world/game.data.json", key: "score", value: 100 });
// 带乐观锁写入并拿回新版本
const { version: v2 } = await spherse.data.set({
  file: "world/game.data.json",
  key: "player",
  value: { name: "Alice", hp: 80 },
  ifVersion: v1,
  withVersion: true,
});
```

### `spherse.data.delete(params)` → `Promise<true | { version, deleted: true }>`

支持可选 `ifVersion` 与 `withVersion`（设为 `true` 时返回 `{ version, deleted: true }`，默认返回 `true`）。

```javascript
await spherse.data.delete({ file: "world/game.data.json", key: "score" });
```

### `spherse.data.mutate(params)` → `Promise<object | { version, result }>`

执行数据文件 `$manifest` 中声明的业务命名 mutation（与 agent 的 `mutate_data` 同一入口）。**结构性写入（新增/修改/删除数组条目等）优先用此接口**，不要用 `data.set` 传整个数组——避免与 agent 并发写同一集合时互相覆盖。`append` 返回新增条目（包含 `auto` 生成的 `id`、时间等字段），`update` 返回更新后的条目，`remove` 返回被删除的条目，`set` 返回更新后的目标对象。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | string | 是 | 数据文件路径 |
| name | string | 是 | mutation 入口名（见文件 `$manifest`，或让生成页面的 agent 告知） |
| args | object | 否 | 入口参数（必填字段见 manifest 声明；identity/match 字段按名传入） |
| idempotencyKey | string | 否 | 幂等键：当前运行期间同一 key 重试返回首次结果（命中缓存时不受 `ifVersion` 冲突影响） |
| ifVersion | string | 否 | 乐观锁期望版本；依赖先前读到状态的 `update`/`set`/条件 `remove` 建议传入，纯独立 `append` 可省略 |
| withVersion | boolean | 否 | 设为 `true` 时返回 `{ version, result }`；省略或 `false` 时保持直接返回 `result` |

```javascript
const todo = await spherse.data.mutate({ file: "board.data.json", name: "addTodo", args: { title: "买牛奶" }, idempotencyKey: "add-milk-1" });
console.log(todo.id); // manifest 中 auto.id 生成的 UUID
const { version: v2, result } = await spherse.data.mutate({
  file: "board.data.json",
  name: "setTodoStatus",
  args: { id: todo.id, status: "done" },
  ifVersion: v1,
  withVersion: true,
});
```

### `data.*` 细分错误码与 CAS 重试范式

`data.*` 失败时 reject 一个 `Error`（`SpherseSdkError`），`e.message` 与 `e.code` 均为细分错误码，结构化详情挂在 `e` 上：

| 错误码（`e.code` / `e.message`） | 附带属性 | 含义 |
|---|---|---|
| `version_conflict` | `e.currentVersion` | `ifVersion` 与文件当前版本不匹配，应重读合并后重试 |
| `validation_failed` | `e.fields`、`e.detail` | mutation 参数未通过 `$manifest` 字段校验 |
| `unknown_entry` / `manifest_stale` | `e.validNames`、`e.detail` | 查询/变更入口不存在或路径已失效 |
| `file_corrupted` | `e.detail` | `.data.json` 损坏（不可解析 JSON），不会自动重置 |
| `forbidden_key` | `e.detail` | 访问了 `$` 前缀保留键或原型污染键 |
| `access_denied` / `bad_request` / `rate_limited` / `data_error` | — | 越权 / 参数非法 / 触发限流 / 兜底通信或服务错误 |

标准 CAS 读改写重试范式（**务必设最大重试上限，遇 `rate_limited` 立即中止**）：

```javascript
async function incrementScore(file, delta) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { version, value } = await spherse.data.read({ file, key: "score" });
    try {
      return await spherse.data.set({
        file,
        key: "score",
        value: (value ?? 0) + delta,
        ifVersion: version,
        withVersion: true,
      });
    } catch (e) {
      if (e.code === "version_conflict" && attempt < 2) continue;
      if (e.code === "rate_limited") {
        spherse.toast({ variant: "warning", message: "操作过于频繁，请稍后重试" });
      }
      throw e;
    }
  }
}
```

### `spherse.data.query(params)` → `Promise<DataQueryResult>`

执行数据文件 `$manifest` 中声明的业务命名 query（与 agent 的 `query_data` 工具同一查询引擎），支持过滤、排序与游标分页。不受限流计数。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| file | string | 是 | 数据文件路径（`.data.json`） |
| name | string | 是 | `$manifest.queries` 中声明的入口名 |
| params | object | 否 | 过滤/排序参数（如 `{ status: "open", sort: "createdAt", dir: "desc" }`） |
| limit | integer | 否 | 单页条数（1–100） |
| after | string | 否 | 翻页游标（传上次返回的 `nextAfter`） |

返回值：`{ version, value, total, count, pagination, nextAfter?, truncatedItems?, note? }`。

```javascript
const page = await spherse.data.query({
  file: "board.data.json",
  name: "listTodos",
  params: { status: "open" },
  limit: 20,
});
```

### `spherse.data.keys(params)` → `Promise<string[]>`

返回数据文件中所有顶层 key 列表。文件不存在时返回 `[]`。

```javascript
const keys = await spherse.data.keys({ file: "world/game.data.json" });
// → ["score", "name", "items"]
```

### `spherse.data.entries(params)` → `Promise<Record<string, any>>`

返回数据文件中全部 key-value 对象。文件不存在时返回 `{}`。

```javascript
const all = await spherse.data.entries({ file: "world/game.data.json" });
// → { score: 100, name: "Alice", items: [1, 2] }
```

### 数据文件命名规范

- 文件名必须以 `.data.json` 结尾；推荐与 HTML 同级并按页面命名（`world/game.html` → `world/game.data.json`），共享业务数据也可由多个页面指定同一文件
- 顶层 JSON object，`data.get` / `data.set` / `data.delete` 及 `data.read({ key })` 仅操作字面顶层 key（key 中的点不会被解释为路径）；需要读取嵌套字段或数组切片时使用 `data.read({ path })`（dot-path）或 `data.query`
- value 支持任意 JSON 可序列化类型
- `data.set` / `data.delete` 是**key 级原子操作**：单次写入不会产生半截 JSON；同 key 多次写入按执行顺序生效，最终值以后一次为准
- **写入粒度约定**：`data.set` 适合单值/标量/低冲突数据；**集合类（数组）的结构性增删改必须走 `data.mutate`**——`data.set` 传整个数组会覆盖 agent 并发写入的条目（丢失更新）
- 数据文件损坏（非法 JSON）时 `data.*` 返回错误（`ok:false`），不会静默把文件重置为空
- 顶层 `$` 前缀键为平台保留（如 `$manifest`）：`data.set` 拒绝写入、`data.keys` / `data.entries` 不返回它们

### 为数据文件声明 `$manifest`（结构性数据推荐）

数据会随使用增长、且希望 agent 后续能直接按业务语义读写（而不是整文件读改写）时，生成页面时应在数据文件根部内嵌 `$manifest`，声明业务命名的查询/变更入口。agent 将通过 `query_data` / `mutate_data` 工具按这些入口精准读写，schema 校验也保证不会写坏页面渲染假设。数据建模方法见 `spherse-build-data-app` skill，HTML 落地约束见 `spherse-write-html` skill。

## 事件订阅 — 文件变化

### `spherse.events.on("file:update", filter, handler)` → `unsubscribe`

订阅指定空间文件（`{ path }`）或目录前缀（`{ prefix }`）的变化信号（`path` 与 `prefix` 二选一，均屏蔽 `.spherse/` 元数据目录）：

- `{ path: "./data.json" }` / `{ path: "world/data.json" }`：精确监听单个文件。
- `{ prefix: "./notes/" }` / `{ prefix: "notes" }`：监听该目录及子目录下任意文件变化（严格目录段边界，`notes` 不会误匹配 `notes-archive/`）。
- `{ prefix: "" }`：监听空间内全部普通用户文件变化（自动排除 `.spherse/`）。

App 只发送变化信号，不发送文件内容。收到信号后由页面重新 `fetch` 或调用其它 SDK 读取方法。绝对路径、越过空间根目录的 `..` 与 `.spherse/` 会被拒绝。

```javascript
async function render() {
  const data = await fetch("./atlas.data.json").then((response) => response.json());
  // 使用 data 更新页面
}

const unsubscribe = spherse.events.on(
  "file:update",
  { path: "./atlas.data.json" },
  render,
);

render();
```

返回的 `unsubscribe()` 可重复调用且只会取消一次。页面卸载时 SDK 也会自动清理订阅。

handler 收到的事件结构：

```javascript
{
  path: "world/atlas.data.json"
}
```

handler 中的 `path` 始终是归一化后的空间根目录相对路径，即使订阅时传入的是 `./atlas.data.json`。

`file:update` 的语义是“该文件可能已经变化”。handler 应重新读取目标文件并处理读取失败；短时间内同一路径的连续变化会被合并。操作系统底层的文件事件类型不会暴露给用户 HTML，因为它无法可靠区分创建、删除和编辑器的原子替换。

## 事件订阅 — 宿主导航

### `spherse.events.on("navigate", handler)` → `unsubscribe`

感知宿主 App 主视图的跳转。**订阅成功时立即收到一条当前页面状态**（无需等待下次跳转），之后每次主视图变化再推送；返回的 `unsubscribe()` 同样幂等。

handler 收到的 payload 按当前页面类型带不同字段：

| 当前主视图 | payload |
|---|---|
| 空间首页 | `{ kind: "welcome" }` |
| 聊天 | `{ kind: "chat", sessionId }` |
| 文件预览（Content Browser） | `{ kind: "file", path }`（`path` 为空间相对路径） |
| 内置浏览器 | `{ kind: "browser", url }` |

```javascript
spherse.events.on("navigate", (e) => {
  if (e.kind === "file" && e.path === "todo/事务簿.html") {
    highlightTodoTab();
  }
});
```

注意 `kind: "file"` 指文件预览视图，与 `file:update`（文件内容变化信号）语义不同。聊天内定位消息（`?messageId=`）、应用内浮窗、split pane 的开关与切换不构成导航，不会推送事件。

## 事件订阅 — 宿主、会话与 Agent 变化

- `spherse.events.on("host:change", handler)`：sticky（订阅即回放当前宿主快照），主题/语言/视口/空间名/能力变化时推送 `SdkHostInfo`，同时自动刷新 `spherse.host`。
- `spherse.events.on("session:update", handler)`：推送 `{ agentId, sessionId, action: "created" | "updated" | "deleted" }`。
- `spherse.events.on("agent:update", handler)`：推送 `{ agentId, action: "created" | "updated" | "deleted" }`。

## 请求型 Action — 剪贴板、文件导出与确认弹窗

由于隔离沙箱禁用了 `navigator.clipboard`、`<a download>` 与 `window.confirm`，页面应使用宿主桥接接口：

- **`spherse.clipboard.writeText(text)`** → `Promise<void>`：写入纯文本到系统剪贴板（只写不读，上限 1M 字符；失败 reject `bad_request` / `payload_too_large` / `not_supported` / `clipboard_failed`）。
- **`spherse.download({ data, filename, mimeType? })`** → `Promise<void>`：导出 `Blob` 或字符串给用户下载（上限 50MB、60s 超时、单帧 10 次/分；拒绝危险可执行扩展名及非法文件名，失败 reject `bad_request` / `unsupported_type` / `file_too_large` / `rate_limited` / `download_failed`）。
- **`spherse.ui.confirm({ title?, message, confirmText?, cancelText?, destructive? })`** → `Promise<boolean>`：弹出宿主原生风格确认框并展示页面来源容器（300s 超时；同时仅允许 1 个弹窗，并发调用 reject `confirm_busy`；单帧 5 次/分且取消后 3s 冷却）。

## 请求型 Action — 上传文件

### `spherse.uploadFile(params)` → `Promise<{ path, bytes, renamed }>`

把页面内的 `Blob` / `File` 上传到空间目录（与文件面板上传同路径：desktop / web 单文件上限 100MB，browser 本地版单文件上限 20MB，同名自动重命名 `name (1).ext`）。

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| data | `Blob \| File` | 是 | 待上传内容；`File` 自带文件名时可省 `name` |
| name | string | Blob 时必填 | 最终落盘文件名（显式给出时优先于 `File.name`） |
| dirPath | string | 否 | 目标目录（空间根相对路径），省略 = 空间根 |

```javascript
// 用户在页面里选了张图
const file = document.querySelector("input[type=file]").files[0];
const res = await spherse.uploadFile({ dirPath: "media", data: file });
// res → { path: "media/photo.png", bytes: 20480, renamed: false }

// 页面内生成的 Blob（如 canvas 导出）
const blob = await canvas.convertToBlob({ type: "image/png" });
await spherse.uploadFile({ dirPath: "media", name: "chart.png", data: blob });
```

约束：

- **扩展名白名单**（大小写不敏感）：图片 `png jpg jpeg gif webp svg bmp avif ico` · 音频 `mp3 wav ogg m4a flac aac opus` · 视频 `mp4 webm mov avi mkv` · 文本 `txt json md`。之外的类型 reject `unsupported_type`
- `dirPath` 不允许指向 `.spherse/` 内部目录，不允许 `..` / 绝对路径 / 反斜杠
- 错误码：`not_supported`（当前宿主未开启文件上传）/ `bad_request`（参数非法）/ `unsupported_type` / `file_too_large`（desktop / web >100MB，browser 本地版 >20MB）/ `forbidden`（`.spherse` 子树）/ `upload_failed`（目标目录不存在等）
- 上传成功后文件面板自动刷新；其它页面可通过 `events.on("file:update")` 感知新文件

## 请求型 Action — 只读空间信息（RPC bridge）

`spherse.api.*` 提供对空间信息的只读查询，底层经 App 已认证的 RPC client 转发（Desktop/Web 走 WS RPC，Browser 走 Worker RPC）。**只读**：需要写入或触发副作用时用上述专用 action。

### 命名便捷方法

```javascript
// agents
const agents = await spherse.api.agents.list();
const agent = await spherse.api.agents.get("agent-id");

// sessions
const projectSessions = await spherse.api.sessions.listProject({ perPage: 20 });
const sessions = await spherse.api.sessions.list("agent-id");
const session = await spherse.api.sessions.get("agent-id", "session-id");
const msgs = await spherse.api.sessions.messages("agent-id", "session-id");
const page = await spherse.api.sessions.messagesPage("agent-id", "session-id", { limit: 20, before: 100 });
const status = await spherse.api.sessions.status("agent-id", "session-id"); // 含 running: boolean 与 token 统计
const hits = await spherse.api.sessions.search("关键词", { limit: 20 });

// content
const file = await spherse.api.content.get("notes/outline.md");
const entries = await spherse.api.content.listDir("world");
const meta = await spherse.api.content.stat("notes/outline.md");

// 杂项
const tree = await spherse.api.fileTree();
```

### 通用入口

```javascript
const data = await spherse.api.call("agents.list");
const data = await spherse.api.call("sessions.messages", { agentId: "a1", id: "s1" });
```

可用 op 白名单（未列出的 op 返回 reject，`error: "unknown_op"`）：

`agents.list` · `agents.get` · `sessions.list` · `sessions.listProject` · `sessions.get` · `sessions.messages` · `sessions.messagesPage` · `sessions.status` · `sessions.search` · `content.get` · `content.listDir` · `content.stat` · `fileTree`

> 读取走 server 既有访问策略（如 `.spherse/` 目录会被拒绝）。注意：`content.get` 在文件不存在/无权访问时返回 `null`，`content.listDir` 与 `fileTree` 异常时返回 `[]`，`content.stat` 异常时 reject `request_failed`。

#### `content.listDir` 返回值

```typescript
{ name: string, type: "file" | "directory" }[]
```

列出指定目录的一层内容（非递归）。空目录返回 `[]`。返回所有条目（含 dotfiles / node_modules / .spherse），需在页面中自行过滤。

#### `content.stat` 返回值

```typescript
{ size: number, mtime: number, isDirectory: boolean }
```

`size` 为字节数，`mtime` 为 Unix 毫秒时间戳。路径不存在时返回 `request_failed`。

## 完整示例

### 交互式空间首页

```html
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: sans-serif; padding: 2rem; }
    .card { padding: 1rem; border: 1px solid #e5e5e5; border-radius: 0.5rem; margin-bottom: 1rem; cursor: pointer; }
    .card:hover { background: #f5f5f5; }
  </style>
</head>
<body>
  <h1>我的世界观</h1>
  <div class="card" onclick="spherse.openFile('world/characters.md')">角色档案</div>
  <div class="card" onclick="spherse.createSession({ agentId: 'writer', message: '开始新的写作会话' })">开始写作</div>
</body>
</html>
```

### 带数据持久化的游戏存档

假设 HTML 为 `world/game.html`，数据文件为 `world/game.data.json`。

```html
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body>
  <h1>游戏存档</h1>
  <p>当前分数：<span id="score">--</span></p>
  <button onclick="loadScore()">读取存档</button>
  <button onclick="saveScore()">保存分数</button>

  <script>
    const DATA_FILE = "world/game.data.json";

    async function loadScore() {
      const score = await spherse.data.get({ file: DATA_FILE, key: "score" });
      document.getElementById("score").textContent = score ?? "无存档";
    }

    async function saveScore() {
      await spherse.data.set({ file: DATA_FILE, key: "score", value: 42 });
      document.getElementById("score").textContent = "42（已保存）";
    }
  </script>
</body>
</html>
```

### 查询 agent 列表渲染选择器

```javascript
const agents = await spherse.api.agents.list();
const html = agents.map(a => `<option value="${a.id}">${a.slug}</option>`).join("");
document.getElementById("agent-select").innerHTML = html;
```

## 注意事项

- **SDK 自动注入**：App 向每个 HTML 自动注入 `__spherse-sdk.js`（隔离沙箱 iframe 内运行，不可访问宿主 DOM，且不保证 `localStorage` / `IndexedDB` 持久化——持久化数据一律使用 `spherse.data.*`）。**不要**自己加载或复制 SDK 源码
- **媒体播放**：Preview Server 支持 mp3/mp4/wav/webm/ogg/flac/mov 等音视频格式（含 Range 请求，可拖动进度条）。HTML 中直接用相对路径的 `<audio src="music.mp3">` 或 `<video src="clip.mp4">` 即可播放
- **频率限制**：单帧每分钟最多触发 30 次非白名单操作（全局兜底 120 次/分；`download` 单独限 10 次/分、`ui.confirm` 单独限 5 次/分且取消后冷却 3s，均不重复扣减通用配额）。请求型操作超限时 reject `rate_limited`（不再静默超时）。只读操作 `data.read`、`data.get`、`data.keys`、`data.entries`、`data.query`、`api.call`、`host.get` 与 `runtime.get` 不计数（写操作 `data.set`、`data.delete`、`data.mutate` 计入通用配额），交互式页面仍应优先通过事件刷新而非高频轮询
- **事件订阅限制**：每个 HTML 最多同时订阅 100 个事件；订阅控制消息不计入 action 频率限制
- **无 script-src 加载失败时**：若 HTML 自身设了限制性 CSP（如 `meta http-equiv="Content-Security-Policy"` 禁止同源 script），SDK 可能无法加载。应放宽 CSP 允许同源 script 加载，不要绕开 SDK 自行拼装 `postMessage`
- **参数校验**：请求型方法缺少必填参数或类型不匹配时 reject `bad_request`（触发型 fire-and-forget 操作会被静默忽略）
- **action 严格匹配**：名称区分大小写；内部低层通信 `spherse.call` / `spherse.fire` 仅供高级扩展使用，业务页面应直接调用命名方法
