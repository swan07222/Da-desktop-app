"""Each text key is written once: a key in two tables, or twice in one dict literal, silently drops one of the wordings"""

import ast
from pathlib import Path
import unittest

from model3d_studio import texts

ADDON = Path(texts.__file__).resolve().parent


def literal_keys(file):
    """(key, line) of every string key of every dict literal in the file, one list per dict"""
    tree = ast.parse(file.read_text(encoding='utf-8'))
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            yield [(k.value, k.lineno) for k in node.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)]


class OneWording(unittest.TestCase):
    def test_no_key_twice_in_one_dict(self):
        twice = []
        for file in sorted(ADDON.glob('texts*.py')):
            for keys in literal_keys(file):
                seen = {}
                for key, line in keys:
                    if key in seen:
                        twice.append(f'{key} ({file.name}:{seen[key]} and :{line})')
                    seen[key] = line
        self.assertEqual(twice, [])

    def test_no_key_in_two_tables(self):
        tables = {}
        for file in sorted(ADDON.glob('texts*.py')):
            tree = ast.parse(file.read_text(encoding='utf-8'))
            for node in tree.body:
                if (
                    isinstance(node, ast.Assign)
                    and any(isinstance(t, ast.Name) and t.id == 'TEXTS' for t in node.targets)
                    and isinstance(node.value, ast.Dict)
                ):
                    for k in node.value.keys:
                        if isinstance(k, ast.Constant):
                            tables.setdefault(k.value, []).append(file.name)
        self.assertEqual({k: v for k, v in tables.items() if len(v) > 1}, {})

    def test_merge_raises_on_a_duplicate(self):
        with self.assertRaises(KeyError) as caught:
            texts.merge({'a': ('甲', 'A')}, {'b': ('乙', 'B')}, {'a': ('丙', 'C')})
        self.assertIn('a', str(caught.exception))
        self.assertEqual(texts.merge({'a': 1}, {'b': 2}), {'a': 1, 'b': 2})

    def test_useful_wordings_kept(self):
        texts.choose('en')
        try:
            self.assertIn('Room', texts.t('nothing_under'))
            self.assertEqual(texts.t('check_work'), 'Final check')
            self.assertNotIn('{zip}', texts.t('zip_where'))
        finally:
            texts.choose('zh')


if __name__ == '__main__':
    unittest.main()
