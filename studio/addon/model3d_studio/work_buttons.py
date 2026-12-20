"""The buttons and clicks of Work: one operator for all presses, one for putting something on the floor, one for choosing with a click."""

from __future__ import annotations

import traceback

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatVectorProperty, IntProperty, StringProperty
from bpy_extras.view3d_utils import region_2d_to_origin_3d, region_2d_to_vector_3d
from mathutils import Vector
from mathutils.geometry import intersect_line_plane

from . import camera_numbers, flow, look, model, scene_tools, work
from .flow import redraw
from .packcheck import Stop
from .texts import TEXTS, t

FACING = ('wall', 'stairs', 'sofa', 'counter', 'chair', 'bed')  # put down turned towards the camera
PLAIN = (
    'save_pose',
    'copy_pose',
    'paste_pose',
    'mirror_pose',
    'feet_here',
    'feet_range',
    'sit_here',
    'hold_pose',
    'smooth_range',
    'smooth_jitter',
    'drop_pose',
    'remove_person',
    'make_room',
    'drop_thing',
    'copy_thing',
    'next_thing',
    'save_camera',
    'add_camera',
    'use_lines',
    'start_lines',
    'preview_swap',
    'preview_keep',
    'preview_drop',
    'preview_wider',
    'quick_check',
    'full_result',
    'compare_next',
    'compare_back',
    'compare_fix',
    'clip_measure',
    'clip_thing',
    'thing_down',
)
WITH = {
    'page': str,
    'pin': str,
    'ready_pose': str,
    'use_camera': str,
    'fix': str,
    'looking': str,
    'shift': int,
    'turn_thing': float,
    'go_back': str,
}
WITH['preview_frame'] = str
WITH.update(clip_person=str, nudge_person=str, goto=int, turn_person=str, camera_back=str)
MODEL_GROUPS = ('furniture', 'home', 'outdoor', 'vehicles', 'building', 'own')
DECIDING = ('preview_swap', 'preview_keep', 'preview_drop', 'preview_wider', 'preview_frame')


class Quiet:
    @classmethod
    def description(cls, context, properties):
        return ' '


def tip(what, arg=''):
    """What a press does, in one sentence in the language of the tool (text 'tip_<what>'; a page: 'tip_page_<name>', or Back when it is open). ' ' when there is none"""
    if what == 'page':
        key = 'tip_back' if arg == model.now.page else 'tip_page_' + arg
    else:
        key = 'tip_fix_compare' if (what, arg) == ('fix', 'compare') else 'tip_' + what
    return t(key) if key in TEXTS else ' '


def tip_place(kind):
    key = {'person': 'tip_place_person', 'walk': 'tip_place_walk'}.get(kind) or (
        'tip_place_spot' if kind.startswith('spot:') else 'tip_place_thing'
    )
    return t(key)


class M3DS_OT_work(Quiet, bpy.types.Operator):
    """A press in Work; what it does is in work.py"""

    bl_idname, bl_label, bl_options = 'm3ds.work', 'Work', {'INTERNAL'}
    what: StringProperty()
    arg: StringProperty()

    @classmethod
    def description(cls, context, properties):
        return tip(properties.what, properties.arg)

    def execute(self, context):
        m = model.now
        if (
            not (self.what in WITH or self.what in PLAIN) or m.peek or m.inspecting
        ):  # only the names of these lists are work's buttons
            return {'CANCELLED'}
        if context.window_manager.studio_lock and self.what in (
            'use_camera',
            'save_camera',
            'add_camera',
            'use_lines',
            'camera_back',
        ):
            work.tell('camera_locked')
            return {'CANCELLED'}
        if m.progress is not None or m.preview and self.what not in DECIDING:
            return {'CANCELLED'}
        if context.screen and context.screen.is_animation_playing:
            bpy.ops.screen.animation_cancel(restore_frame=False)
        m.said = m.trouble = None
        try:
            from .desk import activity

            activity()
            call = getattr(work, self.what)
            if self.what in WITH:
                call(WITH[self.what](self.arg))
            else:
                call()
        except Stop as stop:
            flow.say(stop)
        except Exception as exc:  # noqa: BLE001 - a plain sentence in the panel, never Python's own message box
            traceback.print_exc()  # the console log the help file takes along
            zh, en = TEXTS['work_wrong']
            flow.say(Stop(zh, en, f'{self.what}: {type(exc).__name__}: {exc}\n{traceback.format_exc()}'))
        redraw()
        return {'FINISHED'}


def _turn(kind):
    camera = bpy.context.scene.camera
    return camera.matrix_world.to_euler('XYZ').z if camera and (kind in FACING or kind.startswith('model:')) else 0


def _make(kind, at, turn):
    """A thing of the tool's shapes, or a ready-made model ('model:library/sofa')"""
    if kind.startswith('model:'):
        from . import models

        return models.make(flow.bundle, kind[6:], at=at, turn=turn)
    return scene_tools.make(kind, at=at, turn=turn)


def _sunk(kind):
    """Floors lie with their top where the click was"""
    return Vector(
        (0, 0, scene_tools.SIZES[kind][2] if kind in scene_tools.FLAT else 0)
    )  # FLAT kinds only: never a model


def place(kind, p):
    """Put a thing or a person on a point of the floor, or walk there"""
    if kind == 'walk':
        return work.walk_to(p)
    if kind == 'person':
        return work.add_person(p)
    if kind.startswith('spot:'):
        return work.place_at(kind[5:], p)
    o = _make(kind, p - _sunk(kind), _turn(kind))
    if o is None:
        return work.tell('model_gone')
    if kind.startswith('model:'):
        item = kind[6:]
        recent = [item] + [x for x in model.now.recent if x != item][:11]
        model.now.recent = recent
        flow.keep(recent=recent)
    model.now.page = ''
    work.choose_thing(o)
    work.step('Add thing')
    work.tell('thing_put')


def _view_under(event):
    """(region, view, mouse in it) of the 3D view under the mouse"""
    area = look.areas().get('view')
    region = next((r for r in area.regions if r.type == 'WINDOW'), None) if area else None
    if region is None or not (
        0 <= event.mouse_x - region.x < region.width and 0 <= event.mouse_y - region.y < region.height
    ):
        return None
    return region, area.spaces.active.region_3d, (event.mouse_x - region.x, event.mouse_y - region.y)


class M3DS_OT_place(Quiet, bpy.types.Operator):
    """The next click on the floor puts the thing or the person there"""

    bl_idname, bl_label, bl_options = 'm3ds.place', 'Place', {'INTERNAL'}
    kind: StringProperty()

    @classmethod
    def description(cls, context, properties):
        return tip_place(properties.kind)

    def invoke(self, context, event):
        m = model.now
        if m.preview or m.progress is not None or m.placing:
            return {'CANCELLED'}
        if context.screen.is_animation_playing:
            bpy.ops.screen.animation_cancel(restore_frame=False)
        m.said, m.placing, self.o = (
            None,
            'spot' if self.kind.startswith('spot:') else self.kind if self.kind in ('walk', 'person') else 'thing',
            None,
        )
        _, self.floor = work._middle()
        if m.placing == 'thing':
            self.o = _make(self.kind, (0, 0, -100), _turn(self.kind))
        context.window_manager.modal_handler_add(self)
        context.window.cursor_modal_set('CROSSHAIR')
        redraw()
        return {'RUNNING_MODAL'}

    def _floor(self, context, event):
        found = _view_under(event)
        if not found:
            return None
        region, view, xy = found
        eye, way = region_2d_to_origin_3d(region, view, xy), region_2d_to_vector_3d(region, view, xy)
        skip = scene_tools.people_names() | ({self.o.name} if self.o else set())
        if self.kind == 'spot:thing' and work.chosen():
            skip.add(work.chosen().name)
        p, surface = scene_tools.under_ray(context.scene, context.evaluated_depsgraph_get(), eye, way, skip)
        model.now.placing_on = (
            surface.name if surface and hasattr(surface, 'name') else 'Z = ' + str(round(self.floor, 2))
        )
        if p is None:
            p = intersect_line_plane(eye, eye + way, Vector((0, 0, self.floor)), Vector((0, 0, 1)))
            if p is None or (p - eye).dot(way) <= 0 or (p - eye).length > 60:
                return None
        return p

    def modal(self, context, event):
        if event.type in ('ESC', 'RIGHTMOUSE') and event.value == 'PRESS' or not model.now.placing:
            return self._end(context, None)
        if event.type == 'MOUSEMOVE':
            p = self._floor(context, event)
            if self.o and p is not None:
                if not event.shift:  # on a 5 cm grid; Shift: free
                    p = Vector(
                        (
                            round(p.x / scene_tools.GRID) * scene_tools.GRID,
                            round(p.y / scene_tools.GRID) * scene_tools.GRID,
                            p.z,
                        )
                    )
                self.o.location = p - _sunk(self.kind)
                model.now.footprint = self.o.name
                redraw()
            return {'RUNNING_MODAL'}
        if event.type == 'LEFTMOUSE':
            if event.value != 'PRESS':
                return {'RUNNING_MODAL'}
            if _view_under(event) is None:
                return self._end(context, None)
            p = self._floor(context, event)
            if p is not None and self.o and not event.shift:
                p = Vector(
                    (
                        round(p.x / scene_tools.GRID) * scene_tools.GRID,
                        round(p.y / scene_tools.GRID) * scene_tools.GRID,
                        p.z,
                    )
                )
            return self._end(context, p) if p is not None else {'RUNNING_MODAL'}
        return {'RUNNING_MODAL'} if event.type in ('Z', 'S') else {'PASS_THROUGH'}

    def _end(self, context, p):
        self.cancel(context)
        if p is not None:
            place(self.kind, p)
        redraw()
        return {'FINISHED'}

    def cancel(self, context):
        context.window.cursor_modal_restore()
        if self.o:
            scene_tools.remove(self.o)
            self.o = None
        model.now.placing, model.now.placing_on, model.now.footprint = '', '', ''


class M3DS_OT_pick(Quiet, bpy.types.Operator):
    """A click in the picture: choose the person or the thing there. Nothing is changed by it"""

    bl_idname, bl_label, bl_options = 'm3ds.pick', 'Choose', {'INTERNAL'}

    @classmethod
    def poll(cls, context):
        return look.is_simple()

    def invoke(self, context, event):
        m = model.now
        if m.progress is not None or m.preview or m.compare or m.step in (1, 4) or m.issues or m.lines:
            return {'PASS_THROUGH'}  # nothing to choose here: the click is Blender's (the timeline, a strip's border)
        xy = event.mouse_region_x, event.mouse_region_y
        eye, way = (
            region_2d_to_origin_3d(context.region, context.region_data, xy),
            region_2d_to_vector_3d(context.region, context.region_data, xy),
        )
        hit, _, _, _, o, _ = context.scene.ray_cast(context.evaluated_depsgraph_get(), eye, way)
        choose(o if hit else None)
        redraw()
        return {'FINISHED'}


def choose(o):
    """What a click on an object, or on nothing, means"""
    m, wm = model.now, bpy.context.window_manager
    m.said = None
    here = {
        x.name: i
        for i, p in enumerate(m.people)
        if (root := bpy.data.objects.get(p.object))
        for x in (root, *root.children_recursive)
    }
    if o and o.name in here:
        if m.step == 3:
            wm.m3ds_tab = 'people'
        if not m.showing_cards:
            flow.ask(here[o.name])
    elif m.step == 3 and o:
        while o.parent is not None and o.parent.library is None:  # a part of a model: the whole model is the thing
            o = o.parent
        if scene_tools.draggable(o):  # a wall, a door, a chair: Room opens on it, from any tab
            wm.m3ds_tab = 'room'
            work.choose_thing(o)
        else:
            work.tell('locked')
    elif m.step == 3:
        work.choose_thing(None)


class M3DS_OT_save(Quiet, bpy.types.Operator):
    """Save only accepted work. Block keyboard saves during a temporary edit."""

    bl_idname, bl_label, bl_options = 'm3ds.save', 'Save work', {'INTERNAL'}

    @classmethod
    def poll(cls, context):
        return look.is_simple()

    def execute(self, context):
        if flow.job and flow.can_change():
            flow.save()
        redraw()
        return {'FINISHED'}


class M3DS_OT_undo(Quiet, bpy.types.Operator):
    """Ctrl+Z or Ctrl+Shift+Z (redo) while a change is only shown throws that change away"""

    bl_idname, bl_label, bl_options = 'm3ds.undo', 'Undo', {'INTERNAL'}

    @classmethod
    def poll(cls, context):
        return model.now.preview is not None or model.now.progress is not None

    def execute(self, context):
        if model.now.preview:
            work.preview_drop()
        redraw()
        return {'FINISHED'}


_items = {}  # Blender needs the strings of a changing list to stay alive


def _list(name, keys):
    def items(self, context):
        _items[name] = [(k, t(f'{name}_{k}'), '', i) for i, k in enumerate(keys)]
        return _items[name]

    return EnumProperty(items=items, options={'SKIP_SAVE'})


def _props():
    skip = {'SKIP_SAVE'}
    return {
        'models': _list('models', MODEL_GROUPS),
        'place': _list('place', ('whole', 'here')),
        'how': _list('how', ('move', 'height', 'depth', 'turn')),
        'reach': _list('reach', ('near', 'one', 'all')),
        'span': _list('span', ('here', 'whole')),
        'ghosts': BoolProperty(options=skip),
        'from': IntProperty(min=0, max=1000000, options=skip),
        'to': IntProperty(min=0, max=1000000, options=skip),
        'room': FloatVectorProperty(size=3, min=1, max=60, default=(5, 5, 2.7), precision=1, step=10, options=skip),
        'door': BoolProperty(default=True, options=skip),
        'window': BoolProperty(options=skip),
        **{'cam_' + key: camera_numbers.prop(key) for key in camera_numbers.CAMERA},
    }


class M3DS_OT_add_model(Quiet, bpy.types.Operator):
    """Choose a model file; one plain grey model is made of it and added to My models"""

    bl_idname, bl_label, bl_options = 'm3ds.add_model', 'Add model file', {'INTERNAL'}
    filepath: StringProperty(subtype='FILE_PATH')
    filter_glob: StringProperty(default='*.blend;*.obj;*.fbx;*.glb;*.gltf;*.stl', options={'HIDDEN'})

    def invoke(self, context, event):
        context.window_manager.fileselect_add(self)
        return {'RUNNING_MODAL'}

    def execute(self, context):
        from . import models

        m = model.now
        if m.progress is not None or m.preview:
            return {'CANCELLED'}
        path, unit = self.filepath, context.window_manager.studio_unit

        def ready(staged):
            if getattr(m, 'staged', None):
                m.staged[0].cleanup()
            m.staged = staged
            bpy.context.window_manager.m3ds_models = 'own'

        flow.begin('import', lambda tell, cancelled: models.isolated(flow.bundle, path, unit, cancelled), ready)
        redraw()
        return {'FINISHED'}


class M3DS_OT_remove_model(Quiet, bpy.types.Operator):
    """Take this model out of My models; what is already in the scene stays"""

    bl_idname, bl_label, bl_options = 'm3ds.remove_model', 'Remove model', {'INTERNAL'}
    id: StringProperty()

    def execute(self, context):
        from . import models

        models.remove_own(flow.bundle, self.id)
        redraw()
        return {'FINISHED'}


class M3DS_MT_more_tools(bpy.types.Menu):
    """All the tools of a person, by the problem they solve; the buttons under the menu do not move when it opens"""

    bl_idname, bl_label = 'M3DS_MT_more_tools', 'More tools'

    def draw(self, context):
        from . import ui_work

        ui_work.more_tools(self.layout, context)


class M3DS_MT_check(bpy.types.Menu):
    """Beside the one check button: the other check, and the last full result"""

    bl_idname, bl_label = 'M3DS_MT_check', 'Check'

    def draw(self, context):
        from . import ui_work

        ui_work.check_menu(self.layout, context)


class M3DS_MT_add_object(bpy.types.Menu):
    """Room: the simple things to place, in one menu"""

    bl_idname, bl_label = 'M3DS_MT_add_object', 'Add object'

    def draw(self, context):
        from . import ui_work

        ui_work.add_object_menu(self.layout, context)


class M3DS_MT_thing(bpy.types.Menu):
    """Room, a thing chosen: the tools used less often"""

    bl_idname, bl_label = 'M3DS_MT_thing', 'More'

    def draw(self, context):
        from . import ui_work

        ui_work.thing_menu(self.layout, context)


# A side view of every ready pose, as the picture of its button
READY_SIZE = 64
_ready = None


def ready_icon(name):
    """The icon id of the picture of a ready pose; 0 when there is none"""
    return _ready[name].icon_id if _ready is not None and name in _ready else 0


def _ready_pictures():
    global _ready
    import bpy.utils.previews
    from . import pose_tools

    _ready = bpy.utils.previews.new()
    for name in pose_tools.READY:
        icon = _ready.new(name)
        icon.image_size = icon.icon_size = (READY_SIZE, READY_SIZE)
        icon.image_pixels_float = icon.icon_pixels_float = pose_tools.ready_picture(name, READY_SIZE)


class M3DS_OT_issue_key(bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.issue_key', 'Studio QC', {'INTERNAL'}
    step: IntProperty(default=1)

    def execute(self, context):
        from .review_tools import jump_issue

        return {'FINISHED'} if jump_issue(context, step=self.step) else {'PASS_THROUGH'}


_issue_keys = []


def issue_keys(mode):
    while _issue_keys:
        keymap, item = _issue_keys.pop()
        keymap.keymap_items.remove(item)
    config = bpy.context.window_manager.keyconfigs.addon
    keys = {'arrows': ('LEFT_ARROW', 'RIGHT_ARROW'), 'letters': ('J', 'K')}.get(mode)
    if config and keys:
        view = config.keymaps.new(name='3D View', space_type='VIEW_3D')
        for key, step in zip(keys, (-1, 1)):
            item = view.keymap_items.new('m3ds.issue_key', key, 'PRESS', alt=True, shift=True)
            item.properties.step = step
            _issue_keys.append((view, item))


classes = (
    M3DS_OT_issue_key,
    M3DS_OT_work,
    M3DS_OT_place,
    M3DS_OT_pick,
    M3DS_OT_save,
    M3DS_OT_undo,
    M3DS_OT_add_model,
    M3DS_OT_remove_model,
    M3DS_MT_more_tools,
    M3DS_MT_check,
    M3DS_MT_add_object,
    M3DS_MT_thing,
)
_keymaps = []
_made = []


def register():
    for c in classes:
        bpy.utils.register_class(c)
    _ready_pictures()
    issue_keys(flow.settings().get("issue_keys"))
    for key, value in _props().items():
        setattr(bpy.types.WindowManager, 'm3ds_' + key, value)
        _made.append('m3ds_' + key)
    config = bpy.context.window_manager.keyconfigs.addon
    if config:
        view = config.keymaps.new(name='3D View', space_type='VIEW_3D')
        _keymaps.append((view, view.keymap_items.new('m3ds.pick', 'LEFTMOUSE', 'PRESS')))
        for key in ('DEL', 'X'):  # Delete or X takes the chosen thing out of the room, on Room (Ctrl+Z brings it back)
            item = view.keymap_items.new('m3ds.work', key, 'PRESS')
            item.properties.what = 'drop_thing'
            _keymaps.append((view, item))
        every = config.keymaps.new(name='Window')
        _keymaps.append((every, every.keymap_items.new('m3ds.save', 'S', 'PRESS', ctrl=True)))
        _keymaps.append((every, every.keymap_items.new('m3ds.undo', 'Z', 'PRESS', ctrl=True)))
        _keymaps.append(
            (every, every.keymap_items.new('m3ds.undo', 'Z', 'PRESS', ctrl=True, shift=True))
        )  # redo would leave a fix half shown


def unregister():
    global _ready
    if _ready is not None:
        import bpy.utils.previews

        bpy.utils.previews.remove(_ready)
        _ready = None
    issue_keys('off')
    while _keymaps:
        keymap, item = _keymaps.pop()
        keymap.keymap_items.remove(item)
    while _made:
        delattr(bpy.types.WindowManager, _made.pop())
    for c in reversed(classes):
        bpy.utils.unregister_class(c)
