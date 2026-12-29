# Herdr for Pi Roam

在 [Pi Roam](https://github.com/earendil-works/pi) 对话旁继续使用 [Herdr](https://herdr.dev) 里的 Codex、Claude Code 和 Shell。你可以先让 Pi 只读观察，按需授权它发下一条消息，随时回到原终端亲自操作。

![终端与 Pi 对话并排，显示构建结果和等待输入的测试](docs/pi-roam-herdr-terminal.png)

## 安装

准备 Node.js 26.15.1+、Pi Roam 1.12.x 和运行中的 Herdr 0.9.5。只选一种安装来源。

- 使用已发布版本，执行 `pi-roam plugin install npm:pi-roam-herdr`。
- 使用当前源码，在仓库根目录执行 `npm ci --ignore-scripts` 和 `pi-roam plugin install "$PWD"`。本地改动通过 `pi-roam apply` 热加载。

在 Pi Roam 插件列表确认 Herdr 已加载，从输入框或会话的「+」打开面板。所有者可以查看所选 Herdr 服务上的终端。Agent 能力在「Herdr 工具」中逐项开关。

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

- 超时只结束等待。用 `list({recent:true})` 确认 ID，`run({shell,preview:runId})` 查看预览，`run({shell,collect:runId})` 领取。再次超时仍用相同 ID。新命令加 `wake:true` 可在超时后由 Pi Durable 跟踪最多 24 小时，完成后唤醒来源对话，可能产生模型费用。
- 从工具卡片打开对应命令，点击本地路径和行号进入 Pi Files。「请 Pi 复验」生成可编辑草稿。发送之前检查目录、敏感内容及命令副作用。标记待办已处理只隐藏提醒。

## 权限与隐私

默认同一 Pi 会话共享命名 Shell 和历史，其他对话可以凭准确 ID 领取结果。外部关联仅供指定对话使用。升级时检查 `PI_HERDR_SCOPE`，设为 `all` 会跨会话开放观察、提示和焦点操作，解除关联也无法收回这项全局权限。

终端拥有当前系统用户的权限。用独立账号或机器隔离不可信程序。命令、日志和屏幕可能包含凭据，引用前先脱敏。请通过 GitHub 私下向维护者报告安全问题，仅提供版本、影响和脱敏复现步骤。

[架构、配置与保留期限](ARCHITECTURE.md) · [开发和测试](AGENTS.md) · [MIT 许可](LICENSE)
