"""Every page of the side strip drawn without a window, with models that are empty, half filled or broken (review 230, 18).
A page that raises would leave the strip blank for the tasker. Run in Blender, from studio/:

    dist/<version>/Ybtianke-Offline-Studio/app/blender/5.3/blender.exe --background --factory-startup --python tests/ui_pages_in_blender.py

It draws into a stand-in layout, so nothing is shown and nothing is saved. Exit code 1 when a page failed."""

from pathlib import Path
import sys
import traceback
from types import SimpleNamespace

STUDIO = Path(__file__).resolve().parents[1]
for folder in (STUDIO / 'addon', STUDIO / 'shared'):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import bpy  # noqa: E402

import model3d_studio  # noqa: E402
from model3d_studio import model, ui, ui_work  # noqa: E402


class Layout:
    """Takes every call of a UILayout and gives a layout back; properties can be set on what it gives"""

    def __init__(self):
        self.calls = 0

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.calls += 1
            return Layout()

        return call


def card(**values):
    base = dict(
        id='floating',
        level='fail',
        group='you',
        who='',
        part='',
        object='',
        frame=1,
        frames=[1, 2],
        fix='',
        title=['标题', 'Title'],
        text=['文字', 'Text'],
        why=['为什么', 'Why'],
        do=[],
        message='m',
        score_part='',
    )
    base.update(values)
    return SimpleNamespace(**base)


def models():
    """(name, how to make the model) for each case"""

    def empty(m):
        pass

    def no_shots(m):
        m.step, m.shots = 1, []

    def unfit(m):
        m.unfit = [{'text': ['不行', 'Not fit'], 'do': ['做', 'Do'], 'details': 'why'}]

    def trouble(m):
        m.trouble = {'text': ['出错', 'Wrong'], 'details': 'Traceback ...'}
        m.open = 'error_details'

    def helping(m):
        m.help = True

    def restart(m):
        m.restart = '2.0.0'

    def progress(m):
        m.progress = {'id': 'x', 'kind': 'look', 'stage': 'look', 'n': 1, 'of': 1, 'done': 3, 'total': 9, 'seconds': 75}

    def render(m):
        m.progress = {
            'id': 'x',
            'kind': 'check',
            'stage': 'render',
            'n': 3,
            'of': 5,
            'done': 30,
            'total': 90,
            'seconds': 200,
            'eta': 400,
        }

    def prepare(m):
        m.step, m.reached = 2, 2

    def work(m):
        m.step, m.reached = 3, 3

    def quick_only(m):
        m.step, m.reached, m.issues = 3, 4, True
        m.quick, m.report, m.result = {'before': None, 'after': None, 'saved': '10:00'}, None, None
        m.cards, m.card = [card()], 0

    def stale_card(m):
        quick_only(m)
        m.card = 5  # the list became shorter than the card that was open

    def broken_report(m):
        m.step, m.reached, m.issues = 4, 4, True
        m.result, m.report = {'outcome': 'failed'}, None
        m.cards, m.card, m.open = [card(score_part='geometry')], 0, 'details'

    def unfinished(m):
        m.step, m.reached = 4, 4
        m.result, m.report = {'outcome': 'unfinished', 'details': 'left out'}, {}

    def compare(m):
        m.step, m.compare = 3, {'frames': [1, 5, 9], 'signs': {}, 'i': 1, 'check': True}

    return [(name, fn) for name, fn in locals().items() if callable(fn) and name != 'card']


def pages():
    """The work pages too"""
    return list(ui_work.PAGES)


def main():
    model3d_studio.register()
    failed = []
    context = SimpleNamespace(
        window_manager=bpy.context.window_manager,
        scene=bpy.context.scene,
        region=SimpleNamespace(width=420, alignment='NONE'),
        screen=SimpleNamespace(is_animation_playing=False),
        area=None,
        preferences=bpy.context.preferences,
    )
    panel = SimpleNamespace(layout=Layout())
    try:
        for name, make in models():
            for lang in ('zh', 'en'):
                model.now = model.Model()
                ui.texts.choose(lang)
                make(model.now)
                try:
                    ui.M3DS_PT_side.draw(panel, context)
                except Exception:  # noqa: BLE001 - all the pages are tried, then each failure is listed
                    failed.append((f'{name} ({lang})', traceback.format_exc()))
        for page in pages():
            model.now = model.Model()
            m = model.now
            m.step, m.reached, m.page = 3, 3, page
            try:
                ui.M3DS_PT_side.draw(panel, context)
            except Exception:  # noqa: BLE001
                failed.append((f'work page {page}', traceback.format_exc()))
    finally:
        model.now = model.Model()
        model3d_studio.unregister()
    for name, text in failed:
        print(f'FAILED {name}\n{text}')
    print(
        f'{len(models()) * 2 + len(pages())} drawings ({panel.layout.calls} calls of the layout), {len(failed)} failed'
    )
    return not failed


if __name__ == '__main__':
    ok = main()
    sys.stdout.flush()
    if not ok:
        sys.exit(1)
