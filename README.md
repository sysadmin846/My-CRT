# My Mobax（Tauri + React + Rust）

这是一个桌面端 GUI 工具原型，目标是实现类似 MobaXterm 的核心体验：会话管理、多标签终端、后端直连协议（SSH 等），以及可扩展的存储与安全能力。

当前仓库已按以下目录落地（核心工程在 `apps/desktop`）：

```
apps/desktop/
  src/            # 前端（React）
  src-tauri/      # 后端（Rust / Tauri）
```

## 版本说明

0.0.3
- 数据库会话：测试连接成功后，左侧 Objects 树会自动刷新，并以 DataGrip 风格展示库/Schema/表/字段。

## 快速开始

### 环境要求

1) Node.js + npm（用于构建/运行前端与 Tauri CLI）
2) Rust（stable）与 Cargo（用于编译后端）
3) 系统依赖：Tauri 运行时依赖（不同操作系统不同，若缺失请按 Tauri 官方要求安装）

### 开发运行（推荐）

在仓库根目录执行：

```bash
cd apps/desktop
npm install
npm run tauri dev
```

首次运行会自动启动 Vite（前端）并由 Tauri 启动桌面窗口。

### 生产构建

```bash
cd apps/desktop
npm run tauri build
```

（默认 `tauri.conf.json` 已配置在 dev/build 时分别执行 `npm run dev` / `npm run build`。）

## 使用说明（MVP）

打开应用后：

1) 左侧「会话列表」点击“新建”，填写名称、主机、端口、用户名、密码后保存。
2) 保存成功后会自动打开一个 Tab，并在右侧 xterm 终端中发起连接。
3) 终端输入会实时发送到后端 SSH 会话；远端输出会以事件方式回传并显示在 xterm 中。

## 数据库会话（MySQL / PostgreSQL）

当前版本已支持在应用内创建数据库会话（MySQL / PostgreSQL），提供以下基础能力：

1) 测试连接
2) 执行 SQL
3) 结果集表格展示
4) 导出 CSV（仅对“有结果集”的查询启用）

使用方式：

1) 左侧「会话列表」点击“新建”
2) 「类型」选择：数据库（MySQL）或 数据库（PostgreSQL）
3) 填写主机、端口、用户名、密码；数据库名可选（PostgreSQL 留空会默认使用“用户名同名库”）
4) 保存后打开该会话 Tab，在右侧数据库面板里执行 SQL 与导出 CSV

说明：执行 SQL 默认最多返回 2000 行，超过会提示“已截断”。

## 外部数据库工具：DBeaver 连接 MySQL / PostgreSQL

如果你需要更完整的数据库管理能力（例如 SSH Tunnel/数据建模/更复杂的导入导出），建议使用 DBeaver（免费/跨平台/支持 MySQL、PostgreSQL 等）。

### 下载安装

从官网下载并安装（macOS / Windows / Linux）：https://dbeaver.io/download/

### 直连数据库（不走跳板机）

1) 打开 DBeaver → New Database Connection（新建连接）
2) 选择数据库类型：MySQL / PostgreSQL
3) 填写 Host / Port / Database / Username / Password
   - MySQL 默认端口：3306
   - PostgreSQL 默认端口：5432
4) 点击 Test Connection（测试连接）通过后保存

### 走跳板机/堡垒机（SSH Tunnel）

如果数据库在内网，通常需要通过跳板机转发连接：

1) 在连接配置中找到 SSH / SSH Tunnel（不同版本位置略有差异），启用 SSH Tunnel
2) 填写跳板机的 SSH Host / Port（默认 22）/ Username，以及认证方式（Password 或 Private Key）
3) 数据库连接参数（Host/Port）仍填写“跳板机视角下可访问的数据库地址”
   - 若数据库就在跳板机本机：Host 常用 127.0.0.1
   - 若数据库在内网其它机器：填写内网 IP/域名
4) Test Connection 通过后保存

### 导出 CSV

执行查询后，在结果表格区域导出：

1) 在结果集表格上右键 → Export（导出）/ Export Resultset（导出结果集）
2) 选择 CSV
3) 建议编码选择 UTF-8，并勾选输出表头（列名）

### 会话与数据存储

会话列表由后端持久化存储（`sled`），密码保存到系统钥匙串（Keychain/凭据管理器等）。

### 主机指纹（known_hosts）

后端使用 TOFU（Trust On First Use）策略处理主机指纹：

1) 首次连接：自动记录主机指纹到应用私有的 `known_hosts`。
2) 后续连接：若指纹不匹配会拒绝连接并返回错误（用于降低中间人攻击风险）。

## 调试日志（debug.log）

为便于排查问题，仓库根目录提供 `debug.log`：

- 后端（Rust）运行期日志会写入该文件（包含会话增删、连接失败原因等）。
- 前端控制台的 `console.warn/console.error`、未捕获异常与未处理 Promise 拒绝，也会写入该文件。

当你遇到“删除会话无反应 / 连接失败但不知道原因”时，优先打开 `debug.log` 查看对应时间段的日志。

## 功能边界与 TODO

当前 MVP 重点是「SSH + 多标签终端」最小闭环，尚未实现/未完善的内容包括：

1) SSH 私钥认证、agent、细粒度算法配置
2) Telnet / Serial（目前仅保留传输层占位）
3) 文件管理器（SFTP 浏览/上传/下载/队列/进度等）
4) 首次连接的指纹弹窗确认与指纹展示（目前为自动记录）
5) 更完整的设置页（字体/主题/高亮规则等可从你原 `ui/` 迁移进来）

## 代码结构（按分层扩展）

前端：

- `apps/desktop/src/services/coreBridge.ts`：封装 `invoke` 与事件订阅（统一后端通信入口）
- `apps/desktop/src/state/*.store.ts`：会话/设置状态（Zustand）
- `apps/desktop/src/components/XTermView.tsx`：xterm.js 封装（订阅 `core://event`，写入/resize 走 invoke）

后端：

- `apps/desktop/src-tauri/src/commands/`：Tauri commands（前端调用入口）
- `apps/desktop/src-tauri/src/core/session_mgr.rs`：会话管理中心（管理每个会话的 worker 与写入通道）
- `apps/desktop/src-tauri/src/core/transport/ssh.rs`：SSH 传输实现（读取输出并 emit 到前端）
- `apps/desktop/src-tauri/src/storage/`：会话存储（sled）与密码存储（系统钥匙串）

## 常见问题

### 1) 能否在浏览器里直接跑？

不能。浏览器环境无法直接建立 SSH 连接（需要桌面后端或代理）。本项目选择 Tauri + Rust 后端在本地完成真实连接。

### 2) 连接报“主机指纹不匹配”怎么办？

这通常意味着远端主机重装/更换，或存在被劫持风险。**请先人工确认远端指纹**，确认无误后再处理 `known_hosts` 记录（后续会补 UI 提示与指纹确认流程）。
