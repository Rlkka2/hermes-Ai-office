# Hermes Telemetry Plugin

这是一个面向 Hermes Agent 的本地优先遥测插件。它通过官方 Plugin Hooks 采集 Session、Run、工具调用、审批和子 Agent 事件，默认写入插件目录下的 SQLite 和 JSONL；配置后可以在后台批量发送到 HTTP 服务。

当前版本：`0.2.0`

## 已实现能力

- 使用 Hermes 官方 `ctx.register_hook()` 注册 6 个核心 Hook，并在当前 Hermes 支持时注册 5 个扩展 Hook。
- 在 `pre_llm_call` 创建产品级 `run_id`。
- 保存 Session、Run、工具调用、审批和子 Agent 事件。
- 默认不保存完整对话和完整工具结果。
- 递归脱敏常见 Token、密钥、密码、Cookie 和认证字段。
- SQLite WAL 持久队列，支持幂等、重试、指数退避和死信。
- 可选 JSONL 镜像，方便开发阶段直接检查数据。
- 可选 HTTP 批量发送、Bearer 机器凭证和 HMAC 请求签名。
- 中断状态优先于完成状态，兼容 Hermes 同时返回两个标记的情况。
- 区分前台执行完成与后台任务调度完成，避免把后台启动误报为任务完成。
- 只读 Hermes 内置 `state.db`，按 Session ID 同步 Token、API 调用次数和费用。
- 用量读取在后台延迟执行，不阻塞 Hermes Hook 回调。
- 仅使用 Python 标准库，无额外依赖。

## 目录结构

```text
hermes-telemetry/
├── plugin.yaml
├── __init__.py
├── telemetry/
│   ├── config.py
│   ├── redaction.py
│   ├── runtime.py
│   ├── storage.py
│   └── transport.py
├── data/
├── tests/
├── DESIGN.md
└── README.md
```

## 手动安装

将整个 `hermes-telemetry` 文件夹复制到：

```text
~/.hermes/plugins/hermes-telemetry/
```

然后启用插件：

```bash
hermes plugins enable hermes-telemetry
hermes plugins list
```

如果作为项目本地插件使用，则放到：

```text
<project>/.hermes/plugins/hermes-telemetry/
```

并在启动 Hermes 前设置：

```bash
HERMES_ENABLE_PROJECT_PLUGINS=true
```

插件启用状态会在下一次 Hermes 会话加载。

## 本地模式

不设置任何环境变量即可使用。运行后生成：

```text
data/telemetry.db   # 权威持久队列
data/events.jsonl   # 方便人工检查的事件镜像
```

JSONL 每行是一个完整事件。SQLite 中尚未发送的事件会保留在 `events` 表中。

查看队列状态和最近事件：

```bash
python scripts/inspect_events.py
python scripts/inspect_events.py --limit 20 --pretty
```

## 配置 HTTP 发送

环境变量示例见 `.env.example`。最小配置：

```bash
HERMES_TELEMETRY_ENDPOINT=http://127.0.0.1:3000/api/v1/hermes/events/batch
HERMES_TELEMETRY_API_KEY=your-machine-credential
```

推荐生产环境同时配置签名密钥：

```bash
HERMES_TELEMETRY_SIGNING_SECRET=replace-with-a-long-random-secret
HERMES_TELEMETRY_MACHINE_ID=developer-laptop-01
```

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---:|---|
| `HERMES_TELEMETRY_ENDPOINT` | 空 | 空时只保存在本地 |
| `HERMES_TELEMETRY_API_KEY` | 空 | HTTP Bearer 机器凭证 |
| `HERMES_TELEMETRY_SIGNING_SECRET` | 空 | HMAC-SHA256 签名密钥 |
| `HERMES_TELEMETRY_MACHINE_ID` | 自动生成 | Hermes 实例标识，自动值会持久化 |
| `HERMES_TELEMETRY_DATA_DIR` | `<plugin>/data` | 本地数据目录 |
| `HERMES_TELEMETRY_CAPTURE_CONTENT` | `false` | 是否保存脱敏后的消息与结果内容 |
| `HERMES_TELEMETRY_WRITE_JSONL` | `true` | 是否写 JSONL 镜像 |
| `HERMES_TELEMETRY_MAX_STRING_CHARS` | `4096` | 单个字符串最大长度 |
| `HERMES_TELEMETRY_JSONL_MAX_BYTES` | `50000000` | 单个 JSONL 文件轮转阈值 |
| `HERMES_TELEMETRY_JSONL_BACKUP_COUNT` | `5` | 保留的 JSONL 轮转文件数 |
| `HERMES_TELEMETRY_BATCH_SIZE` | `50` | 单批事件数量 |
| `HERMES_TELEMETRY_FLUSH_INTERVAL_SECONDS` | `2` | 后台发送间隔 |
| `HERMES_TELEMETRY_REQUEST_TIMEOUT_SECONDS` | `5` | HTTP 超时 |
| `HERMES_TELEMETRY_MAX_ATTEMPTS` | `20` | 转为死信前的最大尝试次数 |
| `HERMES_TELEMETRY_MAX_QUEUE_ROWS` | `100000` | 本地队列最大行数 |

## HTTP 接收契约

插件发送 `POST` 请求：

```json
{
  "schema_version": 1,
  "machine_id": "developer-laptop-01",
  "events": [
    {
      "schema_version": 1,
      "event_id": "uuid",
      "event_type": "tool.finished",
      "source": "hermes-agent",
      "plugin_version": "0.2.0",
      "machine_id": "developer-laptop-01",
      "session_id": "session-id",
      "run_id": "uuid",
      "sequence_no": 3,
      "occurred_at": "2026-08-05T08:00:00Z",
      "payload": {}
    }
  ]
}
```

服务端要求：

- 返回任意 `2xx` 表示整批成功。
- 按 `event_id` 幂等写入。
- 非 `2xx`、超时和连接错误都会触发本地重试。
- 如果使用 HMAC，按 `<timestamp>.<raw request body>` 计算 SHA-256。
- 建议拒绝时间戳偏差超过 5 分钟的签名请求。

本机长期运行也可以在插件的 `data/config.json` 中配置 `endpoint`、`api_key`、
`signing_secret`、`machine_id` 和 `state_db_path`。同名环境变量始终优先于配置文件。

## Hook 与事件映射

| Hook | 事件 |
|---|---|
| `on_session_start` | `session.started` |
| `pre_llm_call` | `run.started` |
| `pre_tool_call` | `tool.started` |
| `post_tool_call` | `tool.finished` |
| `post_llm_call` | `run.output_created` |
| `on_session_end` | `run.ended` |
| `on_session_finalize` | `session.finalized` |
| `on_session_reset` | `session.reset` |
| `subagent_stop` | `subagent.finished` |
| `pre_approval_request` | `approval.requested` |
| `post_approval_response` | `approval.responded` |

`on_session_end` 在 Hermes 中表示一次 `run_conversation()` 调用结束；真正销毁 Session 对应 `on_session_finalize`。

当工具参数包含 `background=true` 时，`post_tool_call` 只证明后台任务已经被调度。对应 `tool.finished` 会包含：

```json
{
  "execution_mode": "background",
  "completion_scope": "dispatch",
  "result": {"outcome": "accepted"}
}
```

它不表示后台进程已经执行完成。当前 Hermes 公开 Plugin Hooks 没有提供通用的后台进程完成事件。

## 隐私说明

默认模式只保留消息长度和 SHA-256，不保留完整消息。工具参数保留结构化元数据，但敏感键会被替换。工具结果只保留长度、哈希、成功或错误摘要。

如确实需要调试内容，可设置：

```bash
HERMES_TELEMETRY_CAPTURE_CONTENT=true
```

即使开启，插件仍执行脱敏和截断。正则脱敏不能替代完善的数据分类策略，因此不要在不受信任的机器或目录中保存原始运行数据。

## 测试

在插件目录运行：

```bash
python -m unittest discover -s tests -v
```

测试不依赖 Hermes 安装，使用假的 Plugin Context 和本地 HTTP Server 验证注册、事件生成、持久化、脱敏及发送行为。

## 故障排查

插件没有加载：

```bash
HERMES_PLUGINS_DEBUG=1 hermes plugins list
```

同时确认：

- 目录中同时存在 `plugin.yaml` 和 `__init__.py`。
- 已执行 `hermes plugins enable hermes-telemetry`。
- 项目插件已设置 `HERMES_ENABLE_PROJECT_PLUGINS=true`。
- Hermes 进程对 `data` 目录有写权限。

较旧 Hermes 版本缺少扩展 Hook 时，插件会记录警告并继续采集核心事件；如果核心 Hook 注册失败，插件会停止加载，避免产生不完整但看似正常的数据。

设计决策和已知限制见 `DESIGN.md`。
