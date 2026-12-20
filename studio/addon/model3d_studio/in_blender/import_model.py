"""Fresh, offline Blender process used for personal models."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from model3d_studio import models
from model3d_studio.bundle import Bundle

folder, file, unit = sys.argv[sys.argv.index('--') + 1 :]
models.add_file(Bundle(folder), file, unit)
