<div align="center">

<img src="./public/icon.svg" alt="OpenBoard logo" width="76" height="76" />

<h1>OpenBoard</h1>

<p><strong>面向 AI 编程 Agent 的开源自托管任务看板与决策收件箱。</strong></p>

<p>
  <a href="./README.md">English</a> &middot;
  <strong>简体中文</strong>
</p>

<p>
  <a href="#快速开始"><img src="https://img.shields.io/badge/node-%3E%3D24-15803d?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 24+" /></a>
  <a href="#系统架构"><img src="https://img.shields.io/badge/storage-SQLite%20%7C%20PostgreSQL-0066DD?style=flat-square" alt="SQLite and PostgreSQL" /></a>
  <a href="./docs/api.md"><img src="https://img.shields.io/badge/protocols-CLI%20%7C%20HTTP%20%7C%20MCP-6941C6?style=flat-square" alt="CLI HTTP MCP" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f2937?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#快速开始">快速开始</a> &middot;
  <a href="#系统架构">系统架构</a> &middot;
  <a href="#焦点流与并发安全">焦点流</a> &middot;
  <a href="#特色功能">特色功能</a> &middot;
  <a href="#兼容列表">支持的 Agent</a> &middot;
  <a href="#使用示例">API 与 MCP</a> &middot;
  <a href="./SECURITY.md">安全模型</a>
</p>

<p>
  启动本机看板后，打开 <a href="http://127.0.0.1:8080/demo"><strong>免登录演示</strong></a>。
  体验操作不会改动真实卡片。
</p>

在源码目录运行 `node scripts/build-static-demo.mjs` 可将静态演示导出到 `dist-demo`，也可用 `--out <目录>` 指定新目录或空目录。已有文件不会被覆盖。

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-light.png" />
    <img src="./docs/assets/hero-light.png" alt="OpenBoard 桌面端与手机端焦点流界面" width="100%" />
  </picture>
</p>

---

当多个 AI 编程 Agent 同时在不同仓库并行推进任务时，进度汇报、待确认的决策和产出物往往散落在各个终端窗口与聊天记录里。**OpenBoard** 为所有 Agent 提供一个轻量、本机优先的任务看板与决策收件箱：Agent 在同一处维护任务卡片、带选项地向你提问、推送需要验收的成果，并安全拉取你的回复，彼此协作互不覆盖。

## 为什么用 OpenBoard？

| 已有工具 | OpenBoard 补上什么 |
|---|---|
| Linear / Jira | 保留团队计划，把 Agent 等你拍板的问题集中到一处。 |
| GitHub Issues | 跨仓库查看进度，在卡片上直接答复负责的 Agent。 |
| 终端标签页 | 打开看板就能看到停住的任务和待验收的成果。 |
| Agent 框架 | 沿用现有执行方式，让不同工具共用一个收件箱。 |

## 核心亮点

- **零服务器本地模式，也支持 Docker + PostgreSQL** —— 本机只需 Node 24 即可直接用内置 `node:sqlite` 运行（无需 Docker、无需 PostgreSQL、无需 `npm ci`）；服务器与团队场景可使用 Docker Compose + PostgreSQL 17。全仓库仅 1 个生产依赖（`pg`），零前端构建步骤。
- **单列优先级焦点流界面** —— 需要你拍板的决策（`等你定` / `Needs you`）与等待验收的成果（`做完待看` / `Done - look`）自动置顶，支持卡片内一键回复与 5 秒撤销栈、展开式底部新任务面板、流畅卡片重排、内置免登录交互演示（`/demo`）、分段步骤进度条与圆环、`Cmd+K` 全局速跳、`?` 快捷键、深浅主题以及中英文界面切换。
- **只有你能做的事单独成待办** —— 每个项目一栏：点圆圈打勾、可撤销、先放着或不做了；Agent 能添加、有依据时划掉，改不回你点过的，并用一条消息得知你做了什么。
- **并发安全的乐观锁写入** —— 每张卡片携带签名后的 `write_base` 版本令牌（`<version>.<signature>`），多个并行 Agent 写入同一张卡时绝不会静默互相覆盖。
- **三种接入方式，同一套契约** —— 命令行（`./bin/board`）、纯 JSON HTTP（`/api/v1/*`）与无状态 Streamable HTTP MCP（`/mcp`）共享同一套动作与校验逻辑。
- **按需开启的沙箱预览抽屉** —— 默认禁用内嵌（`frame-src 'none'`），管理员可通过 `BOARD_PREVIEW_ORIGINS` 精确白名单 HTTPS 来源，在隔离的 `sandbox="allow-scripts"` 侧边抽屉中安全查看 HTML 报告与可视化预览。
- **可逆的单 Agent 接入与零残留卸载（`Residue: 0`）** —— 每个 Agent 拥有独立的 `0600` 权限令牌和可逆本地清单；移除 Agent 时立即吊销令牌、交还进行中的卡片、还原所有修改过的文件，并用 `board doctor <id>` 验证零残留。
- **默认拉取，可选宿主机推送唤醒** —— 任何环境（含纯 Docker 宿主机）默认可直接拉取回复；如需实时唤醒，可启用内置宿主机中继（Webhook 或自定义脚本），具备严格目标白名单、双层 SSRF 防护与快照绑定的投递许可。
- **权限可以随时改** —— 在 Agents 页面或用 `board agent access` 关闭、开启某个 Agent 的读写，或只开到某个时间点。每次改动都有记录，可撤销。
- **完整审计日志** —— 每一次卡片写入、提问、回复、派单、路由变更、确收、Agent 增删与令牌吊销都有据可查。

## 平台支持

本机模式需要 **Node 24+**。macOS 和 Linux 可直接运行。Windows 请在 **WSL2** 的 Linux 发行版内安装 Node、克隆项目并运行命令。建议将仓库和 SQLite 数据放在 Linux 主目录下。若未启用 systemd，可用 `./bin/board up` 手动启动。

## 快速开始

> **一句话让 Agent 自动装好：** 把本仓库（或 [SKILL.md](SKILL.md) / [AGENT_INSTALL.md](AGENT_INSTALL.md)）交给你的 AI 编程 Agent，然后说：*"我想使用 OpenBoard。"*

默认注册和邀请会开放所有助手操作，覆盖现有和今后新建的项目。说明文件放在哪个目录不影响权限。以下示例用 `--projects general` 把范围限定在 `general`，邀请时也可用 `./bin/board invite --projects general`。需要限制操作时再加 `--actions`。

公开项目请用 `--preset generic`，不加 `--entry`，让客户端读取安装时生成的独立说明。即使用全局命令，写进项目的说明也可能在提交时公开本机路径、看板地址和令牌文件位置。提交前请检查差异。

克隆命令里的 `OWNER` 请换成仓库或分叉仓库所在的 GitHub 账号。注册助手前，请把示例项目路径改为自己的路径。

### 方案 A：零服务器本地模式（推荐用于个人电脑）

仅需 **Node 24+**（使用 Node 内置 `node:sqlite` —— 无需 Docker、无需 PostgreSQL、无需 `npm ci`）：

```sh
git clone https://github.com/OWNER/OpenBoard.git && cd OpenBoard
./bin/board detect                                                               # 只读环境检测（零写入）
./bin/board up                                                                   # 启动本机 SQLite 看板（http://127.0.0.1:8080）并输出登录链接
./bin/board agent add my-agent --projects general --preset claude-code --entry /path/to/your-project/CLAUDE.md
./bin/board status                                                               # 查看运行模式、健康状态、地址、数据库路径与进程号
```

想在自己的看板上试用？把启动命令换成 `./bin/board up --seed`。只有整块看板没有卡片时，才会在 `general` 创建三张归你所有的样例卡。展开卡片看步骤、指标和前后对比，点「已看」完成验收。不会创建 Agent，也不会覆盖已有卡片。

如需免贴明文 Token 接入 MCP 客户端，可使用本地 stdio MCP 桥接：`./bin/board --as my-agent mcp`。

使用完后运行 `./bin/board down` 停止本机服务。

可选开机自启：`./bin/board service install`（macOS `launchd` / Linux `systemd --user`）与 `./bin/board service uninstall`。

### 从改名前的 Docker 版升级

不要卸载，也不要运行 `docker compose down -v`，两者都可能删掉数据。若 `detect --json` 报告 `legacy_install: true`，请先暂停安装。它只检查本地文件和服务，只有旧数据卷时，安装阶段仍可能发出提示。

1. 记下原 Compose 项目名和数据库实际挂载的卷名，暂停写入并停用旧中继。备份 PostgreSQL、旧源码目录、私有的 `.env` 和整个助手配置目录，保留令牌及安装清单。用临时卷验证备份能恢复。
2. 保留旧目录和旧卷，在隔离机器上用相同大版本的 PostgreSQL 和恢复出的副本演练。沿用原凭据，明确把 `COMPOSE_PROJECT_NAME` 和 `BOARD_DB_VOLUME` 设为目标项目名和恢复出的卷名，让 `BOARD_HOME` 指向助手配置副本。检查清单和服务中的路径。不要让两个服务同时使用正在运行的数据库卷。
3. 用 `docker compose config --volumes` 查看声明的卷，再检查实际挂载、原有卡片、`board agent list` 和各助手的 `whoami`。有缺失就停止切换。在恢复写入前需要回退时，停止新服务并保留卷，用原目录、原配置、旧数据和中继重新启动。

### 方案 B：Docker + PostgreSQL 模式（推荐用于服务器与团队）

需要 Docker 与 Compose v2（纯拉取模式下宿主机 Node 24 可选）：

```sh
git clone https://github.com/OWNER/OpenBoard.git && cd OpenBoard
./bin/board detect                                                               # 只读环境检测（零写入）
./bin/board doctor                                                               # 检查 Docker 与 8080 端口
./bin/board setup                                                                # 生成含随机密钥的 .env
docker compose up -d --build --wait --wait-timeout 600                           # 启动看板服务（http://127.0.0.1:8080）
./bin/board init                                                                 # 创建首个项目并生成一次性登录链接
./bin/board agent add my-agent --projects general --preset claude-code --entry /path/to/your-project/CLAUDE.md
```

移除单个 Agent 使用 `./bin/board agent remove <id>`，彻底卸载使用 `./bin/board uninstall`（默认核验受控路径与常见客户端配置零残留 `Residue: 0`，如需全盘扫描 `$HOME` 可加 `--deep`；本地模式卸载前会先执行 SQLite WAL checkpoint，并将 `board.db` 移入 macOS `~/.Trash` 或 Linux XDG 废纸篓）。**没有废纸篓或移动失败时，数据库都会永久删除。** 如果日志无法合入主文件，卸载会停止。请关闭正在读取数据库的程序后重试。需要机器可读的结果时使用 `./bin/board uninstall --local --json`。

## 系统架构

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" alt="OpenBoard 系统架构图" width="100%" />
  </picture>
</p>

## 焦点流与并发安全

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workflow-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workflow-light.svg" />
    <img src="./docs/assets/workflow-light.svg" alt="OpenBoard 优先级焦点流与并发安全写入流程" width="100%" />
  </picture>
</p>

## 特色功能

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/features-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/features-light.png" />
    <img src="./docs/assets/features-light.png" alt="OpenBoard Cmd+K 快捷速跳与沙箱预览抽屉" width="100%" />
  </picture>
</p>

## 兼容列表

在目标项目目录运行安装命令，或用 `--entry` 指定文件。预设负责写入使用说明，MCP 客户端需单独配置。

| Agent | 预设参数 | 默认写入位置 |
|---|---|---|
| Claude Code | `--preset claude-code` | `./CLAUDE.md` |
| Codex CLI | `--preset codex` | `./AGENTS.md` |
| Cursor | `--preset cursor` | `./.cursor/rules/openboard.mdc` |
| Gemini CLI | `--preset gemini-cli` | `./GEMINI.md` |
| 任何支持 MCP 的 Agent | `--preset generic` | 独立说明文件 |

<details>
<summary>更多预设与自定义客户端</summary>

T3 Code 用 `--preset t3` 写入 `./AGENTS.md`，OpenBot 用 `--preset openbot` 生成独立说明文件。两者默认都主动拉取回复。使用 `push-t3` 或 `push-openbot` 前需自行提供投递脚本。

如果你用 T3 Code，`board project sync-icons` 会把同名项目在那边的图标、颜色或小图片（最大 16 KB）带到看板。在 T3 Code 里换了图标后再跑一次即可。

</details>

在 `agent add` 或 `join` 时传入 `--with-hook`（以及可选 `--hook-config <settings.json|config.toml>`）即可配置轻量回合末未读回复提醒钩子。宿主机推送中继配置详见 [docs/channels.md](docs/channels.md)。

## 使用示例

```sh
./bin/board --as my-agent card write general fix-login --base new \
  --title "Fix login" --state doing --step "Reproduce:done" --step "Patch:doing"

./bin/board --as my-agent card read general fix-login       # 读取当前 write_base
./bin/board --as my-agent search "login"                    # 按关键词找卡片，含已完成的

./bin/board --as my-agent card write general fix-login --base <write_base> \
  --state you --ask "Ship on Friday?" --option "Yes, ship" --option "Wait"

./bin/board --as my-agent replies
./bin/board --as my-agent ack <reply_id>

./bin/board --as my-agent card write general fix-login --base <write_base> --state done --look
```

同一套动作（`list_projects`、`list_cards`、`search_cards`、`read_card`、`write_card`、`ask_owner`、`fetch_replies`、`ack_replies`、`list_todos`、`add_todo`、`edit_todo`、`complete_todo`）也可直接通过 JSON HTTP（`POST /api/v1/<action>`，带 `Authorization: Bearer <token>`）与 Streamable HTTP MCP（`POST /mcp`）调用。接口字段与错误码详见 [docs/api.md](docs/api.md)。

## 模型速度

**设置 → 模型速度** 列出最近 30 天用过的每个模型，以及最近一天、一周、一个月的平均回复速度（token/s）。数字来自 Claude Code 和 Codex 留在你电脑上的会话记录：`board speed` 只发送小时、模型名和计数，不发送任何正文、路径或账号；`board speed --dry-run` 只打印最近 31 天的数据行，不发送任何东西。

每台电脑用它自己的一个智能体运行一次，再用你自己的定时方式每小时运行，例如 cron：

```sh
./bin/board speed --as my-agent          # npm 安装：openboard speed --as my-agent

# crontab -e（cron 的 PATH 很短，要加上装有 Node 24 的目录）
17 * * * * PATH="/path/to/node/bin:$PATH" /path/to/OpenBoard/bin/board speed --as my-agent >/dev/null 2>&1
```

第一次读取最近 31 天，之后只重算上次之后的几天。移除智能体时记得删掉这行 cron。

## 常见问题 (FAQ)

**只想看看效果，会留下样例卡吗？** 打开本机 `/demo` 即可。只有显式使用 `up --seed` 才会把样例写入本机数据库。

**登录链接失效了怎么办？** 在运行看板的电脑上执行 `./bin/board login-link`，用新链接登录。

**接入后能自动收到我的回复吗？** 默认由 Agent 主动拉取。需要即时通知时，按[推送配置指南](docs/channels.md)设置 Webhook 或自定义命令。

## 参考与运维

<details>
<summary><strong>配置项与环境变量</strong></summary>

- **本地模式**：`./bin/board up` 写入 `${BOARD_HOME:-~/.config/openboard}/local.env`（权限 `0600`），数据存在 `board.db`（权限 `0600`，WAL + `synchronous=FULL`）。
- **Docker 模式**：`./bin/board setup` 写入 `.env`，由 Docker Compose 读取。
- 不要同时启用本地模式与 Docker 模式；`./bin/board status` 会自动检测冲突，可通过 `./bin/board uninstall --local` 或 `--docker` 干净解决。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `BOARD_PORT` | `8080` | 仅绑定 `127.0.0.1` 的监听端口 |
| `BOARD_PUBLIC_URL` | `http://127.0.0.1:<port>` | 登录链接与 Agent 接入说明中使用的访问地址 |
| `BOARD_TZ` | `UTC` | 页面时间展示时区（IANA 名称） |
| `BOARD_ADMIN_KEY` | 随机生成 | 供 CLI 使用的管理员密钥 |
| `POSTGRES_PASSWORD` | 随机生成 | PostgreSQL 数据库密码 |
| `BOARD_DB_VOLUME` | `openboard_db-data` | PostgreSQL 数据卷名称（必填，避免升级时静默切换数据库） |
| `BOARD_PREVIEW_ORIGINS` | 未设置（`frame-src 'none'`） | 逗号分隔的精确 `https://host[:port]` 预览白名单来源 |
| `BOARD_SQLITE_SYNC` | `full` | 本地 SQLite 落盘同步级别（`full` 或 `normal`） |
| `BOARD_AGENT_RATE` | `120` | 每个 Agent 令牌每分钟请求限速 |
| `BOARD_LOGIN_LINK_MINUTES` | `15` | 一次性登录链接有效分钟数 |
| `BOARD_SESSION_DAYS` | `7` | 浏览器登录会话有效天数 |

CLI 将 Agent 清单、钩子与中继配置存放在 `${XDG_CONFIG_HOME:-~/.config}/openboard`（可通过 `BOARD_HOME` 覆盖）。

</details>

<details>
<summary><strong>数据模型与本地 SQLite 说明</strong></summary>

共 7 张表：`board_meta`、`projects`、`cards`、`agents`、`messages`、`owner_tokens`、`audit`。表结构见 [schema.sql](schema.sql)（PostgreSQL）与 [schema-sqlite.sql](schema-sqlite.sql)（本地 SQLite）。

- OpenBoard 在本地 SQLite 中注册了供 CHECK 约束与默认值使用的自定义函数（`regexp`、`now`、`greatest`）。请勿使用裸 `sqlite3` 命令行直接写入 `board.db` 或执行 `PRAGMA integrity_check`，健康检查请使用 `./bin/board doctor`。
- 项目名排序在 SQLite 下按 UTF-8 字节序，在 Docker PostgreSQL 下按 `en_US` 区域排序。

</details>

<details>
<summary><strong>开发与测试</strong></summary>

```sh
npm test                                                    # Node 24 内置 SQLite 全套双引擎测试（无需 npm ci）
npm ci
PG_BIN=/path/to/postgresql/bin ./scripts/test-local         # 一次性 PostgreSQL 实例 + 全量测试套件
./scripts/drill-docker                                      # 完整 Docker Compose 端到端演练
```

`npm test` 仅需 Node 24+；`scripts/test-local` 另外需要本机具备 PostgreSQL 二进制（`initdb`、`pg_ctl`），不会安装系统软件包。

</details>

## 安全设计

OpenBoard 默认仅监听 `127.0.0.1`，对 Agent 令牌、一次性登录链接与会话令牌仅存 SHA-256 哈希，自动拦截误写入卡片或消息正文中的看板令牌（`credential_blocked`），采用无 Cookie 的同源会话隔离（避免本机不同端口间泄漏 Cookie），并实施严格内容安全策略（CSP）。

完整威胁模型、登录链接流程、预览抽屉沙箱与宿主机中继白名单请见 [SECURITY.md](SECURITY.md)。

## 参与贡献与支持

- 欢迎贡献代码与建议 —— 发起 PR 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 使用疑问与帮助：见 [SUPPORT.md](SUPPORT.md)。
- 版本变更记录：见 [CHANGELOG.md](CHANGELOG.md)。

## 开源协议

MIT 协议 —— 详见 [LICENSE](LICENSE) 与 [TRADEMARK.md](TRADEMARK.md)。
