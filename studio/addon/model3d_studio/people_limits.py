"""How closely a copied person follows the original, in metres. Poses are added while a joint is further off than NEAR; beyond KEEP the
original is kept. Apart from people.py so that the tests can read it without Blender."""
NEAR, KEEP = .012, .03
