"""How closely a copied person follows the original, in metres. Poses are added while a joint is further off than NEAR; beyond KEEP the
copy is still used (every person must be posable), and the state says so ('far'). Apart from people.py so that the tests can read it
without Blender."""

NEAR, KEEP = 0.012, 0.03
