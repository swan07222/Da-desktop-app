"""Default names for Identify: the colour of the character."""
import unittest

from model3d_studio import colours


class Colours(unittest.TestCase):
    def test_words(self):
        for rgb, word in (((.9, .1, .1), 'red'), ((.1, .2, .9), 'blue'), ((.1, .7, .2), 'green'), ((.95, .9, .1), 'yellow'),
                          ((.95, .5, .05), 'orange'), ((.6, .1, .8), 'purple'), ((.03, .03, .03), 'black'), ((.95, .95, .95), 'white'),
                          ((.5, .5, .5), 'grey'), ((.4, .22, .08), 'brown'), ((1, .7, .75), 'pink'), ((.1, .8, .85), 'cyan')):
            self.assertEqual(colours.name_of(rgb), word, rgb)

    def test_material_colours_are_named_as_they_show(self):
        # the four people of a real starter file, as their materials keep them (linear): the last one shows yellow, not orange
        for linear, word in (((.67, .05, .05), 'red'), ((.03, .15, .69), 'blue'), ((.03, .34, .1), 'green'), ((.69, .35, .01), 'yellow')):
            self.assertEqual(colours.name_of(colours.to_display(linear)), word, linear)

    def test_hidden_materials_ties_and_shades(self):
        from types import SimpleNamespace as Row
        def mesh(rgb, count, hidden=False):
            mat = Row(use_nodes=False, diffuse_color=rgb)
            return Row(type='MESH', hide_render=hidden, material_slots=[Row(material=mat)],
                       data=Row(polygons=[Row(material_index=0)] * count))
        red, blue = mesh((1, 0, 0), 10), mesh((0, 0, 1), 10)
        self.assertIsNone(colours.dominant([red, blue]))
        self.assertEqual(colours.name_of(colours.dominant([red, blue, mesh((.9, 0, 0), 3),
                                                          mesh((0, 0, 1), 500, True)])), 'red')

    def test_names_differ(self):
        self.assertEqual(colours.unique(['red', 'blue']), ['red person', 'blue person'])
        self.assertEqual(colours.unique(['red', 'red', 'blue']), ['red person 1', 'red person 2', 'blue person'])


if __name__ == '__main__':
    unittest.main()
