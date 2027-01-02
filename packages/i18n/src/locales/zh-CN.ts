export const zhCN = {
  // 应用初始化时的加载占位文案
  "app.loading": "加载中...",
  // web/桌面端断线重连后自动补拉数据失败时右下角 toast 提示（补偿会在下次重连时再次尝试）
  "app.resumeSyncFailed": "连接不可用，部分数据可能未及时刷新",
  // Browser 本地运行时启动超时恢复页主标题（App.tsx 渲染 StartupRecoveryView 时）
  "app.startup.timeoutTitle": "本地运行环境启动超时",
  // Browser 本地运行时启动超时恢复页说明文案（引导用户点击重试或刷新页面，安抚数据安全）
  "app.startup.timeoutDesc": "浏览器本地运行环境未能及时就绪，请点击重试或刷新页面（本地空间数据不会丢失）。",
  // Browser 本地运行时启动异常恢复页主标题（非超时类初始化失败时展示）
  "app.startup.failedTitle": "本地运行环境启动失败",
  // Browser 本地运行时启动异常恢复页说明文案（提示用户点击重试或刷新恢复）
  "app.startup.failedDesc": "初始化本地运行环境时遇到异常，请点击重试或刷新页面恢复。",
  // 启动恢复页主操作按钮（触发重连并重试恢复项目列表）
  "app.startup.retry": "重试",
  // 启动恢复页重试进行中的按钮禁用态文案
  "app.startup.retrying": "正在重试…",
  // 启动恢复页次操作按钮（强制刷新当前页面）
  "app.startup.reload": "刷新页面",
  // 设置弹窗标题
  "settings.title": "设置",
  // 设置弹窗中的文本模型 tab 标签
  "settings.tabs.text": "文本模型",
  // 设置弹窗中的图片生成 tab 标签
  "settings.tabs.image": "生图模型",
  // 设置弹窗中的通用 tab 标签
  "settings.tabs.general": "通用",
  // 默认模型下拉框的标签
  "settings.models.defaultModel": "默认模型",
  // 默认模型下拉框的占位提示
  "settings.models.selectPlaceholder": "-- 请选择 --",
  // 思考强度下拉框的标签（控制模型回答前的推理深度）
  "settings.models.thinkingLevel": "思考强度",
  // 思考强度旁 info tooltip：说明仅对支持推理的模型生效，超出支持范围会就近取档
  "settings.models.thinkingLevelHint": "控制模型回答前的思考深度，仅对支持推理的模型生效；超出模型支持范围时会自动就近调整。",
  // 思考强度选项：关闭思考（节省 token）
  "settings.models.thinkingLevel.off": "关闭",
  // 思考强度选项：低
  "settings.models.thinkingLevel.low": "低",
  // 思考强度选项：中（默认）
  "settings.models.thinkingLevel.medium": "中",
  // 思考强度选项：高
  "settings.models.thinkingLevel.high": "高",
  // 尚未配置任何 API Key 时的提示
  "settings.models.configureFirst": "请先配置 API Key",
  // 默认模型下拉搜索框的占位提示（打开下拉后输入模型名称筛选）
  "settings.models.searchPlaceholder": "搜索模型…",
  // 默认模型下拉搜索无匹配结果时的提示
  "settings.models.noResults": "未找到匹配的模型",
  // 设置弹窗图片模型下拉项与触发器旁的能力徽章，标记该图片模型支持图生图（参考图输入）
  "settings.models.imageToImageBadge": "图生图",
  // 模型提供商区域标题
  "settings.models.providers": "模型提供商",
  // 文本模型 tab「模型提供商」标题旁 info tooltip 的前半段文案（后接可点击的 DeepSeek 链接），提示只需填一个提供商的密钥、推荐 DeepSeek
  "settings.models.providersHintPre": "只需填写任一提供商的 API Key 即可使用。还没有密钥？推荐使用 ",
  // 文本模型 tab「模型提供商」标题旁 info tooltip 的后半段文案（紧跟 DeepSeek 链接之后）
  "settings.models.providersHintPost": "。",
  // 文本模型 tab「模型提供商」标题旁 info 图标的完整无障碍标签（aria-label，供屏幕阅读器朗读，无需断句）
  "settings.models.providersHintAria": "只需填写任一提供商的 API Key 即可使用。还没有密钥？推荐使用 DeepSeek。",
  // 保存按钮文案
  "settings.models.save": "保存",
  // 保存按钮的加载中状态
  "settings.models.saving": "保存中...",
  // 保存成功提示
  "settings.models.saved": "已保存",
  // 保存失败提示
  "settings.models.saveFailed": "保存失败",
  // 关闭按钮
  "settings.models.close": "关闭",
  // 文本模型 tab → 高级设置折叠区标题（点击展开/收起 temperature、top_p 等采样参数）
  "settings.models.advanced": "高级设置",
  // 高级设置折叠区顶部的警示文案（提示用户改参数有副作用、无需求不要动）
  "settings.models.advancedTip": "调整这些参数会影响模型的输出表现。如果没有明确的需求，建议保持默认。",
  // 高级设置 → temperature 数字输入框的标签
  "settings.models.temperature": "Temperature",
  // 高级设置 → temperature 输入框的 placeholder（未设置时显示，代表用 provider 默认）
  "settings.models.temperaturePlaceholder": "默认",
  // 高级设置 → temperature 输入框下方的范围说明与行为提示
  "settings.models.temperatureHint": "通常 0–2，值越低输出越确定，越高越随机。留空使用模型默认值。",
  // 高级设置 → temperature「恢复默认」按钮（清空回 unset 状态）
  "settings.models.temperatureReset": "恢复默认",
  // 高级设置 → top_p 数字输入框的标签
  "settings.models.topP": "Top P",
  // 高级设置 → top_p 输入框的 placeholder（未设置时显示，代表用 provider 默认）
  "settings.models.topPPlaceholder": "默认",
  // 高级设置 → top_p 输入框下方的范围说明与行为提示
  "settings.models.topPHint": "通常 0–1，与 temperature 共同控制采样：只从累积概率达到 top_p 的候选词中选取。留空使用模型默认值。",
  // 高级设置 → top_p「恢复默认」按钮（清空回 unset 状态）
  "settings.models.topPReset": "恢复默认",
  // provider 状态标签：已填写 API Key
  "settings.provider.apiKeyProvided": "已提供 API Key",
  // provider API Key 输入框占位提示
  "settings.provider.apiKeyPlaceholder": "API密钥",
  // 已配置 provider 的 Key 输入框占位提示（服务端不回传 Key，仅提示已存储）
  "settings.provider.apiKeyConfigured": "已配置",
  // 模型配置加载失败（server 不可达或版本过旧）的错误提示
  "settings.models.loadFailed": "无法加载模型配置：请检查与桌面的连接，或升级桌面端到最新版本。",
  // provider 状态标签：尚未连接
  "settings.provider.notConnected": "未连接",
  // 模型提供商列表的搜索框占位提示（当提供商数量超过 6 个时显示，输入名称或 id 筛选）
  "settings.provider.searchPlaceholder": "搜索供应商…",
  // 模型提供商列表搜索无匹配结果时的提示
  "settings.provider.noResults": "未找到匹配的供应商",
  // provider 连接按钮的已连接状态
  "settings.provider.connected": "已连接",
  // provider 按钮悬停时的断开连接文案
  "settings.provider.disconnect": "断开连接",
  // provider 连接按钮
  "settings.provider.connect": "连接",
  // 文本模型 tab → 模型提供商列表下方的「添加自定义供应商」按钮文案
  "settings.provider.addCustom": "添加自定义供应商",
  // ModelProviderItem 行内 badge，标识该供应商为用户自定义
  "settings.provider.customBadge": "自定义",
  // ModelProviderItem 行内 badge，标识本地服务器等无需鉴权的供应商
  "settings.provider.keylessBadge": "无需 API Key",
  // keyless badge 旁的辅助说明（tooltip），说明本地服务通常无需 API Key
  "settings.provider.keylessHint": "本地服务通常无需 API Key",
  // Spherse 云供应商卡片未登录态徽标，标识提供免费额度
  "settings.provider.cloudFreeCreditsBadge": "免费额度",
  // Spherse 云供应商卡片余额归零时的状态徽标
  "settings.provider.cloudExhaustedBadge": "额度已用尽",
  // Spherse 云供应商卡片未登录态的引导文案
  "settings.provider.cloudSignInHint": "登录获得免费 DeepSeek 使用额度",
  // Spherse 云供应商卡片未登录态的登录按钮，点击切换至账户 Tab
  "settings.provider.cloudSignInButton": "登录",
  // Spherse 云供应商卡片及账户 Tab 展示剩余积分的标签
  "settings.provider.cloudBalanceLabel": "剩余额度",
  // 剩余积分与初始赠额格式，如「99.85 / 100 积分」
  "settings.provider.cloudBalanceValue": "{remaining} / {total} 积分",
  // 正在拉取积分余额时的占位提示
  "settings.provider.cloudBalanceLoading": "正在加载额度…",
  // 积分余额拉取失败时的提示文案
  "settings.provider.cloudBalanceError": "无法获取额度",
  // 刷新积分余额按钮的 aria-label / tooltip
  "settings.provider.cloudBalanceRefresh": "刷新额度",
  // Spherse 云供应商卡片余额归零时的引导提示
  "settings.provider.cloudExhaustedHint": "免费额度已用尽，可在下方配置其他供应商 API Key 继续使用。",
  // 新建自定义供应商对话框标题
  "settings.provider.dialog.titleAdd": "添加自定义供应商",
  // 编辑自定义供应商对话框标题
  "settings.provider.dialog.titleEdit": "编辑自定义供应商",
  // 自定义供应商对话框「名称」字段标签
  "settings.provider.dialog.name": "名称",
  // 名称输入框 placeholder
  "settings.provider.dialog.namePlaceholder": "我的供应商",
  // 自定义供应商对话框「Base URL」字段标签
  "settings.provider.dialog.baseUrl": "Base URL",
  // Base URL 输入框 placeholder（示例：Ollama）
  "settings.provider.dialog.baseUrlPlaceholder": "http://localhost:11434/v1",
  // 自定义供应商对话框「模型 ID」字段标签
  "settings.provider.dialog.models": "模型 ID",
  // 模型 ID 输入框 placeholder
  "settings.provider.dialog.modelsPlaceholder": "llama3.1, qwen2.5",
  // 模型 ID 字段下方辅助说明
  "settings.provider.dialog.modelsHint": "多个模型 ID 用逗号或换行分隔",
  // 自定义供应商对话框 keyless 开关标签
  "settings.provider.dialog.keyless": "无需 API Key",
  // keyless 开关描述，说明适用于本地部署无鉴权的服务
  "settings.provider.dialog.keylessDesc": "适用于本地部署（Ollama、LM Studio 等）无鉴权的服务",
  // 自定义供应商对话框「上下文长度」字段标签（供应商级，应用于该供应商全部模型）
  "settings.provider.dialog.contextWindow": "上下文长度",
  // 上下文长度输入框 placeholder，{value} 为默认值（tokens 数，留空使用默认）
  "settings.provider.dialog.contextWindowPlaceholder": "默认 {value}",
  // 自定义供应商对话框「最大输出长度」字段标签（供应商级，应用于该供应商全部模型）
  "settings.provider.dialog.maxTokens": "最大输出长度",
  // 最大输出长度输入框 placeholder，{value} 为默认值（tokens 数，留空使用默认）
  "settings.provider.dialog.maxTokensPlaceholder": "默认 {value}",
  // 上下文长度 / 最大输出长度两个字段下方的辅助说明
  "settings.provider.dialog.limitsHint": "单位为 token，留空使用默认值；应用于该供应商的全部模型",
  // 自定义供应商对话框「自定义 Header」字段标签
  "settings.provider.dialog.headers": "自定义 Header",
  // 自定义 Header 输入框 placeholder（每行一个 Name: Value）
  "settings.provider.dialog.headersPlaceholder": "X-Title: My App",
  // 自定义 Header 字段下方辅助说明
  "settings.provider.dialog.headersHint": "每行一个，格式 Name: Value，随该供应商的全部请求发送",
  // 校验错误：自定义 Header 存在格式非法的行，{line} 为行号
  "settings.provider.dialog.errHeadersInvalid": "第 {line} 行 Header 格式非法：需为非空的 Name: Value",
  // 校验错误：上下文长度或最大输出长度填写后不是正整数
  "settings.provider.dialog.errLimitInvalid": "请输入正整数",
  // 自定义供应商对话框保存按钮
  "settings.provider.dialog.save": "保存",
  // 自定义供应商对话框取消按钮
  "settings.provider.dialog.cancel": "取消",
  // 校验错误：名称为空
  "settings.provider.dialog.errNameRequired": "请输入名称",
  // 校验错误：Base URL 为空
  "settings.provider.dialog.errBaseUrlRequired": "请输入 Base URL",
  // 校验错误：Base URL 格式非法
  "settings.provider.dialog.errBaseUrlInvalid": "Base URL 必须是合法的 http(s) 地址",
  // 校验错误：未填写模型 ID
  "settings.provider.dialog.errModelsRequired": "请至少填写一个模型 ID",

  // 设置弹窗「移动端」tab 标签（仅桌面端 mobile access 启用时可见）
  "settings.tabs.mobile": "移动端",
  // 移动端 tab → 面板顶部简介文案：提示需先安装 cloudflared，启用后扫码即可远程连接，使用时需保持电脑与桌面端开启
  "settings.mobile.description": "启用后使用手机扫描下方二维码，即可远程连接到本桌面端。使用移动端期间请保持电脑开机、Spherse 桌面端运行。",
  // 移动端 tab → 快速隧道模式未启用时的前置提醒：需先安装 cloudflared 才能使用
  "settings.mobile.cloudflaredPrerequisite": "开启前请先安装 cloudflared（macOS：brew install cloudflared；Windows：winget install cloudflared）。",
  // 移动端 tab → 「连接方式」字段标签（选择快速隧道或自有域名两种暴露方式）
  "settings.mobile.mode": "连接方式",
  // 移动端 tab → 连接方式选项：快速隧道（Cloudflare 自动分配 *.trycloudflare.com 临时域名，需本地安装 cloudflared）
  "settings.mobile.mode.quick": "快速隧道",
  // 移动端 tab → 连接方式选项：自有域名（用户自行运行 cloudflared / 反向代理，使用自己的域名）
  "settings.mobile.mode.manual": "自有域名",
  // 移动端 tab → 选中「快速隧道」时显示的说明（需安装 cloudflared，由应用自动启动）
  "settings.mobile.mode.quickHint": "由应用自动启动 Cloudflare Quick Tunnel。此种连接方式下访问速度可能较慢、不稳定。需先安装 cloudflared。",
  // 移动端 tab → 选中「自有域名」时显示的说明（用户自行配置并运行隧道 / 反向代理）
  "settings.mobile.mode.manualHint": "使用你自己的域名。需自行运行 cloudflared 或其它反向代理工具。",
  // 移动端 tab → 自有域名模式下「本地服务 URL」字段标签（供用户在 Cloudflare 隧道配置中填写的 service URL，如 http://localhost:12345）
  "settings.mobile.serverUrl": "本地服务 URL",
  // 移动端 tab → 本地服务 URL 旁「复制」按钮文案
  "settings.mobile.copyServerUrl": "复制",
  // 移动端 tab → 复制本地服务 URL 成功后的 toast
  "settings.mobile.serverUrlCopied": "URL 已复制到剪贴板",
  // 移动端 tab → 自有域名模式下「公网域名」字段标签（用户填写的自己的域名，用于生成二维码）
  "settings.mobile.manualDomain": "公网域名",
  // 移动端 tab → 公网域名旁「保存」按钮文案
  "settings.mobile.saveDomain": "保存",
  // 移动端 tab → 自有域名模式下的配置指引（提示用户将域名通过 cloudflared / 反代指向本地端口）
  "settings.mobile.manualSetupHint": "请在本地运行 cloudflared 或其它反向代理工具，将你的域名指向上方本地服务 URL，然后在下方填写可访问的公网域名。",
  // 移动端 tab → Cloudflare 隧道官方文档链接文案
  "settings.mobile.cloudflareDocs": "查看 Cloudflare 隧道文档",
  // 移动端 tab → 自有域名模式下尚未填写域名时二维码区域的占位提示
  "settings.mobile.manualDomainEmpty": "请填写并保存公网域名以生成二维码",
  // 移动端 tab → 启用按钮文案（disabled → enabled，快速隧道模式）
  "settings.mobile.enable": "启用快速隧道开启移动端访问",
  // 移动端 tab → 停用按钮文案（enabled → disabled）
  "settings.mobile.disable": "停用移动端访问",
  // 移动端 tab → 令牌字段「显示」按钮（切换令牌明文/掩码）
  "settings.mobile.tokenShow": "显示",
  // 移动端 tab → 令牌字段「隐藏」按钮（切换令牌明文/掩码）
  "settings.mobile.tokenHide": "隐藏",
  // 移动端 tab → 「访问令牌」字段标签（脱敏显示的 Bearer Token）
  "settings.mobile.token": "访问令牌",
  // 移动端 tab → 令牌字段下方说明（提示令牌等同完整访问权限，不要外泄）
  "settings.mobile.tokenHint": "令牌等同完整访问权限。任何持有令牌的人都可以读取空间内容并与你的 AI 对话，请勿外泄。",
  // 移动端 tab → 「复制令牌」按钮文案
  "settings.mobile.copyToken": "复制令牌",
  // 移动端 tab → 「重新生成令牌」按钮文案
  "settings.mobile.regenerateToken": "重新生成令牌",
  // 移动端 tab → 重新生成令牌前的确认提示（提醒会让所有已连接手机掉线、需重新扫码）
  "settings.mobile.regenerateConfirm": "重新生成令牌会使所有已连接的手机立即掉线，且需要重新扫码。确定继续？",
  // 移动端 tab → 「隧道状态」字段标签（Cloudflare Quick Tunnel 当前状态）
  "settings.mobile.tunnelStatus": "隧道状态",
  // 移动端 tab → 隧道状态值：已停止
  "settings.mobile.tunnelStatus.stopped": "已停止",
  // 移动端 tab → 隧道状态值：启动中
  "settings.mobile.tunnelStatus.starting": "启动中…",
  // 移动端 tab → 隧道状态值：运行中
  "settings.mobile.tunnelStatus.running": "运行中",
  // 移动端 tab → 隧道状态值：错误
  "settings.mobile.tunnelStatus.error": "错误",
  // 移动端 tab → 「重启隧道」按钮文案（手动重启 cloudflared 进程，URL 会变化）
  "settings.mobile.restartTunnel": "重启隧道",
  // 移动端 tab → 「公网地址」字段标签（当前 tunnel 的 *.trycloudflare.com URL）
  "settings.mobile.publicUrl": "公网地址",
  // 移动端 tab → 公网地址旁「复制」按钮文案
  "settings.mobile.copyUrl": "复制地址",
  // 移动端 tab → QR 码下方提示文案，引导用户用手机扫码
  "settings.mobile.scanQr": "用手机扫描下方二维码以连接",
  // 移动端 tab → QR 码下方安全提示，提醒二维码等同访问权限、切勿外泄
  "settings.mobile.qrWarning": "二维码包含访问令牌，请勿截图外泄或分享给他人。",
  // 移动端 tab → 操作进行中的通用 loading 文案
  "settings.mobile.working": "处理中…",
  // 移动端 tab → cloudflared 二进制未找到时的错误提示
  "settings.mobile.cloudflaredMissing": "未找到 cloudflared 可执行文件。请确认系统 PATH 中已安装 cloudflared，或参考 Cloudflare 官方文档安装。",
  // 移动端 tab → 复制令牌成功后的 toast
  "settings.mobile.tokenCopied": "令牌已复制到剪贴板",
  // 移动端 tab → 复制公网地址成功后的 toast
  "settings.mobile.urlCopied": "地址已复制到剪贴板",

  // 设置弹窗「账号」tab 标签（browser 云端账号）
  "settings.tabs.account": "账号",
  // 账号 tab 标题
  "settings.account.title": "云端账号",
  // 账号 tab 正在拉取登录态时的加载提示
  "settings.account.loading": "正在检查登录状态…",
  // 账号 tab 未登录态说明文案
  "settings.account.signedOutDesc": "本地数据可离线使用；登录账号以启用后续云端同步等平台服务。",
  // 账号 tab 使用 GitHub 登录按钮
  "settings.account.signInGitHub": "使用 GitHub 登录",
  // 账号 tab 点击登录后跳转中的按钮文案
  "settings.account.redirecting": "正在跳转…",
  // 账号 tab 已登录态的第三方来源标识，{provider} 为提供商名称
  "settings.account.signedInVia": "通过 {provider} 登录",
  // 账号 tab 用户未设置显示名与邮箱时的兜底称呼
  "settings.account.unnamedUser": "未命名用户",
  // 账号 tab 退出登录按钮
  "settings.account.signOut": "退出登录",
  // 账号 tab 退出登录请求中的按钮文案
  "settings.account.signingOut": "正在退出…",
  // 账号 tab 退出登录失败时的 toast
  "settings.account.signOutFailed": "退出登录失败，请稍后重试",
  // 账号 tab 网络不可达时的错误说明
  "settings.account.errorNetwork": "无法连接云端服务，请检查网络后重试（本地数据不受影响）。",
  // 账号 tab 服务端异常或响应非法时的错误说明
  "settings.account.errorServer": "云端服务暂时不可用，请稍后重试（本地数据不受影响）。",
  // 账号 tab 错误态重试按钮
  "settings.account.retry": "重试",
  // OAuth 回调验真成功后的 toast
  "settings.account.signInSuccess": "登录成功",
  // OAuth 回调用户主动取消授权时的 toast
  "settings.account.cancelled": "已取消登录授权",
  // OAuth 回调临时会话过期时的 toast
  "settings.account.sessionExpired": "登录会话已过期，请重新尝试",
  // OAuth 回调其他失败时的 toast
  "settings.account.oauthFailed": "登录失败，请稍后重试",
  // OAuth 回调完成但未能读取到会话 Cookie 时的 toast
  "settings.account.cookieBlocked": "未能保存登录状态，请检查浏览器是否拦截了 Cookie",
  // OAuth 回调完成但拉取 /v1/auth/me 失败时的 toast
  "settings.account.signInVerifyFailed": "登录完成但暂时无法验证状态，请稍后在设置中重试",

  // 设置弹窗「关于」tab 标签
  "settings.tabs.about": "关于",
  // 设置弹窗「帮助」tab 标签
  "settings.tabs.help": "帮助",
  // 帮助 tab 内的小节标题，指代在线文档资源
  "settings.help.title": "文档",
  // 帮助 tab 内的说明文案，介绍文档涵盖的内容
  "settings.help.description": "查看 Spherse 的使用文档、配置指南与示例。",
  // 帮助 tab 内打开文档的按钮文案，点击在系统浏览器打开 landing /docs 页
  "settings.help.openDocs": "查看文档",
  // 帮助 tab 内（仅 browser surface）快速开始引导项目小节标题
  "settings.help.quickStartTitle": "快速开始",
  // 帮助 tab 内（仅 browser surface）快速开始引导项目说明文案
  "settings.help.quickStartDescription": "创建一个带引导面板与悬浮小助手的入门空间，随时跟着边聊边玩。",
  // 帮助 tab 内（仅 browser surface）创建引导项目的按钮文案
  "settings.help.createQuickStart": "创建引导空间",
  // 关于 tab → 当前版本号前的标签
  "settings.about.version": "当前版本",
  // 关于页 web 端显示的桌面端（所连 server）版本行
  "settings.about.desktopVersion": "桌面端版本：",
  // 关于 tab → 检查更新按钮（idle 态）
  "settings.about.checkUpdate": "检查更新",
  // 检查更新按钮 loading 态（checking）
  "settings.about.checking": "检查中...",
  // 检查更新按钮（upToDate 态，灰色禁用，原地显示不弹 toast）
  "settings.about.upToDate": "已是最新版本",
  // 检查更新失败时的错误文案（error 态，原地显示）
  "settings.about.checkFailed": "检查更新失败，请稍后重试",
  // error 态的重试按钮
  "settings.about.retry": "重试",
  // error 态引导用户前往官网下载页（landing page，按平台/架构自动选包）手动下载新版本的按钮
  "settings.about.gotoDownloadPage": "前往官网下载",
  "settings.about.clearCacheUpdate": "清除缓存并更新",
  "settings.about.clearingCache": "正在清除缓存...",
  // 更新确认弹窗标题，{version} 为新版本号
  "settings.update.newVersion": "发现新版本 v{version}",
  // 更新确认弹窗中 release notes 区域标题
  "settings.update.releaseNotes": "更新内容",
  // 更新确认弹窗 → 同意下载按钮
  "settings.update.download": "立即更新",
  // 更新确认弹窗 / 更新提醒 toast → Windows 后台下载按钮（应用内下载，不阻塞使用）
  "settings.update.backgroundDownload": "后台下载",
  // 更新确认弹窗 → 稍后按钮（关闭弹窗）
  "settings.update.later": "稍后",
  // 下载进度文案，{percent} 为百分比数字
  "settings.update.downloading": "下载中 {percent}%",
  // 下载中取消按钮
  "settings.update.cancel": "取消",
  // 下载失败错误文案
  "settings.update.downloadError": "下载失败",
  // 下载完成弹窗标题
  "settings.update.downloaded": "更新已下载完成",
  // 下载完成弹窗描述（提示需要重启才能完成安装）
  "settings.update.downloadedDesc": "重启应用以完成安装",
  // 下载完成弹窗 / toast → Windows 安装并重启按钮（静默安装新版本后自动重启）
  "settings.update.installAndRestart": "安装并重启",
  // 下载完成弹窗 → 稍后重启按钮
  "settings.update.restartLater": "稍后重启",
  // macOS 通知模式 → 打开 GitHub Releases 下载页的按钮
  "settings.update.gotoDownload": "前往下载",
  // 自动检测发现新版本 → 右下角 toast 的「去更新」按钮，打开平台对应下载链接
  "settings.update.goUpdate": "去更新",

  // --- Project ---
  // 打开/创建项目时选中了位于 Spherse 应用目录内（更新会被覆盖清空）的文件夹 → 警告框标题
  "project.unsafeLocation.title": "不建议在此位置存放空间",
  // 警告框正文：解释应用目录内的项目数据会在更新时丢失
  "project.unsafeLocation.message": "该位置位于 Spherse 应用目录内，更新 Spherse 时该位置会被覆盖清空，空间数据会丢失。建议将空间移动到其他位置后再打开。",
  // 警告框按钮：仍要在此位置打开项目
  "project.unsafeLocation.openAnyway": "仍然打开",
  // 启动时检测到已打开的项目位于应用目录内 → 警告框正文（{names} 为项目名列表）
  "project.unsafeLocation.startupMessage": "以下空间位于 Spherse 应用目录内，更新 Spherse 时会被覆盖清空：{names}。建议将它们移动到其他位置。",
  // 启动警告框中项目名列表的连接符
  "project.unsafeLocation.namesSeparator": "、",
  // 启动警告框确认按钮
  "project.unsafeLocation.acknowledge": "知道了",

  // --- Common ---
  // 通用取消按钮
  "common.cancel": "取消",
  // 通用删除按钮
  "common.delete": "删除",
  // 通用保存按钮
  "common.save": "保存",
  // 通用保存中状态
  "common.saving": "保存中...",
  // 通用已保存状态
  "common.saved": "已保存",
  // 通用加载中状态
  "common.loading": "加载中...",
  // 通用编辑按钮
  "common.edit": "编辑",
  // 通用重命名按钮
  "common.rename": "重命名",
  // 通用创建按钮
  "common.create": "创建",
  // 通用返回按钮
  "common.back": "返回",
  // 通用关闭按钮
  "common.close": "关闭",
  // 通用添加按钮
  "common.add": "添加",
  // 通用发送按钮
  "common.send": "发送",
  // 通用「清除输入框内容」按钮的无障碍标签（输入框尾部叉号）
  "common.clear": "清除",

  // --- 项目面板（ProjectPanel 底部工具条） ---
  // 项目面板底部设置图标悬停提示
  "project-panel.settingsTooltip": "设置",
  // 项目切换下拉菜单的项目列表分组标题；无项目时也作为切换按钮的兜底文案
  "project-panel.projects": "空间",
  // 项目切换下拉菜单的「添加项目」分组标题
  "project-panel.addProject": "添加空间",
  // 添加项目失败（如所选目录的 .spherse/project.yaml 损坏、无法读取）时弹出的错误 toast
  "project-panel.openProjectFailed": "打开空间失败，请检查空间文件是否损坏",
  // 项目切换下拉菜单：关闭当前项目
  "project-panel.closeProject": "关闭空间",
  // 项目切换下拉菜单：在系统文件管理器中打开当前项目文件夹
  "project-panel.openProjectFolder": "打开空间文件夹",
  // 项目切换下拉菜单：设置（二级菜单容器，hover 展开子菜单）
  "project-panel.settings": "设置",
  // 项目切换下拉菜单 → 设置 → 基本信息（二级菜单项，打开空间基本信息弹窗）
  "project-panel.settings.basicInfo": "基本信息",
  // 项目切换下拉菜单 → 设置 → 首页（二级菜单项，打开首页设置弹窗）
  "project-panel.settings.welcomePage": "首页",
  // 项目切换下拉菜单 → 设置 → 主题（二级菜单项，打开主题 CSS 编辑弹窗）
  "project-panel.settings.theme": "主题",
  // 项目切换下拉菜单 → 设置 → 侧边面板（二级菜单项，打开侧边面板设置弹窗）
  "project-panel.settings.sidePanel": "侧边面板",
  // 项目切换下拉菜单 → 设置 → 浮动面板（二级菜单项，打开浮动面板设置弹窗）
  "project-panel.settings.floatingPanels": "浮动面板",
  // 项目切换下拉菜单：显示自定义侧边面板（未配置路径时置灰）
  "project-panel.showCustomSidePanel": "显示自定义侧边面板",
  // 项目切换下拉菜单：切回默认项目面板
  "project-panel.showDefaultSidePanel": "显示默认侧边面板",
  // 项目面板底部固定图标悬停提示：点击后将项目面板切换为鼠标移出后自动收起
  "project-panel.autoCollapseSidePanelTooltip": "自动收起空间面板",
  // 项目面板底部收起图标悬停提示：点击后将项目面板固定显示
  "project-panel.pinSidePanelTooltip": "固定空间面板",
  // 添加项目菜单：市场（打开项目市场弹窗）
  "project-panel.openProjectMenu.market": "市场",
  // 项目切换下拉菜单：备份当前项目（二级菜单容器，仅 browser surface，位于「设置」下方）
  "project-panel.exportProject": "备份当前空间",
  // 项目切换下拉菜单 → 备份当前项目 → 完整备份（包含项目文件、聊天记录、记忆、附件与配置，点击后弹出二次确认）
  "project-panel.exportProject.full": "完整备份",
  // 项目切换下拉菜单 → 备份当前项目 → 仅备份分享模板（自动排除个人聊天记录、记忆、附件、生图、触发器日志与 MCP 凭据）
  "project-panel.exportProject.template": "仅备份分享模板",
  // 完整备份二次确认弹窗标题
  "project-panel.exportProject.fullConfirmTitle": "确认完整备份",
  // 完整备份二次确认弹窗说明：警示包含隐私与敏感凭据，勿公开分享
  "project-panel.exportProject.fullConfirmDescription": "完整备份会包含全部空间文件、聊天记录、智能体记忆、聊天附件与连接器配置，可能含有个人隐私或敏感凭据，仅适合个人备份迁移，请勿公开分享。如需分享给他人，请选择「仅备份分享模板」。",
  // 完整备份二次确认弹窗确认按钮
  "project-panel.exportProject.fullConfirmAction": "确认完整备份",
  // 备份当前项目（完整备份）进行中的加载提示 toast
  "project-panel.exportProjectLoading": "正在备份当前空间…",
  // 备份当前项目（完整备份）成功提示 toast（{filename} 为导出的压缩包文件名）
  "project-panel.exportProjectSuccess": "空间已备份：{filename}",
  // 仅备份分享模板进行中的加载提示 toast
  "project-panel.exportProjectTemplateLoading": "正在备份分享模板…",
  // 仅备份分享模板成功提示 toast（{filename} 为导出的压缩包文件名）
  "project-panel.exportProjectTemplateSuccess": "分享模板已备份：{filename}",
  // 备份项目失败提示 toast（{message} 为错误详情）
  "project-panel.exportProjectFailed": "备份空间失败：{message}",
  // 空间切换下拉菜单 → 当前空间操作区末尾的「更多」二级菜单触发项（仅在有可见子项时渲染，如 browser surface）
  "project-panel.more": "更多",
  // 空间切换下拉菜单 → 更多 → 删除空间（危险操作项，仅 browser surface，点击打开两步确认弹窗）
  "project-panel.deleteProject": "删除空间",
  // 删除空间两步确认弹窗标题（{name} 为当前待删除空间名称）
  "project-panel.deleteDialog.title": "删除空间「{name}」",
  // 删除空间弹窗说明文案：提示永久清除浏览器本地存储数据且删除前必须先下载完整备份
  "project-panel.deleteDialog.description": "此操作将从浏览器本地存储中永久移除该空间的全部文件、聊天记录与配置，且无法恢复。删除前必须先下载完整备份。",
  // 删除空间弹窗顶部警告：当该空间有活跃流式对话正在生成时展示
  "project-panel.deleteDialog.streamingWarning": "当前空间有正在进行的对话，删除将立即中止对话并永久清除数据。",
  // 删除空间弹窗第 1 步标题：下载完整备份
  "project-panel.deleteDialog.step1Title": "第 1 步：下载完整备份",
  // 删除空间弹窗第 1 步说明：解释备份内容并强调触发下载后才解锁删除
  "project-panel.deleteDialog.step1Description": "完整备份包含该空间的全部文件、聊天记录、智能体记忆与附件，触发下载后才可解锁删除。",
  // 删除空间弹窗第 1 步主按钮：触发完整备份 ZIP 下载
  "project-panel.deleteDialog.downloadBackup": "下载完整备份",
  // 删除空间弹窗第 1 步按钮加载态文案：正在打包并触发下载
  "project-panel.deleteDialog.downloadingBackup": "正在打包并下载备份…",
  // 删除空间弹窗第 1 步失败后的重试按钮文案
  "project-panel.deleteDialog.retryBackup": "重试下载备份",
  // 删除空间弹窗第 1 步完成后的再次下载次要按钮文案
  "project-panel.deleteDialog.redownloadBackup": "重新下载",
  // 删除空间弹窗第 1 步完成提示（{filename} 为已触发下载的备份文件名）
  "project-panel.deleteDialog.backupReady": "已触发下载：{filename}",
  // 删除空间弹窗第 1 步失败的内联错误提示（{message} 为错误详情）
  "project-panel.deleteDialog.backupFailed": "完整备份失败：{message}",
  // 删除空间弹窗第 2 步标题：确认永久删除
  "project-panel.deleteDialog.step2Title": "第 2 步：确认永久删除",
  // 删除空间弹窗第 2 步复选框标签：用户勾选确认已保存备份且了解不可恢复
  "project-panel.deleteDialog.confirmCheckbox": "我已确认备份文件已妥善保存，了解删除后无法恢复",
  // 删除空间弹窗第 2 步最终危险确认按钮
  "project-panel.deleteDialog.confirmAction": "永久删除空间",
  // 删除空间弹窗执行删除中的按钮禁用态文案
  "project-panel.deleteDialog.deletingAction": "正在删除…",
  // 删除空间成功提示 toast（{name} 为已删除空间名称）
  "project-panel.deleteDialog.deleteSuccess": "已删除空间「{name}」",
  // 删除空间已从列表移除但 OPFS 目录延迟清理时的提示 toast（{name} 为空间名称）
  "project-panel.deleteDialog.deletePartialWarning": "空间「{name}」已移出列表，残留的浏览器存储数据将在下次打开时自动清理",
  // 删除空间失败时弹窗内联错误提示（{message} 为错误详情）
  "project-panel.deleteDialog.deleteFailed": "删除空间失败：{message}",
  // 添加项目菜单：本地（desktop surface，弹出系统文件管理器打开或创建本地项目目录）
  "project-panel.openProjectMenu.local": "从本地打开或创建",
  // 添加项目菜单：本地（browser surface，弹出名称输入框在浏览器本地创建新项目）
  "project-panel.openProjectMenu.localCreate": "从本地创建",
  // 添加项目菜单：从本地 .zip 备份导入项目（仅 browser surface）
  "project-panel.openProjectMenu.importZip": "从备份导入",
  // 从备份导入项目进行中的加载提示 toast
  "project-panel.importZipLoading": "正在导入备份…",
  // 从备份导入项目成功提示 toast
  "project-panel.importZipSuccess": "备份导入成功",
  // 从备份导入项目体积超过 100 MB 上限时弹出的错误 toast
  "project-panel.importZipTooLarge": "压缩包体积超过 100 MB 限制",
  // 从备份导入项目缺少 .spherse/project.yaml 时弹出的错误 toast
  "project-panel.importZipMissingConfig": "压缩包内缺少 .spherse/project.yaml，不是有效的 Spherse 空间",
  // 从备份导入项目因浏览器 OPFS 配额不足失败时弹出的错误 toast
  "project-panel.importZipQuotaExceeded": "浏览器本地存储容量不足，无法导入该空间",
  // 从备份导入项目失败时的通用错误 toast（{message} 为错误详情）
  "project-panel.importZipFailed": "导入备份失败：{message}",
  // 移动端（窄屏）左下角浮动按钮的悬停提示与无障碍标签：点击后项目面板从左侧滑出
  "side-panel.openTooltip": "打开空间面板",

  // --- Agent Dialog ---
  // 智能体创建弹窗标题
  "agent-dialog.createTitle": "创建智能体",
  // 智能体编辑弹窗标题
  "agent-dialog.editTitle": "编辑智能体",
  // 智能体名称字段标签
  "agent-dialog.nameLabel": "名称",
  // 智能体名称输入框占位提示
  "agent-dialog.namePlaceholder": "名称",
  // 智能体名称必填校验提示
  "agent-dialog.nameRequired": "请输入智能体的名称",
  // 智能体别名（alias）字段标签：别名是可选的，设定后会显示在聊天气泡上代替名称
  "agent-dialog.aliasLabel": "别名",
  // 智能体别名输入框占位提示：留空时气泡上显示名称
  "agent-dialog.aliasPlaceholder": "留空则显示名称",
  // 智能体别名 tooltip：说明别名会显示在智能体的消息气泡上，未设置时显示名称
  "agent-dialog.aliasHint": "设置后在智能体的消息气泡上显示该别名，未设置时显示名称。",
  // 智能体模型配置字段标签：为智能体单独指定模型与思考强度
  "agent-dialog.modelLabel": "模型",
  // 智能体模型字段 tooltip：留空或所选模型已下线时回退到全局默认模型
  "agent-dialog.modelHint": "为该智能体单独指定模型；留空或所选模型已不可用时，使用全局默认模型。",
  // 智能体思考强度字段 tooltip：说明可按智能体覆盖全局思考强度
  "agent-dialog.thinkingLevelHint": "为该智能体单独指定思考强度；选择「跟随全局」时使用全局设置。",
  // 思考强度下拉的「跟随全局」选项文案
  "agent-dialog.thinkingLevelFollowGlobal": "跟随全局",
  // Agent 提示词字段标签
  "agent-dialog.promptLabel": "提示词",
  // Agent 提示词字段 tooltip：说明提示词的作用（智能体的设定，智能体始终记住）
  "agent-dialog.promptHint": "你的智能体的设定。智能体会一直记住这些内容。",
  // Agent 提示词输入框占位提示，引导用户描述智能体的设定（举例保持通用，并说明可留空）
  "agent-dialog.promptPlaceholder": "描述这个智能体的性格、语气与专长，例如「你是一位专业的翻译，认真对待每一次翻译」。也可以留空",
  // Agent 权限字段标签（读取/写入等权限分组的总标签）
  "agent-dialog.toolsLabel": "权限",
  // Agent 权限字段 tooltip：说明权限表示智能体可使用的工具
  "agent-dialog.toolsHint": "允许智能体在对话过程中使用的工具",
  // 权限分组：读取类（read_file/list_files/search_content）
  "agent-dialog.permRead": "读取文件",
  // 权限分组 tooltip：读取文件的作用说明
  "agent-dialog.permReadHint": "允许智能体读取空间中的文件内容、浏览目录结构和搜索文本",
  // 权限分组：写入类（write_file/edit_file/move_file/copy_file）
  "agent-dialog.permWrite": "写入文件",
  // 权限分组 tooltip：写入文件的作用说明
  "agent-dialog.permWriteHint": "允许智能体创建、编辑、移动和复制空间中的文件",
  // Agent 参考资料字段标签
  "agent-dialog.refsLabel": "参考资料",
  // Agent 参考资料字段 tooltip：说明参考资料是智能体一开始就记住的内容
  "agent-dialog.refsHint": "一开始就让智能体记住的文件内容。智能体会一直记住这些内容。",
  // Agent 参考资料路径输入框占位提示
  "agent-dialog.refsPlaceholder": "输入路径搜索文件，回车添加",
  // Agent 保存失败提示
  "agent-dialog.saveFailed": "保存失败",
  // 编辑 Agent 时读取原始内容/主题失败的提示（出现在弹窗主体）
  "agent-dialog.loadFailed": "读取失败",
  // Agent dialog "基本" 标签页标题
  "agent-dialog.tabBasic": "基本",
  // Agent dialog "个性化" 标签页标题（收入主题与快捷链接）
  "agent-dialog.tabPersonalization": "个性化",
  // Agent 快捷链接字段标签
  "agent-dialog.quickLinksLabel": "快捷链接",
  // Agent 快捷链接字段 tooltip：说明快捷链接的展示位置与作用
  "agent-dialog.quickLinksHint": "显示为聊天窗口顶部的按钮，点击可快速打开该文件",
  // Agent 快捷链接路径输入框占位提示
  "agent-dialog.quickLinksPlaceholder": "添加文件…",
  // 预设模板入口按钮：打开提示词模板市场 dialog
  "agent-dialog.templates.browse": "浏览提示词模板…",
  // 提示词模板市场 dialog 标题
  "agent-dialog.templates.title": "提示词模板",
  // 模板卡片与详情视图的「复制」按钮
  "agent-dialog.templates.copy": "复制",
  // 复制成功后的按钮反馈
  "agent-dialog.templates.copied": "已复制",
  // 模板卡片「查看」按钮：进入详情视图
  "agent-dialog.templates.view": "查看",
  // 详情视图「返回」按钮
  "agent-dialog.templates.back": "返回",
  // 模板市场加载中
  "agent-dialog.templates.loading": "加载中…",
  // 模板市场加载失败
  "agent-dialog.templates.loadFailed": "加载失败",
  // 加载失败后的「重试」按钮
  "agent-dialog.templates.retry": "重试",
  // 模板列表为空（含市场未发布）
  "agent-dialog.templates.empty": "暂无模板",
  // 分类 chips 的「全部」选项
  "agent-dialog.templates.categoryAll": "全部",
  // Agent dialog 个性化 tab：主题区块标签
  "agent-dialog.themeLabel": "主题",
  // Agent dialog 个性化 tab：主题区块 tooltip，告知主题 CSS 的作用范围（仅当前智能体的聊天窗口）
  "agent-dialog.themeScopeHint": "仅作用于该智能体的聊天窗口（气泡、输入框、Markdown 等）。",
  // Agent dialog 主题 tab：textarea 占位提示，引导用户与智能体对话来生成主题
  "agent-dialog.themePlaceholder": "与智能体对话来生成主题，或将主题 CSS 粘贴到这里",
  // 时间感知配置区块标签
  "agent-dialog.timePerceptionLabel": "时间感知",
  // 时间感知总开关行 tooltip：说明开启后 Agent 能感受到时间流逝
  "agent-dialog.timePerceptionHint": "开启后，Agent 可以感受到时间的流逝。",
  // 锚定真实时刻字段标签
  "agent-dialog.epochLabel": "锚定时刻",
  // 锚定时刻 tooltip：真实世界的参照时刻，从这一刻起计算感知时间
  "agent-dialog.epochHint": "真实世界的参照时刻。从此刻起，感知时间开始计算，默认自动设为开启时的当前时刻。",
  // 感知时间起点字段标签
  "agent-dialog.startLabel": "感知起点",
  // 感知起点 tooltip：锚定时刻对应的虚拟时间——Agent 感知到的初始时刻
  "agent-dialog.startHint": "锚定时刻对应的虚拟时间——即 Agent 感知到的初始时刻。两者共同定义「真实→虚拟」的时间映射。",
  // 时间流速字段标签
  "agent-dialog.flowRateLabel": "时间流速",
  // 时间流速 tooltip：感知时间与真实时间的比率
  "agent-dialog.flowRateHint": "感知时间 ÷ 真实时间。1 = 正常速度，60 = 加速 60 倍，0 = 冻结。",
  // 时区字段标签
  "agent-dialog.timeZoneLabel": "时区",
  // 时区下拉选项：系统时区
  "agent-dialog.timeZoneSystem": "系统时区",
  // 时区 tooltip
  "agent-dialog.timeZoneHint": "选择感知时间的时区，默认使用系统时区。",
  // 时间感知预览文案前缀
  "agent-dialog.timePerceptionPreview": "当前感知时间",
  // 时间感知举例说明
  "agent-dialog.timePerceptionExample": "举例：锚定 = 现在，感知起点 = 2024-01-01，流速 = 60 → 真实过去 1 分钟，感知时间前进 1 小时。",
  // Yolo 模式开关标签（位于 Agent 基本设置的工具权限下方，开关行左侧标题）
  "agent-dialog.yoloLabel": "自动放行（Yolo）",
  // Yolo 模式开关行提示语：说明启用后哪些工具会跳过用户确认直接执行
  "agent-dialog.yoloHint": "启用后，命令执行、Agent 与 Trigger 配置变更将跳过确认直接运行。文件访问策略不受影响。",

  // --- Agent Session List ---
  // 新建对话按钮文案
  "agent-session-list.newSession": "新建对话",
  // 创建智能体按钮悬停提示
  "agent-session-list.createAgentTooltip": "创建智能体",
  // 无智能体时的空状态提示
  "agent-session-list.emptyAgents": "暂无对话",
  // 删除智能体确认弹窗内容，{name} 为智能体名称
  "agent-session-list.confirmDeleteAgent": "确定要删除「{name}」吗？「{name}」下的所有会话也将被移除。",
  // 删除 Agent 失败提示，{message} 为错误信息
  "agent-session-list.deleteFailed": "删除失败：{message}",
  // 重命名 Agent 失败提示，{message} 为错误信息
  "agent-session-list.renameFailed": "重命名失败：{message}",
  // 会话名称必填校验提示
  "agent-session-list.sessionNameRequired": "请输入会话名称",
  // 会话名称长度超限提示
  "agent-session-list.sessionNameTooLong": "会话名称不能超过 80 个字符",
  // 侧边栏智能体分组标签
  "agent-session-list.groupLabel": "对话",
  // 右键菜单：将对话显示为浮窗
  "agent-session-list.floatSession": "浮窗",
  // 右键菜单：取消对话浮窗
  "agent-session-list.cancelFloat": "取消浮窗",
  // 智能体会话列表分组底部的「加载更多」按钮，用于分页加载下一批会话
  "agent-session-list.loadMore": "加载更多",
  // 智能体右键菜单：复制该智能体的 slug 到剪贴板
  "agent-session-list.copyAgentId": "复制 slug",
  // 复制智能体 slug 成功后的提示
  "agent-session-list.agentIdCopied": "slug 已复制",
  // 会话右键菜单：复制该会话 ID 到剪贴板
  "agent-session-list.copySessionId": "复制会话 ID",
  // 复制会话 ID 成功后的提示
  "agent-session-list.sessionIdCopied": "会话 ID 已复制",
  // 会话右键菜单：导出该会话的纯文本聊天记录（仅 user/assistant 文本，不含工具调用与思考），下载为 .txt 文件
  "agent-session-list.exportSession": "导出聊天记录",
  // 导出聊天记录成功后的提示，{filename} 为下载文件名
  "agent-session-list.exportSessionDone": "已导出：{filename}",
  // 导出聊天记录失败后的提示
  "agent-session-list.exportSessionFailed": "导出失败",
  // 会话右键菜单：打开「会话状态」弹窗，查看当前 turn 的上下文 token 用量等信息
  "agent-session-list.sessionStatus": "会话状态",

  // --- Agent Trigger ---
  // 触发类型选择器标签（时间触发 / 事件触发）
  "agent-trigger.type": "触发类型",
  // 触发类型：基于 cron 表达式的时间触发
  "agent-trigger.typeTime": "时间触发",
  // 触发类型：基于自定义事件名的事件触发
  "agent-trigger.typeEvent": "事件触发",
  // 搭档右键菜单中的触发器入口
  "agent-trigger.menuItem": "触发器",
  // 触发器弹窗标题
  "agent-trigger.dialogTitle": "触发器",
  // 触发器弹窗标题旁的提示（InfoIcon tooltip）：说明触发器依赖电脑开机与应用运行
  "agent-trigger.dialogTitleHint": "触发器仅在电脑开机且本应用运行时才会执行，请保持两者开启。",
  // 触发器名称输入框标签
  "agent-trigger.name": "名称",
  // 触发器名称输入框占位
  "agent-trigger.namePlaceholder": "可选，如「每日早安」",
  // 事件名输入框标签（事件触发模式下显示）
  "agent-trigger.eventName": "事件名",
  // 事件名输入框占位
  "agent-trigger.eventNamePlaceholder": "输入自定义事件名，如 daily-review",
  // 事件触发模式提示：当此事件被触发时执行此任务
  "agent-trigger.eventHint": "当此事件被触发时执行此任务",
  // 事件名校验失败提示：不能使用 sp: 保留前缀
  "agent-trigger.eventNameReserved": "事件名不能以 sp: 开头（保留前缀）",
  // 事件触发模式下提示：使用 {{payload}} 引用事件发送方的消息内容
  "agent-trigger.payloadVarHint": "使用 {{payload}} 引用事件发送方的消息内容",
  // 定时频率输入框标签（时间触发模式下显示）
  "agent-trigger.frequency": "频率",
  // 时间触发频率模板：每 30 分钟执行一次
  "agent-trigger.presetEvery30Minutes": "每 30 分钟",
  // 时间触发频率模板：每小时整点执行一次
  "agent-trigger.presetHourly": "每小时",
  // 时间触发频率模板：每天 09:00 执行一次
  "agent-trigger.presetDaily0900": "每天 09:00",
  // 时间触发频率模板：每周一 09:00 执行一次
  "agent-trigger.presetWeeklyMonday0900": "每周一 09:00",
  // cron 表达式输入框占位
  "agent-trigger.cronPlaceholder": "0 9 * * *",
  // 时间触发表单频率区域提示：说明当前调度器按 10 分钟轮询执行，不保证分钟级精确触发
  "agent-trigger.granularityHint": "时间触发每 10 分钟检查一次，实际执行时间可能有数分钟延迟。",
  // 触发器执行模式标签
  "agent-trigger.mode": "会话模式",
  // 执行模式：每次新建对话
  "agent-trigger.modeNewSession": "新建对话",
  // 执行模式：在已有对话中追加
  "agent-trigger.modeExistingSession": "已有对话",
  // 执行模式：首次触发新建并绑定一个会话，之后每次触发复用该会话（新建 trigger 的默认模式）
  "agent-trigger.modeReusableSession": "复用对话",
  // 绑定已有会话模式下，会话 ID 输入框标签
  "agent-trigger.targetSessionId": "会话 ID",
  // 绑定已有会话模式下，会话 ID 输入框占位
  "agent-trigger.targetSessionIdPlaceholder": "输入要绑定的会话 ID",
  // 复用对话模式下，已绑定会话的状态标签（后接会话 ID）
  "agent-trigger.boundSession": "已绑定会话",
  // 复用对话模式下，尚未绑定会话时的提示（首次触发时自动创建）
  "agent-trigger.boundSessionNone": "尚未绑定（首次触发时自动创建）",
  // 复用对话模式下，解除当前绑定会话的按钮（点击后下次触发会新建并重新绑定）
  "agent-trigger.clearBinding": "解除绑定",
  // 消息内容输入框标签
  "agent-trigger.message": "消息内容",
  // 消息内容输入框占位
  "agent-trigger.messagePlaceholder": "输入触发时发送的消息内容...",
  // 触发器完成后的通知开关标签（触发时机为执行完成，而非发送瞬间）
  "agent-trigger.notify": "完成后通知",
  // 触发器表单：开启通知后显示的通知内容输入框占位，最多 30 字
  "agent-trigger.notificationMessagePlaceholder": "通知内容，最多 30 字",
  // 触发器完成后，用户开启通知但未填写自定义通知内容时显示的 toast 文案
  "agent-trigger.notificationDefault": "触发器已完成",
  // 触发器完成通知 toast 上的「查看会话」按钮，点击后跳转到触发器产生的会话
  "agent-trigger.openSession": "查看会话",
  // 触发器列表行上的手动执行按钮悬停提示
  "agent-trigger.triggerNow": "立即触发",
  // 触发器列表行上的手动执行按钮运行中状态提示
  "agent-trigger.runningNow": "运行中",
  // 触发器配置页右上角创建按钮
  "agent-trigger.createTrigger": "创建触发器",
  // 新增/编辑触发器表单点击保存时，必填项（消息、cron/事件名、已有会话 ID）未填写完整的提示
  "agent-trigger.invalidTrigger": "触发器信息不完整：请检查消息、频率/事件名以及会话绑定是否已填写。",
  // 配置 tab 标题
  "agent-trigger.tabConfig": "配置",
  // 运行日志 tab 标题
  "agent-trigger.tabLogs": "运行日志",
  // 日志列表为空时显示
  "agent-trigger.noLogs": "暂无运行日志",
  // 触发器列表为空时显示
  "agent-trigger.noTriggers": "暂无触发器，点击上方按钮添加",
  // 删除触发器确认提示
  "agent-trigger.confirmDelete": "确定删除此触发器吗？",
  // 日志状态：运行中
  "agent-trigger.logStatusRunning": "运行中",
  // 日志状态：成功
  "agent-trigger.logStatusSuccess": "成功",
  // 日志状态：失败
  "agent-trigger.logStatusFailed": "失败",
  // 日志条数限制提示，{path} 为该 agent 的 logs.jsonl 完整项目相对路径（如 .spherse/agents/historian-abc123/triggers/logs.jsonl）
  "agent-trigger.logLimitNotice": "最多显示 {count} 条，更多请查看 {path}",
  // agent 列表项上的 Clock icon tooltip：该 agent 至少有一条 enabled trigger，hover icon 时显示
  "agent-trigger.indicatorTooltip": "已开启触发器",

  // --- Agent MCP (连接器) ---
  // 搭档右键菜单中的「连接器（MCP）」入口，点击打开 MCP 配置弹窗
  "agent-mcp.menuItem": "连接器（MCP）",
  // MCP 配置弹窗标题
  "agent-mcp.dialogTitle": "连接器（MCP）",
  // 弹窗标题旁的警告图标 tooltip：提示连接 MCP server 可能执行任意代码或访问网络
  "agent-mcp.securityHint": "MCP 连接器会运行外部程序或访问网络地址，请仅添加你信任的服务。",
  // 服务列表为空时的占位文案
  "agent-mcp.empty": "暂无 MCP 连接器，点击上方按钮添加",
  // 「添加连接器」按钮
  "agent-mcp.addServer": "添加连接器",
  // 单个连接器的启用开关的无障碍标签
  "agent-mcp.toggleEnabled": "启用/停用此连接器",
  // 删除确认弹窗标题
  "agent-mcp.confirmDeleteTitle": "删除连接器",
  // 删除确认弹窗正文，{name} 为连接器名称
  "agent-mcp.confirmDeleteDescription": "确定要删除连接器「{name}」吗？",
  // 保存失败时校验提示（如缺少名称/命令/地址）
  "agent-mcp.invalidServer": "连接器信息不完整：请检查名称、命令或地址是否已填写。",
  // 加载 MCP 配置失败的 toast，{message} 为错误信息
  "agent-mcp.loadFailed": "加载连接器配置失败：{message}",
  // 保存成功的 toast
  "agent-mcp.saved": "连接器配置已保存",
  // 保存失败的 toast，{message} 为错误信息
  "agent-mcp.saveFailed": "保存连接器配置失败：{message}",
  // 表单：连接器名称字段标签
  "agent-mcp.fieldName": "名称",
  // 表单：连接器名称字段占位
  "agent-mcp.fieldNamePlaceholder": "如「文件系统」「搜索」",
  // 表单：传输方式字段标签
  "agent-mcp.fieldTransport": "传输方式",
  // 传输方式：stdio（本地子进程）
  "agent-mcp.transport-stdio": "本地进程",
  // 传输方式：http（Streamable HTTP）
  "agent-mcp.transport-http": "HTTP",
  // 表单（stdio）：可执行命令字段标签
  "agent-mcp.fieldCommand": "命令",
  // 表单（stdio）：可执行命令字段占位
  "agent-mcp.fieldCommandPlaceholder": "如 npx -y @modelcontextprotocol/server-filesystem",
  // 表单（stdio）：启动参数字段标签
  "agent-mcp.fieldArgs": "启动参数",
  // 表单（stdio）：启动参数字段占位，每行一个参数
  "agent-mcp.fieldArgsPlaceholder": "每行一个参数，如\n/path/to/dir",
  // 表单（stdio）：环境变量字段标签
  "agent-mcp.fieldEnv": "环境变量",
  // 表单（stdio）：环境变量字段占位，每行一个 KEY=VALUE
  "agent-mcp.fieldEnvPlaceholder": "每行一个，格式 KEY=VALUE",
  // 表单（stdio）：工作目录字段标签（子进程的 cwd，允许指向项目外）
  "agent-mcp.fieldCwd": "工作目录",
  // 表单（stdio）：工作目录字段占位，建议绝对路径；留空则用应用进程的 cwd
  "agent-mcp.fieldCwdPlaceholder": "可选，建议绝对路径，如 /Users/me/work",
  // 表单（http）：服务地址字段标签
  "agent-mcp.fieldUrl": "服务地址",
  // 表单（http）：服务地址字段占位
  "agent-mcp.fieldUrlPlaceholder": "如 http://localhost:3000/mcp",
  // 表单（http）：请求头字段标签
  "agent-mcp.fieldHeaders": "请求头",
  // 表单（http）：请求头字段占位，每行一个 Key: Value
  "agent-mcp.fieldHeadersPlaceholder": "每行一个，格式 Authorization: Bearer xxx",

  // --- Agent Memory (记忆) ---
  // 搭档右键菜单中的「记忆」入口，点击打开记忆管理弹窗
  "agent-memory.menuItem": "记忆",
  // 记忆管理弹窗标题
  "agent-memory.dialogTitle": "记忆",
  // agent 列表项上的 Brain icon tooltip：该 agent 已开启记忆
  "agent-memory.indicatorTooltip": "已开启记忆",
  // 加载记忆配置失败的 toast，{message} 为错误信息
  "agent-memory.loadFailed": "加载记忆失败：{message}",
  // 保存成功的 toast（开关与核心记忆一并保存）
  "agent-memory.saved": "记忆已保存",
  // 保存失败的 toast，{message} 为错误信息
  "agent-memory.saveFailed": "保存记忆失败：{message}",
  // 记忆总开关的标签
  "agent-memory.enableLabel": "开启记忆",
  // 记忆总开关的说明文字
  "agent-memory.enableHint": "开启后 Agent 将获得记忆工具，并可跨会话记住你的偏好与事实",
  // 核心记忆区块标题
  "agent-memory.coreLabel": "核心记忆",
  // 核心记忆输入框占位，提示适合放的内容
  "agent-memory.corePlaceholder": "常驻注入的稳定事实，如身份、偏好、长期约定",
  // 核心记忆字符计数，{current} 当前字符数，{limit} 上限
  "agent-memory.charCount": "{current} / {limit}",
  // 核心记忆超过上限时的提示
  "agent-memory.coreOverLimit": "核心记忆超过长度上限，请精简或将细粒度事实交给 Agent 存入长期记忆",
  // 长期记忆条目区标题
  "agent-memory.entriesLabel": "长期记忆",
  // 条目搜索框占位
  "agent-memory.searchPlaceholder": "搜索记忆条目",
  // 条目列表为空时的占位文案
  "agent-memory.entriesEmpty": "暂无长期记忆条目，开启后 Agent 会在对话中自动积累",
  // 单条条目保存失败的 toast，{message} 为错误信息
  "agent-memory.entrySaveFailed": "保存记忆条目失败：{message}",
  // 单条条目删除失败的 toast，{message} 为错误信息
  "agent-memory.entryDeleteFailed": "删除记忆条目失败：{message}",
  // 条目编辑表单：内容字段的无障碍标签
  "agent-memory.entryContentLabel": "记忆内容",
  // 条目编辑表单：标签字段的无障碍标签
  "agent-memory.entryTagsLabel": "标签",
  // 条目编辑表单：标签字段占位，逗号分隔
  "agent-memory.entryTagsPlaceholder": "标签，逗号分隔",
  // 条目删除确认弹窗标题
  "agent-memory.confirmDeleteTitle": "删除记忆条目",
  // 条目删除确认弹窗正文
  "agent-memory.confirmDeleteDescription": "确定要删除这条记忆吗？删除后不可恢复。",

  // --- Chat ---
  // 聊天输入框占位提示（宽屏非触屏桌面场景，含换行快捷键提示）
  "chat.composerPlaceholder": "输入消息... (Shift+Enter 换行)",
  // 聊天输入框精简占位提示（窄屏、窄容器或触屏场景，省略换行快捷键提示）
  "chat.composerPlaceholderCompact": "输入消息...",
  // 折叠按钮
  "chat.collapse": "收起",
  // 展开按钮
  "chat.expand": "展开",
  // 空对话时的引导文案
  "chat.startConversation": "发送一条消息开始对话",
  // 历史消息分页「加载更多」按钮文案
  "chat.loadMore": "加载更多",
  // trigger 轮折叠摘要条文案，{name} 为触发器名称
  "chat.triggerTurnSummary": "触发器「{name}」触发的对话轮",
  // 触发器名称缺失时，trigger 轮折叠摘要条的回退文案
  "chat.triggerTurnSummaryFallback": "触发器触发的对话轮",
  // trigger 轮运行失败时，折叠摘要条上的错误徽标文案
  "chat.triggerTurnErrorBadge": "运行失败",
  // trigger 轮正在运行时，折叠摘要条上的状态徽标文案
  "chat.triggerTurnRunningBadge": "运行中",
  // turn 级思考块（工具调用折叠）：执行中/等待首 token 的摘要行标题
  "chat.thoughtThinking": "正在思考…",
  // turn 级思考块定态的摘要行标题
  "chat.thoughtProcess": "思考过程",
  // 思考块摘要行的调用计数，{count} 为工具调用次数
  "chat.thoughtProcessCount": "{count} 次调用",
  // 思考块摘要行的失败计数徽标，{count} 为失败的工具调用数
  "chat.thoughtProcessErrorCount": "{count} 个失败",
  // HtmlCard 通过 file_path 渲染时，前端拉取文件内容期间的占位提示
  "chat.loading": "加载中...",
  // 聊天保存成功提示
  "chat.saveSuccess": "保存成功",
  // 聊天保存失败提示，{message} 为错误信息
  "chat.saveFailed": "保存失败：{message}",
  // 文件不在项目目录内时的错误提示
  "chat.fileMustBeInProject": "文件必须保存在空间目录内",
  // 图片生成中占位提示（image card 骨架屏）
  "chat.imageGenerating": "正在生成图片...",
  // 图片生成失败的默认提示
  "chat.imageGenerateFailed": "图片生成失败",
  // 图片导出成功提示
  "chat.imageExportSuccess": "图片已导出",
  // 图片导出失败提示，{message} 为错误信息
  "chat.imageExportFailed": "导出失败：{message}",
  // 图片搜索卡片默认标题（无搜索词时显示）
  "chat.imageSearchTitle": "图片搜索结果",
  // 图片搜索卡片标题：以图搜图且无辅助检索词时显示
  "chat.imageSearchByImage": "以图搜图",
  // 图片搜索卡片标题栏的结果数量，{count} 为图片总数
  "chat.imageSearchCount": "{count} 张图片",
  // 图片搜索卡片超出默认展示数量时的展开按钮，{count} 为图片总数
  "chat.imageSearchShowAll": "展开全部（{count}）",
  // 图片搜索卡片展开后的收起按钮
  "chat.imageSearchCollapse": "收起",
  // 图片搜索卡片和预览弹窗中打开来源网页的按钮文案与无障碍标签
  "chat.imageSearchOpenSource": "打开来源页",
  // 图片搜索卡片缩略图按钮的无障碍标签，{title} 为图片标题
  "chat.imageSearchPreview": "查看大图：{title}",
  // 图片搜索缩略图或大图外链失效或加载失败时的占位提示
  "chat.imageSearchLoadFailed": "图片暂不可用",
  // image card 右上角导出按钮的悬停提示
  "chat.exportImage": "导出图片",
  // html card 右上角「展开全屏」按钮的悬停提示
  "chat.htmlCard.expand": "全屏查看",
  // 相同 file_path 的较早 html card 默认折叠为占位条，点击展开此卡片的悬停提示
  "chat.htmlCard.showCard": "展开此卡片",
  // 已展开的较早 html card 右上角「折叠」按钮的悬停提示
  "chat.htmlCard.collapse": "折叠",
  // 复制按钮悬停提示
  "chat.copyTooltip": "复制",
  // 最新一条用户消息气泡旁的「撤回」按钮悬停提示，点击撤回该消息及本轮回复
  "chat.withdrawTooltip": "撤回",
  // 撤回按钮两段式确认：点击撤回后出现的 ✓ 确认按钮悬停提示
  "chat.withdrawConfirmTooltip": "确认撤回",
  // 撤回按钮两段式确认：点击撤回后出现的 ✕ 取消按钮悬停提示
  "chat.withdrawCancelTooltip": "取消撤回",
  // markdown 代码块右上角「复制代码」按钮的悬停提示
  "markdown.copyCode": "复制代码",
  // Chat 列表非贴底时右下角「回到底部」悬浮按钮的提示与可访问名称
  "chat.scrollToBottom": "回到底部",
  // Chat 关闭按钮悬停提示
  "chat.close": "关闭",
  // 消息生成失败时的固定提示文案，点击可展开查看具体错误
  "chat.responseGenerationFailed": "回复生成失败",
  // 用户尚未配置模型时尝试发消息，聊天区显示的错误提示（说明需先到设置中选择模型）
  "chat.error.modelNotConfigured": "尚未配置模型，请在设置中选择一个模型后再发送消息。",
  // LLM 返回鉴权失败（401/403、API Key 无效或缺失）时，错误气泡展开区显示的友好提示
  "chat.error.authFailed": "API Key 可能无效或缺失，请到设置中检查对应模型服务的密钥配置。",
  // 模型服务返回 402 额度/余额耗尽时，聊天错误区展开显示的友好提示
  "chat.error.insufficientCredits": "当前模型服务额度已用尽，请在模型设置中切换或配置其他供应商继续使用。",
  // 会话通道或运行时已关闭时，聊天错误区展开显示的友好提示
  "chat.error.runtimeClosed": "当前会话连接已关闭，请重新打开空间或切换会话后再试。",
  // 目标会话不存在时，聊天错误区展开显示的友好提示
  "chat.error.sessionNotFound": "找不到该会话，可能已被删除或归档。",
  // 目标会话已有正在执行的回复时，聊天错误区展开显示的友好提示
  "chat.error.sessionBusy": "当前会话正在生成回复，请等待本轮完成后再发送。",
  // 未配置模型、鉴权失败或额度用尽错误气泡上的「打开设置」按钮文案，点击后打开设置弹窗并定位到模型配置
  "chat.error.openSettings": "打开设置",
  // 聊天图片生成卡片错误态：未配置图片生成模型与密钥时显示
  "chat.imageError.notConfigured": "尚未配置图片生成模型，请在设置中配置图片模型与 API Key。",
  // 聊天图片生成卡片错误态：配置的图片模型无法解析时显示，{model} 为模型标识
  "chat.imageError.modelNotFound": "无法解析图片模型 {model}，请在设置中检查模型配置。",
  // 聊天图片生成卡片错误态：当前模型不支持图生图参考图时显示，{model} 为模型标识
  "chat.imageError.imageInputUnsupported": "当前图片模型「{model}」不支持参考图输入，请在设置中切换为支持图生图的模型。",
  // 聊天图片生成卡片错误态：传入参考图数量超出上限时显示，{max} 为上限数量、{count} 为传入数量
  "chat.imageError.referenceTooMany": "参考图数量超出上限：最多支持 {max} 张，当前传入 {count} 张。",
  // 聊天图片生成卡片错误态：参考图路径为空字符串时显示
  "chat.imageError.referenceEmptyPath": "参考图路径不能为空。",
  // 聊天图片生成卡片错误态：访问策略拒绝读取参考图时显示，{path} 为参考图路径
  "chat.imageError.referenceAccessDenied": "无权读取参考图：{path}",
  // 聊天图片生成卡片错误态：参考图文件不存在时显示，{path} 为参考图路径
  "chat.imageError.referenceNotFound": "找不到参考图文件：{path}",
  // 聊天图片生成卡片错误态：参考图文件大小为 0 字节时显示，{path} 为参考图路径
  "chat.imageError.referenceEmpty": "参考图文件为空：{path}",
  // 聊天图片生成卡片错误态：单张参考图超出大小上限时显示，{path} 为路径、{size} 为实际大小、{limit} 为上限
  "chat.imageError.referenceTooLarge": "参考图「{path}」大小（{size}）超过单图上限（{limit}）。",
  // 聊天图片生成卡片错误态：全部参考图累计体积超出上限时显示，{limit} 为总上限
  "chat.imageError.referenceTotalTooLarge": "参考图总大小超过上限（{limit}）。",
  // 聊天图片生成卡片错误态：读取参考图文件发生 I/O 失败时显示，{path} 为参考图路径
  "chat.imageError.referenceReadFailed": "无法读取参考图文件：{path}",
  // 聊天图片生成卡片错误态：参考图内容嗅探不是受支持图片格式时显示，{path} 为参考图路径
  "chat.imageError.referenceUnsupportedMime": "参考图「{path}」格式不受支持，仅支持 PNG、JPEG、WebP 或 GIF 图片。",
  // 聊天图片生成卡片错误态：用户在生成过程中主动取消时显示
  "chat.imageError.aborted": "图片生成已取消。",
  // 聊天图片生成卡片错误态：图片供应商响应成功但未包含图片数据时显示
  "chat.imageError.noImageReturned": "模型未返回图片内容。",
  // 聊天图片生成卡片错误态：图片供应商调用失败时显示，{message} 为供应商错误摘要
  "chat.imageError.providerError": "图片生成失败：{message}",
  // 失败的助手回复或发送失败的用户消息上的「重试」按钮文案
  "chat.retry": "重试",
  "chat.sendFailed": "发送失败",
  // 会话历史加载失败时，ConnectionBanner 中显示的提示文案
  "chat.historyLoadFailed": "会话历史加载失败",
  // 会话历史加载失败时，「重试」按钮文案
  "chat.historyLoadRetry": "重试",
  // 连接已断开且正在自动重连时，ConnectionBanner 显示的文案
  "chat.connectionReconnecting": "连接已断开，正在重连…",
  // 重连次数耗尽、无法自动恢复时，ConnectionBanner 显示的文案
  "chat.connectionReconnectFailed": "连接失败",
  // 连接失败后，手动「点击重连」按钮文案
  "chat.connectionReconnect": "重连",
  // 审批/批准操作因连接断开未送达时显示的 toast 提示
  "chat.approvalNotDelivered": "操作未送达，连接可能已断开",
  // Composer 底部「附加文件或图片」按钮（曲别针图标）的悬停提示
  "chat.attachFiles": "附加文件或图片",
  // Composer 底部「发送」按钮（纸飞机图标）的悬停提示
  "chat.send": "发送",
  // Composer 流式生成中「停止」按钮（方块图标）的悬停提示
  "chat.stop": "停止",
  // 附加图片在压缩或上传过程中失败时的错误提示，{message} 为错误信息
  "chat.imageAttachFailed": "添加图片失败：{message}",
  // 附加文件上传失败时的错误提示，{name} 为文件名、{message} 为错误信息
  "chat.fileAttachFailed": "添加文件「{name}」失败：{message}",
  // 附加文件超过体积上限时的错误提示，{name} 为文件名、{limit} 为体积上限描述
  "chat.fileTooLarge": "文件「{name}」超过大小上限（{limit}）",
  // 附加文件为空（0 字节）时的错误提示，{name} 为文件名
  "chat.emptyFileNotAllowed": "文件「{name}」为空，无法上传",
  // 单条消息附件数量超过上限时的提示，{max} 为最大数量
  "chat.attachmentLimitReached": "单条消息最多附加 {max} 个文件",
  // 拖拽文件悬浮在聊天输入框上方时显示的提示文案
  "chat.dropFilesHint": "松开以添加附件",
  // Composer 待发送附件上的「移除」按钮悬停提示
  "chat.removeAttachment": "移除附件",
  // 用户消息气泡内文件附件芯片上的「下载」按钮悬停提示
  "chat.downloadAttachment": "下载文件",
  // 下载消息附件失败时的错误提示，{message} 为错误信息
  "chat.attachmentDownloadFailed": "下载失败：{message}",
  // 某会话的 agent 工具调用等待用户批准、且用户当前未停留在该会话时弹出的 toast 文案（无法解析到 agent 名时的泛化兜底）
  "chat.approvalToastMessage": "一个 Agent 正在等待你的确认",
  // 上述 toast 在能解析到 agent 名时的标题文案，{name} 为 agent 名称
  "chat.approvalToastMessageWithName": "「{name}」正在等待你的确认",
  // 上述 toast 上的「跳转」按钮文案，点击跳转到对应会话
  "chat.approvalToastAction": "前往会话",
  // QuestionCard（ask_user 工具卡片）等待用户回答时，自由输入回答的文本框占位文案
  "chat.questionInputPlaceholder": "输入你的回答…",
  // QuestionCard 发送回答的按钮文案
  "chat.questionSend": "发送",
  // QuestionCard 已回答状态下，展示用户所填回答的标签文案
  "chat.questionAnswerLabel": "你的回答",
  // QuestionCard 等待超时、未收到用户回答时的状态标签
  "chat.questionTimeoutLabel": "未回答（等待超时）",
  // 用户提交的回答因连接断开未能送达时显示的 toast 提示
  "chat.questionNotDelivered": "回答未送达，请检查连接后重试",
  // 某会话的 agent 向用户提问等待回答、且用户当前未停留在该会话时弹出的 toast 文案（无法解析到 agent 名时的泛化兜底）
  "chat.questionToastMessage": "一个 Agent 正在等待你的回答",
  // 上述 toast 在能解析到 agent 名时的标题文案，{name} 为 agent 名称
  "chat.questionToastMessageWithName": "「{name}」正在等待你的回答",

  // --- Content Browser ---
  // 内容浏览器文本查找栏：输入框占位文案，也是 Header 查找按钮与无障碍标签
  "content-browser.find.placeholder": "查找",
  // 查找栏「无匹配」计数占位（输入了关键词但无任何匹配时显示）
  "content-browser.find.noMatch": "无匹配",
  // 查找栏「上一个匹配」按钮的悬停提示与无障碍标签
  "content-browser.find.previous": "上一个匹配",
  // 查找栏「下一个匹配」按钮的悬停提示与无障碍标签
  "content-browser.find.next": "下一个匹配",
  // 查找栏「关闭查找」按钮的悬停提示与无障碍标签
  "content-browser.find.close": "关闭查找",
  // 文件被外部修改时的冲突提示横幅
  "content-browser.conflictBannerText": "文件已被外部修改",
  // 冲突时保留本地修改按钮
  "content-browser.conflictKeepMine": "保留我的修改",
  // 冲突时重新加载文件按钮
  "content-browser.conflictReload": "重新加载文件",
  // 离开未保存文件时的确认弹窗标题
  "content-browser.confirmLeaveTitle": "有未保存的修改",
  // 离开未保存文件时的确认弹窗内容
  "content-browser.confirmLeaveMessage": "确定离开当前文件并放弃这些修改吗？",
  // 取消编辑时的确认弹窗内容
  "content-browser.confirmCancelMessage": "确定取消编辑并放弃这些修改吗？",
  // 继续编辑按钮
  "content-browser.continueEditing": "继续编辑",
  // 放弃修改按钮
  "content-browser.discardChanges": "放弃修改",
  // 保存失败提示，{error} 为错误信息
  "content-browser.saveFailed": "保存失败: {error}",
  // 预览 tab 标签
  "content-browser.preview": "预览",
  // 源码 tab 标签
  "content-browser.source": "源码",
  // 复制相对项目路径的按钮文案（content browser Header）
  "content-browser.copyPath": "复制路径",
  // 复制路径成功后的 toast 提示
  "content-browser.pathCopied": "路径已复制",
  // 刷新按钮（content browser Header，图标按钮 title/aria-label）
  "content-browser.refresh": "刷新",
  // 移动端窄屏非 HTML 文件顶部操作条的「更多操作」下拉菜单触发按钮（title/aria-label），收纳编辑、查找、刷新与复制路径
  "content-browser.moreActions": "更多操作",
  // 分窗按钮（content browser Header 编辑按钮旁，图标按钮 title/aria-label）：将当前文件移到内容区右侧分窗中显示
  "content-browser.split": "分窗",
  // 回主窗口按钮（右侧分窗 Header 原分窗按钮位置，图标按钮 title/aria-label）：结束分窗并将该文件打开回内容区左侧主窗口
  "content-browser.unsplit": "回到主窗口",
  // 点击 markdown 内部链接指向的文件不存在时的 toast 错误提示，{path} 为目标文件相对项目根的路径
  "content-browser.linkNotFound": "找不到文件：{path}",
  // 内容浏览器（主内容区 / 分窗 / 浮窗 / 快捷链接面板）读取文件失败时内容区显示的错误：文件已不存在
  "content-browser.loadError.notFound": "文件不存在",
  // 读取文件失败：该路径受访问策略限制（HTTP 403）
  "content-browser.loadError.accessDenied": "无权访问该文件",
  // 读取文件失败：项目暂不可用（项目未注册或运行时已关闭等项目级 404），通常重连后可恢复
  "content-browser.loadError.unavailable": "空间暂不可用，请稍后刷新",
  // 读取文件失败：无法连接到本地服务
  "content-browser.loadError.network": "无法连接服务，请稍后刷新",
  // 读取文件失败：其他服务端错误或响应异常
  "content-browser.loadError.failed": "读取文件失败",
  // 打开无法在应用内预览的二进制文件（如 PDF / Word / 音视频 / 压缩包）时，占位卡的主标题
  "content-browser.unsupported.title": "此文件类型无法在 Spherse 内预览",
  // 占位卡说明文案，解释为何不能预览（二进制文件）以及可改用系统默认应用打开
  "content-browser.unsupported.description": "Spherse 暂不支持预览此类文件，可以用系统默认应用打开。",
  // 占位卡上「用默认应用打开」按钮的文案（仅桌面端显示，调用系统默认程序打开该文件）
  "content-browser.unsupported.openExternally": "用默认应用打开",
  // 占位卡上「下载」按钮的文案（桌面端另存到指定位置，Web 端经浏览器下载保存到本地）
  "content-browser.unsupported.download": "下载",
  // 占位卡下载失败时的错误提示，{message} 为具体错误信息（网络失败 / 无权限 / 文件不存在等）
  "content-browser.unsupported.downloadFailed": "下载失败：{message}",
  // 文件浏览器视频播放失败或当前浏览器不支持该编码/格式时，降级提示卡的主标题
  "content-browser.video.unsupportedTitle": "无法播放此视频",
  // 文件浏览器视频播放失败或当前浏览器不支持该编码/格式时，降级提示卡的说明文案
  "content-browser.video.unsupportedDescription": "当前浏览器可能不支持该视频格式或编码，可以重试、下载或用系统默认应用打开。",
  // 文件浏览器视频播放失败降级提示卡上的「重试」按钮文案
  "content-browser.video.retry": "重试",

  // --- File Tree ---
  // 新建文件按钮
  "file-tree.newFile": "新建文件",
  // 新建文件夹按钮
  "file-tree.newFolder": "新建文件夹",
  // 右键菜单：从设备上传文件到该目录
  "file-tree.uploadFiles": "上传文件",
  // 删除确认弹窗标题
  "file-tree.confirmDeleteTitle": "确认删除",
  // 删除目录确认弹窗内容，{name} 为目录名
  "file-tree.confirmDeleteDir": "确定要删除目录「{name}」吗？此操作不可撤销。",
  // 删除文件确认弹窗内容，{name} 为文件名
  "file-tree.confirmDeleteFile": "确定要删除文件「{name}」吗？此操作不可撤销。",
  // 创建失败提示，{message} 为错误信息
  "file-tree.createFailed": "创建失败：{message}",
  // 删除失败提示，{message} 为错误信息
  "file-tree.deleteFailed": "删除失败：{message}",
  // 重命名失败提示，{message} 为错误信息
  "file-tree.renameFailed": "重命名失败：{message}",
  "file-tree.uploadFailed": "上传失败：{message}",
  "file-tree.uploadNoFiles": "仅支持拖入文件，文件夹将被忽略",
  "file-tree.uploadedCount": "已上传 {count} 个文件",
  "file-tree.uploadedRenamed": "同名文件已自动重命名：{names}",
  // 文件树右键菜单：复制路径
  "file-tree.copyPath": "复制路径",
  // 文件树右键菜单（仅文件）：将文件在浮窗中打开
  "file-tree.float": "浮窗",
  // 文件树右键菜单（仅文件）：该文件已在浮窗中打开，点击关闭其浮窗
  "file-tree.cancelFloat": "取消浮窗",
  // 文件树右键菜单（仅文件）：将文件在内容区右侧分窗中打开
  "file-tree.split": "分窗",
  // 文件树右键菜单（仅文件）：该文件已在右侧分窗中打开，点击结束分窗
  "file-tree.cancelSplit": "取消分窗",
  // 复制路径成功提示
  "file-tree.pathCopied": "路径已复制",
  // 文件树没有文件时的空状态提示
  "file-tree.empty": "暂无文件",

  // --- In-App Browser ---
  // 简易浏览器地址栏的占位提示（输入本地页面地址后回车跳转）
  "browser.addressPlaceholder": "输入本地页面地址…",
  // 简易浏览器工具栏「刷新」按钮的 tooltip
  "browser.refresh": "刷新",
  // 简易浏览器工具栏「在系统浏览器中打开」按钮的 tooltip
  "browser.openInSystemBrowser": "在系统浏览器中打开",
  // 浮窗级浏览器「展开为页面」按钮的 tooltip（从浮窗切换到整页）
  "browser.expandToPage": "展开为页面",
  // 页面级浏览器「收起为浮窗」按钮的 tooltip（从整页切换到浮窗）
  "browser.collapseToFloat": "收起为浮窗",
  // 地址栏输入非本地地址（非 localhost）时的错误提示
  "browser.localOnly": "仅支持本地页面（localhost）",

  // --- AI Read Denylist ---
  // AI 读取限制面板标题
  "ai-read-denylist.title": "AI 读取限制",
  // AI 读取限制弹窗的说明文案
  "ai-read-denylist.description": "列表中的文件或目录不会被 AI 工具读取；你仍可正常查看和编辑。",
  // 无限制路径时的空状态提示
  "ai-read-denylist.emptyState": "暂无限制路径",
  // 路径输入框占位提示
  "ai-read-denylist.placeholder": "例如 secrets 或 notes/private.md",
  // 移除路径按钮的 aria 标签，{path} 为路径
  "ai-read-denylist.removeLabel": "移除 {path}",
  // 读取限制列表失败提示，{message} 为错误信息
  "ai-read-denylist.loadFailed": "读取 AI 读取限制失败：{message}",
  // 路径无效时的提示
  "ai-read-denylist.invalidPath": "路径无效或不可加入限制列表",
  // 路径已存在时的提示
  "ai-read-denylist.pathExists": "路径已存在",
  // 保存成功提示
  "ai-read-denylist.saved": "AI 读取限制已保存",
  // 保存失败提示，{message} 为错误信息
  "ai-read-denylist.saveFailed": "保存失败：{message}",

  // --- Project Panel ---
  // AI 读取限制设置按钮悬停提示
  "project-panel.aiReadDenylistTooltip": "设置 AI 文件读取限制",
  // 文件面板的分组标签
  "project-panel.files": "文件",
  // 技能面板的分组标签（project panel 中「文件」下方的「技能」section 标题）
  "project-panel.skills": "技能",
  "global-search.search": "搜索",
  "global-search.placeholder": "搜索聊天与文件…",
  "global-search.initialHint": "输入关键词，搜索当前空间的聊天记录与文件名",
  "global-search.searching": "搜索中…",
  "global-search.noResults": "没有找到结果",
  "global-search.searchFailed": "搜索失败，请稍后重试",
  "global-search.chatResults": "聊天",
  "global-search.fileResults": "文件",

  // --- Skill Panel ---
  // 技能面板右上角三点菜单的「创建技能」项
  "skill-panel.create": "创建技能",
  // 技能面板右上角三点菜单的「安装技能」项
  "skill-panel.install": "安装技能",
  // 「安装技能」菜单项的后缀提示，提醒用户需选择 .zip 压缩包
  "skill-panel.install.hint": "ZIP 包",
  // 技能面板没有技能时的空状态提示
  "skill-panel.empty": "暂无技能",
  // 技能名称非法（空、含 / \ : 或以 . 开头）时的提示
  "skill-panel.nameInvalid": "名称只能包含字母、数字、连字符和下划线，且不能以点开头",
  // 创建技能弹窗标题
  "skill-panel.createDialog.title": "创建技能",
  // 创建技能弹窗的「名称」字段标签（同时用作文件夹名与 SKILL.md frontmatter name）
  "skill-panel.createDialog.nameLabel": "名称",
  // 创建技能弹窗的「描述」字段标签（SKILL.md frontmatter description）
  "skill-panel.createDialog.descriptionLabel": "描述",
  // 创建技能弹窗「描述」字段的占位提示
  "skill-panel.createDialog.descriptionPlaceholder": "简要描述该技能是什么以及应该什么情况下被 AI 调用",
  // 创建技能弹窗的「内容」字段标签（SKILL.md 正文 instructions）
  "skill-panel.createDialog.contentLabel": "内容",
  // 创建技能弹窗「内容」字段的占位提示
  "skill-panel.createDialog.contentPlaceholder": "详细描述该技能的指令内容，AI 将在调用此技能时遵循这些指引",
  // 创建技能弹窗的提交按钮
  "skill-panel.createDialog.submit": "创建",
  // 创建技能弹窗的取消按钮
  "skill-panel.createDialog.cancel": "取消",
  // 创建技能成功提示，{name} 为技能名
  "skill-panel.create.success": "技能「{name}」已创建",
  // 创建技能失败提示，{message} 为错误信息
  "skill-panel.create.failed": "创建技能失败：{message}",
  // 创建技能时名称已存在的提示，{name} 为技能名
  "skill-panel.create.exists": "技能「{name}」已存在",
  // 安装技能成功提示，{name} 为技能名
  "skill-panel.install.success": "技能「{name}」已安装",
  // 安装技能失败提示，{message} 为错误信息
  "skill-panel.install.failed": "安装技能失败：{message}",
  // 安装技能时名称已存在的提示（安装时无法在客户端获知技能名，故不展示名称）
  "skill-panel.install.exists": "该技能已存在",

  // 技能面板右上角三点菜单的「技能市场」项（打开市场浮层）
  "skill-panel.marketplace": "技能市场",
  // 技能市场弹窗的标题
  "skill-panel.marketplace.title": "技能市场",
  // 技能市场弹窗加载清单时的提示
  "skill-panel.marketplace.loading": "正在加载市场技能…",
  // 技能市场清单加载失败时的提示
  "skill-panel.marketplace.loadFailed": "市场技能加载失败",
  // 技能市场加载失败后的「重试」按钮
  "skill-panel.marketplace.retry": "重试",
  // 技能市场没有任何技能时的空状态提示
  "skill-panel.marketplace.empty": "市场中暂无技能",
  // 市场技能卡片上的「安装」按钮（该技能尚未安装在当前项目）
  "skill-panel.marketplace.install": "安装",
  // 市场技能卡片上的「更新」按钮（本地版本落后于市场版本）
  "skill-panel.marketplace.update": "更新",
  // 市场技能卡片上该技能已安装且为最新版本的标签
  "skill-panel.marketplace.installed": "已安装",
  // 技能安装成功提示，{name} 为技能名
  "skill-panel.marketplace.installSuccess": "技能「{name}」安装成功",
  // 技能更新成功提示，{name} 为技能名，{version} 为更新后的版本号
  "skill-panel.marketplace.updateSuccess": "技能「{name}」已更新到 {version}",
  // 技能安装失败提示，{name} 为技能名，{message} 为错误信息
  "skill-panel.marketplace.installFailed": "技能「{name}」安装失败：{message}",
  // 技能更新失败提示，{name} 为技能名，{message} 为错误信息
  "skill-panel.marketplace.updateFailed": "技能「{name}」更新失败：{message}",
  // 安装时市场清单已发生变化（版本对不上）的提示，界面会自动刷新清单
  "skill-panel.marketplace.manifestChanged": "市场清单已更新，请重试",
  // 市场技能卡片上的发布时间，{date} 为格式化后的日期
  "skill-panel.marketplace.updatedAt": "更新于 {date}",
  // 技能市场弹窗底部说明文案（技能来源与安装位置）
  "skill-panel.marketplace.note": "技能来自官方市场，安装到当前空间",

  // --- Project Market ---
  // 项目市场弹窗标题
  "project-market.title": "空间市场",
  // 项目市场顶部分类菜单的「全部」选项（不按分类过滤）
  "project-market.categoryAll": "全部",
  // 项目市场加载清单时的提示
  "project-market.loading": "正在加载市场空间…",
  // 项目市场清单加载失败时的提示
  "project-market.loadFailed": "市场空间加载失败",
  // 项目市场加载失败后的「重试」按钮
  "project-market.retry": "重试",
  // 项目市场没有任何项目时的空状态提示
  "project-market.empty": "市场中暂无空间",
  // 市场项目卡片上的「下载」按钮
  "project-market.download": "下载",
  // 市场项目下载中按钮文案
  "project-market.downloading": "下载中…",
  // 市场项目下载失败提示，{name} 为项目名，{message} 为错误信息
  "project-market.downloadFailed": "空间「{name}」下载失败：{message}",
  // 下载时市场清单已发生变化（版本对不上）的提示，界面会自动刷新清单
  "project-market.manifestChanged": "市场清单已更新，请重试",
  // 项目已下载落盘但打开失败（如取消了不安全位置确认）的提示，{name} 为项目名
  "project-market.openFailed": "空间「{name}」已保存，但打开失败，可稍后从空间列表打开",
  // 市场项目卡片上的发布时间，{date} 为格式化后的日期
  "project-market.updatedAt": "更新于 {date}",
  // 项目市场弹窗底部说明文案（项目来源与保存位置）
  "project-market.footerNote": "空间来自官方市场，下载后保存到本地",

  // --- Text Selection Session ---
  // 文本选择会话的角色下拉框占位提示
  "text-selection.agentPlaceholder": "选择智能体",
  // 文本选择会话的补充说明输入框占位提示
  "text-selection.supplementPlaceholder": "添加补充说明（可选）...",
  // 引用来源提示，{path} 为文件路径
  "text-selection.quoteFrom": "引用自 {path}",
  "text-selection.startSession": "发起会话",
  // 文本选择浮动菜单：复制按钮
  "text-selection.copy": "复制",
  // 文本选择浮动菜单：发送至当前会话
  "text-selection.sendToCurrentSession": "发送至当前会话",
  // 文本选择浮动菜单：发送至浮窗会话
  "text-selection.sendToFloatingSession": "发送至浮窗会话",
  // 文本选择浮动菜单：无活动会话提示
  "text-selection.noActiveSession": "无活动会话",
  // 发起会话时的 AI 提示前缀，{path} 为文件路径，{text} 为引用内容
  "text-selection.promptPrefix": "请处理以下来自「{path}」的内容：\n\n{text}",

  // --- Session ---
  // 删除会话确认弹窗标题
  "session.confirmDeleteTitle": "删除会话？",
  // 删除会话确认弹窗描述，{title} 为会话名称
  "session.confirmDeleteDescription": "确定要删除会话「{title}」吗？此操作无法撤销。",
  // 无标题会话的默认名称
  "session.untitled": "无标题会话",
  // 会话状态弹窗的标题，展示当前 turn 的上下文窗口 token 用量等信息
  "session.statusTitle": "会话状态",
  // 会话状态弹窗中「上下文 token 用量」字段的标签，即当前 turn 已占用上下文窗口的 token 数
  "session.statusContextTokens": "上下文 Token 用量",
  // 会话状态弹窗中「上下文窗口上限」字段的标签，即模型允许的最大上下文 token 数
  "session.statusContextLimit": "上下文窗口上限",
  // 会话状态弹窗加载状态数据时的提示文案
  "session.statusLoading": "加载中…",
  // 会话状态弹窗加载失败时的错误提示
  "session.statusLoadFailed": "状态加载失败",
  // 会话状态弹窗中上下文窗口上限无法解析（未配置模型等）时显示的占位符
  "session.statusUnknown": "未知",
  // 会话状态弹窗中「本轮缓存命中率」字段的标签，仅统计当前轮次（最后一条用户消息起），非全会话累计
  "session.statusTurnCacheHitRate": "本轮缓存命中率",
  // 会话状态弹窗中缓存命中率的分母说明小字，{read} 为本轮缓存读取 token 数，{total} 为本轮缓存读取与输入 token 之和
  "session.statusCacheHitRateDetail": "缓存读取 / (缓存读取 + 输入)：{read} / {total}",
  // 会话状态弹窗中「本轮 Token 用量」区块的标签，展示当前轮次 input/output/cacheRead/cacheWrite 四项
  "session.statusTurnTokens": "本轮 Token 用量",
  // 会话状态弹窗中本轮 token 细分之「输入」的标签（非缓存命中的输入 token）
  "session.statusTurnInput": "输入",
  // 会话状态弹窗中本轮 token 细分之「输出」的标签
  "session.statusTurnOutput": "输出",
  // 会话状态弹窗中本轮 token 细分之「缓存读取」的标签
  "session.statusTurnCacheRead": "缓存读取",
  // 会话状态弹窗中本轮 token 细分之「缓存写入」的标签
  "session.statusTurnCacheWrite": "缓存写入",
  // 会话状态弹窗中「上下文用户消息数」字段的标签，统计当前上下文消息缓冲（压缩后历史折叠为摘要、不含被丢弃消息），非完整历史总数
  "session.statusUserMessages": "上下文用户消息数",
  // 会话状态弹窗中「上下文总消息数」字段的标签，统计当前上下文消息缓冲（压缩后历史折叠为摘要、不含被丢弃消息），非完整历史总数
  "session.statusTotalMessages": "上下文总消息数",

  // --- Settings ---
  // 设置中语言选择器的标签
  "settings.language": "语言 / Language",
  // 设置 > 通用：外观（亮色/暗色/跟随系统）模式选择器的标签
  "settings.appearance": "外观",
  // 设置 > 通用：外观选择器的「亮色」选项
  "settings.appearance.light": "亮色",
  // 设置 > 通用：外观选择器的「暗色」选项
  "settings.appearance.dark": "暗色",
  // 设置 > 通用：外观选择器的「跟随系统」选项
  "settings.appearance.system": "跟随系统",
  // 设置 > 通用：调试工具开关的标题（开启后在侧边栏显示调试入口）
  "settings.debugTools": "调试工具",
  // 设置 > 通用：调试工具开关下方的说明文案
  "settings.debugToolsDesc": "在侧边栏显示调试菜单入口",
  // 设置 > 通用：多标签页开关的标题（开启后内容区顶部显示标签栏）
  "settings.contentTabs": "多标签页",
  // 设置 > 通用：多标签页开关下方的说明文案
  "settings.contentTabsDesc": "在内容区顶部以标签页形式保留已打开的会话、文件和网页",
  // 设置 > 通用：关闭至托盘开关的标题（仅桌面端显示）
  "settings.closeToTray": "关闭至托盘",
  // 设置 > 通用：关闭至托盘开关下方的说明文案
  "settings.closeToTrayDesc": "关闭窗口时保持 Spherse 在后台运行，可通过托盘图标重新打开",
  // 图片生成设置中默认模型下拉框的标签
  "settings.image.defaultModel": "默认生图模型",

  // --- Basic Info Settings ---
  // 空间设置 → 基本信息弹窗标题
  "basic-info-settings.title": "基本信息",
  // 空间设置 → 基本信息弹窗顶部简介说明
  "basic-info-settings.description": "查看或修改当前空间的基本信息。",
  // 空间设置 → 基本信息：空间名称输入框标签
  "basic-info-settings.nameLabel": "空间名称",
  // 空间设置 → 基本信息：空间名称输入框占位提示
  "basic-info-settings.namePlaceholder": "输入空间名称",
  // 空间设置 → 基本信息：空间名称长度计数，{count} 为当前字数，{max} 为最大字数上限
  "basic-info-settings.nameCount": "{count} / {max}",
  // 空间设置 → 基本信息：桌面端提示修改名称不会重命名本地文件夹
  "basic-info-settings.nameHint": "修改名称不会重命名本地文件夹。",
  // 空间设置 → 基本信息：名称为空时的行内校验错误
  "basic-info-settings.nameEmpty": "空间名称不能为空",
  // 空间设置 → 基本信息：名称超过字符上限时的行内校验错误，{max} 为最大字数上限
  "basic-info-settings.nameTooLong": "空间名称不能超过 {max} 个字符",
  // 空间设置 → 基本信息：名称包含控制字符时的行内校验错误
  "basic-info-settings.nameInvalidChars": "空间名称不能包含控制字符",
  // 空间设置 → 基本信息：仅桌面端展示的本地目录路径标签
  "basic-info-settings.locationLabel": "本地路径",
  // 空间设置 → 基本信息：复制本地路径图标按钮的无障碍标签与悬停提示
  "basic-info-settings.copyPath": "复制路径",
  // 空间设置 → 基本信息：复制本地路径成功后的 toast 提示
  "basic-info-settings.pathCopied": "路径已复制到剪贴板",
  // 空间设置 → 基本信息：复制本地路径失败后的 toast 提示
  "basic-info-settings.copyPathFailed": "复制路径失败",
  // 空间设置 → 基本信息：在文件管理器中打开本地文件夹图标按钮的无障碍标签与悬停提示
  "basic-info-settings.openFolder": "打开文件夹",
  // 空间设置 → 基本信息：保存成功后的 toast 提示
  "basic-info-settings.saved": "基本信息已保存",
  // 空间设置 → 基本信息：加载失败提示，{message} 为错误信息
  "basic-info-settings.loadFailed": "读取基本信息失败：{message}",
  // 空间设置 → 基本信息：保存失败提示，{message} 为错误信息
  "basic-info-settings.saveFailed": "保存失败：{message}",

  // --- Home Page Settings ---
  // 首页设置弹窗标题
  "welcome-page-settings.title": "设置首页",
  // 首页设置弹窗的说明文案
  "welcome-page-settings.description": "选择空间内 HTML 文件或图片作为空间首页。",
  // 文件路径输入框标签
  "welcome-page-settings.pathLabel": "文件路径",
  // 文件路径输入框占位提示
  "welcome-page-settings.pathPlaceholder": "例如 index.html 或 assets/banner.png",
  // 清除首页路径按钮
  "welcome-page-settings.clear": "清除",
  // 路径校验失败提示
  "welcome-page-settings.invalidPath": "路径无效，请使用空间内相对路径并确保文件扩展名为 HTML 或图片格式",
  // 首页保存成功提示
  "welcome-page-settings.saved": "首页已保存",
  // 首页保存失败提示，{message} 为错误信息
  "welcome-page-settings.saveFailed": "保存失败：{message}",
  // 读取首页设置失败提示，{message} 为错误信息
  "welcome-page-settings.loadFailed": "读取首页设置失败：{message}",

  // --- Side Panel Settings ---
  // 侧边面板设置弹窗标题
  "side-panel-settings.title": "设置侧边面板",
  // 侧边面板设置弹窗的说明文案
  "side-panel-settings.description": "选择空间内 HTML 文件作为侧边面板，在空间面板中显示。",
  // 文件路径输入框标签
  "side-panel-settings.pathLabel": "文件路径",
  // 文件路径输入框占位提示
  "side-panel-settings.pathPlaceholder": "例如 panel/index.html",
  // 清除侧边面板路径按钮
  "side-panel-settings.clear": "清除",
  // 路径校验失败提示
  "side-panel-settings.invalidPath": "路径无效，请使用空间内相对路径并确保文件扩展名为 HTML 格式",
  // 侧边面板保存成功提示
  "side-panel-settings.saved": "侧边面板已保存",
  // 侧边面板保存失败提示，{message} 为错误信息
  "side-panel-settings.saveFailed": "保存失败：{message}",
  // 读取侧边面板设置失败提示，{message} 为错误信息
  "side-panel-settings.loadFailed": "读取侧边面板设置失败：{message}",
  // 侧边面板 iframe 的无障碍标题
  "custom-side-panel.title": "侧边面板",
  // 侧边面板页面加载失败占位文案
  "custom-side-panel.loadFailed": "侧边面板加载失败",

  // --- Floating Panels Settings & Overlay ---
  // 浮动面板设置弹窗标题
  "floating-panels-settings.title": "设置浮动面板",
  // 浮动面板设置弹窗说明文案，{max} 为数量上限
  "floating-panels-settings.description": "添加空间内 HTML 文件作为全屏浮动面板（最多 {max} 个）。",
  // 浮动面板当前数量与上限计数，{count} 为当前数量，{max} 为上限
  "floating-panels-settings.count": "{count} / {max}",
  // 添加浮动面板时的 HTML 路径输入框标签
  "floating-panels-settings.pathLabel": "HTML 文件路径",
  // 添加浮动面板时的 HTML 路径输入框占位提示
  "floating-panels-settings.pathPlaceholder": "例如 widgets/clock.html",
  // 添加或编辑浮动面板时的名称输入框标签
  "floating-panels-settings.nameLabel": "名称（可选）",
  // 添加或编辑浮动面板时的名称输入框占位提示
  "floating-panels-settings.namePlaceholder": "默认显示文件名",
  // 添加浮动面板按钮
  "floating-panels-settings.add": "添加",
  // 达到浮动面板上限时的提示，{max} 为数量上限
  "floating-panels-settings.limitReached": "已达到上限（最多 {max} 个浮动面板）",
  // 暂无浮动面板配置时的空态文案
  "floating-panels-settings.empty": "暂未配置浮动面板",
  // 浮动面板列表项已隐藏状态徽标
  "floating-panels-settings.hidden": "已隐藏",
  // 浮动面板列表项显示按钮
  "floating-panels-settings.show": "显示",
  // 浮动面板列表项隐藏按钮
  "floating-panels-settings.hide": "隐藏",
  // 浮动面板列表项编辑按钮
  "floating-panels-settings.edit": "编辑",
  // 浮动面板列表项重置位置与大小按钮
  "floating-panels-settings.resetPosition": "重置位置与大小",
  // 浮动面板列表项删除按钮
  "floating-panels-settings.delete": "删除",
  // 浮动面板路径校验失败提示
  "floating-panels-settings.invalidPath": "路径无效，请使用空间内相对路径并确保文件扩展名为 HTML 格式",
  // 浮动面板重复路径校验失败提示
  "floating-panels-settings.duplicatePath": "该 HTML 文件已添加到浮动面板中",
  // 浮动面板名称超长提示
  "floating-panels-settings.nameTooLong": "名称不能超过 64 个字符",
  // 浮动面板添加成功提示
  "floating-panels-settings.added": "浮动面板已添加",
  // 浮动面板更新成功提示
  "floating-panels-settings.updated": "浮动面板已更新",
  // 浮动面板删除成功提示
  "floating-panels-settings.removed": "浮动面板已删除",
  // 重置浮动面板位置与大小后的提示
  "floating-panels-settings.resetDone": "已重置面板位置与大小",
  // 读取浮动面板设置失败提示，{message} 为错误信息
  "floating-panels-settings.loadFailed": "读取浮动面板设置失败：{message}",
  // 保存浮动面板设置失败提示，{message} 为错误信息
  "floating-panels-settings.saveFailed": "保存失败：{message}",
  // 浮动面板 iframe 的无障碍标题兜底
  "floating-panel.title": "浮动面板",
  // 触屏端未激活浮动面板的透明点击捕获层无障碍标签，{name} 为面板名
  "floating-panel.activateLabel": "点击显示浮动面板外框：{name}",
  // 浮动面板外框工具栏与右键菜单：刷新
  "floating-panel.refresh": "刷新",
  // 浮动面板外框右键菜单：重置位置
  "floating-panel.resetPosition": "重置位置",
  // 浮动面板外框工具栏与右键菜单：隐藏
  "floating-panel.hide": "隐藏",
  // 浮动面板隐藏失败提示，{message} 为错误信息
  "floating-panel.hideFailed": "隐藏面板失败：{message}",
  // 浮动面板页面加载失败占位文案
  "floating-panel.loadFailed": "浮动面板加载失败",
  // 浮动面板加载失败占位卡片重试按钮
  "floating-panel.retry": "重试",

  // --- Pages ---
  // 项目不存在时的提示文案
  "pages.projectNotFound": "空间不存在",
  // 项目不存在时（web）返回连接页的按钮文案
  "pages.projectNotFoundBackToConnect": "返回连接页",

  // --- Tool Labels ---
  // 独立工具标签：数据访问（read_data/query_data/mutate_data 三个工具，对 *.data.json 活网页数据文件的选择性读写）
  "tool.data_access": "数据文件读写",
  // 独立工具 tooltip：数据文件读写的作用说明——按 $manifest 入口/outline 局部读写，避免整文件进上下文
  "tool.data_access_hint":
    "允许智能体按入口读写页面数据文件（*.data.json）：查看结构大纲、按业务入口查询与变更，与页面数据联动而无需读取整个文件",
  // 独立工具标签：使用技能
  "tool.load_skill": "使用技能",
  // 独立工具 tooltip：使用技能的作用说明
  "tool.load_skill_hint": "允许智能体加载并激活技能（Skill）的完整指令",
  // 独立工具标签：渲染卡片
  "tool.render_card": "渲染卡片",
  // 独立工具 tooltip：渲染卡片的作用说明
  "tool.render_card_hint": "允许智能体在对话中渲染 HTML 卡片",
  // 独立工具标签：生成图片
  "tool.generate_image": "生成图片",
  // 独立工具 tooltip：生成图片的作用说明
  "tool.generate_image_hint": "允许智能体根据文字描述生成图片",
  // 复合工具标签：联网搜索与抓取（包含 web_search / image_search / fetch_url，通过 DeepSeek 工具 API）
  "tool.web_tools": "联网搜索与抓取",
  // 复合工具 tooltip：联网搜索与抓取的作用说明与前置条件
  "tool.web_tools_hint": "允许智能体联网搜索网页、搜图（含以图搜图）及抓取网页正文。需在设置中配置 DeepSeek API Key，请求会发送给 DeepSeek 并按次计费（与智能体所用模型无关）",
  // 独立工具标签：文档 OCR 识别（ocr_document，通过 DeepSeek OCR API）
  "tool.ocr_document": "文档 OCR 识别",
  // 独立工具 tooltip：文档 OCR 识别的作用说明与前置条件
  "tool.ocr_document_hint": "允许智能体识别空间内 PDF、Word、PPT 及图片中的文字。需在设置中配置 DeepSeek API Key，文件内容会发送给 DeepSeek 并按页计费（与智能体所用模型无关）",
  // 工具权限分组部分选中时的补充提示（如存量智能体仅启用组内部分工具），{enabled} 为已启用数，{total} 为组内总数
  "tool.partial_hint": "当前仅启用其中 {enabled}/{total} 项，点击可启用全部，再点可关闭全部",
  // 独立工具标签：触发事件（emit trigger event，agent 在对话中调用，触发其它 agent 的事件触发器）
  "tool.emit_trigger_event": "触发事件",
  // 独立工具 tooltip：触发事件的作用说明
  "tool.emit_trigger_event_hint": "允许智能体发出自定义事件，触发本空间内其它智能体的事件触发器，使其自动执行预设任务",
  // 独立工具标签：运行命令（run_command，agent 执行 shell 命令，高危，需逐次人工确认）
  "tool.run_command": "运行命令",
  // 独立工具 tooltip：运行命令的安全提示——强调任意命令、逐次确认、有风险
  "tool.run_command_hint": "允许智能体执行 shell 命令（unix sh / Windows PowerShell）。每次执行前都会要求你确认；进程将以你的系统权限运行，请仅在你信任该智能体时启用",
  // 独立工具标签：向用户提问（ask_user，agent 运行中向用户提出问题并等待回答）
  "tool.ask_user": "向你提问",
  // 独立工具 tooltip：向用户提问的作用说明
  "tool.ask_user_hint": "允许智能体在运行中向你提问并等待回答，适合缺少关键信息时使用",
  // 独立工具标签：管理智能体（manage_agent，agent 可查看/新建/修改本项目内智能体的名称、提示词、工具、上下文、时间感知开关，高危，写操作需人工确认）
  "tool.manage_agent": "管理智能体",
  // 独立工具标签：管理触发器（manage_trigger，agent 可查看/新建/修改/删除定时与事件触发器，高危，写操作需人工确认）
  "tool.manage_trigger": "管理触发器",
  // 复合工具标签：管理项目（agent 配置界面将 manage_agent / manage_trigger / manage_project_config 三个管理工具合并为单一选项，前两者写操作需人工确认）
  "tool.manage_project": "管理空间",
  // 复合工具 tooltip：管理项目的作用说明
  "tool.manage_project_hint": "允许智能体管理本空间：查看、创建和修改其它智能体的配置，管理其定时/事件触发器，以及查看和修改空间级配置",
  // agent 配置工具权限区的高级功能折叠分组标题（高级工具收起在此）
  "tool.advanced_section": "高级操作",

  // --- Command Card（run_command 工具调用结果卡片与审批） ---
  // 审批态标题：等待用户批准执行命令
  "command.pendingApproval": "等待确认：智能体请求执行命令",
  // 审批态工作目录标签，{cwd} 为相对项目根的路径
  "command.cwd": "工作目录",
  // 审批态安全警告：命令将以用户权限在系统上执行
  "command.warning": "此命令将以你的系统权限执行，可读写空间外文件、发起网络请求，请仔细核对后再批准。",
  // 审批按钮：拒绝执行
  "command.reject": "拒绝",
  // 审批按钮：批准执行（destructive 配色，需刻意点击）
  "command.approve": "批准执行",
  // 结果态标记：命令被用户拒绝
  "command.rejected": "已拒绝",
  // 结果态标记：命令执行超时被强制终止
  "command.timedOut": "已超时",
  // 结果态标记：命令被用户中途取消
  "command.aborted": "已取消",
  // 结果态退出码徽标，{code} 为进程退出码
  "command.exitCode": "退出码 {code}",
  // 结果态：命令无任何输出时显示
  "command.noOutput": "（无输出）",

  // --- Approval Card（manage_agent / manage_trigger 等配置类工具的通用审批卡片） ---
  // 审批态标题：等待用户批准某个高级工具调用，{tool} 为工具的中文名（如「管理智能体」）
  "approval.pending": "等待确认：智能体请求使用「{tool}」",
  // 审批态安全警告：该操作会修改项目配置
  "approval.warning": "此操作会修改本空间的配置，请核对下方参数后再批准。",
  // 审批按钮：拒绝该操作
  "approval.reject": "拒绝",
  // 审批按钮：批准该操作（destructive 配色，需刻意点击）
  "approval.approve": "批准操作",
  // 结果态标记：操作已被用户批准并执行
  "approval.approved": "已批准",
  // 结果态标记：操作已被用户拒绝
  "approval.rejected": "已拒绝",

  // --- Viewer Card ---
  // edit_file diff 左栏标题，显示原始内容
  "viewer-card.old": "旧",
  // edit_file diff 右栏标题，显示替换后内容
  "viewer-card.new": "新",
  // write_file 操作内容为空时 viewer card 中的占位文案
  "viewer-card.emptyContent": "（空内容）",
  // write_file 操作子区块头部显示的写入字节数，{n} 为数字
  "viewer-card.bytes": "{n} 字节",
  // edit_file 操作子区块头部显示的替换次数，{n} 为数字
  "viewer-card.occurrence": "{n} 处替换",
  // viewer card 头部当同一文件有多次操作时显示的操作数 badge，{n} 为数字（>1 时显示）
  "viewer-card.changeCount": "{n} 次变更",
  // viewer card 头部状态标记：文件仅含 write_file 操作（新文件）
  "viewer-card.created": "新创建",
  // viewer card 头部状态标记：文件含 edit_file 操作（已修改）
  "viewer-card.modified": "有变更",

  // --- Debug ---
  // 调试菜单：打开 DevTools
  "debug.devTools": "DevTools",
  // 调试菜单：重新加载页面
  "debug.reload": "Reload",
  // 调试菜单：应用数据目录
  "debug.appData": "App Data",
  // 调试菜单：重置应用数据按钮
  "debug.resetAppData": "Reset App Data",
  // 调试菜单：取消按钮
  "debug.cancel": "Cancel",
  // 调试菜单：确认重置按钮
  "debug.reset": "Reset",
  // 重置应用数据确认弹窗标题
  "debug.confirmResetTitle": "Reset App Data",
  // 重置应用数据确认弹窗内容
  "debug.confirmResetMessage": "This will clear all app settings and space connections. Are you sure?",
  // 调试菜单标题
  "debug.debug": "Debug",
  // 调试菜单：下载当前 session 的完整 turn 上下文（system prompt + messages + tools）
  "debug.downloadTurnContext": "Download Turn Context",
  // 调试菜单：下载 turn 上下文失败时的 toast 提示（无活跃 session 或请求失败）
  "debug.downloadTurnContextNoSession": "No active session",
  // 调试菜单：下载 turn 上下文失败时的 toast 提示（服务端返回错误）
  "debug.downloadTurnContextFailed": "Failed to download turn context",
  // 调试菜单 / Turn Context 弹窗标题：打开 turn context 查看器（完整事件日志 + 下载当前 context）
  "debug.turnContext": "Turn Context",
  // Turn Context 弹窗：事件类型搜索框占位符
  "debug.eventLogSearchPlaceholder": "Filter by event type…",
  // Turn Context 弹窗：刷新事件日志按钮
  "debug.eventLogRefresh": "Refresh",
  // Turn Context 弹窗：事件条数统计，{count} 为筛选后的事件数
  "debug.eventLogCount": "{count} events",
  // Turn Context 弹窗：事件日志为空时的空状态
  "debug.eventLogEmpty": "No events",
  // Turn Context 弹窗：事件日志加载失败的错误提示
  "debug.eventLogLoadFailed": "Failed to load event log",
  // Turn Context 弹窗：单条事件一键复制按钮的提示
  "debug.eventLogCopy": "Copy",

  // 项目首页 iframe 的 title 与图片 alt 文本
  "welcome-page.title": "首页",
  // 首页文件缺失时的错误提示，{path} 为文件路径
  "welcome-page.fileMissing": "首页文件不存在：{path}",
  // 首页加载失败的错误提示
  "welcome-page.loadFailed": "首页加载失败",
  // 项目首页未配置自定义内容时的空状态提示文案
  "welcome-page.emptyState": "Spherse",
  // 内容区标签栏：固定的首页标签名（不可关闭）
  "tabs.welcome": "首页",
  // 内容区标签栏：单个标签上关闭按钮的提示，{name} 为标签名
  "tabs.close": "关闭 {name}",
  // 内容区标签栏：会话标签在标题加载完成前的占位文字
  "tabs.loading": "加载中…",
  // 内容区标签栏：整个标签栏的无障碍名称
  "tabs.label": "已打开的标签页",
  // 内容区标签栏：右键菜单项，关闭除被右键标签外的所有标签（首页固定保留）
  "tabs.closeOthers": "关闭其他标签页",
  // 内容区左右分窗之间的分隔条（可拖拽 / 方向键调整宽度）的无障碍名称
  "split-pane.resize": "调整分窗宽度",

  // --- Error ---
  // 通用请求失败提示
  "error.requestFailed": "请求失败",
  // 全局错误边界（react-router errorElement）标题：应用发生未预期错误时的全屏兜底页
  "error.unexpectedTitle": "应用出现了问题",
  // 全局错误边界正文，提示用户可通过重试恢复
  "error.unexpectedMessage": "发生了未预期的错误。请尝试重新加载。",
  // 全局错误边界「重新加载应用」按钮文案
  "error.reload": "重新加载",
  // 全局错误边界「返回项目列表」按钮文案（回到项目入口）
  "error.goHome": "返回空间",
  // 全局错误边界可折叠技术错误详情展开标题（便于移动端无 DevTools 时排查）
  "error.details": "查看错误详情",

  // --- Theme Settings Dialog ---
  // 主题设置弹窗标题
  "theme-settings.title": "设置主题",
  // 主题设置弹窗顶部说明，引导用户通过覆盖 CSS 变量自定义界面外观，并说明作用范围为整个应用
  "theme-settings.description": "覆盖 .spherse/theme.css 中的 CSS 变量来自定义整个应用的界面外观。",
  // 主题设置 textarea 占位提示，引导用户与 AI 对话来生成主题
  "theme-settings.placeholder": "与 AI 对话来生成主题，或将主题 CSS 粘贴到这里",
  // 读取主题设置失败提示，{message} 为错误信息
  "theme-settings.loadFailed": "读取主题设置失败：{message}",
  // 保存主题设置失败提示，{message} 为错误信息
  "theme-settings.saveFailed": "保存失败：{message}",
  // 主题设置保存成功提示
  "theme-settings.saved": "主题已保存",
  // --- Onboarding ---
  // 引导页（无项目打开时）主标题
  "onboarding.title": "Spherse",
  // 引导页副标题
  "onboarding.subtitle": "搭建属于你自己的世界",
  // 引导卡片1按钮（desktop surface）：打开已有项目或新建项目（合并入口，点击后弹出目录选择器，可选择已有文件夹，也可在其中新建文件夹）
  "onboarding.action.openOrCreate": "打开或创建空间",
  // 引导卡片1按钮（仅 browser surface）：一键创建预置引导面板与悬浮小助手的快速开始项目
  "onboarding.action.quickStart": "⚡ 快速开始",
  // 引导卡片1按钮（仅 browser surface 降级态）：在浏览器本地创建空项目，点击后弹出名称输入对话框
  "onboarding.action.createEmpty": "新建空白空间",
  // 引导卡片2按钮：打开项目市场（弹窗浏览并下载市场项目），口语化邀请 + emoji，引导新用户优先尝试
  "onboarding.action.openMarket": "🛍️ 逛逛空间市场",
  // 引导卡片3按钮：从本地 .zip 备份导入项目（仅 browser surface 可见）
  "onboarding.action.importZip": "导入备份",
  // 引导卡片1描述（desktop surface）：以提问区分两类用户（已有项目 / 从零开始）
  "onboarding.desc.openOrCreate": "选择一个本地文件夹作为空间——打开已有空间，或新建文件夹从零开始搭建",
  // 引导卡片1描述（仅 browser surface）：面向新用户的轻快引导，强调点开即可跟着小助手上手体验
  "onboarding.desc.quickStart": "新建你的第一个世界，跟着小助手边聊边玩",
  // 引导卡片1描述（仅 browser surface 降级态）：说明在浏览器本地从零创建空白项目
  "onboarding.desc.createEmpty": "新建一个空白空间，在浏览器中从零开始搭建",
  // 引导卡片2描述：面向不知从何下手的新用户，强调下载即玩
  "onboarding.desc.openMarket": "不知道从哪儿开始？挑一个现成的世界，下载打开就能玩",
  // 引导卡片3描述：面向已有项目备份压缩包的浏览器端用户
  "onboarding.desc.importZip": "选择本地空间备份（.zip）并导入到浏览器",
  // 快速开始一键创建时的默认项目名称（重复创建会自动递增后缀）
  "onboarding.quickStart.defaultProjectName": "你好，世界",
  // 引导页右上角设置图标提示（browser 端，支持云账号登录或自填模型 API Key）
  "onboarding.settingsTooltip.authOrApiKey": "登录或填写模型 API 密钥",
  // 引导页右上角设置图标提示（desktop/web 端，无云登录时仅提示填写模型 API Key）
  "onboarding.settingsTooltip.apiKey": "填写模型 API 密钥",
  // 引导页浏览器端运行能力尚未就绪时的居中状态等待文案（防止在能力未加载前误露单张创建空项目卡片）
  "onboarding.connectingRuntime": "正在准备本地运行环境…",
  // 引导页操作（打开/创建）发生未预期异常时的通用错误提示
  "onboarding.error.unexpected": "操作失败，请重试",
  "onboarding.browser.createProject": "创建空间",
  "onboarding.browser.projectName": "空间名称",
  "onboarding.browser.desc": "输入一个新空间名称，数据保存在本浏览器",
  "onboarding.browser.cancel": "取消",
  "onboarding.browser.create": "创建",

  // --- 移动端连接页（MobileConnectPage） ---
  // 移动端未连接 server 时显示的连接页主标题
  "mobile-connect.title": "Spherse",
  // 移动端连接页副标题：提示用户该应用需要连接桌面端
  "mobile-connect.subtitle": "连接到桌面端以继续",
  // 移动端连接页「扫码连接」按钮文字
  "mobile-connect.scan": "扫码连接",
  // 移动端连接页「手动输入」按钮文字
  "mobile-connect.manual": "手动输入",
  // 移动端连接页扫码区提示：将桌面端 QR 码对准摄像头
  "mobile-connect.scanHint": "将桌面端二维码对准摄像头",
  // 移动端连接页手动输入模式下，baseUrl 字段的 label
  "mobile-connect.baseUrl": "服务器地址",
  // 移动端连接页手动输入模式下，token 字段的 label
  "mobile-connect.token": "访问令牌",
  // 移动端连接页手动输入模式下的「连接」按钮
  "mobile-connect.connect": "连接",
  // 移动端连接页「返回」按钮（关闭扫码/手动输入面板回到主入口）
  "mobile-connect.back": "返回",
  // 移动端连接页扫码时摄像头权限被拒绝的错误提示
  "mobile-connect.cameraDenied": "无法访问摄像头，请改用手动输入",
  // 移动端连接页扫码失败（无摄像头/无 BarcodeDetector 支持）的兜底提示
  "mobile-connect.scanUnavailable": "当前设备不支持扫码，请改用手动输入",
  // 移动端连接成功时 toast 提示
  "mobile-connect.connected": "已连接",
  // 移动端连接失败（fetch /api/projects 报错或 token 无效）时的错误提示，{error} 为详细错误
  "mobile-connect.connectFailed": "连接失败：{error}",
  // 移动端扫到的 QR 不是合法的连接链接（缺 base/token 或非 http(s)）时的提示
  "mobile-connect.invalidQr": "无效的二维码，请扫描 Spherse 桌面端生成的二维码",
  // 移动端连接页提交连接后的过渡状态文案（等待项目列表恢复与版本校验）
  "mobile-connect.connecting": "正在连接…",
  // 移动端连接页「识别二维码图片」按钮（拍照或从相册选图后解码，摄像头不可用时的兜底）
  "mobile-connect.decodeFromImage": "识别二维码图片",
  // web 端项目面板底部「断开连接」按钮（清除已存连接并回到连接页）
  "mobile-connect.disconnect": "断开连接",
  // web 端断开连接确认弹窗标题
  "mobile-connect.disconnectTitle": "断开连接？",
  // web 端断开连接确认弹窗正文
  "mobile-connect.disconnectDescription": "将清除已保存的连接信息并返回连接页",
  // 移动端通过外部深度链接进入连接页时的确认卡片标题
  "mobile-connect.confirmTitle": "确认连接到服务器",
  // 移动端深度链接确认卡片正文，提示用户核对即将连接的目标桌面端地址
  "mobile-connect.confirmDescription": "即将通过外部链接连接到以下桌面端，请确认地址可信：",
  // 移动端深度链接确认卡片替换提醒：当前已存在不同服务器连接时展示，{currentBaseUrl} 为当前已保存的服务器地址
  "mobile-connect.confirmReplaceNotice": "确认后将替换当前已保存的连接（{currentBaseUrl}）",
  // 移动端深度链接确认卡片的主确认按钮
  "mobile-connect.confirmConnect": "确认连接",
  // 移动端连接页服务器地址格式非法时的错误提示（手动输入内联报错 / 扫码与深链 toast）
  "mobile-connect.invalidBaseUrl": "请输入有效的服务器地址（如 https://... 或本地 http://localhost:...）",
  // 移动端连接页拒绝非回环明文 http:// 服务器地址时的安全提示
  "mobile-connect.insecureHttp": "仅本地地址（localhost / 127.0.0.1 / ::1）允许 http://，远程连接请使用 https://",
  // 移动端连接页拒绝包含内嵌用户名/密码的 URL 时的安全提示
  "mobile-connect.embeddedCredentials": "服务器地址不能包含用户名或密码",
  // 移动端手动连接页访问令牌输入框右侧「显示令牌」切换按钮的 aria-label
  "mobile-connect.showToken": "显示访问令牌",
  // 移动端手动连接页访问令牌输入框右侧「隐藏令牌」切换按钮的 aria-label
  "mobile-connect.hideToken": "隐藏访问令牌",
  // web 端检测到桌面端版本与 web 端主/次版本不一致时的硬拦截全屏页标题
  "web-version.incompatibleTitle": "桌面端版本不兼容",
  // 硬拦截全屏页正文，{appVersion} 为桌面端版本号，{webVersion} 为 web 端版本号；网页可能因缓存过旧，桌面端也可能待升级，故同时给出两个动作
  "web-version.incompatibleBody": "桌面端版本为 {appVersion}，与当前网页版（{webVersion}）不兼容。请先刷新页面；若仍提示此页，请将桌面端升级到与网页版一致。",
  // 硬拦截全屏页「重新连接」按钮（清除已存连接并回到连接页）
  "web-version.reconnect": "重新连接",
  // 硬拦截全屏页「刷新页面」主按钮（网页缓存可能过旧，刷新拉取新版本，不清除连接）
  "web-version.reload": "刷新页面",
  "web-version.clearing": "正在清除缓存并更新...",
  // 硬拦截全屏页「临时收起」按钮——用户暂不升级时先继续使用（仅本次会话有效，刷新后重新检测；以虚化样式呈现不作引导）
  "web-version.dismiss": "暂不升级，继续使用",
  // 桌面端与 web 端仅 patch 版本不同时的软提示 toast，{appVersion}/{webVersion} 为两端版本号
  "web-version.updateNow": "立即更新",
  "web-version.patchWarning": "桌面端版本（{appVersion}）与网页版（{webVersion}）略有差异，如遇异常请升级桌面端",
  // web 端无法获取桌面端版本（旧版桌面端）时的软提示 toast
  "web-version.unknownWarning": "无法确认桌面端版本，如遇异常请升级桌面端",

  // --- 文本框右键菜单（input/textarea 的原生 context-menu）---
  // 文本框右键菜单「撤销」
  "contextMenu.undo": "撤销",
  // 文本框右键菜单「重做」
  "contextMenu.redo": "重做",
  // 文本框右键菜单「剪切」
  "contextMenu.cut": "剪切",
  // 文本框右键菜单「复制」
  "contextMenu.copy": "复制",
  // 文本框右键菜单「粘贴」
  "contextMenu.paste": "粘贴",
  // 文本框右键菜单「全选」
  "contextMenu.selectAll": "全选",
  // 系统托盘右键菜单：显示主窗口
  "tray.show": "打开 Spherse",
  // 系统托盘右键菜单：退出应用
  "tray.quit": "退出",

  // --- UI SDK ---
  // sendMessage action 收到失效/未知 sessionId 时弹出的 toast 提示
  "ui-sdk.sessionNotFound": "找不到该会话，可能已被删除",
  // ui.confirm 弹窗未提供 title 时的默认标题
  "ui-sdk.confirm.defaultTitle": "确认操作",
  // ui.confirm 弹窗未提供 confirmText 时的默认确认按钮文案
  "ui-sdk.confirm.confirm": "确认",
  // ui.confirm 弹窗标注请求来源的副标题，{source} 为容器显示名
  "ui-sdk.confirm.sourceHint": "来自页面：{source}",
  // ui.confirm 来源容器名：项目首页
  "ui-sdk.container.home": "空间首页",
  // ui.confirm 来源容器名：自定义侧边面板
  "ui-sdk.container.sidePanel": "侧边面板",
  // ui.confirm 来源容器名：项目浮动面板
  "ui-sdk.container.floatingPanel": "浮动面板",
  // ui.confirm 来源容器名：聊天内 HTML 卡片
  "ui-sdk.container.chatCard": "聊天卡片",
  // ui.confirm 来源容器名：文件预览页
  "ui-sdk.container.contentPreview": "文件预览",
  // ui.confirm 来源容器名：悬浮文件窗
  "ui-sdk.container.floatingContent": "浮窗预览",
  // ui.confirm 来源容器名：分栏文件窗
  "ui-sdk.container.splitPane": "分栏预览",

  // --- Browser 本地版单实例门禁 ---
  // Browser 本地版检测到另一个标签页已持有运行锁时的标题
  "browser-instance.blockedTitle": "Spherse 已在其他标签页打开",
  // Browser 本地版多开拦截页正文说明
  "browser-instance.blockedBody": "为避免本地数据冲突，浏览器本地版同一时间仅支持在一个标签页中运行。你可以切换回已打开的标签页，或在此标签页接管。",
  // Browser 本地版多开拦截页主按钮：请求旧标签页退出并在当前页接管
  "browser-instance.takeover": "在此标签页接管",
  // Browser 本地版多开拦截页接管中按钮态
  "browser-instance.takingOver": "正在接管...",
  // Browser 本地版多开拦截页次按钮：手动重试检测锁
  "browser-instance.retry": "重试",
  // Browser 本地版主动接管超时或失败时的错误提示
  "browser-instance.takeoverFailed": "未能接管运行，请先关闭其他已打开的 Spherse 标签页后重试",
  // Browser 本地版旧标签页被其他标签页接管后的标题
  "browser-instance.takenOverTitle": "当前标签页已暂停",
  // Browser 本地版旧标签页被其他标签页接管后的说明
  "browser-instance.takenOverBody": "Spherse 已在另一个标签页接管运行。为避免本地数据冲突，当前标签页已安全断开连接。",
  // Browser 本地版旧标签页重新接管并刷新的按钮
  "browser-instance.reopenHere": "在此标签页重新打开",

  // --- 空间云同步 ---
  // 项目切换器「空间设置」子菜单：打开云同步设置弹窗
  "project-panel.settings.cloudSync": "云同步",
  // 项目切换器「添加空间」菜单：从云端拉取已有空间
  "project-panel.openProjectMenu.openFromCloud": "从云端打开空间",
  // 欢迎页卡片标题：从云端打开已有空间
  "onboarding.action.openFromCloud": "从云端打开空间",
  // 欢迎页卡片描述：拉取账号下已同步的云端空间到本地
  "onboarding.desc.openFromCloud": "从你的云端账号拉取并同步已有空间",
  // 云同步设置弹窗标题
  "cloud-sync.title": "空间云同步",
  // 云同步设置弹窗简介说明
  "cloud-sync.description": "异步同步空间文件、页面、Agent 设定、技能与记忆；会话记录仅保留在本机。",
  // 未登录账号时的提示文案
  "cloud-sync.signInRequired": "请先登录 Spherse 账号以使用空间云同步。",
  // 跳转至账号设置按钮
  "cloud-sync.openAccountSettings": "前往登录",
  // 云同步状态或登录态加载中文案
  "cloud-sync.loading": "正在加载云同步状态...",
  // 登录态校验失败提示
  "cloud-sync.authError": "无法检查登录状态，请检查网络后重试。",
  // 获取当前空间同步状态失败提示
  "cloud-sync.loadStatusFailed": "无法获取同步状态，请重试。",
  // 同步状态文案：未绑定
  "cloud-sync.status.unbound": "未开启云同步",
  // 同步状态文案：已同步/空闲
  "cloud-sync.status.idle": "已同步",
  // 同步状态文案：同步中
  "cloud-sync.status.syncing": "正在同步...",
  // 同步状态文案：云端空间已删除（已暂停）
  "cloud-sync.status.pausedDeleted": "云端空间已删除",
  // 同步状态文案：无权访问（已暂停）
  "cloud-sync.status.pausedForbidden": "无访问权限",
  // 同步状态文案：同步出错
  "cloud-sync.status.error": "同步失败",
  // 已绑定云端空间名称标签
  "cloud-sync.spaceName": "云端空间",
  // 版本号显示，{revision} 为修订序号
  "cloud-sync.revision": "修订版本 r{revision}",
  // 最近同步时间显示，{time} 为格式化时间
  "cloud-sync.lastSynced": "最近同步：{time}",
  // 尚未完成过同步的占位文案
  "cloud-sync.neverSynced": "尚未同步",
  // 云端空间用量显示，{used} 与 {total} 为格式化大小
  "cloud-sync.quota": "云端已用：{used} / {total}",
  // 为当前本地空间新建云端空间并开启同步按钮
  "cloud-sync.enableNew": "开启云同步（新建云端空间）",
  // 开启中状态按钮文案
  "cloud-sync.enabling": "正在开启...",
  // 将当前本地空间绑定到已有云端空间区段标题
  "cloud-sync.bindExisting": "或绑定到已有云端空间",
  // 执行绑定按钮文案
  "cloud-sync.bind": "绑定并合并",
  // 绑定中按钮文案
  "cloud-sync.binding": "正在绑定...",
  // 立即同步按钮
  "cloud-sync.syncNow": "立即同步",
  // 同步中按钮
  "cloud-sync.syncing": "同步中...",
  // 解绑云同步按钮（保留本机与云端数据）
  "cloud-sync.unbind": "断开云同步",
  // 确认解绑提示
  "cloud-sync.unbindConfirm": "仅断开本地与云端关联，本地和云端文件均会保留。确认断开？",
  // 删除云端副本按钮（仅所有者可见）
  "cloud-sync.deleteCloud": "删除云端副本",
  // 确认删除云端副本提示
  "cloud-sync.deleteCloudConfirm": "将永久删除云端空间副本（本机文件不受影响）。确认删除？",
  // 通用确认按钮
  "cloud-sync.confirm": "确认",
  // 通用取消按钮
  "cloud-sync.cancel": "取消",
  // 冲突列表区段标题，{count} 为冲突数量
  "cloud-sync.conflicts.title": "待处理的同步冲突（{count}）",
  // 冲突项保留云端版本按钮
  "cloud-sync.conflicts.keepRemote": "保留云端",
  // 冲突项保留本地副本按钮
  "cloud-sync.conflicts.keepLocal": "保留本地",
  // 冲突项打开冲突文件预览按钮
  "cloud-sync.conflicts.openFile": "查看副本",
  // 冲突解决成功提示
  "cloud-sync.conflicts.resolved": "冲突已解决",
  // 后台检测到新同步冲突时的 toast 提醒，{count} 为冲突数量
  "cloud-sync.conflicts.notice": "检测到 {count} 个文件同步冲突，请在「空间设置 → 云同步」中处理",
  // 超限跳过文件列表标题，{count} 为文件数量
  "cloud-sync.oversized.title": "已跳过超限文件（{count}）",
  // 云端空间已被删除时的暂停提示
  "cloud-sync.pausedDeleted.notice": "云端空间已被删除，同步已暂停；本机文件完整保留，可断开云同步或重新开启。",
  // 无权限访问云端空间时的暂停提示
  "cloud-sync.pausedForbidden.notice": "当前账号无权访问该云端空间，同步已暂停；本机文件不受影响。",
  // 开启云同步成功 toast
  "cloud-sync.toast.enabled": "已开启空间云同步",
  // 绑定云端空间成功 toast
  "cloud-sync.toast.bound": "已绑定云端空间并完成同步",
  // 断开云同步成功 toast
  "cloud-sync.toast.unbound": "已断开云同步",
  // 删除云端副本成功 toast
  "cloud-sync.toast.deleted": "已删除云端空间副本",
  // 手动同步完成 toast
  "cloud-sync.toast.synced": "同步完成",
  // 同步操作失败 toast，{message} 为错误详情
  "cloud-sync.toast.failed": "云同步操作失败：{message}",
  // 「从云端打开空间」弹窗标题
  "cloud-sync.picker.title": "从云端打开空间",
  // 列表加载中文案
  "cloud-sync.picker.loading": "正在加载云端空间...",
  // 账号下无云端空间时的空态提示
  "cloud-sync.picker.empty": "云端暂无已同步的空间。可在任意空间的「空间设置 → 云同步」中开启同步。",
  // 加载云端空间列表失败提示
  "cloud-sync.picker.loadFailed": "加载云端空间列表失败",
  // 重试加载按钮
  "cloud-sync.picker.retry": "重试",
  // 已在本机存在的云端空间打开按钮
  "cloud-sync.picker.open": "打开",
  // 拉取云端空间到本地按钮
  "cloud-sync.picker.pull": "拉取并打开",
  // 正在拉取按钮态
  "cloud-sync.picker.pulling": "拉取中...",
  // 已在本机同步标记
  "cloud-sync.picker.alreadyLocal": "已在本机",
  // 拉取云端空间失败提示，{message} 为错误详情
  "cloud-sync.picker.pullFailed": "拉取云端空间失败：{message}",
  // 云端空间元数据摘要，{files} 为文件数，{size} 为大小
  "cloud-sync.picker.meta": "{files} 个文件 · {size}",
} as const;
