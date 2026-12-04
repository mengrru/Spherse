# ADR-0017：项目内路径先规范化再裁决，OS 路径判断单独放 `/node`

- 状态：accepted
- 日期：2026-12-04
- 影响：`packages/core` 的 `utils/path-safety.ts`、`node/os-path.ts`、`services/access/`、fs / data 工具、`services/project/project-service.ts`；server 的 preview / download / upload 路由；rpc 的 content 方法组；desktop 的易失区守卫与 open-file

## 背景

ADR-0016 的重写把 core 共享层的路径函数换成纯 POSIX 实现（browser 没有 cwd，共享层不构造绝对路径）。code review 查出两类问题。一是 dev 既有的策略绕过：`assertAllowed` 对「项目内的绝对路径」整体失效——相对化得到 `null`，deniedPaths 与类别判断被跳过——被提示注入的 agent 可以读写 `.spherse/` 下其他 agent 的 `mcp.json`、memory 与 plugins 目录。二是重写引入的回归：Windows 上反斜杠入参不归一（互斥锁 key 分裂、父目录不创建、类别判断可绕过），消费方又把 POSIX 版 `resolveProjectPath` 的返回值当 OS 绝对路径交给 `fs` 与 `isPathInside`。

## 决策

- `toProjectRelativePath(projectRoot, input)` 是唯一的规范化入口：项目内绝对路径折回相对；`\` 一律视为分隔符，不分平台；`.` / `..` 归一后仍在根内才接受；根外路径与盘符绝对路径（`C:\…`）拒绝。deniedPaths、`PathRule`、类别、互斥锁 key、FsPort 读写只用规范形——同一个文件不论怎么写都得到同一裁决、同一把锁
- OS 语义的路径函数（`isPathInside`、`resolveOsPath`）单独经 `@spherse/core/node` 导出，按平台显式选 `path.win32` / `path.posix`，可注入实现以便在任意宿主上测试。项目根、`process.execPath`、交给 `fs` 的路径只能用它们

## 后果

- 正：关闭了项目内绝对路径的读写绕过；Windows 上反斜杠写法与正斜杠等价；OS 路径判断在 macOS 上可以用 `path.win32` 测试
- 负：mac / Linux 上文件名含反斜杠的文件经工具不可达；Windows 的盘符绝对路径写法被拒绝而不是折回相对；POSIX 版 `resolveProjectPath` 的返回值不是合法的 Windows 路径，新增消费方必须选对入口
- 未覆盖（已知边界，见 `docs/official/architecture/security.md`）：大小写不敏感文件系统上改写 `.spherse` 的大小写可绕过类别判断；符号链接不做 realpath；Windows 上尾随点 / 空格、`::$DATA` 等写法未验证

## 原始记录

- `docs/dev/infra/2026-12-03-new-core-cordis-runtime/plan.md`（code review 修复记录）
