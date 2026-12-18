import sys
import unittest
from unittest.mock import patch

from model3d_studio import taskbar


class TaskbarId(unittest.TestCase):
    """Studio's windows take the desktop app's taskbar ID only when the app gave a sane one"""

    def id_for(self, value):
        with patch.dict('os.environ', {'MODEL3D_APP_ID': value}), patch.object(sys, 'platform', 'win32'):
            return taskbar.app_id()

    def test_takes_the_apps_id(self):
        self.assertEqual(self.id_for('cn.model3d.desktop'), 'cn.model3d.desktop')

    def test_refuses_odd_ids(self):
        for bad in ('', ' ', 'a b', 'x;y', 'x' * 129, 'a\\b'):
            self.assertEqual(self.id_for(bad), '', bad)

    def test_nothing_without_the_app(self):
        with patch.dict('os.environ', {}, clear=True):
            self.assertEqual(taskbar.app_id(), '')
            self.assertFalse(taskbar.claim_process())
            self.assertEqual(taskbar.claim_windows(), 0)

    def test_nothing_off_windows(self):
        with patch.dict('os.environ', {'MODEL3D_APP_ID': 'cn.model3d.desktop'}), patch.object(sys, 'platform', 'linux'):
            self.assertEqual(taskbar.app_id(), '')


if __name__ == '__main__':
    unittest.main()
