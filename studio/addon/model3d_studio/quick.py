"""Quick check: the client's own exporter and the client's own geometry module on a copy of the work, without rendering. It leaves out the
package, the rebuild test and everything that needs the rendered video, so it is never the final result.

As a script (run by the bundle's Python): quick.py CHECKER_FOLDER CLIP_FOLDER HINTS.json OUT.json"""

from __future__ import annotations

import json
from pathlib import Path
import shutil
import sys
import time


def main(vendor, clip, hints, out):
    sys.path.insert(0, vendor)
    from qc import config, geom, package

    clip = Path(clip)
    hints = json.loads(Path(hints).read_text('utf-8'))
    size = hints.get('size')
    found = geom.run(clip, hints.get('cuts'), tuple(size) if size else None, hints.get('steps'), None)
    # what the packer writes into the package (names, frame mapping) is not there yet: the module's own words about that are left out
    scene = geom.Scene(config.scene_json_path(clip))
    early = {f['id'] for f in package.check(clip, scene, scene.characters(), None, None)} - {
        f['id'] for f in package._camera(scene)
    }
    findings = [f for f in found['findings'] if f['id'] not in early]
    Path(out).write_text(
        json.dumps(
            {'quick': True, 'findings': findings, 'layers': {'geometry': {**found, 'findings': []}}},
            ensure_ascii=False,
            default=float,
        ),
        'utf-8',
    )


def quick_check(bundle, job, report, size, progress=None, cancelled=None, *, experimental_range=None):
    """The raw findings on the saved work, in the layout of the checker's report. report: the last full one, which knows the cuts of the video"""
    from .checks import check_series
    from .packcheck import Stop, Tools, new_folder, remove_folder, run

    bundle.temp.mkdir(parents=True, exist_ok=True)
    temp = new_folder(bundle.temp)
    lock = (temp / 'running').open('w')
    try:
        tools = Tools(
            skills=bundle.skills,
            python=str(bundle.python),
            blender=str(bundle.blender),
            ffmpeg=str(bundle.ffmpeg),
            ffprobe=str(bundle.ffprobe),
            env={**bundle.env(temp), 'BLENDER_BIN': str(bundle.blender)},
            progress=progress,
            cancelled=cancelled,
        )
        began = time.monotonic()
        tools.tell('export')
        clip = temp / job.package
        blend = clip / 'model_3d' / f'{job.package}.blend'
        scene = clip / 'model_3d/reconstruction/scene.json'
        scene.parent.mkdir(parents=True)
        (clip / 'meta').mkdir()
        shutil.copyfile(job.blend, blend)
        check_series(bundle, blend)
        bounds = []
        if experimental_range is not None:
            a, b = experimental_range
            if not 1 <= a <= b:
                raise ValueError('Expected a positive, ordered frame range')
            bounds = ['-s', str(int(a)), '-e', str(int(b))]
        code, said = run(
            tools,
            [
                bundle.blender,
                '--background',
                '--factory-startup',
                '--disable-autoexec',
                '--python-exit-code',
                '1',
                blend,
                *bounds,
                '--python',
                tools.script('white-model-reference-pack', 'blender_ops.py'),
                '--',
                'export',
                '--out',
                scene,
            ],
            temp / 'export.log',
        )
        if code or not scene.is_file():
            raise Stop(
                '场景里有不能打包的内容，快速检查没有完成。',
                'The scene holds something that cannot be packed, so the quick check did not finish.',
                said[-1500:],
            )
        measured = time.monotonic()
        tools.tell('measure')
        pixel = ((report or {}).get('layers') or {}).get('pixel') or {}
        (temp / 'hints.json').write_text(
            json.dumps(
                {'cuts': (pixel.get('cuts') or {}).get('all_frames'), 'steps': pixel.get('step_sad'), 'size': size}
            ),
            'utf-8',
        )
        vendor = bundle.skills / 'white-model-script-qc/scripts/vendor'
        code, said = run(
            tools,
            [bundle.python, '-s', Path(__file__).resolve(), vendor, clip, temp / 'hints.json', temp / 'out.json'],
            temp / 'measure.log',
        )
        if code or not (temp / 'out.json').is_file():
            raise Stop(
                '快速检查没有完成。请用“检查我的工作”。',
                'The quick check did not finish. Use "Check my work" instead.',
                said[-1500:],
            )
        report = json.loads((temp / 'out.json').read_text('utf-8'))
        if bounds:
            report['partial'] = [a, b]
        report['timings'] = {'export': round(measured - began, 3), 'geometry': round(time.monotonic() - measured, 3)}
        return report
    finally:
        lock.close()
        remove_folder(temp)


if __name__ == '__main__':
    main(*sys.argv[1:])
