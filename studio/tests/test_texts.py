"""Every text the add-on asks for by its key is there, in Chinese and in English: a missing one raises KeyError while
Blender draws the panel, so the whole panel goes blank"""

import ast
from pathlib import Path
import unittest

from model3d_studio import texts

ADDON = Path(texts.__file__).resolve().parent


def used_keys():
    """(key, file, line) of t('key') and tell('key') with a literal key. A tell that is a function's own parameter is a
    progress step of a background job (tell('files')), not a text; keys built from parts (t('cam_' + key)) are not read"""
    for file in sorted(ADDON.glob('*.py')):
        tree = ast.parse(file.read_text(encoding='utf-8'))
        yield from _walk(tree, file.name, frozenset())


def _walk(node, name, params):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
        params = params | {a.arg for a in node.args.args + node.args.kwonlyargs}
    if (
        isinstance(node, ast.Call)
        and node.args
        and isinstance(node.args[0], ast.Constant)
        and isinstance(node.args[0].value, str)
    ):
        f = node.func
        called = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else ''
        owner = f.value.id if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) else ''
        own_step = isinstance(f, ast.Name) and f.id in params
        if (called == 't' or (called == 'tell' and owner in ('', 'work'))) and not own_step:
            yield node.args[0].value, name, node.lineno
    for child in ast.iter_child_nodes(node):
        yield from _walk(child, name, params)


class Texts(unittest.TestCase):
    def test_every_key_used_is_there(self):
        missing = sorted({f'{key} ({name}:{line})' for key, name, line in used_keys() if key not in texts.TEXTS})
        self.assertEqual(missing, [])

    def test_every_text_has_both_languages(self):
        broken = sorted(
            k
            for k, v in texts.TEXTS.items()
            if not (isinstance(v, tuple) and len(v) == 2 and all(isinstance(x, str) and x for x in v))
        )
        self.assertEqual(broken, [])
