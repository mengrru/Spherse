# ADR-0016：core 以 cordis fiber + 事件为唯一扩展机制，自研 kernel 退役，贡献与顺序无关

- 状态：accepted
- 日期：2026-12-03
- 影响：`packages/core` 全部（`cordis.ts`、`host/`、`services/`、`bridge/`、`plugins/`、`node/`、`compat/`）；消费方 server / rpc / browser 的装配入口

## 背景

ADR-0002 的 `Capability` 接口长成 15 成员的 god interface（`pathRules` / `eventMiddlewares` 零实现者），装配顺序、init 串行、shutdown 循环全部手工维护；为动态装载引入 copy-on-write 贡献收集器与「拉取类 / 折叠类」生效矩阵。工具同名静默覆盖、block / hook / middleware 顺序全由插件数组顺序决定——顺序即语义，新增行为要么改中心文件、要么依赖其他插件的排列。

## 决策

- cordis 精确锁 `4.0.0-rc.14`，`src/cordis.ts` 是全仓库唯一的运行时 import 点；cordis 类型经 `@spherse/core` 再导出，插件不直接依赖 cordis 包
- 扩展面是一份事件清单：每种贡献一个事件，载荷是 `scope` 加单一类型的数组；turn 钩子、决策、观察各自是事件。不设 kernel 层，插件只依赖 cordis 的 ctx、服务、事件
- 贡献与顺序无关：同名工具冲突在装配时报 `ConflictError`；block / decorator / projector / previewTransform 带显式 priority；不保证监听器的派发与完成顺序
- 作用域树 app ctx → project fiber（`isolate`）→ session fiber；服务是稳定身份，依赖经 `inject` 声明，激活顺序由 inject 决定；init / shutdown / 监听摘除由 fiber 承载
- 不变量不做插件：路径穿越校验、写互斥、in-flight guard、event log、persist-before-callback、附件 sanitizer 钉在 `project` / `sessions` / `session` 内
- 外部插件契约改为 cordis Component（manifest 不变），`inject` 只能声明白名单内的服务

## 后果

- 正：新增贡献点 = 新增事件，不改任何接口；装卸自动生效，不再需要收集器与生效矩阵；同一套组件在 desktop（Node）与 browser（SharedWorker）两形态装配，差异只在平台插件
- 负：行为变化——同名工具从静默覆盖改为装配报错；贡献监听器抛错从「会话创建失败」改为「保留已 push 条目并 warn」；事件不标识监听器来源，无法按插件整体回滚
- 负：依赖 cordis rc 语义（PENDING fiber `await` 立即返回、监听器 `this` 是 Proxy、disposer 内不可解析服务等），由 `src/__tests__/cordis/rc14-semantics.test.ts` 探针钉住，rc 升级时最先变红
- 过渡：`compat/` 门面与 `/host` 子路径只为 RPC 消费方保形，随 NC4（RPC 方法组组件化）删除

## 原始记录

- `docs/dev/infra/2026-12-03-new-core-cordis-runtime/`（design + plan，含实现偏差记录）
- `docs/dev/investigation/2026-12-03-cordis-rc14-runtime-semantics/README.md`（rc.14 语义实测，18 项断言）
