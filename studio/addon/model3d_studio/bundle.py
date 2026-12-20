"""Where things are in the portable folder, and the clean surroundings its programs are started in."""

from __future__ import annotations

import json
import os
from pathlib import Path

# what a tasker double-clicks; a folder from before the Ybtianke name (updates change only app/) still has the old one
STARTERS = ('Start Ybtianke.bat', 'Start Model3D.bat')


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
    def starter(self):
        """The Start ….bat this folder has (the new name first), or None"""
        return next((self.root / name for name in STARTERS if (self.root / name).is_file()), None)

    @property
    def version(self):
        """app/version.json, read again only when the file changed. {} when it is missing or damaged (the start-up test then reports
        the folder as not complete, and an update is refused); version_error says why"""
        try:
            info = self.version_file.stat()
            key = (str(self.version_file), info.st_size, info.st_mtime_ns, info.st_ino)
        except OSError as exc:
            self.version_error = f'{type(exc).__name__}: {exc}'
            return {}
        if getattr(self, '_version_key', None) != key:
            try:
                value = json.loads(self.version_file.read_text('utf-8-sig'))
                if not isinstance(value, dict):
                    raise ValueError('not a JSON object')
            except (OSError, ValueError) as exc:
                self.version_error = f'{type(exc).__name__}: {exc}'
                return {}
            self._version, self._version_key, self.version_error = value, key, ''
        return dict(self._version)

    @property
    def python(self):
        found = sorted(self.app.glob('blender/[0-9]*/python/bin/python.exe'))
        return found[0] if found else self.app / 'blender/python.exe'

    def env(self, temp=None):
        """Nothing of this PC's own Blender, Python or FFmpeg, and nothing written outside the folder"""
        temp = Path(temp or self.temp)
        keep = (
            'SYSTEMROOT',
            'SYSTEMDRIVE',
            'WINDIR',
            'COMSPEC',
            'PATHEXT',
            'OS',
            'NUMBER_OF_PROCESSORS',
            'PROCESSOR_ARCHITECTURE',
            'PROCESSOR_IDENTIFIER',
        )
        env = {k: v for k, v in os.environ.items() if k.upper() in keep}
        root = os.environ.get('SystemRoot', r'C:\Windows')
        env.update(
            {
                'PATH': f'{root}\\System32;{root}',
                'TEMP': str(temp),
                'TMP': str(temp),
                'USERPROFILE': str(self.settings),
                'APPDATA': str(self.settings),
                'LOCALAPPDATA': str(self.settings),
                'BLENDER_USER_RESOURCES': str(self.settings / 'blender'),
                'PYTHONNOUSERSITE': '1',
                'PYTHONDONTWRITEBYTECODE': '1',
                'PYTHONUTF8': '1',
                'PYTHONIOENCODING': 'utf-8',
            }
        )
        return env
