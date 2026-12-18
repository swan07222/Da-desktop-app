# Run by the Model3D app (src/main/studio/studio.js) with Studio's own Python: python -I -s -c <this file> ROOT COMMAND [ARG...]
# It uses Studio's own modules (ROOT/app/addon/model3d_studio), so hand-in, the upload mark and the USB list work exactly as in
# Studio. Answers one line of JSON on stdout: {"ok": true, ...} or {"ok": false, "zh": ..., "en": ..., "details": ...}.
#   drives                     the USB sticks plugged in now
#   hand-in DRIVE [PACKAGE]    copy the passed ZIPs not handed in yet (or this shot's) onto the stick (upload.to_usb)
#   mark PACKAGE TO            mark the shot's finished ZIP as handed in (after the app uploaded it to the website)
#   unpack                     unpack the batch ZIPs in jobs (jobs.load_all); answers the ZIPs that could not be used
#   import ZIP DEST            unpack one shot ZIP into the folder DEST with Studio's own rules (jobs.import_zip): a shot the
#                              app took from the website to review (DEST: under tmp, then moved to jobs/.incoming/review-…)
#                              or to fix (DEST: jobs)
import contextlib
import json
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root / 'app' / 'addon'))
for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8', errors='replace')

from model3d_studio import jobs, storage, upload          # noqa: E402
from model3d_studio.bundle import Bundle                  # noqa: E402
from model3d_studio.packcheck import Stop                 # noqa: E402


def answer(value):
    print(json.dumps(value, ensure_ascii=False))


def stopped(stop):
    return {'ok': False, 'zh': getattr(stop, 'zh', str(stop)), 'en': getattr(stop, 'en', str(stop)), 'details': str(getattr(stop, 'details', '') or '')[:2000]}


def main(command, args):
    bundle = Bundle(root)
    jobs.know_versions(bundle)
    if command == 'drives':
        return {'ok': True, 'drives': upload.drives()}
    if command == 'import':
        dest = Path(args[1]).resolve()
        allowed = [Path(bundle.jobs).resolve(), (root / 'tmp').resolve()]
        if not any(dest == top or top in dest.parents for top in allowed):
            return {'ok': False, 'zh': '目标文件夹不在 Studio 的文件夹里。', 'en': 'The folder is not inside Studio\'s jobs or tmp.', 'details': str(dest)}
        dest.mkdir(parents=True, exist_ok=True)
        made, there = jobs.import_zip(Path(args[0]), dest)
        return {'ok': True, 'made': made, 'there': there}
    unpacked = {}
    found, errors = jobs.load_all(bundle.jobs, unpacked)
    if command == 'unpack':
        # 'unpacked': which shots each ZIP made, so the app never has to guess which new shot came from its download
        return {'ok': True, 'jobs': [j.package for j in found], 'unpacked': unpacked,
                'errors': [{'zip': name, **stopped(stop)} for name, stop in errors]}
    if command == 'hand-in':
        drive = args[0].rstrip('\\/') + '\\'
        only = args[1] if len(args) > 1 else ''
        waiting = [j for j in found if j.status == jobs.READY and upload.finished_zip(bundle, j) and not upload.uploaded(bundle, j)
                   and (not only or j.package == only)]
        done = upload.to_usb(bundle, waiting, drive)
        return {'ok': True, 'done': [{'package': p, 'what': what} for p, what in done], 'folder': str(Path(drive) / upload.HAND_IN)}
    if command == 'mark':
        package, to = args[0], (args[1] if len(args) > 1 else 'website')
        job = next((j for j in found if j.package == package), None)
        if job is None or not upload.finished_zip(bundle, job, verify=True):
            return {'ok': False, 'zh': '找不到这个镜头已通过的 ZIP。', 'en': 'No passed ZIP of this shot was found.', 'details': package}
        try:
            hold = storage.writer(job)
            hold.__enter__()
        except (Stop, OSError):
            hold = contextlib.nullcontext()      # open in Studio: its state file is still written whole
        try:
            upload.mark(bundle, job, True, to=to)
        finally:
            hold.__exit__(None, None, None)
        return {'ok': True, 'at': upload.uploaded(bundle, job)}
    return {'ok': False, 'zh': '未知命令', 'en': 'unknown command', 'details': command}


try:
    answer(main(sys.argv[2], sys.argv[3:]))
except Stop as stop:
    answer(stopped(stop))
except Exception as exc:                    # noqa: BLE001 - the app shows it
    answer({'ok': False, 'zh': '出错了。', 'en': 'Something went wrong.', 'details': f'{type(exc).__name__}: {exc}'[:2000]})
