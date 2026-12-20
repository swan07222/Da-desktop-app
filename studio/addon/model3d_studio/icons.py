"""Status signs: a colour always comes with its own shape."""

import math

import bpy.utils.previews

SIZE = 32
_made = None


def _inside(kind, x, y):
    """(inside the shape, inside the sign on it); x and y from -1 to 1"""
    if kind == 'good':
        body = math.hypot(x, y) < 0.92
        sign = (abs((y + 0.38) - (x + 0.12)) < 0.17 and -0.14 < x < 0.55) or (
            abs((y + 0.38) + (x + 0.12)) < 0.17 and -0.55 < x < -0.1
        )
    elif kind == 'warn':
        body = -0.82 < y < 0.9 and abs(x) < (0.9 - y) * 0.56
        sign = abs(x) < 0.1 and (-0.22 < y < 0.38 or -0.6 < y < -0.38)
    elif kind == 'bad':
        body = max(abs(x), abs(y)) < 0.88 and abs(x) + abs(y) < 1.28
        sign = min(abs(x - y), abs(x + y)) < 0.17 and max(abs(x), abs(y)) < 0.46
    elif kind == 'blank':
        body = sign = False
    else:
        body = math.hypot(x, y) < 0.5
        sign = False
    return body, sign


def register():
    global _made
    from .look import GOOD, WARN

    _made = bpy.utils.previews.new()
    for kind, colour in (
        ('good', GOOD),
        ('warn', WARN),
        ('bad', (0.898, 0.416, 0.365)),
        ('none', (0.6, 0.62, 0.64)),
        ('blank', (0, 0, 0)),
    ):
        pixels = []
        for j in range(SIZE):
            for i in range(SIZE):
                body = sign = 0
                for a in range(4):
                    for b in range(4):
                        hit = _inside(kind, (i + (a + 0.5) / 4) / SIZE * 2 - 1, (j + (b + 0.5) / 4) / SIZE * 2 - 1)
                        body += hit[0]
                        sign += hit[0] and hit[1]
                s = sign / body if body else 0
                pixels += [
                    *((c * (1 - s) + 0.07 * s) * body / 16 for c in colour),
                    body / 16,
                ]  # Blender wants the colour times the opacity
        icon = _made.new(kind)
        icon.image_size = icon.icon_size = (SIZE, SIZE)
        icon.image_pixels_float = icon.icon_pixels_float = pixels


def unregister():
    global _made
    if _made:
        bpy.utils.previews.remove(_made)
        _made = None


def sign(kind):
    return _made[kind].icon_id if _made else 0
