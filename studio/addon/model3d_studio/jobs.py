"""Job folders: find them, unpack batch ZIPs into them, check what they say, and remember how far each one is.

A job folder comes from a USB stick: its job.json, its ZIPs and its files are not trusted. No path in them may leave the folder.
start.blend is never written to; the work is work/<package>.blend.
"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import threading
import uuid
import zipfile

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
    """Whole or not at all, also when the power goes"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f'{path.name}.{os.getpid()}-{threading.get_ident()}-{uuid.uuid4().hex[:8]}.part')     # two writers never share one
    try:
        with part.open('w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)


def read_json(path, default=None):
    try:
        value = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    except (OSError, ValueError):
        return default
    return value if isinstance(value, dict) else default


def is_link(path):
    """A symbolic link or a Windows junction: both can lead out of the folder"""
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & 0x400)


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

def _numbers(text):
    return tuple(int(x) for x in re.findall(r'\d+', str(text or '')))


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
        file = self.folder / 'job.json'
        if file.exists():
            facts = read_json(file) if inside(self.folder, file) else None
            bad = ['JSON'] if facts is None else check_facts(facts, self.package)
            if bad:
                self.problem = Stop('任务说明 job.json 有误，请向分发人员重新要一份。', 'job.json is damaged. Ask your coordinator for a new copy.', ', '.join(bad))
            else:
                self.facts = facts
                self.problem = too_old(facts)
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
    @property
    def state(self):
        return read_json(self.state_file, {})

    def save_state(self, **changes):
        with STATE_LOCK:
            write_json(self.state_file, {**self.state, **changes})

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
            seen = _file_key(path) if key == 'video' else None
            got = sha256(path)
            if seen:
                self._remember_video(got, seen)          # read anyway: the pose comparison need not read it again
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
            write_json(self.state_file, {**{k: v for k, v in state.items() if k in ('links', 'notes', 'bookmarks', 'protected')},
                                         'installation': OWN['installation']})
        if not self.blend.exists():
            self._verify('start', self.start)
            self.verify_video()
            self.work_dir.mkdir(exist_ok=True)
            part = self.blend.with_suffix('.part')
            try:
                shutil.copyfile(self.start, part)
                os.utime(part)
                part.replace(self.blend)
            finally:
                part.unlink(missing_ok=True)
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
            free = shutil.disk_usage(jobs_dir).free - 512 * 1024 ** 2
            if not single:
                for item in zips:
                    package, repair = split_name(item.filename.rsplit('/', 1)[-1])
                    # ZipExtFile is seekable. Keep both archives open until extraction.
                    stream = stack.enter_context(archive.open(item))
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
            for package, files in plan.items():
                target = jobs_dir / package
                if is_link(target):
                    raise Stop('镜头文件夹不能是链接。', 'A shot folder cannot be a link.', package)
                if target.exists():
                    if (package in repairs and not (target / 'review').is_dir()) or not _same_files(target, files):
                        conflicts.append(package)
                        # Keep a separately inspectable revision, never overlay the working folder.
                        revision = jobs_dir / '.incoming' / sha256(file)[:16]
                        if not is_link(revision.parent) and not is_link(revision):
                            revision.mkdir(exist_ok=True, parents=True)
                            if not (revision / package).exists():
                                need = sum(info.file_size for _, info, _ in files)
                                if need > free:
                                    raise Stop('空间不足。', 'Insufficient room for a revision.')
                                free -= need
                                import tempfile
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
        raise Stop(f'{names} 已有不同版本。已保留原工作。请关闭工具，将原镜头移到 jobs 外备份后重试。',
                   f'{names} already has different files. Local work was kept. Close Studio, move the old shot outside jobs as a backup, then reopen to import the revision.')
    return made, there


def load_all(jobs_dir, unpacked=None):
    """Every job in the folder, its ZIPs unpacked first: ([Job], [(ZIP name, Stop)]).
    unpacked: a dict that gets, for each ZIP unpacked now, the shots it made or found there already ({ZIP name: [package]})"""
    jobs_dir = Path(jobs_dir)
    jobs_dir.mkdir(parents=True, exist_ok=True)
    errors = []
    done = read_json(jobs_dir / '.unpacked.json', {})
    for file in sorted(jobs_dir.glob('*.zip')):
        info = file.stat()
        mark = [info.st_size, info.st_mtime_ns]
        if done.get(file.name) == mark:
            continue
        try:
            made, there = import_zip(file, jobs_dir)
            if unpacked is not None:
                unpacked[file.name] = [*made, *there]
            done[file.name] = mark
            with contextlib.suppress(OSError):
                write_json(jobs_dir / '.unpacked.json', done)
        except Stop as stop:
            errors.append((file.name, stop))
    found = [Job(p) for p in sorted(jobs_dir.iterdir()) if p.is_dir() and not is_link(p) and NAME_RE.fullmatch(p.name)]
    return found, errors

