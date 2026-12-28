> 请优先用当前的 OpenBoard 源码，没有就从 https://github.com/JasonHMY/OpenBoard 下载，按 AGENT_INSTALL.md 在独立目录安装或续用，隔离 HOME、BOARD_HOME 和端口，只写临时项目说明，保留数据，不改全局或现有项目配置、不装自启服务，在本机浏览器为我打开主人页，不显示凭据、不代答，发一张首问卡并只接收和确认我对它的回复。

直接复制上面这句话发给 Claude Code、Codex 或 Gemini CLI，即可按 [AGENT_INSTALL.md](AGENT_INSTALL.md) 开始安装或续用。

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
  <a href="#自定义看板">自定义</a> &middot;
  <a href="#升级与回退">升级与回退</a> &middot;
  <a href="./docs/README.md">文档索引</a> &middot;
  <a href="./docs/architecture.md">架构与 Fork</a> &middot;
  <a href="./ROADMAP.md">路线图</a> &middot;
  <a href="./SECURITY.md">安全模型</a>
</p>

<p>
  在实际本机看板地址后加 <code>/demo</code> 即可免登录体验，操作不会改动真实卡片。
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

- **本地 SQLite 或 Docker + PostgreSQL** —— 本机只需 Node 24 即可直接用内置 `node:sqlite` 运行（无需 Docker、无需 PostgreSQL、无需 `npm ci`）；服务器与团队场景可使用 Docker Compose + PostgreSQL 17。全仓库仅 1 个生产依赖（`pg`），零前端构建步骤。
- **单列优先级焦点流界面 + 免登录 `/demo`** —— 需要你拍板的决策（`等你定` / `Needs you`）与等待验收的成果（`做完待看` / `Done - look`）自动置顶，支持卡片内一键回复与 5 秒撤销栈、展开式底部新任务面板、分段步骤进度条与圆环、`Cmd+K` 全局速跳、`?` 快捷键、深浅主题、中英文界面切换，以及离线免登录的 `/demo` 交互演示。
- **只有你能做的事单独成待办** —— 每个项目一栏：点圆圈打勾、可撤销、先放着或不做了；Agent 能添加、有依据时划掉，改不回你点过的，并用一条消息得知你做了什么。
- **并发安全的乐观锁写入** —— 每张卡片携带签名后的 `write_base` 版本令牌（`<version>.<signature>`），多个并行 Agent 写入同一张卡时绝不会静默互相覆盖。
- **三种接入方式，同一套契约** —— 命令行（`./bin/board`）、纯 JSON HTTP（`/api/v1/*`）与无状态 Streamable HTTP MCP（`/mcp`）共享同一套动作与校验逻辑。
- **按需开启的沙箱预览抽屉** —— 默认禁用内嵌（`frame-src 'none'`），管理员可通过 `BOARD_PREVIEW_ORIGINS` 精确白名单 HTTPS 来源，在隔离的 `sandbox="allow-scripts"` 侧边抽屉中安全查看 HTML 报告与可视化预览。
- **可逆的单 Agent 接入** —— 每个 Agent 拥有独立的 `0600` 权限令牌和可逆本地清单；移除 Agent 时立即吊销令牌、交还进行中的卡片、还原由它改过的文件。运行 `board doctor <id>`，确认输出包含 `0 hits` 和 `exit 0`。
- **默认拉取，可选宿主机推送唤醒** —— 任何环境（含纯 Docker 宿主机）默认可直接拉取回复；如需实时唤醒，可启用内置宿主机中继（Webhook 或自定义脚本），具备严格目标白名单、双层 SSRF 防护与快照绑定的投递许可。
- **权限可以随时改** —— 在 Agents 页面或用 `board agent access` 关闭、开启某个 Agent 的读写，或只开到某个时间点。每次改动都有记录，可撤销。
- **完整审计日志** —— 每一次卡片写入、提问、回复、派单、路由变更、确收、Agent 增删与令牌吊销都有据可查。

## 平台支持

本机模式需要 **Node 24+**。macOS 和 Linux 可直接运行。Windows 请在 **WSL2** 的 Linux 发行版内安装 Node、克隆项目并运行命令，并将源码目录和 SQLite 数据目录都放在 Linux 主目录下。若未启用 systemd，可按下文手动启动。

## 快速开始

把本页第一句话发给你的助手。它会按 [安装指南](AGENT_INSTALL.md) 操作，在本机浏览器打开看板。找到「等你定」里的第一张卡片，点选或输入回答，助手会确认收到这条回复。登录链接只供你自己使用。支持技能的客户端也可以用 [SKILL.md](SKILL.md)。

OpenBoard 支持两种本机运行方式以及 Docker：

- **独立工作区（`--workspace <目录>`）** —— 隔离 `HOME`、`BOARD_HOME`、空闲本机端口与临时 `project/` 说明文件，不改动你机器上的其他配置，推荐用于 Agent 首次安装与试用。
- **手动本机模式（`./bin/board up`）** —— 直接使用 `${BOARD_HOME:-~/.config/openboard}` 与 `BOARD_PORT`（默认 `8080`），不加 `--workspace`。
- **Docker + PostgreSQL** —— 适合服务器与团队部署（见下方方案 B）。

### 方案 A：在独立目录安装本机版

需要 **Node 24+** 和内置 SQLite，无需 Docker 或 `npm ci`。选一个 Git 仓库之外的空目录，任一步失败就停下。独立工作区不会查找或导入旧看板；已有卡片请回到原代码目录和数据目录。如果本地已有源码，创建独立目录后留在原源码目录即可，跳过克隆步骤。

```sh
mkdir -m 700 "$HOME/OpenBoard-local"
cd "$HOME/OpenBoard-local"
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board --workspace "$HOME/OpenBoard-local" detect --json
./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open --wait
```

Claude Code 和 Gemini CLI 用户请把 `codex` 分别换成 `claude-code` 和 `gemini-cli`。如果检测到旧版、模式冲突或其他安装，请先按 [安装指南](AGENT_INSTALL.md) 核对。访问时用 `first-run` 或 `status` 返回的实际地址。**请把源码和独立工作区留在原位置。** 助手的命令需要用到这两个目录。私人数据不要放进 Git。

在浏览器里回答即可，命令会等最多两分钟；若返回 `waiting`，在原代码目录再运行 `first-run --wait` 继续等（去掉 `--wait` 只查一次）。部分 Agent 临时宿主在回合结束后会停掉后台进程；如果页面打不开，回到原代码目录先执行 `open` 按原端口重启并重新打开主人页（不会读取或确认回复）：

```sh
cd "$HOME/OpenBoard-local/OpenBoard"
./bin/board --workspace "$HOME/OpenBoard-local" open
./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait
./bin/board --workspace "$HOME/OpenBoard-local" status
./bin/board --workspace "$HOME/OpenBoard-local" --as codex cards general
```

**登录时自动启动**

需要自启时，告诉助手「请让这个 OpenBoard 在我登录电脑时自动启动。」可以先用 `./bin/board --workspace "$HOME/OpenBoard-local" service status` 检查已有服务，再运行 `./bin/board --workspace "$HOME/OpenBoard-local" service install`。支持 macOS 和启用了用户级 systemd 的 Linux 桌面。取消自启用 `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`。手动停止用 `./bin/board --workspace "$HOME/OpenBoard-local" down`。

**手动本机模式**下，请在自己的私人终端运行 `./bin/board up`，屏幕会显示一次性登录链接。用 `./bin/board down` 停止服务。数据与 `local.env` 位于 `${BOARD_HOME:-~/.config/openboard}`。

单独接入更多助手时，`agent add` 和邀请默认开放所有项目和操作，请显式指定 `--projects general` 和 `--actions`。公开项目可用 `--preset generic` 生成独立说明。独立工作区的所有命令都要保留 `--workspace "$HOME/OpenBoard-local"`，包括 `./bin/board --workspace "$HOME/OpenBoard-local" --as codex mcp`。

### 方案 B：Docker + PostgreSQL 模式（推荐用于服务器与团队）

需要 Docker 与 Compose v2（纯拉取模式下宿主机 Node 24 可选）：

```sh
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board detect                                                               # 只读环境检测（零写入）
./bin/board doctor                                                               # 检查 Docker 与目标端口
./bin/board setup                                                                # 生成含随机密钥的 .env
docker compose up -d --build --wait --wait-timeout 600                           # 默认监听 127.0.0.1:${BOARD_PORT:-8080}
./bin/board init                                                                 # 创建首个项目并生成一次性登录链接
./bin/board agent add my-agent --projects general --actions list_projects,list_cards,read_card,write_card,ask_owner,fetch_replies,ack_replies --preset claude-code --entry /path/to/your-project/CLAUDE.md
```

宿主机有 Node 24+ 时，可用 `./bin/board --as my-agent mcp` 连接本地 stdio MCP 客户端，无需把令牌粘进配置。

### 停用或卸载看板

**独立工作区。** 请按[停用独立工作区](AGENT_INSTALL.md#retire-a-private-installation)的步骤停止服务，私下备份整个目录。带 `--workspace` 时，卸载命令只允许执行只读检查 `uninstall --check`。省略工作区参数可能会操作另一块看板。

**其他安装方式。** 先备份数据，确认要操作的是哪块看板。移除单个 Agent 用 `./bin/board agent remove <id>`，再用 `./bin/board doctor <id>` 确认输出包含 `0 hits` 和 `exit 0`；卸载整套安装用 `./bin/board uninstall`（加 `--deep` 扫描整个 `$HOME`；本地模式卸载前先做 WAL checkpoint 并将 `board.db` 移入 macOS `~/.Trash` 或 Linux XDG 废纸篓）。`board uninstall` 会刻意保留你的 `custom/` 自定义目录，以及本机升级留下的 `upgrade/` 目录（数据库备份、旧配置和管理员密钥，见 [docs/upgrading.md](docs/upgrading.md)）。只要其中一个还在，残留检查就会把数据目录算进去。移动前请两个都查看；只移走其中一个，并不代表就能得到 `Residue: 0`。**没有废纸篓或移动失败时，数据库会被永久删除。** 若日志无法合入主文件，卸载会停止，请关闭其他读取程序后重试。需要机器可读输出时用 `./bin/board uninstall --local --json`。

## 自定义看板

只需编辑一个放在 Git 仓库之外的可选 JSON 文件，升级代码时不会被覆盖（详见 [docs/customization.md](docs/customization.md)）：

- 独立工作区（`--workspace DIR`）：`DIR/data/custom/settings.json`
- 手动本机模式（`board up`）：`${BOARD_HOME:-~/.config/openboard}/custom/settings.json`
- Docker 模式：只读挂载目录并设置 `BOARD_CUSTOM_DIR`（见 [docs/customization.md](docs/customization.md)）

同时修改看板名称、主题色、分组顺序/名称，并增加一个自定义 Agent 预设的极简例子：

```json
{
  "name": "Night Shift",
  "theme": { "accent": "#7c3aed" },
  "sections": {
    "order": ["you", "stopped", "doing"],
    "hidden": ["done-before"],
    "names": { "doing": "进行中" }
  },
  "presets": {
    "reviewer": {
      "base": "codex",
      "label": "Night Reviewer",
      "instructions": ["Read open cards before starting."]
    }
  }
}
```

首次安装完成后再保存设置。用 `node src/settings.js /path/to/custom/settings.json` 检查写法。名称、颜色和分组约 10 秒内生效，语言、主题模式和标签页图标需要刷新页面。未在页面手动切换语言且未在 `custom/settings.json` 设置 `language` 时，界面按浏览器首选语言显示（`zh` 开头用中文，其余用英文）。要让新助手只读一个项目，可运行 `./bin/board --workspace "$HOME/OpenBoard-local" agent add night-review --preset reviewer --projects general --actions list_cards,read_card`。

## 升级与回退

`scripts/upgrade.mjs` 仅支持**手动停服后的本地 SQLite**（`board up` 或 `--workspace ... first-run`）以及**手动托管的本地专用 Unix socket PostgreSQL 17/18** 源码部署，会先备份、恢复副本并校验迁移后再切换。它**不支持** Docker Compose、自动托管的登录自启服务（`service install`）、纯 npm 安装或远程/共享数据库。完整步骤与前提见 [docs/upgrading.md](docs/upgrading.md)。

先按[升级指南](docs/upgrading.md)停止写入，确认原源码目录（`OLD`）、原数据目录（`OLD_HOME`）、单独下载并核对过的新版目录（`NEXT`）和完整提交号（`COMMIT`）。在你自己的终端里执行升级。

```sh
BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --from "$OLD" --to "$COMMIT"
```

**回退与异常恢复：** 升级中断或断电后，先执行 `BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --status` 查看状态。尚未切换时直接用原代码目录（`$OLD`）恢复启动即可；一旦切换并产生新写入，**绝不要用旧快照覆盖后续数据**，应保留两份状态，改用经过评审的前向修复或在新目录单独演练恢复。详见 [docs/upgrading.md](docs/upgrading.md)。

### 从改名前的 Docker 版升级

不要卸载，也不要运行 `docker compose down -v`，两者都可能删掉数据。若 `detect --json` 报告 `legacy_install: true`，请先暂停安装。它只检查本地文件和服务，只有旧数据卷时，安装阶段仍可能发出提示。

1. 记下原 Compose 项目名和数据库实际挂载的卷名，暂停写入并停用旧中继。备份 PostgreSQL、旧源码目录、私有的 `.env` 和整个助手配置目录（含令牌及安装清单）。用临时卷验证备份能恢复。
2. 保留旧目录和旧卷，在隔离机器上用相同大版本的 PostgreSQL 和恢复出的副本演练。沿用原凭据，明确设置 `COMPOSE_PROJECT_NAME` 和 `BOARD_DB_VOLUME`，让 `BOARD_HOME` 指向助手配置副本。不要让两个服务同时使用正在运行的数据库卷。
3. 用 `docker compose config --volumes` 查看声明的卷，再检查实际挂载、原有卡片、`board agent list` 和各助手的 `whoami`。有缺失就停止切换。在恢复写入前需要回退时，停止新服务并保留卷，用原目录、原配置、旧数据和中继重新启动。

## 文档与 Fork 导航

如果你用的是本地打包版本，请到 [GitHub 仓库](https://github.com/JasonHMY/OpenBoard) 查看完整指南和截图。

| 文档 | 适用对象与内容 |
|---|---|
| [docs/README.md](docs/README.md) | 完整文档目录与按角色阅读路径 |
| [AGENT_INSTALL.md](AGENT_INSTALL.md) 与 [SKILL.md](SKILL.md) | Agent 首次安装、续用与日常使用说明 |
| [docs/customization.md](docs/customization.md) | `custom/settings.json` 全部字段、自定义预设与 Fork 样式/文案改法 |
| [docs/upgrading.md](docs/upgrading.md) | 备份优先的本机升级、`--status`、故障恢复与适用边界 |
| [docs/architecture.md](docs/architecture.md) | 系统接口、模块地图、信任边界与 Fork 同步上游指南 |
| [ROADMAP.md](ROADMAP.md) | 已发布能力、当前重点与明确不做的事项 |
| [docs/api.md](docs/api.md) 与 [docs/channels.md](docs/channels.md) | HTTP API、MCP 桥接与可选宿主机推送中继 |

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

你也可以在 `custom/settings.json` 里定义自己的可复用预设（见 [docs/customization.md](docs/customization.md)）。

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
./bin/board speed --as my-agent

# crontab -e（cron 的 PATH 很短，要加上装有 Node 24 的目录）
17 * * * * PATH="/path/to/node/bin:$PATH" /path/to/OpenBoard/bin/board speed --as my-agent >/dev/null 2>&1
```

第一次读取最近 31 天，之后只重算上次之后的几天。移除智能体时记得删掉这行 cron。

## 常见问题 (FAQ)

**只想看看效果，会留下样例卡吗？** 打开运行中看板的实际地址加 `/demo` 即可。只有显式使用 `up --seed` 才会把样例写入本机数据库。

**登录链接失效了怎么办？** 在运行看板的电脑上由你本人在私密终端恢复，切勿让 Agent 代你打印或打开链接。独立工作区请先在原源码目录执行 `./bin/board --workspace "$HOME/OpenBoard-local" open`：它会重启已停止的看板，并在浏览器里打开已登录的页面。打不开浏览器时，再执行 `./bin/board --workspace "$HOME/OpenBoard-local" login-link` 获取一次性新链接。`--workspace` 必须紧跟在 `./bin/board` 后面。每次使用同一个工作区路径。手动本机模式或 Docker 执行 `./bin/board login-link`。

**接入后能自动收到我的回复吗？** 默认由 Agent 主动拉取。需要即时通知时，按[推送配置指南](docs/channels.md)设置 Webhook 或自定义命令。

## 参考与运维

<details>
<summary><strong>配置项与环境变量</strong></summary>

- **独立工作区（`--workspace DIR`）**：将 `HOME` 隔离在 `DIR/home`、`BOARD_HOME` 隔离在 `DIR/data`，自动分配空闲本机端口并保存在 `DIR/data/local.env`。
- **手动本地模式**：`./bin/board up` 写入 `${BOARD_HOME:-~/.config/openboard}/local.env`（权限 `0600`），数据存在 `board.db`（权限 `0600`，WAL + `synchronous=FULL`）。
- **Docker 模式**：`./bin/board setup` 写入 `.env`，由 Docker Compose 读取。
- 如果 `./bin/board status` 提示本地模式与 Docker 冲突，先保留数据，确认原来用的是哪一套。卸载任一模式都可能删除数据。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `BOARD_PORT` | `8080` | 手动本地或 Docker 模式绑定 `127.0.0.1` 的端口（`--workspace ... first-run` 会自动分配空闲端口） |
| `BOARD_PUBLIC_URL` | `http://127.0.0.1:<port>` | 登录链接与 Agent 接入说明中使用的实际访问地址 |
| `BOARD_TZ` | 本机新装用电脑时区，Docker 和直接运行的服务器用 `UTC` | 填 IANA 时区名称。首次运行 `board up` 时，`--tz` 优先。旧版保存的时区（含 `UTC`）会保留。在 [custom/settings.json](docs/customization.md) 里设置 `timezone` 即可覆盖，无需重装。 |
| `BOARD_CUSTOM_DIR` | `<data>/custom` | 存放 `settings.json` 的自定义目录绝对路径 |
| `BOARD_ADMIN_KEY` | 随机生成 | 供 CLI 使用的管理员密钥 |
| `POSTGRES_PASSWORD` | 随机生成 | PostgreSQL 数据库密码 |
| `BOARD_DB_VOLUME` | `openboard_db-data` | PostgreSQL 数据卷名称（必填，避免升级时静默切换数据库） |
| `BOARD_PREVIEW_ORIGINS` | 未设置（`frame-src 'none'`） | 逗号分隔的精确 `https://host[:port]` 预览白名单来源 |
| `BOARD_SQLITE_SYNC` | `full` | 本地 SQLite 落盘同步级别（`full` 或 `normal`） |
| `BOARD_AGENT_RATE` | `120` | 每个 Agent 令牌每分钟请求限速 |
| `BOARD_LOGIN_LINK_MINUTES` | `15` | 一次性登录链接有效分钟数 |
| `BOARD_SESSION_DAYS` | `7` | 浏览器登录会话有效天数 |

CLI 将 Agent 清单、钩子与中继配置存放在 `${XDG_CONFIG_HOME:-~/.config}/openboard`（可通过 `BOARD_HOME` 覆盖，或位于 `--workspace DIR` 下的 `DIR/data`）。

</details>

<details>
<summary><strong>数据模型与本地 SQLite 说明</strong></summary>

共 8 张表：`board_meta`、`projects`、`agents`、`cards`、`messages`、`todos`、`owner_tokens`、`audit`。表结构见 [schema.sql](schema.sql)（PostgreSQL）与 [schema-sqlite.sql](schema-sqlite.sql)（本地 SQLite）。宿主机上的私密文件并不都在一处，备份时请逐项核对。`local.env`、`custom/settings.json`（未用 `BOARD_CUSTOM_DIR` 另指目录时）、Agent 令牌与清单、中继配置位于 `BOARD_HOME`（独立工作区为 `DIR/data`）。`first-run.json` 位于工作区根目录 `DIR`，不在 `data/` 里。Docker 的 `.env` 位于源码根目录，不在 `BOARD_HOME` 里。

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
