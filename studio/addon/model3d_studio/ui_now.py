"""ui.py's line of what to do now, the guided first practice, and small rows the screens share."""

from __future__ import annotations

import bpy

from . import flow, look, model
from .icons import sign
from .texts import t
from . import ui


# ---------- What to do now: one line at the top of the side strip, in bigger letters (picture.py draws it) ----------

NOW_SIZE = 17


def now_text():
    """The one next thing to do, in a few words; in the first practice, with the step of the guide"""
    m = model.now
    if m.progress is not None or m.help or m.trouble or m.unfit:
        return ''
    n = len(m.to_fix)

    def many(key, **v):
        return t(key + ('_1' if n == 1 else ''), n=n, **v)

    if m.step == 1:
        text = t('now_no_shots') if not m.shots else t('now_upload', n=len(m.uploads)) if m.uploads else t('now_choose')
    elif m.step == 2:
        text = t('now_name') if not m.all_named() else t('now_find', b=t('start_work'))
    elif m.preview:
        text = (
            t('now_before', b=t('show_after'))
            if m.preview.shown == 'before'
            else t('now_keep', b=t('keep_recheck' if m.preview.card else 'keep'), c=t('drop'))
        )
    elif m.compare:
        text = t('now_compare')
    elif m.step == 3 and not m.issues:
        text = (
            t('now_tool') if m.page else many('now_fix_n', b=t('check_work')) if n else t('now_work', b=t('check_work'))
        )
    else:
        result = m.result or {}
        if m.quick and m.issues:
            text = (
                t('now_changed', b=t('quick_again'))
                if flow.changed()
                else many('now_quick_fix')
                if n
                else t('now_final', b=t('check_work'))
            )
        elif m.quick:
            text = t('now_final', b=t('check_work'))
        elif not m.result:
            text = t('now_final', b=t('check_work'))
        elif flow.changed():
            text = t('now_changed', b=t('check_again'))
        elif result.get('outcome') == 'passed':
            text = t('practice_next' if m.practice else 'now_passed')
        else:
            text = many('now_fix_n', b=t('check_again')) if n else t('now_final', b=t('check_again'))
    step = coach_step()
    if step:  # the guide says exactly which button, the one in red
        target = coach_target()
        label = 'keep_recheck' if target == 'keep' and m.preview.card else target
        text = (
            t('coach_fix', b=t(target))
            if target.startswith('fix_')
            else t('coach_name')
            if target == 'name'
            else t('coach_' + target, b=t(label))
        )
        return t('coach', i=step, of=COACH_STEPS) + text
    return text


def now_lines(context):
    return ui.wrap(now_text(), context.region.width - look.px(48), look.px(NOW_SIZE)) if now_text() else []


def room_for_now(layout, context):
    """Space at the top of the strip, as tall as the line will be"""
    lines = now_lines(context)
    if lines:
        col = layout.column()
        col.scale_y = (len(lines) * NOW_SIZE * 1.45 + 18) / 24
        col.label(text='')


# ---------- The guided first practice: the button to press next is red, with a hand ----------

COACH_STEPS = 6


def _coaching():
    m = model.now
    return m.practice and not flow.settings().get('coached')


def coach_target():
    """The key of the button the practice guide points at, or ''"""
    m = model.now
    if not _coaching() or m.progress is not None or m.help:
        return ''
    if m.step == 2:
        return 'start_work' if m.all_named() else 'name'
    if m.preview:
        return 'keep' if m.preview.shown == 'after' else ''
    if m.compare:
        return ''
    if m.issues and m.quick and m.to_fix:
        card = m.open_card
        if card is None:
            return ''
        return 'fix_' + card.fix if m.shown and card.fix else 'show_me'
    if m.step in (3, 4) and not m.to_fix and m.quick:
        return 'check_work'
    return ''


def coach_step():
    target = coach_target()
    return {'name': 1, 'start_work': 2, 'show_me': 3, 'keep': 5, 'check_work': 6}.get(
        target, 4 if target.startswith('fix_') else 0
    )


def end_practice():
    """Leave the guided practice for the list of real shots; the guide does not come back by itself"""
    if model.now.preview:
        from . import work

        work.preview_drop()
    if 'FINISHED' in bpy.ops.m3ds.step(n=1):
        coach_done()


def coach_done():
    if _coaching():
        flow.keep(coached=True)


def status_row(layout, text, status, icon):
    """Words on the left, the status with its sign on the right"""
    row = layout.row()
    row.label(text=text, translate=False)
    right = row.row()
    right.alignment = 'RIGHT'
    right.label(text=status, icon_value=sign(icon), translate=False)


def do(layout, key, what, **options):
    ui.button(layout, key, 'm3ds.do', what=what, **options)


def details(layout, context, m, n, text, fold='details'):
    """The technical words, folded away. fold: 'details' for a card's, 'error_details' for an error's, so that opening one does
    not open the other"""
    row = layout.row()
    row.alignment = 'LEFT'
    shown = m.open == fold
    op = row.operator(
        'm3ds.card', text=t('details'), icon='TRIA_DOWN' if shown else 'TRIA_RIGHT', emboss=False, translate=False
    )
    op.n, op.open = n, fold
    if shown:
        ui.paragraph(layout, context, text[-1200:], inset=20)


def people_row(layout, m, words):
    """One button per person"""
    row = layout.row(align=True)
    row.scale_y = ui.BIG
    for i, p in enumerate(m.people):
        row.operator(
            'm3ds.ask', text=words(i, p), icon='RADIOBUT_ON' if i == m.asked else 'RADIOBUT_OFF', translate=False
        ).n = i
