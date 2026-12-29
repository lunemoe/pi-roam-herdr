# Herdr

`pi-roam-herdr` 在 [Pi Roam](https://github.com/earendil-works/pi) 对话旁继续使用 [Herdr](https://herdr.dev) 里的 Codex、Claude Code 和 Shell。你可以先让 Pi 只读观察，按需授权它发下一条消息，随时回到原终端亲自操作。

![终端与 Pi 对话并排，显示构建结果和等待输入的测试](docs/pi-roam-herdr-terminal.png)

## 安装

准备 Node.js 26.15.1+、Pi Roam 1.12.x 和运行中的 Herdr 0.9.5。只选一种安装来源。

- 使用已发布版本，执行 `pi-roam plugin install npm:pi-roam-herdr`。
- 使用当前源码，在仓库根目录执行 `npm ci --ignore-scripts` 和 `pi-roam plugin install "$PWD"`。本地改动通过 `pi-roam apply` 热加载。

在 Pi Roam 插件列表确认 Herdr 已加载，从输入框或会话的「+」打开面板。所有者可查看所选 Herdr 服务上的终端，在切换器搜索、按会话筛选、分屏监看、用「人工接管」处理待输入内容。主窗格可输入，副屏只读。Agent 能力和委派记录在「Herdr 工具」中分别控制。

Herdr 未启动或连接中途断开时，页面用「Herdr 尚未启动 / 连接已中断」说明情况并提示在终端运行 `herdr`，保留退避自动重连和「立即重试」，不会自行启动 Herdr 服务。登录失效和缺少所有者权限有单独提示；原始诊断折叠在「诊断详情」中。Code Mode 的 `zero__herdr__tools__*` 工具也会把离线、连接中断、认证和权限失败映射为可操作错误，保留脱敏后的诊断并提示启动后重试，普通命令失败不受影响，恢复后下一次调用重新读取快照。

在命令记录中可按目录、退出码和输出筛选，查看保留的日志，或选择「请 Pi 复验」生成草稿。待办栏回到等待输入的终端及未领取任务。

**TUI 与 Core 分工。** 直接复用已有 Codex、Claude Code 等对话时使用 TUI 面板、关联和人工接管，不需要启用 Core。本地 TUI 事件让页面更快重新读取快照，断线或漏事件由新快照和轮询补足。Core 是默认关闭的实验性只读观察器，仅显示 Core 终端的地址、状态、进度及阻塞类别；它不迁移会话，也不作为任务验收依据。设置 `PI_HERDR_CORE_BIN` 后可在切换器查看。

## 继续已有对话

1. 打开目标 Pi 对话。在 Herdr 切换器选「全部」，按项目路径或 Agent 名称找到原窗格，核对屏幕和终端 ID。TUI 保留原对话和进程，无需启用 Core。
2. 选「更多操作 → 关联到当前对话 → 确认关联」。默认只读 24 小时。Pi 可用 `tree`、`peek` 和 `wait` 查看屏幕、等待状态变化。关联不会移动焦点，也不授予按键、运行命令或关闭外部终端的权限。
3. 需要续聊时，在确认前勾选「同时允许向此命名 Agent 发送提示」。已只读关联时先解除再关联。只有 Herdr 识别的命名 Agent 可以授权，标题不能代替名称。让 Pi 先核对草稿、阻塞和当前任务，再用 `prompt`。进程更换后重新授权。超时先查看屏幕，避免重复提交。
4. 需要你回答时选「人工接管 15 分钟」。插件暂停 Agent 输入和关闭操作。运行中的命令、读取、领取结果及其他 Herdr 客户端仍可继续。完成后选「交还控制权」。解除关联会保留运行中的程序。

## 运行和领取任务

从「项目窗格」创建会话 Shell，或在 Pi Roam Code Mode 中执行以下示例。创建一次即可，后续复用同名 Shell。

```js
const shell = "build";
const { shells } = await tools.zero__herdr__tools__list({});
if (!shells.some(row => row.shell === shell)) await tools.zero__herdr__tools__open({ name: shell });
const run = tools.zero__herdr__tools__run;
const job = await run({ shell, command: "npm run check", timeout: 30 });
return job.timedOut ? await run({ shell, collect: job.runId, timeout: 120 }) : job;
```

- 超时只结束等待。用 `list({recent:true})` 查看状态、来源、耗时及最近记录，`run({shell,preview:runId})` 查看预览，`run({shell,collect:runId})` 领取；再次超时仍用相同 ID。结果已不需要时，由发起对话用 `run({shell,discard:runId})` 明确放弃，或在命令记录中确认放弃。仅已确认退出码的已完成任务可以放弃，不会删除历史记录。新命令加 `wake:true` 可在超时后由 Pi Durable 跟踪最多 24 小时，完成后唤醒来源对话，可能产生模型费用。
- 从工具卡片打开对应命令，点击本地路径和行号进入 Pi Files。「请 Pi 复验」生成可编辑草稿。发送之前检查目录、敏感内容及命令副作用。标记待办已处理只隐藏提醒。

失败的命令可在命令记录中选「记录失败证据」建立复验记录。记录只保留退出码、目录、命令、关键错误行、有明确行号的错误位置，以及归档该次运行时观测到的 Git 分支、HEAD 提交和工作区状态，不复制完整输出。之后在同一对话和 Shell 中完成的运行可由所有者选「关联为复验」，界面列出 Git 分支、提交、工作区和目录的变化；Git 或目录不可用时显示明确原因，不会把未知变化当作修复。复验通过只说明这次运行成功，必须由所有者选「所有者确认已解决」才算验收；已确认的记录需先选「重新打开复核」再关联新的复验，新复验会清除原确认。错误位置仅在输出确有 `路径:行号` 时链接到 Pi Files。记录按对话隔离、仅所有者页面可读写，保存在私有存储中，保留 30 天，每个对话最多 32 条、每条最多 8 次复验，不发送给 Agent 或外部终端。

## 给外部 Agent 派活与验收

先按上文为命名 Agent 单独授权提示。核对屏幕确认空闲或刚完成且没有草稿，再用 `prompt({target,text,taskId,criteria})` 派发一次带编号的任务；`criteria` 只留给本地验收，不发送给 Agent。也可在面板的委派记录里填写、发送和查看已授权终端，所有者可查看历史记录。

用 `delivery({taskId})` 读取最新状态、提交回执和可写阶段，以最新 `revision` 追加阻塞、自报完成（`reported`）或实际检查到的交付证据（`evidence`）。所有者核对证据后在界面选择「验收」或「要求修改」。空闲、自报完成、交付证据和验收通过是分开的状态；验证不通过可继续补证据。提交超时会留下「提交不确定」，先看屏幕并用 `delivery` 查记录，禁止直接重发。

## 权限与隐私

默认同一 Pi 会话共享命名 Shell 和历史，其他对话可以凭准确 ID 领取结果。外部关联仅供指定对话使用。升级时检查 `PI_HERDR_SCOPE`，设为 `all` 会跨会话开放观察、提示和焦点操作，解除关联也无法收回这项全局权限。

终端拥有当前系统用户的权限。用独立账号或机器隔离不可信程序。命令、日志、屏幕、任务文字和验收证据可能包含凭据，按需脱敏。关联的提示授权及委派记录按对话和目标隔离；撤销关联或进程更换会阻止 Agent 继续访问，不影响所有者查看留存证据。

使用受支持的 Node.js 26.15.1+、Pi Roam 1.12.x 和 Herdr 0.9.5；Linux Bash 是主要验证环境。请通过 GitHub 私下向维护者报告安全问题，仅提供版本、影响和脱敏复现步骤。

[架构、配置与保留期限](ARCHITECTURE.md) · [开发和测试](AGENTS.md) · [MIT 许可](LICENSE)
