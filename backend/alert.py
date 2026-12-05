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
import sys
import time
from ctypes import wintypes

if sys.platform != 'win32':
    print('unsupported-platform')
    sys.exit(0)

import winsound  # noqa: E402  (Windows 专属，放在平台检查之后)

user32 = ctypes.WinDLL('user32', use_last_error=True)
kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

TH32CS_SNAPPROCESS = 0x00000002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
GWL_EXSTYLE = -20
GWL_HWNDPARENT = -8
WS_EX_TOOLWINDOW = 0x00000080
FLASHW_STOP = 0x00000000
FLASHW_ALL = 0x00000003
FLASHW_TIMERNOFG = 0x0000000C
MAX_PATH = 260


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


def foreground_pid():
    fg = user32.GetForegroundWindow()
    if not fg:
        return 0
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(fg, ctypes.byref(pid))
    return int(pid.value)


# ---------------------------------------------------------------- 纯决策逻辑（可单测）

def is_away(fg_pid, target_pids, windows):
    """用户是否「不在看 DSH」。windows 为 [(hwnd, minimized)]。

    离开 = 没有 DSH 进程 / 没有任务栏窗口（托盘、web）/ 前台是别的程序 /
    DSH 窗口全部最小化。前台是 DSH 且至少一个窗口未最小化 => 在看。
    """
    if not target_pids or not windows:
        return True
    if fg_pid not in set(target_pids):
        return True
    if all(minimized for _hwnd, minimized in windows):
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
    args = ap.parse_args(argv)

    pids = find_target_pids(args.process_name, args.process_path)
    windows = taskbar_windows(pids) if pids else []

    if args.mode == 'stop':
        stopped = sum(1 for hwnd, _m in windows if flash(hwnd, FLASHW_STOP))
        print('stopped:%d' % stopped)
        return 0

    if args.only_away and not is_away(foreground_pid(), pids, windows):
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

    print(play_sound(args.sound_file, max(0, args.sound_count), not args.no_sound))
    return 0


if __name__ == '__main__':
    sys.exit(main())