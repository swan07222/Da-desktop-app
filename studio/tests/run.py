"""Run the tests on the built folder, with its own Python: python tests/run.py [--full] [unittest arguments]
--full adds the tests that pack and check real shots in Blender (about 15 minutes)."""
import os
from pathlib import Path
import subprocess
import sys
here = Path(__file__).resolve().parent
tool = here.parent / 'dist/Model3D-Offline-Studio'
python = next(tool.glob('app/blender/*/python/bin/python.exe'), None)
if not python:
    sys.exit('Build first: python build.py')
args = [a for a in sys.argv[1:] if a != '--full']
names = args or (['test_jobs', 'test_texts', 'test_colours', 'test_bodies', 'test_checks', 'test_cards', 'test_versions', 'test_people', 'test_fixes', 'test_contact', 'test_support', 'test_upload', 'test_storage', 'test_nowfile', 'test_shots'] if '--full' in sys.argv else ['test_jobs', 'test_texts', 'test_colours', 'test_bodies', 'test_checks', 'test_cards', 'test_versions', 'test_people', 'test_fixes', 'test_contact', 'test_support', 'test_upload', 'test_storage', 'test_nowfile'])
sys.exit(subprocess.run([python, '-s', '-m', 'unittest', '-v', *names], cwd=here,
                        env={**os.environ, 'PYTHONUTF8': '1', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONPATH': str(tool / 'app/addon')}).returncode)
