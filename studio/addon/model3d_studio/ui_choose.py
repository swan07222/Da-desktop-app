"""ui.py's step 1, Choose: the list of shots, the shot chosen, its notes and hand-in buttons."""

from __future__ import annotations

import bpy

from . import flow, look, model, texts
from .icons import sign
from .texts import pick, t
from . import ui


def choose(layout, context, m):
    if m.unfit:
        ui.heading(layout, t('unfit'), sign('bad'))
        for bad in m.unfit:
            box = layout.box()
            ui.paragraph(box, context, pick(bad['text']), inset=20)
            ui.paragraph(box, context, pick(bad['do']), inset=20)
        ui.details(layout, context, m, m.card, '  '.join(b['details'] for b in m.unfit), 'error_details')
        ui.do(layout, 'look_again', 'look_again', main=True)
        ui.do(layout, 'make_help_file', 'help_file')  # what the coordinator needs to see why
        if m.helped:
            ui.paragraph(layout, context, t('help_made', file=m.helped))
        return
    from . import desk

    coached = bool(flow.settings().get('coached'))
    if m.first or (not coached and not m.practice and all(s.status in ('new', 'broken') for s in m.shots)):
        about_studio(layout, context)
    if m.first:
        box = layout.box()
        ui.heading(box, t('first_time'))
        ui.paragraph(box, context, t('first_about'), inset=20)
        ui.do(box, 'practice', 'practise', main=True)
        ui.do(box, 'skip', 'skip_practice')
    ready_box(layout, context, m)
    desk.choose(layout, context, m)  # Continue and a returned version
    ui.heading(layout, t('choose'))
    default_shot(m)
    sent_at = handed_in(m)
    if m.cut:
        ui.paragraph(layout, context, t('cut') + ', '.join(m.cut))
    for bad in m.zips:
        box = layout.box()
        ui.heading(box, t('zip_bad'), sign('bad'))
        ui.paragraph(box, context, f"{bad['name']}: {pick(bad['text'])}", inset=20)
    if not m.shots:
        ui.paragraph(layout, context, t('no_jobs'))
        ui.do(layout, 'look_again', 'look_again', main=not m.first)
    else:
        shot_rows(layout, m, sent_at)
        shot = m.current
        if shot is not None and desk.matches(shot):
            shot_detail(layout, context, m, shot, sent_at.get(m.shot))
        ui.do(layout, 'look_again', 'look_again')
    uploads_box(layout, context, m)  # handing in is the last step of the job: on screen, not under More
    choose_more(layout, context, m, sent_at)
    if not m.first and not coached:  # once it was done, the practice is in Help
        layout.separator()
        ui.do(layout, 'practice', 'practise')
        ui.paragraph(layout, context, t('practice_about'))


def choose_more(layout, context, m, sent_at):
    """Choose's More, folded until opened: the progress line, the search with its filters, read-only view, the hand-in by USB
    and the list of passed shots. Its title says how many ZIPs wait to be handed in"""
    from . import desk

    if not (m.shots or m.uploads or m.handed):
        return
    box = ui.folded(layout, context.window_manager, 'm3ds_more', t('more_fold'))
    if box is None:
        return
    if m.shots:
        ready = sum(1 for s in m.shots if s.status == 'ready') - len(sent_at)
        ui.paragraph(
            box,
            context,
            t('progress', n=len(m.shots), sent=len(sent_at), ready=ready, left=len(m.shots) - len(sent_at) - ready),
            inset=20,
        )
    desk.search(box, context, m)
    shot = m.current
    if shot is not None and desk.matches(shot):
        desk.read_only_button(box, shot)
    desk.export_list(box, m)


def about_studio(layout, context):
    """What the tool is for, in a line and four pictures: Open, Fix, Check, Hand in"""
    ui.paragraph(layout, context, t('purpose'))
    grid = layout.grid_flow(
        row_major=True, columns=4 if context.region.width >= look.px(400) else 2, even_columns=True, align=True
    )
    for icon, key in (
        ('FILE_FOLDER', 'strip_open'),
        ('TOOL_SETTINGS', 'strip_fix'),
        ('CHECKMARK', 'strip_check'),
        ('EXPORT', 'strip_send'),
    ):
        grid.label(text=t(key), icon=icon, translate=False)


def ready_box(layout, context, m):
    """After a practice that passed: you are ready, and what is different with a real shot"""
    if m.practice and (m.result or {}).get('outcome') == 'passed':
        box = layout.box()
        ui.heading(box, t('practice_ready_title'), sign('good'))
        ui.paragraph(box, context, t('practice_ready_about'), inset=20)


def handed_in(m):
    """{index: time} of the passed shots whose ZIP was handed in (a job's state is read from the disk, so once per screen)"""
    found = {}
    for i, s in enumerate(m.shots):
        when = (
            m.upload_state.get(s.job.package) if s.job and s.status == 'ready' else None
        )  # read with the list (flow.refresh)
        if when:
            found[i] = when
    return found


def default_shot(m):
    """Until the person has chosen one, the shot to work on is selected: the one worked on last, else the first of the list in order"""
    from . import desk

    if m.picked or m.listed is m.shots or not m.shots:
        return
    m.listed = m.shots
    last = desk.continuing(m)
    shown = [i for i in desk.order(m.shots) if desk.matches(m.shots[i])]
    m.shot = next((i for i, s in enumerate(m.shots) if s is last), shown[0] if shown else m.shot)


def shot_rows(layout, m, sent_at):
    """The shots in the order to work on them (problems, working, new, ready); handed-in shots fold into one group when there are two or more"""
    from . import desk

    shown = [i for i in desk.order(m.shots) if desk.matches(m.shots[i])]
    folded = [i for i in shown if i in sent_at] if len(sent_at) >= 2 else []
    col = layout.column()

    def row(i):
        shot = m.shots[i]
        line = col.row(align=True)
        line.scale_y = ui.BIG
        words = [shot.name, t('uploaded') if i in sent_at else t(shot.status)] + ([t('fix')] if shot.fix else [])
        line.operator(
            'm3ds.shot', text='   '.join(words), icon_value=sign(ui.STATUS_SIGN[shot.status]), translate=False
        ).n = i
        line.label(text='', icon='TRIA_LEFT' if i == m.shot else 'BLANK1')

    for i in shown:
        if i not in folded or i == m.shot:
            row(i)
    if folded:
        open_group = m.drawer == 'handed_shots'
        item = col.operator(
            'm3ds.desk',
            text=t('handed_group', n=len(folded)),
            icon='TRIA_DOWN' if open_group else 'TRIA_RIGHT',
            emboss=False,
            translate=False,
        )
        item.action, item.arg = 'drawer', 'handed_shots'
        if open_group:
            for i in folded:
                if i != m.shot:
                    row(i)


def shot_detail(layout, context, m, shot, sent):
    """The chosen shot: where it came from, why it was sent back, the one button to open it, then its picture, score and the reviewer's notes"""
    from . import desk

    where = desk.source(shot)
    if where:
        ui.paragraph(layout, context, t('from_site' if where == 'site' else 'from_usb'))
    if shot.fix:
        ui.paragraph(layout, context, t('sent_back_about'))
    if shot.problem:
        ui.paragraph(layout, context, pick(shot.problem))
    else:
        word = (
            'open_problems'
            if shot.status == 'problems' or (shot.fix and shot.status == 'new')
            else 'open_working'
            if shot.status == 'working'
            else 'open'
        )
        # the blue Continue at the top is the same shot: one blue button for one thing to do
        ui.do(
            layout, 'open', 'open_at', main=not m.first and desk.continuing(m) is not shot, text=t(word, shot=shot.name)
        )
    desk.selected(layout, context, shot)
    last = ((shot.job.state.get('last') or {}) if shot.job else {}).get('score')
    if isinstance(last, (int, float)):
        ui.paragraph(layout, context, t('last_score', n=f'{last:g}'))
    if sent:
        col = layout.column(align=True)
        col.label(text=t('uploaded_at', time=sent), icon='CHECKMARK', translate=False)
        op = col.operator('m3ds.upload', text=t('not_uploaded'), translate=False)
        op.what, op.package = 'undo', shot.name
    notes_box(layout, context, shot)


def copying_line(layout):
    """While ZIPs are being copied to a USB stick: how far, in place of the buttons. True when it is drawn"""
    going = flow.handing()
    if going is None:
        return False
    done, total = going
    row = layout.row(align=True)
    row.scale_y = ui.MAIN
    row.enabled = False
    row.operator(
        'm3ds.hand_in',
        text=t('usb_copying', pct=int(100 * done / total) if total else 0),
        icon='DISK_DRIVE',
        translate=False,
    )
    return True


def usb_buttons(layout, context, m, package='', main=True):
    """One button per USB stick plugged in, or how to get one seen"""
    if copying_line(layout):
        return
    if not m.drives:
        ui.paragraph(layout, context, t('usb_none'), inset=20)
        ui.do(layout, 'look_again', 'look_again')
        return
    for i, d in enumerate(m.drives):
        key = 'usb_one' if package or len(m.uploads) == 1 else 'usb_all'
        ui.button(
            layout,
            None,
            'm3ds.hand_in',
            main=main and i == 0,
            icon='DISK_DRIVE',
            text=t(key, drive=d['name'], n=len(m.uploads)),
            root=d['root'],
            package=package,
        )


def uploads_box(layout, context, m):
    """Passed shots whose ZIP still has to be handed in: copied onto a USB stick for the team leader"""
    if not m.uploads and not m.handed and flow.handing() is None:
        return
    layout.separator()
    box = layout.box()
    if m.handed:
        ui.heading(box, m.handed, sign('good'))
        ui.paragraph(box, context, t('handed_about'), inset=20)
    if not m.uploads:
        copying_line(box)  # the last shot was marked as handed in, the copy still finishing
        return
    ui.heading(box, t('to_upload', n=len(m.uploads)), sign('good'))
    ui.paragraph(box, context, t('upload_about'), inset=20)
    usb_buttons(box, context, m)
    for item in m.uploads:  # one line a ZIP: its name, its folder, and done
        row = box.row(align=True)
        row.label(text=item['zip'].name, icon='FILE_ARCHIVE', translate=False)
        op = row.operator('m3ds.upload', text='', icon='FILE_FOLDER', translate=False)
        op.what, op.package = 'show', item['package']
        op = row.operator('m3ds.upload', text=t('upload_done'), icon='CHECKMARK', translate=False)
        op.what, op.package = 'done', item['package']


def notes_box(layout, context, shot):
    """What the reviewer asked for, when the shot was sent back"""
    if not (shot and shot.fix and (shot.notes[0] or shot.marks)):
        return
    box = layout.box()
    ui.heading(box, t('notes'), sign('warn'))
    for line in pick(shot.notes).splitlines():
        ui.paragraph(box, context, line, inset=20)
    if flow.job and shot.job and flow.job.folder == shot.job.folder and m_active():
        from . import desk

        desk.review_notes(box, context, shot)
        more = ui.folded(
            box, bpy.context.window_manager, 'm3ds_notes_more', t('more_fold')
        )  # open / done / ask for each note
        if more is not None:
            desk.review_status(more, context, shot)
    elif shot.marks:
        ui.do(box, 'marks', 'marks')


def m_active():
    return model.now.step > 1


def people_tools(layout, context, m):
    """Add or remove a person, folded away: it belongs to naming the people (the buttons are the same as the ones in Fix)"""
    from . import desk

    shown = m.drawer == 'add_person'
    zh, en = texts.TEXTS['id_add_remove']
    box = layout.box()
    desk.op(box, 'drawer', zh, en, 'add_person', icon='TRIA_DOWN' if shown else 'TRIA_RIGHT')
    if not shown:
        return
    ui.paragraph(box, context, t('id_add_about'), inset=20)
    ui.button(box, None, 'm3ds.place', icon='ADD', text=t('id_add'), kind='person')
    if m.people:
        who = m.people[min(m.asked, len(m.people) - 1)].name or t('id_this_person')
        ui.paragraph(box, context, t('id_remove_about', who=who), inset=20)
        ui.button(box, None, 'm3ds.do', icon='REMOVE', text=t('id_remove', who=who), what='remove_here')


def remove_here():
    """Remove the person asked about, from Identify; the question goes on with the first person that is left"""
    m = model.now
    if m.peek or m.inspecting or m.progress is not None or m.preview or not m.people:
        return
    before = len(m.people)
    bpy.ops.m3ds.work(what='remove_person')  # the same press as in Fix: same guards, same Undo step
    if len(m.people) == before:
        return
    if m.people:
        flow.ask(0)
    else:
        bpy.context.window_manager.m3ds_who = ''
