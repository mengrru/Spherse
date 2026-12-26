# @spherse/contracts

跨进程边界的 wire 协议包：HTTP / WebSocket / IPC 的可序列化数据契约 + 运行时校验。server route、renderer API client、WS 边界与 Electron main/renderer IPC 复用同一套 schema / parser / 类型，是跨进程双侧共享协议。

- 契约进代码的由来见 [ADR-0007](../../docs/dev/decisions/0007-contracts-in-code.md)
- 运行时依赖仅 `@sinclair/typebox`；对 `@spherse/core` 仅 type-only 引用（消息字段经 `messages.ts` 开放骨架 schema 校验并按需以 `Type.Unsafe<T>(schema)` 对齐 core 类型）
- **定位边界**：只放跨进程传输的数据契约。in-process API 接口（如 app 的 `HostBridge`）不属于本包

## 文件组织

`src/` 按业务域一文件（`agents.ts`、`sessions.ts`、`websocket.ts`、`bus.ts`、`host.ts` 等），供 RPC 方法面（`rpc-methods.ts` 的 `rpcMethodSchemas` 与各方法组）、RPC 事件 scope 的 payload、server 资源面路由与 Electron IPC（`host.ts` 纯类型契约）共同消费；`src/index.ts` 聚合所有 `schemas` 与类型 re-export，是包唯一入口，新增域时在此处追加 import / spread / type re-export。

RPC 相关的三个文件各管一层：`rpc.ts` 是 frame envelope（call / sub / unsub / ping / close ↔ result / snapshot / event / pong；`close` 是客户端声明连接即将关闭的帧，不回包）、错误码（`RpcErrorCode`）与 scope 解析（`chatScope` / `busScope`；进程级 bus scope 以常量 `GLOBAL_BUS_PROJECT_ID` 作 projectId），`rpc-methods.ts` 是每个 RPC 方法的 params / result schema（`rpcMethodSchemas` 与方法名联合类型 `RpcMethodName`，同时作为全部 RPC 方法组 `params` 的单一权威来源），`websocket.ts` 只放 chat scope 的契约——server → client 帧与规范 `SessionEvent` 的 schema + parser（`parseChatServerEvent` / `parseChatSessionEvent`），不含心跳。

## Schema 定义规范

- **库**：`@sinclair/typebox` 的 `Type.*` 构造器。所有 schema 为 `Type.Object` / `Type.Array` / `Type.Union` 等纯数据描述，可同时用于运行时校验和类型推导（`Static<typeof schema>`）。
- **命名**：资源 + 操作风格，无 HTTP 动词前缀。例如 `triggerCreateRequest`、`triggerUpdateRequest`、`agentCreateResponse`、`sessionListResponse`。`Request` 后缀表示入站参数（RPC params 或路由 body），`Response` 后缀表示出站 payload，列表用 `*ListResponse`。
- **可选字段**：frontmatter 透传字段（如 `createdAt`、`model`）一律 `Type.Optional(...)`，因 core 的 store 不会保证所有文件都写出该字段。
- **消息骨架与 `Type.Unknown()` 边界**：消息对象（`websocket.ts`、`sessions.ts`、`debug.ts`）统一走 `messages.ts` 开放式骨架 schema（每个 `Type.Object` 显式传 `{ additionalProperties: Type.Unknown() }`，在校验 `role`/content block 骨架的同时防止 `Value.Parse` 与 Fastify 剥离 `_attachments`/`usage`/provider 扩展字段，并兼容历史迁移角色）。`Type.Unknown()` 仅留给语义上本就开放的载荷（用户 KV `data.ts`、通用 RPC 帧、工具 `args`/`partialResult`、`debug` `parameters`/`events[].data` 与上传 `file`）。
- **导出**：每个 contract 文件导出 `schemas` 对象（runtime schema 集合）+ `Static<>` 派生类型。`index.ts` 负责 re-export。

## 导出面规则（仓库「只导出被消费符号」红线的本包例外）

本包导出面镜像**契约面**而非消费面：schema 被 route / WS / bus 绑定即是使用，其派生类型名与消息 parser 是 wire 协议的词汇，**全集导出**，不因「当前无 TS 消费方 import」而裁剪——consumed ≠ used，裁剪派生名不删任何死代码，只给未来消费方制造求导出摩擦。孤儿 schema 的检出交给「contracts 与绑定面（RPC 方法 / 事件 scope / 路由）对应」的组织规则与契约测试，不靠导出裁剪。

边界：域 `schemas` 集、`Static<>` 派生类型、消息 parser、wire 上出现的常量（错误码等）属词汇，在例外内；与 wire 词汇无关的通用 helper 仍适用仓库红线（只导出被消费符号）。

## 契约测试

新增 / 修改 schema 后补 `src/__tests__/` 对应用例，确保正向样本通过、负向样本抛 `Invalid payload`。测试以 Fastify 实例验证 schema 的 body coercion 兼容性（fastify 为 devDependencies，仅测试消费）。

## 开发

```bash
npm run dev -w @spherse/contracts    # tsc --watch
npm test -w @spherse/contracts       # vitest
npm run lint -w @spherse/contracts   # eslint
```
