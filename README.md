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

## 结构

```
src/main/      Electron 主进程：启动 kiro-cli acp（stdio JSON-RPC）、运行子命令、PTY、受限的文件访问
src/preload/   contextBridge API（渲染进程开启 sandbox，关闭 nodeIntegration）
src/renderer/  React 界面；lib/session.ts 是把 ACP 更新转换成界面状态的纯函数 reducer
scripts/       mock-kiro-cli.mjs（模拟 kiro-cli）、e2e.mjs（Playwright 冒烟测试）
```

## 安全

- 渲染进程开启 sandbox 和 contextIsolation，并设置了严格的 CSP。
- Agent 输出不会渲染原始 HTML；链接只在系统浏览器中打开。
- 文件写入限制在 `~/.kiro`、`<workspace>/.kiro` 和 `<workspace>/AGENTS.md` 内（会先解析符号链接），删除文件是移到废纸篓。
- CLI 子命令通过 `execFile` 执行，不经过 shell，并且有允许列表。
- Super Claude 不声明 ACP 的 fs/terminal 能力，所以 shell 命令始终由 kiro-cli 自己执行，受 kiro-cli 的沙箱和权限规则约束。

## 测试

```bash
npm run typecheck
npm test           # reducer 单元测试 + 对 mock CLI 的完整 ACP 轮次测试
npm run e2e        # 启动应用，跑完整流程并截图
```
