"""Ready-made models to put in the room instead of building them: the tool's own library (app/addon/library, made by
library-src/make_library.py) and the tasker's own models (models/ beside jobs/), added from a model file.

An added file is treated as untrusted: it is read in a scene of its own (scripts never run), and only one plain grey mesh
is kept of it, so that the packer can carry it like any thing the tool makes. Nothing of the file stays in the work."""

from __future__ import annotations

import json
import re
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector
import numpy as np

MODEL = 'm3ds_model'  # on a placed object: the model's id, for its name on the screen
KINDS = ('.blend', '.obj', '.fbx', '.glb', '.gltf', '.stl')
MOST_BYTES = 300 * 1024**2
MOST_FACES = 150_000
THUMB = 128
OLD_GROUPS = {'room': 'furniture', 'outside': 'outdoor'}  # the groups of libraries made before 0.8


class Unusable(Exception):
    """zh, en: why a file cannot become a model"""

    def __init__(self, zh, en, details=''):
        super().__init__(en)
        self.zh, self.en, self.details = zh, en, details


# ---------- What there is ----------


def _read(folder):
    try:
        return json.loads((folder / 'models.json').read_text('utf-8'))
    except (OSError, ValueError):
        return {}


_catalog = {}


def refresh(bundle):
    unregister()
    items = _scan(bundle)
    _catalog[bundle.root] = items
    for m in items:
        try:
            m['icon'] = _load_icon(m)
        except (OSError, RuntimeError):
            m['icon'] = 0


def found(bundle):
    if bundle.root not in _catalog:
        refresh(bundle)
    return _catalog[bundle.root]


def _scan(bundle):
    """[{'id', 'where' ('library' or 'own'), 'name' [zh, en], 'file', 'mesh', 'thumb', 'size'}] of every model that is there"""
    out = []
    for where, folder in (('library', bundle.app / 'addon' / 'library'), ('own', bundle.root / 'models')):
        for key, m in _read(folder).items():
            file, thumb = folder / m.get('file', ''), folder / m.get('thumb', '')
            if file.is_file() and file.parent == folder:
                out.append(
                    {
                        'id': f'{where}/{key}',
                        'where': where,
                        'name': m.get('name') or [key, key],
                        'file': file,
                        'mesh': m.get('mesh', key),
                        'thumb': thumb if thumb.is_file() else None,
                        'size': m.get('size'),
                        'group': OLD_GROUPS.get(m.get('group'), m.get('group') or 'furniture'),
                    }
                )
    return out


def by_id(bundle, model_id):
    return next((m for m in found(bundle) if m['id'] == model_id), None)


# ---------- Putting one in the scene ----------


def make(bundle, model_id, at=(0, 0, 0), turn=0):
    """A copy of the model as a plain grey object standing on at"""
    m = by_id(bundle, model_id)
    if not m:
        return None
    libraries = {x.name for x in bpy.data.libraries}
    materials = set(bpy.data.materials)
    with bpy.data.libraries.load(str(m['file']), link=False) as (there, here):
        here.meshes = [n for n in there.meshes if n == m['mesh']]
        if not here.meshes and model_id.startswith('own/') and len(there.meshes) == 1:
            here.meshes = list(there.meshes)  # Older imports could have an automatic .001 suffix.
    mesh = here.meshes[0] if here.meshes and here.meshes[0] else None
    for x in [
        x for x in bpy.data.libraries if x.name not in libraries
    ]:  # a file that still names its source cannot be packed
        bpy.data.libraries.remove(x)
    if mesh is None:
        return None
    _plain(mesh)
    name = _fit(re.sub(r'[\\/:*?"<>|.]', '_', m['name'][0]), NAME_BYTES) or 'model'
    k = 1
    while f'{name}_{k}' in bpy.data.objects:
        k += 1
    mesh.name = f'{name}_{k}'
    o = bpy.data.objects.new(mesh.name, mesh)
    o.location, o.rotation_euler = at, (0, 0, turn)
    o[MODEL] = model_id
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    for material in [x for x in bpy.data.materials if x not in materials and not x.users]:
        bpy.data.materials.remove(material)
    return o


def _plain(mesh):
    from . import scene_tools

    mesh.materials.clear()
    mesh.materials.append(scene_tools._grey())
    for p in mesh.polygons:
        p.material_index = 0


def name_of(bundle, o):
    """[zh, en] of a placed model, or None"""
    m = by_id(bundle, o.get(MODEL, '')) if o.get(MODEL) else None
    return m['name'] if m else None


# ---------- Adding a model file ----------


def add_file(bundle, path, units=None):
    """Make one of the tasker's models of a model file. Returns its id"""
    path = Path(path)
    if path.suffix.lower() not in KINDS:
        raise Unusable(
            '只能添加 .blend、.obj、.fbx、.glb、.gltf 或 .stl 文件。',
            'Only .blend, .obj, .fbx, .glb, .gltf or .stl files can be added.',
        )
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise Unusable('这个文件打不开。', 'This file cannot be opened.', str(exc)) from None
    if size > MOST_BYTES:
        raise Unusable('这个文件太大了（超过 300 MB）。', 'This file is too large (over 300 MB).')
    before = {kind: set(getattr(bpy.data, kind)) for kind in _KINDS_OF_DATA}
    window, here = bpy.context.window, bpy.context.window.scene
    scene = bpy.data.scenes.new('m3ds import')
    mesh = None
    try:
        window.scene = scene
        _bring(path, scene)
        mesh = _one_mesh(scene, path.stem, units)
    except Unusable:
        raise
    except Exception as exc:  # an importer may fail in any way on a broken file
        raise Unusable(
            '这个文件读不出来，可能已损坏，或不是三维模型。',
            'This file cannot be read. It may be damaged, or not a 3D model.',
            f'{type(exc).__name__}: {exc}',
        ) from None
    finally:
        window.scene = here
        bpy.data.scenes.remove(scene)
        _clean(before, keep=mesh)
    folder = bundle.root / 'models'
    folder.mkdir(exist_ok=True)
    key = _free_key(folder, path.stem)
    mesh.name = key
    mesh_name = mesh.name  # Blender resolves collisions with meshes already in the open shot.
    file = folder / f'{key}.blend'
    bpy.data.libraries.write(str(file), {mesh}, fake_user=True, compress=True)
    try:
        thumbnail(mesh, folder / f'{key}.png')
    except Exception:  # no picture is no reason to lose the model
        pass
    dims = _dims(mesh)
    bpy.data.meshes.remove(mesh)
    known = _read(folder)
    known[key] = {
        'name': [path.stem, path.stem],
        'file': file.name,
        'mesh': mesh_name,
        'thumb': f'{key}.png',
        'size': dims,
        'from': path.name,
    }
    from .jobs import write_json

    write_json(folder / 'models.json', known)
    if bundle.root in _catalog:
        refresh(bundle)
    return f'own/{key}'


def remove_own(bundle, model_id):
    """Take one of the tasker's own models out of the list (what is already in a scene stays)"""
    if not model_id.startswith('own/'):
        return
    folder, key = bundle.root / 'models', model_id[4:]
    known = _read(folder)
    m = known.pop(key, None)
    if m is None:
        return
    from .jobs import write_json

    write_json(folder / 'models.json', known)
    for name in (m.get('file'), m.get('thumb')):
        if name and (folder / name).parent == folder:
            (folder / name).unlink(missing_ok=True)
    refresh(bundle)


_KINDS_OF_DATA = (
    'objects',
    'meshes',
    'materials',
    'images',
    'textures',
    'armatures',
    'actions',
    'cameras',
    'lights',
    'collections',
    'node_groups',
    'curves',
    'libraries',
)


def _bring(path, scene):
    kind = path.suffix.lower()
    if kind == '.blend':
        with bpy.data.libraries.load(str(path), link=False) as (there, here):
            here.objects = list(there.objects)
        for o in here.objects:
            if o is not None:
                scene.collection.objects.link(o)
    elif kind == '.obj':
        bpy.ops.wm.obj_import(filepath=str(path))
    elif kind == '.stl':
        bpy.ops.wm.stl_import(filepath=str(path))
    elif kind == '.fbx':
        bpy.ops.import_scene.fbx(filepath=str(path))
    else:
        bpy.ops.import_scene.gltf(filepath=str(path))


def _one_mesh(scene, name, units=None):
    """Every visible mesh of the scene, as it looks (modifiers and pose applied), in one mesh: its middle on 0, 0, standing on 0"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    whole = bmesh.new()
    for o in scene.objects:
        if o.type not in ('MESH', 'CURVE', 'SURFACE', 'META', 'FONT') or o.hide_render:
            continue
        e = o.evaluated_get(depsgraph)
        try:
            part = e.to_mesh()
        except RuntimeError:
            continue
        part.transform(e.matrix_world)
        whole.from_mesh(part)
        e.to_mesh_clear()
        if len(whole.faces) > MOST_FACES:
            whole.free()
            raise Unusable(
                f'这个模型太精细了（超过 {MOST_FACES:,} 个面），检查会很慢。请用简单一些的模型。',
                f'This model is too detailed (over {MOST_FACES:,} faces), which would make checks slow. Use a simpler model.',
            )
    if not whole.faces:
        whole.free()
        raise Unusable('这个文件里没有模型。', 'There is no model in this file.')
    mesh = bpy.data.meshes.new(name)
    whole.to_mesh(mesh)
    whole.free()
    lo, hi = _box(mesh)
    tall = max(hi - lo)
    scale = {'m': 1, 'cm': 0.01, 'mm': 0.001}.get(units, 0.01 if tall > 40 else 1)
    mesh.transform(Matrix.Scale(scale, 4) @ Matrix.Translation((-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z)))
    mesh.materials.clear()
    return mesh


def _clean(before, keep=None):
    """Remove all an import brought in, but the one mesh kept"""
    for kind in reversed(_KINDS_OF_DATA):
        data = getattr(bpy.data, kind)
        for item in [i for i in data if i not in before[kind] and i != keep]:
            try:
                data.remove(item)
            except (ReferenceError, RuntimeError):
                pass


def _free_key(folder, stem):
    key = _fit(re.sub(r'[^\w\-]+', '_', stem, flags=re.UNICODE).strip('_'), NAME_BYTES) or 'model'
    known, k, out = _read(folder), 1, key
    while out in known or (folder / f'{out}.blend').exists():
        k += 1
        out = f'{key}_{k}'
    return out


# Blender keeps names of at most 63 bytes (a Chinese letter is 3): a name is cut to this many, which leaves room for '_12' or '.001'
NAME_BYTES = 56


def _fit(text, most):
    """text cut to at most `most` bytes of UTF-8, never inside a letter"""
    return text.encode('utf-8')[:most].decode('utf-8', 'ignore')


def _points(mesh):
    """(N, 3) points of a mesh in its own space"""
    co = np.empty(len(mesh.vertices) * 3, np.float64)
    mesh.vertices.foreach_get('co', co)
    return co.reshape(-1, 3)


def _box(mesh):
    """(lowest corner, highest corner) of a mesh's points, None when it has none"""
    co = _points(mesh)
    return (Vector(co.min(axis=0)), Vector(co.max(axis=0))) if len(co) else None


def _dims(mesh):
    box = _box(mesh)
    return [round(box[1][i] - box[0][i], 3) for i in range(3)] if box else [0, 0, 0]


# ---------- A small picture of a model ----------


def thumbnail(mesh, target, size=THUMB):
    """A grey picture of the mesh from the front and a little above, made in a scene of its own"""
    scene = bpy.data.scenes.new('m3ds thumb')
    try:
        scene.render.engine = 'BLENDER_WORKBENCH'
        scene.render.resolution_x = scene.render.resolution_y = size
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = 'PNG'
        scene.render.image_settings.color_mode = 'RGBA'
        shading = scene.display.shading
        shading.light, shading.color_type, shading.show_cavity = 'STUDIO', 'SINGLE', True
        shading.single_color = (0.78, 0.8, 0.82)
        o = bpy.data.objects.new('m3ds thumb', mesh)
        scene.collection.objects.link(o)
        lo, hi = _box(mesh)
        dims, middle = hi - lo, (lo + hi) / 2
        cam = bpy.data.objects.new('m3ds thumb cam', bpy.data.cameras.new('m3ds thumb cam'))
        cam.data.type = 'ORTHO'
        cam.data.ortho_scale = dims.length * 1.05 or 1
        way = Vector((0.62, -1, 0.55)).normalized()
        cam.location = middle + way * (max(dims) * 3 + 1)
        cam.rotation_euler = (-way).to_track_quat('-Z', 'Y').to_euler()
        cam.data.clip_end = max(dims) * 10 + 10
        scene.collection.objects.link(cam)
        scene.camera = cam
        scene.render.filepath = str(target)
        with bpy.context.temp_override(scene=scene):
            bpy.ops.render.render(write_still=True, scene=scene.name)
    finally:
        for o in list(scene.objects):
            data = o.data
            bpy.data.objects.remove(o)
            if isinstance(data, bpy.types.Camera):
                bpy.data.cameras.remove(data)
        bpy.data.scenes.remove(scene)


# ---------- The pictures, for the buttons ----------

_previews = None


def icon(m):
    return m.get('icon', 0)


def _load_icon(m):
    """The icon id of a model's picture, or 0"""
    global _previews
    if not m.get('thumb'):
        return 0
    import bpy.utils.previews

    if _previews is None:
        _previews = bpy.utils.previews.new()
    key = f"{m['id']}|{m['thumb'].stat().st_mtime_ns}"
    if key not in _previews:
        _previews.load(key, str(m['thumb']), 'IMAGE')
    return _previews[key].icon_id


def unregister():
    global _previews
    _catalog.clear()
    if _previews is not None:
        bpy.utils.previews.remove(_previews)
        _previews = None


def isolated(bundle, path, unit, cancelled):
    """The child alone opens the foreign file. Return a staged, plain mesh for approval."""
    import tempfile
    from .packcheck import Tools, Stop, run

    tmp = tempfile.TemporaryDirectory(dir=bundle.temp, prefix='import-')
    folder = Path(tmp.name)
    tools = Tools(skills=bundle.skills, env=bundle.env(folder), cancelled=cancelled)
    file = Path(__file__).parent / 'in_blender/import_model.py'
    try:
        code, log = run(
            tools,
            [
                bundle.blender,
                '-b',
                '--factory-startup',
                '--offline-mode',
                '--disable-autoexec',
                '--python-exit-code',
                '1',
                '--python',
                file,
                '--',
                folder,
                path,
                unit,
            ],
            folder / 'import.log',
        )
        data = _read(folder / 'models')
        if code or len(data) != 1:
            raise Stop(
                '无法导入，请检查文件格式或面数。',
                'Import failed. Check the file type and mesh complexity.',
                log[-800:],
            )
        return tmp, next(iter(data.values()))
    except BaseException:
        tmp.cleanup()
        raise


def accept(bundle, staged):
    import shutil
    from .jobs import write_json

    tmp, entry = staged
    folder = bundle.root / 'models'
    folder.mkdir(exist_ok=True)
    item = dict(entry)
    key = _free_key(folder, Path(item['from']).stem)
    for field, ext in (('file', '.blend'), ('thumb', '.png')):
        src = Path(tmp.name) / 'models' / item[field]
        item[field] = key + ext
        if src.exists():
            with src.open('rb') as f, (folder / item[field]).open('xb') as dest:
                shutil.copyfileobj(f, dest)
    write_json(folder / 'models.json', {**_read(folder), key: item})
    tmp.cleanup()
    refresh(bundle)
    return 'own/' + key
