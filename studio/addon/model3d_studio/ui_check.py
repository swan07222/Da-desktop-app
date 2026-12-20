"""ui.py's step 2, Prepare, and the check: its result, the problem cards, Help and the progress of a check."""

from __future__ import annotations

from . import cards, flow, look, model, texts, upload
from .icons import sign
from .texts import pick, t
from . import ui


def prepare(layout, context, m):
    wm = context.window_manager
    unnamed = [i for i, p in enumerate(m.people) if not p.name]
    ui.heading(layout, t('prepare'))
    from . import desk

    box = layout.box()
    for key, state in m.ready.items():  # what is wrong; all of them in Advanced tools
        if state == 'good' and not wm.m3ds_id_advanced:
            continue
        ui.status_row(box, t(key), t({'good': 'ok', 'warn': 'look', 'bad': 'missing'}[state]), state)
    if m.people:
        good = m.all_named()
        ui.status_row(
            box,
            t('names'),
            t('ok') if good else t('to_answer', n=len(unnamed)) if unnamed else t('look'),
            'good' if good else 'warn',
        )
    for key in m.lacks:
        ui.paragraph(layout, context, t(key, **({'a': m.length[0], 'b': m.length[1]} if key == 'other_length' else {})))
    unknown = m.unknown_people
    for found in unknown:  # what a person needs and what was found, not only that the tool cannot read it
        ui.paragraph(
            layout,
            context,
            t('unknown_person', name=found['name'], n=found['found'], missing=desk.part_words(found['missing'])),
        )
    if unknown or any(key in m.lacks for key in ('kept', 'no_people')):
        ui.do(
            layout, 'help_for_coordinator', 'help_file_blend', icon='HELP'
        )  # one action when the tool cannot go on by itself
        if m.helped:
            ui.paragraph(layout, context, t('help_made', file=m.helped))
            ui.do(layout, 'show_folder', 'help_folder')
    if m.people:
        layout.separator()
        ui.heading(layout, t('who'))
        if len(m.people) > 1:
            ui.paragraph(layout, context, t('person_n', n=m.asked + 1, of=len(m.people)))
            ui.people_row(layout, m, lambda i, p: str(i + 1))
        ui.paragraph(layout, context, t('describe'))
        row = layout.row()
        row.scale_y = ui.BIG
        row.prop(wm, 'm3ds_who', text='', icon='HAND' if ui.coach_target() == 'name' else 'NONE', translate=False)
    desk.identify(layout, context)
    ui.button(layout, 'play_video', 'm3ds.play', icon='PLAY')
    if not ui._coaching():  # the first practice shows only what it needs. Side by side is in the top bar
        ui.people_tools(layout, context, m)
        checks = ui.folded(
            layout, wm, 'm3ds_id_advanced', t('adv')
        )  # the shot checks: camera, floor, people, the original rigs
        if checks is not None:
            desk.inventory(checks, context)
    layout.separator()
    if m.same_names():
        ui.blocked(layout, 'names_same')
    elif not unnamed:
        ui.do(layout, 'start_work' if m.people else 'open_work', 'begin_work', main=True)
    elif m.people[m.asked].name:
        ui.button(layout, 'next_person', 'm3ds.ask', main=True, n=next((i for i in unnamed if i > m.asked), unnamed[0]))
    else:
        ui.blocked(layout, 'name_first')


_seen = {}


def _cached(name, key, make):
    """What is read from the disk for a screen is read once per change, not once per redraw (a job's state file is read afresh each time)"""
    if _seen.get(name, (object(), None))[0] != key:
        try:
            value = make()
        except OSError:
            value = None
        _seen[name] = (key, value)
    return _seen[name][1]


def _history_line(m):
    """'Your checks: 2 -> 4 -> 4.5 (+0.5)': the scores of this shot's checks so far, from two on"""
    job = flow.job
    if not (job and m.result):
        return ''
    from . import checks

    scores = (
        _cached(
            'history', (str(job.folder), m.result.get('started'), m.result.get('score')), lambda: checks.history(job)
        )
        or []
    )
    if len(scores) < 2:
        return ''
    line = ' → '.join(f'{s:g}' for s in scores)
    return t('history', list=line + (f'  ({scores[-1] - scores[-2]:+g})' if scores[-1] != scores[-2] else ''))


def trouble_box(layout, context, m):
    """Why the last thing did not work: what happened and what to do (the words of the message), then one way out, a help file for the
    coordinator; when the USB copy failed, the "Try again" button of Finish is the way out. For the strip's panel to draw in place of its own box"""
    box = layout.box()
    ui.heading(box, t('trouble'), sign('bad'))
    ui.paragraph(box, context, pick(m.trouble['text']), inset=20)
    if not m.hand_failed and not m.help:
        ui.paragraph(box, context, t('trouble_help'), inset=20)
        ui.do(box, 'fix_help_file', 'help')
    if m.trouble['details']:
        ui.details(box, context, m, m.card, m.trouble['details'], 'error_details')


def hand_in_buttons(layout, context, m, package, main):
    """usb_buttons, saying "Try again" when the last copy of this shot did not work"""
    if m.hand_failed not in (package, '*') or not m.drives or flow.handing() is not None:
        return ui.usb_buttons(layout, context, m, package=package, main=main)
    for i, d in enumerate(m.drives):
        ui.button(
            layout,
            None,
            'm3ds.hand_in',
            main=main and i == 0,
            icon='DISK_DRIVE',
            text=t('usb_retry', drive=d['name']),
            root=d['root'],
            package=package,
        )


def passed_block(layout, context, m, result):
    """The check passed and the ZIP is made: what it is, then the one thing to do next"""
    if m.practice:
        ui.heading(layout, t('practice_done'), sign('good'))
        ui.paragraph(layout, context, t('practice_next'))
        ui.button(layout, 'choose_real', 'm3ds.step', main=True, n=1)
        return
    job = flow.job
    ui.heading(layout, t('zip_ready'), sign('good'))
    score = result.get('score')
    line = t(
        'zip_line',
        zip=result.get('zip') or (job.package + '.zip' if job else ''),
        size=f"{result.get('zip_bytes', 0) / 1e6:.1f}",
    )
    ui.paragraph(
        layout,
        context,
        line + (f"  ·  {t('score_of', n=f'{score:g}')}" if isinstance(score, (int, float)) else ''),
        inset=12,
    )
    if not job:
        return
    record = _cached(
        'handed',
        (str(job.folder), m.handed, len(m.uploads), m.stale, result.get('started')),
        lambda: upload.handed_record(flow.bundle, job, soon=True),
    )
    if m.handed:
        ui.paragraph(layout, context, m.handed)
        ui.paragraph(layout, context, t('handed_about'))
    elif record:
        ui.heading(
            layout,
            t('handed_to', drive=record['to'], time=record['at'])
            if record['to']
            else t('handed_by_hand', time=record['at']),
            sign('good'),
        )
    else:
        ui.paragraph(layout, context, t('zip_where'))
    done = bool(m.handed or record)
    if done:
        ui.button(layout, 'next_shot', 'm3ds.step', main=True, n=1)
    hand_in_buttons(layout, context, m, job.package, main=not done)
    ui.do(layout, 'show_folder', 'folder', icon='FILE_FOLDER')


def finish_details(layout, context, m, result):
    """The checker's own words about this check and the version of the work that was checked, folded away"""
    from . import storage

    shown = m.open == 'zipdetails'
    row = layout.row()
    row.alignment = 'LEFT'
    op = row.operator(
        'm3ds.card', text=t('details'), icon='TRIA_DOWN' if shown else 'TRIA_RIGHT', emboss=False, translate=False
    )
    op.n, op.open = m.card, 'zipdetails'
    if shown:
        text = f"{flow.job.package} · {result.get('outcome')} · {storage.revision(m.checked_stamp)}"
        ui.paragraph(layout, context, text, inset=20)


def check(layout, context, m):
    from . import ui_work

    ui.notes_box(layout, context, next((s for s in m.shots if flow.job and s.name == flow.job.package), None))
    if m.quick:
        if m.step == 4:
            ui.heading(layout, t('finish_title'))
            ui.paragraph(layout, context, t('quick_about'))
            if m.to_fix:
                ui.do(layout, 'to_problems', 'issues', text=t('to_problems', n=len(m.to_fix)), main=True)
            ui_work.check_button(layout, m, main=not m.to_fix)
            return
        return ui_work.quick(layout, context, m, card_list, ui.status_row, sign)
    ui_work.said(layout, context)
    n, result = len(m.to_fix), m.result or {}
    outcome, old = result.get('outcome'), flow.changed()
    if flow.job and outcome:
        v = sum(1 for x in m.local.get('bookmarks', []) if not x.get('done') and x.get('kind') != 'intent')
        if v:
            ui.paragraph(layout, context, t('flags_open', n=v), inset=12)
    if m.cancelled:
        ui.paragraph(layout, context, t('was_cancelled'))
    if not outcome:
        ui.heading(layout, t('not_checked'))
        ui.paragraph(layout, context, t('not_checked_about'))
        ui_work.check_button(layout, m)
        return
    if old:
        ui.paragraph(layout, context, t('stale'))
    if outcome == 'unfinished':
        ui.heading(layout, t('unfinished'), sign('bad'))
        ui.paragraph(layout, context, pick([result['zh'], result['en']]) if result.get('zh') else t('left_out'))
        more = result.get('details') or '  '.join(result.get('left_out') or [])
        if more:
            ui.details(layout, context, m, m.card, more, 'error_details')
    elif outcome == 'passed' and not old:
        passed_block(layout, context, m, result)
    if old or outcome == 'unfinished':
        ui.do(layout, 'check_again', 'check', main=True)
    if n or outcome != 'unfinished':
        ui.heading(
            layout,
            t('count_0') if not n else t('count_1') if n == 1 else t('count_n', n=n),
            sign('bad' if n else 'good'),
        )
    card_list(layout, context, m)
    points, total = cards.score(m.report or {})
    if total is not None:
        box = layout.box()
        ui.heading(box, t('score', n=f'{total:g}'))
        history = _history_line(m)
        if history:
            ui.paragraph(box, context, history, inset=20)
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, align=False)
        for part, got in points:
            if got is not None:
                ui.status_row(grid, t(part), f'{got:g}', 'good' if got >= 5 else 'warn' if got >= 4 else 'bad')
        ui.paragraph(box, context, t('score_legend'), inset=20)
    if outcome == 'passed':
        ui.paragraph(layout, context, t('no_proof'))
    if flow.job:
        marks(layout, context, m)
    if not (old or outcome == 'unfinished'):
        ui.do(layout, 'check_again', 'check')
    if outcome == 'problems':
        ui.paragraph(layout, context, t('zip_blocked'))  # a plain line, not a button: it has nothing to press
    if flow.job and outcome != 'unfinished' and not m.practice:
        finish_details(layout, context, m, result)


def marks(layout, context, m):
    """The tasker's own notes on frames, and looking at every pose again: one fold, closed until opened"""
    from . import desk

    n = sum(1 for x in m.local.get('bookmarks', []) if not x.get('done'))
    box = ui.folded(layout, context.window_manager, 'm3ds_marks', t('marks_fold', n=n) if n else t('marks_fold_0'))
    if box is None:
        return
    desk.bookmarks(box)
    desk.op(box, 'revisit', 'revisit')


def related(cards_):
    """{i of a must-fix card: [j of warnings about the same person with the same fix]}: shown inside it, never left out"""
    found = {}
    for j, c in enumerate(cards_):
        if c.level != 'warn' or not c.fix or not c.who:
            continue
        i = next(
            (
                i
                for i, f in enumerate(cards_)
                if f.level == 'fail'
                and f.who == c.who
                and f.fix == c.fix
                and f.part == c.part
                and set(f.frames).intersection(c.frames)
            ),
            None,
        )
        if i is not None:
            found.setdefault(i, []).append(j)
    return found


def coordinator_text(m, card, also=()):
    """One problem in words for the coordinator, in both languages, with the tool's own words: pasted into a message, nothing is typed by hand"""
    v = flow.bundle.version
    lines = [f"Ybtianke Studio {v.get('tool', '')} / checker {v.get('qc', '')}"]
    if flow.job:
        lines.append(f'Shot: {flow.job.package}')
    lines += [f'Problem: {card.id}', f'EN: {card.title[1]} - {card.text[1]}', f'ZH: {card.title[0]} - {card.text[0]}']
    if card.who:
        lines.append(f"Person: {m.names().get(card.who) or card.who}")
    if card.frames:
        lines.append(f'Frames: {cards.frames_text(card.frames)}')
    lines += [f'Checker: {c.id}: {c.message}' for c in (card, *also)]
    return '\n'.join(lines)


def card_list(layout, context, m):
    """The problems in three groups: to fix (everything that stops the ZIP is here), to look at yourself, and what the work did not cause
    (closed: one line, until it is opened). One card is open; the arrows go through the groups that are shown"""
    from . import review_tools

    review_tools.draw_timeline(layout, context, m)
    inside = related(m.cards)
    folded = {j for js in inside.values() for j in js}
    if m.card in folded:
        m.card = next(i for i, js in inside.items() if m.card in js)
    part = {s: [i for i, c in enumerate(m.cards) if i not in folded and cards.section(c) == s] for s in cards.SECTIONS}
    opened = bool(m.show_others) or (not m.quick and (m.result or {}).get('outcome') == 'unfinished')
    visible = part['fix'] + part['look'] + (part['other'] if opened else [])
    if visible and m.card not in visible:
        m.card = visible[0]
    if len(visible) > 1:
        at = visible.index(m.card)
        row = layout.row(align=True)
        row.scale_y = ui.BIG
        row.operator('m3ds.card', text='', icon='TRIA_LEFT').n = visible[at - 1]
        row.label(text=t('finding_n', n=at + 1, of=len(visible)), translate=False)
        row.operator('m3ds.card', text='', icon='TRIA_RIGHT').n = visible[(at + 1) % len(visible)]
    for name in cards.SECTIONS:
        shown = part[name]
        if not shown:
            continue
        if name == 'look':
            layout.label(text=t('group_look', n=len(shown)), icon='HIDE_OFF', translate=False)
        elif name == 'other':
            row = layout.row()
            row.alignment = 'LEFT'
            row.operator(
                'm3ds.card',
                text=t('group_other', n=len(shown)),
                icon='TRIA_DOWN' if opened else 'TRIA_RIGHT',
                emboss=False,
                translate=False,
            ).open = 'others'
            if not opened:
                continue
            ui.paragraph(layout, context, t('group_other_about'), inset=20)
        for i in shown:
            if i == m.card:
                draw_card(layout, context, m, i, m.cards[i])
            else:
                card = m.cards[i]
                row = layout.row()
                row.scale_y = ui.BIG
                look = cards.section(card) == 'look'
                row.operator(
                    'm3ds.card',
                    text=pick(card.title),
                    translate=False,
                    **(
                        {'icon': 'HIDE_OFF'}
                        if look
                        else {'icon_value': sign('bad' if card.level == 'fail' else 'warn')}
                    ),
                ).n = i


LABEL = {'you': 'improve', 'tool': 'by_tool', 'eyes': 'by_eye', 'video': 'from_video'}


def draw_card(layout, context, m, i, card):
    box = layout.box()
    must = card.level == 'fail' and card.group in ('you', 'tool')
    if cards.section(card) == 'look':
        box.label(text=pick(card.title), icon='HIDE_OFF', translate=False)
    else:
        ui.heading(box, pick(card.title), sign('bad' if card.level == 'fail' else 'warn'))
    ui.paragraph(box, context, pick(card.text), inset=20)
    cost = ((m.report or {}).get('dimensions') or {}).get(card.score_part) if card.score_part else None
    cost = (
        cost if cost and cost.get('score') is not None and cost['score'] < 5 else None
    )  # nothing is lost at 5: no cost to show
    note = t('must_fix' if must else LABEL[card.group]) + ('。' if texts.language == 'zh' else '. ')
    ui.paragraph(
        box, context, note + (t('costs', part=t(card.score_part), n=f"{cost['score']:g}") if cost else ''), inset=20
    )
    # floating, clipping and a person out of place have a fix of one click: it is the blue button even on a warning
    first = (
        (must or card.fix in ('feet_on_floor', 'object_down', 'clip', 'place'))
        and not flow.changed()
        and ui.coach_target() != 'show_me'
    )
    if card.fix in ('name_people', 'prepare'):
        ui.button(box, 'fix_' + card.fix, 'm3ds.step', main=first, n=2)
    elif card.fix == 'check_again':
        ui.do(box, 'fix_check_again', 'check', main=first)
    elif card.fix == 'help_file':
        ui.do(box, 'fix_help_file', 'help', main=first)
    elif card.fix:
        ui.button(box, 'fix_' + card.fix, 'm3ds.work', main=first, what='fix', arg=card.fix)
    also = [m.cards[j] for j in related(m.cards).get(i, [])]
    if also:
        box.label(text=t('related_notes', n=len(also)), icon='INFO', translate=False)
    row = box.row()
    if card.frame is not None:  # one button: Show me, or the whole picture again once zoomed in
        if model.now.zoomed and ui.coach_target() != 'show_me':
            ui.button(row, 'whole_picture', 'm3ds.whole')
        else:
            ui.button(row, 'show_me', 'm3ds.show')
    ui.button(row, 'how_to', 'm3ds.card', n=i, open='how')
    if m.open == 'how':
        if card.why != card.text:
            ui.paragraph(box, context, pick(card.why), inset=20)
        for k, step in enumerate(card.do, 1):
            ui.paragraph(box, context, f'{k}. {pick(step)}', inset=20)
        if card.level == 'fail':
            ui.paragraph(box, context, t('cant_fix_about'), inset=20)
            ui.do(box, 'cant_fix', 'help')
    ui.details(box, context, m, i, '\n'.join(f'{c.id}: {c.message}' for c in (card, *also)))
    if m.open == 'details':
        copied = m.copied_card == card.id
        op = box.operator(
            'm3ds.card',
            text=t('copied_for_coordinator' if copied else 'copy_for_coordinator'),
            icon='CHECKMARK' if copied else 'COPYDOWN',
            translate=False,
        )
        op.n, op.open = i, 'copy'


def restart_box(layout, context, m):
    """After an update is installed: the code running is not the code on the disk any more, so the one thing left is to start again"""
    box = layout.box()
    ui.heading(box, t('restart', version=m.restart), sign('good'))
    ui.paragraph(box, context, t('restart_about'), inset=20)
    ui.do(box, 'restart_now', 'restart_now', main=True)


def help_page(layout, context, m):
    """Help: the guide, the practice again, a help file for the coordinator, offline updates, the versions"""
    wm = context.window_manager
    ui.heading(layout, t('help'))
    if m.restart:
        return restart_box(layout, context, m)
    row = layout.row(align=True)
    row.scale_y = ui.BIG
    row.operator('m3ds.do', text=t('open_guide'), icon='HELP', translate=False).what = 'guide'
    if m.preview:
        ui.do(layout, 'back', 'close_help', main=True)
        return
    row.operator('m3ds.do', text=t('practice_again'), icon='PLAY', translate=False).what = 'practise'
    # a help file for the coordinator: the one thing to do when stuck. What goes in it is folded inside
    box = layout.box()
    ui.heading(box, t('help_file'))
    ui.paragraph(box, context, t('help_file_about'), inset=20)
    ui.do(box, 'make_help_file', 'help_file')
    if m.helped:
        ui.paragraph(box, context, t('help_made', file=m.helped), inset=20)
        ui.do(box, 'show_folder', 'help_folder')
    inside = ui.folded(box, wm, 'm3ds_fold_helpfile', t('help_inside'))
    if inside is not None:
        if flow.job:
            inside.prop(wm, 'm3ds_help_video', text=t('help_video'), translate=False)
            inside.prop(wm, 'm3ds_help_blend', text=t('help_blend'), translate=False)
        for item in m.help_contents:
            ui.paragraph(inside, context, item, inset=20)
    # Settings: text size and language, set once
    box = ui.folded(layout, wm, 'm3ds_fold_settings', t('settings'))
    if box is not None:
        box.label(text=t('qc_keys'), translate=False)
        row = box.row(align=True)
        for mode, label in [('off', t('qc_off')), ('arrows', 'Alt Shift ← →'), ('letters', 'Alt Shift J K')]:
            item = row.operator(
                'm3ds.desk', text=label, depress=flow.settings().get('issue_keys', 'off') == mode, translate=False
            )
            item.action, item.arg = 'shortcuts', mode
        box.label(text=t('text_size'), icon='SMALL_CAPS', translate=False)
        row = box.row(align=True)
        for n in look.SIZES:
            row.operator('m3ds.size', text=f'{n}%', depress=round(look.SIZE * 100) == n, translate=False).n = n
        box.label(text=t('language'), icon='WORLD', translate=False)
        row = box.row(align=True)
        for code, name in texts.LANGUAGES.items():
            row.operator('m3ds.language', text=name, depress=code == texts.language, translate=False).code = code
    # Updates: folded, unless one is waiting to be installed
    new = next((u for u in m.updates if u['new']), None)
    if new:
        box = layout.box()
        ui.heading(box, t('updates'))
    else:
        box = ui.folded(layout, wm, 'm3ds_fold_updates', t('updates'))
    if box is not None:
        if new:
            ui.paragraph(box, context, t('update_ready', version=new['version']), inset=20)
            ui.do(box, 'install_update', 'install_update', main=True)
        else:
            ui.paragraph(box, context, t('no_update'), inset=20)
        for u in m.updates:
            if u['text']:
                ui.paragraph(box, context, f"{u['name']}: {pick(u['text'])}", inset=20)
        if m.previous:
            ui.do(box, 'go_back_to', 'go_back', text=t('go_back_to', version=m.previous))
        ui.do(box, 'look_again', 'look_updates')
    # About: versions, keys, why inputs are locked, Full Blender, and the timing tool for the team
    box = ui.folded(layout, wm, 'm3ds_fold_about', t('about_fold'))
    if box is not None:
        v = flow.bundle.version
        ui.paragraph(
            box,
            context,
            t('versions', tool=v.get('tool'), qc=v.get('qc'), blender=v.get('blender'), ffmpeg=v.get('ffmpeg')),
            inset=20,
        )
        ui.paragraph(box, context, t('keys_about'), inset=20)
        ui.paragraph(box, context, t('locked_inputs'), inset=20)
        box.separator()
        ui.paragraph(box, context, t('advanced_about'), inset=20)
        ui.do(box, 'advanced', 'advanced')
        from . import desk

        desk.effort_panel(box)


def checking(layout, context, m):
    p = m.progress
    ui.heading(
        layout,
        t(
            {
                'help': 'making_help',
                'update': 'updating',
                'start': 'starting',
                'list': 'listing',
                'open': 'opening',
                'quick': 'quick_running',
                'fix': 'fixing',
                'frame': 'reading_still',
                'import': 'reading_model',
                'look': 'getting_poses',
            }.get(p['kind'], 'checking')
        ),
    )
    box = layout.box()
    if p['stage']:
        name = t('stage_' + p['stage'], **({'a': p['done'], 'b': p['total']} if p['stage'] == 'render' else {}))
        ui.paragraph(box, context, t('stage', n=p['n'], of=p['of'], name=name), inset=20)
        row = box.row()
        row.scale_y = 1.2
        row.progress(factor=p['done'] / p['total'] if p.get('total') else 0, text='')
    else:
        ui.paragraph(box, context, t('starting_about'), inset=20)
    box.label(text=t('time_passed', time=f"{p['seconds'] // 60}:{p['seconds'] % 60:02d}"), translate=False)
    if p['stage'] == 'render' and p.get('eta'):
        eta = int(p['eta'])
        layout.label(text=t('eta_seconds', n=eta) if eta < 90 else t('eta_minutes', n=round(eta / 60)), translate=False)
    if p['kind'] in ('open', 'check', 'quick', 'fix', 'import', 'frame', 'look'):
        ui.paragraph(layout, context, t('cancel_safe'))
        if flow.cancelling():
            ui.blocked(layout, 'cancelling')
        else:
            ui.do(layout, 'cancel', 'cancel', icon='X')
