# Hermes 工位平台

Hermes 工位平台把 Hermes Agent 的本地 Hook 事件接入 PostgreSQL，并以实时工位看板展示 Session、Run、工具调用和审批轨迹。

## 当前实现范围

- React 19 + TypeScript + Vite 工位看板
- NestJS 11 + TypeScript REST API
- Socket.IO 实时更新通知
- PostgreSQL 18 Session / Run / Event 投影
- 插件机器 Bearer Token 认证
- 可选 HMAC-SHA256 请求签名与时间戳校验
- `event_id` 幂等入库和批次事务
- Run 列表、状态筛选、搜索和事件详情时间线
- 从 Hermes `state.db` 同步输入、输出、缓存、推理 Token 与实际/预估费用
- 以 Session 聚合为 AI 员工的多楼层 2D 办公室
- 真实 `run.started`、`tool.started`、`tool.finished` 和审批事件驱动员工移动
- 每层独立工具区域、PostgreSQL 座位持久化、按座位指定员工及座位冲突交换
- Session 自定义员工名称，办公楼、运行卡片和详情统一显示
- 时间展示固定使用 `Asia/Shanghai`，详情明确标注北京时间
- 超过每层 8 名员工时自动增加扩展办公层
- PostgreSQL 自校验归档备份、SHA-256 校验和及保留数量清理
- Windows 项目内 PostgreSQL 启停脚本，不要求配置 `PATH`

当前版本优先完成采集到展示的纵向闭环。用户登录、Session 分享权限、历史回放控制和社区 UI 插件市场属于后续阶段。

## 目录

```text
platform/
├── apps/
│   ├── api/                 # NestJS API
│   └── web/                 # React 前端
├── packages/contracts/      # Zod + TypeScript 共享契约
├── database/
│   ├── migrations/          # PostgreSQL 迁移
│   └── seed.sql             # 本地开发机器凭证
├── scripts/                 # Windows 启停脚本
└── .postgres-data/          # 本机开发数据库，不提交
```

## 数据职责

```text
Hermes Hook
  -> Python 插件
  -> 插件目录 data/telemetry.db（断网队列）
  -> POST /api/v1/hermes/events/batch
  -> PostgreSQL（中央事实数据）
  -> Socket.IO 更新通知
  -> React 重新查询并展示
```

SQLite 仍是 Hermes 机器上的可靠待发送队列；PostgreSQL 是平台中央数据库。插件不直接连接 PostgreSQL。

## 本地启动

要求：

- Node.js 22 或更高
- PostgreSQL 安装在 `D:\pgsql`
- PowerShell

首次安装依赖：

```powershell
cd <项目目录>\platform
npm.cmd install
```

启动全部服务：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-platform.ps1
```

打开：

```text
http://127.0.0.1:5173
```

停止：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\stop-platform.ps1
```

## 员工名称和座位

打开办公楼右侧的“座位设置”后，可以在当前楼层的 8 个座位中直接选择员工，也可以编辑 Session 对应的员工显示名称。名称和座位都保存在 PostgreSQL 中，刷新页面或更换浏览器后仍然保留。把已入座员工分配到另一个已占用座位时，两名员工会交换座位。

## 数据库备份

立即执行一次备份：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\backup-postgres.ps1
```

默认备份目录是 `pj\backups\postgresql`，使用 PostgreSQL custom archive 格式，并生成同名 `.sha256` 文件。脚本会通过 `pg_restore --list` 校验归档，默认只保留最近 14 份。

注册每天 02:00 自动备份的 Windows 计划任务：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\register-backup-task.ps1
```

可通过 `-At "03:30"` 修改执行时间，通过 `-KeepCount 30` 修改保留数量。计划任务名称是 `HermesWorkspacePostgresBackup`。

脚本使用 `D:\pgsql\bin` 的绝对路径，不修改系统 `PATH`。如 PostgreSQL 安装位置变化，可在启动前设置 `POSTGRES_ROOT`。

## Hermes 插件接入

在启动 Hermes 的同一终端中设置：

```powershell
$env:HERMES_TELEMETRY_ENDPOINT = "http://127.0.0.1:3000/api/v1/hermes/events/batch"
$env:HERMES_TELEMETRY_API_KEY = "dev-machine-token"
```

然后启动一次新的 Hermes 进程/会话。插件后台线程会把本机 SQLite 中的 pending 事件分批发送；API 返回 `2xx` 后，插件将对应记录改为 sent。

也可以将这些值写入插件目录下的 `data/config.json`，此时重启 Hermes 后会自动连接，
不需要每次重新设置 PowerShell 环境变量。环境变量会覆盖配置文件中的同名设置。

`dev-machine-token` 仅用于本机开发。生产环境必须为每台机器生成独立高强度凭证，并配置 HMAC secret。

## 常用命令

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev:api
npm.cmd run dev:web
```

健康检查：

```text
GET http://127.0.0.1:3000/api/v1/health
```

采集接口：

```text
POST http://127.0.0.1:3000/api/v1/hermes/events/batch
Authorization: Bearer <machine-token>
X-Hermes-Machine-Id: <machine-id>
```

## 开发数据库

开发集群绑定 `127.0.0.1:55432`，数据库名为 `hermes_workspace`。数据目录是 `.postgres-data`，当前本地开发配置采用 `trust` 认证，仅可用于本机开发，不可直接部署到公网或生产服务器。

查看表：

```powershell
& "D:\pgsql\bin\psql.exe" -h 127.0.0.1 -p 55432 -U postgres -d hermes_workspace -c "\dt"
```

## 自定义楼层与布局编辑器

办公楼左侧可以创建任意楼层；选择楼层后点击“布局编辑”进入可视化编辑器。楼层名称、代码、描述、主题、背景颜色和网格开关，以及工位、功能区、障碍物、路径节点和路径边都保存在 PostgreSQL 的 `office_floors.layout` JSONB 字段中。

编辑器支持：

- 拖拽工位、功能区、障碍物和路径节点
- 拖拽工位或功能区上的橙色标记，设置员工实际停靠位置
- 添加路径节点，使用“连接路径”依次点击两个节点建立双向边
- 选中路径节点后在右侧删除相连路径边
- 撤销、重做、版本冲突保护和布局结构校验
- JSON 模板导入、导出；模板是声明式数据，不执行第三方 JavaScript

员工移动由 `apps/web/src/scene.ts` 的 A* 算法计算。工具事件先映射到功能区类型，再沿用户配置的路径图移动到功能区入口和停靠点。布局保存时会校验所有工位和功能区入口彼此连通；障碍物只负责画面和编辑提示，实际避障由路径节点和边定义，因此路径线应绕开墙体和家具。

楼层和员工位置接口：

```text
GET    /api/v1/office/floors
POST   /api/v1/office/floors
PUT    /api/v1/office/floors/:floorId
DELETE /api/v1/office/floors/:floorId
PUT    /api/v1/office/floors/:floorId/seats/:seatId
GET    /api/v1/office/floors/:floorId/export
POST   /api/v1/office/floors/import
PATCH  /api/v1/office/employees/:employeeId
```

有员工的楼层不能删除；被员工占用的工位不能从布局中删除。员工被安排到已占用工位时，如果双方原本都有工位则交换位置。未分配员工仍会显示在座位配置的下拉列表中。

## 已验证

- TypeScript 全项目类型检查通过
- NestJS、共享契约和 Vite 生产构建通过
- PostgreSQL 18.4 初始化、迁移和种子通过
- 首次批次写入 4 条事件，原批次重发识别 4 条重复事件
- Run 状态、机器 ID、耗时、工具次数和事件顺序查询正确
- 桌面和 390 x 844 移动视口无横向溢出
- 工位卡片、详情抽屉和实时 Socket.IO 连接可用
- `usage.snapshot` 重复发送保持幂等，用量明细在桌面和移动端显示正常
- 实时工具调用会显示员工前往工具库，工具返回后移动回工位
- 自定义楼层迁移、创建、更新、导出、导入和临时数据清理 API 往返通过
- 旧 `office_seat_assignments` 已迁移到 `office_employee_assignments`，旧表保留用于回滚
## 楼层样式插件包

本项目把每一层办公楼视为一个独立的楼层样式插件包。楼层包是声明式 ZIP 文件，只描述楼层元数据、布局、寻路图和图片资源，不执行第三方 JavaScript，因此可以作为后续插件市场的安全交换格式。

导出包包含：

```text
manifest.json       包 ID、名称、版本、作者和描述
layout.json         楼层信息、背景、工位、功能区、障碍物和路径
assets.json         图片资源清单、大小和 SHA-256
assets/*            PNG、JPEG、WebP 或 GIF 图片
```

编辑器支持上传图片、背景填充方式、背景透明度、工位/功能区/障碍物图片、填充方式、旋转和透明度，并提供 `.floorpkg` 导入导出。资源接口为 `GET/POST /api/v1/office/floors/:floorId/assets`，包接口为 `GET /api/v1/office/floors/:floorId/package` 和 `POST /api/v1/office/floor-packages/import`。

图片单文件限制为 8 MB，楼层包限制为 40 MB，允许的 MIME 类型为 `image/png`、`image/jpeg`、`image/webp` 和 `image/gif`。PostgreSQL 保存楼层样式包元数据和资源索引；图片本体默认保存在 `apps/api/data/floor-packages/`（可通过 `FLOOR_PACKAGE_STORAGE` 指定目录）。因此数据库备份之外，还必须同步备份这个图片目录。

导入时会校验 ZIP 路径、图片文件头、大小和 SHA-256，并检查布局引用的资源是否存在。包内只允许 `manifest.json`、`layout.json`、`assets.json` 和 `assets/` 下的图片文件。

## 公网只读分享 MVP

公网服务已独立放在 `apps/share-server`，只读页面位于 `apps/share-web`。本地端可在每一层的“公网发布”面板中填写服务端 IP/域名和端口，创建房间后会自动上传该层 `.floorpkg`，并通过 WebSocket 发送匿名员工状态。

服务端不会接收原始 Session ID、提示词、工具参数、文件路径、操作日志、Token 或费用数据。分享链接只包含房间 ID；发布 Token 只用于本地端到服务端的认证，访客打开页面时由服务端签发 15 分钟只读凭证。

本地 API、前端和公网服务均支持通过环境变量配置监听 IP 与端口。详细部署和配置说明见 `apps/share-server/README.md`。
