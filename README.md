# Super Tool (MVP)

支持启动和管理 `Java`、`Vue`、`React`、`Python` 项目，提供统一的 `CLI + GUI`。
GUI 技术栈：`React 19 + TypeScript + Vite 7`。
桌面版技术栈：`Tauri 2 + Rust`（启动时自动拉起本地 Node 服务）。
存储层：`SQLite`（文件：`.super-tool/super-tool.db`）。

## 架构

```text
[CLI] ----\
           -> [Local API Server] -> [Core Orchestrator]
[GUI] ----/                           |- Project Detector (Recognizer-based)
                                      |- Adapter Manager (Java / Node / Python adapters)
                                      |- Process Supervisor
                                      |- Log Bus
                                      |- State Store (.super-tool/super-tool.db)
```

## 快速开始

```bash
npm install
npm run build:web
npm run serve
```

默认地址：

- GUI: `http://127.0.0.1:7777`
- API: `http://127.0.0.1:7777/api`

前端开发模式（热更新）：

```bash
# 终端1: 启后端 API + WS
npm run serve

# 终端2: 启 React GUI 开发服务器
npm run dev:web
```

## 桌面版（Tauri）

开发运行：

```bash
npm run desktop:dev
```

桌面构建（调试，不打安装包）：

```bash
npm run desktop:build -- --debug --no-bundle
```

说明：

- 桌面端会自动启动 `node dist/cli/main.js serve` 并加载 `http://127.0.0.1:<port>`.
- 首选端口 `7777`，冲突时在 `7778+` 自动避让。
- 运行桌面版前请确保 `node` 在系统 PATH 可用。

## CLI 用法

```bash
# 启动本地服务 + GUI
npm run serve

# 单独构建 React GUI
npm run build:web

# 启动 Tauri 桌面开发版
npm run desktop:dev

# 扫描工作区
npx tsx src/cli/main.ts scan D:\code\workspace --api http://127.0.0.1:7777

# 查看扫描历史
npx tsx src/cli/main.ts scan-history --limit 30 --api http://127.0.0.1:7777

# 删除某条扫描历史
npx tsx src/cli/main.ts scan-history-delete 12 --api http://127.0.0.1:7777

# 清空扫描历史（支持 --path 仅清某个工作区）
npx tsx src/cli/main.ts scan-history-clear --api http://127.0.0.1:7777

# 按路径精确添加项目（不扫描）
npx tsx src/cli/main.ts register D:\code\workspace\my-react-app --api http://127.0.0.1:7777

# 从工具列表移除项目（不删源码）
npx tsx src/cli/main.ts unregister <project-id> --api http://127.0.0.1:7777

# 设置 / 清除 Python 虚拟环境（支持填 venv 目录或 python 可执行文件）
npx tsx src/cli/main.ts python-venv <project-id> --path .venv --api http://127.0.0.1:7777
npx tsx src/cli/main.ts python-venv <project-id> --clear --api http://127.0.0.1:7777

# 常用命令维护
npx tsx src/cli/main.ts commands-add --name "后端编译" --cmd "mvn clean package -DskipTests" --project <project-id> --api http://127.0.0.1:7777
npx tsx src/cli/main.ts commands-list --api http://127.0.0.1:7777
npx tsx src/cli/main.ts commands-update <command-id> --name "后端打包" --api http://127.0.0.1:7777
npx tsx src/cli/main.ts commands-use <command-id> --api http://127.0.0.1:7777
npx tsx src/cli/main.ts commands-delete <command-id> --api http://127.0.0.1:7777

# 启动项目
npx tsx src/cli/main.ts start D:\code\workspace\my-react-app --api http://127.0.0.1:7777

# 手动重检端口占用（不启动进程）
npx tsx src/cli/main.ts port-recheck D:\code\workspace\my-react-app --api http://127.0.0.1:7777

# 停用项目端口占用进程（按项目 id）
npx tsx src/cli/main.ts port-stop-process <project-id> --api http://127.0.0.1:7777

# 检测文件/目录被哪些进程占用（类似 Process Explorer）
npx tsx src/cli/main.ts file-locks D:\code\workspace\demo\foo.txt --api http://127.0.0.1:7777

# 查看状态
npx tsx src/cli/main.ts status --api http://127.0.0.1:7777

# 健康检查
npx tsx src/cli/main.ts health <project-id> --api http://127.0.0.1:7777
```

## API 概览

- `GET /api/health`
- `GET /api/system/file-locks?path=<file-or-dir>`
- `GET /api/projects/status`
- `GET /api/projects/scan?path=<workspace>&depth=3`
- `GET /api/scans/history?limit=20`
- `DELETE /api/scans/history/:id`
- `DELETE /api/scans/history?path=<workspace>`
- `POST /api/projects/register` body: `{ "path": "..." }`
- `POST /api/projects/:id/python-env` body: `{ "venvPath": "..." | null }`
- `DELETE /api/projects/:id`
- `GET /api/commands?projectId=<id>`
- `POST /api/commands` body: `{ "name": "...", "commandLine": "...", "projectId?": "...", "description?": "..." }`
- `PATCH /api/commands/:id`
- `POST /api/commands/:id/use`
- `DELETE /api/commands/:id`
- `POST /api/projects/start` body: `{ "path": "..." }`
- `POST /api/projects/port/recheck` body: `{ "path": "..." }`
- `GET /api/projects/:id/port/processes`
- `POST /api/projects/:id/port/stop-process`
- `POST /api/projects/:id/stop`
- `POST /api/projects/:id/restart`
- `GET /api/projects/:id/logs?lines=300`
- `GET /api/projects/:id/health`
- `WS /ws`：实时日志和状态推送

## 当前规则

- Java:
  - Maven: `mvn spring-boot:run` 或 `mvnw spring-boot:run`
  - Gradle: `gradle bootRun` 或 `gradlew bootRun`
- Vue/React:
  - 优先执行 `dev`，其次 `start`
  - 自动识别 `pnpm/yarn/npm`
- Python:
  - 强标记：`pyproject.toml` / `setup.py` / `setup.cfg` / `Pipfile`
  - 弱标记：`requirements*.txt` / `poetry.lock`（需同时检测到 `.py` 源码迹象）
  - 启动策略：
    - Django: `python manage.py runserver 127.0.0.1:{port}`
    - FastAPI: `python -m uvicorn <module>:<app> --host 127.0.0.1 --port {port}`（自动识别 `FastAPI(...)`）
    - Flask: `python -m flask --app <module>:<app> run --host 127.0.0.1 --port {port}`（自动识别 `Flask(...)`）
    - 通用脚本：优先 `main.py/app.py/run.py/server.py`（优先带 `if __name__ == "__main__"` 的入口）
  - 可配置虚拟环境：项目详情按钮或 CLI `python-venv` 支持设置；设置后仅使用该虚拟环境解释器启动
  - 解释器优先级：项目内 `.venv/venv/env` > 系统 `python` > Windows `py -3`
- 可扩展机制:
  - `ProjectDetector` 支持注册自定义 `Recognizer`
  - `AdapterManager` 支持注册自定义 `Adapter`（包含预检和启动策略）
- 端口冲突自动避让:
  - 启动前优先从配置文件扫描端口，再做冲突避让
  - Java: `application.yml/.yaml/.properties` 中的 `server.port`
  - Vue/React: `package.json scripts` 里的 `--port/-p`、`.env*` 的 `PORT`、`vite.config.*` / `vue.config.*`
  - Python: `.env*`、`Procfile`、`main.py/app.py/run.py/server.py/manage.py` 中的 `host/port` 线索
  - 扫描不到时回退默认值（Java `8080`、Vue `5173`、React `3000`、Python `8000`，Flask 优先 `5000`），冲突时自动递增
  - 支持手动重检（GUI“重检端口”按钮 / CLI `port-recheck` / API `POST /api/projects/port/recheck`）
  - 支持一键停用端口占用进程（GUI“停用端口进程”按钮 / CLI `port-stop-process` / API `POST /api/projects/:id/port/stop-process`）
  - 停用端口进程后会自动触发一次端口重检并刷新项目端口状态
  - 停用前会先查询并展示占用进程信息（PID/进程名/命令行摘要）
  - 支持按路径检测文件/目录占用进程（CLI `file-locks` / API `GET /api/system/file-locks`）
  - 项目运行中不支持手动重检（避免与正在占用的进程冲突），请使用“重启”
- 健康检查:
  - Java 默认尝试 `/actuator/health`、`/health`、`/`
  - Vue/React 默认 `/`
  - Python 默认尝试 `/health`、`/healthz`、`/`
  - 运行后自动轮询并写入 `healthStatus`、`healthCheckUrl`
- 扫描历史持久化:
  - 每次 `scan` 都会保存 `workspacePath/depth/foundCount/projects/scannedAt`
  - 可通过 API `GET /api/scans/history` 或 CLI `scan-history` 查询
  - 支持 API/CLI/GUI 删除单条或清空
- 项目精确添加:
  - 通过 API `POST /api/projects/register` 或 CLI `register` 按路径添加
  - 适合用户手动维护项目清单，不依赖扫描
- 项目手动移除:
  - 通过 API `DELETE /api/projects/:id` 或 CLI `unregister` 移除
  - 仅从管理列表删除，不删除磁盘源码
- 常用命令维护:
  - 支持全局命令或绑定某项目的命令
  - 支持新增、编辑、删除、使用次数统计（`useCount`）
