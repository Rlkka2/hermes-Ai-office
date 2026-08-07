# Hermes AI 员工办公楼

Hermes AI 员工办公楼是一个面向 Hermes Agent 的本地优先可视化平台：它将 Hermes Hook 事件采集为 Session、Run、工具调用和审批数据，在 React 办公楼界面中实时展示；需要对外观看时，可通过独立的只读分享服务创建房间并同步员工动画。

本仓库是可公开发布的源码包，不包含个人机器数据、Hermes `state.db`、PostgreSQL 数据目录、日志、编译产物、`node_modules`、楼层素材或真实密钥。

## 功能

- Hermes 官方 Hook 遥测插件：事件采集、脱敏、SQLite 离线队列、JSONL 镜像和批量 HTTP 发送。
- NestJS + PostgreSQL 数据平台：Session、Run、工具调用、审批、Token 用量和费用投影。
- React + TypeScript 办公楼：按 Session 聚合 AI 员工，实时显示状态、动作、工具区域和完成标记。
- PostgreSQL 持久化的楼层、座位、员工名称和布局编辑器。
- 楼层样式包：背景、座位、物品、工作区域、路径和布局可以作为楼层包分享。
- 独立公网分享服务：服务端审批发布权限、签发房间凭证，访客只能查看实时画面。
- PostgreSQL 备份脚本：自定义格式归档、恢复列表校验、SHA-256 校验和和历史数量清理。

## 系统结构

```text
Hermes Agent
  -> hermes-telemetry（Hook、脱敏、SQLite 队列）
  -> POST /api/v1/hermes/events/batch
  -> NestJS API
  -> PostgreSQL（Session / Run / Event / Office）
  -> Socket.IO
  -> React AI 员工办公楼

本地办公楼 --申请/审批/领取凭证--> 分享服务
分享服务 --WebSocket 状态同步--> 公网只读观看页面
```

插件保存原始遥测队列，平台 PostgreSQL 保存用于查询和展示的事实数据。公网分享只发送匿名化的状态、动作、座位和更新时间，不发送原始 Session ID、提示词、工具参数、文件路径、日志、Token 或费用数据。

# 效果展示

**首页**
<img width="2523" height="1394" alt="Screenshot 2026-08-06 161029" src="https://github.com/user-attachments/assets/e0bd1a6e-8b98-4ae1-871a-2b788f0b2f66" />

**办公位编辑**
<img width="2523" height="1383" alt="Screenshot 2026-08-06 161044" src="https://github.com/user-attachments/assets/3ecc94a4-cd53-41fb-be4f-0b6bd5e85bc9" />

**展示全部Session**
<img width="2520" height="1382" alt="Screenshot 2026-08-06 161101" src="https://github.com/user-attachments/assets/d6f8819f-9abd-4415-afc7-091302eeda2c" />

# 更多功能

1.可以通过发布到服务器将自己的办公楼层实时分享给别人观看
2.可以自定义自己喜欢的办公楼层样式,可自定义内容包括但不仅限于AI员工/楼层背景/工位样式/工具库/自定义寻路设置等

# 后续思路提供[仅供参考]

1.制作插件或样式市场，通过分享自己的样式到服务器上，让每个人用上自己的样式包或者使用别人样式包
2.自定义每个AI员工的Hook事件触发

## 环境要求

- Windows 10/11 和 PowerShell（仓库内启动脚本为 Windows 版本）
- Node.js 22 或更高版本
- PostgreSQL 15 或更高版本；Windows 脚本默认查找 `D:\pgsql`
- Python 3.10 或更高版本（仅运行插件测试和插件本身需要）
- 已安装 Hermes Agent，并启用官方 Plugin Hooks

## 本地快速开始

以下命令在仓库根目录或相应子目录执行。`<repo>` 表示本仓库路径，不要将个人绝对路径写入项目配置。

### 1. 安装平台依赖

```powershell
cd <repo>\platform
npm.cmd install
```

如果 PostgreSQL 不在 `D:\pgsql`，在当前 PowerShell 会话中设置路径：

```powershell
$env:POSTGRES_ROOT = "D:\your\pgsql"
```

`platform/.env.example` 是环境变量参考模板。当前 Windows 脚本读取 PowerShell 进程环境和默认值，不会自动加载名为 `.env` 的文件；请在启动前显式设置需要覆盖的变量，或使用自己的启动包装脚本。

### 2. 启动本地平台

```powershell
cd <repo>\platform
powershell.exe -ExecutionPolicy Bypass -File .\scripts\start-platform.ps1
```

默认地址：

| 服务 | 地址 |
| --- | --- |
| React 办公楼 | `http://127.0.0.1:5173/` |
| NestJS API 健康检查 | `http://127.0.0.1:3000/api/v1/health` |
| PostgreSQL | `127.0.0.1:55432` |

首次启动会初始化项目内 `.postgres-data/`、创建 `hermes_workspace` 数据库、执行迁移和开发种子。该目录已被忽略，不应上传。

停止本地 API、Web 和数据库：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\stop-platform.ps1
```

### 3. 安装并配置 Hermes 插件

将 `hermes-telemetry` 整个目录复制到 Hermes 的插件目录。Windows 常见路径为：

```text
%LOCALAPPDATA%\hermes\hermes-agent\plugins\hermes-telemetry
```

也可以作为项目插件放在：

```text
<project>\.hermes\plugins\hermes-telemetry
```

启用插件：

```powershell
hermes plugins enable hermes-telemetry
hermes plugins list
```

插件不配置 HTTP 地址时仍可独立运行，数据保存在插件目录的 `data/telemetry.db` 和 `data/events.jsonl`。要发送到本机平台，配置插件环境变量或 `data/config.json`：

```powershell
$env:HERMES_TELEMETRY_ENDPOINT = "http://127.0.0.1:3000/api/v1/hermes/events/batch"
$env:HERMES_TELEMETRY_API_KEY = "your-machine-credential"
```

开发环境可以使用数据库种子提供的 `dev-machine-token`；正式环境必须创建新的机器凭证并轮换密钥。插件配置、Hook 映射、数据字段和隐私策略详见 [hermes-telemetry/README.md](hermes-telemetry/README.md)。

### 4. 启动公网分享服务（可选）

分享服务可以与本地平台共用 PostgreSQL，也可以部署到独立服务器。开发环境启动：

```powershell
cd <repo>\platform
$env:SHARE_HOST = "127.0.0.1"
$env:SHARE_PORT = "3100"
$env:SHARE_PUBLIC_URL = "http://127.0.0.1:3100"
$env:SHARE_WEB_ORIGIN = "http://127.0.0.1:5174,http://127.0.0.1:3100"
$env:SHARE_ADMIN_TOKEN = "replace-with-a-random-admin-token"
$env:SHARE_VIEWER_SECRET = "replace-with-a-random-viewer-secret"
npm.cmd run build:share
npm.cmd run db:migrate -w @hermes/share-server
powershell.exe -ExecutionPolicy Bypass -File .\scripts\start-share-server.ps1
```

分享服务默认地址：

```text
服务端： http://127.0.0.1:3100/
管理台： http://127.0.0.1:3100/admin
健康检查：http://127.0.0.1:3100/api/v1/share/health
```

停止分享服务：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\stop-share-server.ps1
```

发布流程为：本地客户端申请权限 -> 服务端管理员审批 -> 客户端领取发布凭证 -> 创建房间 -> 生成只读观看链接。管理员 Token 只在服务端管理台使用，不能放入本地客户端配置。

## 局域网和公网部署

局域网部署时，将 API 和 Web 的绑定地址设置为 `0.0.0.0`，并把 CORS 来源和分享服务公开地址设置为实际 IP 或域名。例如：

```powershell
$env:API_HOST = "0.0.0.0"
$env:WEB_HOST = "0.0.0.0"
$env:SHARE_HOST = "0.0.0.0"
$env:SHARE_PUBLIC_URL = "http://192.168.0.169:3100"
$env:SHARE_WEB_ORIGIN = "http://192.168.0.169:3100,http://192.168.0.169:5174"
```

PostgreSQL 建议始终只监听 `127.0.0.1`，不要直接暴露数据库端口。正式公网部署建议使用 HTTPS 反向代理，仅开放 `443`，并将 `SHARE_PUBLIC_URL` 设置为最终访客地址。`SHARE_HOST=0.0.0.0` 只代表监听所有网卡，不代表已经完成访问控制或 TLS 配置。

## 数据目录与隐私

以下目录和文件只用于运行时，已通过 `.gitignore` 排除：

- `hermes-telemetry/data/`
- `platform/.postgres-data/`
- `platform/apps/api/data/`
- `platform/apps/share-server/data/`
- `*.log`、`dist/`、`node_modules/`、`.env`

插件默认不保存完整提示词和完整工具结果，并会递归脱敏常见 Token、密钥、密码、Cookie 和认证字段。若启用内容采集，请先评估本地磁盘权限、备份范围和隐私合规要求。

## 备份

在 `platform/` 目录执行：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\backup-postgres.ps1
```

默认备份目录为仓库同级的 `backups\postgresql`，默认保留最近 14 份。可以指定目录和保留数量：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\backup-postgres.ps1 `
  -BackupDirectory "D:\backups\hermes" -KeepCount 30
```

备份脚本会验证归档目录并生成 `.sha256` 文件。备份文件仍需复制到独立磁盘或对象存储，不能只保存在项目目录中。

## 开发与测试

在 `platform/` 目录执行：

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run build:share
```

在 `hermes-telemetry/` 目录执行插件测试：

```powershell
python -m pytest
```

健康检查：

```powershell
Invoke-WebRequest http://127.0.0.1:3000/api/v1/health -UseBasicParsing
Invoke-WebRequest http://127.0.0.1:3100/api/v1/share/health -UseBasicParsing
```

## 故障排查

- `ECONNREFUSED 127.0.0.1:3000`：API 未启动，先确认 PostgreSQL 正常，再重新运行 `start-platform.ps1`。
- `Failed to fetch`：确认浏览器访问的 Web 地址、API 绑定地址和 `WEB_ORIGIN` 一致。
- PostgreSQL 启动失败：确认 `POSTGRES_ROOT` 指向包含 `bin\pg_ctl.exe`、`bin\psql.exe` 和 `bin\pg_isready.exe` 的目录，并检查 `platform\postgres.stderr.log`。
- 发布权限返回 `403`：确认客户端请求的是正确分享服务器地址，服务端已执行迁移，并使用管理员 Token 在 `/admin` 审批。
- 局域网无法访问：确认服务绑定 `0.0.0.0`、Windows 防火墙已放行对应端口，并使用运行机器的实际局域网 IP。
