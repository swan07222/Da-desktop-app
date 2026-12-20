"""Stand-in used only when the add-on runs from the source tree (tests, studio.py from source).

The real pack-and-check logic lives in studio/shared/packcheck.py; build.py (and tests/use.py) copy it over this file, so a built tool
never runs this shim. Here it loads the shared file under this module's name, so `from .packcheck import Stop` works the same."""

import importlib.util
from pathlib import Path
import sys

_REAL = Path(__file__).resolve().parents[2] / 'shared' / 'packcheck.py'
if not _REAL.is_file():
    raise ImportError(
        f'packcheck.py not found at {_REAL}: build the tool (python build.py) or run from the studio source tree'
    )
_spec = importlib.util.spec_from_file_location(__name__, _REAL)
_module = importlib.util.module_from_spec(_spec)
sys.modules[__name__] = _module
_spec.loader.exec_module(_module)
