# 架构

## 两套独立的终端来源

| 入口 | 用途 | 身份与边界 |
| --- | --- | --- |
| Herdr TUI | 已有对话、屏幕、焦点、命令、提示和人工输入 | 同一 Herdr 目标下用稳定的终端 ID 跟随移动，发送前解析当前窗格 ID。本地事件只触发所有者页面重新读取快照 |
| Herdr Core（实验） | 观察 Core 终端、进度及权限、提问、登录等阻塞原因 | 保留含机器前缀的完整地址。事件触发重新列举。仅返回筛选后的元数据，排除原始事件、屏幕和命令 |

两套地址和权限独立。Core 没有列出某个 TUI 对话时，仍可从原窗格继续使用。空闲反映交互状态，不能证明交付完成或验证通过。

## 调用路径

- `web.tsx` 注册页面入口，`panel.tsx` 管理选择和分屏。主屏可输入，监看屏只读。`server.ts` 校验所有者身份，处理页面请求和终端连接。`observer.ts` 提供屏幕帧。恢复时以最新快照核对终端。
- `use-poll.ts` 与 `connection-view.tsx` 区分离线、认证失败（401/403）和普通错误：离线与普通错误显示说明，原始 CLI 文本只放在可展开的诊断里；轮询有上限退避，恢复后重新读取快照并重建事件订阅。只有 `server_not_running`/`herdr_not_running` 明确离线才显示「启动本机 Herdr」，超时等模糊错误不显示启动入口也不触发启动；启动失败的具体脱敏诊断显示在离线提示中。面板只在本次打开后首次解析到本机明确离线时自动请求启动一次，之后轮询不自动启动。
- `worker.ts` 在会话内注册 `tools.ts`。工具开关保留旧 `zero.herdr` 键，已存储的旧工具记录通过带版本的种类迁移补入委派开关。`compat.ts` 保留 `zero.herdr` 权限和偏好键。`scope.ts` 限制可见范围，`link-store.ts` 管理每个目标最多 256 条关联。只读链接核对终端、Agent 类型和名称。提示授权还绑定前台 PID，读取回复和发送提示时复核。PID 复用、进程内切换对话及其他客户端同时输入仍需人工核对。
- `tui-events.ts` 以独立所有者订阅接收本地 Herdr 0.9.5 协议 22 的事件，多个页面共享一条连接。浏览器只收到 `live`、`refresh`、`poll` 信号，不接收原始终端数据。事件订阅没有重放游标，所以断线、畸形帧或过大的积压会触发重连或退回轮询；快照才是状态依据。Herdr 重启后旧窗格过滤条件会被拒绝，新快照到达时立即按当前窗格重建订阅并重置退避，不等待下一轮退避。远程目标继续轮询。页面连接和事件订阅在撤权、退出登录或失去所有者身份时关闭。`tui-refresh.ts` 在页面层维护退避与恢复。
- 页面与 worker 共用 `herdr-cli.ts`。工具层统一把 Herdr 离线、认证和权限失败映射为可操作错误并脱敏诊断，普通命令失败原样保留；恢复后重新读取。`server-start.ts` 负责本机后台服务启动：只接受默认本机目标（拒绝 `PI_HERDR_MACHINE`），先以 `herdr status --json` 明确确认 `running:false`，不把认证、权限、超时或无法解析状态当作未运行；通过 `herdr server`（无 TUI）以 detached 方式启动，进程内合并并发请求并用跨进程 SQLite 锁串行，启动前和持锁后都复查状态，已在线返回 `already_running` 且不替换。启动后轮询 `status --json` 等待就绪，处理残留 socket（由 Herdr server 自身接管）、慢启动、提前退出、找不到 CLI、权限/认证失败和超时，诊断经 `sanitizeHerdrDiagnostic` 脱敏。启动进程只保留用户登录、Shell、HOME、USER/LOGNAME、SHELL、PATH、XDG、`HERDR_CONFIG_PATH` 等安全变量，不传递 Pi 密钥、令牌、`PI_*` 或 `HERDR_ENV`。自动开关存于私有 `PI_HERDR_CONFIG_DIR/autostart.json`（默认 `~/.config/pi-roam-herdr/autostart.json`，目录 0700/文件 0600；缺失默认开启，损坏或不安全按关闭处理），由仅所有者可访问的 `AUTOSTART_PATH` 读取/写入，`SERVER_PATH` 只接受所有者 POST。页面自动触发只发生一次；授权本地 Agent 的 `tools.ts` 在首次真正调用前（要求本机位置和有效本地 Work，且开关开启）启动一次，失败时直接报启动诊断且不重放工具调用；同一 worker 进程不再重复自动启动，手动停止不会被后台轮询或后续调用无限拉起。`localServerStatus` 明确区分 running/not_running/error。SQLite 文件锁协调同名 Shell 创建、按终端写入和按 Shell 领取。人工接管与发送操作共用写锁。已投递的输入无法撤回，原生等待不会持续占用写锁。
- `runner.ts` 在本地 Shell 中加载私有脚本，保留目录、函数和环境变量。本地新运行中的输出经私有 FIFO 交给由交互 Shell 以脱离子 Shell 启动的 Node 输出槽（sink），滚动写入最多保留最近 1 MiB 的分段文件并原子发布清单（精确的已保留/已丢弃 UTF-16 单元与 UTF-8 字节数）；输出槽随 Herdr Shell 存活，不随 worker/Pi 服务重启中断。`pending` 指向唯一运行 ID。状态不明时先查终端。只有退出码已确认且属于发起对话的任务可由 Agent 明确放弃；所有者的明确确认也可以放弃无来源的旧记录。放弃和新命令在同一把锁下检查，写入保留预览并移除待领取标记，历史记录不删除。归档运行时有界采集启动目录的 Git 分支、HEAD 提交、工作树根和跟踪文件状态摘要，不比较文件内容；无法识别时记录明确原因。`wake.ts` 的 Pi Durable 任务按来源对话和运行 ID 检查待领取状态，通知仅含标识和状态；任务存于会话存储，整服务重启或崩溃后自动恢复并按 requestId 去重，不跨会话，手动领取后结束监视。
- `recheck-model.ts`、`git-state.ts`、`recheck-store.ts`、`recheck-ops.ts` 与 `recheck-view.tsx` 管理失败到复验的关联。所有者记录失败证据后，可为同对话同一 Shell 中更晚且退出码已确认的运行建立复验关联，并对比两次记录的分支、提交、工作区、启动目录和异常状态；Git 不可用或缺失快照只显示未知原因。复验通过不是验收：只有所有者能确认解决，且仅限最新一次复验通过；新增复验会清除原确认。证据只存有界的命令、关键错误行和带明确行号的位置，不复制完整输出，Pi 工具、通知和外部终端都收不到这些记录。

## 远程机器映射与执行

- `remote-map.ts` 保存所有者显式映射（Pi 机器 ID → Herdr 已保存配置 ID，私有 JSON，默认 `~/.config/pi-roam-herdr/remote-machines.json`，可用 `PI_HERDR_CONFIG_DIR` 覆盖目录；文件/目录校验属主与 0700/0600，拒绝符号链接、损坏和重复项）。配置只调用 `herdr machine list --json` 并丢弃 SSH target 等字段；只接受 32 位十六进制配置 ID，禁止映射 This device、停用连接和重复使用同一配置，从不变更 Herdr 机器目录、凭据或连接。`server.ts` 的 `REMOTE_PATH` 路由仅所有者可读写，读取 Pi 的 `Machines` 列表和已保存 Herdr 机器；`remote-view.tsx` 在偏好设置中列出并编辑映射。
- `target.ts` 在每次工具调用前解析目标：本机/有 Work 的 Pi 机器使用本地 Herdr（或遗留部署级 `PI_HERDR_MACHINE`，解析为唯一精确 ID）；远程 Pi 机器必须有 Work、精确映射，并在调用时重新核对 Herdr 已保存目录中该 ID 存在且启用。任何缺失、停用、歧义或不一致都报出明确配置错误，绝不按标签/主机名模糊匹配，也不回退本地。`herdr-scope.ts` 用 `AsyncLocalStorage` 把目标环境及前缀绑定到该异步调用；`herdr-cli.ts`、锁、控制文件、关联存储、委派 SQLite、命令状态目录和读取游标都从活动目标取前缀，因此相同 pane/terminal ID 不会跨机器串用。工具错误分类新增 `config`（映射/保存机器不可用）和 `remote`（远程服务器未就绪、不支持转发等），认证失败仍提示由用户在终端处理，插件不启动服务、不改凭据、不重连。
- 远程 `open` 等工具通过 `herdr --machine <profile-id>` 官方 API 转发；`remote-run.ts` 的 `run` 不使用本机共享文件：命令 base64 分块经 `pane run` 上传到远程 `/tmp/pi-roam-herdr-<hash>/<runId>`（0700），主脚本在远程用原子 `mkdir claim` 保证同一 `runId` 最多执行一次，`eval` 在当前 shell 保留 `cd`/变量/函数，输出重定向到远程私有文件并用不连续拼接的唯一结束标记报告退出码和字节数；标记经过拆分，避免被终端回显误匹配。超时仅结束等待；断线不会标记成功或重发已确认的提交，提交结果不确定时也不自动重发（包括远端认领丢失后）：`collect` 只等待完成标记，不把不可信屏幕当作成功，未确认状态保持待定，需人工检查屏幕或关闭 Shell。完成后经 `pane read` 分块取回输出（最多末尾 256 KiB 字节，再按本地规则截到 64K UTF-16 单元、去 ANSI），记录、预览与最多 8 条历史保存在 Pi 私有本地目录（按目标作用域）。只有本地持久化领取或显式放弃成功后，才向该 shell 发送带唯一标记的清理命令：先核对记录的目标哈希、run ID、私有身份文件（准备阶段写入的 meta）、非符号链接和路径形状，只删除该运行专属的 output/status/cmd/decode.err/上传分块，保留原子 claim 目录和 meta 作为幂等凭据；错误目标、旧记录、身份不符、符号链接或路径逃逸直接拒绝，清理结果未确认、断线或拒绝时不重试也不影响已保存的本地结果，未确认运行超时/断线从不清理。传输使用 base64 分块而非加密，远端终端回滚可能保留可解码片段；错误不包含命令、输出或 SSH target。远程 `wake` 明确拒绝；`discard` 仅允许已确认退出码的运行，不读取完整输出、不重复执行。永远未确认的 pending 不会被自动清理、重发、向终端发信号或标成完成：本地保持未确认/超时状态，远程 claim/meta/输出继续保留；不存在可验证的远端 shell 输入与进程状态，因此不提供把未确认记录自动转成完成或自动清空的路径，所有者只能显式检查原 Shell、另建命名 Shell 或在界面显式关闭原 Shell（关闭不自动删除未确认的远程文件）。
- 页面 `STATE_PATH` 返回当前页面目标（`local` 或 `remote` 及其精确匹配映射的 Pi 机器）；`pi-files.tsx` 在远程页面目标匹配映射且所有者对该 Pi 机器有 Use 时用 Pi Files 打开该机器上的文件，否则不提供本地/猜测链接。页面面板本身仍是部署范围（本地或 `PI_HERDR_MACHINE`），不按对话机器切换；需要查看远程面板时由所有者将页面目标设为同一配置 ID。受管开发服务与 `pi-ports.ts` 仍仅处理本机 This device 的已验证端口，远程目标保持不可用并沿用 Pi Ports 的正式权限/拒绝边界。

## 常驻开发服务

- `services.ts` 保存每个 Pi 会话的服务记录与私有日志（`/tmp/pi-herdr-svc-<hash>`，0700/0600，按 Herdr 前缀与会话 ID 哈希）；服务在 Herdr Shell 中通过一段私有 Node 启动脚本脱离出监督进程，监督进程在独立会话/进程组内以前台子进程运行命令、追加日志并写入原子退出状态。启动使用 `runner.ts` 的临时运行（不写入 Shell 命令历史）。服务名、端口冲突、已监听端口和每会话 32 个上限在创建时检查；停止/重启在服务锁内进行，停止前重新核对 `/proc/<pid>/stat` 启动时间、属主、标记环境变量和进程组/会话 ID，只向该已核验进程组发信号，宽限后升级 SIGKILL。正在运行服务的终端 Shell 不可关闭（`manage.ts` 与 `tools.ts` 的 `close` 都检查）。Herdr 窗格消失后记录标为 detached，日志与核验后的停止仍可用。
- `inspectService` 在 Linux 读取 `/proc/net/tcp{,6}` 的 LISTEN 套接字 inode，并与已核验进程组各进程的 fd 匹配，得到真实监听端口；不在输出文本中找数字。应用就绪由对本机回环端口的 HTTP GET（200–499 通过）或空路径时的 TCP 连接判定；状态区分启动中、运行中、不健康、启动失败、已退出、已停止与无法核验，首次观察就绪后记录 `readyAt` 以便之后退出不被误判为启动失败。
- `pi-ports.ts` 只调用内置 Pi Ports 的正式契约（`PortsKind` 的 `open`/`close` 与 `ForwardsOn` 读取）：先查同端口现有转发并拒绝接管，再以所有者私有方式打开；关闭只针对记录的转发 ID；列表刷新会同步地址或在转发已被外部关闭时清除挂接。机器规则、所有者检查与 Radius 载体的「未登录 Radius / 未开启远程访问」拒绝原样返回，不生成假地址或假载体。
- `service-tool.ts` 是会话作用域的 Agent 工具 `service`（`HERDR_SWITCHES` 的 `service` 开关，契约版本 3）：以 worker 会话 ID 为根目录，复用 `services.ts` 的锁与身份核验执行 list/status/start/stop/restart/log，结果省略命令行、目录、环境与内部身份，只返回结构化状态、健康、已核验端口、退出与有界日志（最多 120 行、8,000 字符；按行保留换行并脱敏常见凭据、私密路径与地址）。本地 Linux 限定：活动目标为远程、`PI_HERDR_MACHINE` 或非 Linux 时直接拒绝，不回退本地；人工接管时 start/stop/restart 拒绝，只读动作保留。`pi-ports-worker.ts` 在 worker 的 `chord` 作用域内通过 `ThingsList` 确认会话可工作的 This device，并以 `getThingWith(PortsKind, …, "use")` 走 Pi Ports 的 Agent 契约，检查 `list/open/close` 开关、拒绝已有转发且始终私有（`public: false`）；从不调用所有者接口。由于 Agent 的 `closePort` 仅按端口关闭，`planPortPreviewClose` 要求 list 开关开启且当前转发 ID 等于记录 ID、属于此会话、保持私有且仍在同一端口，否则拒绝；避免记录过期、同端口重建或关闭他人转发。工具开关版本 3 的种子、无已存值时的默认与迁移都把 `service` 加入禁用列表（保留既有偏好）。`call-line.ts` 与 `tool-cards.tsx` 为该工具提供不含命令内容的卡片行。
- `service-api.ts` 与 `server.ts` 的 `/x/pi-roam-herdr/services`、`/services-log` 路由仅允许所有者；请求经类型与长度校验，启动/重启复核该 Pi 会话的 Herdr Shell 名称、终端 ID 与前台是否空闲。`services-view.tsx` 在侧栏显示状态、已核验端口、日志、显式操作与 Pi Ports 预览，文案位于三语 `service-messages.ts`。

## 配置与保留期限

服务和 worker 应使用相同的 Herdr 目标与私有临时目录。插件热加载或 Pi 重启后，恢复依赖原进程、终端身份和临时文件仍在。Herdr 服务重启或崩溃后不能假定原进程仍然存活：pane id 可能复用，但 terminal id 与插件元数据会丢失，旧接管、关联和待领取任务不会附着到新终端；崩溃时旧终端进程可能残留为孤儿进程，旧临时状态也可能留下，插件不再可达它们。

| 变量 | 作用 |
| --- | --- |
| `PI_HERDR_BIN` | 指定可信的 Herdr CLI，默认依次查找 `HERDR_BIN_PATH`、常见安装路径和 PATH |
| `PI_HERDR_SESSION` | 指定本地命名会话 |
| `PI_HERDR_MACHINE` | 页面/旧配置的部署级显式 Herdr 目标（精确配置 ID 或唯一标签）。工具调用解析为已保存且启用的精确配置 ID；会话在远程 Pi 机器上仍要求显式映射与 Work。插件不重连、不改凭据、不启动远程服务 |
| `PI_HERDR_CONFIG_DIR` | 所有者远程映射与 `autostart.json` 本地自动启动开关的私有配置目录，默认 `~/.config/pi-roam-herdr`（测试隔离用） |
| `PI_HERDR_SCOPE` | 默认仅会话 Shell 和指定对话的链接。慎用全局 `all` |
| `PI_HERDR_HISTORY` | 设为 `0` 停止归档并隐藏已有记录。待领取任务仍能预览，不会删除旧文件或聊天记录 |
| `PI_HERDR_CORE_BIN` | 默认关闭。指定可信的 `hc` 路径后启用只读观察，页面停止查询一分钟后释放订阅 |

`delivery.ts` 的任务记录另存私有 SQLite，按会话、对话隔离，每个对话最多 64 项，最近写入起保留 7 天。复验记录存于同目录下的私有 SQLite，按会话、对话隔离，每个对话最多 32 条、每条最多 8 次复验，最近更新起保留 30 天；接口按实时 Pane 身份核对会话与运行来源。写入提示、验收标准和备注。派发前核验有效提示授权与空闲或完成状态，并在同一终端写锁中检查人工接管；提交前记下回执，超时保持不确定。Agent 只能更新原授权且前台进程有效的任务，提交自报完成和检查所得证据；只有所有者能验收或要求修改，且必须以当前证据为准。撤销授权后 Agent 不能再读取或更新，所有者可继续查看和评审留档。后台不会收集终端文本。

开发服务记录在「移除」前保留，每个 Pi 会话最多 32 个；日志只保留末尾 64,000 个 UTF-16 单元，启动/停止/重启不写 Shell 命令历史。

本地 Shell 默认保留最近 8 条命令、目录、来源、时间、状态和末尾 12,000 字节输出。新本地运行的输出由输出槽按约 128 KiB 滚动分段保留，保留分段合计不超过 1 MiB（追加瞬间最多短暂多出当前流式块）；更早内容被丢弃并按 UTF-16 单元精确计入 skipped，丢弃或输出槽失败/未完整结束时标记 truncated: true，预览的 skipped 为省略的原始字节数。命令返回后后台子进程仍写 FIFO 时，输出槽继续排空丢弃直到写入端关闭，避免 300ms 收尾后的 EPIPE 误伤；输出槽约 2 秒未就绪则回退旧式直接 output 文件。领取返回最多 64,000 个 UTF-16 单元，不破坏最终真实尾部、退出码和历史预览；远程 run 不使用本地输出槽，旧版直接 output 文件的待领取运行仍兼容读取且不受 1 MiB 截断。通过插件关闭 Shell 会先停止仍存活的输出槽并删除其本地历史。崩溃或外部关闭可能留下临时文件。桌面通知可能显示 Shell 名称与退出状态。

Linux 上 Core 0.1.23 的状态查询也可能启动服务。观察器会预检显式 `HC_SOCKET`，或标准 `XDG_RUNTIME_DIR/herdr-core` 下对应 `HC_SESSION` 的套接字。路径未知、残留套接字或检查期间停服仍可能触发 CLI 自动启动。要求严格禁止自动启动时请保持 Core 观察关闭。
