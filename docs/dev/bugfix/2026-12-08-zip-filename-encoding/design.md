# Bugfix: ZIP 文件名跨平台编码解码与 NFC 规范化

- 日期：2026-12-08
- 分支：`fix/zip-filename-encoding-4e7b`
- 范围：`packages/core/src/utils/zip.ts`、`packages/browser/src/worker/registry.ts`

## 1. 现象与根因

### 1.1 复现样本分析

对用户提供的 macOS Archive Utility 复现样本 `discrete-example-main 2.zip`（只读分析）检查 Central Directory 与 Local File Header：

- 总条目数 403，其中非 ASCII 文件名条目 303 条，`versionMadeBy` 为 `0x0314` / `0x030a`（UNIX / macOS Archive Utility）；
- **全部条目 General Purpose Bit Flag 为 `0x0000` 或 `0x0008`，均未置 bit 11（`0x0800` UTF-8 标志位）**；
- 扩展字段仅含 `0x7875`（Unix UID/GID）与 `0x5455`（Extended Timestamp），不含 Info-ZIP Unicode Path（`0x7075`）；
- 全部 303 条非 ASCII 文件名的原始字节均为合法 UTF-8，例如：
  - `e6 95 85 e4 ba 8b e7 a2 8e e7 89 87` → UTF-8 为 `故事碎片`，按 Latin-1 解码为 `æ\x95\x85äº\x8Bç¢\x8Eç\x89\x87`（去除不可见 C1 控制字符后显示为 `æäºç¢ç`）；
  - `0001-隔窗的瞬时频率.md` 按 Latin-1 显示为 `0001-éçªçç¬æ¶é¢ç.md`，与反馈完全吻合。

### 1.2 全仓 ZIP 路径排查

全仓所有生产 ZIP 解压与打包均收敛于 `packages/core/src/utils/zip.ts`：

- **解压**：
  - `parseProjectZipArchive` → `parseLocalProjectZip`（Browser 本地项目 ZIP 导入）
  - `parseSingleRootZip` → `parseMarketplaceProjectZip`（Desktop/Browser 市场项目安装）与 `installSkillZipBytes`（Desktop/Browser Skill ZIP 安装）
- **打包**：
  - `packFsPortToZip` → `exportProjectZip`（Browser 项目 ZIP 导出）

根因在解压侧：`packages/core/src/utils/zip.ts` 使用 `fflate` 的流式 `Unzip`。`fflate` 解析 LFH 时严格按 `bf & 2048` 判断编码；当 bit 11 未置位时直接调用 `strFromU8(nameBytes, true)` 按 Latin-1 逐字节解码，导致：

1. macOS Archive Utility / macOS & Linux `zip` CLI 产出的无 bit 11 UTF-8 ZIP 全部乱码；
2. Windows 中文系统自带「发送到 → 压缩(zipped)文件夹」产出的无 bit 11 GBK/GB18030 ZIP 全部乱码，且含 `0x5C` 尾字节的 GBK 字符（如 `淺` `9C 5C`）会被误判为路径分隔符 `\`；
3. 含 Info-ZIP Unicode Path（`0x7075`）扩展字段的归档被忽略；
4. macOS NFD 分解形式文件名未归一化为 NFC，影响跨平台路径匹配与重复路径检测。

打包侧核查：`fflate` 的 `Zip`（`ZipPassThrough` / `ZipDeflate`）对所有非 ASCII 文件名（UTF-8 字节长 ≠ UTF-16 码元长）已在 LFH 与 CDH 同时置位 `0x0800`（bit 11），只需补充回归单测锁定该不变量，并在 `sanitizeZipRootFolderName` 中增加 `.normalize("NFC")` 防止 80 字符截断拆分组合字符。

## 2. 修复方案

### 2.1 Central Directory + Local File Header 前置解析与元数据校验

将 `readEocdEntryCount` 扩展为 `readZipDirectoryEntries(zipBytes, limits, label)`：

1. 保留既有 EOCD 扫描、ZIP64 哨兵拦截、条目数上限与截断检测；
2. 顺序遍历 Central Directory（`0x02014b50`），校验边界及对应 `localHeaderOffset` 处的 Local File Header（`0x04034b50`），校验 CDH 与 LFH 原始文件名字节一致，按 `localHeaderOffset` 升序排列并校验相邻 LFH 头部区间无重叠（`next.localHeaderOffset >= prev.lfhHeaderEnd`），与 `fflate` `Unzip` 顺序扫描 LFH 一致；
3. 为每条记录计算 `expectedFflateName = strFromU8(rawNameBytes, (lfhFlags & 0x0800) === 0)`，在 `Unzip` 的 `handleFile` 回调中逐条比对 `file.name === entryMeta.expectedFflateName`，确保与 `fflate` 解压流严格 1:1 锁步对齐。

### 2.2 跨平台文件名解码优先级与 NFC 规范化

对每个条目按以下优先级确定原始名称，再统一 `.normalize("NFC")`：

1. **GPB bit 11（`0x0800`）已置位**（CDH 或 LFH）：使用 `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` 解码（不剥离开头 `EF BB BF`）；若异常（损坏归档错误置位 bit 11），降级进入后续步骤。
2. **Info-ZIP Unicode Path Extra Field（`0x7075`）**：依次检查 CDH、LFH 的 extra field；校验 `version === 1`、`dataSize > 5` 且 `NameCRC32 === crc32(rawNameBytes)` 后，用 `utf-8`（`fatal: true, ignoreBOM: true`）解码。
3. **纯 ASCII 字节**（全部 `< 0x80`）：直接按 ASCII 解码。
4. **遗留非 ASCII 条目（无 bit 11、无有效 `0x7075`）**：先对非 `__MACOSX/` 业务条目做**归档级一致性探测**（避免 `__MACOSX/` 垃圾条目干扰跨系统归档投票，并避免 GBK 归档中约 18% 合法双字节 UTF-8 碰撞汉字如 `楼` `C2 A5` 被单独错解为 `¥`）：
   - 若投票集内**全部**条目均通过 `TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` → 投票集按 `utf-8` 解码（覆盖 macOS Archive Utility / Linux `zip`）；
   - 否则若全部通过 `TextDecoder("gb18030", { fatal: true })` → 投票集按 `gb18030` 解码（覆盖 Windows 中文资源管理器 GBK/GB18030）；
   - 其余未决条目（含混合编码、被排除投票的 `__MACOSX/`、或西欧 Latin-1/Windows-1252）→ 按条目依次尝试 `utf-8`（fatal）→ `gb18030`（fatal）→ `windows-1252`（兜底）。
   - **已知边界权衡**：无编码元数据时优先中文 GB18030 再回退西欧 Windows-1252；对于重音字节后紧接 ASCII 字母/下划线（`0x40..0x7E`）的纯西欧无 bit 11 归档（如 `über.md`），字节对可能满足 GB18030 合法性。
5. **统一 NFC 归一化**：所有解码后的文件名统一执行 `.normalize("NFC")`，确保 macOS NFD 文件名（如 `cafe\u0301.md`、韩文/日文浊音分解形）归一化为 NFC；若归档内存在 NFD 与 NFC 同名冲突，由既有冲突校验统一拦截报错。

### 2.3 路径安全

- 解码与 NFC 归一化先于路径分隔符拆分与校验执行：
  - 含 `0x5C` 尾字节的 GBK 字符在解码后为单个汉字，不会被误判为反斜杠；
  - 来自 `0x7075` 或遗留编码的恶意 `../`、盘符（含 `parseSingleRootZip` 与 `parseProjectZipArchive` 对全部嵌套子段的 `DRIVE_PREFIX_RE` 对齐拦截）、NUL 字节均由既有路径校验拦截；
  - 校验通过的规范路径再经 `toProjectRelativePath` 二次不变量断言，确保与仓库路径安全红线一致。
- `sanitizeZipRootFolderName` 与 `packages/browser/src/worker/registry.ts` 的 `normalizeProjectDisplayName` 同步增加 `.normalize("NFC")`。

## 3. 验证计划

- 单元测试（`packages/core/src/__tests__/utils/zip.test.ts`）：
  - macOS 无 bit 11 的 UTF-8（同时覆盖 `parseSingleRootZip` 与 `parseLocalProjectZip`）；
  - Windows GBK/GB18030 无 bit 11（含 `0x5C` 尾字节汉字与多文件归档内碰巧合法 UTF-8 的 GBK 汉字如 `楼`）；
  - 标准 UTF-8 bit 11；
  - Info-ZIP `0x7075` Unicode Path（含有效 CRC-32、失配 CRC-32 忽略、及 `0x7075` 内含路径穿越拒绝）；
  - 西欧 Windows-1252 回退与混合编码归档回退；
  - macOS NFD → NFC 归一化与 NFD/NFC 冲突拒绝；
  - LFH/CDH 文件名不一致篡改拒绝；
  - 导出 ZIP（`exportProjectZip` / `packFsPortToZip`）对非 ASCII 目录、deflate 文件、预压缩 pass-through 文件均正确设置 LFH 与 CDH bit 11。
- Browser 集成测试（`packages/browser/src/__tests__/project-import-export.browser.test.ts`）：验证无 bit 11 macOS UTF-8 与 Windows GBK 项目 ZIP 导入 Browser OPFS 运行时无乱码。
- 只读脚本验证复现样本 `discrete-example-main 2.zip`（macOS Archive Utility 产出）通过 `parseLocalProjectZip` 完整解析无乱码。
- 全仓 `npm run verify` + Browser E2E。
