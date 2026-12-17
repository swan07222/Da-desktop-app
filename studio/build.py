"""Build the portable folder from pinned local inputs: npm run offline-studio  (or: python build.py [--zip])

pins.json says where the inputs are and what they must hash to; a wrong hash stops the build. Nothing is downloaded.
    --pin   write the hashes of the inputs now on this PC into pins.json (after choosing another version on purpose)
    --zip   also write dist/Model3D-Offline-Studio-<version>.zip
    --update  also write dist/studio-update-<version>.zip: the add-on, skills and guide, signed with private/studio-signing/update-key.secret
              (a key that stays on this PC and never goes into the tool; the tool knows only its public half, in update.py)
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent
PINS = HERE / 'pins.json'
OUT = HERE / 'dist' / 'Model3D-Offline-Studio'
SKILLS = ('white-model-reference-pack', 'white-model-script-qc')
SKIP = re.compile(r'(^|/)__pycache__(/|$)|\.(pdb|lib)$')   # caches, and what only developers of Blender need
# hashed at every start; of Blender's other files only the size is looked at, or starting from a USB stick would take minutes
KEY = re.compile(r'^(?!blender/)|^blender/(blender\.exe|python313\.dll|\d+\.\d+/python/bin/[^/]+|license/[^/]+)$')

READ_ME = """Model3D 离线工具 / Model3D Offline Studio  {tool}

1. 把镜头文件夹或批量 ZIP 放进 jobs 文件夹。
   Put shot folders or batch ZIPs into the jobs folder.
2. 双击 Start Model3D.bat。第一次会先检查工具，然后可以做五分钟练习。
   Double-click Start Model3D.bat. The first time it tests the tool, then offers a five-minute practice.
3. 按顺序做：选择、识别、修改、完成。工作会自动保存。
   Follow Choose, Identify, Fix, Finish. Your work saves automatically.
4. 通过的 ZIP 在 finished 文件夹。只上传那里的 ZIP。
   ZIPs that passed are in the finished folder. Upload only those.

使用指南：app\\guide\\guide-zh.html（界面里点“帮助”也能打开）。遇到解决不了的问题，在“帮助”里生成求助文件发给分发人员。
Guide: app\\guide\\guide-en.html (also under Help in the window). If you cannot solve a problem, make a help file under Help and send it to your coordinator.
更新：把 studio-update-x.y.z.zip 放进这个文件夹，在“帮助”里安装。
Update: put studio-update-x.y.z.zip into this folder and install it under Help.

studio.bat 只做检查，不打开界面。
studio.bat only tests and checks, without the window.

请把工具放在短路径，例如 D:\\Model3D，并至少留 5 GB 空间。不需要联网，也不需要管理员权限。
Keep the tool in a short path such as D:\\Model3D with 5 GB free. No internet and no admin rights are needed.
"""

SOURCES = """This folder redistributes free software under the GNU GPL. The programs are unchanged; debug files only developers need (.pdb, .lib) are left out.

Blender {blender}   licence: app/blender/license, app/blender/copyright.txt   source: https://download.blender.org/source/
FFmpeg {ffmpeg} ({ffmpeg_build})   licence: app/ffmpeg/LICENSE   build notes: app/ffmpeg/README.txt
    source: https://ffmpeg.org/releases/ffmpeg-{ffmpeg}.tar.xz   builder: https://www.gyan.dev/ffmpeg/builds/
"""

BAT = """@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONNOUSERSITE=1"
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONHOME="
set "PYTHONPATH="
for /d %%d in ("%~dp0app\\blender\\*.*") do if exist "%%d\\python\\bin\\python.exe" set "PY=%%d\\python\\bin\\python.exe"
if not defined PY (
  echo The tool folder is not complete. Copy the whole folder again.
  pause
  exit /b 1
)
if exist "%~dp0app\\.update-journal" (
  "%PY%" -I "%~dp0app\\recover.py"
  if errorlevel 1 exit /b 1
)
"%PY%" -s "%~dp0app\\studio.py" %*
set "CODE=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %CODE%
"""


# Blender with the tool's own settings folder; nothing of another Blender on the PC is read or changed
START = """@echo off
setlocal
chcp 65001 >nul
set "MODEL3D_SAMPLE="
set "BLENDER_SYSTEM_SCRIPTS=%~dp0app\\scripts"
set "BLENDER_USER_RESOURCES=%~dp0app\\settings\\blender"
set "PYTHONNOUSERSITE=1"
set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONHOME="
set "PYTHONPATH="
if not exist "%~dp0tmp" mkdir "%~dp0tmp"
set "TEMP=%~dp0tmp"
set "TMP=%~dp0tmp"
if exist "%~dp0app\\.update-journal" (
  for /d %%d in ("%~dp0app\\blender\\*.*") do if exist "%%d\\python\\bin\\python.exe" "%%d\\python\\bin\\python.exe" -I "%~dp0app\\recover.py"
  if exist "%~dp0app\\.update-journal" exit /b 1
)
start "" "%~dp0app\\blender\\blender.exe" --app-template Model3D --offline-mode --disable-autoexec --window-maximized
"""


def sha256(path):
    value = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b''):
            value.update(chunk)
    return value.hexdigest()


def tree(folder):
    """{path: file}, caches and debug files left out"""
    found = {p.relative_to(folder).as_posix(): p for p in sorted(Path(folder).rglob('*')) if p.is_file()}
    return {rel: p for rel, p in found.items() if not SKIP.search(rel)}


def tree_hash(folder):
    value = hashlib.sha256()
    for rel, p in tree(folder).items():
        value.update(f'{sha256(p)}  {rel}\n'.encode())
    return value.hexdigest()


def need(label, have, want):
    if have != want:
        sys.exit(f'{label}: the hash is not the pinned one.\n  pinned {want}\n  found  {have}\nNothing was built.')
    print(f'  ok {label}')


def copy_tree(source, target):
    """Make target hold exactly source's files (fast when little changed)"""
    want = tree(source)
    for rel, p in tree(target).items() if target.exists() else ():
        if rel not in want:
            p.unlink()
    for rel, p in want.items():
        out = target / rel
        if out.is_file() and out.stat().st_size == p.stat().st_size and sha256(out) == sha256(p):
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(p, out)


def check_library():
    folder = HERE / 'library'
    catalog = json.loads((folder / 'models.json').read_text('utf-8'))
    if len(catalog) < 26:
        sys.exit('Incomplete model library. Rebuild it with library-src/make_library.py.')
    required = [HERE / 'addon/model3d_studio/models.py', HERE / 'library-src/make_library.py']
    required.extend(folder / entry[key] for entry in catalog.values() for key in ('file', 'thumb'))
    for path in set(required):
        if not path.is_file() or not path.stat().st_size:
            sys.exit(f'Missing or empty model library input {path}')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--zip', action='store_true')
    parser.add_argument('--pin', action='store_true')
    parser.add_argument('--update', action='store_true')
    ns = parser.parse_args()
    check_library()
    pins = json.loads(PINS.read_text('utf-8'))
    place = lambda key: (HERE / pins[key]['path']).resolve()
    blender, ffzip, skills, shared = place('blender'), place('ffmpeg'), place('skills'), place('packcheck')
    for p in (blender, ffzip, skills, shared):
        if not p.exists():
            sys.exit(f'Not found: {p}\nSee pins.json.')
    if ns.pin:
        pins['blender']['sha256_tree'], pins['ffmpeg']['sha256'] = tree_hash(blender), sha256(ffzip)
        pins['skills']['sha256'] = {s: tree_hash(skills / s) for s in SKILLS}
        PINS.write_text(json.dumps(pins, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print('Inputs')
    need(f"Blender {pins['blender']['version']}", tree_hash(blender), pins['blender']['sha256_tree'])
    need(f"FFmpeg {pins['ffmpeg']['version']}", sha256(ffzip), pins['ffmpeg']['sha256'])
    for s in SKILLS:
        need(s, tree_hash(skills / s), pins['skills']['sha256'][s])

    if ns.zip or ns.update:
        subprocess.run([blender / 'blender.exe', '-b', '--factory-startup', '--disable-autoexec', '--offline-mode',
                        '--python-exit-code', '2', '--python', HERE / 'library-src/validate.py'], check=True)
    app = OUT / 'app'
    copy_tree(blender, app / 'blender')
    (app / 'ffmpeg').mkdir(exist_ok=True)
    with zipfile.ZipFile(ffzip) as archive:
        for name in ('bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE', 'README.txt'):
            entry = next(n for n in archive.namelist() if n.endswith('/' + name))
            (app / 'ffmpeg' / Path(name).name).write_bytes(archive.read(entry))
    for s in SKILLS:
        copy_tree(skills / s, app / 'skills' / s)
    addon = app / 'addon/model3d_studio'
    copy_tree(HERE / 'addon/model3d_studio', addon)
    copy_tree(HERE / 'template', app / 'scripts/startup/bl_app_templates_system')
    copy_tree(HERE / 'tests/sample', app / 'sample')
    copy_tree(HERE / 'guide', app / 'guide')
    copy_tree(HERE / 'library', addon.parent / 'library')     # inside addon/, so an update can bring new models (update.FOLDERS)
    shutil.rmtree(app / 'library', ignore_errors=True)        # where earlier builds put it
    # the pack-and-check logic (first written for the website's packing kit; kept here since the website copy was dropped)
    shutil.copyfile(shared, addon / 'packcheck.py')
    shutil.copyfile(addon / 'recovery.py', app / 'recover.py')
    shutil.copyfile(HERE / 'studio.py', app / 'studio.py')
    tool = json.loads((HERE / 'package.json').read_text('utf-8'))['version']
    qc = json.loads((skills / 'RELEASE.json').read_text('utf-8'))
    values = {'tool': tool, 'blender': pins['blender']['version'], 'ffmpeg': pins['ffmpeg']['version'], 'ffmpeg_build': pins['ffmpeg']['build']}
    (OUT / 'READ-ME-FIRST.txt').write_text(READ_ME.format(**values), 'utf-8-sig', newline='\r\n')
    (app / 'SOURCES.txt').write_text(SOURCES.format(**values), 'utf-8', newline='\r\n')
    (OUT / 'studio.bat').write_text(BAT, 'ascii', newline='\r\n')
    (OUT / 'Start Model3D.bat').write_text(START, 'ascii', newline='\r\n')
    for d in ('jobs', 'finished'):
        (OUT / d).mkdir(exist_ok=True)
    held = {rel: p for rel, p in tree(app).items() if rel != 'version.json' and not rel.startswith(('settings/', 'previous/', '.update-'))}
    # recover.py stays outside the parts an update replaces (it must run when a swap was cut off), so no update can bring it:
    # listed here, the start-up file test of a tool updated from an older one would fail for good
    listed = {rel: p for rel, p in held.items() if rel != 'recover.py'}
    version = {**values, 'kit': qc['version'], 'qc': qc['qc_version'],
               'sha256': {rel: sha256(p) for rel, p in listed.items() if KEY.search(rel)},
               'sizes': {rel: p.stat().st_size for rel, p in listed.items() if not KEY.search(rel)}}
    (app / 'version.json').write_text(json.dumps(version, ensure_ascii=False, indent=1), 'utf-8')
    print(f"Built {OUT} ({sum(p.stat().st_size for p in held.values()) / 1e9:.2f} GB, {len(held)} files)")
    if ns.zip:
        file = OUT.parent / f'Model3D-Offline-Studio-{tool}.zip'
        with zipfile.ZipFile(file, 'w', zipfile.ZIP_DEFLATED) as z:
            for rel in ('READ-ME-FIRST.txt', 'studio.bat', 'Start Model3D.bat'):
                z.write(OUT / rel, f'{OUT.name}/{rel}')
            for rel, p in [*held.items(), ('version.json', app / 'version.json')]:
                z.write(p, f'{OUT.name}/app/{rel}')
            for d in ('jobs', 'finished'):
                z.writestr(f'{OUT.name}/{d}/', '')
        print(f'Wrote {file} ({file.stat().st_size / 1e6:.0f} MB) sha256 {sha256(file)}')
    if ns.update:
        write_update(app, held, version, tool)


def write_update(app, held, version, tool):
    """studio-update-<tool>.zip: what an update may replace (update.py FOLDERS and FILES), listed with hashes and signed"""
    sys.path.insert(0, str(app / 'addon'))      # the built add-on: it holds packcheck.py
    from model3d_studio import signature, update
    # Never inside the app's repository: E:\Developing\Model3D\private\studio-signing (or MODEL3D_UPDATE_KEY)
    secret_file = Path(os.environ.get('MODEL3D_UPDATE_KEY') or HERE.parent.parent / 'private' / 'studio-signing' / 'update-key.secret')
    if not secret_file.is_file():
        sys.exit(f'No signing key at {secret_file}: no update was written.')
    secret = bytes.fromhex(secret_file.read_text('ascii').strip())
    if signature.public_key(secret) != update.PUBLIC_KEY:
        sys.exit('The signing key does not match the public key in update.py: no update was written.')
    files = {rel: p for rel, p in [*held.items(), ('version.json', app / 'version.json')] if update.allowed(rel)}
    listed = json.dumps({'schema': 1, 'version': tool, 'blender': version['blender'], 'ffmpeg': version['ffmpeg'],
                         'files': {rel: sha256(p) for rel, p in files.items()}}, ensure_ascii=False, indent=1).encode('utf-8')
    file = OUT.parent / f'studio-update-{tool}.zip'
    with zipfile.ZipFile(file, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('update.json', listed)
        z.writestr('update.sig', signature.sign(secret, listed).hex())
        for rel, p in files.items():
            z.write(p, f'app/{rel}')
    print(f'Wrote {file} ({file.stat().st_size / 1e6:.0f} MB, {len(files)} files) sha256 {sha256(file)}')


if __name__ == '__main__':
    main()
