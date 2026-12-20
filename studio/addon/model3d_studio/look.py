"""Colours, text size and the simple window: steps bar, 3D view, side panel, buttons and timeline."""

from __future__ import annotations

import traceback

import bpy

SCALE = 1.2  # on top of Windows' own scale: text 14.4 px, one row 24 px, at 100%
EXTRA = 1  # only for tests: stands in for Windows' scale
SIZE = 1  # the tasker's text size: 1, 1.25 or 1.5 (Help page)
SIZES = (100, 125, 150)
TEXT = 12
BAR, SIDE, BOTTOM, BUTTONS = 58, 352, 92, 330  # px at 100%
GOOD, WARN, BAD = (0.349, 0.702, 0.467), (0.878, 0.659, 0.239), (1, 0.58, 0.533)
RING = (0.549, 0.769, 1)
ACCENT = (0.949, 0.839, 0.294)  # the desktop app's one yellow: the part in use, the camera
# The strips are Properties editors on their Tool page, the only page without Blender's own line at the top. That page shows the Tool panels
# of the 3D view, so Blender's own ones are put away in the simple window; each of ours knows its strip by its place (role).

_put_away = []
_size = None
_watch = False
_side = False  # the original video beside the camera view
_light = False  # Light mode: a lighter picture for a slow PC
_originals = {}  # (preferences struct, setting) -> (the struct, its value before Studio changed it); put back by restore_look()


def main_window():
    """Studio's own window: the first one that is not a child of another (a pop-up Blender opens comes later); None before there is one"""
    windows = bpy.context.window_manager.windows
    return next((w for w in windows if w.parent is None), windows[0] if len(windows) else None)


def change(owner, key, value):
    """Set a preference or theme value, keeping what it was the first time, so that restore_look() can put it back"""
    old = getattr(owner, key)
    try:
        hash(owner)  # Blender's structs: the same one, whatever Python object stands for it now
        name = owner, key
    except TypeError:
        name = id(owner), key
    _originals.setdefault(name, (owner, tuple(old) if hasattr(old, '__len__') and not isinstance(old, str) else old))
    setattr(owner, key, value)


def restore_look():
    """Blender's preferences and theme as they were before Studio started (on leaving, and when the add-on is taken out).
    Whether preferences are saved by themselves is left off: they hold nothing of Studio's then, but nothing has to be written either"""
    for (_, key), (owner, old) in reversed(list(_originals.items())):
        try:
            setattr(owner, key, old)
        except (AttributeError, TypeError, ValueError, ReferenceError):
            pass
    _originals.clear()


def set_look():
    """The tool's own colours and text size, for this run only"""
    prefs = bpy.context.preferences
    prefs.use_preferences_save = False  # nothing of this is kept in Blender's own preferences file
    view = prefs.view
    change(view, 'ui_scale', SCALE * EXTRA * SIZE)
    change(view, 'show_splash', False)
    change(view, 'use_save_prompt', False)  # flow.py saves by itself, also on leaving
    for key in ('show_developer_ui', 'show_area_handle', 'show_navigate_ui'):
        change(view, key, False)
    change(prefs.system, 'use_region_overlap', False)
    change(prefs.filepaths, 'use_scripts_auto_execute', False)
    theme, style = prefs.themes[0], prefs.ui_styles[0]
    for s in (style.panel_title, style.widget):
        change(s, 'points', TEXT)
    ui = theme.user_interface
    dark, panel, field, line, blue, text = (
        (29, 31, 33),
        (40, 43, 46),
        (62, 67, 72),
        (84, 90, 96),
        (40, 112, 190),
        (255, 255, 255),
    )  # white on dark: the dimmed words of a step not yet open stay readable
    for name in (
        'wcol_regular',
        'wcol_tool',
        'wcol_toolbar_item',
        'wcol_radio',
        'wcol_toggle',
        'wcol_option',
        'wcol_menu',
        'wcol_pulldown',
        'wcol_num',
        'wcol_numslider',
        'wcol_text',
        'wcol_box',
        'wcol_list_item',
        'wcol_tooltip',
        'wcol_menu_back',
        'wcol_menu_item',
        'wcol_progress',
    ):
        w = getattr(ui, name)
        change(w, 'roundness', 0.14)  # nearly square corners, like the desktop app
        change(w, 'show_shaded', False)
        _paint(w, text=text, text_sel=(255, 255, 255), outline=line, inner=field, inner_sel=blue)
    for w in (ui.wcol_radio, ui.wcol_toggle):  # chosen, but not the next thing to do
        _paint(w, inner_sel=(52, 73, 93), outline_sel=(140, 196, 255))
    _paint(ui.wcol_text, inner=dark, inner_sel=dark)
    _paint(ui.wcol_numslider, item=blue)
    _paint(ui.wcol_progress, item=blue)
    _paint(ui.wcol_box, inner=(56, 60, 64))
    _paint(ui.wcol_tooltip, inner=dark)
    _paint(ui.wcol_menu_back, inner=dark)
    _paint(
        ui,
        panel_back=panel,
        panel_sub_back=panel,
        panel_header=panel,
        panel_outline=panel,
        panel_text=text,
        panel_title=text,
    )
    for space in (theme.properties.space, theme.topbar.space, theme.statusbar.space):
        _paint(space, back=panel, header=(35, 37, 40), text=text, text_hi=(255, 255, 255))
    _paint(theme.dopesheet_editor.space, back=dark)


def set_size(percent):
    """Everything bigger or smaller; the window is built again at the new size on the next tick"""
    global SIZE
    SIZE = (percent if percent in SIZES else 100) / 100
    change(bpy.context.preferences.view, 'ui_scale', SCALE * EXTRA * SIZE)


def _paint(theme, **colours):
    """Theme colours, with or without transparency; a name this Blender does not have is skipped"""
    for key, rgb in colours.items():
        old = getattr(theme, key, None)
        if old is not None:
            change(theme, key, (*(c / 255 for c in rgb), 1)[: len(old)])


def px(n):
    return n * bpy.context.preferences.system.ui_scale / SCALE


def put_panels_away():
    if _put_away:
        return
    todo = [
        c
        for c in bpy.types.Panel.__subclasses__()
        if getattr(c, 'bl_space_type', '') == 'VIEW_3D'
        and getattr(c, 'bl_category', '') == 'Tool'
        and c.is_registered
        and not c.__module__.startswith('model3d_studio')
    ]
    # children first, as they need their parent; last to first, so that they come back in their old order
    for cls in sorted(reversed(todo), key=lambda c: not getattr(c, 'bl_parent_id', '')):
        bpy.utils.unregister_class(cls)
        _put_away.append(cls)


def bring_panels_back():
    while _put_away:
        bpy.utils.register_class(_put_away.pop())


def areas(window=None):
    """{'view', 'bar', 'side', 'buttons', 'time'} of the simple window"""
    window = window or main_window()
    found = {}
    if window is None:
        return found
    for a in window.screen.areas:
        name = role(window.screen, a)
        if name:
            found[name] = a
    return found


def role(screen, area):
    """Which strip of the simple window an area is, by its place"""
    if area.type == 'IMAGE_EDITOR':
        return 'video'
    if area.type in ('VIEW_3D', 'DOPESHEET_EDITOR'):
        return 'view' if area.type == 'VIEW_3D' else 'time'
    if area.type != 'PROPERTIES':
        return None
    heights = [a.y for a in screen.areas if a.type == 'PROPERTIES']
    return 'bar' if area.y == max(heights) else 'buttons' if area.y == min(heights) else 'side'


def _split(window, area, direction, factor):
    screen = window.screen
    old = {a.as_pointer() for a in screen.areas}
    with bpy.context.temp_override(window=window, screen=screen, area=area, region=area.regions[-1]):
        bpy.ops.screen.area_split(direction=direction, factor=min(0.95, max(0.05, factor)))
    return next(a for a in screen.areas if a.as_pointer() not in old)


def _strip(area):
    area.type = 'PROPERTIES'
    space = area.spaces.active
    for p in space.bl_rna.properties:
        if p.identifier.startswith('show_properties_') and p.identifier != 'show_properties_tool':
            setattr(space, p.identifier, False)
    space.context = 'TOOL'
    space.show_region_header = False


def _drawn(screen):
    """Wait until Blender has drawn the window and given every area its size"""
    yield 0.05
    while any(a.width < 2 or a.height < 2 for a in screen.areas):
        yield 0.05


def _build():
    """The window is cut in steps, because Blender works out the sizes only between two drawings"""
    window = main_window()
    screen = window.screen
    screen.show_statusbar = False
    keep = max((a for a in screen.areas if a.type == 'VIEW_3D'), key=lambda a: a.width * a.height, default=None)
    if keep is None:
        keep = max(screen.areas, key=lambda a: a.width * a.height)
        keep.type = 'VIEW_3D'
    for _ in range(12):
        others = [a for a in screen.areas if a != keep]
        if not others:
            break
        for a in others:
            with bpy.context.temp_override(window=window, screen=screen, area=a):
                try:
                    bpy.ops.screen.area_close()
                except RuntimeError:
                    pass
    yield from _drawn(screen)
    view = screen.areas[0]
    full = view.height
    # the new area is the upper or right one of the two, or the smaller: told apart by place on the next drawing
    _split(window, view, 'HORIZONTAL', 1 - px(BAR) / full)
    yield from _drawn(screen)
    top, rest = sorted(screen.areas, key=lambda a: -a.y)
    _strip(top)
    yield from _drawn(screen)
    _split(window, rest, 'HORIZONTAL', px(BOTTOM) / rest.height)
    yield from _drawn(screen)
    _, middle, bottom = sorted(screen.areas, key=lambda a: -a.y)
    _split(window, middle, 'VERTICAL', 1 - px(SIDE) / middle.width)
    _split(window, bottom, 'VERTICAL', px(BUTTONS) / bottom.width)
    yield from _drawn(screen)
    rows = sorted(screen.areas, key=lambda a: (-a.y, a.x))
    _strip(rows[2])
    _strip(rows[3])
    rows[1].type = 'VIEW_3D'
    _view(rows[1].spaces.active)
    rows[4].ui_type = 'TIMELINE'
    time = rows[4].spaces.active
    time.show_region_header = time.show_region_channels = time.show_region_ui = False
    for key in ('show_region_footer', 'show_seconds'):
        setattr(time, key, False)
    time.dopesheet.show_only_selected = False
    yield from _drawn(screen)
    for area in screen.areas:
        if area.type == 'PROPERTIES':
            tabs = next((r for r in area.regions if r.type == 'NAVIGATION_BAR'), None)
            if tabs and tabs.width > 1:
                with bpy.context.temp_override(window=window, screen=screen, area=area, region=tabs):
                    bpy.ops.screen.region_toggle(region_type='NAVIGATION_BAR')
    yield from _drawn(screen)
    if _side:
        yield from _beside(window, rows[1])
    show_all_frames()
    for area in screen.areas:
        area.tag_redraw()


def side_by_side(on):
    """The window is built again, with or without the video beside the camera view"""
    global _side, _size
    if _side != bool(on):
        _side, _size = bool(on), None


def is_side_by_side():
    return _side


def _beside(window, view):
    """Cut the view in two: the original video on the left, the camera view on the right, both on the same frame"""
    screen = window.screen
    _split(window, view, 'VERTICAL', 0.5)
    yield from _drawn(screen)
    left, right = sorted((a for a in screen.areas if a.type == 'VIEW_3D'), key=lambda a: a.x)
    left.type = 'IMAGE_EDITOR'
    space = left.spaces.active
    space.show_region_header = space.show_region_toolbar = space.show_region_ui = space.show_region_tool_header = False
    space.show_gizmo_navigate = False
    link_video()
    right.spaces.active.region_3d.view_perspective = 'CAMERA'
    yield from _drawn(screen)
    fit_both(window)


def link_video():
    """The video beside the camera view is the one behind the camera (it is loaded again after every save)"""
    window = main_window()
    camera = bpy.context.scene.camera
    back = (
        next((b for b in camera.data.background_images if b.image), None)
        if camera and camera.type == 'CAMERA'
        else None
    )
    for area in window.screen.areas if window else ():
        if area.type == 'IMAGE_EDITOR':
            space = area.spaces.active
            space.image = back.image if back else None
            if back:
                user = space.image_user
                user.frame_duration, user.frame_start, user.frame_offset = (
                    back.image_user.frame_duration,
                    back.image_user.frame_start,
                    back.image_user.frame_offset,
                )
                user.use_auto_refresh = True
            area.tag_redraw()


def unlink_video():
    """The image editor beside the camera view lets go of the original (before a save: an unused picture is not written)"""
    window = main_window()
    for area in window.screen.areas if window else ():
        if area.type == 'IMAGE_EDITOR' and area.spaces.active.image:
            area.spaces.active.image = None


def fit_both(window=None):
    """The whole picture in both halves"""
    window = window or main_window()
    for area in window.screen.areas if window else ():
        region = next((r for r in area.regions if r.type == 'WINDOW'), None)
        if not region:
            continue
        with bpy.context.temp_override(window=window, screen=window.screen, area=area, region=region):
            if area.type == 'IMAGE_EDITOR' and area.spaces.active.image:
                bpy.ops.image.view_all(fit_view=True)
            elif area.type == 'VIEW_3D' and area.spaces.active.region_3d.view_perspective == 'CAMERA':
                bpy.ops.view3d.view_center_camera()


def _view(space):
    space.show_region_header = space.show_region_tool_header = space.show_region_toolbar = space.show_region_ui = False
    space.show_region_hud = False
    space.show_gizmo_navigate = space.show_gizmo_tool = space.show_gizmo_context = False
    space.shading.type, space.shading.color_type, space.shading.light = 'SOLID', 'MATERIAL', 'STUDIO'
    space.shading.show_cavity = not _light
    o = space.overlay
    o.show_cursor = o.show_relationship_lines = o.show_object_origins = o.show_text = o.show_extras = o.show_bones = (
        False
    )
    o.show_floor = o.show_axis_x = o.show_axis_y = (
        True  # Blender's floor grid and its red X and green Y lines, to move things by
    )
    o.show_outline_selected = True


def show_all_frames():
    time = areas().get('time')
    region = next((r for r in time.regions if r.type == 'WINDOW'), None) if time else None
    if region:
        with bpy.context.temp_override(window=main_window(), area=time, region=region):
            bpy.ops.action.view_all()


def show_frames(first, last):
    """The timeline zoomed to these frames (with a little room round them); it is only the view of the timeline, no work is changed"""
    time = areas().get('time')
    if not time:
        return False
    region = next((r for r in time.regions if r.type == 'WINDOW'), None)
    if region is None or region.width < 10 or last < first:
        return False
    room = max(20, (last - first) * 0.5)
    left, right = first - room, last + room
    scene = bpy.context.scene
    if right - left >= scene.frame_end - scene.frame_start:
        show_all_frames()  # as wide as the whole shot: nothing to zoom in on
        return True
    window = main_window()
    try:
        with bpy.context.temp_override(window=window, screen=window.screen, area=time, region=region):
            bpy.ops.action.view_all()  # first the whole shot, so that the frames have known places
            low, high = region.view2d.region_to_view(0, 0)[0], region.view2d.region_to_view(region.width, 0)[0]
            if high <= low:
                return False
            x0 = (left - low) / (high - low) * region.width
            x1 = (right - low) / (high - low) * region.width
            bpy.ops.view2d.zoom_border(
                xmin=int(max(0, x0)),
                xmax=int(min(region.width, x1)),
                ymin=0,
                ymax=region.height,
                wait_for_input=False,
                zoom_out=False,
            )
    except (RuntimeError, TypeError):
        return False
    time.tag_redraw()
    return True


def set_light(on):
    """Light mode: no cavity shading and no soft ghosts, for a PC that draws slowly. Only the way the picture is drawn changes, never the work"""
    global _light
    _light = bool(on)
    window = main_window()
    for area in window.screen.areas if window else ():
        if area.type == 'VIEW_3D':
            area.spaces.active.shading.show_cavity = not _light
            area.tag_redraw()


def is_light():
    return _light


_job = None


_failed = [None]  # the size at which building the window went wrong, so that it is not tried again and again


def _tick():
    """Build the window; build it again when it changed size, as Blender stretches every strip with it. It must never raise:
    Blender would drop the timer, and building() would stay true for the rest of the session"""
    global _job, _size
    if not _watch:
        return None
    try:
        return _tick_once()
    except Exception as exc:  # noqa: BLE001 - the window stays as far as it was built; the work goes on
        _job = None
        if _failed[0] != _size:  # said once per size; a new size tries again
            _failed[0] = _size
            traceback.print_exc()
            _say(exc)
        return 0.5


def _tick_once():
    global _job, _size
    window = main_window()
    if window is None:
        return 0.5
    if _job is None and _size != (window.width, window.height, px(100)):
        _size = (window.width, window.height, px(100))
        _job = _build()
    if _job is not None:
        try:
            return next(_job)
        except StopIteration:
            _job = None
    _keep_simple(window)
    return 0.5


def _say(exc):
    """In the panel: the window could not be laid out (the details for the coordinator)"""
    try:
        from . import flow, texts
        from .packcheck import Stop

        flow.say(Stop(*texts.TEXTS['window_failed'], f'{type(exc).__name__}: {exc}{flow.where(exc)}'))
    except Exception:  # noqa: BLE001 - only the message
        traceback.print_exc()


def _keep_simple(window):
    """Blender shows a small arrow wherever a toolbar is hidden; a wrong click on one must not bring the toolbar out for good"""
    for area in window.screen.areas:
        space = area.spaces.active
        for key in (
            'show_region_header',
            'show_region_tool_header',
            'show_region_toolbar',
            'show_region_ui',
            'show_region_channels',
            'show_region_footer',
        ):
            if area.type in ('VIEW_3D', 'PROPERTIES', 'DOPESHEET_EDITOR', 'IMAGE_EDITOR') and getattr(
                space, key, False
            ):
                setattr(space, key, False)


# Blender's own keys that stay in the simple window; any other key of these lists could change the work by a wrong press
KEYS = {
    'Frames': ('screen.frame_offset', 'screen.frame_jump', 'screen.animation_play', 'screen.animation_cancel'),
    'Window': ('wm.quit_blender',),
    'Screen': ('ed.undo', 'ed.redo'),
    'Animation': ('anim.change_frame',),
    'Dopesheet': (),
    'Dopesheet Generic': (),
    'Markers': (),
    'Object Mode': (),
    'Object Non-modal': (),
    'Pose': (),
    '3D View Generic': (),
    '3D View': ('view3d.rotate', 'view3d.move', 'view3d.zoom', 'view3d.dolly', 'view3d.view_all'),
    # the borders, corners and arrows of the strips: a stray drag must not squeeze or close a strip (this window builds its own strips by itself)
    'Screen Editing': (),
    'Region Context Menu': (),
}
_locked = []


def lock_keys():
    if _locked:
        return
    for keymap in bpy.context.window_manager.keyconfigs.user.keymaps:
        stay = KEYS.get(keymap.name, () if keymap.name.startswith('3D View Tool') else None)
        if stay is None:
            continue
        for item in keymap.keymap_items:
            if item.active and not item.idname.startswith('m3ds.') and item.idname not in stay:
                item.active = False
                _locked.append((keymap.name, keymap.space_type, keymap.region_type, item.id))


def unlock_keys():
    for name, space, region, key in _locked:
        keymap = bpy.context.window_manager.keyconfigs.user.keymaps.find(name, space_type=space, region_type=region)
        item = keymap.keymap_items.from_id(key) if keymap else None
        if item:
            item.active = True
    _locked.clear()


def simple():
    """Show the simple window"""
    global _watch, _size, _job
    put_panels_away()
    lock_keys()
    _size, _job, _watch = None, None, True
    _failed[0] = None
    if not bpy.app.timers.is_registered(_tick):
        bpy.app.timers.register(_tick, first_interval=0.1, persistent=True)


def stop():
    global _watch
    _watch = False
    unlock_keys()
    bring_panels_back()


def is_simple():
    return _watch


def building():
    return _watch and (_job is not None or _size is None)


def full(window):
    """Blender's own window again, with its menus and panels"""
    stop()
    screen = window.screen
    screen.show_statusbar = True
    for area in screen.areas:
        space = area.spaces.active
        if area.type == 'VIEW_3D':
            space.show_region_header = space.show_region_toolbar = space.show_region_ui = True
            space.show_gizmo_navigate = space.show_gizmo_context = space.show_gizmo_tool = True
            o = space.overlay
            o.show_bones = o.show_extras = o.show_cursor = o.show_text = o.show_floor = o.show_axis_x = (
                o.show_axis_y
            ) = True
        elif area.type == 'PROPERTIES':
            for p in space.bl_rna.properties:
                if p.identifier.startswith('show_properties_'):
                    setattr(space, p.identifier, True)
            space.show_region_header = True
        elif area.type == 'DOPESHEET_EDITOR':
            space.show_region_header = True
