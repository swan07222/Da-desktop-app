# Run by the Model3D app (backend/studio/studio.js) with Studio's own Python: python -I -s -c <this file> ROOT COMMAND [ARG...]
# It uses Studio's own modules (ROOT/app/addon/model3d_studio), so hand-in, the upload mark and the USB list work exactly as in
# Studio. Answers one line of JSON on stdout: {"ok": true, ...} or {"ok": false, "zh": ..., "en": ..., "details": ...}.
#   drives                     the USB sticks plugged in now
#   hand-in DRIVE [PACKAGE...] copy the passed ZIPs of these shots onto the stick (upload.to_usb), one marked as uploaded already too;
#                              no shot named: every passed ZIP not handed in yet. 'left': the named shots with no passed ZIP
#   mark PACKAGE TO [request]  mark the shot's finished ZIP as handed in (after the app uploaded it to the website). While
#                              Studio holds the shot (storage.writer) its state.json is not touched: the mark is left as a
#                              request, work/mark-request.json {"zip", "stamp": [bytes, mtime_ns], "at", "to"}, that Studio (or
#                              this command again with 'request', once Studio is closed) writes into the state when the ZIP
#                              is still that one. Answers {"ok": true, "at": ..., "requested": true|false}
#   unmark PACKAGE SHA256      take that mark off again: the website's checks refused this very ZIP afterwards. A shot Studio
#                              holds keeps its state (the app remembers the refusal itself, work/site.json); only the request goes
#   unpack                     unpack the batch ZIPs in jobs (jobs.load_all); answers the ZIPs that could not be used
#   import ZIP DEST            unpack one shot ZIP into the folder DEST with Studio's own rules (jobs.import_zip): a shot the
#                              app took from the website to review (DEST: under tmp, then moved to jobs/.incoming/review-…)
#                              or to fix (DEST: jobs)
#   swap STAGING               put the parts of a new Studio (app/.update-…) in, with Studio's own update._replace under its
#                              update lock (recovery.exclusive), so recover.py can finish or undo a swap that was cut off.
#                              MODEL3D_HELPER_ADDON names the add-on to take update.py from (the installer's)
import datetime
import json
import os
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, os.environ.get('MODEL3D_HELPER_ADDON') or str(root / 'app' / 'addon'))
for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8', errors='replace')

from model3d_studio import jobs, storage, upload  # noqa: E402
from model3d_studio.bundle import Bundle  # noqa: E402
from model3d_studio.packcheck import Stop  # noqa: E402


def answer(value):
    print(json.dumps(value, ensure_ascii=False))


def full_disk(stop):
    """Studio says there is no room on the disk (job_archive.no_space)"""
    try:
        from model3d_studio.job_archive import no_space
    except ImportError:
        return False
    return getattr(stop, 'zh', '') == no_space().zh


def stopped(stop):
    return {
        'ok': False,
        'zh': getattr(stop, 'zh', str(stop)),
        'en': getattr(stop, 'en', str(stop)),
        'details': str(getattr(stop, 'details', '') or '')[:2000],
        **({'code': 'disk-full'} if full_disk(stop) else {}),
        # another program holds its files: another time it may work
        **({'passing': True} if getattr(stop, 'passing', False) else {}),
        # the shots of this ZIP that are here already with other files (their new version waits in jobs/.incoming)
        **({'conflicts': list(stop.conflicts)} if getattr(stop, 'conflicts', None) else {}),
    }


MARK_REQUEST = 'mark-request.json'


def write_whole(path, value):
    part = path.with_name(path.name + '.part')
    with part.open('w', encoding='utf-8') as f:
        json.dump(value, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    part.replace(path)


def swap(bundle, staging):
    from model3d_studio import recovery, update

    new = Path(staging).resolve()
    if new.parent != bundle.app.resolve() or not new.name.startswith('.update-') or not new.is_dir():
        return {
            'ok': False,
            'code': 'bad-folder',
            'zh': '更新文件夹不对。',
            'en': 'Not an update folder of this Studio.',
            'details': str(new),
        }
    if not hasattr(update, '_replace') or not hasattr(recovery, 'exclusive'):
        return {
            'ok': False,
            'code': 'no-swap',
            'zh': '这个 Studio 不能这样更新。',
            'en': 'This Studio cannot swap its parts this way.',
        }
    bundle.settings.mkdir(parents=True, exist_ok=True)
    try:
        lock = recovery.exclusive(bundle.app)
        lock.__enter__()
    except OSError:
        return {
            'ok': False,
            'code': 'busy',
            'zh': 'Ybtianke Studio 正在更新，请关闭它后再试。',
            'en': 'Ybtianke Studio is updating itself. Close it and try again.',
        }
    try:
        update._replace(bundle.app, new)
    finally:
        lock.__exit__(None, None, None)
    return {'ok': True}


def mark(bundle, job, to, only_request, expected=None):
    request = job.work_dir / MARK_REQUEST
    path = upload.finished_zip(bundle, job, verify=True)
    asked = jobs.read_json(request, None) if request.exists() else None
    if only_request and isinstance(asked, dict):
        expected = asked.get('sha256')
    digest = (job.state.get('last') or {}).get('zip_sha256')
    changed = {'ok': False, 'zh': 'ZIP 已改变。', 'en': 'The ZIP changed. Check the delivery status in Studio.'}
    if not path or (expected and digest != expected):
        return changed
    if only_request:
        # a request left while Studio held the shot: only for the ZIP it was asked for
        if not (
            path
            and isinstance(asked, dict)
            and asked.get('zip') == path.name
            and asked.get('stamp') == upload._stamp(path)
        ):
            request.unlink(missing_ok=True)
            return {
                'ok': False,
                'zh': 'ZIP 已经重新生成，标记作废。',
                'en': 'The ZIP was made again since; the mark is dropped.',
                'details': job.package,
            }
        to = asked.get('to') or to
    try:
        hold = storage.writer(job)
        hold.__enter__()
    except (Stop, OSError):
        # open in Studio: its state.json is Studio's while it holds the shot; the mark waits beside it
        stamp = upload._stamp(path)
        at = datetime.datetime.now().strftime('%Y-%m-%d %H:%M')
        write_whole(request, {'zip': path.name, 'stamp': stamp, 'sha256': digest, 'at': at, 'to': to})
        return {'ok': True, 'at': at, 'requested': True}
    try:
        if (job.state.get('last') or {}).get('zip_sha256') != digest or upload.finished_zip(bundle, job) != path:
            return changed
        upload.mark(bundle, job, True, to=to)
        request.unlink(missing_ok=True)
    finally:
        hold.__exit__(None, None, None)
    return {'ok': True, 'at': upload.uploaded(bundle, job), 'requested': False}


def unmark(bundle, job, digest):
    if (job.state.get('last') or {}).get('zip_sha256') != digest:
        return {'ok': True, 'requested': False}  # checked again since: the mark is of another ZIP
    try:
        with storage.writer(job):
            upload.mark(bundle, job, False)
            (job.work_dir / MARK_REQUEST).unlink(missing_ok=True)
    except (Stop, OSError):
        (job.work_dir / MARK_REQUEST).unlink(missing_ok=True)
        return {'ok': True, 'requested': True}
    return {'ok': True, 'requested': False}


def main(command, args):
    bundle = Bundle(root)
    if command == 'swap':
        return swap(bundle, args[0])
    jobs.know_versions(bundle)
    if command == 'drives':
        return {'ok': True, 'drives': upload.drives()}
    if command == 'import':
        dest = Path(args[1]).resolve()
        allowed = [Path(bundle.jobs).resolve(), (root / 'tmp').resolve()]
        if not any(dest == top or top in dest.parents for top in allowed):
            return {
                'ok': False,
                'zh': '目标文件夹不在 Studio 的文件夹里。',
                'en': 'The folder is not inside Studio\'s jobs or tmp.',
                'details': str(dest),
            }
        dest.mkdir(parents=True, exist_ok=True)
        made, there = jobs.import_zip(Path(args[0]), dest)
        return {'ok': True, 'made': made, 'there': there}
    unpacked = {}
    found, errors = jobs.load_all(bundle.jobs, unpacked)
    if command == 'unpack':
        # 'unpacked': which shots each ZIP made, so the app never has to guess which new shot came from its download
        return {
            'ok': True,
            'jobs': [j.package for j in found],
            'unpacked': unpacked,
            'errors': [{'zip': name, **stopped(stop)} for name, stop in errors],
        }
    if command == 'hand-in':
        drive = args[0].rstrip('\\/') + '\\'
        # the shots the person saw in the list: also one the website has already, when it was asked for by name
        named = args[1:]
        waiting = [
            j
            for j in found
            if j.status == jobs.READY
            and upload.finished_zip(bundle, j)
            and (j.package in named if named else not upload.uploaded(bundle, j))
        ]
        done = upload.to_usb(bundle, waiting, drive)
        copied = {p for p, _ in done}
        return {
            'ok': True,
            'done': [{'package': p, 'what': what} for p, what in done],
            'left': [p for p in named if p not in copied],
            'folder': str(Path(drive) / upload.HAND_IN),
        }
    if command == 'unmark':
        job = next((j for j in found if j.package == args[0]), None)
        return (
            unmark(bundle, job, args[1])
            if job
            else {'ok': False, 'zh': '没有这个镜头。', 'en': 'There is no such shot.'}
        )
    if command == 'mark':
        package, to = args[0], (args[1] if len(args) > 1 else 'website')
        job = next((j for j in found if j.package == package), None)
        if job is None or not upload.finished_zip(bundle, job, verify=True):
            if job is not None and len(args) > 2 and args[2] == 'request':
                (job.work_dir / MARK_REQUEST).unlink(missing_ok=True)
            return {
                'ok': False,
                'zh': '找不到这个镜头已通过的 ZIP。',
                'en': 'No passed ZIP of this shot was found.',
                'details': package,
            }
        mode = args[2] if len(args) > 2 else ''
        return mark(bundle, job, to, mode == 'request', None if mode == 'request' else mode)
    return {'ok': False, 'zh': '未知命令', 'en': 'unknown command', 'details': command}


try:
    answer(main(sys.argv[2], sys.argv[3:]))
except Stop as stop:
    answer(stopped(stop))
except Exception as exc:  # noqa: BLE001 - the app shows it
    answer(
        {'ok': False, 'zh': '出错了。', 'en': 'Something went wrong.', 'details': f'{type(exc).__name__}: {exc}'[:2000]}
    )
