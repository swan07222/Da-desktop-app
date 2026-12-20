"""Inspect batch and nested shot ZIPs before any job folder is published."""

import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import tempfile
import zipfile

from .packcheck import NAME_RE, Stop, split_name

DISK_RESERVE = 512 * 1024**2
MAX_FILES, MAX_BYTES = 20000, 60 * 1024**3
RESERVED = re.compile(r'(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)', re.I)


def safe_parts(name):
    """The parts of a path inside a ZIP; None for one that could leave the folder or that Windows cannot hold"""
    path = PurePosixPath(name)
    if not name or '\\' in name or ':' in name or '\0' in name or path.is_absolute() or not path.parts:
        return None
    if any(
        p == '..' or p.endswith(('.', ' ')) or RESERVED.match(p) or re.search(r'[<>"|?*\x00-\x1f]', p)
        for p in path.parts
    ):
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
            raise Stop(
                '这个 ZIP 里有不安全的文件名，没有解压。请向分发人员重新要一份。',
                'This ZIP holds an unsafe file name, so nothing was unpacked. Ask your coordinator for a new copy.',
                info.filename,
            )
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
            raise Stop(
                '这个 ZIP 里有重名文件，没有解压。',
                'This ZIP holds the same file twice, so nothing was unpacked.',
                info.filename,
            )
        seen.add(key)
        jobs.setdefault(package, []).append((archive, info, rel))
    return jobs


def _meta_id(archive):
    """The shot name a single-shot ZIP gives itself in meta/meta.json at its top; None if it holds none"""
    try:
        info = archive.getinfo('meta/meta.json')
        if info.file_size > 1024**2:
            return None
        value = json.loads(archive.read(info).decode('utf-8-sig')).get('id')
    except (
        KeyError,
        ValueError,
        AttributeError,
        UnicodeDecodeError,
        zipfile.BadZipFile,
        OSError,
        RuntimeError,
        EOFError,
    ):
        return None
    return value if isinstance(value, str) and NAME_RE.fullmatch(value) else None


def _single_name(archive, name):
    """A single-shot ZIP's shot: its file name, or the meta.json id when the file name carries a prefix
    such as the website's task code ('T006_p1_t006-1.zip' holds p1_t006-1)"""
    own = _meta_id(archive)
    if own and (name == own or name.casefold().endswith('_' + own.casefold()) or not NAME_RE.fullmatch(name)):
        return own
    return name if NAME_RE.fullmatch(name) else None


def plan_batch(stack, file, jobs_dir):
    """Keep source archives and temporary copies alive in the caller's ExitStack until extraction ends."""
    repairs = set()
    name, repair = split_name(file.name)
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
        for index, item in enumerate(zips):
            package, repair = split_name(item.filename.rsplit('/', 1)[-1])
            if item.compress_type == zipfile.ZIP_STORED:
                # ZipExtFile is seekable, and a stored entry seeks without decompressing. Keep both archives open until extraction.
                stream = stack.enter_context(archive.open(item))
            else:
                # a compressed inner ZIP would be decompressed again from its start at every seek: unpack it once to a file
                if item.file_size > shutil.disk_usage(jobs_dir).free - DISK_RESERVE:
                    raise Stop('磁盘空间不够，请清理后重试。', 'Free some disk space and try again.')
                if unpacked is None:
                    unpacked = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='.unpack-', dir=jobs_dir)))
                inner_file = unpacked / f'{index}.zip'
                with archive.open(item) as src, inner_file.open('wb') as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                stream = stack.enter_context(inner_file.open('rb'))
            try:
                inner = stack.enter_context(zipfile.ZipFile(stream))
            except zipfile.BadZipFile:
                continue
            package = _single_name(inner, package)  # 'T006_p1_t006-1.zip': the shot is the meta.json id, p1_t006-1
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
    return plan, repairs
