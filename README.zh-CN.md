# Herdr for Pi Roam

**`pi-roam-herdr` 通过 [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) 的原生插件接口，把 [Herdr](https://herdr.dev) 终端接入会话、项目和 Agent 工作流。** 从对话里的工具卡片打开出错的命令，点击日志中的文件和行号跳到 Pi Files，再把相关日志带回原来的对话。

[English](README.md) · [已有对话与 Core 分工](docs/tui-core.zh-CN.md) · [使用指南](docs/guide.md) · [版本下载](https://github.com/lunemoe/pi-roam-herdr/releases) · [npm](https://www.npmjs.com/package/pi-roam-herdr)

## Herdr 如何融入 Pi Roam

- **会话与项目。** 从输入框或命令面板打开 Herdr，终端就在对话侧栏。新建 Shell 默认使用 Agent 的工作目录，后续命令可以沿用同一个 Shell 的环境。
- **工具与权限。** 在 Pi Roam 的「Herdr 工具」中逐项开关 12 个 Agent 工具。需要亲自操作时，人工接管可以暂停 Agent 输入，正在运行的任务继续执行。
- **后台任务。** 在输入框下方跟踪进度，在任务总览中跨会话查看结果。设置 `wake: true` 后，如果工具等待超时，Pi Durable 可以在命令结束时唤醒发起任务的 Agent。
- **关联已有终端。** 在「更多操作」中将运行中的终端关联到当前对话，有效期 24 小时。默认只读，向已核验的命名 Agent 发送提示需要单独授权。
- **项目待办。** 从 Coding 侧栏回到等待输入的 Agent、失败的命令或未领取的结果。等待超时后，用 `run({ shell, collect: runId })` 精确领取。选择「请 Pi 复验」可以先检查草稿，再决定是否发送。

**从 0.8.0 升级时请留意**，Agent 默认只能通过 Herdr 工具访问本会话的命名 Shell 和当前对话明确关联的终端。所有者仍可查看完整面板。扩大访问范围或启用实验性 Core 观察前，请先阅读[权限与数据保留说明](SECURITY.md)。

## 安装

准备好 Node.js 26.15.1 或更高版本、Pi Roam 1.12.x 和本地运行的 Herdr 0.9.5，然后执行以下命令。

```sh
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply
```

[从源码安装](docs/guide.md#install-from-source) · [终端访问权限](SECURITY.md)

## 构建失败后，如何让 Agent 接着排查？

点击失败命令的工具卡片，选择 **请 Pi 排查**。Herdr 会整理命令、工作目录、退出码和相关日志。你可以编辑这份报告，再把它放进主对话或子 Agent 的草稿，确认后自行发送。

![Pi Roam 中的 Herdr 终端，左侧列出构建、接口服务和测试窗格，右侧显示命令输出](docs/pi-roam-herdr-terminal.png)

*示例工作区，画面中为演示输出。*

[Agent 工具](docs/guide.md#agent-tools) · [参与开发](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
