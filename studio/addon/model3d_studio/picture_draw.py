"""picture.py's drawing: the view, the video beside it, the line of what to do now and the timeline."""

from __future__ import annotations

import time

import blf
import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d
import gpu

from . import look, model, pose_tools
from .texts import pick, t
from . import picture


# ---------- Drawing ----------


def _person_box(region, view, rig):
    """The person on the screen as a box (x0, y0, x1, y1), with room round it"""
    spots = []
    for name in picture.HANDLES:
        bone = rig.pose.bones.get(name) if rig else None
        p = location_3d_to_region_2d(region, view, rig.matrix_world @ bone.head) if bone else None
        if p is not None:
            spots.append(p)
    if not spots:
        return None
    pad = look.px(44)
    return (
        min(p.x for p in spots) - pad,
        min(p.y for p in spots) - pad,
        max(p.x for p in spots) + pad,
        max(p.y for p in spots) + pad,
    )


def _quiet_corner(region, view, text):
    """The hint stands bottom left, and moves to bottom right when the person is there; it stays while a handle is held"""
    if model.now.holding:
        return picture._corner
    box = _person_box(region, view, picture.person()[1])
    if box:
        w, h, edge = picture._width(text, 14) + look.px(20), look.px(14) + look.px(16), look.px(14)
        left, right = (edge, edge, edge + w, edge + h), (region.width - edge - w, edge, region.width - edge, edge + h)

        def hit(r):
            return r[0] < box[2] and box[0] < r[2] and r[1] < box[3] and box[1] < r[3]

        picture._corner = 'right' if hit(left) and not hit(right) else 'left'
    else:
        picture._corner = 'left'
    return picture._corner


def _draw_legend(region, side, rings, avoid=None):
    """The keys and (while handles are shown) what the colours of the circles mean; above the hint when the two would meet.
    avoid is (left, right, top) of the hint"""
    rows = [('ring_drag', 0), ('ring_chosen', 1), ('ring_bad', 2)] if rings else []
    rows += [
        (k, None)
        for k in (
            'key_frame',
            'key_pose',
            'key_problem',
            'key_loop',
            'key_video',
            'key_space',
            'key_slow',
            'key_undo',
            'key_light',
            'key_hide',
        )
    ]
    line, size, pad = look.px(19), 12, look.px(10)
    texts = [t(k) for k, _ in rows]
    title = t('keys_title')
    wide = max(picture._width(x, size) for x in texts + [title]) + look.px(26 if rings else 0) + pad * 2
    if (
        wide > region.width * 0.3
    ):  # a narrow view (Side by side): the card would cover the picture and the measurement; the keys are in Help
        return
    x = look.px(14) if side == 'left' else region.width - look.px(14) - wide
    y = look.px(14)
    if avoid and x < avoid[1] + look.px(8) and avoid[0] - look.px(8) < x + wide:
        y = avoid[2] + look.px(8)
    while len(rows) > 3 and y + pad * 2 + look.px(22) + line * len(rows) > region.height * 0.6:
        rows.pop()
        texts.pop()
    high = pad * 2 + look.px(22) + line * len(rows)
    rect = [(x, y), (x + wide, y), (x + wide, y + high), (x, y + high)]
    picture._fill(rect, (0.1, 0.105, 0.11, 0.93))
    picture._line(rect, (0.33, 0.36, 0.4, 1), look.px(1), closed=True)
    blf.size(0, look.px(13))
    blf.color(0, 1, 1, 1, 1)
    blf.position(0, x + pad, y + high - pad - look.px(13), 0)
    blf.draw(0, title)
    for i, (text, (_, sign)) in enumerate(zip(texts, rows)):
        base = y + high - pad - look.px(22) - line * (i + 1) + look.px(5)
        left = x + pad
        if sign is not None:
            cx, cy, r = x + pad + look.px(8), base + look.px(5), look.px(6)
            colour = (*look.RING, 1) if sign == 0 else (*look.ACCENT, 1) if sign == 1 else (*look.BAD, 1)
            picture._line(picture._circle(cx, cy, r, 20), colour, look.px(2), closed=True)
            if sign == 1:
                picture._fill(picture._circle(cx, cy, r * 0.35, 10), colour)
            elif sign == 2:
                picture._segments(
                    [
                        (cx - r * 0.45, cy - r * 0.45),
                        (cx + r * 0.45, cy + r * 0.45),
                        (cx - r * 0.45, cy + r * 0.45),
                        (cx + r * 0.45, cy - r * 0.45),
                    ],
                    colour,
                    look.px(1.5),
                )
            left += look.px(26)
        elif rings:
            left += look.px(26)
        blf.size(0, look.px(size))
        blf.color(0, 0.9, 0.92, 0.94, 1)
        blf.position(0, left, base, 0)
        blf.draw(0, text)


def _draw_corners(context, region, view, m, wm, hint_side, hint=None):
    """The frame and time in big letters, what is running, the keys card"""
    text, (px_, py_, pw, ph), _ = picture._top_right(region, context.scene)
    picture._text(px_, py_, text, 20, (1, 1, 1, 1), (0.1, 0.105, 0.11, 0.9))
    top = region.height - look.px(14)
    if picture.looping():
        words = t('looping_slow' if picture._loop['slow'] else 'looping', a=picture._loop['a'], b=picture._loop['b'])
        w = picture._width(words, 15) + look.px(20)
        picture._text((region.width - w) / 2, top - look.px(31), words, 15, (1, 1, 1, 1), (0.55, 0.16, 0.12, 0.95))
        w = picture._width(t('loop_stops'), 12) + look.px(20)
        picture._text(
            (region.width - w) / 2,
            top - look.px(31) - look.px(30),
            t('loop_stops'),
            12,
            (1, 1, 1, 1),
            (0.1, 0.105, 0.11, 0.9),
        )
    chip = t('light_on') if look.is_light() else t('heavy_scene', n=f'{picture._heavy:,}') if picture._heavy else ''
    if chip:
        picture._text(
            look.px(14), region.height - look.px(44) - look.px(40), chip, 12, (1, 0.93, 0.7, 1), (0.1, 0.105, 0.11, 0.9)
        )
    if picture.legend_on():
        _draw_legend(
            region, 'right' if hint_side == 'left' else 'left', picture._free_hands() and wm.m3ds_tab == 'people', hint
        )


def _draw_safe(frame):
    """For a card about the crop: the edge of the picture and the usual safe areas, as lines (what was cropped is not told by the check, so only these are drawn)"""
    (x0, y0), (x1, y1) = frame
    cx, cy, w, h = (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0
    for scale, key in ((1, 'safe_edge'), (0.9, 'safe_area'), (0.8, 'safe_title')):
        a, b, c, d = cx - w * scale / 2, cx + w * scale / 2, cy - h * scale / 2, cy + h * scale / 2
        picture._line(
            [(a, c), (b, c), (b, d), (a, d)],
            (1, 1, 1, 0.9 if scale == 1 else 0.6),
            look.px(2.5 if scale == 1 else 1.5),
            closed=True,
        )
        if scale == 0.9 or h * 0.05 >= look.px(24):
            picture._label(a + look.px(6), d - look.px(24), t(key), 11, (1, 1, 1, 1))


def _draw_marks(region, view, m):
    """For the open card: where a foot slides, where a person or the camera jumps, the safe areas of a crop card"""
    card = picture._open_card()
    if card is None:
        return
    if card.id in picture.CROP:
        frame = picture.camera_frame(region, view)
        if frame:
            _draw_safe(frame)
    mark = picture._marks if picture._marks and picture._marks['key'] == picture._card_key(card) else None
    if not mark or (card.id == 'camera_jump' and view.view_perspective == 'CAMERA'):
        return
    red = (*look.BAD, 1)
    for path in mark['paths']:
        spots = [location_3d_to_region_2d(region, view, p) for p in path]
        spots = [p for p in spots if p is not None]
        if len(spots) < 2:
            continue
        picture._line(spots, red, look.px(3))
        picture._tris(picture._sign('disc', spots[0].x, spots[0].y, look.px(5)), red)
        picture._tris(picture._sign('disc', spots[-1].x, spots[-1].y, look.px(5)), red)
        if mark['label'] and path is mark['paths'][-1]:
            picture._label(
                spots[-1].x + look.px(10),
                spots[-1].y + look.px(8),
                mark['label'],
                13,
                (1, 1, 1, 1),
                (0.45, 0.12, 0.1, 0.9),
            )


def _draw_view():
    context, m = bpy.context, model.now
    region, view = context.region, context.region_data
    gpu.state.blend_set('ALPHA')
    gap = picture._gap(context)
    if gap and gap[0] > 0.005:
        a, b = (location_3d_to_region_2d(region, view, p) for p in gap[1:])
        if a and b:
            x, red = max(a.x, b.x) + look.px(34), (*look.BAD, 1)
            for y in (a.y, b.y):
                picture._line([(x - look.px(14), y), (x + look.px(14), y)], red, look.px(3))
            picture._line([(x, a.y), (x, b.y)], red, look.px(3))
            picture._text(
                x + look.px(20),
                (a.y + b.y) / 2 - look.px(17),
                t('cm', n=f'{gap[0] * 100:.1f}'),
                18,
                (1, 1, 1, 1),
                (0.1, 0.105, 0.11, 0.85),
            )
    wm = context.window_manager
    if m.step >= 2 and m.progress is None:
        picture._draw_camera(region, view)
        picture._draw_tools(region, view, m, wm)
        _draw_marks(region, view, m)
    if m.flash:
        at = location_3d_to_region_2d(region, view, m.flash[0])
        age = time.monotonic() - m.flash[1]
        if at and age < 1.6:
            for k in (0, 0.5):
                grow = (age * 1.6 + k) % 1
                picture._line(
                    picture._circle(at.x, at.y, look.px(18 + 70 * grow)),
                    (1, 0.85, 0.2, 1 - grow),
                    look.px(4),
                    closed=True,
                )
    if look.is_side_by_side() and view.view_perspective == 'CAMERA':
        picture._text(
            look.px(14),
            region.height - look.px(44),
            f"{t('camera_side')} · {t('frame', n=context.scene.frame_current)}",
            15,
            (1, 1, 1, 1),
            (0.1, 0.105, 0.11, 0.85),
        )
    if picture._free_hands() and wm.m3ds_ghosts and wm.m3ds_tab == 'people' and not look.is_light():
        picture._draw_ghosts(region, view)
    if m.lines and m.step == 3:
        picture._draw_lines(region, view)
    side, spot = 'left', None
    if m.progress is None and (m.step == 2 and m.people or m.step == 3 and not m.issues or m.preview or m.compare):
        key = (
            'hint_compare'
            if m.compare
            else 'hint_preview'
            if m.preview
            else f'hint_place_{m.placing}'
            if m.placing
            else 'hint_lines'
            if m.lines
            else 'hint_thing'
            if m.step == 3 and wm.m3ds_tab == 'room' and m.thing in bpy.data.objects
            else f'hint_{wm.m3ds_tab}'
            if m.step == 3 and wm.m3ds_tab != 'people'
            else f'hint_{m.step}'
        )
        words = t(key)
        side = _quiet_corner(region, view, words)  # not where the person is
        wide = picture._width(words, 14) + look.px(20)
        x = look.px(14) if side == 'left' else region.width - look.px(14) - wide
        picture._text(x, look.px(14), words, 14, (0.94, 0.95, 0.955, 1), (0.1, 0.105, 0.11, 0.9))
        spot = x, x + wide, look.px(14) + look.px(14) + look.px(16)
    if picture._shown():
        _draw_corners(context, region, view, m, wm, side, spot)
    gpu.state.blend_set('NONE')


def _draw_video_side():
    """The name of each half, so that the tasker knows which is the video, and the frame both show"""
    context = bpy.context
    if not look.is_simple() or context.area.type != 'IMAGE_EDITOR':
        return
    gpu.state.blend_set('ALPHA')
    region = context.region
    picture._text(
        look.px(14),
        region.height - look.px(44),
        f"{t('video_side')} · {t('frame', n=context.scene.frame_current)}",
        15,
        (1, 1, 1, 1),
        (0.1, 0.105, 0.11, 0.85),
    )
    gpu.state.blend_set('NONE')


def _draw_now():
    """The line 'what to do now' at the top of the side strip, bigger than the rest; the panel leaves room for it"""
    from . import ui

    context = bpy.context
    if not look.is_simple() or look.areas().get('side') != context.area:
        return
    lines = ui.now_lines(context)
    if not lines:
        return
    region = context.region
    size = look.px(ui.NOW_SIZE)
    top = region.view2d.view_to_region(0, 0, clip=False)[1] - look.px(8)
    height = len(lines) * size * 1.45 + look.px(14)
    left, right = look.px(10), region.width - look.px(10)
    gpu.state.blend_set('ALPHA')
    picture._fill([(left, top - height), (right, top - height), (right, top), (left, top)], (0.13, 0.32, 0.55, 1))
    blf.size(0, size)
    blf.color(0, 1, 1, 1, 1)
    for i, line in enumerate(lines):
        blf.position(0, left + look.px(12), top - look.px(9) - size * (1.45 * i + 1.05), 0)
        blf.draw(0, line)
    gpu.state.blend_set('NONE')


def _other_frames(rig):
    """Frames with a pose of the other people (looked up once a second at most)"""
    now, key = time.monotonic(), rig.name if rig else ''
    if picture._others[2] != key or now - picture._others[0] > 1:
        found = set()
        for p in model.now.people:
            other = picture.rig_of(bpy.data.objects.get(p.object))
            if other is not None and other != rig:
                found.update(pose_tools.pose_frames(other))
        picture._others = (now, frozenset(found), key)
    return picture._others[1]


def _seconds(scene, region, at):
    """Ticks and numbers for the seconds, low in the strip, beside Blender's own frame numbers above"""
    fps = scene.render.fps / scene.render.fps_base
    if fps <= 0:
        return
    zero = at(scene.frame_start)
    per = at(scene.frame_start + fps) - zero
    if per < 1:
        return
    step = next((s for s in (1, 2, 5, 10, 15, 30, 60, 120, 300, 600) if per * s >= look.px(46)), 1200)
    ticks, words = [], []
    for s in range(0, int((scene.frame_end - scene.frame_start) / fps) + 1, step):
        x = zero + s * per
        if -look.px(40) <= x <= region.width:
            ticks += [(x, 0), (x, look.px(8))]
            words.append((x, t('sec_label', n=s)))
    picture._segments(ticks, (0.72, 0.77, 0.82, 0.8), look.px(1.5))
    blf.size(0, look.px(11))
    blf.color(0, 0.78, 0.82, 0.86, 0.9)
    for x, text in words:
        blf.position(0, x + look.px(3), look.px(18), 0)
        blf.draw(0, text)


def _draw_time():
    """Seconds; poses (the person asked about as diamonds, the others small and dim); problems by kind; notes; the open card as a band with its name"""
    from .ui import pose_frames

    context, m = bpy.context, model.now
    region, scene = context.region, context.scene
    if not look.is_simple() or m.step == 1:
        return
    gpu.state.blend_set('ALPHA')
    view = region.view2d

    def at(f):
        return view.view_to_region(f, 0, clip=False)[0]

    _seconds(scene, region, at)
    y, r = region.height * 0.4, look.px(8)
    mine = pose_frames()
    small, dim = look.px(5), []
    for f in _other_frames(picture.person()[1]) - mine:
        x = at(f)
        dim += [(x - small, y), (x, y - small), (x + small, y), (x - small, y), (x + small, y), (x, y + small)]
    picture._tris(dim, (0.62, 0.67, 0.72, 0.5))
    for f in mine:
        x = at(f)
        points = [(x - r, y), (x, y - r), (x + r, y), (x, y + r)]
        picture._fill(points, (0.9, 0.915, 0.925, 1))
        picture._line(points, (0.05, 0.055, 0.06, 1), look.px(1.5), closed=True)
    notes = [item['frame'] for item in m.local.get('bookmarks', []) if not item.get('done')]
    notes.extend(f for item in m.local.get('notes', {}).values() for f in item.get('range', []))
    for row, values, colour in [
        (0.69, notes, (1, 0.73, 0.28, 1)),
        (0.87, m.local.get('protected', []), (0.29, 0.93, 0.76, 1)),
    ]:
        h, half = row * region.height, look.px(2.5)
        picture._tris([p for f in set(values) for p in picture._rect(at(f) - 3, h - half, at(f) + 3, h + half)], colour)
    kinds = {}
    for c in m.cards:
        kinds.setdefault(picture.kind_of(c), set()).update(c.frames)
    for kind, values in kinds.items():
        shape, colour = picture.SIGNS[kind]
        picture._tris(
            [p for f in values for p in picture._sign(shape, at(f), region.height * 0.13, look.px(5))], colour
        )
    card = m.open_card if not m.preview and m.step >= 3 else None
    frames = m.preview.facts.get('frames', []) if m.preview else card.frames if card else []
    if m.progress is not None or not frames:
        return
    title = pick(card.title) if card else ''
    shape, colour = picture.SIGNS[picture.kind_of(card)] if card else picture.SIGNS['other']
    ly, last = region.height * 0.52, 0
    for a, b in picture.runs_of(frames):
        x0, x1 = (at(v) for v in (a - 0.5, b + 0.5))
        picture._fill([(x0, 0), (x1, 0), (x1, region.height), (x0, region.height)], (0.9, 0.42, 0.36, 0.28))
        for x in (x0, x1):
            picture._line([(x, 0), (x, region.height)], (*look.BAD, 1), look.px(2))
        picture._line([(x0, look.px(3)), (x1, look.px(3))], (*look.BAD, 1), look.px(5))
        lx = max(look.px(4), x0 + look.px(5))
        if (
            title and x1 > 0 and x0 < region.width and lx >= last
        ):  # the name of the problem, with its sign, at the start of each stretch
            box = look.px(12) + look.px(8)
            picture._fill(
                [(lx, ly), (lx + look.px(18), ly), (lx + look.px(18), ly + box), (lx, ly + box)],
                (0.07, 0.075, 0.08, 0.82),
            )
            picture._tris(picture._sign(shape, lx + look.px(9), ly + box / 2, look.px(5)), colour)
            last = lx + look.px(18) + picture._label(lx + look.px(18), ly, title, 12, (1, 1, 1, 1)) + look.px(8)
    gpu.state.blend_set('NONE')
