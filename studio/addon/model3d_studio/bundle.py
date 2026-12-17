"""Where things are in the portable folder, and the clean surroundings its programs are started in."""
from __future__ import annotations

import json
import os
from pathlib import Path


class Bundle:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.app = self.root / 'app'
        self.blender = self.app / 'blender/blender.exe'
        self.ffmpeg = self.app / 'ffmpeg/ffmpeg.exe'
        self.ffprobe = self.app / 'ffmpeg/ffprobe.exe'
        self.skills = self.app / 'skills'
        self.settings = self.app / 'settings'
        self.jobs = self.root / 'jobs'
        self.finished = self.root / 'finished'
        self.temp = self.root / 'tmp'
        self.version_file = self.app / 'version.json'

    @property
    def version(self):
        return json.loads(self.version_file.read_text('utf-8'))

    @property
    def python(self):
        found = sorted(self.app.glob('blender/[0-9]*/python/bin/python.exe'))
        return found[0] if found else self.app / 'blender/python.exe'

    def env(self, temp=None):
        """Nothing of this PC's own Blender, Python or FFmpeg, and nothing written outside the folder"""
        temp = Path(temp or self.temp)
        keep = ('SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER')
        env = {k: v for k, v in os.environ.items() if k.upper() in keep}
        root = os.environ.get('SystemRoot', r'C:\Windows')
        env.update({'PATH': f'{root}\\System32;{root}', 'TEMP': str(temp), 'TMP': str(temp), 'USERPROFILE': str(self.settings),
                    'APPDATA': str(self.settings), 'LOCALAPPDATA': str(self.settings), 'BLENDER_USER_RESOURCES': str(self.settings / 'blender'),
                    'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONUTF8': '1', 'PYTHONIOENCODING': 'utf-8'})
        return env
