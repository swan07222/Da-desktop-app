"""Local coordinator commands. Never modify the contents of a client archive."""

import base64
from html import escape
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from . import checks, fsutil, jobs, storage
from .packcheck import Stop

QUEUE_LOCK = 'queue.lock'  # in app/settings: one queue worker at a time (apart from update.lock, which an update needs)


def snapshot(j):
    if j.problem or not j.blend.is_file() or not j.video or j.state.get('people') is None:
        raise Stop('请先在工具中准备并保存镜头。', 'Prepare and save this shot in Studio first.')
    stamp = j.stamp()
    if any(not stamp['links'].get(p['object']) for p in j.state['people']):
        raise Stop('请先完成人物命名。', 'Identify everyone before queueing.')
    # the video is read once per file (video_digest keeps its hash with its size and time); the scene is small and changes
    return dict(stamp=stamp, scene=jobs.sha256(j.blend), video=j.video_digest())


def enqueue(bundle, j):
    with storage.writer(j):
        row = dict(package=j.package, id=uuid.uuid4().hex, **snapshot(j))
        jobs.write_json(bundle.settings / 'queue' / (j.package + '.json'), row)
        return row['id']


def drain(bundle, shots, run):
    """One local worker. Busy jobs stay queued. Interrupted jobs are revalidated on restart."""
    ok = True
    by_name = {j.package: j for j in shots}
    folder = bundle.settings / 'queue'
    try:
        held = fsutil.lock(bundle.settings / QUEUE_LOCK)
        held.__enter__()
    except OSError as exc:
        raise Stop(
            '检查队列已经在另一个窗口里运行。', 'The check queue is already running in another window.', str(exc)
        ) from exc
    try:
        for path in sorted(folder.glob('*.json')):
            j = by_name.get(path.stem)
            if not j:
                print(path.stem, 'Missing shot')
                ok = False
                continue
            try:
                with storage.writer(j):
                    row = jobs.read_json(path, {})
                    current = snapshot(j)
                    if any(row.get(k) != v for k, v in current.items()) or row.get('package') != j.package:
                        print(j.package, 'Changed. Queue again.')
                        ok = False
                        continue
                    result = run(bundle, j, current['stamp']['links'], leased=True, expected=current['stamp'])
                    if result['outcome'] != checks.PASSED:
                        ok = False
                    if result['outcome'] == checks.CANCELLED:
                        break
                    if result['outcome'] in (checks.PASSED, checks.PROBLEMS):
                        path.unlink()
            except (Stop, OSError) as exc:
                print(j.package, exc)
                ok = False
    finally:
        held.__exit__(None, None, None)
    return ok


def still(bundle, blend, frame, tmp):
    copy, out = tmp / 'scene.blend', tmp / 'frame.jpg'
    shutil.copyfile(blend, copy)
    out.unlink(missing_ok=True)
    script = Path(__file__).parent / 'in_blender' / 'review_frame.py'
    try:
        result = subprocess.run(
            [
                bundle.blender,
                '-b',
                '--factory-startup',
                '--offline-mode',
                '--disable-autoexec',
                copy,
                '--python-exit-code',
                '1',
                '--python',
                script,
                '--',
                str(frame),
                out,
            ],
            env=bundle.env(tmp),
            capture_output=True,
            timeout=120,
        )
    except subprocess.TimeoutExpired as exc:
        raise Stop(
            '生成审阅图片用的时间太长，已经停止。请再试一次。',
            'Rendering the review image took too long and was stopped. Try again.',
            (exc.stdout or b'').decode('utf-8', 'replace')[-600:],
        ) from None
    except OSError as exc:
        raise Stop(
            'Blender 无法启动，没有生成审阅图片。', 'Blender did not start, so no review image was made.', str(exc)
        ) from exc
    if result.returncode or not out.is_file():
        raise Stop(
            '无法生成图片，请检查相机。',
            'Could not render a review image. Check the active camera.',
            result.stdout.decode('utf-8', 'replace')[-600:],
        )
    return 'data:image/jpeg;base64,' + base64.b64encode(out.read_bytes()).decode('ascii')


def sheet(bundle, j):
    with storage.writer(j):
        state = j.state
        rows = state.get('repairs', [])
        stamp = j.stamp()
        if not j.blend.exists():
            raise Stop('请先保存。', 'Save the work first.')
        folder = bundle.root / 'handoff'
        folder.mkdir(exist_ok=True)
        file = folder / (j.package + '-review.html')
        before = j.work_dir / 'before-fix.blend'
        if not rows or not before.is_file():
            before = j.start
        frame = int((rows[-1].get('frame') if rows else None) or (state.get('bookmarks') or [{}])[-1].get('frame') or 1)
        bundle.temp.mkdir(exist_ok=True, parents=True)
        with tempfile.TemporaryDirectory(dir=bundle.temp) as tmp:
            left, right = (still(bundle, p, frame, Path(tmp)) for p in (before, j.blend))
        if stamp != j.stamp():
            raise Stop('工作已更改，请重试。', 'Work changed. Retry.')
        label = '原始文件 · Starter' if before == j.start else '上次修复前 · Before last fix'
        text = [
            '<!doctype html><meta charset="utf-8"><title>Review</title>',
            '<style>body{font:16px system-ui;max-width:1120px;margin:3% auto;color:#18242c}figure{display:inline-block;width:48%;margin:1%}img{width:100%}li{margin:.5em}</style>',
            f'<h1>{escape(j.package)} · {storage.revision(stamp)}</h1>',
            f'<p>帧 Frame {frame} · {escape(j.status)} · 本地审阅 Local review</p>',
            f'<figure><img src="{left}"><figcaption>{label}</figcaption></figure>',
            f'<figure><img src="{right}"><figcaption>已保存 · Current save</figcaption></figure>',
            '<h2>修复记录 · Repair history</h2><ol>',
        ]
        for item in rows:
            fields = ('frame', 'actor', 'issue', 'action', 'result')
            text.append('<li>' + ' · '.join(escape(str(item.get(k, '—'))) for k in fields) + '</li>')
        text.append('</ol><h2>画面备注 · Visual notes</h2><ul>')
        for item in state.get('bookmarks', []):
            text.append(
                '<li>'
                + escape(str(item['frame']) + ' · ' + item['note'])
                + (' ✓' if item.get('done') else '')
                + '</li>'
            )
        fsutil.atomic_write(file, '\n'.join(text) + '</ul>')
        return file
