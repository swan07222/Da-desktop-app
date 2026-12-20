import json
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import re
import unittest

from model3d_studio import cards

HERE = Path(__file__).resolve().parent
QC = BUILT_TOOL / 'app/skills/white-model-script-qc/scripts'
RAW = json.loads((HERE / 'sample/practice.qc.json').read_text('utf-8'))


def ids_in_checker():
    found = set()
    for file in QC.rglob('*.py'):
        if file.name in ('self_test.py', 'vlm.py', 'catalog.py', 'store.py'):
            continue
        text = file.read_text('utf-8')
        found |= set(re.findall(r'"id":\s*"([a-z][a-z0-9_]+)"', text)) | set(
            re.findall(r'\b(?:fail|warn)\("([a-z][a-z0-9_]+)"', text)
        )
        found |= set(re.findall(r'"([a-z_]+)":\s*"D[1-4]"', text)) | set(re.findall(r'\("(footage_[a-z]+)",', text)) - {
            'footage_person'
        }  # a field, not a finding
    return found


class Cards(unittest.TestCase):
    def test_new_issue_at_the_same_count(self):
        from dataclasses import replace

        original = cards.cards(RAW)[0]
        other = replace(original, who='Another person')
        self.assertEqual(cards.new_findings([original], [other]), [other])
        self.assertEqual(cards.new_findings([original], [original]), [])
        self.assertEqual(cards.new_findings([original], [original, original]), [original])
        self.assertEqual(
            cards.new_findings([replace(original, level='warn')], [replace(original, level='fail')])[0].level, 'fail'
        )

    def test_every_finding_of_the_checker_has_a_card(self):
        ids = ids_in_checker()
        self.assertGreater(len(ids), 75)
        self.assertEqual(sorted(ids - set(cards.DATA['cards'])), [], 'finding ids without a card')
        self.assertEqual(sorted(set(cards.DATA['cards']) - ids), [], 'cards for ids the checker does not have')

    def test_every_card_is_complete_in_both_languages(self):
        for name, entry in {**cards.DATA['cards'], 'fallback': cards.DATA['fallback']}.items():
            words = {**cards.DATA['shared'].get(entry.get('same'), {}), **entry}
            self.assertIn(words['group'], cards.GROUPS, name)
            for pair in (words['title'], words['why'], *words['do'], *([words['what']] if 'what' in words else [])):
                self.assertEqual(len(pair), 2, name)
                self.assertTrue(re.search(r'[一-鿿]', pair[0]), f'{name}: {pair[0]}')
                self.assertTrue(pair[1] and not re.search(r'[一-鿿]', pair[1]), f'{name}: {pair[1]}')

    def test_real_report_of_the_practice_shot(self):
        made = cards.cards(RAW, {'人物_A': 'Man in the red coat'})
        self.assertEqual(
            [(c.id, c.group) for c in made], [('contact', 'you'), ('floating', 'you'), ('alignment_unverified', 'eyes')]
        )
        first = made[0]
        self.assertEqual(
            (first.who, first.frame, first.frames, first.score_part, first.fix),
            ('人物_A', 38, [34, 35, 36, 37, 38], 'D2', 'feet_on_floor'),
        )
        self.assertIn('Man in the red coat is 10.4 cm above the floor', first.text[1])
        self.assertIn('34-38', first.text[1])
        self.assertEqual(cards.score(RAW), ([('D1', 5.0), ('D2', 2.0), ('D3', 5.0), ('D4', 4.0)], 2.0))

    def test_failures_first_then_what_costs_the_most_and_none_is_tucked_away(self):
        def find(name, level):
            return {'id': name, 'level': level, 'msg': name}

        raw = {
            'findings': [
                find('shot_cut', 'warn'),
                find('alignment_unverified', 'warn'),
                find('person_jump', 'warn'),
                find('limb_snap', 'warn'),
                find('scene_missing', 'fail'),
            ],
            'dimensions': {
                'D1': {'score': 4.0, 'findings': ['person_jump']},
                'D2': {'score': 2.0, 'findings': ['limb_snap']},
            },
        }
        made = cards.cards(raw)
        self.assertEqual(
            [c.id for c in made], ['scene_missing', 'limb_snap', 'person_jump', 'alignment_unverified', 'shot_cut']
        )
        self.assertEqual([cards.section(c) for c in made], ['fix', 'fix', 'fix', 'look', 'other'])
        self.assertEqual([cards.points_lost(c, raw) for c in made[1:3]], [3.0, 1.0])
        self.assertEqual(cards.points_lost(made[0], raw), 0.0, 'a card with no part of the score costs nothing')

    def test_places_come_from_the_fields(self):
        person = {
            'motion': {
                'jumps': [{'frame': 25, 'step_m': 1.2}],
                'snaps': [{'part': '左小臂', 'frame': 9, 'deg': 80}],
                'turns': [],
            },
            'foot_slide': {'worst': {'part': '左脚', 'frames': [3, 6]}},
            'penetration': {'worst': {'part': '头', 'object': 'wall', 'frame': 7}},
        }
        raw = {
            'layers': {
                'geometry': {
                    'characters': {'p': person},
                    'camera': {'jumps': [{'frame': 12, 'step_m': 0.8, 'step_deg': 3, 'camera': 'Cam'}]},
                }
            }
        }

        def make(i):
            return cards.card({'id': i, 'level': 'fail', 'msg': 'p ...'}, raw)

        self.assertEqual(
            (make('person_jump').frame, make('limb_snap').part, make('foot_slide').frames), (25, '左小臂', [3, 4, 5, 6])
        )
        self.assertIn('left forearm', make('limb_snap').text[1])
        self.assertEqual((make('penetration').object, make('penetration').frame), ('wall', 7))
        self.assertEqual((make('camera_jump').object, make('camera_jump').frame), ('Cam', 12))

    def test_unknown_or_changed_findings_are_never_hidden(self):
        made = cards.cards(
            {
                'findings': [
                    {'id': 'brand_new', 'level': 'warn', 'msg': 'xyz'},
                    {'id': 'contact', 'level': 'fail', 'msg': 'abc'},
                    {'id': 'odd', 'level': 'severe', 'msg': 'q'},
                ]
            }
        )
        self.assertEqual({c.id: c.text[1] for c in made}, {'brand_new': 'xyz', 'contact': 'abc', 'odd': 'q'})

    def test_frames_text(self):
        self.assertEqual(cards.frames_text([38, 37, 36, 12]), '12, 36-38')


if __name__ == '__main__':
    unittest.main()
