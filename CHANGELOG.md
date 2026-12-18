# Changelog

## 0.4.1

全面仓库审查与细节打磨（核心 bug 修复、Toast 体验、打包清理与文档对齐）：

- **宽限期重断言修复**：完成/错误短闪后，仅在审批已真正进入提醒态（`scheduler.alarming`）时静默重断言持续闪烁，避免宽限期内误闪且无法自动停止。
- **降级后端与声音时序**：PowerShell 降级后端补传 `-NoSound` 处理 `silent`；Python 后端在无 DSH 窗口时改为先放音再发 toast（避免 PowerShell 冷启动阻塞声音），并按 `soundCount` 动态放宽子进程超时。
- **Toast 启动与注册表清理**：桌面版/web 模式切换或清空 `launchUrl` 时自动清理残留注册表值；启动命令补 `-NonInteractive -WindowStyle Hidden` 消除点击闪黑框；无拉起目标时纯展示，不再空跑 PowerShell。
- **打包与 CI 修复**：`package.json` 的 `files` 精确列后端脚本，不再把本机 `__pycache__/*.pyc` 打进 npm 包；`release.yml` 的发布 job 补上 `setup-node`（Node 24）；`npm run check` 补上 `lib/done-queue.js`；`test_alert.py` 主入口移至文件末尾。
- **健壮性与体验增强**：`session/title` 独立监听（关闭完成/错误提醒后审批 toast 仍带标题）并加容量上限；日志轮转对齐换行符（不再截碎中文），stdout/stderr 压平为单行；遮挡检测排除最小化与 DWM 隐藏窗口；`flashBrowser` 在 `done` 时短闪 3 下并在 `stop` 时一并停止；纯提问 toast 补「有提问等你回复」；`approval_alert_test` 新增可选 `force` 参数并汇报 toast 状态；显式音效路径支持相对 `sounds/` 解析；新增 6 个单元测试（JS 34 + Python 24）。
- **文档与注释对齐**：修复 README 配置表格截断、补全示例包名 `@thegu218/dsh-approval-alert` 与 `errorSoundFile` 说明、修正过期注释与日志文案。

## 0.4.0

按外部审查（2026-12-07）裁断后修复，审查建议未全采纳（A1 用简化修法、A2 按 P2 处理）：

- **A1 重叠请求计时**：每请求独立 graceAt/escalateAt/escalated；全局定时器调度最早到期，
  settle 后按剩余请求重算。修复 repeatMs=0 时后加入请求漏提醒、以及升级状态被继承的问题；
  repeat 期间「仍有挂起即响」语义保留（+4 回归测试）。alert 回调新增 info（count/tools/sids）。
- **A2+B3+C2 受信任启动**：toast 协议 URI 不再携带目标；launcher 只读注册表里的
  TrustedExe / LaunchUrl（新增 `launchUrl` 配置供 web 模式）；注册表命令与值幂等更新，
  插件升级/移动后不再指向旧脚本。
- **B1 错误 toast 文案**：新增 `--event-kind`，通知语义与闪烁行为分离；error 不再显示「任务完成」。
- **B1+ 通知内容化**：toast 正文带会话标题（session/title 跟踪）与工具名；完成/错误带会话标题。
- **B2 最小防竞态**：后端 alert/done/error/stop 串行队列；短闪后若仍有挂起审批则静默重断言持续闪烁；
  dispose 后异步结果不再改变状态。
- **B4 通道级状态**：结果新增 channels{sound,flash,toast}；sound:fail 不再被当作成功
  （完成/错误队列会重试），自检文案不再自相矛盾。
- **B5 开关语义**：早退条件纳入 toast/flashBrowser；flashBrowser 受 flash 总开关约束；README 明确组合语义。
- **C1 遮挡检测**：优先评估真实前台句柄；前台不在任务栏集合时按「任一可见窗未遮即在看」判定。
- **C3/U2 交付**：Release ZIP 补 package.json（bundle 清单必需）；release 工作流先跑测试、
  校验标签与 package.json 版本一致；新增 npm trusted publishing（OIDC）发布步骤
  （需在 npmjs.com 配置 Trusted Publisher 后生效，未配置前不阻塞 Release）。
- **C4/U1 文档**：移除易过期的测试数量；子代理过滤边界与 web toast 点击前提写入已知限制。
## 0.3.0

四条已知限制的处理（详见 README「已知限制」）：

- **升级超时** `escalateMs`（默认 60s）：审批/提问挂起超过阈值仍没人处理 → 强制提醒，
  绕过 onlyWhenAway，作为多会话盲区兜底。调度器新增 escalate 状态与复位逻辑（+2 单测），
  并修复 escalate <= grace 时同 tick 双响。
- **Windows toast**：新增 `backend/toast.ps1`（WinRT 零依赖）。托盘/web 场景无任务栏按钮时
  响铃 + toast，内容区分审批/完成/错误；点击经 HKCU 注册的 `dsh-approval-alert:` 协议拉起 DSH
  （launcher 只接受 DSH exe 或 http(s) 目标，防网页滥用）。新增 `toast` 配置（默认开）。
- **Z-order 遮挡检测** `occlusion`（默认开）：DSH 窗口被其上方可见窗口遮盖 >= 80% 判「离开」，
  修复「DSH 仍前台但被置顶窗挡住」漏判。覆盖率用坐标压缩精确求并（+8 单测）。
- **浏览器闪烁** `flashBrowser`（默认关）+ `browserNames`：web 模式下闪浏览器任务栏按钮作视觉补偿。
- 新功能仅 Python 主后端；PowerShell 降级保留核心提醒（功能退化已文档化）。
- 修复 toast.ps1 在 Windows PowerShell 5.1 下乱码：UTF-8 必须带 BOM（5.1 按 ANSI 读无 BOM 文件）。
## 0.2.2

- **npm 分发**：包名改为 `@thegu218/dsh-approval-alert`（无作用域名 `dsh-approval-alert`
  已被另一作者的同名插件占用），移除 `private: true`，新增 `publishConfig.access=public`。
  安装命令：`dsh plugin --profile desktop add @thegu218/dsh-approval-alert`。
- cordis.patch.yml 的 insert `name` 同步为 scoped 包名（Loader 按包名解析，与 profile
  依赖键一致）；本地 link 安装的依赖键需同步改名后 `pnpm install` 重链。
## 0.2.1

- **修复 v0.2.0 入口加载失败**：index.js 误把 `dirname` 从 `node:url` 导入（应为 `node:path`），
  插件在宿主里无法加载。v0.2.0 请勿使用，直接升级本版（新增的接线层单测当场抓出此问题）。
- **完成提示区分结束原因**：`turn/end.reason.kind` 为 `completed` 才播完成音；`error` 播新增的错误音
  （`sounds/error.wav`，低音下行小三度）；`aborted`/`blocked` 静默。
  新增 `errorAlert` / `errorSoundFile` 配置，sounds.json 新增 `error` 条目。
- **提示队列**：完成/错误提示改为排队节流（2 秒间隔依次补播，不再丢弃第二条），上限 5 条；
  后端失败自动重试一次，仍失败写警告日志（lib/done-queue.js，7 个单测）。
- **接线层单测**：readConfig / resolveSound / turnEndNotification 共 6 个（test/index.test.mjs）。
- `approval_alert_test` 新增 `mode=error`；冒烟工具覆盖 error。
- **CI + 自动发布**：GitHub Actions（windows-latest）跑语法检查与全部测试；推 `v*` 标签自动打包 zip 并创建 Release。
## 0.2.0

- **Python 后端**：新增 `backend/alert.py`（纯标准库 ctypes + winsound，零第三方依赖）作为首选后端；
  首次提醒时探测 `python` / `py -3`，探测不到自动降级 `backend/alert.ps1`（原 assets/alert.ps1 迁移而来，行为对齐）。
- **看着就安静**：新增 `onlyWhenAway`（默认 true）。前台窗口不属于 DSH / 全部最小化 / 没有任务栏窗口
  （托盘、web）才提醒；正看着 DSH 时输出 `skipped-focused` 保持安静。每个重复提醒周期重新检测，
  中途切走下一拍就响。设 false 回到 0.1.4 的无条件提醒。
- **任务完成提示**：监听 `session/event` 的 `turn/end`（主会话），播完成音 + 任务栏短闪 3 下；
  通过 `subagent/start`/`end` 过滤子代理会话；多会话同时收尾 2 秒节流。
  新增 `doneAlert` / `doneFlash` 配置。同样受 onlyWhenAway 约束。
- **音效独立成 sounds/ 目录**：`alert.wav`（原 chime）、新增 `done.wav`（下行「叮—咚」）、
  `sounds.json`（alert/done/repeat）。换音效 = 覆盖 WAV 或改 JSON，不用动代码；
  yml 的 `soundFile` / 新增 `doneSoundFile` 为显式覆盖入口。
- **日志轮转**：alert.log 超 1MB 保留末尾 256KB；日志行新增所用后端（py/ps1）列。
- 修复 `npm test` 在 Windows + Node 24 下无法运行（`node --test test/` 目录参数被当模块解析），改为 `node --test` 自动发现。
- 修复 64 位下 GWL_HWNDPARENT 读取：Python 用 GetWindowLongPtrW；ps1 增加 GetOwner（Ptr 优先、32 位回退）。
- `approval_alert_test` 新增 `mode=done`，并识别 `skipped-focused` 状态。
- 新增 `tools/smoke-backend.mjs`（真机冒烟）与 `test/test_alert.py`（后端纯逻辑单测 14 个）。
- 更新 index.js 顶部过时注释（0.1.4 遗留的「前台时不打扰」描述）。

## 0.1.4

- **无条件提醒**：去掉前台判断与 `quietWhenFocused` 配置。只要有审批/提问在等，
  不管窗口是否最小化、是否在前台、在哪个会话，一律响铃 + 闪烁。
- 精简 `alert.ps1`：移除 `-QuietWhenFocused` 参数与 `GetForegroundWindow` 依赖。

## 0.1.3

- **修复提醒完全不触发**：`approval/request` 与 `user-questions/request` 是 Cordis waterfall 事件，
  内置 answerer 排在前面并且直接返回结果、不调用 `next()`，排在后面的监听器永远轮不到。
  监听改为 `{ global: true, prepend: true }`：先跑我们的提醒，再交给内置 answerer。
- 诊断日志增加事件派发与 hooks 计数（`dispatch` 行），以及提示音结果（`sound:ok / sound:fallback / sound:fail`），
  排查「为什么没响」时先看 `%LOCALAPPDATA%\dsh-approval-alert\alert.log`。
- `approval_alert_test` 回报里带上提示音状态。

## 0.1.2

- 修复「DSH 窗口在前台时另一个会话的授权没有提示」：默认不再因为前台是 DSH 就静默，
  因为一个 DSH 窗口里可能开着多个会话，前台是 DSH 不代表用户看到了那个审批。
  想要旧行为可以设 `quietWhenFocused: true`。
- 修复「最小化后没有提示音」的几个静默分支：
  - 找不到 DSH 进程时（例如浏览器/`dsh web` 方式运行）以前直接退出、不响铃，现在照样响铃；
  - 进程匹配改为「先按可执行文件绝对路径、再按进程名」，避免改名后找不到；
  - 每次提醒的结论写入 `%LOCALAPPDATA%\dsh-approval-alert\alert.log`，便于排查。
- `approval_alert_test` 会回报脚本实际走的路径（flashing / no-window / no-process）与日志位置。

## 0.1.1

- 提示音改成插件自带的三连上行「叮-叮-叮」（`assets/sounds/chime.wav`），不再用听起来像报错的 `SystemSounds.Exclamation`。
- 新增 `soundFile` 配置：可指定任意本地 WAV 作为提示音；没装音频设备或文件缺失时回退 `SystemSounds.Asterisk`。
- 新增 `tools/make-sounds.mjs`，可复现地合成候选音效。

## 0.1.0

首个可用版本。

- 监听 `approval/request` 与 `user-questions/request`，有请求等待时提醒。
- 提醒方式：系统提示音 + 任务栏按钮闪烁（`FlashWindowEx`）。
- `graceMs` 宽限期内解决则不打扰；窗口已在前台时不提醒。
- 请求解决后自动停止闪烁；支持 `repeatMs` 重复提醒。
- Windows 专用；窗口关闭到托盘时退化为仅提示音。