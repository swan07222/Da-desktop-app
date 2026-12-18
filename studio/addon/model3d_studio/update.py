"""Offline update: a studio-update-x.y.z.zip put into the tool folder replaces the add-on, the checker skills and the other small
parts of app/, never Blender or FFmpeg. It is used only when its signature is good for the public key below (build.py signs it
with a secret key that never goes into the tool) and every file has the hash the signed list gives. The version before stays in
app/previous, so "Go back" can return to it.

  studio-update-x.y.z.zip
    update.json   {schema, version, blender, ffmpeg, files: {path under app/: sha256}}
    update.sig    the Ed25519 signature of update.json's bytes, in hex
    app/...       the files
"""
from __future__ import annotations

import json
import re
import shutil
import stat
import zipfile
from pathlib import Path

from . import signature, recovery
from .jobs import read_json, safe_parts, sha256, write_json
from .packcheck import Stop

PUBLIC_KEY = bytes.fromhex('c7f9f2ac4818de43b7d7923ddfeb8275c9de44e261486e0a6f8312c30422f171')
NAME_RE = re.compile(r'studio-update-(\d+)\.(\d+)\.(\d+)\.zip', re.I)
# what an update may replace: whole folders (files it does not hold go) and single files.
# Never add a name here: tools already handed out check updates with their own copy of this list and refuse any other name.
# New parts go inside one of these folders (the model library is in addon/library).
FOLDERS = ('addon', 'skills', 'scripts', 'sample', 'guide')
FILES = ('studio.py', 'version.json', 'SOURCES.txt')
MAX_FILES, MAX_BYTES = 20000, 2 * 1024 ** 3
PREVIOUS, STAGING, UNDO = 'previous', '.update-new', '.update-old'


def numbers(text):
    return tuple(int(x) for x in re.findall(r'\d+', str(text or '')))


def allowed(rel):
    parts = rel.split('/')
    return (len(parts) == 1 and parts[0] in FILES) or (len(parts) > 1 and parts[0] in FOLDERS)


class Found:
    """An update file and what was found about it: version, or why it cannot be used"""

    def __init__(self, file, version='', problem=None, plan=None):
        self.file, self.version, self.problem, self.plan = Path(file), version, problem, plan

    @property
    def usable(self):
        return self.problem is None


def read(bundle, file):
    """Check an update file without unpacking it. Raises Stop when it cannot be used"""
    try:
        archive = zipfile.ZipFile(file)
    except (OSError, zipfile.BadZipFile) as exc:
        raise Stop('更新文件打不开，请重新复制一份。', 'The update file cannot be opened. Copy it again.', str(exc)) from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_BYTES:
            raise Stop('更新文件太大，不能使用。', 'The update file is too large to use.')
        try:
            listed = archive.read('update.json')
            signed = bytes.fromhex(archive.read('update.sig').decode('ascii').strip())
        except (KeyError, ValueError, UnicodeDecodeError) as exc:
            raise Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', str(exc)) from exc
        if not signature.verify(PUBLIC_KEY, listed, signed):
            raise Stop('更新文件的签名不对，不是正式的更新，不能使用。', 'The update file is not signed by Ybtianke, so it cannot be used.')
        try:
            facts = json.loads(listed.decode('utf-8'))
        except ValueError as exc:
            raise Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', str(exc)) from exc
        files = facts.get('files') if isinstance(facts, dict) else None
        if facts.get('schema') != 1 or not isinstance(files, dict) or not files or not all(isinstance(v, str) and re.fullmatch(r'[0-9a-f]{64}', v) for v in files.values()):
            raise Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', 'update.json')
        for rel in files:
            if safe_parts(rel) is None or not allowed(rel):
                raise Stop('更新文件想改动不该改动的文件，不能使用。', 'The update file would change files it must not change, so it cannot be used.', rel)
        if 'version.json' not in files:
            raise Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', 'version.json')
        here = bundle.version
        if str(facts.get('blender')) != str(here.get('blender')) or str(facts.get('ffmpeg')) != str(here.get('ffmpeg')):
            raise Stop(f"这个更新要配 Blender {facts.get('blender')}，这个工具是 Blender {here.get('blender')}。请下载完整的新工具。",
                       f"This update needs Blender {facts.get('blender')}; this tool has Blender {here.get('blender')}. Download the whole new tool.")
        entries = {}
        for info in infos:
            if info.is_dir() or info.filename in ('update.json', 'update.sig'):
                continue
            parts = safe_parts(info.filename)
            if parts is None or parts[0] != 'app' or stat.S_ISLNK(info.external_attr >> 16):
                raise Stop('更新文件里有不安全的文件名，不能使用。', 'The update file holds an unsafe file name, so it cannot be used.', info.filename)
            rel = '/'.join(parts[1:])
            if rel not in files or rel.casefold() in {k.casefold() for k in entries}:
                raise Stop('更新文件里有签名之外的文件，不能使用。', 'The update file holds a file that is not signed, so it cannot be used.', info.filename)
            entries[rel] = info
        if set(entries) != set(files):
            raise Stop('更新文件不完整，请重新复制一份。', 'The update file is not complete. Copy it again.', ', '.join(sorted(set(files) - set(entries))[:5]))
        return str(facts.get('version', '')), files


def look(bundle):
    """The update files in the tool folder, newest first; the first usable one newer than this tool is offered"""
    found = []
    for file in sorted(bundle.root.glob('studio-update-*.zip'), key=lambda p: numbers(p.name), reverse=True):
        if not NAME_RE.fullmatch(file.name) or not file.is_file():
            continue
        try:
            version, files = read(bundle, file)
        except Stop as stop:
            found.append(Found(file, '.'.join(map(str, numbers(file.name))), stop))
            continue
        found.append(Found(file, version, None, files))
    return found


def offered(bundle):
    """The update to install, or None"""
    mine = numbers(bundle.version.get('tool'))
    return next((f for f in look(bundle) if f.usable and numbers(f.version) > mine), None)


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

    if undo.exists() or spare.exists():
        raise Stop('检测到中断的更新，请保留备份并联系分发人员。',
                   'An interrupted update needs recovery. Keep the backups and contact the coordinator.')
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
            raise Stop('更新恢复中断，请保留所有文件并联系分发人员。',
                       'Recovery was interrupted. Keep all files and contact your coordinator.', str(rollback)) from exc
        raise Stop('更新没有完成，工具保持原来的版本。请关掉工具后再试。',
                   'The update did not finish. Both versions were preserved. Close Studio and try again.', str(exc)) from exc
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
            raise Stop('请关闭其他窗口后重试。保留备份。', 'Close other windows and retry. Preserve backups.', str(exc)) from exc
    return invoke


@locked
def install(bundle, found):
    """Unpack, check every file again, then move the old version to app/previous and the new one in. All or nothing"""
    version, files = read(bundle, found.file)
    if numbers(version) <= numbers(bundle.version.get('tool')):
        raise Stop('这个版本不是更新版本。', 'This version is not newer than the installed one.')
    app = bundle.app
    if (app / UNDO).exists() or (app / '.update-spare').exists():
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
        raise Stop('更新没有装上：磁盘满了或文件夹不能写。', 'The update was not installed: the disk is full or the folder cannot be written.', str(exc)) from exc
    except Stop:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    _replace(app, staging)
    write_json(bundle.settings / 'update.json', {'installed': version, 'from': previous(bundle)})
    return version


@locked
def go_back(bundle):
    """Switch directly with the backup so failed swaps leave it in place."""
    back = previous(bundle)
    if not back:
        raise Stop('没有可以回去的版本。', 'There is no earlier version to go back to.')
    _replace(bundle.app, bundle.app / PREVIOUS)
    write_json(bundle.settings / 'update.json', {'installed': back, 'went_back': True})
    return back
