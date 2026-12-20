# @spherse/presets

预置模板与静态内容包：builtin skill 源码、预置 agent 与新项目初始化物料。全局定位与 package 边界见 `docs/official/architecture/index.md`；数据文件的格式与存储约定见 `docs/official/data-conventions.md`。（提示词模板已迁移至 spherse-assets 仓库的 `prompts/`，经 OSS 提示词市场下发，不再属于本包。）

## 构建期同步（scripts/sync-templates.mjs）

构建前执行 sync 脚本，将磁盘模板生成为 `src/generated/` 下可导入的 TypeScript 常量（产物 gitignore，构建时再生）：

| 产物 | 来源 | 消费方 |
|---|---|---|
| `AGENT_TEMPLATE` | `templates/agent-template.md` | app AgentDialog 新建 agent 的默认模板 |
| `AGENT_THEME_TEMPLATE` | `templates/agent-theme-template.css` | 无代码消费，仅参考物料 |
| `AGENTS_INDEX_TEMPLATE` | `templates/agents-index-template.md` | core 写新项目 AGENTS.md |
| `PRESET_SKILLS` | `presets.json` 的 `presetSkills` | 无运行时代码消费，仅为声明列表（驱动 builtin 合并的是 `PRESET_SKILL_SOURCES`） |
| `PRESET_AGENTS` | `presets.json` 的 `presetAgents` + `templates/preset-agents/<dir>.md` 完整内容（含 frontmatter `name`） | `initPresets()` |
| `PRESET_SKILL_SOURCES` | 递归读取 `skills/` 下声明的 skill 目录 | `SkillStore` 通过 `@spherse/presets/skills` 子路径按需异步加载并内存合并为 builtin skill（根入口保留兼容导出） |
| `QUICKSTART_SIDE_PANEL_HTML` / `QUICKSTART_FLOATING_ASSISTANT_HTML` | `templates/quickstart/side-panel.html` 与 `floating-assistant.html` | `@spherse/browser` Worker 创建快速开始项目时经 `@spherse/presets/quickstart` 子路径按需动态加载（不在根入口导出） |

声明缺失（skill dir 在 `skills/` 下不存在、agent `.md` 缺失或缺 frontmatter `name`）时构建报错退出。

修改 `templates/` 或 `skills/` 下的源文件后，通过 `npm run build --workspace=packages/presets` 或 root `npm run build` 触发同步，确保生成内容可用。

## presets.json 格式

声明新项目创建时注入的预置内容（`presetSkills`、`presetAgents`）：

```json
{
  "presetSkills": [
    { "dir": "spherse-guide" },
    { "dir": "spherse-create-ui-theme" },
    { "dir": "spherse-create-agent-chat-theme" },
    { "dir": "spherse-use-ui-sdk" },
    { "dir": "spherse-build-data-app" },
    { "dir": "spherse-write-html" },
    { "dir": "spherse-create-skill" }
  ],
  "presetAgents": [
    { "dir": "assistant", "slugBase": "assistant" }
  ]
}
```

- `presetSkills[].dir`：`skills/` 下的目录名，内容打包为 builtin skill 源码，运行时内存合并（source `builtin`），不复制到项目磁盘
- `presetAgents[].dir`：`templates/preset-agents/<dir>.md` 文件名（不含扩展名），完整 agent profile（frontmatter 声明 `name`、`tools` 等，正文为 system prompt）；展示 `name` 从 frontmatter 提取，不在 presets.json 重复声明
- `presetAgents[].slugBase`：agent 目录 slug 前缀（与 shortId 拼接成 agent slug）

## 运行时注入（initPresets）

新建项目时 `openProject`（`ProjectComponent`）检测首次创建，调用 core 的 `initPresets()`：

- 创建空的 `.spherse/skills/` 目录（供用户自建 project-local skill）
- 按 `PRESET_AGENTS` 创建预置 agent（id / createdAt 由 `AgentsService.create` 生成；单项失败仅告警不中断）
  - 当前内置「小助手」（slugBase `assistant`）：`tools` 开启除 `run_command` 外的内置工具（含 `manage_agent`、`manage_trigger` 与 `manage_project_config`），并经 `memory: { enabled: true }` 开启全部 5 个记忆工具；其中 `manage_agent` / `manage_trigger` 写操作受审批门控，`manage_project_config` 豁免审批

非新建项目（已存在项目重新打开）不触发注入；注入后的预置 agent 属用户所有，可自由修改或删除。builtin skill 不落盘，由 `SkillStore` 在首次读取时经 `@spherse/presets/skills` 子路径按需异步加载 `PRESET_SKILL_SOURCES` 并内存合并，随 app 升级更新；用户在 `.spherse/skills/` 下自建的同名 project skill 按 name 覆盖 builtin。

## 维护守则

- `skills/` 下的 SKILL.md 是 LLM-facing 内容（会进入 agent 的 skill catalog 与 `load_skill` 全文），修改措辞等同于修改产品行为，需谨慎评审
- 主题类 skill（`spherse-create-ui-theme` / `spherse-create-agent-chat-theme`）与 design system、聊天 DOM / CSS token 强耦合——改 `packages/app` 相关实现时必须检查两者是否需要同步
- 主题类 skill 优先说明可用钩子与必要的 DOM / 作用域事实，限制性说明只保留影响正确性的重点，避免重复罗列禁止项挤占上下文与设计空间。
- presets.json 声明与磁盘内容的一致性由构建期校验兜底，新增条目直接改 json + 放文件即可
