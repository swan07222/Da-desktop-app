"""The full check: pack a copy of the work, name the people, run the client's checker with the rebuild test, and put a ZIP in
finished/ only when it passed. Anything that stopped early or left a check out is "unfinished", never "passed"."""

from __future__ import annotations

import contextlib
import datetime
import importlib.util
import shutil

from . import jobs, nowfile, setup_scene, storage, versions
from .jobs import Job, read_json, sha256, write_json
from .packcheck import Cancelled, Stop, Tools, deliver, new_folder, pack_and_check, remove_folder

PASSED, PROBLEMS, UNFINISHED, CANCELLED = 'passed', 'problems', 'unfinished', 'cancelled'
# Findings by which the checker says it could not look at something. alignment_unverified is not here: this tool ships no person
# segmentation, and the tasker compares the outline by eye instead.
LEFT_OUT = {'decode_failed', 'bones_unprobed', 'no_character', 'rebuild_skipped', 'rebuild_unverified'}


def judge(answer):
    """(outcome, [what was left out]) of the checker's answer"""
    if answer.fails or answer.item.get('machine_status') == 'failed':
        return PROBLEMS, []
    left = [f"{f['id']}：{f['msg']}" for f in answer.findings if f['id'] in LEFT_OUT]
    left += [str(x) for x in answer.item.get('incomplete_reasons') or []]
    if answer.raw.get('machine_status') not in (None, answer.item.get('machine_status')):
        left.append('conflicting machine status')
    if answer.rebuild.get('consistent') is False:
        left.append('rebuild: inconsistent')
    if not answer.rebuild.get('compared'):
        left.append('rebuild: not compared')
    return (PASSED if answer.passed and not left else UNFINISHED), left


def blend_series(bundle, blend):
    """'5.3' of a .blend, read by the packer's own reader"""
    spec = importlib.util.spec_from_file_location(
        '_model3d_blender_runtime', bundle.skills / 'white-model-reference-pack/scripts/blender_runtime.py'
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    found = module.blend_version(blend)
    return f'{found[0]}.{found[1]}' if found else None


def check_series(bundle, blend):
    have, want = blend_series(bundle, blend), '.'.join(bundle.version['blender'].split('.')[:2])
    if have is None:
        raise Stop(
            '工程文件已损坏。请回到更早的保存，或向分发人员重新要一份。',
            'The work file is damaged. Go back to an earlier save, or ask your coordinator for a new copy.',
        )
    if have != want:
        raise Stop(
            f'这个工程是 Blender {have} 做的，本工具用的是 {want}。请向分发人员要 {want} 的起始文件。',
            f'This file was made with Blender {have}; this tool uses {want}. Ask your coordinator for a {want} starter file.',
        )


def _space(bundle, video, facts):
    # rendered pictures, then the package four times over (payload, ZIP, read back, checker's copy)
    need = facts['frames'] * facts['width'] * facts['height'] * 2 + video.stat().st_size * 10 + 1024**3
    if shutil.disk_usage(bundle.temp).free < need:
        raise Stop(
            f'磁盘空间不够，这次检查约需 {need / 1024**3:.1f} GB。',
            f'Not enough free disk space: this check needs about {need / 1024**3:.1f} GB.',
        )


def full_check(bundle, job, *, leased=False, expected=None, **options):
    result = None
    nowfile.tell(checking=True)  # the app may show that a check runs (Studio's window only)
    try:
        with contextlib.nullcontext() if leased else storage.writer(job):
            if expected is not None and job.stamp() != expected:
                raise Stop('镜头已改变，请重新加入队列。', 'Shot changed since queueing. Queue this version again.')
            result = _full_check(bundle, job, **options)
            return result
    finally:
        done = nowfile.check_of(result) if result and result.get('outcome') != CANCELLED else None
        nowfile.tell(checking=False, **({'check': done} if done else {}))


def _full_check(bundle, job, *, links=None, ask=None, progress=None, cancelled=None, finished=None):
    """Check the job's work. Returns the result, also kept in work/checks/<time>/result.json.
    ask(characters) -> {character: person in the video}; the answers are kept with the job. finished: another folder for the ZIP."""
    began = datetime.datetime.now()
    bundle.temp.mkdir(parents=True, exist_ok=True)
    result = {
        'package': job.package,
        'started': began.isoformat(timespec='seconds'),
        'outcome': UNFINISHED,
        'score': None,
        'findings': [],
        'left_out': [],
    }
    temp = lock = None
    stamp = None

    def unchanged():
        if cancelled and cancelled():
            raise Cancelled()
        if job.stamp() != stamp:
            raise Stop(
                '检查期间工程、原片或人物名称有改动，请重新检查。',
                'The scene, video or names changed during the check. Check again.',
            )

    def ask_and_keep(characters):
        given = ask(characters) if ask else None
        if given:
            unchanged()
            job.save_state(links=given)
            stamp['links'] = given
        return given

    try:
        blend = job.open_copy()
        versions.label_newest(
            job, 'check'
        )  # the save the tool made just before this check says so in the list of earlier saves
        if links is not None and links != job.state.get('links'):
            job.save_state(links=links)
        stamp = job.stamp()
        if finished is None:
            storage.recover_delivery(job, bundle.finished)
            storage.reconcile(bundle, job)
        temp = new_folder(bundle.temp)
        lock = (temp / 'running').open('w')
        job.save_state(running=temp.name)
        tools = Tools(
            skills=bundle.skills,
            python=str(bundle.python),
            blender=str(bundle.blender),
            ffmpeg=str(bundle.ffmpeg),
            ffprobe=str(bundle.ffprobe),
            env=bundle.env(temp),
            progress=progress,
            cancelled=cancelled,
        )
        tools.tell('copy')
        job.verify_video()
        copy = temp / 'in' / f'{job.package}.blend'
        copy.parent.mkdir()
        shutil.copyfile(blend, copy)
        unchanged()
        check_series(bundle, copy)
        facts = setup_scene.probe_video(tools, job.video, temp / 'video.log')
        _space(bundle, job.video, facts)
        setup_scene.exact_speed(tools, copy, facts['rate'], temp / 'speed.log')
        package, answer = pack_and_check(
            tools,
            copy,
            job.package,
            temp,
            options={'source': job.video},
            frames=facts['frames'],
            links=stamp['links'],
            ask=ask_and_keep,
        )
        result.update(
            machine_status=answer.item.get('machine_status'),
            score=answer.item.get('score'),
            characters=answer.characters,
            findings=answer.findings,
            rebuild=answer.rebuild,
            names_needed=answer.needs_names,
        )
        result['outcome'], result['left_out'] = judge(answer)
        keep = job.work_dir / 'checks' / temp.name
        keep.mkdir(parents=True)
        for name in ('raw.qc.json', 'report.md', 'result.json'):
            with contextlib.suppress(OSError):
                shutil.copyfile(answer.report_dir / name, keep / f'checker-{name}')
        if result['outcome'] == PASSED:
            tools.tell('deliver')
            folder = finished or bundle.finished
            folder.mkdir(parents=True, exist_ok=True)
            target = folder / f"{job.package}{'-repair' if job.fix else ''}.zip"
            unchanged()
            staged = temp / 'delivery' / target.name
            deliver(package, answer, staged)
            digest, size = sha256(staged), staged.stat().st_size
            unchanged()
            result.update(zip=target.name, zip_sha256=digest, zip_bytes=size, mended=bool(answer.mended))
            record = {k: result[k] for k in ('outcome', 'score', 'zip', 'zip_sha256', 'zip_bytes')}
            write_json(keep / 'result.json', result)
            unchanged()
            storage.publish(job, staged, target, dict(record, check=temp.name, stamp=stamp))
            from . import upload

            upload.remember(target, digest)  # read here, in the check's thread: Blender need not read the ZIP again
    except Cancelled:
        result['outcome'] = CANCELLED
    except Stop as stop:
        result.update(outcome=UNFINISHED, zh=stop.zh, en=stop.en, details=stop.details)
    except OSError as exc:
        full = getattr(exc, 'winerror', None) in (39, 112) or exc.errno == 28
        zh, en = (
            (
                '磁盘满了，检查没有完成。请空出空间后再检查一次。',
                'The disk is full, so the check did not finish. Free some space and check again.',
            )
            if full
            else (
                '文件读写出错，检查没有完成。请再检查一次。',
                'A file could not be read or written, so the check did not finish. Check again.',
            )
        )
        result.update(outcome=UNFINISHED, zh=zh, en=en, details=f'{type(exc).__name__}: {exc}')
    finally:
        if lock:
            lock.close()
        result['seconds'] = round((datetime.datetime.now() - began).total_seconds(), 1)
        if temp:
            if finished is None and result['outcome'] not in (PASSED, CANCELLED):
                with contextlib.suppress(OSError):
                    if not (job.work_dir / 'publishing.json').exists():
                        storage.archive(bundle, job)
            _keep(job, temp, result, stamp)
            with contextlib.suppress(OSError):
                if finished is None:
                    storage.reconcile(bundle, job)
                storage.prune(job)
            remove_folder(temp)
    return result


def _keep(job, temp, result, stamp):
    """The result and the logs stay with the job, the rest of the work folder goes. A full disk must not hide the result itself"""
    with contextlib.suppress(OSError):
        keep = job.work_dir / 'checks' / temp.name
        for log in temp.rglob('*.log'):
            if log.stat().st_size and 'native-temp' not in log.parts:
                target = keep / 'logs' / '-'.join(log.relative_to(temp).parts[-2:])
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(log, target)
        if not (job.work_dir / 'publishing.json').exists():
            write_json(keep / 'result.json', result)
    with contextlib.suppress(OSError, Stop), jobs.STATE_LOCK:  # Stop: a damaged state.json is not written over
        state = {k: v for k, v in job.state.items() if k != 'running'}
        if result['outcome'] not in (CANCELLED, PASSED) and not (job.work_dir / 'publishing.json').exists():
            state['last'] = {
                'check': temp.name,
                'outcome': result['outcome'],
                'score': result['score'],
                'stamp': stamp,
                'zip': result.get('zip'),
                'zip_sha256': result.get('zip_sha256'),
                'zip_bytes': result.get('zip_bytes'),
            }
        job.write_state(state)


def history(job, limit=8):
    """The scores of this shot's checks that gave one, oldest first (the last few): 'Check 3: 4.5 (+0.5)'. A check that was cut off, or
    did not finish, has none"""
    found = []
    for file in (job.work_dir / 'checks').glob('*/result.json'):
        result = read_json(file, {})
        score = result.get('score')
        if (
            result.get('outcome') in (PASSED, PROBLEMS)
            and isinstance(score, (int, float))
            and not isinstance(score, bool)
        ):
            found.append((str(result.get('started', '')), float(score)))
    return [score for _, score in sorted(found)][-limit:]


def recover(bundle):
    """After a crash or a power cut: clear what unfinished checks left. Returns the packages whose check was cut off"""
    cut = []
    for temp in sorted(bundle.temp.glob('[0-9]*')) if bundle.temp.is_dir() else []:
        try:
            (temp / 'running').unlink(missing_ok=True)
        except PermissionError:
            continue  # Windows holds the file of a check that is still running
        remove_folder(temp)
    for part in bundle.finished.glob('*.part'):
        part.unlink(missing_ok=True)
    for file in bundle.jobs.glob('*/work/state.json'):
        state = read_json(file, {})
        interrupted = state.get('running') and not (bundle.temp / str(state['running'])).exists()
        if not interrupted and state.get('running'):
            continue
        if not (interrupted or (file.parent / 'publishing.json').exists() or (state.get('last') or {}).get('zip')):
            continue
        job = Job(file.parent.parent)
        try:
            with storage.writer(job):
                storage.recover_delivery(job, bundle.finished)
                if interrupted:
                    with jobs.STATE_LOCK:
                        job.write_state({k: v for k, v in job.state.items() if k != 'running'})
                    cut.append(job.package)
                storage.reconcile(bundle, job)
        except (Stop, OSError):
            continue
    return cut
