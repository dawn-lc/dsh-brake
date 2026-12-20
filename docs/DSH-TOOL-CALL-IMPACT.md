# DSH tool-call 版本影响审计（0.3.0-rc.4）

> 状态：调查记录，不改变插件运行时行为。结论基于当前安装的 DSH Desktop、npm registry 与 `deepseek-harness` 公开 Git 历史。
>
> 调查基线：`dsh-manual-brake@1.1.0`（`main` @ `60ee935`）；DSH `0.3.0-rc.4`。
>
> 后续说明：`dsh-manual-brake@1.2.0` 仅按 `CANCELLATION-NOTICE.md` 调整取消提示、first-abort 归因与显式停止意图/备注，不改动这里审计的工具执行/取消管线依赖点；本审计的版本影响结论仍然适用。

## 摘要

- 当前安装的 DSH Desktop 与 npm `latest` 都是 **`0.3.0-rc.4`**。
- 与 tool call 有关的最新变更发生在 **`0.3.0-rc.4`**：提交 [`8cf7820f06`](https://github.com/deepseek-ai/deepseek-harness/commit/8cf7820f06dc0df0ef9372864fb1fac4450551ba) 将 #10715 的“Bash 运行时允许省略 `description`”回移到 0.3.0 分支。
- 该变更只涉及**内置 `bash` 的调用入参校验、展示字段，以及 DSH 内置 `ui-tool` 终端卡片的识别**，不涉及通用 `tools/execute` 执行管线或取消协议。
- `packages/core/tools/src`、`packages/core/agent-loop/src`、`packages/core/tool-registry-ptc/src` 在 `dsh-v0.3.0-rc.2` 与 `dsh-v0.3.0-rc.4` 之间没有源码差异。因此若把“tool_call 逻辑”理解为通用工具执行/取消管线，插件声明支持的 `rc.2`–`rc.4` 范围内没有这类变化。
- 插件 `engines.dsh: ^0.3.0-rc.2` 按 semver 接受 `rc.2`、`rc.3`、`rc.4`；**rc.4 无需修改插件源码**。

## 版本基线

### 已安装与已发布版本

从当前安装的 `D:\DeepSeek Harness\resources\app.asar` 读取：

- `/package.json`：`@deepseek-ai/dsh-desktop` `0.3.0-rc.4`。
- `/dsh/package.json`：`@deepseek-ai/dsh-desktop-runtime` `0.3.0-rc.4`。
- `@deepseek-ai/dsh`、`dsh-tools`、`dsh-agent-loop`、`dsh-tool-bash`、`dsh-client-ui-tool`、`dsh-jobs` 的已安装 `package.json` 均为 `0.3.0-rc.4`。

`npm view @deepseek-ai/dsh version dist-tags.latest` 返回 `0.3.0-rc.4`；registry 的 `time` 显示该版本发布时间为 2026-12-17T12:17:16.542Z。

### 对照的 DSH 标签

| 标签 | 提交 |
| --- | --- |
| `dsh-v0.3.0-rc.2` | `3c8592f5417a5cb74e52832ac656260f3a3b58ee` |
| `dsh-v0.3.0-rc.3` | `181d6850adc0aee018af2e4d66def7f42f23e3be` |
| `dsh-v0.3.0-rc.4` | `22a53e17f6b4c38096bfa655da76c46f2f9887b3` |

semver 实测：`^0.3.0-rc.2` 接受 `0.3.0-rc.2`、`0.3.0-rc.3`、`0.3.0-rc.4`，不接受 `0.4.0-rc.1`。插件 [`package.json`](../package.json) 无需为此调整引擎范围。

## `0.3.0-rc.4` 具体改了什么

变更来源：

- 原始改动：上游 #10715；回移提交 [`8cf7820f06`](https://github.com/deepseek-ai/deepseek-harness/commit/8cf7820f06dc0df0ef9372864fb1fac4450551ba)（`fix(bash): backport optional runtime descriptions to DSH 0.3.0`）。
- 合并：`d775c59e6c`（PR #10729）；发布记录：`8039a8d2a7`（`release(dsh): 0.3.0-rc.4`）。
- 相关上游源码：[tool-bash/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/shell/tool-bash/src/index.ts)、[terminal-card-model.ts](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts)。

| 方面 | rc.3 行为 | rc.4 行为 |
| --- | --- | --- |
| Bash 运行时参数类型 | `description: string` 必填 | `description?: string` 可省略 |
| Bash 运行时校验 | 调用 `args.description.trim()`；缺失/空白都不合法 | 使用 `args.description?.trim()`；**省略**合法，显式空白仍拒绝 |
| Bash 调用展示 | 总是传递 `description`；后台卡片总有正文 `content` | `presentBashCall` 仅在存在 `description` 时附带该字段/正文 |
| 模型可见工具 schema | `description` 和 `command` 必填 | **不变**：返回工具前仍把 `required` 设为 `['description', 'command']` |
| DSH 内置工具卡片 | 无 `description` 一律按 persistent/generic shell 处理 | `bash` 且 result `meta.cwd` 为绝对路径时识别为一次性 shell；否则仍按 persistent/generic。省略描述的后台 Bash 结果显示为 job acknowledgement |

要点：

1. 这是 **`bash` 专属的运行时兼容/展示调整**，不是所有工具或通用工具协议的新字段。`pwsh` 及其他工具没有因此获得运行时省略规则。
2. 模型仍被要求提供 `description`；只有执行/回放校验接受省略。
3. 受影响最明显的是 DSH 自己的工具卡片；插件自己的 `conversation.input.dock` 不经过 `@deepseek-ai/dsh-client-ui-tool` 的终端卡片模型。

## 版本差异证据

- `git diff --name-only dsh-v0.3.0-rc.3 dsh-v0.3.0-rc.4 -- '*.ts' '*.tsx' | grep -v '\.spec\.'` 仅得到：
  - `packages/shell/tool-bash/src/index.ts`
  - `packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts`
- 剩余 `rc.3 → rc.4` 差异是包版本、README/升级说明、测试和快照；没有第二个工具运行时功能变更。
- `git diff --stat dsh-v0.3.0-rc.2 dsh-v0.3.0-rc.4 -- packages/core/tools/src packages/core/agent-loop/src packages/core/tool-registry-ptc/src` 输出为空。

广义的取消语义在 0.3.0 之前已调整完毕，并已包含在 rc.2 中。以下是相关提交及其首次包含于公开发布 tag 的位置，供区分历史变化：

| 提交 | 首次包含于 | 主题 |
| --- | --- | --- |
| `fc6afa97fe` | `dsh-v0.2.2-rc.2` | 分类已启动工具主体抛出的取消 |
| `09604ac04d` | `dsh-v0.2.2-rc.2` | 收紧取消、审批、Job 错误契约 |
| `9b4b278b3e` | `dsh-v0.2.3-alpha.1` | 分类 `tools/execute` wrapper 抛出的取消 |
| `8eacb684a5` | `dsh-v0.2.3-alpha.4` | 无 message 的取消原因映射为 `tool call aborted` |
| `fb6f430159`、`6a724ffc65` | `dsh-v0.3.0-alpha.1` | PTC binding/evaluation 的 AbortSignal 传递与清理 |

## 对 `dsh-manual-brake` 的影响

| 插件依赖点 | rc.4 下的情况 | 结论 |
| --- | --- | --- |
| 调用列表标题/摘要（[`src/brake.js`](../src/brake.js) `summarizeCallArguments`） | 依次读取 `description`、`summary`、`title`、`command` 等字段；缺 `description` 会落到 `command`。 | 无影响 |
| “查看代码”入参（[`src/brake.js`](../src/brake.js) `formatCallInput`） | Bash 直接显示 `args.command`；`description` 不参与代码/命令提取。 | 无影响 |
| 实时输出（[`src/live-output.js`](../src/live-output.js)） | 只要求 `toolName` 为 `bash`/`pwsh`、`arguments.command` 非空，并按 `jobs.list` 的 `kind`、`label`、`startedAt` 配准。rc.4 的 Bash `jobIdentity` 仍为 `kind: 'bash'`、`label: args.command`。 | 无影响 |
| 单调用结束（[`index.js`](../index.js) 的 `tools/execute` wrapper） | rc.4 的 `ToolExecutionPipeline` 仍接受 wrapper 修改 `exec.signal`，并在 body 前与原始 caller signal 融合；`error.info`、`additionalContexts`、`tools/post-execute` 契约未变。 | 无影响 |
| 客户端（[`client.js`](../client.js)、[`package.json`](../package.json)） | 只注入 locale、conversation、slots，使用自有 `conversation.input.dock` 子树和自有 HTTP 路由；不导入或读取 DSH 内置 `ui-tool` 的终端卡片模型，不依赖 DOM。 | 无影响 |
| 主模型请求“结束并重试”（[`src/model-requests.js`](../src/model-requests.js)） | rc.4 变更不涉及 `llm/stream`、`Agent.cancel` 或 `Agent.followup`。 | 无新增风险 |

调查期间，在当前安装的 rc.4 实例上，一个 `run_code` 调用经 End 被实际中止，并以插件的 `[manual-brake]` 通知返回；这证明插件已加载、Host 的 `tools/execute` 拦截和单调用中止链路在该路径上生效。

## 验证记录与边界

- `npm test`：31 项通过，0 失败，0 跳过。
- 独立冒烟：以 rc.4 允许的无 `description` 参数 `{ command: 'echo rc4-omitted-description', run_in_background: false }` 驱动插件实际导出函数。调用列表标题、`detail.code` 均回退为命令文本；模拟同一 Bash Job 时 `detail.output.available` 为 `true` 且文本正确。
- 该冒烟是插件函数的隔离验证，不是 DSH UI 中真实内置 Bash 调用的端到端验证。
- 未在 rc.4 上重新做 PTC 嵌套调用的真实 UI 验证，也未重新实测主模型“结束并重试”；这些路径依据核心源码差异、Node 测试以及 [VERIFICATION.md](VERIFICATION.md) 中 rc.2/rc.3 的既有记录。
- 本次审计未修改插件的运行时代码、配置或依赖。

## 复核方法

1. 读取安装归档中的 `/dsh/package.json` 与 `@deepseek-ai/*` 包版本。
2. 获取 `deepseek-ai/deepseek-harness` 的 tags；对相邻版本运行 `git diff --name-only` / `git diff --stat`，并限制到工具、Agent loop、PTC、LLM 与前端 tool-card 路径。
3. 对照已安装源码而非仅看版本号，确认 `description` 的可选性、最终模型 schema 与 Job identity。
4. 插件侧运行 `npm test`，再用无 `description` 的 Bash 参数做导出函数冒烟。
