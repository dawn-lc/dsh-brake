# dsh-manual-brake

[![npm](https://img.shields.io/npm/v/dsh-manual-brake.svg)](https://www.npmjs.com/package/dsh-manual-brake)
[![CI](https://github.com/dawn-lc/dsh-manual-brake/actions/workflows/ci.yml/badge.svg)](https://github.com/dawn-lc/dsh-manual-brake/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

DeepSeek Harness（DSH）的手动刹车插件：在输入框上方的控制条里结束**单个**运行中的工具调用，不取消整个智能体回合；也可以结束长时间没有输出的主模型请求并通知智能体重试。

工具执行期间，当前会话的输入框正上方会出现 **运行中的工具调用** 卡片。每个调用独占一行，带 **查看代码** 与 **结束** 两个按钮：

- **查看代码**：按需读取该调用当前的代码/命令，展示在只读面板中；非代码工具显示完整入参 JSON。面板展开期间还会刷新 **运行输出**。
- **结束**：只取消所点的调用，要求其进程停止，并明确通知智能体这次调用是用户手动结束的。
- **无响应的模型请求**：主模型请求连续 10 秒没有新的流输出时，停靠条会出现 **模型请求** 行，显示 provider/model、已静默秒数与 **结束并重试** 按钮。点击后取消当前智能体回合，并排队一条可见的后续用户消息，通知智能体基于现有对话历史重试。
- Client **完全无 DOM 锚定**：只使用受支持的 `conversation.input.dock` 槽位和带鉴权的 Fetch 路由，不查询/测量/定位任何 DOM。

[English README](README.md)

## 安装

### 从 npm 安装（推荐）

在 DSH 的插件管理中选择 **添加插件**，安装 npm 包 [`dsh-manual-brake`](https://www.npmjs.com/package/dsh-manual-brake)。本 bundle 面向 DSH `^0.3.0-rc.2`（已在 `0.3.0-rc.2` 验证，并在 `0.3.0-rc.3` 加载运行），是零运行时 npm 依赖的 ESM 包。

如果手动维护 DSH profile，本包就是标准 DSH bundle：把 `dsh-manual-brake` 加入 profile 的 bundle 列表即可（插件管理会自动完成依赖安装和该步骤）。

### 本地源码开发

```text
git clone https://github.com/dawn-lc/dsh-manual-brake.git
```

在 **插件 → 添加插件** 选择仓库目录。修改源码后重新加载 `manual-brake` 行（例如用 `plugin_manager set_plugin` 作用于 `include:manual-brake`）；Client 改动通过 Client HMR 到达已打开的页面。

### 环境要求

- DeepSeek Harness `^0.3.0-rc.2`（`engines.dsh`）。
- 标准 Client 槽位 `conversation.input.dock`（由 `@deepseek-ai/dsh-client-ui-conversation` 提供）、Locale 服务，以及 Host 的 `tools` 与 `connection.fetch` 服务。

运行时不安装任何额外 npm 包。

## 使用

1. 在 **插件** 页面确认 **工具调用与模型请求手动刹车** 已启用。
2. 发起工具调用。当前会话的 **运行中的工具调用** 卡片会出现在输入框正上方。每行显示工具名、参数摘要、完整调用 ID；PTC 子调用还有 **子调用** 标签。每行占满控制条宽度，摘要弹性占用剩余空间，只有宽度真正不足时才省略。
3. 点击 **查看代码**：
   - **调用代码 / 入参**：代码/命令类工具显示其 `command` / `code` / `script`，其他工具显示格式化 JSON；
   - **运行输出**：内置 Job 型 shell 工具的输出实时显示，展开期间约每 0.7 秒刷新；
   - 点击 **收起代码** 折叠面板。
4. 点击 **结束**：按钮先变成 **正在结束…**，调用静止后该行消失，普通对话记录中显示手动结束失败；智能体同时收到失败工具结果和显式上下文通知。

并行调用与 PTC 嵌套子调用各自拥有独立行与按钮。准备中、等待审批、已完成及历史调用不会列出。若调用在轮询与点击之间刚好结束，控制条会显示内联的“已不在运行”提示，不会重试。

5. 当一个**主**模型请求连续 10 秒没有新的流输出时，停靠条显示 **无响应的模型请求**，包含 provider/model、已静默秒数与 **结束并重试** 按钮。点击后结束当前智能体回合（同时中止进行中的模型请求），并排队一条可见的后续用户消息，通知智能体基于现有对话历史重试。被取消的回合静止后，重试会作为下一个回合开始。

仍在流式生成参数的准备中工具调用从未进入 `tools/execute`，所以没有逐调用 **结束** 按钮。如果它的模型请求持续静默达到阈值，会由 **无响应的模型请求** 行接管：该操作结束卡住的生成并要求重试，而不是假装去终止一个从未启动的工具进程。

## 为什么按钮在输入框上方

DSH `0.3.0-rc.2` 没有逐调用的动作槽位：卡片级槽位只有 `tool.call.toolview`（keyed，整个工具视图替换）和 `tool.call.images`（图片画廊），没有逐调用动作槽或 HOC 包装入口。早期开发版曾用 `data-chat-call-id` 做浮层定位，该 DOM 耦合已彻底移除。

会话级 `conversation.input.dock` 列表槽位是放置“控制当前会话活动操作”的受支持位置，不会随卡片布局或渲染器改动失效。视觉上的取舍是明确的：按钮位于输入框上方，而非卡片内部。若要把 **结束** 按钮放进每张卡片，需要上游在 `@deepseek-ai/dsh-client-ui-tool` 提供动作槽位（例如 `tool.call.actions`）；届时本插件可以把它作为第二渲染入口接入。

## 智能体收到的内容

被结束的调用成为规范化失败工具结果：

- 结构化错误名 `ManualBrakeStopError`，错误码 `USER_MANUAL_STOP`；
- 正文说明用户已手动结束该调用、中止信号已经触发且它启动的进程已被要求停止、可能存在部分副作用，除非用户明确要求否则不要重试；
- 一条持久附加通知上下文，`source.kind = "manual-brake"`、`source.form = "notice"`，摘要受限。PTC 桥接会把嵌套子调用的上下文转发到外层程序结果，即使程序捕获了异常也会到达智能体。

智能体回合自身的取消信号不会被中止，因此并行兄弟调用与下一步模型请求保持活动。每次调用的手动信号与调用方、超时及智能体信号融合，不破坏超时机制。

对无响应的主模型请求，**结束并重试** 调用 DSH 公开的
`Agent.cancel({ kind: 'user' }, { keepInbox: true })`，随后用
`Agent.followup(...)` 添加一条新的用户消息：

> The previous model request was manually ended by the user because it had not
> produced any output for a long time. The user asked you to retry it. Retry
> the model request now using the existing conversation history.

被取消的回合按 DSH 普通的用户取消记录结束，而不是产生 `ManualBrakeStopError`。`keepInbox` 会保留已经排队的输入；重试指令作为可见的用户消息追加，并启动一个新回合。

## 查看代码与运行输出支持矩阵

| 工具类型 | 查看代码显示 | 运行中实时输出 |
| --- | --- | --- |
| 内置 `bash` / `pwsh` | 命令文本 | **支持** — 从 Job 输出环读取，按会话、工具类型、精确命令与开始时间匹配 |
| `run_code` / `cua_run_code` | 程序 `code` | 不支持 — DSH 仅在程序返回时提供输出，面板会说明 |
| 自定义 shell 类工具（如 `fl_bash`） | 有 `command` 时显示命令，否则 JSON | 不支持 — 工具未暴露流式通道，面板会说明 |
| 其他内置 / MCP / 自定义工具 | 格式化 JSON 入参 | DSH 没有通用流式通道；面板会说明 |

运行输出最多显示最近 32 KiB，超出时标注已截断；调用输入上限为 64 KiB。非 Job 型工具的输出在工具结果提交后显示于普通对话记录，不在本实时面板内。

## 隐私与安全

- 插件不发起任何外部网络请求。Client 只调用同源的 `/api/local/dsh-manual-brake` 精确 Fetch 路由：
  - `GET /status` — 登记表中的活动调用（调用 ID、工具名、摘要、状态/时间）；
  - `POST /detail` — 按需读取单个活动调用的代码/入参与可用时的实时输出；
  - `POST /stop` — 取消单个活动调用；
  - `POST /model-retry` — 结束匹配的活动主模型请求所在回合，并排队明确的重试后续消息。
- 路由注册在 DSH 带鉴权的 Connection 载体上，只允许 owner peer 访问；未鉴权探测返回 `401`。调用 ID、代码与输出不会通过本插件离开本机 Host。
- 活动调用状态仅存内存且属于当前 Host 进程，重启 DSH 即清空。插件不写磁盘，也不保存凭据或配置。
- 结束调用只中止该调用自己的信号；不授予或确认任何权限，也不暴露为模型可调用的工具——这些控件仅面向用户 UI。

## 限制

- **协作式取消**：shell 等进程型工具收到 `AbortSignal` 后终止子进程（Windows 本地子进程实现使用 `taskkill /T /F`）。同进程 JavaScript 无法被插件强行杀死；忽略中止信号的工具有可能更慢静止，其行会停留 **正在结束…** 直到调用真正结束。
- **每次点击只结束一次调用**：并行兄弟调用与智能体回合保持活动。结束父程序时，程序运行时自身也会取消正在运行的子调用；除非用户单独点击子调用的 **结束**，它们不会被单独标记为手动结束。
- **按钮不在卡片内部**：原因见上。
- **只列出活动调用**：尚未分派（准备中、等待审批）和已完成的工具调用不会显示；单独的模型请求行只跟踪主模型请求。
- **“结束并重试”是回合级，不是单次尝试级**：DSH 没有公开的逐请求取消信号；及时中止适配器流依靠取消当前回合（`Agent.cancel`）。因此重试表现为一个新的可见用户回合，而不是透明的同一步重试；同一回合中的其他内容也会一起停止。已排队的用户输入会保留。
- **只跟踪主模型请求**：带 `purpose` 的辅助调用（会话标题、时间线报告、压缩）不会列出。请求必须静默达到 10 秒才显示行；任何新 chunk 都会重置计时并隐藏该行。已经结束的请求无法操作（`409 not_running`）。
- 工具 **结束** 不修改模型请求或系统提示，只产生失败工具结果与通知上下文；只有模型 **结束并重试** 会追加上述可见的重试指令用户消息。

## 故障排查

| 现象 | 检查 |
| --- | --- |
| 工具运行时没有控制条 | 确认 bundle 已启用、页面已接收 Client 更新，且调用已进入分派（准备中或等待审批的调用不列出）。 |
| **查看代码** 提示无法读取内容 | 调用可能在轮询与点击之间结束了；仅在行仍活动时重试。 |
| 运行输出提示不可用 | 当前工具不是 Job 型内置 `bash`/`pwsh`；等待普通结果，或改用内置 shell 工具执行流式命令。 |
| 按钮一直显示 **正在结束…** | 工具主体尚未静止；某些不协作的同进程工具无法被强杀，可用 DSH 的回合停止控件兜底。 |
| 准备中的工具调用没有结束按钮 | 准备中的调用尚未分派。它的主模型请求静默达到 10 秒后，使用独立的模型 **结束并重试** 行。 |
| 等待很久却没有 **无响应的模型请求** 行 | 只有不带 `purpose` 的主请求在连续 10 秒无新 chunk 后才显示；辅助标题/时间线请求被排除。如果请求刚结束或自动重试正处于退避等待，则没有活动行。 |
| **结束并重试** 提示请求已不在运行 | 请求在点击前已经结束，或流恢复并重置了静默计时；此时没有取消任何内容，请查看对话记录中的新状态。 |
| 英文界面未在特定语言环境显示 | 字典包含 `en`、`zh`、`ja`、`es`、`fr`、`de`、`ru`、`pt`；未命中时走 DSH 的语言回退链。 |

## 开发

```sh
git clone https://github.com/dawn-lc/dsh-manual-brake.git
cd dsh-manual-brake
npm test
npm pack --dry-run
```

31 项 Node 测试覆盖：按调用隔离的登记表、调用代码格式化与边界、实时输出匹配与截断、保留超时/智能体取消语义的信号融合、手动结束通知上下文、主模型请求跟踪与静默计时、流透传与清理、结束并重试的 cancel/follow-up 接线、带鉴权的路由校验、Host 接线、真实子进程终止，以及嵌套 PTC 风格隔离与上下文附加。

```text
index.js                 Host 插件：工具包装、模型请求观察 + 带鉴权路由
client.js                无 DOM 的 conversation.input.dock React 控制条
src/brake.js             按调用登记表、信号融合、结束结果构造
src/live-output.js       可选 Job 实时输出读取
src/model-requests.js    主 llm/stream 请求跟踪与静默时间戳
src/routes.js            status / detail / stop / model-retry 精确 Fetch 处理器
src/protocol.js          路径、错误码、文案
locale/*.json            8 种语言元数据
cordis.patch.yml         bundle 插入行（id: manual-brake）
icon.svg                 原创停止标志图标
test/*.test.js           Node 测试套件
docs/VERIFICATION.md     真实 UI 验证记录与限制
```

贡献流程、检查和 PR 约定见 [CONTRIBUTING.md](CONTRIBUTING.md)，发布历史见 [CHANGELOG.md](CHANGELOG.md)，漏洞报告见 [SECURITY.md](SECURITY.md)。
架构与失败模式见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，真实验证记录见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 支持

- 问题与功能请求：<https://github.com/dawn-lc/dsh-manual-brake/issues>
- 源码与发布：<https://github.com/dawn-lc/dsh-manual-brake>
- npm 包：<https://www.npmjs.com/package/dsh-manual-brake>

报告问题时请附 DSH 版本、操作系统、受影响的工具名（不要附敏感信息）以及问题发生在控制条、查看代码、实时输出还是取消路径。不要在 issue 中放入 API 密钥或完整敏感命令。

## 许可证

[MIT](LICENSE) © dawn-lc。图标为仓库原创作品。
