# Hermes 公网分享服务

分享服务只接收楼层样式包和匿名员工状态，不接收 Hermes 原始 Session ID、提示词、工具参数、文件路径、日志、Token 用量或费用。

## 启动

本机测试：

```powershell
cd "<项目目录>\platform"
$env:SHARE_ADMIN_TOKEN = "请替换成长随机值"
$env:SHARE_VIEWER_SECRET = "请替换成另一个长随机值"
powershell -ExecutionPolicy Bypass -File .\scripts\start-share-server.ps1
```

默认地址：

- 分享服务：`http://127.0.0.1:3100`
- 服务端管理台：`http://127.0.0.1:3100/admin`

公网或局域网部署：

```powershell
$env:SHARE_HOST = "0.0.0.0"
$env:SHARE_PORT = "3100"
$env:SHARE_PUBLIC_URL = "https://office.example.com"
$env:SHARE_ADMIN_TOKEN = "请替换成长随机值"
$env:SHARE_VIEWER_SECRET = "请替换成另一个长随机值"
powershell -ExecutionPolicy Bypass -File .\scripts\start-share-server.ps1
```

正式公网部署应使用 HTTPS 反向代理，只对外开放 HTTPS 端口。

## 发布权限流程

1. 本地办公楼打开“公网发布”，填写分享服务器地址和客户端名称。
2. 点击“申请发布权限”，服务端数据库记录一条待审批申请。
3. 服务端管理员进入 `/admin`，使用 `SHARE_ADMIN_TOKEN` 登录并批准或拒绝申请。
4. 本地端刷新审批状态并领取一次性发布凭证。
5. 服务端只保存发布凭证的 SHA-256；明文只保存在本地 PostgreSQL。
6. 本地端使用该凭证创建房间，服务端为房间签发独立发布 Token。
7. 管理员可以在 `/admin` 撤销客户端凭证，关联房间随后停止接收实时状态。

本地端会持续核验已领取凭证。凭证被撤销或过期后，本地会清除明文 Token，并要求用户重新申请发布权限。

管理员 Token 不应提供给本地发布用户。默认的 `dev-share-admin-token` 只能用于本机开发。
旧版未绑定客户端凭证的房间仍可保留历史只读数据，但不会再接受实时发布；请按新流程重新创建。

## 主要环境变量

| 变量 | 默认值 | 用途 |
|---|---|---|
| `SHARE_HOST` | `127.0.0.1` | 服务监听 IP，公网或容器使用 `0.0.0.0` |
| `SHARE_PORT` | `3100` | 服务监听端口 |
| `SHARE_PUBLIC_URL` | `http://127.0.0.1:3100` | 访客实际访问的外部地址 |
| `SHARE_WEB_ORIGIN` | 本地开发地址 | 允许访问 API 和 WebSocket 的前端来源 |
| `SHARE_ADMIN_TOKEN` | 仅开发默认值 | 服务端管理员登录凭证 |
| `SHARE_VIEWER_SECRET` | 仅开发默认值 | 访客临时 Token 签名密钥 |
| `SHARE_PUBLISH_TOKEN_DAYS` | `365` | 客户端发布凭证有效天数 |
| `SHARE_STORAGE_ROOT` | `apps/share-server/data/rooms` | 楼层包和图片存储目录 |

## 数据与备份

PostgreSQL 表：

- `share_publish_access_requests`：客户端申请和审批状态
- `share_publish_tokens`：发布凭证哈希、有效期和撤销状态
- `share_rooms`：分享房间
- `share_room_assets`：房间素材
- `share_room_agents`：匿名员工实时状态

备份时需要同时备份 PostgreSQL 和 `SHARE_STORAGE_ROOT` 指向的资源目录。
