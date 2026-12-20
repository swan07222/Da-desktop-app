"""Job folders: find them, unpack batch ZIPs into them, check what they say, and remember how far each one is.

A job folder comes from a USB stick: its job.json, its ZIPs and its files are not trusted. No path in them may leave the folder.
start.blend is never written to; the work is work/<package>.blend.
"""
from __future__ import annotations

import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import tempfile
import threading
import time
from types import SimpleNamespace
import zipfile
import uuid

from . import fsutil
from .packcheck import NAME_RE, Stop, split_name

SCHEMA = 1
VIDEO_TYPES = ('.mp4', '.mov', '.mkv', '.avi', '.m4v')
MAX_FILES, MAX_BYTES = 20000, 60 * 1024 ** 3
NEW, WORKING, PROBLEMS, READY, BROKEN = 'new', 'working', 'problems', 'ready', 'broken'
# job.json: key -> (type, smallest allowed)
NUMBERS = {'frames': (int, 1), 'width': (int, 2), 'height': (int, 2), 'characters': (int, 0)}
TEXTS = ('blender', 'qc_version', 'min_tool_version', 'notes')
SHA_RE = re.compile(r'[0-9a-f]{64}')
# This tool's own versions (app/version.json: 'tool', 'qc'), set at start; a job that asks for others is refused
OWN = {}
RESERVED = re.compile(r'(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)', re.I)
# state.json is read, changed and written again by Blender's own thread and by the check's thread: one at a time in this process
STATE_LOCK = threading.RLock()


def sha256(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            value.update(chunk)
    return value.hexdigest()


def _file_key(path):
    """[size, time written] of a file, or None when it cannot be read"""
    try:
        info = Path(path).stat()
    except (OSError, TypeError):
        return None
    return [info.st_size, info.st_mtime_ns]


def write_json(path, value):
    """Whole or not at all, also when the power goes (fsutil.atomic_write: tried again while Windows holds the file)"""
    fsutil.write_json(path, value)


def read_json(path, default=None):
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return default
    return value if isinstance(value, dict) else default


def _read_dict(path):
    """(value, how): how is 'ok', 'missing', 'damaged' (not JSON, or not an object) or 'unreadable' (held by another program now)"""
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except FileNotFoundError:
        return None, 'missing'
    except OSError:
        return None, 'unreadable'
    except ValueError:
        return None, 'damaged'
    return (value, 'ok') if isinstance(value, dict) else (None, 'damaged')


NAME_SURROGATE = 0x20000000          # a reparse point that names another place: symbolic links and junctions (mount points)


def is_link(path):
    """A symbolic link or a Windows junction: both can lead out of the folder. Other reparse points are ordinary files to us:
    OneDrive's placeholders (files on demand, in redirected Documents folders), deduplicated and compressed files"""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    if stat.S_ISLNK(info.st_mode):
        return True
    if not getattr(info, 'st_file_attributes', 0) & 0x400:          # FILE_ATTRIBUTE_REPARSE_POINT
        return False
    tag = getattr(info, 'st_reparse_tag', None)
    return True if tag is None else bool(tag & NAME_SURROGATE)


def inside(folder, path):
    """path, when it is a real file or folder under folder reached through no link; else None"""
    folder, path = Path(folder), Path(path)
    at = path
    while at != folder:
        if at == at.parent or is_link(at):
            return None
        at = at.parent
    return path if path.exists() else None


# ---------- job.json ----------

_numbers = fsutil.version_key


def know_versions(bundle):
    """Read this tool's versions once; without them no job is refused for its versions"""
    try:
        from .storage import installation
        OWN['installation'] = installation(bundle)
        OWN.update({k: str(v) for k, v in bundle.version.items() if k in ('tool', 'qc')})
    except (OSError, ValueError):
        pass


def too_old(facts):
    """A Stop when the site wants a newer tool or another QC version than this one has, else None"""
    need, have = facts.get('min_tool_version'), OWN.get('tool')
    if need and have and _numbers(need) > _numbers(have):
        return Stop(f'这个镜头需要 Ybtianke Studio {need} 或更新版本，这个工具是 {have}。请在离线作业页下载新版。',
                    f'This shot needs Ybtianke Studio {need} or newer; this one is {have}. Download the new one from the offline page.')
    need, have = facts.get('qc_version'), OWN.get('qc')
    if need and have and _numbers(need) != _numbers(have):
        return Stop(f'网站用 QC {need} 检查，这个工具里是 QC {have}，结果会不一样。请在离线作业页下载相配的工具。',
                    f'The site checks with QC {need}; this tool has QC {have}, so the results would differ. Download the matching tool from the offline page.')
    return None


def check_facts(facts, package):
    """Why job.json cannot be used: [] when it can"""
    bad = []
    if facts.get('schema') != SCHEMA:
        bad.append(f'schema: {facts.get("schema")!r}')
    if facts.get('package') != package:
        bad.append(f'package: {facts.get("package")!r} (folder: {package})')
    if not isinstance(facts.get('fix', False), bool):
        bad.append('fix')
    for key, (kind, least) in NUMBERS.items():
        if key in facts and (type(facts[key]) is not kind or facts[key] < least):
            bad.append(key)
    if 'fps' in facts and not (isinstance(facts['fps'], str) and re.fullmatch(r'[1-9]\d{0,5}(/[1-9]\d{0,5})?', facts['fps'])):
        bad.append('fps')
    for key in TEXTS:
        if key in facts and not (isinstance(facts[key], str) and len(facts[key]) <= 20000):
            bad.append(key)
    hashes = facts.get('sha256', {})
    if not isinstance(hashes, dict) or set(hashes) - {'start', 'video'} or any(not isinstance(v, str) or not SHA_RE.fullmatch(v) for v in hashes.values()):
        bad.append('sha256')
    return bad


class Job:
    """One shot's folder"""

    def __init__(self, folder):
        self.folder = Path(folder)
        self.package = self.folder.name
        self.work_dir = self.folder / 'work'
        self.blend = self.work_dir / f'{self.package}.blend'
        self.state_file = self.work_dir / 'state.json'
        self.problem = None
        self.facts = {}
        self._mend_state()
        file = self.folder / 'job.json'
        if file.exists():
            facts = read_json(file) if inside(self.folder, file) else None
            bad = ['JSON'] if facts is None else check_facts(facts, self.package)
            if bad:
                self.problem = Stop('任务说明 job.json 有误，请向分发人员重新要一份。', 'job.json is damaged. Ask your coordinator for a new copy.', ', '.join(bad))
            else:
                self.facts = facts
                self.problem = too_old(facts)
        if not self.problem and self.damaged_state():
            self.problem = Stop('这个镜头的进度文件 work/state.json 损坏了，也没有可用的备份。工作文件没有动。请在“帮助”里生成求助文件发给分发人员。',
                                'This shot\'s progress file work/state.json is damaged and has no usable backup. Your work file was not touched. '
                                'Make a help file under Help and send it to your coordinator.', str(self.state_file))
        if not self.problem and self.video is None:
            self.problem = Stop('缺少原片（target 文件夹）。请向分发人员重新要一份。', 'The original video (target folder) is missing. Ask your coordinator for a new copy.')
        elif not self.problem and self.start is None:
            self.problem = Stop('缺少起始工程 start.blend。请向分发人员重新要一份。', 'The starter file start.blend is missing. Ask your coordinator for a new copy.')

    @property
    def fix(self):
        return bool(self.facts.get('fix')) or (self.folder / 'review').is_dir()

    def _one(self, folder, types, first):
        if not inside(self.folder, folder):
            return None
        files = [p for p in sorted(folder.iterdir()) if p.suffix.lower() in types and p.is_file() and not is_link(p)]
        return next((p for p in files if p.stem == first), files[0] if len(files) == 1 else None)

    @property
    def video(self):
        return self._one(self.folder / 'target', VIDEO_TYPES, 'original')

    @property
    def start(self):
        """The file to begin from: start.blend, or the sent-back work in today's batches"""
        return inside(self.folder, self.folder / 'start.blend') or self._one(self.folder / 'model_3d', ('.blend',), self.package)

    @property
    def notes(self):
        texts = [self.facts.get('notes', '')]
        if inside(self.folder, self.folder / 'review'):
            for p in sorted((self.folder / 'review').glob('*.txt')):
                if not is_link(p) and p.stat().st_size < 100000:
                    texts.append(p.read_text('utf-8-sig', 'replace'))
        return '\n'.join(t.strip() for t in texts if t.strip())

    @property
    def marks(self):
        folder = self.folder / 'review'
        return [p for p in sorted(folder.glob('mark-*')) if p.suffix.lower() in ('.jpg', '.jpeg', '.png') and not is_link(p)] if inside(self.folder, folder) else []

    # ---------- How far it is ----------
    # state.json is the shot's progress; state.json.bak is the version before the last write. A damaged state.json is never taken for
    # an empty one (that would forget the people, the links and the last check): the backup takes its place, the damaged file is kept
    # beside it, and without a backup the shot stops with a message and nothing more is written.
    @property
    def backup_file(self):
        return self.state_file.with_name(self.state_file.name + '.bak')

    def damaged_state(self):
        return _read_dict(self.state_file)[1] == 'damaged'

    def _mend_state(self):
        """A damaged state.json is put aside (state.json.bad-<time>) and the backup takes its place, when there is a good one"""
        if not self.damaged_state():
            return
        backup, how = _read_dict(self.backup_file)
        if how != 'ok':
            return
        with STATE_LOCK, contextlib.suppress(OSError):
            self.state_file.replace(self.state_file.with_name(f"state.json.bad-{datetime.datetime.now():%Y%m%d-%H%M%S}"))
            write_json(self.state_file, backup)

    @property
    def state(self):
        value, how = _read_dict(self.state_file)
        if how == 'ok':
            return value
        if how == 'damaged':
            return _read_dict(self.backup_file)[0] or {}
        return {}

    def write_state(self, value):
        """state.json whole, the version before kept as state.json.bak. Raises Stop instead of writing over a damaged state.json"""
        with STATE_LOCK:
            for wait in (*fsutil.RETRY, None):
                old, how = _read_dict(self.state_file)
                if how != 'unreadable' or wait is None:
                    break
                time.sleep(wait)
            if how == 'damaged':
                self._mend_state()
                if self.damaged_state():
                    raise Stop('这个镜头的进度文件 work/state.json 损坏了，没有写入。请在“帮助”里生成求助文件发给分发人员。',
                               'This shot\'s progress file work/state.json is damaged, so nothing was written. Make a help file under Help and send it to your coordinator.',
                               str(self.state_file))
            elif how == 'unreadable':
                raise OSError(f'{self.state_file} is held by another program')
            if how == 'ok' and old != value:
                with contextlib.suppress(OSError):
                    write_json(self.backup_file, old)
            write_json(self.state_file, value)

    def save_state(self, **changes):
        with STATE_LOCK:
            self.write_state({**self.state, **changes})

    def stamp(self):
        """All inputs to a result. Older scene-only stamps need a fresh check."""
        def file_stamp(path):
            if path is None:
                return None
            try:
                info = path.stat()
                return [path.name, info.st_size, info.st_mtime_ns]
            except OSError:
                return None
        return {'scene': file_stamp(self.blend), 'video': file_stamp(self.video),
                'links': self.state.get('links') or {}, 'qc': OWN.get('qc'), 'repair': self.fix, 'installation': OWN.get('installation')}

    @property
    def status(self):
        if self.problem:
            return BROKEN
        if not self.blend.is_file():
            return NEW
        state = self.state
        if state.get('running') or (self.work_dir / 'publishing.json').exists():
            return WORKING
        last = state.get('last') or {}
        if last.get('stamp') == self.stamp():
            if last.get('outcome') == 'passed':
                return READY
            if last.get('outcome') == 'problems':
                return PROBLEMS
        return WORKING

    def _verify(self, key, path):
        want = (self.facts.get('sha256') or {}).get(key)
        if want:
            # the video: read once per file (size and time written), as video_digest() keeps it; the start file is small
            got = self.video_digest() if key == 'video' and path == self.video else sha256(path)
            if got != want:
                raise Stop(f'{path.name} 损坏或被改过。请向分发人员重新要一份。', f'{path.name} is damaged or was changed. Ask your coordinator for a new copy.')

    def video_digest(self):
        """The video's sha256, read once per file: state.json keeps it with the size and time the file had then, and a video written
        again has another. Touches no Blender data, so any thread may ask"""
        seen = _file_key(self.video)
        known = self.state.get('video_digest') or {}
        if seen and known.get('key') == seen and SHA_RE.fullmatch(str(known.get('sha256', ''))):
            return known['sha256']
        return self._remember_video(sha256(self.video), seen)

    def _remember_video(self, digest, seen):
        """Keep it only when the file is still as it was before it was read, and only in a shot that is already being worked on"""
        if seen and _file_key(self.video) == seen and self.work_dir.is_dir():
            with contextlib.suppress(OSError):
                self.save_state(video_digest={'key': seen, 'sha256': digest})
        return digest

    def verify_video(self):
        """The video is the one the coordinator sent: nothing may alter it"""
        self._verify('video', self.video)

    def open_copy(self):
        """The working copy, made from the start file the first time. Never made again over work that exists"""
        if self.problem:
            raise self.problem
        state = self.state
        if OWN.get('installation') and state.get('installation') != OWN['installation']:
            # Retain imported files and notes, but never trust another installation's preparation or approvals.
            if state:
                write_json(self.work_dir / 'imported-state.json', state)
            self.write_state({**{k: v for k, v in state.items() if k in ('links', 'notes', 'bookmarks', 'protected')},
                              'installation': OWN['installation']})
        if not self.blend.exists():
            self._verify('start', self.start)
            self.verify_video()
            self.work_dir.mkdir(exist_ok=True)
            fsutil.atomic_copy(self.start, self.blend)
        return self.blend


# ---------- Batch ZIPs ----------

def safe_parts(name):
    """The parts of a path inside a ZIP; None for one that could leave the folder or that Windows cannot hold"""
    path = PurePosixPath(name)
    if not name or '\\' in name or ':' in name or '\0' in name or path.is_absolute() or not path.parts:
        return None
    if any(p == '..' or p.endswith(('.', ' ')) or RESERVED.match(p) or re.search(r'[<>"|?*\x00-\x1f]', p) for p in path.parts):
        return None
    return path.parts


def _plan(archive, single=None):
    """What a batch or a single job ZIP holds: {package: [(entry, path in the job folder)]}"""
    infos = archive.infolist()
    if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_BYTES:
        raise Stop('这个 ZIP 太大，无法使用。', 'This ZIP is too large to use.')
    jobs, seen = {}, set()
    for info in infos:
        parts = safe_parts(info.filename)
        link = stat.S_ISLNK(info.external_attr >> 16)
        if parts is None or link:
            raise Stop('这个 ZIP 里有不安全的文件名，没有解压。请向分发人员重新要一份。', 'This ZIP holds an unsafe file name, so nothing was unpacked. Ask your coordinator for a new copy.', info.filename)
        if info.is_dir():
            continue
        if parts[0] == '_review' and len(parts) == 3:
            package, rel = parts[1], ('review', parts[2])
        elif single and not NAME_RE.fullmatch(parts[0]):
            package, rel = single, parts
        elif len(parts) < 2:
            continue
        else:
            package, rel = parts[0], parts[1:]
        if not NAME_RE.fullmatch(package):
            continue
        if rel[0].casefold() == 'work':
            continue  # local state, snapshots and check results never come from a batch
        key = '/'.join((package, *rel)).casefold()
        if key in seen:
            raise Stop('这个 ZIP 里有重名文件，没有解压。', 'This ZIP holds the same file twice, so nothing was unpacked.', info.filename)
        seen.add(key)
        jobs.setdefault(package, []).append((archive, info, rel))
    return jobs


def _same_files(target, files):
    """An identical reimport is harmless. Never replace a locally edited shot."""
    for archive, info, rel in files:
        path = inside(target, target.joinpath(*rel))
        if not path or not path.is_file() or path.stat().st_size != info.file_size:
            return False
        with archive.open(info) as incoming, path.open('rb') as current:
            for block in iter(lambda: incoming.read(1 << 20), b''):
                if current.read(len(block)) != block:
                    return False
    return True


def _meta_id(archive):
    """The shot name a single-shot ZIP gives itself in meta/meta.json at its top; None if it holds none"""
    try:
        info = archive.getinfo('meta/meta.json')
        if info.file_size > 1024 ** 2:
            return None
        value = json.loads(archive.read(info).decode('utf-8-sig')).get('id')
    except (KeyError, ValueError, AttributeError, UnicodeDecodeError, zipfile.BadZipFile, OSError, RuntimeError, EOFError):
        return None
    return value if isinstance(value, str) and NAME_RE.fullmatch(value) else None


def _single_name(archive, name):
    """A single-shot ZIP's shot: its file name, or the meta.json id when the file name carries a prefix
    such as the website's task code ('T006_p1_t006-1.zip' holds p1_t006-1)"""
    own = _meta_id(archive)
    if own and (name == own or name.casefold().endswith('_' + own.casefold()) or not NAME_RE.fullmatch(name)):
        return own
    return name if NAME_RE.fullmatch(name) else None


def import_zip(file, jobs_dir):
    """Combine each shot and its loose review notes before publishing the folder."""
    file, jobs_dir = Path(file), Path(jobs_dir)
    made, there, conflicts, repairs = [], [], [], set()
    name, repair = split_name(file.name)
    digest = []

    def batch_digest():
        """The batch's sha256, read at most once however many shots conflict"""
        if not digest:
            digest.append(sha256(file))
        return digest[0]
    try:
        with contextlib.ExitStack() as stack:
            archive = stack.enter_context(zipfile.ZipFile(file))
            single = _single_name(archive, name)
            if single and repair:
                repairs.add(single)
            # A batch may itself be called batch-1.zip. Its contents take precedence.
            # Inner shot ZIPs may sit in a folder of the batch ('Test/T006_p1_t006-1.zip', as the website's review download has them)
            zips = [i for i in archive.infolist() if not i.is_dir() and i.filename.lower().endswith('.zip')]
            if single and any('/' not in i.filename and NAME_RE.fullmatch(split_name(i.filename)[0]) for i in zips):
                single = None
            plan = _plan(archive, single)
            if not single:
                unpacked = None
                for item in zips:
                    package, repair = split_name(item.filename.rsplit('/', 1)[-1])
                    if item.compress_type == zipfile.ZIP_STORED:
                        # ZipExtFile is seekable, and a stored entry seeks without decompressing. Keep both archives open until extraction.
                        stream = stack.enter_context(archive.open(item))
                    else:
                        # a compressed inner ZIP would be decompressed again from its start at every seek: unpack it once to a file
                        if item.file_size > shutil.disk_usage(jobs_dir).free - 512 * 1024 ** 2:
                            raise Stop('磁盘空间不够，请清理后重试。', 'Free some disk space and try again.')
                        if unpacked is None:
                            unpacked = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='.unpack-', dir=jobs_dir)))
                        inner_file = unpacked / f'{len(list(unpacked.iterdir()))}.zip'
                        with archive.open(item) as src, inner_file.open('wb') as dst:
                            shutil.copyfileobj(src, dst, 1 << 20)
                        stream = stack.enter_context(inner_file.open('rb'))
                    try:
                        inner = stack.enter_context(zipfile.ZipFile(stream))
                    except zipfile.BadZipFile:
                        continue
                    package = _single_name(inner, package)       # 'T006_p1_t006-1.zip': the shot is the meta.json id, p1_t006-1
                    if not package:
                        continue
                    nested = _plan(inner, package)
                    if set(nested) != {package}:
                        raise Stop('内层 ZIP 的镜头名不一致。', 'The nested ZIP does not match its shot name.', item.filename)
                    plan.setdefault(package, []).extend(nested[package])
                    if repair:
                        repairs.add(package)
            if not plan:
                raise Stop(f'{file.name} 里没有镜头文件夹。', f'{file.name} holds no shot folders.')
            total = sum(info.file_size for files in plan.values() for _, info, _ in files)
            if total > MAX_BYTES or sum(map(len, plan.values())) > MAX_FILES:
                raise Stop('这个 ZIP 太大，无法使用。', 'This ZIP is too large to use.')
            for package, files in plan.items():
                if len({'/'.join(rel).casefold() for _, _, rel in files}) != len(files):
                    raise Stop('这个 ZIP 里有重名文件，没有解压。', 'The ZIP contains duplicate files for one shot.', package)
            free = shutil.disk_usage(jobs_dir).free - 512 * 1024 ** 2
            for package, files in plan.items():
                target = jobs_dir / package
                if is_link(target):
                    raise Stop('镜头文件夹不能是链接。', 'A shot folder cannot be a link.', package)
                if target.exists():
                    review = package in repairs or any(rel[0].casefold() == 'review' for _, _, rel in files)
                    if review != (target / 'review').is_dir() or not _same_files(target, files):
                        conflicts.append(package)
                        # Keep a separately inspectable revision, never overlay the working folder.
                        revision = jobs_dir / '.incoming' / batch_digest()[:16]
                        if not is_link(revision.parent) and not is_link(revision):
                            revision.mkdir(exist_ok=True, parents=True)
                            if not (revision / package).exists():
                                need = sum(info.file_size for _, info, _ in files)
                                if need > free:
                                    raise Stop('空间不足。', 'Insufficient room for a revision.')
                                free -= need
                                with tempfile.TemporaryDirectory(dir=revision) as tmp:
                                    part = Path(tmp) / package
                                    part.mkdir()
                                    if package in repairs:
                                        (part / 'review').mkdir()
                                    for source, info, rel in files:
                                        out = part.joinpath(*rel)
                                        out.parent.mkdir(parents=True, exist_ok=True)
                                        with source.open(info) as src, out.open('xb') as dst:
                                            shutil.copyfileobj(src, dst, 1 << 20)
                                    part.rename(revision / package)
                    else:
                        there.append(package)
                    continue
                need = sum(info.file_size for _, info, _ in files)
                if need > free:
                    raise Stop('磁盘空间不够，请清理后重试。', 'Free some disk space and try again.')
                free -= need
                part = jobs_dir / f'.{package}.part'
                if is_link(part):
                    raise Stop('临时文件夹不能是链接。', 'A temporary folder cannot be a link.', package)
                shutil.rmtree(part, ignore_errors=True)
                part.mkdir()
                try:
                    if package in repairs:
                        (part / 'review').mkdir()
                    for source, info, rel in files:
                        out = part.joinpath(*rel)
                        out.parent.mkdir(parents=True, exist_ok=True)
                        with source.open(info) as src, out.open('xb') as dst:
                            shutil.copyfileobj(src, dst, 1 << 20)
                    part.rename(target)
                finally:
                    shutil.rmtree(part, ignore_errors=True)
                made.append(package)
    except (zipfile.BadZipFile, OSError, RuntimeError, EOFError) as exc:
        raise Stop(f'{file.name} 无法解压，请检查文件。', f'Cannot unpack {file.name}. Check the file and try again.', str(exc)) from exc
    if conflicts:
        names = ', '.join(conflicts)
        stop = Stop(f'{names} 已有不同版本。已保留原工作。请先查看新版本，再选择要使用的版本。',
                    f'{names} already has different files. Local work was kept. Inspect the incoming shot before choosing a revision.')
        stop.conflicts = list(conflicts)
        raise stop
    return made, there


CONFLICTS = '.conflicts.json'        # {ZIP name: {mark, shots, zh, en}}: a batch that clashed with local work is not read again until it
                                     # or one of those shot folders changes


def _shots_mark(jobs_dir, packages):
    """What the clashing shot folders are now: moved away (as the message asks) or changed, the batch is read again"""
    out = {}
    for package in packages:
        with contextlib.suppress(OSError):
            info = (jobs_dir / package).stat()
            out[package] = info.st_mtime_ns
            continue
        out[package] = None
    return out


def recover_revision(root):
    """The old folder is the rollback copy until the staged directory takes its place."""
    journal = root / '.revision.json'
    if not journal.exists():
        return
    record = read_json(journal)
    if not isinstance(record, dict) or not NAME_RE.fullmatch(str(record.get('package'))) or not re.fullmatch('[a-f0-9]{32}', str(record.get('id'))):
        raise OSError('Invalid revision record')
    target = root / record['package']
    previous = root / '.previous' / record['id'] / target.name
    if not target.exists():
        if not inside(root, previous):
            raise OSError('Missing revision backup')
        previous.rename(target)
    journal.unlink()


def apply_revision(root, incoming):
    """Standalone imports only. Desktop-linked shots must retain the desktop task mapping."""
    from . import storage
    root = Path(root)
    with fsutil.lock(root / '.import.lock'):
        recover_revision(root)
        restoring = incoming.parent.parent == root / '.previous' and re.fullmatch('[a-f0-9]{32}', incoming.parent.name)
        if ((not restoring and incoming.parent.parent != root / '.incoming') or not NAME_RE.fullmatch(incoming.name)
                or not inside(root, incoming) or not incoming.is_dir()):
            raise OSError('Missing incoming shot')
        target = root / incoming.name
        if not inside(root, target) or not target.is_dir() or (not restoring and (incoming / 'work').exists()) or is_link(incoming / 'work') or is_link(target / 'work'):
            raise OSError('Check the revision folders')
        old, new = Job(target), Job(incoming)
        if new.problem:
            raise new.problem
        new._verify('start', new.start)
        new.verify_video()
        if any((j.work_dir / 'site.json').exists() for j in (old, new)):
            raise Stop('请在桌面应用中更新任务。', 'Update this linked task in the desktop app.')
        if any(j.state.get('running') or (j.work_dir / 'publishing.json').exists() for j in (old, new)):
            raise OSError('Check in progress')
        token = uuid.uuid4().hex
        previous = root / '.previous' / token / target.name
        if is_link(root / '.previous'):
            raise OSError('Invalid backup folder')
        previous.parent.mkdir(parents=True)
        bundle = SimpleNamespace(finished=root.parent / 'finished')
        try:
            with storage.writer(old):
                write_json(root / '.revision.json', {'id': token, 'package': target.name})
                storage.archive(bundle, old, synchronous=True)
            # On Windows the writer's open handles must close before the folder moves.
            target.rename(previous)
            incoming.rename(target)
        finally:
            recover_revision(root)
            active = Job(target)
            with storage.writer(active):
                storage.reconcile(bundle, active)
        return previous


def load_all(jobs_dir, unpacked=None):
    root = Path(jobs_dir)
    with fsutil.lock(root / '.import.lock'):
        recover_revision(root)
        return _load_all(root, unpacked)


def _load_all(jobs_dir, unpacked=None):
    """Every job in the folder, its ZIPs unpacked first: ([Job], [(ZIP name, Stop)]).
    unpacked: a dict that gets, for each ZIP unpacked now, the shots it made or found there already ({ZIP name: [package]})"""
    jobs_dir = Path(jobs_dir)
    jobs_dir.mkdir(parents=True, exist_ok=True)
    errors = []
    done = read_json(jobs_dir / '.unpacked.json', {})
    clashed = read_json(jobs_dir / CONFLICTS, {})
    for file in sorted(jobs_dir.glob('*.zip')):
        info = file.stat()
        mark = [info.st_size, info.st_mtime_ns]
        if done.get(file.name) == mark:
            continue
        seen = clashed.get(file.name)
        if isinstance(seen, dict) and seen.get('mark') == mark and isinstance(seen.get('shots'), dict) \
                and _shots_mark(jobs_dir, seen['shots']) == seen['shots']:
            errors.append((file.name, Stop(str(seen.get('zh', '')), str(seen.get('en', '')))))
            continue
        try:
            made, there = import_zip(file, jobs_dir)
            if unpacked is not None:
                unpacked[file.name] = [*made, *there]
            done[file.name] = mark
            with contextlib.suppress(OSError):
                write_json(jobs_dir / '.unpacked.json', done)
            if clashed.pop(file.name, None) is not None:
                with contextlib.suppress(OSError):
                    write_json(jobs_dir / CONFLICTS, clashed)
        except Stop as stop:
            errors.append((file.name, stop))
            if getattr(stop, 'conflicts', None):
                clashed[file.name] = {'mark': mark, 'shots': _shots_mark(jobs_dir, stop.conflicts), 'zh': stop.zh, 'en': stop.en}
                with contextlib.suppress(OSError):
                    write_json(jobs_dir / CONFLICTS, clashed)
    found = [Job(p) for p in sorted(jobs_dir.iterdir()) if p.is_dir() and not is_link(p) and NAME_RE.fullmatch(p.name)]
    return found, errors

