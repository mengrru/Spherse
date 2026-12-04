# NC4 review 发现的四个 dev 既有缺陷：核实与修复

- 日期：2026-12-05
- 状态：已核实，已实施，已过 code review
- 类型：bugfix（生命周期 / 并发 / 进程语义）
- 影响范围：`packages/core`（`SessionsService.delete`、`node/run-command/`）、`packages/contracts`（rpc frame）、`packages/rpc`（`RpcDispatcher.beforeCall`、`RpcConnectionHandler`）、`packages/browser`（`BrowserProjectRegistry`、`store-barrier.ts`、`client/runtime-transport.ts`）
- 来源：#196 的 code review（记录在 `docs/dev/infra/2026-12-04-nc4-rpc-method-components/design.md`「实施 review 处理记录」）；owner 决定四项合为一个 PR
- 分支基线 SHA：`9e36aefe`（origin/dev，2026-12-05）

## 1. 核实

四项在基线上都成立，都是 dev 既有问题（不是 #196 引入）。

| # | 现象 | 基线证据 | 危害 |
|---|---|---|---|
| A | `SessionsService.delete(agentId, sessionId)` 不校验会话归属 | `sessions-service.ts` 的 `delete`：只确认 agent 存在，随后 `destroySession(sessionId)` 只按 sessionId 查活动会话池与在途 restore | 传入其他 agent 的会话 id 会把那个 agent 的活动会话排空并摘除，本 agent 的 store 再按该 id 归档 |
| B | browser 注册表条目 id 重复时第二个项目不打开 | `registry.ts` 的 `ensureOpen`：`records.get(entry.id)` 命中即返回，不比对 dirName | 第二个条目永不打开；`create(name)` 返回第一个项目的 id，重复 id 永久留在注册表文件里 |
| C | browser `remove()` 落盘失败时项目 fiber 不销毁 | `remove`：先摘 record、改 entries、`await persist()`，之后才 `closeProject` | 落盘失败时项目既不可见也不再被关闭；同 dirName 再次 `create` 会对同一目录再开一个项目，两个 runtime 共用一份存储 |
| D | browser `storesReady()` 无超时、MessagePort 关闭无感知 | `storesReady` 循环等一个全局 pending 集合清空；`attachPort` 把 `onmessageerror` 接到 `onClose()`，而该事件只在反序列化失败时触发 | 一个 IDB 打开被阻塞即让该 worker 上所有 RPC 调用（含未知方法、宿主级方法）无限等待；页面关闭后连接的 bus 订阅与 chat attachment 留到项目关闭才释放 |
| E | `run_command` 被信号杀死报告 exit 0、杀进程树无升级 | `tool.ts` 的 `child.on("close", (code) => … code ?? 0)`；`spawn.ts` 的 `killProcessTree` 只发一次 SIGTERM | 模型把被杀的命令当成成功；忽略 SIGTERM 的进程在超时 / abort 之后继续存活 |

## 2. 修复设计

### 2.1 A：`delete` 按归属拒绝

- `delete` 先取该 sessionId 的活动条目或在途 restore 的 `agentId`，与入参不一致即抛 `NotFoundError`（措辞与 `restoreSession` 的跨 agent 拒绝一致：`Session "<id>" is not available`），不做任何排空与归档
- 保持不变：agent 不存在时静默返回；会话在该 agent 下不存在时归档无效果（活动池与在途 restore 都不涉及别的 agent，无害）

### 2.2 B：`ensureOpen` 的快路径比对目录

- 快路径条件从「id 命中」改为「id 命中且 dirName 相同」；id 重复的条目因此走完整打开流程
- 磁盘上的 project.yaml id 也重复时，由 `doOpen` 既有的 projectId 冲突重生逻辑给后打开的项目换新 id 并回写注册表；只有注册表文件重复时，只是把条目改回磁盘上的 id
- 不在 `load()` 里清洗注册表文件：重复 id 的条目各自有真实数据目录，清洗会丢项目

### 2.3 C：`remove` 无论落盘成败都关闭项目

- 顺序不变（先从内存与文件里摘除，再关闭），但关闭不再依赖落盘成功
- 两个操作都失败时向调用方抛落盘错误（它决定「项目下次启动还会出现」），关闭失败记 error
- 移除同时丢弃该目录尚未完成的 store 加载记录，同名项目重建后不会继承旧实例的加载（否则旧实例卡住的加载会让新项目白等并记一条误导性的 warn）

### 2.4 D：屏障只拦读 store 的调用、按项目隔离、有截止时间；显式 close 帧

屏障（`store-barrier.ts` 的 `StoreLoadTracker`，按目录名跟踪）：

- **只拦会读项目 session store 的调用**：`RpcDispatcher.beforeCall(frame)` 收到当前帧，browser 只在「方法在项目级索引里」或「是宿主级的 `chat.*`（经 hub 读 store）」时，按帧里的 `projectId` 等 `registry.storesReady(projectId)`。其余调用不等——`connection.projectInfo`、`browser.removeProject` 虽然带 `projectId` 但不读 store，卡住的项目因此仍然可见、可移除；未知方法与不带 projectId 的调用直接走原有错误路径
- **截止时间**：自该项目第一批 store 开始加载起算 10s（`BrowserProjectRegistryOptions.storeLoadTimeoutMs` 可调，供测试）。到期屏障抛错，该调用回 -32603；截止时间过后再来的调用立即失败，不再各等 10s；加载完成即恢复
- **打开项目时**：`doOpen` 等预热，超时只记 warn 并照常登记项目；加载失败（rejection）仍然让打开失败。启动预热（`load()`）串行打开各项目，所有项目合计最多等 5s（`warmupBudgetMs`），预算用完的项目不等、直接登记——否则每个卡住的项目都要把 worker 启动拖慢 10s，三个就超过客户端的 30s 启动超时
- 不过屏障的：`sub` / `unsub` / `ping`（现状如此）。后果：store 未就绪时订阅 chat scope，连接先回 snapshot、再收到 `error` 事件，该 attachment 不会自愈，要客户端重新订阅——见 §3

close 帧：

- `@spherse/contracts` 客户端帧新增 `{ type: "close" }`（schema 与类型 `RpcCloseFrame` 按包规则进导出面）；`RpcConnectionHandler` 收到即 `onClose()`（释放 chat attachment 与 bus 订阅）并进入终态，之后的帧一律忽略，不回包
- browser 客户端在 `pagehide` 且 `persisted === false`（真正卸载）时发 close 帧；进 bfcache 不发，页面还活着，订阅要保留
- `onmessageerror` 不再当作关闭：它只表示某条消息反序列化失败，连接仍在
- 不选心跳：SharedWorker 通道上客户端从不发 ping，要新加一套心跳；后台标签页的定时器会被节流，阈值难定，误判会掐掉活着的订阅。显式 close 帧确定、无阈值

### 2.5 E：按信号报告 + SIGKILL 升级

- `close` 事件的 `signal` 非空时：`details.signal` 记信号名，`exitCode` 取 `128 + signum`（shell 惯例），状态 error；给模型的文本写 `Exit code: 143 (terminated by SIGTERM)`。超时与 abort 两条路径先于 `close` 结算，报告不变
- `killProcessTree`（unix）：对进程组发 SIGTERM，之后起一个 5s 定时器（`KILL_GRACE_MS`），到期补 SIGKILL；**子进程退出（`close` 事件）即取消**。SIGTERM 发不出去（进程组已不存在）时不排升级。只有排了升级才返回取消函数。win32 的 `taskkill /T /F` 本身就是强杀，不变
- 宽限期内工具结果已经返回（现状如此），升级只负责让进程真的退出
- UI 卡片只显示退出码（如 143），不加新文案

## 3. 明确不做与已知边界

- `delete` 对未知 agent / 未知会话仍然静默（`sessions.delete` 的既有契约）
- `run_command` 的 env 继承、截断标志、增量上报（backlog 条目保留）
- SIGKILL 升级以子进程退出为取消条件：同进程组里不持有输出管道、又自己忽略 SIGTERM 的后代，在子进程退出后不会被补杀（修复前完全没有升级，这是残留的逃逸路径，不是回归）；自己 `setsid` 脱离进程组的守护进程同理，要兜住需要 cgroup
- `sub` 不过屏障：store 未就绪时订阅 chat scope 得到一个不会自愈的 error attachment。彻底修要给 `RpcConnectionHandler` 加可选的 sub 前钩子，记入 backlog
- 没有超时机制能覆盖的退出：渲染进程崩溃 / 被杀没有 `pagehide`，连接的订阅仍靠项目关闭兜底
- 屏障的截止时间按「同一目录当前这批加载」起算：加载连续重叠超过 10s（没有单个加载超时）时截止时间不后延，这期间的调用会提前失败，直到这批加载清空
- browser 注册表文件除 id 重复之外的坏数据（缺字段、形状不对）的校验与清洗

## 4. 测试

关键用例做过变异验证（把修复点逐个改回旧实现后转红）：去掉归属校验、去掉 SIGKILL 升级、恢复旧的 `ensureOpen` / `remove` / 全局屏障。

- core：`sessions-service.test.ts`「delete」新增 3 例（跨 agent 活动会话、跨 agent 在途 restore、本 agent 冷会话仍归档且未知 id 仍静默）；`run-command.test.ts` 新增被 SIGTERM / SIGKILL 杀死的报告、超时与 abort 两条路径在进程组忽略 SIGTERM 时升级；新增 `spawn.test.ts`（`killProcessTree` 的升级、取消、进程组已消失时不排升级、无 pid）
- contracts：`rpc-contracts.test.ts` 接受 close 帧，服务端方向拒绝
- rpc：`dispatcher.test.ts` 新增 `beforeCall` 收到当前帧；`connection.test.ts` / `connection.bus.test.ts` 新增 close 帧释放 chat attachment 与 bus 订阅、不回包、之后忽略后续帧；`groups/project/sessions-group.test.ts` 新增跨 agent 的 `sessions.delete` 回 100 且会话保持 active（AGENTS.md 的消费方契约测试红线）
- server：`rpc-session-change-events.test.ts` 新增跨 agent 删除被拒且不发 `session_updated`
- browser（node project，lazy store 与 OPFS 打桩）：`project-registry.node.test.ts` 新增 id 重复 ×2；新增 `project-registry-lifecycle.node.test.ts`（remove ×3、屏障 ×5：隔离、超时后快速失败、预热预算、移除后不继承、加载失败仍让打开失败），两份共用 `project-registry-test-support.ts`
- browser（browser project）：`worker-rpc.browser.test.ts` 的屏障两例按新语义改写（项目级与 `chat.*` 等，`connection.projectInfo` / 未知方法 / 不带 projectId 不等）；新增 `worker-rpc-lifecycle.browser.test.ts`（把 `IDBFactory.open` 打桩成永不返回：卡住的项目的调用回 -32603 而其他项目与宿主级调用照常；新项目超时后照常登记、可见、可移除；close 帧后该连接不再收事件而其他连接照常；跨 agent 的 `sessions.delete` 回 100）与 `runtime-transport.browser.test.ts`（`pagehide` ×3）

## 5. 关联决定（owner，2026-12-05）

- marketplace 安装暂不过滤 `.spherse/plugins`，作为已知边界接受
- 符号链接的写入边界、MCP 配置归属：先记 backlog
- NC4 的三个后续（`connection.capabilities` 的前端消费方、可选组 FAILED 终态、browser 项目级配置转发）已在 backlog，本次不动

## 6. Code review 处理记录

实施后两位只读 sub agent 分别审 core / 协议与 browser 宿主侧。没有 critical。

| 级别 | 发现 | 处理 |
|---|---|---|
| important | 屏障按「帧里有没有 projectId」门控：`connection.projectInfo`、`skills.listMarketplace`、`browser.removeProject` 不读 store 却被卡——启动时 `restoreProjects()` 对每个条目调 `projectInfo`，卡住的项目拖慢启动 10s 且被静默丢弃，RPC 层也删不掉 | 成立，已修：改为按方法门控（项目级索引 ∪ `chat.*`），并补端到端用例 |
| medium | 启动预热串行，每个卡住的项目拖慢 worker 启动 10s，三个即触发客户端 30s 超时 | 成立，已修：预热总预算 5s |
| medium | 超时后每次调用重新等满 10s | 成立，已修：截止时间锚定在加载开始，之后的调用立即失败 |
| medium | `sub` 不过屏障：store 未就绪时订阅 chat scope 得到不会自愈的 attachment | 属实，基线就有；记入 §3 与 backlog（需 rpc 包加 sub 前钩子） |
| medium | `sessions.delete` 的新行为在消费方包没有契约测试（AGENTS.md 红线） | 成立，已补 rpc / server / browser 三处 |
| medium | SIGKILL 升级以 `close` 为取消条件，不持有管道的 TERM 免疫后代会存活，文档写成了「5s 后仍在则补杀」 | 成立：文档与 §3 改为如实描述；不改取消条件（按进程组存活判断要承担陈旧 pgid 误杀的风险） |
| medium | contracts 的导出面没有镜像 `close` 帧（`schemas.rpcCloseFrame`、`RpcCloseFrame`） | 成立，已补 |
| minor | close 帧之后连接没有终结，后续帧照常处理 | 成立，已修：handler 进入终态 |
| minor | `remove()` 不清理该目录的 pending 加载，同名新项目会继承 | 成立，已修 |
| minor | `killProcessTree`：SIGTERM 抛 ESRCH 时不应排升级（未验证疑点） | 采纳：进程组已消失时不排升级 |
| minor | 测试稳健性：固定 `sleep(250)` 等 trap 就绪、stubborn 命令是无界循环、lifecycle 的 store 桩缺 `close()`、`hangSessionDatabaseOpens` 丢了 `version` 参数 | 全部已修 |
| minor | `registry.ts` 354 行超过 350 阈值；若干文档措辞与代码不一致 | 已修：屏障逻辑抽成 `store-barrier.ts`；文档逐条改 |
| 未验证 | `removeAll()` 并发 `persist()` 的快照竞争（基线既有，`removeAll` 目前只有测试调用）；close 帧能否赶在 port 断开前送达（判断能，把握约七成）；bfcache 是否保留 SharedWorker 连接 | 记入 backlog 或 §3，不在本次范围 |

## 7. 验证

- `npm run verify:e2e` 通过：lint 0 error（16 条存量 warning）；core 155 文件 / 2041 例、contracts 7 / 93、rpc 39 / 451、server 47 / 410、app 175 / 1439、browser 8 / 79、desktop 22 / 296；i18n 检查通过；desktop e2e 113 例通过（1 例打包冒烟跳过）
- browser e2e 2 例通过
- 首轮全量 e2e 里 `ui-sdk-bridge.spec.ts` 的「spherse.events.on() receives filtered file:update events」失败过一次（点 `#btn-watch` 后 `#status` 停在 ready）；该用例不经过本次改动的任何路径，单跑该 spec `--repeat-each=3` 24/24 通过，第二轮全量 113 例全过，按已知 flaky 记入 backlog
- 信号相关的用例只在 unix（macOS）上跑过，Linux 由 PR 流水线确认；未在 Windows 真机验证（win32 分支的 `taskkill` 没有改动）
