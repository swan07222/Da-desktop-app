"""Default names for Identify: the colour of the character."""

import unittest

from model3d_studio import colours


class Colours(unittest.TestCase):
    def test_words(self):
        for rgb, word in (
            ((0.9, 0.1, 0.1), 'red'),
            ((0.1, 0.2, 0.9), 'blue'),
            ((0.1, 0.7, 0.2), 'green'),
            ((0.95, 0.9, 0.1), 'yellow'),
            ((0.95, 0.5, 0.05), 'orange'),
            ((0.6, 0.1, 0.8), 'purple'),
            ((0.03, 0.03, 0.03), 'black'),
            ((0.95, 0.95, 0.95), 'white'),
            ((0.5, 0.5, 0.5), 'grey'),
            ((0.4, 0.22, 0.08), 'brown'),
            ((1, 0.7, 0.75), 'pink'),
            ((0.1, 0.8, 0.85), 'cyan'),
        ):
            self.assertEqual(colours.name_of(rgb), word, rgb)

    def test_material_colours_are_named_as_they_show(self):
        # the four people of a real starter file, as their materials keep them (linear): the last one shows yellow, not orange
        for linear, word in (
            ((0.67, 0.05, 0.05), 'red'),
            ((0.03, 0.15, 0.69), 'blue'),
            ((0.03, 0.34, 0.1), 'green'),
            ((0.69, 0.35, 0.01), 'yellow'),
        ):
            self.assertEqual(colours.name_of(colours.to_display(linear)), word, linear)

    def test_hidden_materials_ties_and_shades(self):
        from types import SimpleNamespace as Row

        def mesh(rgb, count, hidden=False):
            mat = Row(use_nodes=False, diffuse_color=rgb)
            return Row(
                type='MESH',
                hide_render=hidden,
                material_slots=[Row(material=mat)],
                data=Row(polygons=[Row(material_index=0)] * count),
            )

        red, blue = mesh((1, 0, 0), 10), mesh((0, 0, 1), 10)
        self.assertIsNone(colours.dominant([red, blue]))
        self.assertEqual(
            colours.name_of(colours.dominant([red, blue, mesh((0.9, 0, 0), 3), mesh((0, 0, 1), 500, True)])), 'red'
        )

    def test_names_differ(self):
        self.assertEqual(colours.unique(['red', 'blue']), ['red person', 'blue person'])
        self.assertEqual(colours.unique(['red', 'red', 'blue']), ['red person 1', 'red person 2', 'blue person'])


if __name__ == '__main__':
    unittest.main()
