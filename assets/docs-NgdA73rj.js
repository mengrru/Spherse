import{D as r}from"./index-XwhtMS7C.js";const p=`# Access Spherse from your phone with Tailscale

Tailscale puts your computer and phone on the same private network (a tailnet). With it, you can securely reach the Spherse instance on your computer from your phone on any network — no public IP needed, and nothing is exposed to the internet. All you need is a free Tailscale account.

## 1. Install Tailscale on your computer

Download and install the [Tailscale client](https://tailscale.com/download), then sign in to your account. Once signed in, this computer joins your tailnet.

## 2. Serve the Spherse port on your tailnet

In the Spherse desktop app, open Settings → Mobile, switch Connection mode to Custom domain (if you previously enabled the quick tunnel, turn it off first), note the port from the Local service URL, then run this in a terminal:

\`\`\`sh
tailscale serve --bg 53972
\`\`\`

Spherse listens on port 53972 by default; if the Local service URL shows a different port, replace it with yours. The command prints a \`https://<machine>.<tailnet>.ts.net\` URL that only devices in your tailnet can reach.

On macOS, if the command is not found, use the full path instead: \`/Applications/Tailscale.app/Contents/MacOS/Tailscale\`

## 3. Enter the domain in Spherse

Back in Settings → Mobile in Spherse, paste the ts.net URL into Public domain and save. The QR code appears immediately.

## 4. Connect your phone to Tailscale

Install the Tailscale app (App Store / Google Play) on your phone, sign in with the same account, and turn on the connection.

## 5. Scan and connect

Scan the QR code on the Spherse settings page with your phone. Once it opens in the browser, you're connected — your Spherse is now reachable from your phone anywhere.

## Manage and troubleshoot

- \`tailscale serve status\`: list the served URL and running status
- \`tailscale serve reset\`: stop serving and clear all serve config on this machine; your phone will no longer reach Spherse
- If the first run asks you to enable HTTPS certificates, follow the link in the command output and enable it once in the Tailscale admin console

See the [official Tailscale Serve docs](https://tailscale.com/kb/1242/tailscale-serve) for more.
`,h=`# 用 Tailscale 从手机访问 Spherse

Tailscale 会把你的电脑和手机组成一个私有网络（tailnet）。借助它，你可以在任何网络下用手机安全地访问电脑上的 Spherse——无需公网 IP，也不会把服务暴露到互联网。整个过程只需要一个免费的 Tailscale 账号。

## 1. 在电脑上安装 Tailscale

下载并安装 [Tailscale 客户端](https://tailscale.com/download)，启动后登录你的账号。登录成功后，这台电脑就加入了你的 tailnet。

## 2. 把 Spherse 端口发布到 tailnet

在 Spherse 桌面端打开 设置 → 移动端，将「连接方式」切换为「自有域名」（若此前启用过快速隧道，请先关闭其开关），记下「本地服务 URL」中的端口号，然后在电脑终端执行：

\`\`\`sh
tailscale serve --bg 53972
\`\`\`

Spherse 默认使用 53972 端口；若「本地服务 URL」显示的端口不同，请替换为你的实际端口。命令会输出一个 \`https://<机器名>.<tailnet>.ts.net\` 地址，只有你 tailnet 中的设备可以访问它。

macOS 下如提示找不到命令，请改用完整路径执行：\`/Applications/Tailscale.app/Contents/MacOS/Tailscale\`

## 3. 在 Spherse 中填写域名

回到 Spherse 的 设置 → 移动端，把上一步得到的 ts.net 地址填入「公网域名」并保存，二维码会立即显示。

## 4. 在手机上连接 Tailscale

在手机上安装 Tailscale App（App Store / Google Play），登录同一个账号，然后开启连接。

## 5. 扫码访问

用手机扫描 Spherse 设置页中的二维码，浏览器打开后即完成连接。之后随时在手机上访问你的 Spherse。

## 管理与排错

- \`tailscale serve status\`：查看已发布的地址与运行状态
- \`tailscale serve reset\`：停止发布并清除本机全部 serve 配置，手机将无法继续访问
- 若首次执行时提示需要启用 HTTPS 证书，跟随命令输出中的指引在 Tailscale 管理台开启一次即可

更多用法参考 [Tailscale Serve 官方文档](https://tailscale.com/kb/1242/tailscale-serve)。
`,u=`# 用 Tailscale 從手機存取 Spherse

Tailscale 會把你的電腦和手機組成一個私有網路（tailnet）。藉助它，你可以在任何網路下用手機安全地存取電腦上的 Spherse——無需公網 IP，也不會把服務暴露到網際網路。整個過程只需要一個免費的 Tailscale 帳號。

## 1. 在電腦上安裝 Tailscale

下載並安裝 [Tailscale 用戶端](https://tailscale.com/download)，啟動後登入你的帳號。登入成功後，這台電腦就加入了你的 tailnet。

## 2. 把 Spherse 連接埠發佈到 tailnet

在 Spherse 桌面端開啟 設定 → 行動裝置，將「連線方式」切換為「自有網域」（若此前啟用過快速通道，請先關閉其開關），記下「本地服務 URL」中的連接埠號，然後在電腦終端機執行：

\`\`\`sh
tailscale serve --bg 53972
\`\`\`

Spherse 預設使用 53972 連接埠；若「本地服務 URL」顯示的連接埠不同，請替換為你的實際連接埠。命令會輸出一個 \`https://<機器名>.<tailnet>.ts.net\` 位址，只有你 tailnet 中的裝置可以存取它。

macOS 下如提示找不到命令，請改用完整路徑執行：\`/Applications/Tailscale.app/Contents/MacOS/Tailscale\`

## 3. 在 Spherse 中填寫網域

回到 Spherse 的 設定 → 行動裝置，把上一步得到的 ts.net 位址填入「公用網域」並儲存，QR Code 會立即顯示。

## 4. 在手機上連線 Tailscale

在手機上安裝 Tailscale App（App Store / Google Play），登入同一個帳號，然後開啟連線。

## 5. 掃碼存取

用手機掃描 Spherse 設定頁中的 QR Code，瀏覽器開啟後即完成連線。之後隨時在手機上存取你的 Spherse。

## 管理與疑難排解

- \`tailscale serve status\`：查看已發佈的位址與運行狀態
- \`tailscale serve reset\`：停止發佈並清除本機全部 serve 設定，手機將無法繼續存取
- 若首次執行時提示需要啟用 HTTPS 憑證，跟隨命令輸出中的指引在 Tailscale 管理後台開啟一次即可

更多用法參考 [Tailscale Serve 官方文件](https://tailscale.com/kb/1242/tailscale-serve)。
`,d=/^(?<id>[a-z0-9-]+)\.(?<locale>zh-CN|zh-TW|en)\.md$/,S=Object.assign({"../content/docs/tailscale.en.md":p,"../content/docs/tailscale.zh-CN.md":h,"../content/docs/tailscale.zh-TW.md":u});function m(){const e={};for(const[n,t]of Object.entries(S)){const a=d.exec(n.split("/").pop()??"");if(!(a!=null&&a.groups))continue;const{id:s,locale:l}=a.groups;e[s]={...e[s],[l]:t}}return e}const c=m();function y(){return Object.keys(c).sort()}function g(e,n){const t=c[e];return t?t[n]??t[r]??null:null}function v(e){var t;const n=/^#\s+(.+)$/m.exec(e);return((t=n==null?void 0:n[1])==null?void 0:t.trim())??""}function T(e){return e.replace(/!\[[^\]]*\]\([^)]*\)/g,"").replace(/\[([^\]]+)\]\([^)]*\)/g,"$1").replace(/`+/g,"").replace(/(\*\*|__|\*|_)/g,"")}function b(e,n=120){const t=e.split(/\n\s*\n/).map(o=>o.trim()).find(o=>!o.startsWith("#")&&!o.startsWith("```")&&o.length>0);if(!t)return"";const a=T(t.split(`
`).join(" ")).replace(/\s+/g," ").trim(),s=Array.from(a);if(s.length<=n)return a;const l=s.slice(0,n).join(""),i=l.lastIndexOf(" ");return`${(i>n*.6?l.slice(0,i):l).trimEnd()}…`}export{b as a,v as b,y as d,g};
