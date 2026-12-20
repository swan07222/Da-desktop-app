"""Offline update: a studio-update-x.y.z.zip put into the tool folder replaces the add-on, the checker skills and the other small
parts of app/, never Blender or FFmpeg. It is used only when its signature is good for one of the trusted public keys below (build.py signs
it with a secret key that never goes into the tool) and every file has the hash the signed list gives. The version before stays in
app/previous, so "Go back" can return to it; the version gone back from is not offered again until its file is copied in anew.
Key rotation: studio/docs/update-key-rotation.md.

  studio-update-x.y.z.zip
    update.json   {schema, version, blender, ffmpeg, files: {path under app/: sha256}, key?: key id, commit?: source commit}
    update.sig    the Ed25519 signature of update.json's bytes, in hex
    app/...       the files
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import re
import shutil
import stat
import zipfile
from pathlib import Path

from . import fsutil, signature, recovery
from .jobs import read_json, safe_parts, sha256, write_json
from .packcheck import Stop

PUBLIC_KEY = bytes.fromhex('c7f9f2ac4818de43b7d7923ddfeb8275c9de44e261486e0a6f8312c30422f171')
# Every key an update may be signed with: {key id: public key}. A new key is added here (and shipped in an update signed with the old
# one) before builds are signed with it; a key is removed only when no tool in use still needs it. Tools before 0.8.2 know only
# PUBLIC_KEY. See studio/docs/update-key-rotation.md.
TRUSTED = {'2026-1': PUBLIC_KEY}
NAME_RE = re.compile(r'studio-update-(\d+)\.(\d+)\.(\d+)\.zip', re.I)
# what an update may replace: whole folders (files it does not hold go) and single files.
# Never add a name here: tools already handed out check updates with their own copy of this list and refuse any other name.
# New parts go inside one of these folders (the model library is in addon/library).
FOLDERS = ('addon', 'skills', 'scripts', 'sample', 'guide')
FILES = ('studio.py', 'version.json', 'SOURCES.txt')
MAX_FILES, MAX_BYTES = 20000, 2 * 1024**3
PREVIOUS, STAGING, UNDO = 'previous', '.update-new', '.update-old'


numbers = fsutil.version_key
VERSION_RE = re.compile(r'\d{1,4}\.\d{1,4}\.\d{1,4}')
MOST_VERSION_JSON = 4 * 1024**2


def signer(listed, signed):
    """The id of the trusted key that signed these bytes, or None"""
    for key_id, public in TRUSTED.items():
        if signature.verify(public, listed, signed):
            return key_id
    return None


def allowed(rel):
    parts = rel.split('/')
    return (len(parts) == 1 and parts[0] in FILES) or (len(parts) > 1 and parts[0] in FOLDERS)


class Found:
    """An update file and what was found about it: version, or why it cannot be used"""

    def __init__(self, file, version='', problem=None, plan=None, declined=False):
        self.file, self.version, self.problem, self.plan, self.declined = Path(file), version, problem, plan, declined

    @property
    def usable(self):
        return self.problem is None


def read(bundle, file):
    """Check an update file without unpacking it. Raises Stop when it cannot be used"""
    try:
        archive = zipfile.ZipFile(file)
    except (OSError, zipfile.BadZipFile) as exc:
        raise Stop(
            '更新文件打不开，请重新复制一份。', 'The update file cannot be opened. Copy it again.', str(exc)
        ) from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_BYTES:
            raise Stop('更新文件太大，不能使用。', 'The update file is too large to use.')
        try:
            listed = archive.read('update.json')
            signed = bytes.fromhex(archive.read('update.sig').decode('ascii').strip())
        except (KeyError, ValueError, UnicodeDecodeError) as exc:
            raise Stop(
                '更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', str(exc)
            ) from exc
        if signer(listed, signed) is None:
            raise Stop(
                '更新文件的签名不对，不是正式的更新，不能使用。',
                'The update file is not signed by Ybtianke, so it cannot be used.',
            )

        def incomplete(why):
            return Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', why)

        try:
            facts = json.loads(listed.decode('utf-8'))
        except (ValueError, UnicodeDecodeError) as exc:
            raise incomplete(str(exc)) from exc
        # signed, yet still checked for its form: a build with a mistake must be refused, never crash the window
        if not isinstance(facts, dict):
            raise incomplete('update.json')
        files = facts.get('files')
        if (
            facts.get('schema') != 1
            or not isinstance(files, dict)
            or not files
            or not all(
                isinstance(k, str) and isinstance(v, str) and re.fullmatch(r'[0-9a-f]{64}', v) for k, v in files.items()
            )
        ):
            raise incomplete('update.json')
        if not isinstance(facts.get('version'), str) or not VERSION_RE.fullmatch(facts['version']):
            raise incomplete('update.json: version')
        for rel in files:
            if safe_parts(rel) is None or not allowed(rel):
                raise Stop(
                    '更新文件想改动不该改动的文件，不能使用。',
                    'The update file would change files it must not change, so it cannot be used.',
                    rel,
                )
        # every part an update replaces must be in it: a part left out would be deleted with the version before
        missing = [name for name in FOLDERS if not any(rel.startswith(name + '/') for rel in files)] + [
            name for name in FILES if name not in files
        ]
        if missing:
            raise incomplete(', '.join(missing))
        here = bundle.version
        if str(facts.get('blender')) != str(here.get('blender')) or str(facts.get('ffmpeg')) != str(here.get('ffmpeg')):
            raise Stop(
                f"这个更新要配 Blender {facts.get('blender')}，这个工具是 Blender {here.get('blender')}。请下载完整的新工具。",
                f"This update needs Blender {facts.get('blender')}; this tool has Blender {here.get('blender')}. Download the whole new tool.",
            )
        entries, folded = {}, set()
        for info in infos:
            if info.is_dir() or info.filename in ('update.json', 'update.sig'):
                continue
            parts = safe_parts(info.filename)
            if parts is None or parts[0] != 'app' or stat.S_ISLNK(info.external_attr >> 16):
                raise Stop(
                    '更新文件里有不安全的文件名，不能使用。',
                    'The update file holds an unsafe file name, so it cannot be used.',
                    info.filename,
                )
            rel = '/'.join(parts[1:])
            if rel not in files or rel.casefold() in folded:
                raise Stop(
                    '更新文件里有签名之外的文件，不能使用。',
                    'The update file holds a file that is not signed, so it cannot be used.',
                    info.filename,
                )
            entries[rel] = info
            folded.add(rel.casefold())
        if set(entries) != set(files):
            raise incomplete(', '.join(sorted(set(files) - set(entries))[:5]))
        # the version.json it brings must be the version the signed list names, for the same Blender and FFmpeg
        info = entries['version.json']
        if info.file_size > MOST_VERSION_JSON:
            raise incomplete('version.json')
        try:
            data = archive.read(info)
            shipped = json.loads(data.decode('utf-8-sig'))
        except (OSError, ValueError, UnicodeDecodeError, zipfile.BadZipFile, RuntimeError, EOFError) as exc:
            raise incomplete(f'version.json: {exc}') from exc
        if hashlib.sha256(data).hexdigest() != files['version.json']:
            raise Stop('更新文件已损坏，请重新复制一份。', 'The update file is damaged. Copy it again.', 'version.json')
        if not isinstance(shipped, dict) or [str(shipped.get(k)) for k in ('tool', 'blender', 'ffmpeg')] != [
            str(facts.get(k)) for k in ('version', 'blender', 'ffmpeg')
        ]:
            raise incomplete('version.json does not match update.json')
        return facts['version'], files


def _identity(file):
    """[name, size, time the file was made here]: a copy of the same update put in the folder again has another. (Windows keeps the
    creation time of a file copied over one of the same name, so the message asks to delete the old file first)"""
    info = Path(file).stat()
    made = getattr(info, 'st_birthtime_ns', None) or info.st_ctime_ns
    return [Path(file).name, info.st_size, made]


def declined(bundle):
    """{'version', 'files': [identity]} of the update gone back from, or {}"""
    value = read_json(bundle.settings / 'update.json', {}).get('declined')
    return value if isinstance(value, dict) and isinstance(value.get('files'), list) else {}


def _declined_now(bundle, gone):
    """go_back() leaves version gone: the update files of that version now in the folder are not offered again"""
    files = []
    for file in bundle.root.glob('studio-update-*.zip'):
        if NAME_RE.fullmatch(file.name) and numbers(file.name) == numbers(gone):
            with contextlib.suppress(OSError):
                files.append(_identity(file))
    return {'version': str(gone), 'files': files}


def look(bundle, declined_too=False):
    """The update files in the tool folder, newest first; the first usable one newer than this tool is offered. An update gone back
    from (go_back) is listed with a problem that says so, unless declined_too: it is offered again when its file is copied in anew"""
    found = []
    refused = declined(bundle)
    for file in sorted(bundle.root.glob('studio-update-*.zip'), key=lambda p: numbers(p.name), reverse=True):
        if not NAME_RE.fullmatch(file.name) or not file.is_file():
            continue
        try:
            version, files = read(bundle, file)
        except Stop as stop:
            found.append(Found(file, '.'.join(map(str, numbers(file.name))), stop))
            continue
        try:
            was_declined = (
                not declined_too and refused.get('version') == version and _identity(file) in refused['files']
            )
        except OSError:
            was_declined = False
        if was_declined:
            found.append(
                Found(
                    file,
                    version,
                    Stop(
                        f'你已经从 {version} 回到了上一个版本，所以不再提供这个更新。要再装它，请先删掉工具文件夹里的这个更新文件，再重新复制进来。',
                        f'You went back from {version}, so this update is not offered again. To install it after all, delete this update file from the tool folder, then copy it in again.',
                    ),
                    files,
                    declined=True,
                )
            )
            continue
        found.append(Found(file, version, None, files))
    return found


def offered(bundle, declined_too=False):
    """The update to install, or None. declined_too: also the one gone back from (an explicit request, as studio.bat update)"""
    mine = numbers(bundle.version.get('tool'))
    return next((f for f in look(bundle, declined_too) if f.usable and numbers(f.version) > mine), None)


def previous(bundle):
    """The version kept by the last update ('' when none)"""
    facts = read_json(bundle.app / PREVIOUS / 'version.json', {})
    return str(facts.get('tool', '')) if facts.get('blender') == bundle.version.get('blender') else ''


def _replace(app, new):
    """Record every successful rename. Reverse in order, including the backup,
    so an error during Go back never deletes the selected version."""
    undo, previous, spare = app / UNDO, app / PREVIOUS, app / '.update-spare'
    recovery.recover(app)
    moved = []

    def move(source, target):
        if source.exists():
            moved.append((source.relative_to(app).as_posix(), target.relative_to(app).as_posix()))
            recovery.record(app, moved)
            source.rename(target)

    if spare.exists() and not (app / recovery.JOURNAL).exists():
        recovery._drop_spare(app)  # left by a committed swap whose clean-up Windows refused at that moment
    if undo.exists() or spare.exists():
        raise Stop(
            '检测到中断的更新，请保留备份并联系分发人员。',
            'An interrupted update needs recovery. Keep the backups and contact the coordinator.',
        )
    try:
        recovery.record(app, [])
        undo.mkdir()
        for name in (*FOLDERS, *FILES):
            move(app / name, undo / name)
        for name in (*FOLDERS, *FILES):
            move(new / name, app / name)
        move(previous, spare)
        move(undo, previous)
        recovery.record(app, moved, True)
    except OSError as exc:
        try:
            recovery.recover(app)
        except OSError as rollback:
            raise Stop(
                '更新恢复中断，请保留所有文件并联系分发人员。',
                'Recovery was interrupted. Keep all files and contact your coordinator.',
                str(rollback),
            ) from exc
        raise Stop(
            '更新没有完成，工具保持原来的版本。请关掉工具后再试。',
            'The update did not finish. Both versions were preserved. Close Studio and try again.',
            str(exc),
        ) from exc
    # committed: the new version is in place. Cleaning up is best effort, and a failure here never reports the update as failed
    # (recover() at the next start, or before the next swap, finishes it)
    with contextlib.suppress(OSError, ValueError):
        recovery.recover(app)
    if new != previous:
        shutil.rmtree(new, ignore_errors=True)


def locked(func):
    def invoke(bundle, *args, **kwargs):
        bundle.settings.mkdir(parents=True, exist_ok=True)
        try:
            with recovery.exclusive(bundle.app):
                recovery.recover(bundle.app)
                return func(bundle, *args, **kwargs)
        except (OSError, ValueError) as exc:
            raise Stop(
                '请关闭其他窗口后重试。保留备份。', 'Close other windows and retry. Preserve backups.', str(exc)
            ) from exc

    return invoke


@locked
def install(bundle, found):
    """Unpack, check every file again, then move the old version to app/previous and the new one in. All or nothing"""
    version, files = read(bundle, found.file)
    if numbers(version) <= numbers(bundle.version.get('tool')):
        raise Stop('这个版本不是更新版本。', 'This version is not newer than the installed one.')
    app = bundle.app
    if (app / recovery.SPARE).exists() and not (app / recovery.JOURNAL).exists():
        recovery._drop_spare(app)
    if (app / UNDO).exists() or (app / recovery.SPARE).exists():
        raise Stop('请保留备份并联系分发人员。', 'Keep the interrupted update backups and contact your coordinator.')
    staging = app / STAGING
    shutil.rmtree(staging, ignore_errors=True)
    try:
        with zipfile.ZipFile(found.file) as archive:
            for rel, want in files.items():
                target = staging.joinpath(*rel.split('/'))
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open('app/' + rel) as src, target.open('wb') as out:
                    shutil.copyfileobj(src, out, 1 << 20)
                if sha256(target) != want:
                    raise Stop('更新文件已损坏，请重新复制一份。', 'The update file is damaged. Copy it again.', rel)
    except OSError as exc:
        shutil.rmtree(staging, ignore_errors=True)
        raise Stop(
            '更新没有装上：磁盘满了或文件夹不能写。',
            'The update was not installed: the disk is full or the folder cannot be written.',
            str(exc),
        ) from exc
    except Stop:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    _replace(app, staging)
    with contextlib.suppress(
        OSError
    ):  # only a record: the update is in place (it also forgets an update gone back from)
        write_json(bundle.settings / 'update.json', {'installed': version, 'from': previous(bundle)})
    return version


@locked
def go_back(bundle):
    """Switch directly with the backup so failed swaps leave it in place."""
    back = previous(bundle)
    if not back:
        raise Stop('没有可以回去的版本。', 'There is no earlier version to go back to.')
    gone = str(bundle.version.get('tool', ''))
    _replace(bundle.app, bundle.app / PREVIOUS)
    # the version left is not offered again at once (that would undo the going back); a newer one, or this one copied in anew, is
    record = {'installed': back, 'went_back': True}
    if numbers(gone) > numbers(back):
        record['declined'] = _declined_now(bundle, gone)
    with contextlib.suppress(OSError):
        write_json(bundle.settings / 'update.json', record)
    return back
