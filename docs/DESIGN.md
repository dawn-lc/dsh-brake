# dsh-brake 设计文档

> 面向维护者、贡献者和需要了解内部行为的高级集成者。第一次使用本插件请阅读
> [English README](../README.md) 或 [中文 README](../README.zh.md)。
> 测试与实机证据见 [VERIFICATION.md](VERIFICATION.md)；协作流程见
> [CONTRIBUTING.md](../CONTRIBUTING.md)。

本文档是设计目标、架构、内部约定、设计决策及其依据的唯一来源。原先分散在
`ARCHITECTURE.md`、`CANCELLATION-NOTICE.md`、`DSH-TOOL-CALL-IMPACT.md` 以及
README 设计段落中的内容已合并到这里；带日期的测试结果、加载核对与真实用户
操作事实仍保留在 [VERIFICATION.md](VERIFICATION.md)。

## 1. 设计目标

`dsh-brake` 是面向 DeepSeek Harness（DSH）的插件包，由 Host 与 Client
两部分组成。它要解决两个具体的等待问题：

> 2.0.0 起 npm 包名与仓库名改为 `dsh-brake`；此前版本名为
> `dsh-manual-brake`。bundle 行 id、配置 namespace（`manual-brake`）以及
> 停止请求来源和通知 source kind 仍保留 `manual-brake` 以兼容既有 profile
> 与对话记录。下文带旧包名的段落是当时版本的验证记录。

1. **停止一个走错路或卡住的工具调用，而不取消整轮工作。**
   用户应能在当前会话的输入框上方看到所有已分派且仍在运行的调用（包括程序内的
   嵌套子调用），逐个查看其代码/入参和可用的实时输出，然后只停止所点的那一个。
   并行兄弟调用、下一步模型请求以及智能体回合本身应继续运行。
2. **从长时间无新输出的主模型请求中脱身，并让智能体接着做。**
   当等待的主模型请求长时间没有新输出时，用户应能明确选择“结束并重试”。该动作
   结束当前回合，并以一条可见的后续用户消息要求智能体基于现有历史重试。

围绕这两个目标，还有以下设计目标：

- **对智能体说事实，不冒充读心。** 普通结束只说明用户请求停止、插件触发了单调用
  信号并把结果定稿为用户请求的停止；不推断用户动机，不默认禁止重试，也不声称
  清理已经完成。后续动作（重试 / 不要重试）与原因备注必须是用户显式提供的独立
  输入。
- **取消归因可信。** 只有当手动停止确实赢得“首个中止源”竞争时，才把工具结果
  定稿为手动停止；上游超时、智能体取消或父程序先取消时，保留 DSH 的原生取消
  结果与文案。
- **界面可长期共存。** 停靠条位于受支持的标准槽位，完全由插件自己的 React 子树
  构成，不查询、不测量、不修改其他插件的 DOM；它常驻可见，空闲时给出清晰提示而
  不是突然消失或改变布局。
- **本地、最小权限、显式用户操作。** 插件不访问外部网络，不自行落盘保存调用
  内容或凭据；用户修改的偏好通过 DSH 的配置编辑器存入配置档案。控制入口只
  面向当前 DSH 所有者的界面，不作为模型可调用的工具暴露。
- **偏好可配置且立即生效。** 需要按用户习惯调整的展示与阈值放入 DSH 原生
  Config 表单，修改后热更新到停靠条；默认值保持既有行为。

### 非目标

- 不强行杀死同进程 JavaScript 工具，也不保证忽略取消信号的工具会很快静止。
- 不保证工具已经完成清理、撤销了部分副作用，或证明用户停止请求是工具内部所有
  后续错误的根因。
- 不提供模型可调用的“停止其他工具”或“重启模型请求”工具。
- 不模拟请求级模型取消：主模型请求的重试是回合级的新用户回合，不是透明重试。
- 不跟踪所有模型请求：只跟踪主智能体步骤的普通模型请求。
- 1.2.0 不把专用错误合同统一为 DSH 的标准 `ABORTED`；这是独立决策，见 §9。
- 不承诺覆盖所有工具类型的实时输出：只有能读取到 Job 输出环的内置 shell 调用
  才提供运行输出。

## 2. 总体架构

```text
DSH Host                                     浏览器 / Web Client
┌──────────────────────────────────────┐     ┌──────────────────────────────┐
│ index.js                             │     │ client.js                    │
│  tools/execute wrapper               │     │  conversation.input.dock     │
│  llm/stream waterfall                │     │  React 停靠条（自有子树）      │
│  authenticated Fetch routes          │     │  fetch 同源插件路由            │
│    ├─ src/brake.js                   │◄────┤  sessionId 过滤              │
│    ├─ src/model-requests.js          │     │  SSE 行状态 / 详情推送       │
│    ├─ src/live-output.js             │     │  本地阈值计时 / 选项状态     │
│    ├─ src/live-events.js             │     └──────────────────────────────┘
│    ├─ src/stop-request.js            │
│    ├─ src/protocol.js                │
│    └─ src/routes.js                  │
└──────────────────────────────────────┘
```

### 模块职责

| 路径 | 职责 |
| --- | --- |
| `index.js` | Host 插件入口：导出原生 Schemastery `Config`，包装 `tools/execute`、观察 `llm/stream`、实现 `/model-retry` 的宿主动作、装配事件桥、注册路由与 Settings 页面策略。 |
| `client.js` | 无 DOM 依赖的 `conversation.input.dock` React 控制条与 `plugins.bundle.config` 配置页；包含八种语言字典、每行操作、选项面板、空闲提示与 `configForms` 绑定；控件来自 `@deepseek-ai/dsh-client-ui-primitives/client`（原生 `Switch`/`Menu` 等），仅停靠条卡片与设置页紧凑分组/两栏行及下拉触发器保留少量作用域布局 CSS。 |
| `src/brake.js` | 按 `sessionId` + `callId` 隔离的调用登记表、信号融合、first-abort 记录、停止请求应用、结果与通知构造、调用输入格式化与摘要。 |
| `src/live-output.js` | 内置 `bash`/`pwsh` Job 匹配、按偏移读取与截断；导出 `matchesLiveJob` / `findLiveJob` / `readJobOutput` 供按需读取与事件桥共用。 |
| `src/live-events.js` | Host 事件桥：订阅调用登记表、主模型请求活动与 DSH Job 事件，按 Session 聚合行快照、按打开的调用合并详情快照；只做事件合并，不设周期性读取。 |
| `src/model-requests.js` | 主 `llm/stream` 请求跟踪、活动时间戳、取走（take）逻辑与变更订阅。 |
| `src/stop-request.js` | 停止选项的严格校验、默认值、结构化停止请求构造。 |
| `src/routes.js` | 精确 Fetch 处理器：`status`、`detail`、`stop`、`model-retry` 的请求校验与转发，以及 `events`、`detail-events` 两条 SSE 流式响应。 |
| `src/protocol.js` | 路径、错误名/错误码、模型可见取消与重试文案、通知上下文构造。 |
| `locale/*.json` | 八种语言的插件标题与描述元数据；UI 字符串位于 `client.js` 的 `STRINGS`。 |
| `cordis.patch.yml` | 插件包插入行（`id: manual-brake`）。 |
| `icon.svg` | 暖红渐变八角衬底上叠放白色停止键。主字形取 Phosphor Icons Fill 的 `octagon` 与 `stop`（MIT），见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。 |
| `test/*.test.js` | Node 测试套件，见 [VERIFICATION.md](VERIFICATION.md)。 |

## 3. Host 设计

### 3.1 按调用登记与信号融合

- `tools/execute` 开始时，为具有有效 `agent.id`（Session）与非空 `callId` 的调用
  创建记录；无效或无 Session 的执行不跟踪。键是 `(sessionId, callId)`，同一
  Session 内可并行多个调用，同名/同 ID 的跨 Session 调用互不影响。记录保存
  `key`、`sessionId`、`callId`、`rootCallId`、`toolName`、参数展示摘要、token、
  顺序号、时间戳、控制器与归因/请求字段。
- 每次调用拥有独立的 `AbortController`。wrapper 把 `exec.signal` 替换为
  `AbortSignal.any([upstreamSignal, controller.signal])`，因此上游超时、Agent
  取消或父调用取消仍能到达工具主体；手动停止只 abort 自己的 controller，从不
  abort 调用方/Agent 的 signal。
- 细节/实时输出读取只认活动记录；调用静止后由 `finish` 从登记表移除记录并解绑
  上游监听。卸载时 `dispose` 解绑全部监听并清空。`finish` 只删除仍是同一记录的
  键，避免旧调用的迟到清理误删新记录。
- 展示摘要读取 `description`、`summary`、`title`、`command` 等字段并限长；
  详细格式化见 §3.6。

### 3.2 first-abort 归因

归因状态保存在记录的 `firstAbort` 字段：

```js
firstAbort:
  | { source: 'upstream', at: number, reason?: unknown }
  | { source: 'manual',   at: number, request: StopRequest }
  | undefined
```

- `begin(exec)` 先观察**融合前**的上游 signal。若进入时已 `aborted`，立即记录
  `{ source: 'upstream', at, reason }`。
- 否则为上游 signal 注册一次性 `abort` 监听；首次触发时若 `firstAbort` 仍空，
  记录 `upstream` 来源。`finish`/`dispose` 必须移除该监听，避免残留引用。
- `requestStop()` 在应用任何选项前检查归因：
  - 已有 `firstAbort.source === 'upstream'`：拒绝并返回
    `{ ok: false, error: 'already_cancelling', message: ... }`，路由映射为
    HTTP `409`。不设置 `manuallyStopped`、不写 `stopRequest`、不 abort 自己的
    controller、不改行状态。
  - 已有 `firstAbort.source === 'manual'`：幂等返回已接受（`stopping: true`），
    保留首次请求的 `intent`/`note`/`requestId`/`requestedAt`，不再次 abort。
  - 尚无 `firstAbort`：校验并规范化选项，成功后才记录
    `firstAbort = { source: 'manual', at, request }` 和 `stopRequest`，设置
    `manuallyStopped = true`、`stopping = true`、`stoppedAt`，再
    `controller.abort(createStopReason(request))`。
- 手动先触发后，即使上游信号随后 abort，也只保留手工归因。wrapper 的
  `try`/`catch` 只在 `record.firstAbort?.source === 'manual'` 时用
  `manualStopResult(record)` 替换成功或失败结果；即使工具主体在手动请求后抛错，
  也定稿为用户请求的停止。上游先中止时返回原生结果或原样抛错；对于进入时上游
  已中止的调用，原生 DSH 结果与代码保持不变。
- 归因只决定插件可以定稿哪种取消结果与文案，不是安全边界，也不声称手动请求是
  工具内部所有副作用的根因。

### 3.3 结构化停止请求

选项规范化与请求构造位于 `src/stop-request.js`。

**路由层输入**（`POST /stop` 可选字段）：

| 字段 | 规则 |
| --- | --- |
| `intent` | 省略时为 `stop`；提供时必须是 `stop`、`stop-and-retry`、`do-not-retry` 之一。未知字符串、空字符串、`null`、数字、对象/数组均非法。 |
| `note` | 省略时不带备注；提供时必须是字符串。去除首尾空白后长度不得超过 **280 UTF-16 code units**；空/纯空白字符串视为未提供。保留原文内部的引号、换行与 Unicode，只去除首尾空白。 |

- `normalizeStopOptions({ intent, note })` 返回 `{ ok: true, intent, note? }` 或
  `{ ok: false, error: 'invalid_intent' | 'invalid_note' | 'note_too_long',
  message }`。
- `POST /stop` 在调用 registry 前校验；非法输入返回 HTTP `400`
  `{ ok: false, error: 'invalid_request', message }`，不产生任何状态变化或
  取消。registry 的 `requestStop` 也会再次规范化，作为内部防御。
- registry 用注入的 `now` 与 `newId`（默认 `Date.now` / `crypto.randomUUID`）
  生成结构化请求：

```js
{
  version: 1,
  requestId,                   // UUID
  origin: 'manual-brake',
  actor: 'user',
  intent,                      // 'stop' | 'stop-and-retry' | 'do-not-retry'
  userNote,                    // 仅在非空备注时出现；已 trim
  requestedAt,                 // 毫秒时间戳，与 firstAbort.at 相同
}
```

- 请求在记录上保存为 `record.stopRequest`，并作为 `reason.stopRequest` 附在
  传给 `controller.abort()` 的错误对象上。该对象名称为 `AbortError`，消息保持
  通用，不把备注写进 signal 的 message；协作式工具与诊断可直接读取结构化字段。
- 默认普通停止 `intent` 为 `stop`，**`stop` 不等于 `do-not-retry`**。只有用户
  在界面明确选择“重试这次调用”/“不要重试这次调用”才分别产生
  `stop-and-retry`/`do-not-retry`。

### 3.4 结果与通知渲染

`src/protocol.js` 只从结构化请求或默认 `{ intent: 'stop' }` 渲染模型可见文本，
不再从单个布尔值猜测。

**工具结果**是规范化失败结果：

- `error.info.name = "ManualBrakeStopError"`，`error.info.code =
  "USER_MANUAL_STOP"`；`isError: true`。
- 默认正文（`content[0].text`）为（`manualStopMessage` 不带 `Error: ` 前缀，
  `manualStopResult` 统一加前缀）：

```text
Error: Tool call "<tool>" was stopped at the user's request before a usable result was returned.
Cancellation is cooperative; cleanup is not confirmed and partial side effects may remain.
```

- 仅当 `intent === 'stop-and-retry'` 时追加
  `Requested follow-up: the user explicitly asked to stop this call and retry it. A retry is a new action; do not assume the previous attempt produced no side effects.`
- 仅当 `intent === 'do-not-retry'` 时追加
  `Requested follow-up: the user explicitly asked not to retry this call unless they ask again.`
- 只有显式 `userNote` 时追加
  `User-supplied reason (quoted): <JSON.stringify(userNote)>.`
  备注以 JSON 字符串引号形式呈现，转义引号/换行，明确是用户提供的内容，不把
  自由文本转换为未选择的意图或更强命令。

**持久通知上下文**（`additionalContexts[0]`）：

- `source.kind = "manual-brake"`、`source.form = "notice"`；`source.summary`
  为 `User requested stop for <tool> (<callId>)` 并限制长度（最长 120 字符，
  超长以省略号截断）。内容包含 `[manual-brake] Cancellation notice` 标题、
  工具/Call ID/Session、用户停止请求、插件触发单调用信号并把结果定稿为
  user-requested stop、清理未确认与副作用提示，以及：
  - `User-supplied reason: none.` 或
    `User-supplied reason (quoted): "<note>".`
  - `Requested follow-up: none stated.` 或显式选择的 follow-up 句子。
- 默认文案不出现 End 按钮假设、不解释用户为何停止、不包含无条件
  `do not retry`。通知中的机械事实与用户输入的原因/后续动作分开陈述。
- DSH 通过 `additionalContexts` 持久传递上下文；PTC 程序运行时会把嵌套子调用的
  上下文转发到外层 `run_code` 结果，即使程序捕获了拒绝。因为 `outcome` 与通知
  来自同一结构化请求，嵌套子调用和根调用的文案一致。

### 3.5 路由与访问

六条精确 Fetch 路由注册在 `ctx.connection.fetch` 下，基线为
`/api/local/dsh-brake`，由 DSH 的 Connection 载体只允许所有者访问；
未鉴权/非所有者请求在处理器前被拒绝（`401`）。处理器不依赖 Client 做授权，
所有响应 `Cache-Control: no-store`（SSE 响应另加 `no-transform`）。两条
SSE 路由是 Client 行状态与详情的唯一数据来源；`status` 与 `detail` 保留为
按需快照/诊断与兼容入口，停靠条不再周期性调用它们。

| 方法与路径 | 输入 | 成功/失败语义 |
| --- | --- | --- |
| `GET /status` | 无 | 返回当前 Host 的活动调用快照与活动主模型请求（含 idle 时长、顺序）；只暴露登记表内摘要元数据，不返回完整代码或大段输出。 |
| `POST /detail` | `{ sessionId, callId }`，标识符有界校验 | 返回活动调用的代码/入参与（可用时）实时输出；调用已不在运行返回 `409 not_running`，不捏造内容。 |
| `POST /stop` | `{ sessionId, callId, intent?, note? }`，标识符与前节选项均校验 | 接受返回 `200 { ok: true, ... state: 'stopping' }`；不在运行返回 `409 not_running`；上游已先中止返回 `409 already_cancelling`；非法请求返回 `400 invalid_request`。 |
| `POST /model-retry` | `{ sessionId, requestId }`，标识符有界校验 | 匹配到活动主请求所属且处于 `running` 的 Agent 时，取消该回合并排队显式重试消息；不匹配/非运行返回 `409 not_running`，取消/followup 抛错返回 `409 retry_failed`，均不把失败伪装成成功；Host 未提供重试处理器时返回 `503 unavailable`。 |
| `GET /events?sessionId=…` | 有界 `sessionId` 查询参数 | `text/event-stream` 长连接。注册后立即推送 `event: state` 全量行快照，此后每次本 Session 的调用/主模型请求发生已提交变化或模型活动合并窗口到点时推送最新快照；无效参数 `400`，无事件桥 `503`。 |
| `GET /detail-events?sessionId=…&callId=…` | 有界 `sessionId`、`callId` 查询参数 | 活动调用返回 `text/event-stream`，先推送当前 `event: detail`（代码/入参与可用输出），随后仅在打开的 Job 输出变化时推送合并后的详情，调用静止时以终态 `event: gone` 结束并关闭；打开时不活动返回 JSON `409 not_running`，无事件桥 `503`。 |

只注册这些路径与方法；其他路径 `404`，同路径其他方法 `405`。Client 只发送
`sessionId`/`callId`/`requestId` 等最小标识符；不带 `intent`/`note` 的普通 End
请求体仍只有 `sessionId` 与 `callId`。

### 3.6 详情与实时输出

- `detail.code`：`code`、`command` 或 `script` 优先直接显示（executable 工具），
  否则回退到格式化 JSON 入参；输入最多 65,536 个字符（约 64 KiB）。
- 通用 DSH 工具合同只在调用静止时交付输出。内置前台 `bash`/`pwsh` 在等待期间
  注册为 Job，所以 `src/live-output.js` 从 Job 输出环读取
  `jobs.readAt`；按 Session 所有者、工具类型、精确命令 label 与开始时间匹配到
  当前活动调用，默认只保留最近 32,768 个字符（约 32 KiB）并报告截断/丢失。
  `readLiveToolOutput(ctx, record, maxChars)` 接受 UI 配置的上限（8,192 /
  16,384 / 32,768 / 65,536），非法值回退默认 32,768。
- DSH 0.4 把内置前台 shell 调用注册为 `attached: true` 的前台 Job；UI Job
  列表和模型 `job_list` 工具会过滤它们，但原始 `JobRegistry.list(caller)` 仍
  返回当前所有者名下的 attached Job。`readLiveToolOutput` 直接读取这个原始
  列表，并继续按 `kind`/`label`/`startedAt` 匹配，不调用 `detach()`、不改变
  Job 的可见性。`matchesLiveJob` 使用同一身份规则，供事件桥把 Job 事件归属到
  活动调用；`detached` 事件不需要特殊处理，后续 `output` 事件仍携带同一 Job id。
- 其他工具返回 `{ available: false }`，面板说明原因；这类工具的输出在普通对话
  记录中提交后可见。不能靠读取终端卡片 DOM 来假装提供实时输出。
- 当 `liveOutput` 偏好为 `hide` 时，Host 的 detail 读取直接返回不可用且不读取
  Job 输出环，`detail-events` 也不会为该订阅挂接 Job 事件监听；用户仍能看到调用
  代码/入参。重新显示后，Client 会为仍然展开的面板重新建立推送流。

### 3.7 主模型请求观察与 End & retry

- `src/model-requests.js` 是 `llm/stream` 的 waterfall 监听器，包装普通 Agent
  步骤的请求。只跟踪没有 `purpose` 且有 `sessionId` 的请求；会话标题、时间线
  报告、压缩等带 `purpose` 的辅助调用原样透传。每次跟踪记录 provider、model、
  `startedAt`、`lastActivityAt`，每产生一个 chunk 更新活动时间；完成、出错或消费
  者提前 return 时移除记录。每次推送行快照时由 `snapshot()` 计算 `idleMs`。带 `purpose` 的
  请求不纳入主请求行，避免误操作。
- 当主请求连续 `idleMs >= modelIdleMs` 没有新输出时，Client 显示模型行。
  `modelIdleSeconds` 偏好可选 5 / 10 / 15 / 30 / 60 秒，默认 10 秒
  （`MODEL_IDLE_MS = 10000` 是配置缺失时的回退）。阈值判定完全在 Client 用
  推送的 `idleMs` 锚定本地时钟完成；新 chunk 立即重置 Host 的 `lastActivityAt`，
  事件桥推送的活动快照让 Client 重置锚点，行随即消失（见 §4.2、§4.5）。
- 点击 **End & retry** 时，Host 用请求的 Session 经 `ctx.get('agents')` 找到
  对应 Agent，仅在该 Agent 为 `running` 时调用
  `agent.cancel({ kind: 'user' }, { keepInbox: true })`，随后同步调用
  `agent.followup(retryMessage)`。`cancel` 中止该回合自己的 `AbortSignal`，该
  信号到达适配器流并关闭停滞请求；回合静止后，排队的 follow-up 唤醒新回合。
  `keepInbox: true` 保留已经排队的用户输入。模型行拒绝空闲、外来、缺失或已结束
  的 Agent，不调用取消或 followup。
- `retryMessage` 是一条可见的 `user` 消息，`source.kind = "manual-brake"`，正文：

```text
A previous main model request produced no new output for a long period and was ended at the user's request. The user explicitly asked you to retry it. Retry the model request now using the existing conversation history.
```

  先陈述宿主观察到的长静默事实与用户请求结束，再陈述显式重试请求，避免把长
  静默说成用户动机。被取消的回合按 DSH 普通的用户取消记录结束，不产生
  `ManualBrakeStopError`；重试是新用户回合，不是同一步透明重试，同回合其他内容
  也会停止。

## 4. Client 设计

### 4.1 槽位、常驻与本地化

- 通过标准 `conversation.input.dock` 列表槽位注册一个条目：
  `id: manual-brake.active-calls`、`order: 40`、`locale: manualBrake`。
  使用标准 `sessionId` prop 按当前会话过滤。Client 只依赖标准 React、Locale
  服务、槽位、`configForms`（可选）、`fetch`，以及通过 loader `require`
  取得的 `@deepseek-ai/dsh-client-ui-primitives/client`。
- 停靠条**始终渲染**，不会在空闲时返回 `null`。`calls` 与达到阈值的
  `stalledRequests` 都为空且无短暂反馈时，渲染带
  `data-manual-brake-idle` 的本地化提示（`dock.idle`）；活动行消失只移除行，
  停靠条位置与标题保持不变。短暂的成功/错误反馈仍按计时器消失并回到空闲提示。
- UI 字符串位于 `client.js` 的 `STRINGS` 对象，八种 locale 为 `en`、`zh`、
  `ja`、`es`、`fr`、`de`、`ru`、`pt`；键集合必须一致，缺键时走 DSH 的语言
  回退链。配置页文案也在同一字典中。测试校验字典键齐全及非空。插件元数据在
  `locale/*.json`。

### 4.2 事件推送与行状态

- **停靠条不轮询。** Client 挂载（或 `sessionId` 变化）时只打开一条
  `GET /events?sessionId=…` 长连接，用 `fetch` 的流式响应体按 SSE 帧读取。
  Host 在连接建立后立即推送 `event: state` 全量行快照；此后仅当本 Session 的
  活动调用集合/行状态（开始、接受停止请求、结束、登记表注销）或主模型请求
  生命周期发生变化时推送新的全量快照。每次快照替换 Client 的 `calls` 与
  `requests`，不在 Client 做增量合并。活动调用按 `callId` + Session 标识；新行
  出现，静止后从表中消失。
- **模型行由推送的 `idleMs` 锚定本地时钟。** Host 的 `src/live-events.js` 订阅
  `model-requests` 的 started/activity/ended/taken/cleared 通知：生命周期事件立即
  推送；连续 chunk 只在活动窗口（250 ms）的首尾各合并推送一次，每次快照都由
  `snapshot()` 计算当时的 `idleMs`。Client 收到快照时记录本地
  `observedAt = Date.now()`，渲染时用 `idleMs + (Date.now() - observedAt)` 得到
  当前静默时长；阈值来自 `modelIdleSeconds`（默认 10 秒，`MODEL_IDLE_MS` 是配置
  缺失回退）。没有活动时 Host 不再推送任何内容，Client 只保留一个 `setTimeout`
  等到下一个阈值；行出现后仅用本地计时器按整秒刷新“N 秒静默”，不发起网络请求。
  阈值/隐藏等偏好变化时由同一份本地锚点即时重算。
- **断线与恢复。** 流正常结束或网络错误时保留上次确认的行；Client 用
  `RECONNECT_MIN_MS = 1000` 起步、每次失败翻倍、`RECONNECT_MAX_MS = 15000` 封顶的
  单次退避计时器重连（收到快照后重置退避）。重连后 Host 的第一帧就是新的全量
  快照，因此断线期间漏掉的变化会被修复。组件卸载或会话变化会 abort 流并清除
  重连计时器；空 `sessionId` 不建立连接。
- **推送背压与合并。** 路由用 `highWaterMark: 0` 的 pull 驱动
  `ReadableStream`：每个连接只保留最新一个尚未发送的快照，慢消费者不会造成
  无界队列；只在 Host 已有变更时写帧，不设置心跳或周期定时器。`event: state`
  的帧格式为 `event: state\ndata: <JSON>\n\n`。
- 每行显示 wire 工具名、参数摘要；完整 call id 由 `showCallIds` 偏好控制，默认
  显示。嵌套子调用带 **Nested** 标签，并与根排列在同一会话停靠条中。行占满
  宽度，摘要弹性伸缩，按钮在右；结构由 `DisclosureRow`（图标、标题、摘要、标签）
  与右侧 `Button` 组成，没有自有布局 CSS。
- 行按钮（`Button`：查看代码、选项、结束）的无障碍名称包含工具名、完整 call id、
  嵌套/根区别与摘要；tooltip 同样包含完整 call id 与摘要，便于区分并行调用。
- Client 常量为重连退避（1000–15000 ms）、`POST /stop` / `POST /model-retry`
  单次请求超时（10 s）与短暂反馈时长（4200 ms）；模型静默阈值来自偏好（默认
  10 s）；短暂反馈约数秒后清除。源码中不再有 `POLL_MS`、`DETAIL_REFRESH_MS`、
  `setInterval`，也不再请求 `/status` 或 `/detail`。

### 4.3 View code / Live output

- 点击 **View code / 查看代码** 展开该行 detail 面板，并为该调用打开一条
  `GET /detail-events?sessionId=…&callId=…` 长连接（每个展开面板一条；不轮询）。
  Host 立即推送当前 `event: detail`（代码/入参与可用输出），之后仅在 DSH
  `jobs.events` 报告该调用 Job 的 `output` 变化时，经 100 ms 合并窗口重新读取
  Job 输出环并推送最新详情；没有输出变化就不发帧。Host 的详情快照与上次相同
  时不重复推送。调用在流打开时不活动返回 `409 not_running`；活动调用静止时
  Host 推送终态 `event: gone` 并关闭流，Client 停止重连，若此前还没有拿到过
  详情则用 `FailureNotice` 显示本地化错误；已有内容在瞬时断线时保留，并按与
  行状态相同的退避策略重连，重连成功会重新收到当前详情。折叠与卸载会 abort
  对应流并取消 Job 监听。
- 面板（`data-manual-brake-detail`）用 `CodeBlock` 显示 `detail.code`（自带复制
  按钮，文案为 `code.copy` / `code.copied`）；输出区在可用时用 `CodeBlock` 显示
  文本，空输出显示空提示，不可用显示原因，截断显示提示。输出/输入都有界（见 §3.6）。
- `liveOutput` 为 `hide` 时，面板保留调用代码/入参但隐藏运行输出区；Client
  会为仍然展开的面板重建 detail 流，Host 的读取直接短路为不可用且不订阅 Job
  事件，因此不会推送输出。重新显示后，仍然展开的面板重新建立流并恢复实时输出。
  `liveOutputChars` 变化同样重建流，使新上限立即生效。Host 的 detail 结果即使
  返回输出，本地显示也由该偏好控制。

### 4.4 End 与 Options

- 每行有 **End / 结束** 按钮，点击后该行进入每行独立的 busy 状态，按钮变为
  **Stopping… / 正在结束…**；成功请求后同时保留本地 optimistic stopping 状态，
  Host 登记表变更推送的 `stopping: true` 快照再次确认，直到调用真正静止后 Host
  推送移除该行的快照。重复点击或连续收到相同快照都不会重复发送。
- 每行有 **Options / 选项** 按钮，展开独立面板（同样位于插件自己的 React
  子树内，无 DOM 查询，`data-manual-brake-stop-options`）：
  - 一个 DSH `Menu`（锚定 `Button`，`data-manual-brake-intent`）：`stop`
    （`Nothing specific (default)`）、`stop-and-retry`（`Retry this call`）、
    `do-not-retry`（`Do not retry this call`）；
  - 一个 DSH `Input`（`data-manual-brake-note`），`maxLength: 280`，占位提示
    说明可选原因会作为引用备注发送；
  - 应用提示说明选项在该行点击 **End** 时生效。
  选项状态按行 key 保存在组件 state；输入时不会发送请求。默认 End 的 JSON body
  只含 `sessionId` + `callId`；只有显式非默认 intent 才带 `intent`，只有非空
  备注才带 `note`（路由会再次 trim/校验）。成功停止后面板关闭；`not_running`
  移除行并显示内联提示；`already_cancelling` 显示独立本地化提示且不把状态改成
  stopping；其他失败显示通用失败提示，行保持可重试状态（若仍在表中）。
- `not_running`（409）后不会自动重试点击；`already_cancelling`（409）不覆盖
  原生取消结果，也不追加手动通知。

### 4.5 模型行

- 主模型请求静默达到阈值后出现 **Model request / 模型请求** 行，显示 provider /
  model、已静默秒数和 **End & retry / 结束并重试**。点击后该行进入 busy，发送
  `POST /model-retry` 的 `{ sessionId, requestId }`；成功显示“智能体将基于现有
  历史重试”的本地化反馈并移除行；失败显示相应提示。新 chunk 使 Host 的
  `lastActivityAt` 重置并通过活动推送（首尾合并）让 Client 重置本地 `idleMs`
  锚点，行立即消失；Host 的静默期间不发任何周期帧。
- 同一会话中模型行与工具行可以并存，互不影响；工具 End 不操作模型请求或系统
  提示。模型 End & retry 也不伪造 `ManualBrakeStopError`。

### 4.6 无 DOM 约束

- Client 不得使用 `querySelector`、`getBoundingClientRect`、`requestAnimationFrame`、
  `MutationObserver`、`ResizeObserver`、`document.`、`window.addEventListener`、
  外宽/外高等 DOM 查询、测量或监听；不自行实现 portal/浮层定位（枚举下拉的
  portal/定位由 DSH `Menu` primitive 内部负责），不读取 `data-chat-call-id`。
  静态合同测试禁止这些 token；Client 只使用模块加载引导、React、`fetch`（含
  `response.body.getReader()` 流式读取与 `TextDecoder`）、一次性
  `setTimeout`/退避重连与清理函数；不使用 `setInterval`，测试桩里它也直接抛错。
- 可见控件、图标、代码块与反馈优先通过 loader
  `require('@deepseek-ai/dsh-client-ui-primitives/client')` 取得：停靠条使用
  `DisclosureRow`、`Button`、`Tag`、`CodeBlock`、`Input`、`Menu`、
  `FailureNotice`、`IconStopFillRegular`、`IconTerminalOutlineRegular` 等；
  配置页使用 `Switch`、`Menu`、`IconChevronDownOutlineRegular`。唯一的原生
  `<button>` 是设置页枚举 `Menu` 的紧凑触发器（Menu 需要一个 anchor 元素），
  它只带 `dsh-mb-config-trigger` 类并由 token 样式定义外观。primitive 的样式
  随 DSH 自身 bundle 安装，不覆盖宿主或其他插件样式。
- 仅对 primitives 不提供的外层布局保留一份克制的作用域 CSS（`DOCK_CSS` 25 条 /
  `CONFIG_CSS` 16 条，其中 15 条平铺规则 + 1 条 ≤520px 的 `@media` 行 gap 覆盖，
  由组件内 `h('style', ...)` 注入）：dock 根宽度/居中/卡片
  圆角背景阴影/padding、head/items/entry 与行内容排版、options/detail 包裹层
  间距/分隔/内边距与反馈文案排版；设置页按共享的用户插件设置页规范提供容器
  960px、分组 `flex-direction:column;gap:10px`、相邻分组 18px 分隔线、h3
  16/600/24、两栏行 `gap:24px;padding:10px 0`（≤520px 时 `gap:14px`）、行标签
  14/400/22、说明/只读与 footer 12/18 `label-tertiary`（错误 error token），以及
  枚举下拉触发器的 32px 外观。规则只使用白名单 `dsh-mb-*` 类名与后代/伪类选择器
  （另含右对齐所需的 DisclosureRow 属性选择器与上述单条 `@media`），只引用
  `--dsh-*` / `--dsw-*` 变量，无硬编码颜色、无
  `::before`/`::after`，不恢复旧的自绘开关、自绘 SVG 或原生 `<select>`；原生
  `div`/`section`/`p`/`span`/`h3`/`button` 只做容器、Menu anchor 与无障碍/数据
  属性载体。运行行内的 `Button` 由 `.dsh-mb-row .dsh-mb-row-action` 固定为
  `flex:none;white-space:nowrap`，防止窄行中的图标+文字被压缩折行；摘要由
  `.dsh-mb-summary` 的 `flex:1 1 0;min-width:0;overflow:hidden;text-overflow:
  ellipsis;white-space:nowrap` 在剩余宽度内单行省略。官方 TodoPanel / QueueDock
  同样是 primitives + 自有 CSS Module 负责布局，本插件以等价的注入式作用域样式
  补齐 dock 卡片与设置行排版。

### 4.7 配置面板与持久化（1.4.0）

实现参考 `dsh-context` 的配置项方案：Host 导出原生 Schemastery `Config`，Client
通过 DSH 的 `configForms` 共享表单和 `plugins.bundle.config` 插槽渲染自己的配置
卡片，不自行改写 profile patch、不把偏好另存到 `localStorage` 或插件私有的
磁盘文件。

**Host Config schema。** `index.js` 导出 `Config = z.object({...})`（来自
`@deepseek-ai/schemastery`）并同时导出 `CONFIG_CHOICES` / `CONFIG_DEFAULTS`
供测试和文档核对。四个字段全部是 `.volatile()` 的封闭枚举（字符串值，便于
DSH 表单和 profile JSON/YAML 无损往返）：

| 字段 | 可选值 | 默认值 | 生效方式 |
| --- | --- | --- | --- |
| `showCallIds` | `show` / `hide` | `show` | Client 是否渲染每行的 `#callId` 文本；无障碍名称/tooltip 仍保留完整 ID 供区分并行调用。 |
| `modelIdleSeconds` | `5` / `10` / `15` / `30` / `60` | `10` | Client 判定主模型请求行何时出现及何时允许 End & retry 的静默阈值。 |
| `liveOutput` | `show` / `hide` | `show` | Client 是否显示运行输出区并保持 detail 推送流订阅 Job；Host detail 读取是否尝试读取 Job 输出。 |
| `liveOutputChars` | `8192` / `16384` / `32768` / `65536` | `32768` | Host `readLiveToolOutput` 保留的最近输出上限；`liveOutput=hide` 时 UI 禁用此项。 |

DSH 0.4.0-alpha.1 的插件详情页把承载这个卡片的标签页标为 **Settings / 设置**
（`plugins.bundle.config` 在该标签页的 `data-plugin-config` 面板中渲染，位于
插件描述与各插件行之间）。它不是 DSH 一级设置页里的独立菜单项。

`configChoice(config, key)` 每次读取都兼容 `.get()` 的 Volatile 引用和普通字符串；
值不在 `CONFIG_CHOICES` 中或读取失败时回退到 `CONFIG_DEFAULTS`。因此 Host
`apply(ctx, config)` 不需要缓存或订阅：`/detail` 下一次读取立即使用新上限，
`detail-events` 下一次订阅/读取立即使用新上限，`liveOutput=hide` 立即短路为
不可用且不订阅 Job 事件。未设置配置时默认值与 1.3.0 前完全一致。

**Host 页面策略。** `apply` 在 `ctx.inject(['settings'], ...)` 的可选子上下文里
调用 `settings.configure({ auto: false }, ctx.fiber)`，声明本插件有自己的配置页，
避免 DSH 自动生成重复页面。Settings 服务缺失时该注册被跳过，插件其余功能正常。
`@deepseek-ai/schemastery` 作为 Host 提供的 peer dependency 声明，并由 DSH 的
模块解析供给；开发/测试环境使用 devDependency。

**Client 绑定。** `client.js` 的模块级 `settingsStore` 在
`ctx.inject(['configForms'], ...)` 中：

1. 用 `configForms.get('manual-brake')` 取得本插件的共享表单并通过
   `settingsStore.attach(form)` 订阅。这个值是 Host 插件条目的 `options.id`
   （`manual-brake`），也是 `settings.describe()` 的 `ns` 和 configForms 镜像
   的 namespace；它不是 npm 包名，也不是 profile 列表里的 `include:manual-brake`。
   不再创建 `SettingsFormModel` 或任何 staging controller；`attach` 返回的
   取消订阅函数挂在 `child.effect` 释放。
2. 用 `configForms.whileServed(['manual-brake'], ...)` 只在 Host 实际提供该命名
   空间时注册 `plugins.bundle.config` 的 keyed 条目 `key: 'dsh-brake'`、
   `locale: manualBrake`。`ConfigPage` 只接收 `t`，通过
   `useSyncExternalStore` 读取 `settingsStore` 快照，不读取或修改 DOM。
3. 将表单快照规范化为 `{ status, writable, value }`：`status` 为 `loading` /
   `ready` / `unavailable`；`loading` 时卡片顶部显示
   `p.dsh-mb-config-note`（`role="status"`）的“正在加载”提示，`ready` 且
   `writable=false` 时显示只读说明并禁用全部控件，`unavailable` 时
   `ConfigPage` 返回 `null`。选项只允许已声明枚举，未知值回退默认。
4. 四个设置项全部即时保存：`showCallIds` / `liveOutput` 的 `Switch` 切换时经
   `settingsStore.set` 调用 `form.set(key, 'show' | 'hide')`；
   `modelIdleSeconds` / `liveOutputChars` 的 `Menu` 选中时调用
   `form.set(key, '5' | ... | '65536')`。这是 DSH `ConfigForm` 的公开原子写入
   API，由 DSH 的 `remote:settings` 与 `configEditor` 校验、保存到 profile 配置
   并触发 `settings/document-updated`。保存期间 `busyKey` 非空，禁用所有开关与
   下拉触发器，footer 显示“正在保存…”；成功后显示本地化“已保存”，失败（返回值
   false 或抛错）在 footer 以 `role="alert"` 与 `.is-error` 红色文案显示错误并
   保留旧值。保存开始时会关闭任何已打开的枚举菜单。
5. 枚举下拉使用 DSH 原生 `Menu`：`portal: true`、`autoFocus: true`、
   `align: 'end'`、`minWidthFromAnchor: true`，`selectedId` 为当前值，`items`
   只含 schema 声明的五个/四个选项（本地化秒数/字符数标签），`onClose` 只关闭
   当前菜单，`onSelect` 校验选项后调用同一保存函数。触发器是紧凑的
   `<button type="button" class="dsh-mb-config-trigger">`，带
   `aria-haspopup="menu"`、`aria-expanded`、`aria-labelledby`（标签 + 当前值）
   与 `disabled`；外观由 `CONFIG_CSS` 用 DSH token 实现（32px 高、约 140px 宽、
   两端对齐、`--dsw-radius-md` 圆角、`--dsw-alias-bg-layer-1` 背景、
   `--dsw-alias-border-l4` 边框、`IconChevronDownOutlineRegular` 箭头）。
   `liveOutput=hide` 时 `liveOutputChars` 的触发器与 Menu 禁用；若菜单打开时该行
   变为禁用则立即关闭。插件不直接调用 `configEditor.edit()`，也不自行重写
   `cordis.patch.yml`。

配置卡片恢复改造前的紧凑分组两栏布局：三组 **工具调用**（显示调用 ID）、
**模型请求**（静默阈值）、**运行输出**（是否显示实时输出、输出上限），组间有
分隔线、h3 标题，行内标签在左、控件在右，行带稳定的
`data-manual-brake-setting` 标记；底部 footer 默认显示灰色小字“更改会自动保存，
并立即应用到停靠条。”。排版遵循共享的用户插件设置页规范（v3）：容器
`width:100%;max-width:960px;padding:4px 0`，每组为
`display:flex;flex-direction:column;gap:10px`，组标题 16/600/24 +
`letter-spacing:.01em`，相邻组 `margin-top:18px;padding-top:18px;border-top:
1px solid --dsw-alias-border-l2`，两栏行 `gap:24px;padding:10px 0`（≤520px 时
`gap:14px`），行标签 14/400/22 `label-primary`，顶部加载/只读说明与 footer 为
12/18 `label-tertiary`（失败 `.is-error` 用 error token）；枚举触发器 32px 高，
与原生 Input 高度一致。控件为 DSH primitives：两个 `Switch`（`showCallIds`、
`liveOutput`）、两个 `Menu` + token 触发器（枚举字段），以及
`IconChevronDownOutlineRegular` 图标。`CONFIG_CSS` 只提供原版分组/两栏行/
footer/加载只读说明/触发器外观等作用域布局；八种语言的
`config.intro`/`config.loading`/`config.readOnly`/`config.group.*`/
`config.showCallIds`/`config.modelIdleSeconds`/`config.seconds`/
`config.liveOutput`/`config.liveOutputChars`/`config.chars`/`config.saving`/
`config.saved`/`config.saveFailed` 文案齐备（`config.show`/`config.hide` 保留在
字典中）。

**实时应用到停靠条。** `ActiveCallsDock` 通过
`useSyncExternalStore(settingsStore.subscribe, settingsStore.getSnapshot)` 订阅
同一份快照：`showCallIds` 控制 ID 文本，`modelIdleSeconds` 参与
`idleMsOf(request) >= modelIdleMs` 的本地阈值判定，`liveOutput` 与
`liveOutputChars` 变化会重建已展开面板的 detail 推送流（隐藏时 Host 不订阅 Job
事件），上限同时由 Host 的 detail 读取使用。由于所有字段都是 volatile，DSH
不会重新挂载插件；偏好保存后 Client 表单快照、下一次 `/detail-events` 订阅与
local 计时都立即更新。

**持久化与安全边界。** 写入由 DSH 的 `configEditor` 串行化并校验，值随 profile
配置在 DSH 重启后保留；改回默认值即恢复默认行为，清除 profile 中的相应覆盖也是
DSH 自身的配置语义。配置不含凭据，也不通过插件路由暴露或写入。

## 5. 为什么按钮在输入框上方

DSH `0.3.0-rc.2` 的卡片级 Client 槽位只有 `tool.call.toolview`（keyed，整体
替换工具视图）和 `tool.call.images`（图片画廊）；没有逐调用的动作槽位或 HOC
包装入口。早期开发版用 `data-chat-call-id` 做浮层定位，那是对其他插件 DOM 的
耦合，已移除。

会话级 `conversation.input.dock` 列表槽位是受支持且升级更稳的替代，因此控制条
位于输入框上方而不是每张卡片内部。视觉取舍是明确的、可接受的：每条活动调用
独占一行并可操作；要在卡片内部放 End 按钮，需要上游在
`@deepseek-ai/dsh-client-ui-tool` 提供动作槽位（例如 `tool.call.actions`），届时
可作为第二渲染入口接入而不改变 Host 合同。停靠条常驻是为了保持位置稳定；空闲
提示让用户知道插件仍在工作而非被隐藏。

## 6. 设计决策与依据

| 决策 | 依据 / 被放弃的替代 |
| --- | --- |
| 普通 End 只陈述可观察事实 | 旧文案把“用户请求停止”升级为“用户手动结束”并追加无条件“不要重试”。停止动作本身不能证明动机、允许/禁止重试或清理状态；需要独立证据。 |
| 把后续意图与备注做成显式结构化输入 | 布尔 `manuallyStopped` 无法表达“现在停下、修好后重试”或“不要重试”；自由文本也不应被推断为命令。显式枚举 + 可选纯文本可被严格校验、引用与审计。 |
| 记录 first-abort | 仅存布尔值会在上游超时/Agent/父级取消与手动点击竞争时覆盖原生取消；先注册的归因监听决定谁有资格定稿。 |
| 保留 `ManualBrakeStopError` / `USER_MANUAL_STOP` | 这是已有消费者可依赖的稳定专用身份；1.2.0 是语义修复，不与标准 `ABORTED` 的兼容迁移混做。仅认 DSH 标准码的消费者可能不把它归为取消，是已知取舍。 |
| 手动先触发但工具随后抛错仍定稿为手动停止 | 用户请求与插件定稿是确定事实；文案不声称 abort 是内部错误的根因，也不确认清理完成。 |
| 主模型重试走回合级 `Agent.cancel` + `Agent.followup` | DSH 没有公开的逐请求取消服务；取消当前回合才能及时关闭停滞适配器流。代价是同回合其他工作停止、重试表现为新的可见用户回合。`keepInbox` 保留已排队输入。 |
| 仅跟踪主步骤模型请求 | 标题/时间线/压缩等带 `purpose` 的辅助请求不应误暴露给用户；没有活动流的已结束/退避中请求也不会显示。 |
| 实时输出只支持 Job 型内置 shell | 通用工具没有流式通道；读取 Job 输出环是唯一可靠来源，其他工具明确显示不可用，不读取终端 DOM 伪装支持。 |
| 停靠条常驻不自动隐藏 | 空闲时消失会让上方区域跳动、让用户怀疑插件失效；本地化空闲提示保留位置稳定性，同时清空活动行以降低干扰。 |
| 配置面板复用 DSH 原生 `Config` / `configForms` / `plugins.bundle.config`（参考 `dsh-context`） | 复用 DSH 的 schema 校验、profile 持久化、版本冲突/只读拒绝和 `settings/document-updated` 热更新，不自行改写 profile patch，也不用浏览器私有存储导致多端偏好不一致。 |
| 原生控件优先，仅保留作用域布局 CSS | DSH 的官方设置页（ShellCard、AgentLoopCard 等）只从该包取控件，官方 TodoPanel/QueueDock 等 dock 页面同样是 primitives + 自有 CSS Module 负责外层布局。本插件让开关、下拉菜单、图标、代码块、按钮、输入与反馈全部走 primitives；唯一的原生 `<button>` 是枚举 `Menu` 的紧凑触发器（Menu 需要 anchor）。白名单 `dsh-mb-*` 规则和 DSH token 只补齐 primitives 未提供的 dock 卡片几何、options/detail 包裹层，以及设置页原版紧凑分组/两栏行与触发器外观；不写硬编码颜色、不恢复旧自绘开关/自绘 SVG/原生 select。 |
| 设置页恢复原紧凑布局与自动保存 | v1 试用 `SettingsForm` + `SettingsValueField` 后发现整行宽大输入与显式 Save 栏偏离原版紧凑两栏观感，且改变了用户习惯的即时保存交互；因此 v2 移除 SettingsForm/SettingsFormModel/SettingsValueField 与显式 Save/Reset，保留原生 `Switch` 与 `Menu`，恢复原分组标题、分隔线、标签左/控件右的行布局和灰色自动保存脚注，全部字段直接经 `settingsStore.set → form.set` 即时写入。 |
| 配置项采用封闭枚举并全部 `.volatile()` | 选项少而稳定，容易在八语言表单中呈现；volatile 更新无需重启或重新挂载插件，Host 与 Client 都立即读取新值。默认值保持既有行为。 |
| 不提供隐藏整个停靠条的配置 | 用户明确要求停靠条常驻；可配置项只调整行内容、静默阈值与实时输出，不改变“始终可见”的承诺。 |
| 无 DOM、自有 React 子树 | 槽位是公开合同；测量/定位其他插件 DOM 会随宿主布局升级而破裂。视觉上按钮在输入框上方是明确取舍。 |
| 不暴露为模型可调用工具 | 这些是用户对当前运行的控制；让模型调用会扩大权限边界且可能被误触发为自我取消。 |

## 7. 生命周期、失败模式与内部状态

- 插件卸载/禁用时，Cordis effect 释放六条路由、`tools/execute` 与 `llm/stream`
  监听、登记表与控制器的上游监听；`liveEvents.dispose()` 取消登记表/模型请求
  订阅、取消合并计时器并通知所有打开的行/详情流结束，路由随之关闭
  `ReadableStream`；Client 卸载时 abort 行流与所有 detail 流、取消退避/阈值/
  反馈计时器。禁用后停靠条与路由消失，正在运行的工具仍按 DSH
  自己的上游取消机制行为。`settings.configure` 策略、`configForms` 订阅（含
  `settingsStore.attach` 的取消订阅）与 `plugins.bundle.config` 注册也随各自的 effect 释放。
- 调用在点击 End 前已结束：`/stop` 返回 `409 not_running`，Client 移除该行并
  显示“已不在运行”；不自动重试或取消其他调用。
- 上游已先中止（进入前或活动期间）：`/stop` 返回 `409 already_cancelling`；
  `manuallyStopped` 保持 `false`，不生成 manual 结果或通知，原生结果原样返回。
- 手动先中止后上游才中止：归因仍为手动，后续上游 abort 不改变请求/原因/结果；
  工具后续成功或抛错都由 wrapper 定稿为手动停止。
- 选项非法：`400 invalid_request`，登记表不变；正常停止后重复 `/stop` 幂等并保留
  首次请求内容；`note` 空/纯空白不带入请求；280/281 字符为边界。
- 模型请求在点击前结束、静默恢复或已不在运行：返回 `409 not_running`，不取消
  任何 Agent；找不到、空闲或外来的 Agent 也同样不动作。
- 推送流短暂失败时保留上次确认的行与已展开详情，退避重连后用 Host 的新全量快照
  修复；终态 `gone` 不重连。单次操作失败显示内联反馈，不把失败伪装成成功；
  成功的 End 以“Stopping…”等待真实静止后的 Host 移除快照，而非直接移除。
- 配置页在命名空间尚未被 DSH Settings 提供时不注册，或显示加载/不可用状态；
  只读环境禁用控件并显示说明；保存被拒绝或抛错时显示可访问的错误、保留旧值，
  不伪称已保存。偏好保存后 DSH 的 volatile 更新不重启 Host/Client；更改即时
  影响行显示、静默阈值、detail 输出与输出上限。
- 所有活动调用状态仅存 Host 进程内存，重启 DSH 清空；插件不写磁盘。用户主动
  保存的偏好由 DSH 的配置编辑器写入 profile 配置，重启后保留；未设置时使用默认值。

## 8. 安全设计

- **访问边界：** 六条 Fetch 路由（含两条 SSE 流）只通过 DSH 带鉴权的 Connection 载体注册，仅
  owner peer 可用；未鉴权/非所有者请求在处理器前被拒绝（`401`）。处理器独立
  校验 `sessionId`/`callId`/`requestId` 的边界和 `intent`/`note` 的类型/枚举/
  长度，不信任 Client 的预校验。
- **本地数据：** 插件不发起外部网络请求；Client 仅调用同源本地插件路由。
  登记表保存在 Host 内存，不写凭据或调用记录。用户主动保存的偏好通过 DSH
  Settings 的 `configForms` 与 `configEditor` 写入 profile 配置；插件不直接
  读写 `cordis.patch.yml`，不保存凭据，也不把偏好放进插件路由或外部存储。
  `/status` 与 `/events` 只返回汇总活动元数据；`/detail` 与
  `/detail-events` 返回单个活动调用代码/输出，均仅 owner 可读；SSE 流在断开时
  释放订阅与计时器，不保留调用内容副本。
- **模型可见信息的边界：** 显式 `intent` 与 `note` 被渲染进工具结果与持久通知，
  因此会成为 DSH 对话历史的一部分，效果类似用户消息。`note` 限长 280、trim，
  以 JSON 引号引用；不要把密钥或敏感信息写进备注。自由文本只作为用户提供的原因
  呈现，不改变预定义意图枚举。
- **用户专用控制：** 不注册任何模型可调用的停止/重试工具；控制只存在于用户
  UI 的停靠条和 owner 鉴权路由。
- **取消权限不扩张：** 工具 End 仅中止该调用自己的 wrapper controller，不中止
  Agent turn 的 caller signal；模型 End & retry 仅对匹配活动请求的 `running`
  Agent 调用公开 `Agent.cancel({ kind: 'user' }, { keepInbox: true })` 并追加
  可见重试消息，不能针对空闲、外来或不存在的 Agent。取消是协作式的，不构成
  沙箱或强制终止；first-abort 归因也不是安全边界。
- **依赖：** Host 的 `@deepseek-ai/schemastery` 是 DSH 提供的 peer dependency，
  由 DSH 的 Host 模块解析供给；测试/开发环境使用 devDependency。正常运行无需
  用户额外安装 npm 包；浏览器侧仍只使用标准 React/Locale/槽位/fetch 与可选的
  `configForms` 服务。

## 9. 1.2.0 取消提示分析摘要

原始完整分析（中文）原先单独存放；该文件在本次文档整理中并入本节，Git 历史
仍保留原文。基线为 `dsh-manual-brake@1.1.0`（`main` @ `60ee935`）与
DSH `0.3.0-rc.4`。

### 9.1 基线问题

1.1.0 的普通结束文案混在一起说了三类不同的事：

| 旧断言 | 实际能证明什么 | 问题 |
| --- | --- | --- |
| `was manually ended by the user` | 插件登记了自己的手动请求并把结果定稿为手动停止 | 把“请求并由插件定稿”说成“工具一定因用户而结束”；上游取消或工具自身错误可能竞争。 |
| `by pressing its End button` | 通常来自停靠条按钮，但 `/stop` 是通用鉴权路由 | UI 细节不必进入模型提示，且并非对所有调用方都成立。 |
| `Its abort signal fired` / `any process ... was asked to stop` | 手动先登记时 controller 确实 abort、工具收到了信号；是否响应由工具决定 | 可改为“插件触发单调用信号”；不能升级成“进程已停止/已清理”。 |
| `do not retry it unless the user explicitly asks` | 普通 End 并未携带禁止重试的选择 | 过度推断用户意图，把一次停止当成长期禁止重试授权。 |
| first-abort / 结构化原因缺失 | 记录只有 `manuallyStopped` 布尔值，`AbortError` 只有通用消息 | 上游取消先到时会覆盖原生结果；提示无法区分手动停止、超时、父级/Agent 取消，也拿不到显式意图/备注。 |

### 9.2 1.2.0 已实现

- **阶段 1：事实性提示 + first-abort。** 默认工具结果与通知只陈述可观察事实
  （用户请求停止、插件触发单调用信号并定稿、取消是协作式、清理未确认、部分
  副作用可能仍在）；去掉动机推断、End 按钮假设与无条件禁止重试。
  `begin()` 观察融合前上游 signal，记录 `firstAbort`；上游先则 `/stop` 返回
  `already_cancelling` 且不生成 manual notice，只有 `firstAbort.source ===
  'manual'` 生成 `manualStopResult`；`finish`/`dispose` 清理监听。
- **阶段 2：可选显式语义。** `src/stop-request.js` 增加枚举/类型/长度校验、
  默认 `stop`、JSON 引用备注与结构化 reason；`/stop` 接受可选 `intent`/`note`；
  Client 每行增加 **Options** 面板（默认不指定、重试、不要重试、可选备注）
  并补齐八语言文案。默认 End 请求体保持只有两个标识符；只有显式选择才附加
  后续陈述，只有显式 `do-not-retry` 才禁止重试。
- **模型重试措辞。** 主模型 `MODEL_RETRY_TEXT` 改为先陈述宿主观察到的长静默
  事实与用户请求结束，再陈述显式重试，避免因果/动机口吻。
- **1.2.0 保留：** `ManualBrakeStopError` / `USER_MANUAL_STOP` 未改；未引入与
  DSH `ABORTED` 的互操作。

### 9.3 未实施与后续方向

- **阶段 3（独立决策）：** 是否增加与 DSH 标准 `ABORTED` 的互操作、结构化
  “既是取消又是 manual-brake 用户请求停止”的字段，或向上游提议原生逐调用取消
  接口。当前仍需 per-call wrapper，因为 DSH `0.3.0-rc.4` 与
  `0.4.0-alpha.1` 公开的 `tools/execute` 合同都没有逐调用取消服务。
- 不根据调用耗时、工具名、End 点击次数或用户沉默推测动机；不把自由文本改写为
  更强命令。
- 设计测试矩阵（已落地于 `test/`）：默认/显式文案；`stop-and-retry` 与
  `do-not-retry` 仅在显式选择时出现；备注引用、转义、trim、280/281 边界与错误
  类型；`/stop` 校验矩阵；上游已中止/上游竞态/manual 先触发后工具抛错；监听
  清理；PTC 嵌套上下文；Client 八语言与无 DOM 契约；空闲停靠条渲染。

## 10. DSH 版本兼容性审计摘要

原审计文件 `docs/DSH-TOOL-CALL-IMPACT.md` 并入本节；它记录的是兼容性调查事实，
不改变运行时行为。§10.1–§10.4 是 0.3.0-rc.4 的原始审计；§10.5 记录 1.3.0 对
DSH 0.4.0-alpha.1 的适配；§10.6 记录 1.4.0 配置面板对 DSH Settings 的接入。

### 10.1 基线

- 2026-12-21 当前安装：`@deepseek-ai/dsh-desktop` 0.3.0-rc.4、
  `@deepseek-ai/dsh-desktop-runtime` 0.3.0-rc.4；`@deepseek-ai/dsh`、`dsh-tools`、
  `dsh-agent-loop`、`dsh-tool-bash`、`dsh-client-ui-tool`、`dsh-jobs` 的已安装
  `package.json` 同为 0.3.0-rc.4。npm registry 的 `latest` 与发布时间
  （2026-12-17T12:17:16.542Z）也指向 rc.4。
- 对照标签：`dsh-v0.3.0-rc.2`（`3c8592f5...`）、`rc.3`（`181d6850...`）、
  `rc.4`（`22a53e17...`）。semver 实测 `^0.3.0-rc.2` 接受 rc.2/rc.3/rc.4，
  不接受 `0.4.0-rc.1`；**在 rc.4 审计时期** `engines.dsh` 保持
  `^0.3.0-rc.2`（1.3.0 已扩展，见 §10.5）。
- 审计基线为插件 1.1.0（`main` @ `60ee935`）。1.2.0 只改取消提示、归因与显式
  停止选项，没有改这里审计的工具执行/取消管线依赖点。1.3.0 随后扩展了
  `engines.dsh` 并针对 0.4.0-alpha.1 做了适配（§10.5）。

### 10.2 rc.4 改了什么

最新 tool-call 相关变化来自回移提交
[`8cf7820f06`](https://github.com/deepseek-ai/deepseek-harness/commit/8cf7820f06dc0df0ef9372864fb1fac4450551ba)
（`fix(bash): backport optional runtime descriptions to DSH 0.3.0`，合并
`d775c59e6c`，发布记录 `8039a8d2a7`）：

| 方面 | rc.3 | rc.4 |
| --- | --- | --- |
| Bash 运行时参数 | `description: string` 必填 | `description?: string`；省略合法，显式空白仍拒绝 |
| 运行时校验 | 调用 `args.description.trim()` | `args.description?.trim()` |
| Bash 调用展示 | 总是传递 `description` / 正文 | `presentBashCall` 仅在存在 `description` 时附带该字段/正文 |
| 模型可见工具 schema | `description` 与 `command` 必填 | **不变**：执行前仍把 `description`, `command` 设为 required |
| DSH 内置工具卡片 | 无 `description` 按 persistent/generic shell | `bash` 且 `meta.cwd` 为绝对路径时识别为一次性 shell，否则仍为 persistent/generic；省略描述的后台 Bash 结果为 job acknowledgement |

- 这是 **`bash` 专属的运行时兼容/展示调整**，不是所有工具的新字段；`pwsh`
  及其他工具没有获得省略规则。模型仍被要求提供 `description`，只有执行/回放
  校验接受省略。插件自己的 `conversation.input.dock` 不经过内置终端卡片模型。
- 差异证据：`git diff --name-only dsh-v0.3.0-rc.3 dsh-v0.3.0-rc.4 -- '*.ts' '*.tsx'`
  仅命中 `packages/shell/tool-bash/src/index.ts` 与
  `packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts`；其余
  为包版本、README/升级说明、测试/快照。`git diff --stat dsh-v0.3.0-rc.2
  dsh-v0.3.0-rc.4 -- packages/core/tools/src packages/core/agent-loop/src
  packages/core/tool-registry-ptc/src` 为空。
- 更早的取消语义调整（`fc6afa97fe`、`09604ac04d`、`9b4b278b3e`、`8eacb684a5`、
  `fb6f430159`、`6a724ffc65`）在 0.3.0 之前已进入 rc.2；0.2.x 的 `ABORTED` /
  `ABORTED_BEFORE_DISPATCH`、审批/Job 错误合同和 PTC signal 传递/清理不是
  rc.4 新变化。

### 10.3 对插件的影响结论

| 插件依赖点 | rc.4 情况 | 结论 |
| --- | --- | --- |
| 列表标题/摘要（`summarizeCallArguments`） | 读取 `description`/`summary`/`title`/`command` 等，缺 `description` 回退 `command` | 无影响 |
| View code 入参（`formatCallInput`） | Bash 显示 `args.command`，`description` 不参与代码提取 | 无影响 |
| 实时输出（`src/live-output.js`） | 要求工具为 `bash`/`pwsh`、`arguments.command` 非空，按 Job `kind`/`label`/`startedAt` 匹配；rc.4 Bash `jobIdentity` 仍为 `kind: 'bash'`, `label: args.command` | 无影响 |
| 单调用结束（`tools/execute` wrapper） | `ToolExecutionPipeline` 仍接受 wrapper 修改 `exec.signal` 并在 body 前融合原始 caller；`error.info`、`additionalContexts`、`tools/post-execute` 合同未变 | 无影响 |
| Client | 只使用 locale/conversation/slots 与自有 HTTP 路由，不导入或读取 DSH 内置终端卡片模型，不依赖 DOM | 无影响 |
| 主模型 End & retry（`src/model-requests.js`） | rc.4 不涉及 `llm/stream`、`Agent.cancel`、`Agent.followup` | 无新增风险 |

### 10.4 审计时期的验证与边界

- 审计时期 `npm test`：31 项通过、0 失败、0 跳过（1.4.0 现为 56 项，见
  [VERIFICATION.md](VERIFICATION.md)）。
- 独立冒烟：用 rc.4 允许的无 `description` 参数
  `{ command: 'echo rc4-omitted-description', run_in_background: false }` 驱动
  插件导出函数；标题与 `detail.code` 回退为命令文本；模拟同一 Bash Job 时
  `detail.output.available === true` 且文本正确。这是插件函数隔离验证，不是
  DSH UI 中真实内置 Bash 调用的端到端验证。
- 审计期间在 rc.4 实例上，一个 `run_code` 调用经 End 被实际中止并返回
  `[manual-brake]` 通知，证明插件已加载、Host `tools/execute` 拦截与单调用
  中止链路生效。
- 未在 rc.4 上重做 PTC 嵌套调用的真实 UI 验证，也未重测主模型 End & retry；
  结论依据核心源码差异、Node 测试与 [VERIFICATION.md](VERIFICATION.md) 中
  rc.2/rc.3 的既有记录。审计期间未改运行时行为。
- 复核方法：读取安装归档 `/dsh/package.json` 与 `@deepseek-ai/*` 版本；获取
  upstream tags 并限定路径做相邻 diff；对照安装源码确认 `description` 可选性、
  最终模型 schema 与 Job identity；运行测试与无 `description` 的 Bash 导出函数
  冒烟。

### 10.5 DSH 0.4.0-alpha.1 适配（1.3.0）

**基线。** 2026-12-24 安装的 Desktop、desktop-runtime 与 `@deepseek-ai/dsh`
CLI 均为 `0.4.0-alpha.1`；此时 npm registry 的 `@deepseek-ai/dsh` `latest`
仍是 `0.3.0-rc.4`。`dsh-manual-brake@1.2.0` 的
`engines.dsh: ^0.3.0-rc.2` 不接受 0.4.0-alpha.1，profile 启动时将其判为
`incompatible-version` 并拒绝加载（`include:manual-brake` 不在活动列表中，
`conversation.input.dock` 也没有插件 occupant）。这是唯一导致 1.2.0 在 0.4 上
不可用的断点。

**版本声明。** 1.3.0 将 `engines.dsh` 改为
`^0.3.0-rc.2 || ^0.4.0-alpha.1`：保留已验证的 0.3 线，并接受 0.4.0-alpha.1 及
同一 minor 线内后续 0.4 版本。DSH 0.4.0-alpha.1 的插件管理器实测接受该范围，
工作区链接版本加载为 `1.3.0`。未为旧版本申请版本豁免，也没有放宽到未验证的
0.5 线。

**升级指南核对。** 读取已安装
`D:\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\docs\upgrade-guide`
中从 0.3.0-rc.4 到 0.4.0-alpha.1 的相邻指南：

- `job-registry-detach`：`JobRegistry` 新增抽象 `detach()`，`JobEvent` 新增
  `detached` 变体，前台 shell Job 以 attached 形式注册。插件不继承
  `JobRegistry`、不穷举 `JobEvent`、也不调用 `detach()`；它只读原始
  `jobs.list(caller)` 与 `jobs.readAt()`，并继续支持 attached 前台 Job（见
  §3.6）。新增回归测试确认带 `attached: true` 的 Job 仍被正确匹配。
- `cordis-event-options`：监听器第三个参数 `prepend` 不再接受布尔简写。插件只
  用 `ctx.on(name, handler)` 注册 `tools/execute` 与 `llm/stream`，没有传入第三
  参数。
- `cordis-associate-colon`：关联服务键由 `.` 改为 `:`，属性访问保持点号。插件
  Host `inject` 只有 `['tools', 'connection']`，脚本使用 `ctx.connection.fetch`
  与 `ctx.get('agents')` / `ctx.get('jobs')`，没有关联服务键字符串需要迁移。
- `agent-carrier`、`agent-request-finish-event`、`auxiliary-models`：
  插件不使用 `agentCarrier` 导出、不监听 `agent/request-error`、也不配置标题/
  Timeline 辅助模型；主模型观察使用未改签名的 `llm/stream`。
- 其余 0.4 指南（workspace 环境/身份、pi-ai 目录、subagent、new-file-preview、
  compaction、forge/worktree、session directory readers、SSH 等）不涉及本插件的
  服务、事件、配置或槽位，未据此改代码。

**源码核对结果。**

| 插件依赖点 | 0.4.0-alpha.1 实际情况 | 1.3.0 处理 |
| --- | --- | --- |
| `tools/execute` wrapper | `ToolDispatchExecution.signal` 仍可由 wrapper 替换；pipeline 在调用工具体前再次将其与捕获的 caller signal 融合，`additionalContexts`/`error.info` 结果通道未变 | 无需改 wrapper 逻辑；实际探针确认调用被跟踪 |
| `llm/stream` 观察 | 事件签名仍为 `(options, next)`，`GenerateOptions.purpose` 仍可省略，`sessionId` 仍携带 | 无需改模型请求跟踪 |
| Agent End & retry | `Agent.status` 仍为 `running`/`idle`；`cancel({ kind: 'user' }, { keepInbox: true })` 与 `followup(message)` 仍在；`AgentCancelCause` 仍有 `user` | 无需改调用，Host 测试继续通过 |
| Client 槽位与本地化 | `conversation.input.dock` 仍是输入框上方的 session list 槽位，`ctx.slots.inject/register` 用法不变；`locale.register(ns, dictionaries)` 仍支持八语言字典对象，`t` 仍为标准 prop | 无代码改动；实际 occupant 为 active |
| Client 样式 token | `--dsh-composer-side-clearance`、`--dsh-composer-card-max-width`、`--dsh-composer-dock-inset`、`--dsw-elevation-panel`、`--dsw-specific-menu`、`--dsw-radius-lg` 等仍存在于 0.4 客户端样式/主题中 | 1.3.0 时无布局改动；后续 primitives 迁移（§4.6）中 Client 仅用这些 composer/主题变量计算 dock 卡片几何与设置行布局，控件样式仍来自 DSH primitives |
| 实时输出 Job | 0.4 前台 `bash`/`pwsh` 以 `attached: true` 注册；原始 `jobs.list(caller)` 仍返回它们，UI roster 与模型 `job_list` 才过滤；`jobIdentity` 的 `kind`/`label: args.command` 与 `readAt` 未变 | 读取原始列表的现有逻辑继续有效；新增 attached Job 回归测试 |

**运行时探针。** 在真实 DSH 0.4.0-alpha.1 实例上，临时在 Host 插件与模型观察
模块写入本地探针日志（验证后已从运行时代码移除），然后执行一个内置 `pwsh`
调用（先输出一行，再等待约 1.6 秒）。探针结果显示：

- `tools/execute` 观察到了这次 `pwsh` 调用（call id
  `call_00_ywg3eipk1q1eh4zl10s2akml`）；
- 约开始后 0.7 秒，原始 `jobs.list(session)` 中已有匹配的
  `kind: "pwsh"`、`attached: true` Job（id `pwsh-f3ac1def9c9c49fe`），
  `readLiveToolOutput` 返回长度为 24 的早期输出，包含
  `manual-brake-0.4-early`，未被截断；
- `llm/stream` 观察到了当前会话主模型请求的开始与结束（探针窗口内 6 次开始、
  5 次结束，最后一次在本轮仍在进行）。

**验证边界。** 这是带临时探针的真实运行时核对，不是 DSH 界面的人工点击或截图；
探针日志在最终提交与发布前被删除，未成为运行时功能。0.4 上的 **Options**
实机点击、真实取消竞态与停靠条截图仍未单独进行，沿用
[VERIFICATION.md](VERIFICATION.md) 的通用未验证列表。安装的其他第三方插件
（如 `dsh-fingerprint-lab`、`dsh-model-request-retry`）仍有各自的引擎警告，与本
插件无关。

### 10.6 配置面板对 DSH Settings / configForms 的接入（1.4.0）

参考已安装的 `dsh-context@0.99.1`：它导出原生 Schemastery Config，将界面偏好
声明为 `.volatile()` 字段，Client 通过 `configForms` 订阅 Host 表单，并以
`plugins.bundle.config`（key 为包名）自绘配置卡片；Host 仅作为 Host 插件提供
`systemPrompt` 等能力。Manual brake 采用同一模式，但本插件的配置只影响自身的
Dock 与 Host detail 读取，不修改系统提示或其他插件。

在已安装 DSH `0.4.0-alpha.1` 上读取的设置接口与实测结果：

- `dsh-settings` 的 `describe()` 只投影 `entry.options.id` 命名空间下的
  `.volatile()` 字段，`autoGenerate` 由 `settings.configure({auto}, ownerFiber)`
  决定；`update`/`replace`/`mutate` 通过 `configEditor` 校验并写 profile，写入
  后再次 `describe()` 才反映新值。`dsh-settings` 的 `schema.ts` 使用
  Schemastery `toJSON()` 投影并在 `docs` 中提示 loose 枚举的校验限制；因此本插件
  的运行时 `configChoice` 对未知/坏值再回退默认。
- 真实 Host 运行时：`cordis_inspect Config.listConfigs` 对
  `dsh-manual-brake` 报 `status: "schema"`，schema 中四个字段均为
  `x-cordis.volatile: true`。只读临时探针的 `settings.describe()` 见
  `ns: "manual-brake"`、`autoGenerate: false`，默认值与
  `CONFIG_DEFAULTS` 一致；探针随后在 DSH 的 HMR 上下文内尝试调用
  `settings.update()`，被 DSH 以 `HMR transactions cannot be nested` 拒绝
  （探针定时器继承 HMR 事务的异步上下文），因此没有把测试值写入 profile。
  该拒绝发生在探针调用方式，真实的 UI 配置写入走 DSH 独立远程请求，不受此上下文
  限制；其客户端调用合同见 §4.7，Host 契约与 UI 状态由自动测试覆盖。
- Client 实时插槽：`cordis_inspect Slots.listSubTree` 的
  `plugins.bundle.config` 中出现 `{registrant: "Uv", key:
  "dsh-manual-brake", priority: 0, active: true}`，`conversation.input.dock`
  中 `manual-brake.active-calls` 仍为 active。插件设置页的客户端
  `configForms` 绑定、原生 `Switch`/`Menu` 即时 `form.set`、Menu 触发器的
  aria/禁用状态与选项、只读/加载/不可用/保存失败呈现、dock 的
  `IconStopFillRegular` 头部/纯文本空态、行内按钮防折行与摘要省略规则、与
  primitives 伪件树、40 条白名单平铺规则（DOCK 25 + CONFIG 15）与 1 条 ≤520px
  行 gap 覆盖、八语言键集合由 `test/client-contract.test.js` 覆盖。

### 10.7 DSH 0.4.0-rc.1 原生界面原语与作用域布局（Unreleased）

0.4.0-rc.1 起，DSH 的共享控件统一由 `@deepseek-ai/dsh-client-ui-primitives` 提供；
官方插件页（`dsh-client-ui-settings-shell`、`-agent-loop` 等）只从该包取控件。
本插件在 factory 内 `require('@deepseek-ai/dsh-client-ui-primitives/client')`——
它由页面模块表作为隐式 baseline external 提供，不打包副本；`engines.dsh` 收紧为
`^0.4.0-rc.1`（0.3 线和 0.4.0-alpha.1 没有该包，不再支持）。最终形态：

- **停靠条**使用 `DisclosureRow`/`Button`/`Tag`/`CodeBlock`/`Input`/`Menu`/
  `FailureNotice`；头部用原生红色 `IconStopFillRegular`（16px，包在
  `.dsh-mb-head-icon`，颜色 `--dsw-alias-state-error-primary`）替代 `StateDot`，
  空闲行恢复纯文本 `span`。`DOCK_CSS` 保留 25 条作用域规则，恢复原 dock 卡片
  宽度/居中/圆角/背景/阴影/padding，以及行内布局、options/detail 包裹层；
  行内 `Button` 通过 `.dsh-mb-row .dsh-mb-row-action{flex:none;white-space:nowrap}`
  保持图标+文字单行（实测窄行曾把“查看代码/选项/结束”拆成竖排），摘要由
  `.dsh-mb-summary` 单行省略。`DisclosureRow` 自带样式在存在 `headerAccessory` 时
  把标题行设为 `flex: 0 1 auto`（按内容收缩），导致不同长度摘要的运行行按钮不在同一
  右边缘；新增 `.dsh-mb-row [data-disclosure-header][data-has-accessory] > [data-disclosure-row]{flex:1 1 auto;min-width:0}`
  让标题行填满 header，所有行的操作按钮统一靠右对齐（`min-width:0` 保留摘要省略）。
- **配置页**使用原生 `Switch`（两个 show/hide 字段）与 `Menu`（两个枚举字段；
  `portal`、键盘与焦点由 primitive 负责），Menu 的 anchor 是一个 token 化的
  紧凑 `<button>`（32px 高、约 140px 宽、两端对齐、`--dsw-radius-md` 圆角、
  `--dsw-alias-bg-layer-1` 背景、`--dsw-alias-border-l4` 边框、
  `IconChevronDownOutlineRegular`）。v1 的 `SettingsForm`/`SettingsFormModel`/
  `SettingsValueField` 与显式 Save/Reset 栏因破坏原紧凑两栏观感而移除；恢复原
  分组标题、分隔线、两栏行与底部灰色自动保存说明，所有更改直接经
  `settingsStore.set → form.set` 即时保存。`CONFIG_CSS` 保留 16 条（15 条平铺
  规则 + 1 条 ≤520px 行 gap 覆盖）；v3 统一规范下分组为 flex column gap:10px，
  说明与 footer 使用 12/18 `label-tertiary`，容器/标题/标签/触发器 token 已对齐。
- **样式边界**：仅保留白名单 `dsh-mb-*` 作用域布局 CSS（`DOCK_CSS` 25 条 +
  `CONFIG_CSS` 15 条平铺规则 + 1 条 ≤520px `@media` gap 覆盖），只引用 `--dsh-*` /
  `--dsw-*` 变量，无硬编码颜色、无
  `::before`/`::after`，不恢复旧自绘开关、自绘 SVG 或原生 `<select>`。官方
  TodoPanel/QueueDock 同样是 primitives + 自有 CSS Module。
- 交互差异（intent 改为 `Menu`、原生 CodeBlock 等）与 v1→v2 的调整见
  `CHANGELOG.md` 的 `[Unreleased]` 与 `docs/VERIFICATION.md`。

### 10.8 设置页风格统一 v3（2026-12-28）

按 `SETTINGS-STYLE.md`（用户插件设置页统一规范 v3）审计 ConfigPage：容器
960px/padding 4px 0、h3 16/600/24/letter-spacing .01em、相邻分组 18px +
border-l2、两栏行 gap:24px/padding:10px 0、行标签 14/400/22 label-primary、
footer 12/18 label-tertiary（错误 error token）、原生 Switch、32px 高 Menu
触发器（`--dsw-radius-md` / `--dsw-alias-border-l4` /
`--dsw-alias-bg-layer-1` / `IconChevronDownOutlineRegular`）均已符合。最小修正
三处：新增 `.dsh-mb-config-group{display:flex;flex-direction:column;gap:10px}`；
将 `.dsh-mb-config-note` 颜色由 `label-secondary` 改为 `label-tertiary`（保持
12/18）；新增 `@media (max-width:520px){.dsh-mb-config-row{gap:14px}}` 与其余插件
一致。未改动原生 primitives、红色 `IconStopFillRegular` 头部、右对齐规则、行为、
data/aria 与多语言。契约守卫现允许 40 条平铺规则（DOCK 25 + CONFIG 15）和唯一
一条 `@media` 行 gap 覆盖，并逐项断言容器/分组/标题/分隔线/行/标签/说明/
footer/触发器 token。`node --check client.js` 通过；`npm test` 77 passed /
0 failed。本次未在真实浏览器重新截图（仅 CSS 排版微调），由 Lead 实机确认。

## 11. 文档职责

| 文件 | 受众与职责 |
| --- | --- |
| [README.md](../README.md) / [README.zh.md](../README.zh.md) | 新使用者手册：安装、界面、怎么用、限制与故障排查。不包含内部架构、接口或测试合同。 |
| **本文档 `docs/DESIGN.md`** | 维护者/贡献者：设计目标与非目标、架构、内部合同、决策依据、安全设计、历史分析与兼容性审计。 |
| [VERIFICATION.md](VERIFICATION.md) | 测试命令结果、加载/槽位核对、真机用户操作记录与尚未验证的边界；只记事实证据，不复述设计目标。 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | 本地开发环境、检查命令、PR/提交约定；要求先遵循本文档的设计约束，但不重复其内容。 |
| [SECURITY.md](../SECURITY.md) | 漏洞报告流程与面向用户的安全承诺/范围；技术安全设计细节见本文档 §8。 |
| [CHANGELOG.md](../CHANGELOG.md) | 面向使用者的版本变化摘要，不记录模块/字段级内部实现。 |

维护规则：改变设计目标、内部合同或重要行为取舍时更新本文档；只改实现细节时
保持本文档与代码一致。用户可见用法变化同步更新两版 README 与 CHANGELOG；
测试/真机证据更新 VERIFICATION。不要把架构说明、API 路由、字段表、模块清单或
测试契约重新加回 README。
