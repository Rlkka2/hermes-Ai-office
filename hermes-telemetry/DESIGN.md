# Hermes Telemetry 插件设计说明

## 目标

插件负责把 Hermes 官方 Plugin Hooks 转换为稳定、版本化的遥测事件。第一阶段以本地可靠存储为主，HTTP 后端为可选能力。

## 边界

- 不修改 Hermes 核心代码。
- 不在 Hook 回调内等待远程服务。
- 不默认采集完整对话、完整工具结果或文件内容。
- 不把 Hermes 的 Session 直接等同于一次任务。
- 不提供前端、Node.js 接收端和 PostgreSQL 服务。

## 数据流

```text
Hermes Plugin Hook
  -> Hook 参数兼容层
  -> Run/Session 关联
  -> 统一事件封装
  -> 递归脱敏与内容摘要
  -> SQLite 持久队列
  -> JSONL 可读镜像
  -> 后台批量 HTTP Sender（可选）
```

## 生命周期映射

| Hermes Hook | 标准事件 | 说明 |
|---|---|---|
| on_session_start | session.started | 新 Session 首次创建 |
| pre_llm_call | run.started | 每个 `run_conversation()` 轮次开始 |
| pre_tool_call | tool.started | 工具执行前 |
| post_tool_call | tool.finished | 工具执行完成，包含耗时和结果摘要 |
| post_llm_call | run.output_created | 成功轮次产生最终回复 |
| on_session_end | run.ended | 每个轮次结束，不代表 Session 被销毁 |
| on_session_finalize | session.finalized | Session 身份销毁前最后通知 |
| on_session_reset | session.reset | Gateway 换入新的 Session ID |
| subagent_stop | subagent.finished | 子 Agent 结束 |
| pre_approval_request | approval.requested | 危险命令等待审批 |
| post_approval_response | approval.responded | 审批完成或超时 |

## Run ID 策略

Hermes 的高层 Hook 主要提供 `session_id`，没有统一的产品级 `run_id`。插件在 `pre_llm_call` 时生成 UUID，并在内存中维护 `session_id -> run_id`。如果工具 Hook 先于可关联的 `pre_llm_call` 到达，插件会创建一个 `inferred=true` 的 Run，保证事件仍可入库。

## 本地可靠性

SQLite 表 `events` 是待发送队列和本地事实存储：

- `event_id` 主键保证幂等入队。
- WAL 模式减少 Hook 与发送线程之间的锁竞争。
- 发送失败采用指数退避。
- 超过最大尝试次数后转为 `dead`，不静默删除。
- 队列容量有硬上限；超限时保留最新事件并累计丢弃计数。
- `events.jsonl` 仅作为便于人工检查的镜像，SQLite 才是权威队列。

## 隐私策略

默认 `HERMES_TELEMETRY_CAPTURE_CONTENT=false`：

- 用户消息、回复、正文和文件内容只保存长度及 SHA-256。
- 工具参数保留结构，但敏感键递归替换为 `[REDACTED]`。
- Bearer Token、常见 API Key、GitHub Token、AWS Access Key 和 URL 内嵌凭据会被替换。
- 工具结果默认保存长度、摘要哈希、成功/错误标记，不保存完整内容。

正则脱敏不能证明绝对安全，因此即使开启内容采集，也应把本地数据目录视为敏感数据目录。

## HTTP 契约

配置 `HERMES_TELEMETRY_ENDPOINT` 后，Sender 发送：

```json
{
  "schema_version": 1,
  "machine_id": "machine-id",
  "events": []
}
```

请求头支持：

- `Authorization: Bearer <machine credential>`
- `X-Hermes-Machine-Id`
- `X-Telemetry-Timestamp`
- `X-Telemetry-Signature: sha256=<HMAC>`

服务端返回任意 `2xx` 即视为整批接收成功。服务端必须按 `event_id` 幂等写入。

## 已知限制

- 官方 Plugin Hooks 没有统一的 `agent:step`，步骤数以 `tool.started` 数量近似。
- Token 和费用不依赖公开 Hook 参数，而是按 Session ID 只读 Hermes 内置 `state.db`；若数据库不可用，核心事件采集仍继续运行。
- 对 `background=true` 的 terminal 调用，`post_tool_call` 仅表示调度完成。插件用 `completion_scope=dispatch` 标识，不能据此判断后台进程最终结果。
- 插件进程异常退出时，已写入 SQLite 的事件可恢复；尚未完成 SQLite 提交的当前回调无法恢复。
- 多个独立 Hermes 进程共用同一个数据目录时会共享队列，SQLite 可以协调写入，但建议为每个运行实例配置独立目录或明确的 `machine_id`。
