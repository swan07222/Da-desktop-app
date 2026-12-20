"""Start run_spike.py as a PC with nothing installed would: bare PATH, empty profile, no Program Files variables, and watch what
its processes open on the network. This imitates a clean PC; it is not one (same Windows user, network still on)."""

import json
import os
import subprocess
import sys
import time
from pathlib import Path
import psutil

tool, blend, video, name, out = sys.argv[1:6]
out = Path(out)
profile = out.parent / (out.name + '-profile')
for d in ('AppData/Roaming', 'AppData/Local', 'Temp'):
    (profile / d).mkdir(parents=True, exist_ok=True)
root = os.environ['SystemRoot']
env = {
    'SystemRoot': root,
    'SystemDrive': 'C:',
    'ComSpec': root + r'\System32\cmd.exe',
    'PATH': root + r'\System32;' + root,
    'PATHEXT': '.COM;.EXE;.BAT;.CMD',
    'USERPROFILE': str(profile),
    'HOMEDRIVE': profile.drive,
    'HOMEPATH': str(profile)[2:],
    'APPDATA': str(profile / 'AppData/Roaming'),
    'LOCALAPPDATA': str(profile / 'AppData/Local'),
    'TEMP': str(profile / 'Temp'),
    'TMP': str(profile / 'Temp'),
    'PYTHONUTF8': '1',
    'PYTHONIOENCODING': 'utf-8',
    'PYTHONDONTWRITEBYTECODE': '1',
    'PYTHONNOUSERSITE': '1',
    'NUMBER_OF_PROCESSORS': os.environ['NUMBER_OF_PROCESSORS'],
    'PROCESSOR_ARCHITECTURE': 'AMD64',
    'OS': 'Windows_NT',
}
began = time.monotonic()
p = subprocess.Popen(
    [
        str(Path(tool) / 'app/blender/5.3/python/bin/python.exe'),
        '-s',
        str(Path(__file__).with_name('run_spike.py')),
        *sys.argv[1:6],
    ],
    env=env,
)
seen, sockets, peak = {}, set(), 0
while p.poll() is None:
    try:
        tree = [psutil.Process(p.pid), *psutil.Process(p.pid).children(recursive=True)]
    except psutil.Error:
        break
    used = 0
    for q in tree:
        try:
            seen[q.exe()] = seen.get(q.exe(), 0) + 1
            used += q.memory_info().rss
            for c in q.net_connections('inet'):
                sockets.add((q.name(), str(c.laddr), str(c.raddr), c.status))
        except psutil.Error:
            pass
    peak = max(peak, used)
    time.sleep(0.2)
r = json.loads((out / 'spike.json').read_text('utf-8'))
r['isolation'] = {
    'exit': p.wait(),
    'wall_seconds': round(time.monotonic() - began, 1),
    'programs': sorted(seen),
    'sockets_seen': sorted(sockets),
    'peak_memory_mb': peak // 2**20,
    'written_to_profile': [str(x.relative_to(profile)) for x in profile.rglob('*') if x.is_file()][:20],
}
(out / 'spike.json').write_text(json.dumps(r, ensure_ascii=False, indent=2), 'utf-8')
print(json.dumps(r, ensure_ascii=False, indent=2))
