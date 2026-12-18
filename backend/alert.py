#!/usr/bin/env python3
"""dsh-approval-alert 的 Win32 后端（主后端，纯标准库：ctypes + winsound，零第三方依赖）。

由 lib/win32.js 在每次提醒时 spawn 一次；找不到 Python 的机器自动降级到 backend/alert.ps1。

三种模式：
  --mode alert  审批/提问提醒：闪烁任务栏（FLASHW_ALL | FLASHW_TIMERNOFG，直到窗口回到前台）+ 播提示音
  --mode done   任务完成提示：短闪 flash-count 下（默认 3）+ 播完成音
  --mode stop   撤掉闪烁（FLASHW_STOP）

离开检测（--only-away）：
  前台窗口不属于 DSH 进程 / DSH 没有任务栏窗口（关到托盘、web 模式）/ 全部最小化
  => 判定「用户不在看」，才提醒；否则输出 skipped-focused 并静默退出。
  注意：一个 DSH 窗口可开多个会话，「前台是 DSH」不代表用户看到了另一个会话里的审批，
  这是 onlyWhenAway 模式固有的盲区（README 有说明），介意的话把 onlyWhenAway 设为 false。

进程匹配与 ps1 版一致：先按可执行文件绝对路径，再按进程名。
输出词汇与 ps1 版兼容：flashing:N / no-window / no-process / flash-disabled /
skipped-focused / stopped:N / sound:ok|fallback|fail|off。
"""

import argparse
import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes

if sys.platform != 'win32':
    print('unsupported-platform')
    sys.exit(0)

import winsound  # noqa: E402  (Windows 专属，放在平台检查之后)

user32 = ctypes.WinDLL('user32', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
try:
    dwmapi = ctypes.WinDLL('dwmapi')
except Exception:
    dwmapi = None

TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
GWL_EXSTYLE = -20
GWL_HWNDPARENT = -8
WS_EX_TOOLWINDOW = 0x00000080
DWMWA_CLOAKED = 14
FLASHW_STOP = 0x00000000
FLASHW_ALL = 0x00000003
FLASHW_TIMERNOFG = 0x0000000C
MAX_PATH = 260
COVER_THRESHOLD = 0.8  # 被上方窗口遮盖 >= 80% 视为「不在看」
TOAST_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'toast.ps1')


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ('dwSize', wintypes.DWORD),
        ('cntUsage', wintypes.DWORD),
        ('th32ProcessID', wintypes.DWORD),
        ('th32DefaultHeapID', ctypes.c_size_t),  # ULONG_PTR，按指针宽度对齐
        ('th32ModuleID', wintypes.DWORD),
        ('cntThreads', wintypes.DWORD),
        ('th32ParentProcessID', wintypes.DWORD),
        ('pcPriClassBase', ctypes.c_long),
        ('dwFlags', wintypes.DWORD),
        ('szExeFile', ctypes.c_wchar * MAX_PATH),
    ]


class FLASHWINFO(ctypes.Structure):
    _fields_ = [
        ('cbSize', wintypes.UINT),
        ('hwnd', wintypes.HWND),
        ('dwFlags', wintypes.DWORD),
        ('uCount', wintypes.UINT),
        ('dwTimeout', wintypes.DWORD),
    ]


WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32FirstW.restype = wintypes.BOOL
kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.restype = wintypes.BOOL
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL

user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
user32.EnumWindows.restype = wintypes.BOOL
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.IsIconic.argtypes = [wintypes.HWND]
user32.IsIconic.restype = wintypes.BOOL
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextW.restype = ctypes.c_int
user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = wintypes.HWND
user32.FlashWindowEx.argtypes = [ctypes.POINTER(FLASHWINFO)]
user32.FlashWindowEx.restype = wintypes.BOOL


class RECT(ctypes.Structure):
    _fields_ = [('left', ctypes.c_long), ('top', ctypes.c_long),
                ('right', ctypes.c_long), ('bottom', ctypes.c_long)]


user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(RECT)]
user32.GetWindowRect.restype = wintypes.BOOL

# 64 位下 GWL_HWNDPARENT 是指针宽度，必须用 GetWindowLongPtrW；
# 32 位 user32 没有该导出，退回 GetWindowLongW。
try:
    _get_window_long = user32.GetWindowLongPtrW
    _get_window_long.restype = ctypes.c_ssize_t
except AttributeError:
    _get_window_long = user32.GetWindowLongW
    _get_window_long.restype = ctypes.c_long
_get_window_long.argtypes = [wintypes.HWND, ctypes.c_int]


# ---------------------------------------------------------------- 进程与窗口

def iter_processes():
    """(pid, exe文件名) 遍历，Toolhelp 快照，不需要任何第三方库。"""
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snap or snap == wintypes.HANDLE(-1).value:
        return
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(entry)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            yield int(entry.th32ProcessID), entry.szExeFile
            ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snap)


def process_image_path(pid):
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not h:
        return ''
    try:
        buf = ctypes.create_unicode_buffer(32768)
        size = wintypes.DWORD(len(buf))
        if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return buf.value
        return ''
    finally:
        kernel32.CloseHandle(h)


def find_target_pids(process_name, process_path):
    """先按可执行文件绝对路径匹配（最可靠），失败再按进程名。与 ps1 版一致。"""
    entries = list(iter_processes())
    name_exe = (process_name + '.exe').lower()
    if process_path:
        target = os.path.normcase(process_path)
        base = os.path.basename(target)
        pids = [
            pid for pid, exe in entries
            if exe.lower() == base and os.path.normcase(process_image_path(pid)) == target
        ]
        if pids:
            return pids
    return [pid for pid, exe in entries if exe.lower() == name_exe]


def taskbar_windows(pids):
    """目标进程里「拥有任务栏按钮」的顶层窗口：非 tool window、无 owner、有标题、
    可见或最小化。返回 [(hwnd, minimized)]。"""
    wanted = set(pids)
    found = []

    @WNDENUMPROC
    def enum_cb(hwnd, _lparam):
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value not in wanted:
            return True
        if _get_window_long(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW:
            return True
        if _get_window_long(hwnd, GWL_HWNDPARENT) != 0:
            return True
        title = ctypes.create_unicode_buffer(1024)
        if user32.GetWindowTextW(hwnd, title, 1024) <= 0:
            return True
        minimized = bool(user32.IsIconic(hwnd))
        if not user32.IsWindowVisible(hwnd) and not minimized:
            return True
        found.append((hwnd, minimized))
        return True

    user32.EnumWindows(enum_cb, 0)
    return found


def foreground_pid(fg_hwnd=None):
    fg = user32.GetForegroundWindow() if fg_hwnd is None else fg_hwnd
    if not fg:
        return 0
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(fg, ctypes.byref(pid))
    return int(pid.value)


def browser_windows(browser_names):
    names = {n.strip().lower() + '.exe' for n in browser_names.split(',') if n.strip()}
    if not names:
        return []
    bpids = [pid for pid, exe in iter_processes() if exe.lower() in names]
    return taskbar_windows(bpids) if bpids else []


def is_cloaked(hwnd):
    """是否被 DWM 隐藏（如挂起的 UWP 窗口或非当前虚拟桌面窗口）。"""
    if dwmapi is None:
        return False
    try:
        cloaked = wintypes.DWORD()
        hr = dwmapi.DwmGetWindowAttribute(
            hwnd, wintypes.DWORD(DWMWA_CLOAKED), ctypes.byref(cloaked), ctypes.sizeof(cloaked)
        )
        return hr == 0 and cloaked.value != 0
    except Exception:
        return False


# ---------------------------------------------------------------- 纯决策逻辑（可单测）

def coverage_ratio(target, rects):
    """rects 对 target 矩形的精确遮盖覆盖率（坐标压缩求并集，重叠不重复计）。
    纯函数，供单测。target/rects 均为 (left, top, right, bottom)。"""
    tl, tt, tr, tb = target
    area = (tr - tl) * (tb - tt)
    if area <= 0:
        return 0.0
    clipped = []
    for (l, t, r, b) in rects:
        cl, ct, cr, cb = max(l, tl), max(t, tt), min(r, tr), min(b, tb)
        if cr > cl and cb > ct:
            clipped.append((cl, ct, cr, cb))
    if not clipped:
        return 0.0
    xs = sorted({x for (l, t, r, b) in clipped for x in (l, r)})
    ys = sorted({y for (l, t, r, b) in clipped for y in (t, b)})
    covered = 0
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            cx = (xs[i] + xs[i + 1]) / 2
            cy = (ys[j] + ys[j + 1]) / 2
            if any(l <= cx < r and t <= cy < b for (l, t, r, b) in clipped):
                covered += (xs[i + 1] - xs[i]) * (ys[j + 1] - ys[j])
    return min(1.0, covered / area)


def zorder_windows():
    """按 Z-order 从上到下收集顶层窗口：(hwnd, rect, visible, exstyle, iconic, cloaked)。"""
    found = []

    @WNDENUMPROC
    def enum_cb(hwnd, _lparam):
        rect = RECT()
        ok = user32.GetWindowRect(hwnd, ctypes.byref(rect))
        r = (rect.left, rect.top, rect.right, rect.bottom) if ok else (0, 0, 0, 0)
        visible = bool(user32.IsWindowVisible(hwnd))
        iconic = bool(user32.IsIconic(hwnd))
        cloaked = is_cloaked(hwnd) if visible and not iconic else False
        found.append((hwnd, r, visible, _get_window_long(hwnd, GWL_EXSTYLE), iconic, cloaked))
        return True

    user32.EnumWindows(enum_cb, 0)
    return found


def is_occluded(target_hwnd, threshold=COVER_THRESHOLD):
    """DSH 窗口是否被排在它上面（Z-order 更前）的可见窗口遮盖 >= threshold。
    修复「DSH 仍前台但被置顶窗挡住」的漏判；排除最小化及 DWM 隐藏窗口。"""
    zw = zorder_windows()
    idx = next((i for i, item in enumerate(zw) if item[0] == target_hwnd), None)
    if idx is None:
        return False
    target = zw[idx][1]
    above = [r for (_h, r, v, x, iconic, cloaked) in zw[:idx]
             if v and not iconic and not cloaked and not (x & WS_EX_TOOLWINDOW)
             and (r[2] - r[0]) > 0 and (r[3] - r[1]) > 0]
    return coverage_ratio(target, above) >= threshold


def is_away(fg_pid, target_pids, windows, occluded=False):
    """用户是否「不在看 DSH」。windows 为 [(hwnd, minimized)]。

    离开 = 没有 DSH 进程 / 没有任务栏窗口（托盘、web）/ 前台是别的程序 /
    DSH 窗口全部最小化 / 被上方窗口遮盖 >= 阈值（occluded）。
    前台是 DSH 且至少一个窗口未最小化且未被遮盖 => 在看。
    """
    if not target_pids or not windows:
        return True
    if fg_pid not in set(target_pids):
        return True
    if all(minimized for _hwnd, minimized in windows):
        return True
    if occluded:
        return True
    return False


def flash_status(target_pids, windows, no_flash):
    """闪烁分支的状态词（与 ps1 输出兼容）。"""
    if not target_pids:
        return 'no-process'
    if not windows:
        return 'no-window'
    if no_flash:
        return 'flash-disabled'
    return 'flashing'


def play_sound(sound_file, count, enabled):
    """播 WAV（SND_SYNC 阻塞到播完）；文件缺失/播放失败回退系统 Asterisk。
    返回 sound:off / sound:ok / sound:fallback / sound:fail。"""
    if not enabled or count <= 0:
        return 'sound:off'
    if sound_file and os.path.isfile(sound_file):
        try:
            for i in range(count):
                winsound.PlaySound(sound_file, winsound.SND_FILENAME | winsound.SND_SYNC)
                if i < count - 1:
                    time.sleep(0.2)
            return 'sound:ok'
        except Exception:
            pass
    try:
        for i in range(count):
            winsound.MessageBeep(winsound.MB_ICONASTERISK)
            if i < count - 1:
                time.sleep(0.26)
        return 'sound:fallback'
    except Exception:
        return 'sound:fail'


def flash(hwnd, flags, count=0):
    info = FLASHWINFO()
    info.cbSize = ctypes.sizeof(info)
    info.hwnd = hwnd
    info.dwFlags = flags
    info.uCount = count
    info.dwTimeout = 0
    return bool(user32.FlashWindowEx(ctypes.byref(info)))


# ---------------------------------------------------------------- 入口

def main(argv=None):
    ap = argparse.ArgumentParser(description='DSH approval alert Win32 backend')
    ap.add_argument('--mode', choices=['alert', 'stop', 'done'], default='alert')
    ap.add_argument('--process-name', default='DeepSeek Harness')
    ap.add_argument('--process-path', default='')
    ap.add_argument('--sound-file', default='')
    ap.add_argument('--sound-count', type=int, default=1)
    ap.add_argument('--no-sound', action='store_true')
    ap.add_argument('--no-flash', action='store_true')
    ap.add_argument('--only-away', action='store_true')
    ap.add_argument('--flash-count', type=int, default=0, help='done 模式的短闪次数（默认 3）')
    ap.add_argument('--toast', action='store_true', help='无任务栏窗口时发 Windows toast')
    ap.add_argument('--occlusion', action='store_true', help='启用 Z-order 遮盖检测')
    ap.add_argument('--flash-browser', action='store_true', help='web 模式下闪浏览器任务栏按钮')
    ap.add_argument('--browser-names', default='chrome,msedge,firefox')
    ap.add_argument('--event-kind', choices=['alert', 'done', 'error'], default='',
                    help='通知语义（闪烁行为仍由 --mode 决定）；默认同 mode')
    ap.add_argument('--toast-title', default='')
    ap.add_argument('--toast-body', default='')
    ap.add_argument('--launch-url', default='', help='web 模式 toast 点击拉起地址')
    args = ap.parse_args(argv)

    pids = find_target_pids(args.process_name, args.process_path)
    windows = taskbar_windows(pids) if pids else []

    if args.mode == 'stop':
        stopped = sum(1 for hwnd, _m in windows if flash(hwnd, FLASHW_STOP))
        print('stopped:%d' % stopped)
        if args.flash_browser:
            bstopped = sum(1 for hwnd, _m in browser_windows(args.browser_names) if flash(hwnd, FLASHW_STOP))
            print('stopped-browser:%d' % bstopped)
        return 0

    fg_hwnd = user32.GetForegroundWindow()
    fg = foreground_pid(fg_hwnd)
    occluded = False
    if args.occlusion and pids and fg in set(pids):
        hwnds = {h for h, _m in windows}
        visible = [h for h, m in windows if not m]
        if fg_hwnd in hwnds:
            # 真实前台窗口就是某个 DSH 任务栏窗口：只评估它
            occluded = is_occluded(fg_hwnd)
        elif visible:
            # 前台句柄不在任务栏集合里：任一可见窗未被遮即视为「在看」
            occluded = all(is_occluded(h) for h in visible)
    if args.only_away and not is_away(fg, pids, windows, occluded):
        print('skipped-focused')
        return 0

    status = flash_status(pids, windows, args.no_flash)
    if status == 'flashing':
        if args.mode == 'done':
            flags, count = FLASHW_ALL, max(1, args.flash_count or 3)
        else:
            flags, count = FLASHW_ALL | FLASHW_TIMERNOFG, 0
        for hwnd, _m in windows:
            flash(hwnd, flags, count)
        print('flashing:%d' % len(windows))
    else:
        print(status)

    # 没有 DSH 任务栏窗口（托盘 / web 模式）时的视觉补偿：先闪浏览器，再放音，最后发 toast
    # （toast 需启动 PowerShell 加载 WinRT，最长 6s，放在声音之后避免阻塞或拖垮放音）
    no_dsh_window = status in ('no-process', 'no-window')
    if no_dsh_window and args.flash_browser and not args.no_flash:
        bwindows = browser_windows(args.browser_names)
        if args.mode == 'done':
            bflags, bcount = FLASHW_ALL, max(1, args.flash_count or 3)
        else:
            bflags, bcount = FLASHW_ALL | FLASHW_TIMERNOFG, 0
        for hwnd, _m in bwindows:
            flash(hwnd, bflags, bcount)
        print('flashing-browser:%d' % len(bwindows))

    print(play_sound(args.sound_file, max(0, args.sound_count), not args.no_sound))

    if no_dsh_window and args.toast:
        kind = args.event_kind or args.mode
        titles = {'alert': 'DSH 等待你的批准', 'done': 'DSH 任务完成', 'error': 'DSH 任务出错'}
        bodies = {'alert': '有工具调用或提问在等待处理，回来看看吧',
                  'done': '一轮任务已结束，回来看看结果',
                  'error': '一轮任务以错误结束，回来看看'}
        title = args.toast_title or titles.get(kind, 'DSH')
        body = args.toast_body or bodies.get(kind, '')
        print(send_toast(title, body, args.process_path, args.launch_url))

    return 0


def send_toast(title, body, trust_path, launch_url):
    """委托 toast.ps1 发 Windows 通知（WinRT 走 PowerShell，Python 保持零依赖）。
    受信任目标经注册表传递，URI 不携带可执行目标。"""
    try:
        result = subprocess.run(
            ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
             '-File', TOAST_SCRIPT, '-Title', title, '-Body', body,
             '-TrustPath', trust_path, '-LaunchUrl', launch_url],
            capture_output=True, text=True, timeout=6,
        )
        line = (result.stdout or '').strip().splitlines()
        return line[-1] if line and line[-1].startswith('toast:') else 'toast:fail'
    except Exception:
        return 'toast:fail'


if __name__ == '__main__':
    sys.exit(main())