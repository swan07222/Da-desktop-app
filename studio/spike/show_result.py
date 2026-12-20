"""Print what the stage 1 test found, and what this PC is (no names, no network calls)."""

import json
import platform
import shutil
import sys
from pathlib import Path

file = Path(sys.argv[1]) / 'spike.json'
r = json.loads(file.read_text('utf-8'))
r['pc'] = {
    'windows': platform.version(),
    'cpu': platform.processor(),
    'python_on_path': bool(shutil.which('python')),
    'ffmpeg_on_path': bool(shutil.which('ffmpeg')),
    'blender_on_path': bool(shutil.which('blender')),
}
file.write_text(json.dumps(r, ensure_ascii=False, indent=2), 'utf-8')
print('\nPC:', r['pc'])
for s in r['steps']:
    print(f"{s['step']:<10}{s['seconds']:>8} s   exit {s['exit']}")
if r.get('pack_failed'):
    print('PACKING FAILED:', r['pack_failed'])
last = r.get('check-2') or r.get('check-1') or {}
ok = last.get('machine_status') == 'passed' and (last.get('rebuild') or {}).get('consistent')
print(
    'RESULT:',
    'the tools work on this PC' if ok else 'NOT WORKING - please send spike.json back',
    '| score',
    last.get('score'),
)
print('File to send back:', file)
