# Herdr for Pi Roam · 终端插件

**和编程 Agent 共用一个终端。** 在 [Pi Roam](https://github.com/earendil-works/pi/tree/main/apps/roam) 对话旁打开 [Herdr](https://herdr.dev)，让 Agent 跑构建，你可以随时接手。切换任务再回来，原来的 Shell 和执行结果都还在。

[English](README.md) · [使用指南](docs/guide.md) · [版本下载](https://github.com/lunemoe/pi-roam-herdr/releases) · [npm](https://www.npmjs.com/package/pi-roam-herdr)

- **长任务不用重跑。** 命名 Shell 保留工作目录和环境变量。工具等待超时后，构建继续运行，还可以设置完成时唤醒原会话的 Agent。
- **随时接管键盘。** 分屏看日志和测试进度。需要手动操作时，可暂停 Agent 通过插件输入 15 分钟，正在运行的进程不受影响。
- **失败后一起排查。** 跨会话找到失败任务，检查命令、目录、退出码和相关日志，确认后再放进对话草稿。

## 安装

准备好 Node.js 26.15.1 或更高版本、Pi Roam 1.12.x 和本地运行的 Herdr 0.9.5，然后执行以下命令。

```sh
pi-roam plugin install npm:pi-roam-herdr
pi-roam apply
```

自动唤醒和跨会话任务总览需要 v0.8.0 或更高版本。如果 npm 上还是旧版，可以[从源码安装](docs/guide.md#install-from-source)。

## 试试持久化 Shell

在 Pi Roam 里选择 **打开 Herdr**，然后把下面这句话发给 Agent。

> 在当前项目里打开一个名为 `build` 的 Herdr Shell。先运行 `pwd`，再复用 `build` 运行 `git status --short`。

选中 **build**，展开命令记录，就能看到两次执行结果。网页面板仅限已登录的 Pi 所有者使用。请只向可信的 Agent 开放[终端权限](SECURITY.md)。

![Pi Roam 中的 Herdr 终端，左侧列出构建、接口服务和测试窗格，右侧显示命令输出](docs/pi-roam-herdr-terminal.png)

*示例工作区，画面中为演示输出。*

[Agent 工具](docs/guide.md#agent-tools) · [参与开发](CONTRIBUTING.md) · [MIT 许可证](LICENSE)
