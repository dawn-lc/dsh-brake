# 取消后提示语的语义与归因：现状分析与改进方案

> 状态：**已在 `dsh-manual-brake@1.2.0` 实现**（2026-12-21）。本文保留原始设计分析，并在开头补充实现落点；当前运行时代码发送中性的取消事实提示，并支持显式意图与用户备注。
>
> 原始分析基线：`dsh-manual-brake@1.1.0`（`main` @ `60ee935`），DSH `0.3.0-rc.4`。

## 摘要

当前实现把三件不同的事写进了同一条模型提示：

1. **机械事实**：插件自己的 `AbortController` 是否发出了中止。
2. **原因归因**：是用户点击 End 导致结束，还是上游超时、父级取消或 Agent 取消先发生。
3. **用户意图**：用户是想永久放弃，还是只想现在停下、之后修复并重试。

普通 **End** 能直接表达的只有“用户请求停止当前调用”。它既不能证明该调用一定因这次请求而结束，也没有说明用户为什么停止、是否允许重试。建议默认只注入中性的可观察事实；把原因、备注和后续意图改成显式、可选的结构化停止请求；同时记录第一个中止源，避免把上游取消误归因给用户。

## 实现落点（1.2.0）

- 默认工具结果与持久 notice 已改为事实叙述：普通 End 不再声称用户为何停止、不出现 End 按钮假设、不包含无条件的“不要重试”。它说明用户在请求停止、插件触发了单调用信号并把结果定稿为用户请求的停止，同时保留“取消是协作式的、清理未确认、可能有部分副作用”的提醒。
- `src/brake.js` 在 `begin()` 观察融合前的上游 signal，记录 `firstAbort`（`upstream` 或 `manual`）。上游已中止或先触发时，`/stop` 返回 `409 already_cancelling`，不设置 `manuallyStopped`、不注入 manual notice；Host 只对 `firstAbort.source === 'manual'` 的路径生成 `manualStopResult`。`finish()`/`dispose()` 会移除上游监听。
- 新增 `src/stop-request.js`：`/stop` 接受可选 `intent`（`stop`、`stop-and-retry`、`do-not-retry`）和 `note`（去除首尾空白后最多 280 字符的字符串），非法值返回 `400 invalid_request`。结构化请求以 `reason.stopRequest` 附在传给 `controller.abort()` 的 `AbortError` 上；保留 `name = 'AbortError'`，请求包含 `version: 1`、`requestId`、`origin`、`actor`、`intent`、可选 `userNote`、`requestedAt`。
- 客户端每行新增 **选项 / Options**：可选择“不指定（默认）/ 重试这次调用 / 不要重试这次调用”，并填写可选备注；只有显式非默认意图与非空备注才随 End 发送，八种语言均有对应 UI 文案。默认 End 请求体仍只有 `sessionId` 与 `callId`。
- 只有显式 `stop-and-retry` 才出现“用户明确要求停止并重试，重试是新动作、前次副作用仍未确认”；只有显式 `do-not-retry` 才出现“用户明确要求除非再问否则不要重试”。备注作为 `User-supplied reason (quoted)` 原文引用；无备注时为 `User-supplied reason: none.`。默认无后续意图时为 `Requested follow-up: none stated.`。
- `MODEL_RETRY_TEXT` 同步改为先陈述宿主观察到的长静默事实，再陈述用户明确请求重试，避免因果口吻。
- 结果码 `ManualBrakeStopError` / `USER_MANUAL_STOP` **保持不变**（未执行“结果码统一”的第三步）。`npm test` 在 1.2.0 为 48 项通过；测试覆盖默认/显式文案、`userNote` 转义与限长、矩阵式 `/stop` 校验、上游已中止与上游竞态、manual 先触发后工具抛错、监听清理，PTC 嵌套上下文转发，以及停靠条空闲时常驻显示的契约。

## 当前实现

- Host wrapper：[`index.js`](../index.js) 监听 `tools/execute`，为每次调用创建独立的 `AbortController`，把上游 signal 与它融合后赋给 `exec.signal`。`next()` 返回或抛错时，只要 `record.manuallyStopped` 为真，就改用 `manualStopResult(record)`。
- 状态与取消原因：[`src/brake.js`](../src/brake.js) 的 `stopRecord` 设置 `manuallyStopped = true` 并调用 `record.controller.abort(createStopReason())`。`createStopReason()` 只创建一个 `name = 'AbortError'` 的通用 Error。
- 模型提示：[`src/protocol.js`](../src/protocol.js) 的 `manualStopMessage` 生成工具结果正文，`manualStopContext` 生成随 `additionalContexts` 注入的持久 notice。
- 请求入口：[`src/routes.js`](../src/routes.js) 的 `POST /stop` 目前只接收并校验 `sessionId`、`callId`。

### 当前措辞逐项判断

| 当前断言 | 实际能证明什么 | 评价 |
| --- | --- | --- |
| `was manually ended by the user` | 插件记录到了自己的手动停止请求，并把结果定稿为手动停止 | 混淆了“请求停止并由插件定稿”与“工具一定因用户而结束”；上游取消或工具自身错误可能竞争 |
| `by pressing its End button` | 通常来自控制条按钮，但 `/stop` 是通用已鉴权路由 | UI 细节不必进入模型提示，且并非对所有调用方都成立 |
| `Its abort signal fired` | 手动停止先成功登记时，插件的 controller 确实被 abort；融合 signal 随后触发 | 基本事实，可保留为“插件触发了单调用中止信号” |
| `any process it had started was asked to stop` | 工具收到了 abort signal；是否响应、何时静止由工具决定 | 用词 `asked` 较谨慎，可保留；不能升级为“进程已停止/已清理” |
| `do not assume it completed or that partial side effects were undone` | 取消是协作式的，无法从信号推断副作用清理 | 合理的认识论谨慎，建议保留或写成中性说明 |
| `do not retry it unless the user explicitly asks` | 普通 End 没有携带“不要重试”的选择 | **过度推断用户意图**；把一次停止操作当成长期禁止重试的授权 |

## 主要问题

### 1. 从停止动作推导用户动机

用户可能因命令卡住、耗时过长、参数要改、误点或改变主意而停止。普通 End 只应产生“停止当前调用”的效果。禁止重试、建议重试或解释用户为什么停止，都需要独立证据；前两者应来自显式意图，后者只能来自用户备注。

### 2. 没有记录 first-abort，归因存在竞态

`BrakeRecord` 只有 `manuallyStopped` 布尔值，没有记录上游 signal 是否已经先中止。一种可能的时序是：

1. 上游超时、Agent 取消或父程序取消先触发 `upstream.abort()`。
2. 调用尚未从活动表移除，wrapper 还没走到 `finally`。
3. 用户点击 End，`/stop` 仍找到活动记录并设置 `manuallyStopped = true`。
4. wrapper 返回或捕获时，`record.manuallyStopped` 为真，于是原生取消结果被 `manualStopResult` 覆盖。

最终模型看到“用户手动结束”的叙述，但实际首个中止源可能是超时或父级取消。即使手动确实先发生，工具主体也可能在观察到 abort 前后因独立错误结束；插件能准确声称的是“用户请求了停止，插件把本轮工具结果定稿为手动停止”，而不是完整的因果解释。

### 3. 机器可读的取消原因过于单薄

`AbortSignal.reason` 当前只有通用 `AbortError`。工具、诊断、后续策略和提示渲染器无法区分手动停止、上游超时、父级取消、Agent 取消，也拿不到显式用户备注或意图。由于提示渲染直接读取布尔标志，任何新语义都难以单点演进。

### 4. 自定义结果码需要与标准取消语义协调

DSH 对已分派后的取消使用 `AbortError` + `ABORTED`（未进入分派为 `ABORTED_BEFORE_DISPATCH`），正文是中性的 `Error: tool call aborted`。插件使用 `ManualBrakeStopError` / `USER_MANUAL_STOP` 作为稳定的专用身份；这有利于识别 manual-brake，但只认识 DSH 标准取消码的消费者可能不把它归类为取消。该合同变更影响测试、文档和下游消费者，应与本次文案/归因修复分开决策，不应顺手改掉。

## DSH 已提供的可用基础能力

基于 DSH `0.3.0-rc.4` 的 `dsh-tools`、`dsh-agent-loop` 源码：

- 工具失败的 `ToolExecutionFailure` 支持 `error.info { name, code, reason? }`、模型可见 `content` 和可持久传递的 `additionalContexts`。
- 取消分类为 `ABORTED` / `ABORTED_BEFORE_DISPATCH`，并保留工具/包装器抛出的部分原因。DSH 的 `tools/execute` 会重新融合原始 caller signal，不能靠替换 signal 解除上游取消。
- Agent 级取消具有结构化原因，源码中的闭合联合为 `user`、`parent`、`disposed`、`hook`（可带 `reason`）。这是 Agent 回合级取消；插件当前的单个工具停止是自己的 wrapper controller，不应冒充 Agent 级 `cancel()`。
- `AbortSignal.reason` 可以携带结构化 cause；现有代码没有利用这一点。
- 按 DSH 字段注释，`ToolErrorInfo.reason` 是保留在持久投影中的原始用户可见细节，**不进入模型正文**。因此需要模型读到的备注仍需进入 `content` 或 `additionalContexts`。

## 建议方案

### 1. 默认 End 只报告事实，不解释动机

建议默认工具结果正文改为：

```text
Error: Tool call "bash" was stopped at the user's request before a usable result was returned.
Cancellation is cooperative; cleanup is not confirmed and partial side effects may remain.
```

建议默认持久 notice 改为：

```text
[manual-brake] Cancellation notice
Tool: "bash"
Call ID: "call-..."
Session: "session-..."
A user stop was requested through manual-brake while this call was active.
The plugin fired the per-call abort signal and finalized the call as a user-requested stop.
Process cleanup is not confirmed; partial side effects may remain.
User-supplied reason: none.
Requested follow-up: none stated.
```

相较现文案的变化：

- 不说“按下了 End 按钮”，只说明 manual-brake 收到停止请求。
- 使用 `finalized ... as a user-requested stop`，区分插件的定稿结果与工具自身的因果、清理确认。
- 不出现“不要重试”。保留“可能有部分副作用”的谨慎表述。
- 明确区分“用户给出的原因”和“请求的后续动作”是否为空。
- 模型可见文本继续用简洁英文；UI 文案继续使用八种 locale 字典。

### 2. 将原因/意图做成显式、可选的结构化停止请求

建议 Host 内部与将来 `/stop` 的可选请求体采用独立的数据模型：

```js
const stopRequest = {
  version: 1,
  requestId,
  origin: 'manual-brake',
  actor: 'user',
  intent: 'stop',            // 'stop' | 'stop-and-retry' | 'do-not-retry'
  userNote: undefined,       // 仅用户显式填写的内容
  requestedAt,
}
```

约定：

- 普通 End 默认 `intent: 'stop'`，不传备注。**`stop` 不等于 `do-not-retry`。**
- 只有界面上明确选择“重试这次调用”时才使用 `stop-and-retry`；只有用户明确选择“不要重试这次调用”时才使用 `do-not-retry`。实现放在每行的 **选项** 面板中，而不是默认 End 按钮的隐含行为里。
- 不根据调用耗时、工具名、End 点击次数或用户沉默推测动机。
- `userNote` 是可选纯文本，应限长（例如 280 字符）、去除首尾空白、保留原文并明确标注为用户提供；不要让任意对象进入持久日志。
- `/stop` 可接受可选 `intent`/`note` 并严格校验枚举、类型和长度；缺省仍表示单纯停止。客户端可以在先不做新按钮的情况下继续只发送现有两个 id。
- 将 `stopRequest` 附在传给 `controller.abort(reason)` 的 `AbortError` 上（例如作为 `cause` 或结构化属性），同时保持 `name = 'AbortError'` 供协作式工具和 DSH 分类使用。提示渲染器只根据该结构生成文本，不再从单个布尔值猜测。

### 3. 按显式意图渲染附加语句

无备注、无后续意图时只发送上一节的默认文本。其他情况只追加对应的明确事实：

| 显式输入 | 建议追加的模型可见内容 |
| --- | --- |
| `intent: 'stop-and-retry'` | `Requested follow-up: the user explicitly asked to stop this call and retry it.` 可加中性安全提醒：`A retry is a new action; do not assume the previous attempt produced no side effects.` |
| `intent: 'do-not-retry'` | `Requested follow-up: the user explicitly asked not to retry this call unless they ask again.` |
| `userNote: "命令卡住了"` | `User-supplied reason (quoted): "命令卡住了"`。只作为用户陈述引用，不据此推断是否应重试。 |

若同时有显式备注和意图，分别渲染；不要将自由文本改写成更强的命令。

### 4. 记录 first-abort，区分请求、原因和最终定稿

建议 `begin(exec)` 在挂接 wrapper 时同时观察上游 signal：

- 若进入时 `upstream.aborted` 已为真，直接记录首次来源为 `upstream`。
- 否则为上游 signal 注册一次 `abort` 监听；首次回调时若 `record.firstAbort` 尚未设置，则记录 `{ source: 'upstream', at, reason }`。
- `stopRecord` 仅在尚无 `firstAbort` 时记录 `{ source: 'manual', at, request }` 并 abort 自己的 controller。若上游已先中止，拒绝为手动：例如 HTTP 409 返回 `already_cancelling`，不生成 manual notice。
- 只允许 `firstAbort.source === 'manual'` 的路径生成 `manualStopResult`。上游先中止时返回原生结果或原样抛错，让 DSH 报标准的 `ABORTED`/`ABORTED_BEFORE_DISPATCH` 及真实原因。
- 若手动先中止、之后上游或父级也中止，仍以首次来源归因，但可另存后续信号供诊断；不要把它们误写成最初原因。若工具在手动请求后自行失败，最终正文只声称“用户请求停止且插件定稿为手动停止”，不声称 abort 是工具失败的根因。
- `finally` 清理时移除自己添加的上游监听，避免已完成调用残留引用。

这比事后读取 `fused.signal.reason` 更明确：first-abort 状态由插件在注册监听时确定，结果构造与提示渲染只读这一处事实源。

### 5. 与主模型请求的 End & retry 区分

主模型请求行的 **End & retry** 是明确的双重操作：用户同时选择了停止静默请求和追加显式重试指令。因此 [`src/protocol.js`](../src/protocol.js) 的 `MODEL_RETRY_TEXT` 声称用户要求重试有直接依据。它不应与普通工具 End 共用“用户不想重试”的推断；若统一风格，可把其中的长时间静默表述为宿主观察到的 idle 事实，再单独陈述用户明确请求的重试。

### 6. 结果码的后续演进（独立决策）

- 近期应保留 `ManualBrakeStopError` / `USER_MANUAL_STOP`，落实 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 的现有设计规则，避免把语义修正和持久合同破坏混在一次改动里。
- 中期可评估增加结构化区分字段，让消费者同时知道“这是取消”和“这是 manual-brake 的用户请求停止”，而不是二选一。
- 更长期由 DSH 提供逐调用的公开取消入口或标准化 cancellation envelope；插件委托原生取消和结果表示，仅通过 `additionalContexts` 补充 manual-brake 事实。当前 DSH 的 `tools/execute` 文档没有这样的公开逐调用取消服务，因此现阶段仍需 per-call wrapper。

## 建议落地顺序

1. **先做低风险修复（1.2.0 已完成）：** 改写 `manualStopMessage`/`manualStopContext` 为事实叙述；移除无条件禁止重试；在 registry 记录 first-abort，只有 manual 先发生才归因。此阶段不改 `/stop` 的请求形状，也不改专用错误码。
2. **再增加可选语义（1.2.0 已完成）：** 扩展 `/stop` 校验与 UI，允许显式后续意图和用户备注；增加相应八种 locale 的 UI 文案。没有输入时保持事实叙述。
3. **最后评估合同统一（尚未实施）：** 根据实际消费者决定是否增加与 DSH `ABORTED` 的互操作或向上游提议原生逐调用取消接口；1.2.0 保留专用错误码。

### 测试清单

- 普通 End：正文/notice 表达“用户请求停止、插件定稿”，不包含 “do not retry”、用户动机或按钮假设。
- `stop-and-retry`：只有显式意图才出现重试请求，并保留副作用不确定提醒。
- `do-not-retry`：只有显式选择才禁止自动重试。
- `userNote`：原样引用、限长、空白/超长/错误类型校验；不会被解释成未提供的意图。
- first-abort：上游先已中止或先于 `/stop` 触发时，`/stop` 返回冲突，不覆盖原生取消、不注入 manual notice；manual 先触发才产生手动结果。
- manual 先触发后工具自身失败：不声称 abort 是根因；清理监听无泄漏。
- PTC 嵌套子调用仍通过 `additionalContexts` 向拥有者传递同一结构化事实。
- 原有测试中写死旧文案的断言（如 [`test/brake.test.js`](../test/brake.test.js)、[`test/host.test.js`](../test/host.test.js)）随文案更新；改动前基线为 31 项，1.2.0 落地后为 48 项通过。

## 相关文档

- [DSH tool-call 版本影响审计](DSH-TOOL-CALL-IMPACT.md)
- [架构与现有失败模式](ARCHITECTURE.md)
- [真实验证记录与限制](VERIFICATION.md)
