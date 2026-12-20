"""Verify the shipped catalog against the actual Blender data blocks."""

import json
from pathlib import Path

import bpy

folder = Path(__file__).resolve().parents[1] / 'library'
catalog = json.loads((folder / 'models.json').read_text('utf-8'))
for file in {item['file'] for item in catalog.values()}:
    items = [x for x in catalog.values() if x['file'] == file]
    with bpy.data.libraries.load(str(folder / file), link=False) as (src, dst):
        if set(src.meshes) != {x['mesh'] for x in items} or len(src.meshes) != len(items):
            raise ValueError('Catalog and Blender meshes disagree')
        dst.meshes = [x['mesh'] for x in items]
    for item, mesh in zip(items, dst.meshes):
        if (
            not mesh
            or not mesh.polygons
            or (item['mesh'] != 'window' and abs(min(v.co.z for v in mesh.vertices)) > 0.001)
        ):
            raise ValueError(item['mesh'])
        image = bpy.data.images.load(str(folder / item['thumb']))
        if min(image.size) <= 0:
            raise ValueError(item['thumb'])
        bpy.data.images.remove(image)
print('Validated', len(catalog), 'models')
