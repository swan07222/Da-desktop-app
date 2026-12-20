"""Every safe fix on a shot with that very fault: the client's own geometry module must name the fault before and not after, nothing outside the
frames named in the preview may move, and a preview thrown away must leave nothing"""

import json
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import subprocess
import tempfile
from types import SimpleNamespace
import unittest

from model3d_studio import cards
import model3d_studio
from model3d_studio.bundle import Bundle
from model3d_studio.quick import quick_check

HERE = Path(__file__).resolve().parent
BUNDLE = Bundle(BUILT_TOOL)
ADDON = (
    Path(model3d_studio.__file__).resolve().parents[1]
)  # Blender runs the add-on these tests import: built, or the source (run.py --source)
# fault -> the finding it must give
WANT = {
    'floating': 'contact',
    'sunk': 'contact',
    'jump': 'person_jump',
    'moved': 'person_jump',
    'snap': 'limb_snap',
    'slide': 'foot_slide',
    'camera': 'camera_jump',
    'zoom': 'camera_zoom_jump',
    'nofloor': 'no_ground',
}


def blender(*args):
    done = subprocess.run(
        [
            BUNDLE.blender,
            '-b',
            '--factory-startup',
            '--disable-autoexec',
            '--python-exit-code',
            '3',
            '--python-expr',
            f'import sys; sys.path.insert(0, {str(ADDON)!r})',
            '--python',
            HERE / 'fixes_in_blender.py',
            '--',
            *args,
        ],
        capture_output=True,
        timeout=600,
    )
    said = (done.stdout + done.stderr).decode('utf-8', 'replace')
    assert done.returncode == 0, said[-3000:]
    return [json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE ')]


def look(blend):
    return cards.cards(
        quick_check(BUNDLE, SimpleNamespace(package='ptest0001_t001-1', blend=blend), None, [1920, 1080])
    )


class Fixes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.folder.cleanup)
        folder = Path(cls.folder.name)
        blender(BUNDLE.app / 'sample/start.blend', folder)
        cls.before = {name: look(folder / f'{name}.blend') for name in WANT}
        found = {name: next((c for c in cls.before[name] if c.id == WANT[name]), None) for name in WANT}
        cls.found = found
        (folder / 'cards.json').write_text(
            json.dumps(
                {n: {'fix': c.fix, 'frame': c.frame, 'frames': c.frames, 'part': c.part} for n, c in found.items() if c}
            ),
            'utf-8',
        )
        cls.case = {c['case']: c for c in blender(BUNDLE.app / 'sample/start.blend', folder, folder / 'cards.json')}
        cls.after = {name: look(folder / f'{name}-fixed.blend') for name in cls.case}

    def test_the_checker_names_each_fault(self):
        for name in WANT:
            with self.subTest(name):
                self.assertIsNotNone(self.found[name], [c.id for c in self.before[name]])

    def test_the_fault_is_gone_and_no_new_one_came(self):
        for name in self.case:
            with self.subTest(name):
                self.assertNotIn(
                    WANT[name],
                    [c.id for c in self.after[name]],
                    (self.found[name].message, [c.message for c in self.after[name] if c.id == WANT[name]]),
                )
                new = {c.id for c in self.after[name]} - {c.id for c in self.before[name]}
                # without a floor the checker cannot see the floating of the practice shot; a longer way in the same time shows as sliding feet, a warning
                self.assertFalse(new - {'nofloor': {'contact', 'floating'}, 'moved': {'foot_slide'}}.get(name, set()))

    def test_nothing_else_moves(self):
        for name, c in self.case.items():
            with self.subTest(name):
                self.assertLess(c['outside'], 2e-3, c['frames'])

    def test_before_and_dropped_are_as_it_was(self):
        for name, c in self.case.items():
            with self.subTest(name):
                self.assertLess(max(c['before'], c['dropped'], c['kept']), 1e-4, c)


if __name__ == '__main__':
    unittest.main()
