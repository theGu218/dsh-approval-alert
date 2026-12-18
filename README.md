# dsh-approval-alert

DSH 的「待授权提醒 + 任务完成提示」插件。

中文介绍文章：[CSDN](https://blog.csdn.net/2604_97665479/article/details/172120190) ｜ 国内镜像：[GitCode](https://gitcode.com/theGu218/dsh-approval-alert)

## 它解决什么问题

1. **等授权没人理**：DSH 在等用户批准一个工具调用（或被问一个问题）时，界面只是把审批面板挂在当前会话里。
   如果你把窗口最小化了、关到托盘、切到别的程序，没有任何消息告诉你「这里在等一个授权」，任务就卡在那里。
2. **任务跑完没人知**：你切走之后任务完成了，同样没有任何信号。

这个插件监听 Host 的三个事件：

| 事件 | 触发场景 | 提醒方式 |
| --- | --- | --- |
| `approval/request` | 工具调用需要用户批准（沙箱提权、装插件、危险命令等） | 提示音 + 任务栏持续闪烁 |
| `user-questions/request` | 模型通过 `ask_user_question` 向用户提问 | 提示音 + 任务栏持续闪烁 |
| `session/event` 里的 `turn/end` | 主会话一轮结束：`completed` 完成 / `error` 出错（`aborted`/`blocked` 静默；子代理不提示） | 完成音/错误音 + 任务栏短闪 3 下 |

审批/提问在 `graceMs` 宽限期内被解决 → 完全不吵你；请求全部解决后自动停止闪烁。

## 什么时候响：onlyWhenAway（默认开）

**你正看着 DSH 窗口时保持安静；最小化、关到托盘、切到别的程序时才提醒。**
「离开」的判定（每次提醒时现场检测）：

- 前台窗口不属于 DSH 进程（切走 / 被别的软件挡住）；
- DSH 窗口全部最小化；
- DSH 窗口被 Z-order 上排在其前的可见窗口遮盖 >= 80%（置顶遮挡，`occlusion` 可关）；
- DSH 没有任务栏窗口（关到托盘、浏览器 web 模式）——此时响铃 + Windows toast（点击拉起 DSH），可选闪浏览器（`flashBrowser`）。

重复提醒的每个周期都会重新检测：审批挂着的时候你切走了，下一拍（默认 30 秒内）就会响。

**升级超时兜底**：审批/提问挂起超过 `escalateMs`（默认 60 秒）仍没人处理 → 不管前台是谁强制提醒
（「在看」却一分钟都没处理 = 实际没在看）。这是多会话盲区的兜底。

> ⚠️ **已知盲区**：一个 DSH 窗口可以同时开多个会话。你在会话 A 时会话 B 的审批虽然存在，
> 但「前台是 DSH」会被判定为「在看」而不提醒。这是 onlyWhenAway 模式固有的取舍；
> 介意漏提醒就把 `onlyWhenAway: false`（回到无条件提醒，0.1.4 的行为）。

任务完成/错误提示同样受 onlyWhenAway 约束：你在看着就不响，切走了才响。
多个会话同时收尾时按 2 秒间隔排队依次提示（上限 5 条）；后端失败自动重试一次。

## 工作方式

```
approval/request ──► 等待 graceMs ──► 还在等？──► 离开检测（onlyWhenAway）
                                                    │ 不在看
                                                    ▼
                              Python 后端 backend/alert.py（首选）
                              或 PowerShell backend/alert.ps1（无 Python 时降级）
                              ├─ 找到 DSH 的任务栏窗口（按路径/进程名）
                              └─ FlashWindowEx + 播放提示音
```

- **Python 后端**：纯标准库 `ctypes` + `winsound`，零第三方依赖，不需要 pip 装任何东西。
  插件启动后第一次提醒时探测一次 `python` / `py -3`（要求能导入 ctypes、winsound），结果进程内缓存。
- **PowerShell 降级**：探测不到 Python 时自动改用 `backend/alert.ps1`，保留核心响铃 + 闪烁 +
  离开检测 + 升级强制响铃；**不含** toast / 遮挡检测 / 浏览器闪烁（功能退化，见已知限制）。
- **Toast**：`backend/toast.ps1`（WinRT，零依赖），Python 后端在托盘/web 场景委托调用；
  首次使用向 HKCU 写入 AppUserModelID 与 `dsh-approval-alert:` 协议（无需管理员），
  toast 点击经协议拉起 DSH（launcher 只接受 DSH exe 或 http(s) 目标）。
- 插件自己 `spawn` 子进程，不依赖 Electron API：DSH 的 Host 是 `ELECTRON_RUN_AS_NODE` 子进程，
  拿不到 `BrowserWindow.flashFrame`，只能走 Win32。

### 为什么监听要 prepend

`approval/request` 与 `user-questions/request` 是 Cordis 的 **waterfall** 事件：
内置 answerer 会直接返回审批结果、**不调用 `next()`**，所以排在它后面的监听器永远轮不到。
插件用 `ctx.on(name, handler, { global: true, prepend: true })` 注册：

- `global: true` 绕过 agent scope 过滤（事件按 `scopeTarget(agent, ...)` 派发）；
- `prepend: true` 保证先于内置 answerer 执行，执行完再 `next()` 把决定原样交还给它。

这两点是「插件到底会不会响」的关键，改动监听注册时不要去掉。
`session/event` 是广播事件（不是 waterfall），普通监听即可。

## 安装

在 DSH profile 里装 bundle（本地开发用绝对路径）：

```
plugin_manager: install_bundle, target = <本目录绝对路径>
```

或从 npm 安装：

```
dsh plugin --profile desktop add @thegu218/dsh-approval-alert
```

> 注意：npm 上无作用域名 `dsh-approval-alert` 是另一位作者（yangluoUp）的同名插件，
> 本插件以 scoped 包名 `@thegu218/dsh-approval-alert` 发布，两者不是同一个项目。

## 换音效（不用动代码）

音效全部在 `sounds/` 目录：

```
sounds/
├─ alert.wav      审批/提问提示音（默认：柔和三连上行「叮-叮-叮」）
├─ done.wav       任务完成提示音（默认：下行「叮—咚」）
├─ error.wav      任务错误提示音（默认：低音下行小三度）
└─ sounds.json    音效配置，记事本就能改
```

两种换法：

1. **直接覆盖 WAV**：把你的 WAV 改名为 `alert.wav` / `done.wav` / `error.wav` 丢进去覆盖即可（任何 16-bit PCM WAV 都能播）。
2. **改 sounds.json 指向别处的文件**（相对路径基于 sounds/ 目录，也接受绝对路径）：

```json
{
  "alert": "alert.wav",
  "done": "D:\\sounds\\my-done.wav",
  "error": "error.wav",
  "repeat": 1
}
```

`repeat` = 每次提醒播放遍数（1–5）。播放失败 / 文件缺失时自动回退系统 Asterisk 音，不会静默。
`cordis.patch.yml` 里的 `soundFile` / `doneSoundFile` / `errorSoundFile` 是显式覆盖入口（同样支持绝对路径或相对 `sounds/` 的路径），优先级高于 sounds.json。

默认音效可用 `node tools/make-sounds.mjs` 复现合成（候选音在 tools/candidates/）。

## 配置

`cordis.patch.yml` 里的 `config`：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `graceMs` | `4000` | 请求出现后多久开始提醒（毫秒），`0` = 立刻 |
| `repeatMs` | `30000` | 重复提醒间隔（毫秒），`0` = 只提醒一次 |
| `sound` | `true` | 是否播放提示音（审批与完成共用） |
| `flash` | `true` | 是否闪烁任务栏（总开关） |
| `onlyWhenAway` | `true` | 只在用户不在看 DSH 时提醒；`false` = 无条件提醒 |
| `escalateMs` | `60000` | 升级超时：挂起超过它强制提醒（绕过 onlyWhenAway），`0` = 关 |
| `toast` | `true` | 无任务栏窗口时发 Windows toast，点击拉起 DSH |
| `occlusion` | `true` | Z-order 遮盖检测：被置顶窗遮盖 >= 80% 视为离开 |
| `flashBrowser` | `false` | web 模式下闪浏览器任务栏按钮 |
| `browserNames` | `'chrome,msedge,firefox'` | flashBrowser 的浏览器进程名列表 |
| `launchUrl` | 空 | web 模式 toast 点击拉起的地址（精确白名单）；留空 = web toast 仅展示 |
| `doneAlert` | `true` | 任务完成提示（主会话 turn/end） |
| `doneFlash` | `true` | 完成提示是否短闪任务栏 3 下（受 `flash` 总开关约束） |
| `errorAlert` | `true` | 任务出错提示（turn/end reason.kind=error） |
| `processName` | `'DeepSeek Harness'` | 要闪的进程名；桌面版默认即可 |
| `soundFile` | 空 | 审批提示音 WAV 路径（绝对或相对 `sounds/`）；留空 = 走 sounds.json |
| `doneSoundFile` | 空 | 完成提示音 WAV 路径（绝对或相对 `sounds/`）；留空 = 走 sounds.json |
| `errorSoundFile` | 空 | 错误提示音 WAV 路径（绝对或相对 `sounds/`）；留空 = 走 sounds.json |

开关语义：`flash` 是任务栏闪烁总开关（含 `flashBrowser` 与 `doneFlash`）；`toast` 是独立通道；
仅当 `sound` / `flash` / `toast` 全部关闭时插件才不做事。

示例：

```yaml
- insert:
    - id: dsh-approval-alert
      name: '@thegu218/dsh-approval-alert'
      config:
        graceMs: 3000
        repeatMs: 60000
        onlyWhenAway: true
        doneAlert: true
```

### 与 dsh-whale-widget 的关系

whale-widget 自带前端「任务结束音」。两边都开会在任务完成时响两次。
本插件的完成提示在宿主侧发声，最小化/托盘也可靠，建议二选一：
whale 的结束音开关在其「全局音效设置」面板（对应 `~/.dsh/.dshw-usage.json` 的
`settings.taskEnd.on`），建议将其置为 `false`。

## 日志

每次提醒的结论追加到 `%LOCALAPPDATA%\dsh-approval-alert\alert.log`
（超过 1MB 自动轮转，保留末尾 256KB），排查「为什么没听到」时先看它。
行格式：`时间  类型  后端(py/ps1)  结果  stdout  stderr`。
`skipped-focused` = 你在看着窗口，按 onlyWhenAway 主动保持安静（预期行为）。

## 平台

只对 **Windows** 生效（任务栏闪烁是 Win32 能力）。其他平台上插件保持静默，不影响审批。
首选后端需要 Python 3（仅标准库）；没有 Python 时自动降级 PowerShell。

## 开发与测试

```
npm run check                    # JS 语法检查
npm test                         # JS 单测（调度 / 队列 / 接线）
npm run test:py                  # Python 后端纯逻辑单测（判定 / 覆盖率 / 声音状态）
node tools/smoke-backend.mjs     # 真机冒烟：完整链路 alert/done/error/stop（会真实响三声！）
```

推送 main / 提 PR 会触发 CI（windows-latest 跑上面三组检查）；推 `v*` 标签自动打包 zip 并创建 Release（见 .github/workflows/）。

手动验证单个后端：

```
python backend/alert.py --mode alert --sound-file sounds/alert.wav --only-away
powershell.exe -NoProfile -ExecutionPolicy Bypass -File backend/alert.ps1 -Mode alert
```

会话内自检工具 `approval_alert_test`：`mode=alert|done|error|stop`，可选 `force=true`（忽略 `onlyWhenAway` 强制测试），
回报实际走的路径（flashing / no-window / no-process / skipped-focused）与提示音、toast 状态。

## 已知限制

- **多会话盲区有兜底、无精确解**：`onlyWhenAway: true` 时前台是 DSH 但你在会话 A，
  会话 B 的审批不会立即响，但挂起超过 `escalateMs`（默认 60 秒）会强制提醒。
  会话级精确判定需要 client 半边插件，未实现；
- **多显示器反向误报**：前台窗口在屏 1、DSH 在屏 2 可见 → 判「离开」而响铃。前台归属判定的固有近似；
- **toast 可能被专注助手/系统通知设置吞掉**：此时只剩声音；toast 是 best-effort；
- **降级后端功能退化**：无 Python 走 alert.ps1 时没有 toast / 遮挡检测 / 浏览器闪烁（核心提醒保留）；
- `flashBrowser` 闪的是整个浏览器的任务栏按钮，不精确到标签；
- **子代理过滤的前提是先收到 `subagent/start/end`**：插件加载/重载前已在运行的子代理、
  或容量淘汰后迟到的完成事件，可能被误报为主会话完成（低概率边界）；
- web 模式 toast 点击拉起需配置 `launchUrl`；未配置时仅展示。协议启动器只接受注册表里
  写入的受信任路径/地址，URI 不携带目标（防外部唤起滥用）。