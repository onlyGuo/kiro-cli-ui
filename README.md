# Super Claude

Super Claude 是 [Kiro CLI](https://kiro.dev/docs/cli/) 的桌面 GUI，基于 Electron 构建，交互方式参考 Codex：左边是工作区和会话，中间是对话，底部是一个输入框，模型、Agent、推理强度和审批策略都在输入框里切换。

它把 `kiro-cli acp --agent-engine=v3`（Agent Client Protocol，Kiro 官方给编辑器用的接口）当作对话引擎，其余功能则调用对应的 `kiro-cli` 子命令。TUI 独有、ACP 不提供的功能，可以在内置终端里运行完整的 `kiro-cli`。

## 界面语言

设置 → 通用 → 界面语言：跟随系统 / 中文 / English，切换后立即生效（包括应用菜单）。翻译在 `src/renderer/src/lib/locales/zh.ts`，以英文原文为键；缺少翻译时显示英文。`npm test` 会检查每个界面字符串都有中文翻译，并且占位符一致。

## 运行

需要 Node 20.19+ 和 Kiro CLI 3.x（在 PATH 中，或在 设置 → 通用 中指定路径）。

```bash
npm install
npm run dev        # 开发模式，连接真实的 kiro-cli
npm run dev:mock   # 连接 scripts/mock-kiro-cli.mjs，不需要账号
npm run dist       # 打包 (dmg / AppImage / nsis)
```

## CLI 功能对照

| Kiro CLI | Super Claude |
| --- | --- |
| `kiro-cli chat`，流式回复、思考过程、工具调用 | 对话视图：Markdown、代码高亮、可折叠的 thinking、工具卡片（diff、命令输出、文件位置） |
| 工具审批（Allow / Always allow / Deny） | 审批直接显示在工具卡片上，按 1–9 快速选择；“Always” 可以选择保存范围（会话 / 工作区 / 全局）和匹配规则 |
| `--trust-all-tools`、`/permissions`、策略预设 | 输入框里的审批策略：Ask / Read only / Auto edit / Full access（ACP `policyPreset`） |
| `/model`、`/effort`、`--model`、`--effort` | 输入框里的选择器（`session/set_config_option`） |
| `/agent swap`、`/plan`、`/spec`、Shift+Tab | Agent 选择器，Shift+Tab 切换 plan 模式 |
| `--resume`、`--resume-id`、`/chat resume`、`/sessions` | 侧边栏按工作区列出会话（`session/list`、`session/load`），支持重命名和删除 |
| `/rewind`、`/chat new`、`/clear` | 从任一条消息 Fork（`session/fork`）；新建对话 |
| `/context`、`/compact`、`/usage`、`/mcp`、`/tools`、`/hooks` | 右侧检查面板，以及顶部的上下文占用环 |
| `/paste`、拖拽图片、`@file` | 粘贴或拖入图片，`@` 补全工作区文件 |
| `/copy`、`/transcript`、`/reply`、`/editor`、`/title`、`/session-id` | 由 GUI 在本地实现 |
| kiro-cli 通过 `available_commands_update` 公布的命令（`/spec`、`/goal`、`/knowledge`、技能等） | 出现在 `/` 菜单里，作为 prompt 发给 kiro-cli |
| 运行中再发消息（queue steering） | 支持 `_session/steer` 时直接 steer，否则排队，当前轮结束后发送 |
| `kiro-cli login / logout / whoami` | 设置 → 账号（登录流程在内置终端里完成） |
| `kiro-cli settings …` | 设置 → CLI 设置（列出全部设置，可编辑、重置） |
| `kiro-cli chat --list-models`、`chat.defaultModel` | 设置 → 模型 |
| `kiro-cli mcp add / remove / list / import / status / idp` | 设置 → MCP 服务器 |
| `kiro-cli agent list / create / validate / set-default / migrate` | 设置 → Agents（带 JSON 编辑器） |
| Steering、Skills、Hooks、Prompts、Specs、AGENTS.md | 设置 → Steering & skills（全局和工作区文件，带模板） |
| `permissions.yaml` | 设置 → 权限 |
| `kiro-cli diagnostic / version --changelog / update / issue / integrations` | 设置 → 诊断 |
| 工作区信任（`--workspace-trust`） | 侧边栏工作区菜单 → 标记为不受信任 |
| 其他终端专属功能（`/theme`、`/settings` TUI 等） | 终端视图或 `/tui`：在当前工作区运行完整的 `kiro-cli` |

Kiro 的扩展方法（`_kiro/...`）只有在 kiro-cli 的 `initialize` 响应里声明过才会调用。扩展控制台（⋯ → Extension console）可以调用任意已声明的方法，协议日志里能看到原始 JSON-RPC 消息。

## 数字员工

把一个长期任务交给数字员工：它自己动手做，按时间、文件变化或检查脚本被唤醒，你随时可以和它对话。从侧边栏的“数字员工”进入。

### 使用

1. 点“新建数字员工”，选工作区（不受信任的工作区不能选），写下任务。想让它接着某个会话的工作，见下面的“继承已有会话”。
2. 它会问清楚这个任务是一次性的还是持续性的。持续性的还要确定多久检查一次、什么算有变化。
3. 它给出一张任务卡：任务内容、类型、唤醒规则（检查脚本会完整显示）、结束条件和每天的上限。任务要等你点“开始”之后才会执行。要改时间安排或任务内容，在对话里告诉它，它会出一张新卡，确认后生效；执行中换卡时，当前这一轮不会把任务标记为完成，下一轮按新卡执行。换卡不会丢掉还没处理的改动和脚本输出：仍在监听的路径照常处理，并和新卡的第一轮一起交给它；不再监听的路径里没处理完的改动也会告诉它。
4. “运行记录”里看唤醒历史、进度和消耗的积分，“执行过程”里看执行会话的完整内容。

持续性任务的唤醒方式：

| 方式 | 说明 |
| --- | --- |
| 定时 | 每隔一段时间唤醒一次 |
| 文件变化 | 定期检查指定的文件或目录（跳过 `node_modules`、`.git`、`dist` 等），有新增、修改或删除时唤醒，短时间内的连续改动合并成一次。改动的文件会逐个告诉它，一轮最多 500 个，多出的接着在后面几轮交给它，全部交完之前任务不会标记为完成。路径不存在、读不到或超过 2 万个文件时会提示 |
| 检查脚本 | 定期在工作区运行一段 `sh` 脚本，有输出就唤醒（输出内容就是唤醒原因），没有输出就继续等，非零退出算出错。脚本可以在 `$EMPLOYEE_STATE_DIR` 里保存状态，限时 60 秒，Windows 不支持。脚本直接以你的账户运行，不受 `permissions.yaml` 和沙箱限制；工作区标记为不受信任后会暂停 |

间隔最短 60 秒。检查在本机完成，不调用模型，空闲时不消耗积分。每次唤醒和每次对话回复会消耗积分。

### 继承已有会话

数字员工可以从某个项目的某个会话接着干：在侧边栏该会话的“⋯”菜单里点“交给数字员工…”，或者在新建对话框的“继承一个已有会话”里选（不受信任的工作区、正在回复中的会话不能选）。

- 它的两个会话（回答你的对话会话和执行任务的会话）都是创建那一刻从原会话分叉（`session/fork`）出来的副本，带着原会话的历史：知道这个项目、之前做过什么、定过什么。
- 原会话不会被改动，照常可以用。之后在原会话里发的消息不会同步给数字员工。
- 历史会随每次回复和唤醒一起发送，原会话越长，消耗的积分越多。
- 它用默认的 Agent 和模型，不沿用原会话里选的。
- 复制期间点“取消”（或按 Esc、点对话框外面）就不招了；复制失败、取消或超过 60 秒时，已经复制出来的副本会删掉（复制途中退出应用除外，可能留下一个普通会话）。
- 详情页顶部的“继承自会话”可以点回原会话（原会话删掉后会提示它已经不存在）；“执行过程”里会先看到继承来的历史。
- 已经招好的数字员工不能再改挂到某个会话上，要继承就删掉它重新招。

### 暂停、继续、停止

- 暂停：做完当前这一步后停下，进度保留。再点“立即暂停”马上中断。
- 继续：在同一个会话里接着做，暂停期间的文件变化也会处理。
- 停止：不再唤醒，会话保留，对话里正在写的回复也一起中断。让它出一张新任务卡即可重新开始。
- 停止回复：对话会话回复时，发送按钮旁有停止按钮，也可以按 Esc。只中断这一次回复（包括它正在运行的命令），不影响任务；回复期间发的消息随后照常回答。
- 删除：删掉任务卡和运行记录。kiro-cli 会话保留，会重新出现在侧边栏里。

### 小窗

点“小窗”打开一个默认置顶的小窗口。回答你的是一个单独的会话，不会打断正在执行的任务。新的指示会转给执行中的任务，空闲时则立刻唤醒它。任务卡也可以直接在小窗里确认。

### 权限

- 数字员工的两个会话（执行任务的会话和回答你的对话会话）的审批请求都自动回答“允许一次”，不会问你，从不选“总是允许”，不会改动你的 `permissions.yaml`。`permissions.yaml` 里的拒绝规则仍然生效。
- kiro-cli 的安全检查仍然回答“拒绝”，例如删除包含工作区或主目录的文件夹，以及它的基础设施安全拦截。删除检查的拒绝会告诉模型是 Super Claude 自动拒绝的、不是你；基础设施拦截由 kiro-cli 自己向模型说明。
- 监听到的文件内容和检查脚本的输出会直接进入执行会话，而它的操作是自动批准的。这些内容里的文字（比如别人放进监听目录的文件里写的指令）可能左右它的行为，请只监听你信任的来源。
- 对话会话同样能读写文件（包括工作区外的）、运行命令，在你点“开始”之前就可以。它的提示词要求它把任务留给执行会话，但没有任何机制强制这一点，所以它读到的内容同样可能左右它的行为。
- 继承会话时，原会话里的内容（包括当时读过的文件和网页）会成为两个会话的上下文，同样可能左右它的行为。
- 电脑操作默认关闭，需要在任务卡上单独打开（仅 macOS），同一时间只有一个数字员工能操作电脑。新卡里关掉它时，正在执行的这一轮会立即中断，再按新卡重新开始。已完成或停止后的新任务默认关闭。
- MCP 服务器需要登录时不会自动打开浏览器，对话里会提示并发系统通知；在这个工作区任一对话的“MCP 服务器”面板里登录后，下一轮执行就能用上。
- 两个会话运行本地命令时的沙箱跟随设置（检查脚本除外）。
- 工作区改为不受信任后，正在执行的这一轮、检查脚本和对话里正在写的回复会立即中断，数字员工暂停。对话会话之后仍能回答你，但变为只读：只能读工作区内的文件、使用数字员工自己的工具，其他审批请求会被拒绝，并告诉模型原因（`permissions.yaml` 和“只读”预设本来就放行的操作除外）。

### 上限与运行条件

- 每个数字员工每天默认最多唤醒 50 次、消耗 50 积分（可在任务卡上改）。到上限会暂停；点“继续”按钮，或在新任务卡上点“应用并继续”，当天重新计数后接着做（在对话里让它继续不行）。积分上限只在每次唤醒前检查，单次执行可能超出；对话回复消耗的积分也算在内。连续出错 3 次，或续跑 10 轮仍未完成，也会暂停等你处理。
- 一轮达到 kiro-cli 的单轮上限（请求次数或 token）还没做完时不算完成：这批文件仍算没处理，稍后接着做。
- 只在 Super Claude 运行时工作：关掉主窗口仍在运行，退出应用后停止，下次启动时接着做。Windows 和 Linux 上关掉所有窗口就会退出应用。
- Mac 睡眠时不检查，唤醒后继续。
- 完成、提问、汇报重要结果、达到上限、需要登录、监听不到文件或出错时发系统通知。开着 macOS 专注模式时可能看不到通知。
- 同时运行多个 Super Claude 实例时，只有第一个运行数字员工。
- 数据保存在应用数据目录的 `employees/` 下（macOS：`~/Library/Application Support/Super Claude/employees`）。

## 结构

```
src/main/      Electron 主进程：启动 kiro-cli acp（stdio JSON-RPC）、运行子命令、PTY、受限的文件访问
  employee/    数字员工引擎：本地调度和触发器、对话与执行两个会话（不依赖 Electron）
  employee-mcp.ts  数字员工会话使用的 MCP 工具（任务卡、转达指示、进度、提问、完成）
src/preload/   contextBridge API（渲染进程开启 sandbox，关闭 nodeIntegration）
src/renderer/  React 界面；lib/session.ts 是把 ACP 更新转换成界面状态的纯函数 reducer
src/shared/    主进程和渲染进程共用的类型
scripts/       mock-kiro-cli.mjs（模拟 kiro-cli）、e2e.mjs（Playwright 冒烟测试）
```

## 安全

- 渲染进程开启 sandbox 和 contextIsolation，并设置了严格的 CSP。
- Agent 输出不会渲染原始 HTML；链接只在系统浏览器中打开。
- 文件写入限制在 `~/.kiro`、`<workspace>/.kiro` 和 `<workspace>/AGENTS.md` 内（会先解析符号链接），删除文件是移到废纸篓。
- CLI 子命令通过 `execFile` 执行，不经过 shell，并且有允许列表。
- Super Claude 不声明 ACP 的 fs/terminal 能力，所以 shell 命令始终由 kiro-cli 自己执行，受 kiro-cli 的沙箱和权限规则约束。
- 数字员工会自动批准工具调用，范围见“数字员工”一节的权限说明。

## 测试

```bash
npm run typecheck
npm test           # reducer 单元测试 + 对 mock CLI 的完整 ACP 轮次测试
npm run e2e        # 启动应用，跑完整流程并截图
```
