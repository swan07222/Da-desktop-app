"""Build the NSIS bitmaps with the company icon and wordmark: python scripts/installer-art.py
build/installerSidebar.bmp and build/uninstallerSidebar.bmp (164x314, the welcome and finish pages) and
build/installerHeader.bmp (150x57, the top right of the other pages). electron-builder finds them in build/ by name."""

from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / 'build'
FONTS = Path('C:/Windows/Fonts')
S = 4  # draw large, then shrink: smooth edges
NAME, LINE1, LINE2 = 'Ybtianke', '桌面客户端', 'Desktop'
PAPER, INK, ACCENT = '#f8f8f7', '#151d2c', '#f2d64b'
ART = ROOT / 'frontend' / 'img'


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size * S)


def place(canvas, path, center, width):
    asset = Image.open(path).convert('RGBA')
    asset = asset.resize((width * S, round(asset.height * width * S / asset.width)), Image.LANCZOS)
    x, y = center
    canvas.paste(asset, (x * S - asset.width // 2, y * S - asset.height // 2), asset)


def sidebar(subtitle, second=LINE2):
    im = Image.new('RGB', (164 * S, 314 * S), PAPER)
    d = ImageDraw.Draw(im)
    for x in range(2, 164, 10):
        for y in range(5, 204, 10):
            d.ellipse((x * S, y * S, x * S + S, y * S + S), fill='#d7d8d9')
    glow = Image.new('L', im.size)
    ImageDraw.Draw(glow).ellipse((32 * S, 66 * S, 132 * S, 166 * S), fill=175)
    im.paste(ACCENT, (0, 0, *im.size), glow.filter(ImageFilter.GaussianBlur(18 * S)))
    place(im, BUILD / 'icon.png', (82, 116), 128)
    for text, y, face, size, color in [
        (NAME, 218, 'segoeuib.ttf', 24, INK),
        (subtitle, 250, 'msyh.ttc', 12, INK),
        (second, 269, 'segoeui.ttf', 11, '#55565a'),
    ]:
        d.text((82 * S, y * S), text, font=font(face, size), fill=color, anchor='mm')
    return im.resize((164, 314), Image.LANCZOS)


def header():
    im = Image.new('RGB', (150 * S, 57 * S), 'white')
    place(im, ART / 'logo-wordmark.webp', (81, 28), 110)
    return im.resize((150, 57), Image.LANCZOS)


if __name__ == '__main__':
    sidebar(LINE1).save(BUILD / 'installerSidebar.bmp')
    sidebar('卸载', 'Uninstall').save(BUILD / 'uninstallerSidebar.bmp')
    header().save(BUILD / 'installerHeader.bmp')
    print('wrote build/installerSidebar.bmp, build/uninstallerSidebar.bmp, build/installerHeader.bmp')
