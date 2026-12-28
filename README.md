# YouTube 中文字幕 (Shadowrocket / iPad 精简重写版)

专为 **iPad + Shadowrocket** 编写的零依赖、轻量级 YouTube 视频中文字幕模块：

- **纯 JS / JSC 兼容**：不依赖 `URL`、`URLSearchParams`、`TextEncoder`、`TextDecoder`、`fetch`、`crypto` 或 `BigInt`，可直接运行在 Shadowrocket 的 JavaScriptCore (JSC) 引擎中。
- **开箱即用**：打开带字幕的视频后，自动将非中文字幕翻译为**简体中文**（`zh-Hans`），同时将「中文（简体）」「中文（繁体）」置顶在播放器的「自动翻译」列表中。
- **可选双语字幕**：可在 Shadowrocket 模块的 **编辑参数** 中一键切换纯中文或中英双语，无需 BoxJs、无需 Universal、无需在线面板。
- **低内存占用**：不解密 `*.googlevideo.com` 视频流，不拦截 YouTube Music `browse` 接口。
- **支持双端**：同时适配 **iPad YouTube App**（Protobuf 二进制协议）与 **Safari 网页版**（JSON 协议）。

---

## 文件结构

```text
youtube-zh-subs-shadowrocket/
├── YouTube.ZhSubs.sgmodule           # Shadowrocket 模块配置
├── scripts/
│   ├── youtube-subs-request.js       # 请求改写（AutoCC、自动注入 tlang=zh-Hans、Cookie 补全）
│   ├── youtube-subs-response.js      # 响应改写（解锁自动翻译、置顶中文字典）
│   └── youtube-subs-composite.js     # 双语合成（仅 DualSub=true 时触发）
├── tests/
│   └── run.test.mjs                  # 严格 JSC 沙箱自动化测试
└── README.md
```

---

## 安装步骤（iPad + Shadowrocket）

### 第一步：开启 HTTPS 解密（MitM）并信任证书

1. 打开 Shadowrocket → **配置** → 点击当前配置右侧的 **`ⓘ`** → **HTTPS 解密**。
2. 打开 **HTTPS 解密** 开关。
3. 点击 **生成新的 CA 证书** → **安装证书**。
4. 打开 iPadOS **设置** → **已下载描述文件** → 安装 Shadowrocket 证书。
5. 打开 iPadOS **设置** → **通用** → **关于本机** → **证书信任设置** → 打开 Shadowrocket CA 证书的**完全信任**开关。

### 第二步：托管脚本并安装模块

#### 方式一：托管到 GitHub（推荐，方便更新）

1. 将本目录（`YouTube.ZhSubs.sgmodule` 和 `scripts/`）上传到你的 GitHub 仓库（公开仓库或使用 Raw 链接）。
2. 编辑 `YouTube.ZhSubs.sgmodule`，把 `<YOUR_GITHUB_USER>/<YOUR_REPO>` 替换为你的真实用户名和仓库名。
3. 复制 `YouTube.ZhSubs.sgmodule` 的 `raw.githubusercontent.com` 链接。
4. 在 Shadowrocket 中打开 **配置** → **模块** → 右上角 **`+`** → 粘贴链接下载并**启用**。

#### 方式二：通过 iPad「文件」App 本地导入

1. 将 `scripts/` 下的 3 个 `.js` 文件放入 iPad 的 **Shadowrocket** 本地脚本目录（或通过 Shadowrocket「配置 → 本地文件 / 脚本」导入）。
2. 将 `YouTube.ZhSubs.sgmodule` 中的 `script-path` 改为对应的本地脚本文件名（例如 `youtube-subs-request.js`）。
3. 用「文件」App 将修改后的 `YouTube.ZhSubs.sgmodule` 分享到 Shadowrocket 并启用。

> [!TIP]
> 如果你只使用默认参数，修改完成后建议彻底划掉并重新打开一次 YouTube App，让新连接走 TCP/HTTPS。

---

## 参数说明（Shadowrocket 模块 → 编辑参数）

| 参数名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `TargetLang` | `zh-Hans` | 目标翻译语言：`zh-Hans`（简体中文）、`zh-Hant`（繁体中文） |
| `AutoTranslate` | `true` | 是否自动将非中文字幕翻译为目标语言 |
| `AutoCC` | `true` | 是否默认开启字幕 |
| `DualSub` | `false` | `false` 仅显示中文（最稳最省内存）；`true` 显示中英双语字幕 |
| `Position` | `Reverse` | 仅双语模式生效：`Reverse` 中文在上原文在下；`Forward` 原文在上中文在下 |
| `LogLevel` | `WARN` | 日志等级：`OFF` / `ERROR` / `WARN` / `INFO` / `DEBUG` |

> 如果你的 Shadowrocket 版本不支持 `{{{...}}}` 参数替换，脚本会自动忽略未替换的占位符并使用默认值；你也可以直接修改模块里的 `argument=` 行。

---

## 常见问题排查

1. **打开视频还是英文/没有中文字幕**
   - 确认该视频本身有原语言字幕（或自动生成字幕 ASR）；无任何字幕轨的视频无法翻译。
   - 确认 Shadowrocket 首页已开启 VPN 连接，且 **HTTPS 解密** 开关与系统**证书信任设置**均已开启。
   - 彻底关闭 YouTube App 后重新打开（确保 QUIC UDP 443 已被规则拦截并回退到 TCP）。
2. **如果同时开了其他 YouTube 去广告模块**
   - 去广告模块和本模块都会修改 `youtubei/v1/player` 响应，Shadowrocket 对同一 URL 多脚本串联修改有时会互相覆盖。可先临时关闭去广告模块确认是否冲突。
3. **怎么看脚本日志**
   - 把模块参数 `LogLevel` 改为 `INFO` 或 `DEBUG`。
   - 在 Shadowrocket → **配置 / 日志 / 脚本日志**（或代理日志）中搜索 `[YTZhSubs`。
4. **为什么不直接用原版 `DualSubs`？**
   - 原版在 Surge/Loon 下依赖 `engine=webview`、`new URL()`、`TextEncoder`、`TextDecoder`、`[Map Local]` 以及庞大的 Universal 依赖包，在 Shadowrocket 的 JSC 环境中容易报错或内存过高。本版去除了所有这些依赖，仅保留 iPad 看视频所需的纯中文字幕与可选双语能力。
5. **想用中文但遇到 `tlang` 翻译请求返回空/失败**
   - 本脚本会自动向 `https://www.youtube.com/sw.js` 获取并缓存桌面端浏览器 Cookie 注入到字幕请求中（与 DualSubs v1.6.1 一致）。请确保 Shadowrocket 的代理节点可以正常访问 `www.youtube.com`。

---

## 本地运行自动化测试

需要 Node.js 18+（无任何 npm 依赖）：

```bash
node --test tests/run.test.mjs
```

---

## 致谢与许可

- 参考了开源项目 [DualSubs/YouTube](https://github.com/DualSubs/YouTube) 与 [DualSubs/Universal](https://github.com/DualSubs/Universal) 的协议字段结构与 `BrowserHeaders` 思路（Apache-2.0）。
- 本项目为面向 Shadowrocket 的独立轻量重写实现。
