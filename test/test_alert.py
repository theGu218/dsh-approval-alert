"""backend/alert.py 的纯逻辑单测（不碰真实窗口/不发声）。

运行：python -m unittest discover -s test -p "test_*.py"
"""

import importlib.util
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]


def load_backend():
    spec = importlib.util.spec_from_file_location('alert_backend', ROOT / 'backend' / 'alert.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@unittest.skipUnless(sys.platform == 'win32', 'Win32 后端只在 Windows 上有意义')
class IsAwayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_backend()

    def test_no_process_is_away(self):
        self.assertTrue(self.m.is_away(123, [], []))

    def test_no_window_is_away(self):
        # 关到托盘 / web 模式：有进程但没有任务栏窗口
        self.assertTrue(self.m.is_away(123, [123], []))

    def test_other_foreground_is_away(self):
        # 切走：前台是别的程序
        self.assertTrue(self.m.is_away(999, [123], [(1, False)]))

    def test_all_minimized_is_away(self):
        self.assertTrue(self.m.is_away(123, [123], [(1, True), (2, True)]))

    def test_focused_and_visible_is_present(self):
        self.assertFalse(self.m.is_away(123, [123], [(1, False)]))

    def test_one_visible_among_minimized_is_present(self):
        self.assertFalse(self.m.is_away(123, [123], [(1, True), (2, False)]))

    def test_no_foreground_is_away(self):
        self.assertTrue(self.m.is_away(0, [123], [(1, False)]))

    def test_multiple_dsh_processes(self):
        self.assertFalse(self.m.is_away(456, [123, 456], [(1, False)]))


@unittest.skipUnless(sys.platform == 'win32', 'Win32 后端只在 Windows 上有意义')
class FlashStatusTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_backend()

    def test_no_process(self):
        self.assertEqual(self.m.flash_status([], [], False), 'no-process')

    def test_no_window(self):
        self.assertEqual(self.m.flash_status([1], [], False), 'no-window')

    def test_flash_disabled(self):
        self.assertEqual(self.m.flash_status([1], [(1, False)], True), 'flash-disabled')

    def test_flashing(self):
        self.assertEqual(self.m.flash_status([1], [(1, False)], False), 'flashing')


@unittest.skipUnless(sys.platform == 'win32', 'Win32 后端只在 Windows 上有意义')
class SoundStateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_backend()

    def test_disabled_is_off(self):
        self.assertEqual(self.m.play_sound('', 1, False), 'sound:off')

    def test_zero_count_is_off(self):
        self.assertEqual(self.m.play_sound('', 0, True), 'sound:off')


@unittest.skipUnless(sys.platform == 'win32', 'Win32 后端只在 Windows 上有意义')
class CoverageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_backend()

    def test_no_rects(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), []), 0.0)

    def test_full_cover(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 10, 10)]), 1.0)

    def test_half_cover(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 10, 5)]), 0.5)

    def test_overlap_not_double_counted(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 10, 5), (0, 0, 10, 5)]), 0.5)
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 6, 10), (4, 0, 10, 10)]), 1.0)

    def test_disjoint_quarters(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 5, 5), (5, 5, 10, 10)]), 0.5)

    def test_outside_target_ignored(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 10, 10), [(20, 20, 30, 30)]), 0.0)

    def test_zero_area_target(self):
        self.assertEqual(self.m.coverage_ratio((0, 0, 0, 0), [(0, 0, 10, 10)]), 0.0)

    def test_partial_below_threshold(self):
        self.assertLess(self.m.coverage_ratio((0, 0, 10, 10), [(0, 0, 10, 7)]), 0.8)


@unittest.skipUnless(sys.platform == 'win32', 'Win32 后端只在 Windows 上有意义')
class OcclusionAwayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.m = load_backend()

    def test_occluded_is_away(self):
        self.assertTrue(self.m.is_away(123, [123], [(1, False)], True))

    def test_not_occluded_is_present(self):
        self.assertFalse(self.m.is_away(123, [123], [(1, False)], False))


if __name__ == '__main__':
    unittest.main()