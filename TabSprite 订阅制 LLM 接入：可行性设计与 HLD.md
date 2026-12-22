# TabSprite 订阅制 LLM 接入：可行性设计与 HLD

Dec 19, 2026 · @Toney

## 结论摘要

三条路线里只有 ChatGPT 一条现在就能做；Antigravity 条款上允许但工程量大，Claude 订阅按官方规则目前不能接。按 12-19 的决定：只集中做 ChatGPT，先在 macOS 上完成 Stage A+B+C，再移植 Windows/Linux；Antigravity 和 Claude 订阅都暂缓。

| 路线 | 结论 | 决定性依据 |
| --- | --- | --- |
| ChatGPT Go/Plus/Pro/Business（Sign in with ChatGPT） | 可行，建议立即做 POC | OpenAI 有面向开源、本地应用的官方文档；但令牌不得放在浏览器存储里，所以必须有本地宿主 |
| Google Antigravity（agy acp） | 有条件可行，暂缓 | 条款第 6 节明确允许通过 ACP 包装、或作为子智能体调用未修改的 agy；但禁止把它当作 TabSprite 自己循环的“裸模型代理” |
| Claude Pro/Max（Claude Code / Agent SDK） | 目前不可行，暂缓 | Agent SDK 官方文档：未经批准，第三方开发者不得在产品中提供 claude.ai 登录或订阅额度 |

仓库现状与蓝图基本一致。ws 漏洞已在 main 修复（提交 915b62a，ws 升到 8.23.1），卫生 PR 可以从路线图中划掉。蓝图里的多数 OAuth 参数在 OpenAI 文档中能对上，少数细节（工具命名空间、30 天刷新令牌以外的行为）需要在 POC 里实测。

架构上采纳蓝图的混合方案：扩展仍是控制与安全的唯一权威，可选的本地原生宿主只负责凭据、OAuth 回调和到 OpenAI 的受控传输，将来再负责监管 agy 子进程。不装宿主的用户，现有 API Key 和本地模型用法完全不受影响。从用户花费看，API Key 接 Gemini 3.5 Flash-Lite 应是默认推荐，订阅路线只是给已付费用户的可选项（见“成本与价值”一节）。

## 范围与核实方法

本文以你 2026-12-18 的蓝图为输入，做两件事：逐条核对它的关键事实，再给出可行性判断和 HLD。不含实现代码，也没有在仓库里建分支或提交。

- **仓库**：只读克隆 tabsprite/tabsprite main，HEAD 为 cbd66b1（2026-12-18 20:20 PT），比蓝图审计的 2fb5854 多 6 个提交（ws 修复和文档）。
- **官方来源**：OpenAI 的 Sign in with ChatGPT 开发者文档与帮助中心、Antigravity CLI 文档和附加条款、Claude Agent SDK 文档、Chrome 扩展文档、Microsoft Win32 文档。均在 2026-12-17 至 12-19 读取，链接见文末来源。
- **结论标记**：已核实 = 官方页面或仓库里能看到；有出入 = 官方或仓库与蓝图不同；未核实 = 只在蓝图或第三方文章里出现，须在 POC 中验证。

## 蓝图关键声明核实表

32 条关键声明里 23 条已核实，4 条有出入，5 条未核实。有出入的几条不改变方向，但会改变实现细节；未核实的全部列入 POC 必测项。

| 领域 | 蓝图声明 | 结论 | 实际情况与出处 |
| --- | --- | --- | --- |
| 仓库 | ws 高危漏洞（GHSA-37g9-w4hg-h9qr）需单独卫生 PR | 已核实 | 已修：提交 915b62a，锁文件为 ws@8.23.1。CVE 编号本身未在官方库核对 |
| 仓库 | 上游基线 09ffdf4，以 git subtree 导入，非 GitHub Fork | 已核实 | NOTICE 写明导入提交；d2c701e 为 subtree 合并 |
| 仓库 | extension/ 相对上游改动 78 文件，其中 src/telegram/ 新增 4,213 行 | 已核实 | HEAD 实测 78 文件 +5,308/−208；telegram 18 文件 +4,213 |
| 仓库 | src/browser-control/ 零修改 | 已核实 | 与导入提交 diff 为空 |
| 仓库 | src/llm、src/agent 禁止访问 chrome 全局 | 已核实 | eslint.config.js 的 no-restricted-globals 规则 |
| 仓库 | PromptBroker.answer() 存在双端并发竞态 | 有出入 | #close() 已保证只有先到的答案生效，不会重复 resolve；真正的缺口是另一端的 check() 可能在卡片关闭后再发一次 prompt\_open。同步“处理中”标记仍值得加 |
| 仓库 | connection.ts 的 1024 连通性探针需改 | 已核实 | 第 86 行 Test models 用 maxOutputTokens: 1024；SIWC 路线须省略该字段 |
| 仓库 | 模型不可用时会静默回退 | 已核实 | store/settings.ts 的 usableModel() 会退到默认模型，再退到第一个可用模型 |
| 仓库 | 内部存储标识（IndexedDB nanobrowser、na.telegram）不可改名 | 已核实 | store/db.ts 的 DB\_NAME、telegram/store.ts 的 TELEGRAM\_KEY |
| OpenAI | SIWC 面向开源、本地应用，公共客户端无密钥 | 已核实 | 开发者文档概览页；付费或远程托管应用需另填意向表 |
| OpenAI | 首次注册用 dynamic\_agent\_client + agent\_name\_hint，保存签发的 oaiapp\_ client\_id；重新授权省略 hint、带 id\_token\_hint | 已核实 | Registration and sign-in 页 |
| OpenAI | ext\_agent\_host\_id 用 RFC 9278 指纹 URN 或 urn:uuid | 未核实 | 文档只要求稳定、不透明、按主机持久化，未规定格式 |
| OpenAI | 回调只用 127.0.0.1、PKCE S256、resource 与 6 个作用域 | 已核实 | Registration and sign-in 页；只有端口可变 |
| OpenAI | 推理前必须确认已授予 chatgpt.tokens.use.direct | 已核实 | 同上 |
| OpenAI | 访问令牌 1 小时，刷新令牌 30 天且每次轮换 | 已核实 | Token reference 页 |
| OpenAI | 跨进程串行刷新；登出时吊销并提示未确认 | 已核实 | Accounts and sessions 页；吊销成功为空 200 |
| OpenAI | ID 令牌做 RS256/JWKS、aud === client\_id 校验；refresh\_token\_reused 单独处理 | 有出入 | 文档要求校验 ID 令牌但未列步骤；refresh\_token\_reused 与 invalid\_grant 同样处理：清令牌、用已存 client\_id 重新登录 |
| OpenAI | 令牌不得进入 Chrome 存储、UI、Telegram、日志 | 已核实 | 官方原文：令牌不得放在浏览器存储、日志、URL 中。这条决定了必须有本地宿主 |
| OpenAI | Free 不支持 | 已核实 | 帮助中心：Go、Plus、Pro、Business 可用 |
| OpenAI | /v1/models 过滤 visibility === list，展示 display\_name，请求发 slug | 已核实 | Models and inference 页 |
| OpenAI | Responses 须剔除的字段清单 | 有出入 | 官方清单更长，还包括 max\_tool\_calls、moderation、prompt、prompt\_cache\_retention、safety\_identifier、top\_logprobs、multi\_agent |
| OpenAI | store: false、stream: true、无状态重放、禁止 role: system | 已核实 | Preview limitations 页 |
| OpenAI | 函数工具必须包在 type: namespace 里 | 未核实 | 官方只说“放在 namespace 中或通过 additional\_tools 提供”，具体结构需实测 |
| OpenAI | 只认 response.completed；429/流中 response.failed 暂停；403 终止；503 退避 | 已核实 | Errors and recovery 页；另有 subscription\_sharing\_usage\_unavailable（503，退避重试） |
| OpenAI | 应用周上限设在 100% 以下可阻止消耗 Credits | 已核实 | 帮助中心原文：低于 100% 会阻止该应用使用 Credits |
| Chrome | 宿主到扩展 1 MiB 上限；本机字节序长度头；allowed\_origins 无通配符；stdout 纯净；Windows 须 O\_BINARY | 有出入 | 均已核实；但扩展到宿主上限是 64 MiB，不是蓝图暗示的同样 1 MiB |
| Chrome | connectNative 可让 Service Worker 保活（Chrome 105+） | 已核实 | 扩展 Service Worker 生命周期文档 |
| Chrome | nativeMessaging 可放进可选权限 | 未核实 | permissions 文档的“不可选”名单里没有它，但未见正面说明 |
| Windows | Credential Manager 单条上限 2,560 字节 | 已核实 | Win32 CREDENTIAL 结构文档：5×512 字节。Copilot #5591 未查 |
| Google | agy 的 Free 层、Google AI Pro 价格与 agy 行为细节（退出码 0、SQLite 持久化、192 KB 截断、AGY\_CLI\_DISABLE\_AUTO\_UPDATE、忽略白名单） | 未核实 | 计划页确认 Free 每周配额、Pro 每 5 小时刷新且有周上限、AI credits 默认需开启；价格与各项行为细节均未在官方页找到 |
| Google | 通过 stdio 驱动未修改的 agy 属于允许范围；不得提取 OAuth 令牌 | 已核实 | Antigravity 附加条款第 6 节。还有一条蓝图没写：不得把 agy 当作外部智能体循环的“裸模型代理” |
| Anthropic | 订阅接入存在条款风险；环境变量、#37512、2026-06-15 计费暂停等细节 | 未核实 | 条款风险已被官方坐实（见下文）；各项工程细节未核实，在暂缓期内也无需核实 |

## 可行性：ChatGPT 订阅（Sign in with ChatGPT）

可行，且是三条里唯一有完整官方开发者文档、明确面向开源本地应用的路线。TabSprite 是 Apache-2.0 开源、在用户本机运行，正好落在 OpenAI 说的“open-source and locally hosted apps”范围内，不需要申请。

**为什么必须有本地宿主。** OpenAI 要求访问、刷新和 ID 令牌放在受保护的本地运行时存储里，不得进浏览器存储、日志或 URL。Chrome 扩展的所有存储都属于浏览器存储，所以纯扩展方案不合规。令牌只能住在本地宿主进程里，扩展只拿到“已登录、账号名、可用模型”这类元数据。

**合规与产品约束**

- 登录按钮文案须为“Continue with ChatGPT”，并遵守 OpenAI 的 UI/UX 品牌指南。
- 可用计划为 Go、Plus、Pro、Business；Free 不能用订阅额度推理，界面要提前说明。
- 将来若做付费版或远程托管中继，就超出“开源本地”的范围，需要先填 OpenAI 的意向表。
- 这是预览项目，参数和限制可能变化，宿主要能独立于扩展升级。
- 用量算在用户的计划里；用户可在 ChatGPT 设置的 Usage 里给每个应用设周上限，低于 100% 时该应用不会动用 Credits。

**技术可行性要点**

- TabSprite 已用 @ai-sdk/openai 4.x，它能生成 Responses API 请求。因此推荐让扩展照常构造请求，由宿主做“受控传输”：只放行 /v1/models 和 /v1/responses，强制 store: false、stream: true，剥掉禁用字段，把 system 改成 instructions 或 developer，再加上 Bearer 令牌转发。AgentLoop 和 browser-control 都不用动。
- 消息大小不是问题：扩展发往宿主上限 64 MiB，足够带截图；宿主回传的是 SSE 小片段，远低于 1 MiB，大块响应才需要分片。
- OpenAI 在额度用尽时只会停止，不会自己切到别的计费方式；TabSprite 自己也不能切。

**POC 必须证明的事**

1. 用 TabSprite 名义完成动态注册、拿到 oaiapp\_ client\_id，并确认授予了 chatgpt.tokens.use.direct。
2. AI SDK 生成的工具定义在该路线上被接受（namespace 还是 additional\_tools），工具调用和多轮重放正常。
3. 截图等图片输入在所选模型上可用。
4. 429 与流中 response.failed 都能让运行立即暂停，且不重放已执行的浏览器写操作。
5. 刷新令牌并发与轮换在“扩展多次拉起宿主”的情况下不出现 refresh\_token\_reused。
6. Chrome 应用商店接受带 nativeMessaging 的版本，且该权限放在可选权限里时不触发升级停用。

## 可行性：Google Antigravity（agy acp）

有条件可行，但已决定暂缓（2026-12-19）。条款允许 TabSprite 通过 ACP 驱动用户自己安装、自己登录的 agy，但只能用“委派模式”：agy 自己跑推理循环，TabSprite 只把浏览器工具借给它。

**条款边界（Antigravity 附加条款第 6 节）**

- 允许：用第三方界面包装未修改的 agy（例如通过 Agent Client Protocol），或在另一个智能体里把它当作工具、子智能体调用；也允许无头 CLI 和通过 MCP、技能、钩子等扩展点配置。
- 禁止：在外部软件里使用 Antigravity 提供的凭据（如 OAuth 令牌）；把 agy 改造成外部智能体循环或推理后端的“裸模型代理”；在多个用户之间共享或转售个人额度。
- 违规后果：暂停 Antigravity 访问，可申诉，不影响整个 Google 账号。

“裸模型代理”这条是蓝图没写的关键点。它意味着不能把 agy 当作 TabSprite AgentLoop 背后的一个模型提供方（原生推理模式），只能走委派模式。这与蓝图的模式 B 一致，但应写进 ADR 作为硬约束。

**额度**：Free 和 Google AI Plus 每周刷新配额；Google AI Pro 每 5 小时刷新、另有周上限；Pro 和 Ultra 可以用 AI credits 超额，CLI 里由“Use AI Credits”设置控制。蓝图里的价格和 Free 的具体额度未在官方页找到。

**主要难点**

- 用户要先装 agy 并交互式登录一次，安装门槛比 ChatGPT 路线高，和“只装一个扩展”的初衷有张力。
- agy 运行的是自己的提示词与工具集。TabSprite 必须保证它只能碰到 TabSprite 暴露的浏览器工具，碰不到本机 Shell 和文件系统。官方 ACP 页没写 mcpServers 注入和权限请求的细节，只说“权限规则会决定哪些动作要问”。
- 结果语义：agy 说“完成”不等于 TabSprite 的验证债务已清零，网关必须自己判定完成状态。

**POC 必须证明的事**

1. session/new 能注入一个只指向 TabSprite 的 stdio MCP 服务，且不在 agy 本地落盘任何密钥。
2. 每个非 TabSprite 工具的权限请求都能被自动拒绝；TabSprite 工具的写操作能回到扩展的 PromptBroker 统一审批。
3. 取消、超时、断连时 agy 子进程和挂起的权限请求都能干净结束。
4. 一个必须被拒的动作被拒后，TabSprite 报告为“受阻”或“部分完成”，而不是“完成”。
5. Free 账号的配额用尽时能读到明确错误，并且不会走 AI credits。

## 可行性：Claude Pro/Max（Claude Code / Agent SDK）

目前不可行，保持“暂缓”：获得 Anthropic 书面批准之前不实现、不对外宣传支持 Claude 订阅。Agent SDK 官方文档写明：除非事先获批，Anthropic 不允许第三方开发者在其产品中提供 claude.ai 登录或订阅额度，包括基于 Agent SDK 构建的智能体，应改用 API Key 认证。

- 这条规则同样覆盖“调用用户自装的 claude CLI”的做法：产品让用户的订阅额度为 TabSprite 干活，本质上就是提供订阅额度。
- Agent SDK 受 Anthropic 商业条款约束；它驱动的 Claude Code 二进制不在 Apache-2.0 范围内，不能随安装包分发。
- 2026 年 11 月推出的 linked billing（beta）只适用于直接付费的 API 组织，明确不支持 Pro、Max 等订阅，所以也不是订阅接入的替代方案。
- 现成可用的路径：TabSprite 已支持 Anthropic API Key，Claude 用户继续用这条路即可。

蓝图在这一节列出的环境变量、#37512、isUsingOverage 和 2026-06-15 计费暂停等细节都没有核实。在拿到批准之前，它们不影响任何设计决定，所以本文不展开。若将来获批，再按批准范围补一份单独的可行性评估。

## 成本与价值：用户该选哪条路

对大多数用户，用 API Key 接 Gemini 3.5 Flash-Lite 比任何订阅路线都更省事、更便宜，应作为 TabSprite 的默认推荐。订阅路线只对已经在付费、想用更强模型的人有意义。TabSprite 欢迎页已经在推荐 Gemini 免费层（提交 e20c9b5），这条路不需要任何新开发。

**价格基线**（Google AI Studio 价格页，2026-12-19 读取）：Flash-Lite 付费标准档每百万 token 输入 $0.30、输出 $2.50（含思考）、缓存命中输入 $0.03，不分提示长度档位。免费层不收费，但没有上下文缓存，且内容会被用于改进 Google 的产品；付费层不会。

**单次任务成本（估算，未实测）**：一个约 15 步的网页任务按 20 万输入、8 千输出算，无缓存约 $0.08；若约七成输入命中缓存，约 $0.04。每月 100 个任务约 $4–$8。截图多的任务会更贵。应在 TabSprite 里跑几个真实任务记下 token 数，再更新这组数字。

| 路线 | 用户花费 | 安装与平台 | 模型与额度 | 适合谁 |
| --- | --- | --- | --- | --- |
| API Key · Flash-Lite 付费 | 按量，估算每月几美元 | 只装扩展，三平台都行；要在 Google 绑卡 | 轻量模型，多步任务稳定性未实测；独立计费 | 默认推荐，绝大多数用户 |
| API Key · Flash-Lite 免费层 | 免费 | 同上，不用绑卡 | 同上，另有速率限制；内容会被用于改进 Google 产品 | 试用、不操作敏感页面的人 |
| ChatGPT 计划（SIWC） | 含在已付的 Go/Plus/Pro/Business 里（Plus 约 $20/月，本次未核实） | 扩展 + 本地宿主，首期仅 macOS | 更强的 GPT 模型；与用户自己在 ChatGPT 的用量共享，可设应用周上限 | 已经在付 ChatGPT、想用强模型跑复杂任务的人 |
| Antigravity · Free | 免费 | 扩展 + 本地宿主 + 用户自装并登录 agy | 每周配额，Gemini Helium/Hydrogen；与用户自己的 Antigravity 用量共享 | 很少：本就在用 Antigravity、又不愿绑卡的人 |
| Antigravity · Google AI Pro | 含在已付的 Pro 里（价格本次未核实） | 同上 | 前沿 Gemini 和第三方模型，每 5 小时刷新加周上限；共享同上 | 已付 Google AI Pro 的重度用户 |

**还要考虑的三点**

- **模型能力**：多步浏览任务很吃模型的规划和工具调用能力。Flash-Lite 是轻量档，在 TabSprite 任务上和 GPT 或前沿 Gemini 差多少还没有实测。建议用同一组任务做一次对比再定宣传口径。
- **额度共享**：两条订阅路线都会吃掉用户自己在 ChatGPT 或 Antigravity 里的额度，用得多反而影响他们日常使用。API Key 的用量完全独立。
- **隐私**：TabSprite 会把网页内容和截图发给模型。Flash-Lite 免费层的数据会被用于改进产品，操作邮箱、银行等页面时应提醒用户改用付费层或本地模型。订阅路线的数据条款本次未逐条核对。

**Antigravity 还值不值得留在路线图上**

它是五条路里性价比最低的一条：开发量最大（8–15 天加网关重构），用户门槛最高（要装 agy），只能走委派模式，运行时 TabSprite 自己的规划、提示词和验证循环都用不上。而它的主要卖点“免费用 Gemini”，已经被 Gemini API 免费层和 Flash-Lite 覆盖了。论坛上还有不少 Pro 用户报告配额异常锁定数天（第三方报告，未核实）。

结论（2026-12-19）：Antigravity 支持暂缓，先集中做 ChatGPT。BrowserToolGateway 随之暂缓，它是将来接入任何外部智能体的前提，到时再启动。

## HLD：总体架构与组件

采用混合架构：扩展保留全部产品逻辑和审批，新增的本地宿主只做扩展做不了或不该做的三件事：保管令牌、接 OAuth 回调、带令牌访问 OpenAI；将来再加上监管 agy 子进程。

*Diagram: 令牌只留在本地宿主，审批只在扩展里 (混合架构 · 扩展 7 个组件、宿主 4 个组件、外部 3 个端点)*

+ Chrome 扩展（控制与安全权威）
  + 侧边栏 · Telegram 入口
  + RunManager · Journal
  + AgentLoop（原生推理）
  + NativeHostClient（新增）
  + BrowserToolGateway（Stage D）
  + browser-control（不改动）
  + PromptBroker（唯一审批点）
+ 本地原生宿主（可选）
  + 桥接协议 v1
  + SIWC 登录 · 凭据
  + 受控传输 · 整形
  + agy 监管 · MCP 中继
+ 外部
+ auth.openai.com
+ api.openai.com/v1
+ agy acp 子进程
+ 虚线 = 暂缓的 Stage D（Antigravity 委派模式）；着色框 = 令牌所在的唯一位置
+ 侧边栏 · Telegram 入口 → RunManager · Journal
+ RunManager · Journal → AgentLoop（原生推理）
+ AgentLoop（原生推理） → NativeHostClient（新增）
+ NativeHostClient（新增） → BrowserToolGateway（Stage D）
+ BrowserToolGateway（Stage D） → browser-control（不改动）
+ browser-control（不改动） → PromptBroker（唯一审批点）
+ AgentLoop（原生推理） → BrowserToolGateway（Stage D）
+ NativeHostClient（新增） ↔ 桥接协议 v1: stdio 帧
+ 桥接协议 v1 → SIWC 登录 · 凭据
+ 桥接协议 v1 → 受控传输 · 整形
+ 桥接协议 v1 → agy 监管 · MCP 中继
+ SIWC 登录 · 凭据 → auth.openai.com
+ 受控传输 · 整形 → api.openai.com/v1
+ agy 监管 · MCP 中继 → agy acp 子进程

ChatGPT 路线中，AgentLoop 的模型请求经 NativeHostClient 和宿主到达 api.openai.com，工具调用仍在扩展内走 browser-control 和 PromptBroker（左侧折线）。Antigravity 路线中，agy 的工具调用从宿主回到扩展，先过 BrowserToolGateway。

**新增与改动的组件**

- **NativeHostClient**（extension/src/extension/native-host/）：管理 connectNative 端口、握手、请求关联与取消；空闲时主动断开。只在用户启用订阅提供方后才加载。
- **ChatGPT 提供方**（src/llm）：基于 @ai-sdk/openai 的 Responses 模型，fetch 换成经宿主的传输。因 src/llm 禁用 chrome 全局，传输以接口形式从 src/extension 注入。
- **执行选择**（src/extension/execution/）：根据 BackendSelection 决定走 AgentLoop 还是委派会话。
- **BrowserToolGateway**（Stage D）：从 AgentLoop 抽出的共享工具检查层。
- **本地宿主**（packages/local-host）：桥接协议、SIWC 登录与凭据存储、受控传输、将来的 agy 监管与 MCP 中继。
- **共享协议包**（packages/bridge-protocol）：扩展与宿主共用的消息定义。
- **安装器**（installers/）：按平台注册宿主清单，allowed\_origins 只写精确的扩展 ID。

**保持不动**：browser-control、AgentLoop 的循环语义、Telegram 桥接、内部存储标识（nanobrowser、na.telegram 等）、LICENSE 与 NOTICE。配对用的 Cloudflare Worker 与本次改动无关。

## HLD：契约与数据流

每次运行在 RunManager 启动时冻结一个 BackendSelection，运行中不允许换账号、换后端或换计费方式。契约分两层：扩展内的运行契约，和扩展与宿主之间的桥接协议。

**运行契约（扩展内）**

| 维度 | 取值 | 谁读它 |
| --- | --- | --- |
| AuthMode | api\_key · local · chatgpt\_plan · vendor\_managed | 设置页、models.ts 决定要不要宿主 |
| ExecutionMode | native\_turns · delegated\_session | RunManager 选择由 AgentLoop 还是委派会话驱动运行 |
| BillingMode | local · plan · metered · unknown | 输入框状态栏、仅订阅模式判断 |
| BackendSelection | 上面三项 + 提供方 ID + 模型 slug + 账号标签（不含令牌） | 运行开始时冻结，写进 Journal |

现有提供方的映射：API Key 类为 api\_key + native\_turns + metered；Ollama、LM Studio、oMLX 为 local + native\_turns + local；ChatGPT 为 chatgpt\_plan + native\_turns + plan；Antigravity 为 vendor\_managed + delegated\_session + plan（若用户开了 AI credits 则为 unknown）。

**桥接协议（packages/bridge-protocol）**

- 帧：Chrome Native Messaging 标准帧，消息体用 Zod 校验。首包是版本握手，双方交换协议版本、宿主版本、能力清单。
- 消息类型：request / stream-chunk / stream-end / error / cancel，全部带 requestId 关联。大于 768 KiB 的宿主回传按序分片重组。
- 能力：auth.status、auth.signIn、auth.signOut、models.list、responses.stream；将来加 agent.session、agent.permission、tool.invoke。
- 任何消息都不带令牌。宿主对 responses.stream 的请求体做白名单整形后再转发，目标地址写死为 api.openai.com 的两个端点，不接受扩展传入的 URL，避免宿主变成通用代理。

**数据流 A：ChatGPT 登录**

1. 用户在设置页打开 ChatGPT 计划，扩展申请 nativeMessaging 可选权限并检测宿主。
2. 用户点“Continue with ChatGPT”，扩展发 auth.signIn。
3. 宿主在 127.0.0.1 临时监听，生成 PKCE、state、nonce，把授权 URL 交给扩展打开新标签页。
4. 用户在 OpenAI 页面同意；回调到宿主，宿主换令牌、校验 ID 令牌和作用域，写入凭据存储，关闭监听。
5. 宿主只回传账号标签与“可推理”状态，扩展接着调 models.list 填充模型选择器。

**数据流 B：一轮原生推理（ChatGPT）**

1. AgentLoop 通过 src/llm 请求模型；ChatGPT 提供方的 fetch 被替换为 NativeHostClient，请求体走桥接协议。
2. 宿主整形请求、必要时先加锁刷新令牌，再转发到 /v1/responses。
3. SSE 事件原样分块回传，扩展侧的 AI SDK 照常解析。
4. 只有收到 response.completed 才算成功；额度类错误由宿主映射成统一的 BillingStop 错误，RunManager 暂停运行。

**数据流 C：委派会话（Antigravity，Stage D）**

1. RunManager 为本次运行签发 Task Capability Lease（runId、可用标签页、可用来源、工具白名单、过期时间）。
2. 宿主拉起 agy acp，在 session/new 里只注入自己的 stdio MCP 中继。
3. agy 的工具调用经 MCP 中继 → 桥接协议 → BrowserToolGateway，网关按租约校验后调 browser-control，写操作经 PromptBroker 审批。
4. agy 对非 TabSprite 工具的权限请求由宿主直接拒绝；会话结束时网关根据自己的验证债务判定完成、受阻或部分完成。

## HLD：安全与审批模型

所有触及浏览器的动作只有一个审批点：扩展内的 PromptBroker。无论动作来自 TabSprite 自己的 AgentLoop、未来的委派智能体，还是手机上的 Telegram，都走同一套卡片。

**信任边界**

- 扩展：产品状态、审批、浏览器控制的唯一权威。不持有任何订阅令牌。
- 本地宿主：持有令牌，但只能访问固定的 OpenAI 端点和自己拉起的子进程；不暴露常驻端口，只接受 allowed\_origins 里指定扩展 ID 的连接。
- 外部智能体（agy）：视为不可信，只能通过租约范围内的工具请求动作。
- 网页内容和 Telegram 消息：视为数据，不作为指令提升权限。

**BrowserToolGateway（暂缓，接入外部智能体前的前提）**

委派智能体不经过 AgentLoop，所以 AgentLoop 里现有的保护会失效：工具白名单、输出上限、写前意图、交接、验证债务。网关把这些从 AgentLoop 里抽成共享层，让两种执行模式用同一套检查。

- 每次调用必须携带有效的 Task Capability Lease，超时、越界的标签页或来源一律拒绝。
- 永久不对外暴露 eval、devtools、原始 CDP、Shell 和宿主文件系统。
- Stage B 不需要网关：ChatGPT 走 native\_turns，完全复用 AgentLoop 现有保护。

**PromptBroker 加固**

仓库里的 #close() 已保证先到的答案生效、后到的无效。还需修一个小缺口：侧边栏和 Telegram 同时作答时，另一端的 check() 可能在卡片已关闭后重新发出 prompt\_open。做法是在 answer() 开头同步标记“处理中”，并在 check() 返回后再确认卡片仍在。中断、超时、断连一律按拒绝处理。

**Telegram 红线（保持现状）**

- 只对已配对的本人生效，远程任务锁定 ask 模式。
- 手机端只能批准提交、删除、上传三类写操作（render.ts 的 WRITE\_TITLES），支付、密码、验证码、交接一律留到电脑上。
- 新增：订阅登录、登出、开启超额等任何账号类操作都不提供 Telegram 入口。委派智能体的 Telegram 入口在侧边栏审批、过期处理、取消对齐后才开。

## HLD：仅订阅模式与计费防护

订阅类提供方默认开启 subscriptionOnly：额度用尽就停下来让用户选，绝不自己换到按量付费的路。

**要改的现有行为**

- usableModel() 当前会在会话模型失效时退到默认模型或第一个可用模型。对 BillingMode 为 plan 的会话，这种退让要变成显式提示，由用户确认后才换。
- Test models 的 1024 输出上限只对旧提供方保留；ChatGPT 路线的连通性检测改为调 models.list 加一次极短的流式请求，不带 max\_output\_tokens。

**运行时规则**

- 宿主启动子进程时清除 OPENAI\_API\_KEY、GEMINI\_API\_KEY、ANTHROPIC\_API\_KEY 等按量密钥，避免外部工具悄悄改走 API 计费。
- 额度类错误（ChatGPT 的 429 与流中 response.failed、Antigravity 的配额错误）统一映射为 BillingStop：立即暂停运行，不重试已发生的浏览器写操作，只给两个选项：换本地模型继续，或稍后再试。
- 403 subscription\_sharing\_user\_not\_eligible 是终态：说明原因，不重试、不重新走 OAuth。503 有限次退避重试。
- 首次使用时展示一次说明：在 ChatGPT 设置的 Usage 里把 TabSprite 的周上限设在 100% 以下，就不会动用 Credits。TabSprite 不替用户改任何账号或 CLI 配置。
- 对 Antigravity：只读检查本地配置里的“Use AI Credits”；若已开启或无法判断，BillingMode 记为 unknown，并在运行前提示。

**验收测试**

1. 仅订阅模式：分别模拟 429 和流中 response.failed，确认立即暂停、零按量回退、零重复写操作；确认环境中的 OPENAI\_API\_KEY 不被使用。
2. 委派结果（Stage D）：一个必须被拒的动作被拒后，即使 agy 以成功结束，TabSprite 也报告为受阻或部分完成。

## HLD：平台策略与分阶段计划

macOS Apple Silicon 先行：先在 macOS 上把 ChatGPT 做完，再移植 Windows/Linux。桥接协议、分片和凭据存储接口从第一天按可移植设计。

**平台差异**

| 平台 | 宿主注册 | 凭据存储 | 主要坑 |
| --- | --- | --- | --- |
| macOS Apple Silicon | \~/Library/Application Support/Google/Chrome/NativeMessagingHosts/ | Keychain，或原子写入的 0600 文件 | Chrome 从图形界面启动时 PATH 很短，可执行文件必须写绝对路径（蓝图说法，待实测） |
| Windows 64 位 | HKCU 注册表键指向清单文件 | DPAPI 加密文件；Credential Manager 单条上限 2,560 字节，只适合放密钥 | 宿主须用 O\_BINARY，否则 \\n 会变 \\r\\n 打坏帧 |
| Linux x64/ARM64 | \~/.config/google-chrome/NativeMessagingHosts/ | Secret Service；无头环境退到 0600 文件 | Snap/Flatpak 版 Chrome 的沙箱兼容性需单独说明 |

**分阶段计划**（工期沿用蓝图估算，未重新评估）

1. **Stage A 基线与 ADR（1–2 天）**：记录 cbd66b1 的构建与测试基线；写 ADR（混合架构、Antigravity 与 Claude 订阅暂缓及其条款边界）；定下运行契约和桥接协议 v1。门禁：基线可复现。
2. **Stage B ChatGPT POC（3–7 天）**：macOS 宿主 + 登录 + 受控传输 + 提供方接入。门禁：第 4 节的 6 个 POC 项通过。
3. **Stage C ChatGPT macOS Beta（5–10 天）**：安装与升级体验、设置页、仅订阅验收、既有提供方和 Telegram 回归、Chrome 应用商店审核。门禁：全回归通过且商店上架。
4. **Stage F Windows/Linux（6–12 天）**：移植 ChatGPT 路线的宿主、安装器和凭据存储。门禁：各平台安装、升级、取消、休眠、凭据矩阵通过。

**暂缓、不排期**：Stage D（BrowserToolGateway + Antigravity，原估 8–15 天）和 Stage E（Claude）。重启任一项时，先做网关，再接具体的外部智能体。

ws 卫生 PR 已在仓库完成，从计划中移除。Stage E（Claude）保持暂缓，不排期，获批后再评估。

## 开放风险与待定问题

最大的风险不在技术，而在安装门槛：本地宿主让 TabSprite 从“只装一个扩展”变成“扩展 + 一个安装包”。

**风险**

- **安装门槛**：宿主要单独安装、签名、公证（macOS）和升级。只对想用 ChatGPT 订阅的用户出现，其他人不受影响。
- **预览项目变动**：SIWC 仍在预览，端点、字段或资格规则可能变；宿主的整形规则要能单独发版。
- **商店审核**：nativeMessaging 会带来新的权限提示；即使放在可选权限里，也要确认审核和升级路径。
- **宿主本身的攻击面**：它持有长期刷新令牌。缓解靠固定端点、精确 allowed\_origins、不常驻端口、日志脱敏。
- **Antigravity 条款边界**：委派模式合规的前提是 TabSprite 不把 agy 当模型用。任何“让 agy 只返回文本、由 TabSprite 循环决定下一步”的捷径都可能触线。
- **用量不可见**：ChatGPT 的 429 不带重置时间，用户可能不知道何时能继续；界面只能指向 ChatGPT 的 Usage 页。

**已定事项（2026-12-19）**

- **Claude 订阅**：已定，保持暂缓。
- **平台顺序**：已定，先在 macOS 上做完 ChatGPT，再移植 Windows/Linux。
- **Antigravity**：已定，暂缓，先集中做 ChatGPT；BrowserToolGateway 随之暂缓。
- **宿主怎么打包**：已定，用 Node 24 打成单个可执行文件，扩展和宿主共用一份 TypeScript/Zod 契约。下表是做决定时的对比，留作记录。

| 方案 | 好处 | 代价 |
| --- | --- | --- |
| Node 24 打成单个可执行文件 | 和扩展同是 TypeScript，直接共用 packages/bridge-protocol 的 Zod 定义；开发最快，适合 Stage B POC | 内含 Node 运行时，安装包大（估计几十 MB）；每次 connectNative 都要拉起一次运行时；macOS 签名公证、调 Keychain 需要额外处理 |
| 原生二进制（如 Go 或 Rust） | 体积小（估计几 MB）、启动快；直接调 Keychain、DPAPI、Secret Service；三平台交叉编译容易，对 Stage F 有利 | 协议要用第二种语言再实现一遍（或从同一份 schema 生成）；维护两种语言 |

POC 和 Beta 都用 Node 打包。等宿主稳定后，若安装包大小或启动速度的实测结果成了问题，再考虑换成原生。表中体积数字是估计，未实测。

## 来源

- [Sign in with ChatGPT：开源与本地应用概览](https://developers.openai.com/siwc/token-sharing-open-source)
- [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)
- [Errors and recovery](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)
- [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [OpenAI 帮助中心：在其他应用中使用 ChatGPT 计划](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)
- [Antigravity CLI：ACP server（agy acp）](https://antigravity.google/docs/cli/acp/)
- [Antigravity 附加条款](https://antigravity.google/terms)
- [Antigravity 计划与额度](https://antigravity.google/docs/plans?hl=ja)
- [Claude Agent SDK 概览](https://code.claude.com/docs/en/agent-sdk/overview)
- [Claude 帮助中心：Linked billing](https://support.claude.com/en/articles/18467148)
- [Chrome：Native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
- [Chrome：扩展 Service Worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- [Chrome：chrome.permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions)
- [Microsoft：CREDENTIALA 结构](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentiala)
- [TabSprite 仓库](https://github.com/tabsprite/tabsprite)（main，cbd66b1）
- [Gemini API 价格（Google AI Studio）](https://aistudio.google.com/docs/pricing?hl=hu)
