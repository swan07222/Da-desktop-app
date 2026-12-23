"""Build the offline chat pack from original drawings. Pass a second output path for mobile."""

import base64
import io
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / 'frontend/src/features/chat/gifs.json'
INK, YELLOW, PINK, BLUE = '#251e28', '#ffda43', '#ff647b', '#4f9ee8'
PACK = [
    ('hello', 'Hello', '你好', '#ccedea'),
    ('laugh', 'Laughing', '大笑', '#dce8ff'),
    ('love', 'Love', '喜欢', '#ffdcdf'),
    ('party', 'Celebrate', '庆祝', '#ded7ff'),
    ('cool', 'Cool', '酷', '#d8efc8'),
    ('wow', 'Wow', '惊讶', '#ffdfbc'),
    ('tears', 'Crying', '哭泣', '#dce8ff'),
    ('sleep', 'Sleepy', '困了', '#e6dbfa'),
    ('wink', 'Wink', '眨眼', '#ffeeab'),
    ('focus', 'Thinking', '思考', '#d2efe6'),
    ('oops', 'Oops', '尴尬', '#ffded5'),
    ('star', 'Amazing', '太棒了', '#f6dbf4'),
]
S = 3
N = 20


def frame(kind, bg, i):
    angle = math.tau * i / N
    beat = math.sin(angle)
    lift = (1 - math.cos(angle * 2)) / 2
    x, y = 80 + 4 * beat, 86 - (16 if kind in ('laugh', 'party') else 7) * lift
    if kind == 'hello':
        x -= 12
    im = Image.new('RGB', (160 * S, 160 * S), bg)
    d = ImageDraw.Draw(im)

    def oval(a, b, rx, ry, fill=INK, edge=None):
        d.ellipse(((a - rx) * S, (b - ry) * S, (a + rx) * S, (b + ry) * S), fill, edge, 3 * S)

    def line(points, color=INK, width=4):
        d.line([(a * S, b * S) for a, b in points], fill=color, width=width * S, joint='curve')
        for a, b in (points[0], points[-1]):
            oval(a, b, width / 2, width / 2, color)

    def curve(a, b, w, h):
        line([(a + w * t / 10, b + h * (1 - (t / 10) ** 2)) for t in range(-10, 11)])

    def star(a, b, r, fill, n=4):
        pts = []
        for k in range(n * 2):
            theta = math.pi * k / n
            radius = r * (0.46 if k % 2 else 1)
            pts.append((S * (a + radius * math.sin(theta)), S * (b - radius * math.cos(theta))))
        d.polygon(pts, fill)

    def heart(a, b, r):
        oval(a - r * 0.42, b - r * 0.26, r * 0.56, r * 0.56, PINK)
        oval(a + r * 0.42, b - r * 0.26, r * 0.56, r * 0.56, PINK)
        d.polygon([(S * (a + r * dx), S * (b + r * dy)) for dx, dy in [(-0.9, 0), (0, 1), (0.9, 0)]], PINK)

    oval(80, 143, 39 - 8 * lift, 5, '#baa9ae')
    oval(x, y, 51, 51, '#efaa24', INK)
    oval(x, y - 4, 47, 43, YELLOW)
    oval(x - 19, y - 35, 9, 3, '#fff4aa')
    for side in (-1, 1):
        a, b = x + side * 19, y - 6
        oval(x + side * 31, y + 9, 8, 4, '#ff9980')
        if kind == 'love':
            heart(a, b, 12 + 3 * lift)
        elif kind == 'star':
            star(a, b, 12 + 3 * lift, INK, 5)
        elif kind in ('laugh', 'party') or (kind == 'wink' and side == 1 and i < 12):
            curve(a, b + 2, 8, -7)
        elif kind in ('sleep', 'tears'):
            curve(a, b, 7, 4 if kind == 'sleep' else -4)
        elif kind == 'cool':
            oval(a, b, 16, 13, INK)
            line([(a - 7 + beat * 4, b + 3), (a + beat * 4, b - 5)], 'white', 2)
            line([(a - 17, b - 9), (a + 17, b - 9)])
        elif kind == 'wow':
            oval(a, b, 11, 12, 'white', INK)
            oval(a, b + 1, 4, 5)
        else:
            oval(a + (beat * 5 if kind in ('focus', 'oops') else 0), b, 4, 1 if i == 16 else 7)
    if kind in ('laugh', 'party', 'star'):
        oval(x, y + 16, 14, 9 + 4 * lift)
        oval(x, y + 20 + 4 * lift, 8, 3, PINK)
    elif kind in ('wow', 'sleep'):
        oval(x, y + 16, 6 + lift * 2, 5 + lift * 6)
    elif kind in ('focus', 'oops'):
        line([(x - 7, y + 15), (x + 7, y + 15 - 3 * beat)])
    else:
        curve(x, y + 14, 12, -6 if kind == 'tears' else 6 + lift * 2)

    if kind == 'hello':
        a, b = 131 + 8 * math.sin(angle * 2), 86 + 3 * beat
        line([(x + 35, y + 33), (120, 110), (a, b)], INK, 14)
        oval(a, b, 14, 18, YELLOW, INK)
        oval(a - 11, b + 2, 6, 8, YELLOW, INK)
        curve(a, b - 26, 12, -5)
    elif kind == 'party':
        for k in range(13):
            a, b = (k * 47 + 6 * beat) % 152 + 4, (k * 31 + i * 8) % 160
            if (a - x) ** 2 + (b - y) ** 2 > 47**2:
                line([(a, b), (a + 4 * beat, b + 5)], [PINK, BLUE, INK, '#19aa86'][k % 4], 3)
    elif kind == 'tears':
        for side in (-1, 1):
            for k in range(3):
                t = (i / N + k / 3) % 1
                oval(x + side * (24 + 42 * t), y - 1 + 54 * t * t, 4, 5 + t * 2, BLUE)
    elif kind == 'sleep':
        for k in range(2):
            a, b = 119 + k * 18 + 4 * beat, 32 - k * 16 - lift * 5
            line([(a - 5, b - 5), (a + 5, b - 5), (a - 5, b + 5), (a + 5, b + 5)], INK, 2)
    elif kind == 'focus':
        oval(x + 13, y + 33 - lift * 6, 14, 10, YELLOW, INK)
        for k in range(3):
            oval(114 + k * 12, 20, 3, 3 + 2 * math.sin(angle - k))
    elif kind == 'oops':
        oval(x + 38, y - 24 + lift * 14, 7, 10, BLUE, INK)
    elif kind == 'love':
        heart(24, 32 + 9 * beat, 10)
        heart(136, 28 - 6 * beat, 13)
    else:
        star(24, 34, 9 + beat * 4, INK)
        star(136, 28, 10 - beat * 4, INK)
        star(138, 54, 5 + beat * 2, 'white')
    return im.resize((160, 160), Image.Resampling.LANCZOS).quantize(32)


def encode(kind, en, zh, background):
    frames = [frame(kind, background, i) for i in range(N)]
    stream = io.BytesIO()
    frames[0].save(stream, 'GIF', append_images=frames[1:], duration=80, save_all=True, loop=0)
    still = io.BytesIO()
    frames[0].save(still, 'PNG')
    return dict(
        id=kind,
        en=en,
        zh=zh,
        gif=base64.b64encode(stream.getvalue()).decode(),
        png=base64.b64encode(still.getvalue()).decode(),
    )


if __name__ == '__main__':
    data = json.dumps([encode(*item) for item in PACK], ensure_ascii=False, indent=2) + '\n'
    OUT.write_text(data, encoding='utf-8', newline='\n')
    if len(sys.argv) > 1:
        Path(sys.argv[1]).write_text(data, encoding='utf-8', newline='\n')
