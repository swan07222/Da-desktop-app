"""Draw the installer pictures from the app icon: python scripts/installer-art.py
build/installerSidebar.bmp and build/uninstallerSidebar.bmp (164x314, the welcome and finish pages) and
build/installerHeader.bmp (150x57, the top right of the other pages). electron-builder finds them in build/ by name."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / 'build'
FONTS = Path('C:/Windows/Fonts')
S = 4                                   # draw large, then shrink: smooth edges
NAME, LINE1, LINE2 = 'Ybtianke', '桌面客户端', 'Desktop'
TOP, BOTTOM = (14, 30, 72), (28, 64, 148)


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size * S)


def logo(size):
    im = Image.open(BUILD / 'icon.png').convert('RGBA')
    box = im.getbbox()
    im = im.crop(box) if box else im
    im.thumbnail((size, size), Image.LANCZOS)
    return im


def sidebar(subtitle, second=LINE2):
    w, h = 164 * S, 314 * S
    im = Image.new('RGB', (w, h))
    d = ImageDraw.Draw(im)
    for y in range(h):
        t = y / (h - 1)
        d.line([(0, y), (w, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    # soft rings behind the logo
    cx, cy = w // 2, 92 * S
    for r, a in ((70, 18), (58, 26)):
        ring = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(ring).ellipse([cx - r * S, cy - r * S, cx + r * S, cy + r * S], fill=(255, 255, 255, a))
        im.paste(ring, (0, 0), ring)
    disc = 46 * S
    ImageDraw.Draw(im).ellipse([cx - disc, cy - disc, cx + disc, cy + disc], fill=(255, 255, 255))
    mark = logo(70 * S)
    im.paste(mark, (cx - mark.width // 2, cy - mark.height // 2), mark)
    d = ImageDraw.Draw(im)
    f = font('msyhbd.ttc', 24)
    d.text((cx, 172 * S), NAME, font=f, fill=(255, 255, 255), anchor='mm')
    d.line([(cx - 22 * S, 194 * S), (cx + 22 * S, 194 * S)], fill=(239, 68, 68), width=2 * S)
    d.text((cx, 212 * S), subtitle, font=font('msyh.ttc', 11), fill=(203, 213, 245), anchor='mm')
    d.text((cx, 230 * S), second, font=font('msyh.ttc', 9), fill=(148, 163, 210), anchor='mm')
    return im.resize((164, 314), Image.LANCZOS)


def header():
    w, h = 150 * S, 57 * S
    im = Image.new('RGB', (w, h), (255, 255, 255))
    mark = logo(44 * S)
    im.paste(mark, (w - mark.width - 8 * S, (h - mark.height) // 2), mark)
    return im.resize((150, 57), Image.LANCZOS)


if __name__ == '__main__':
    sidebar(LINE1).save(BUILD / 'installerSidebar.bmp')
    sidebar('卸载', 'Uninstall').save(BUILD / 'uninstallerSidebar.bmp')
    header().save(BUILD / 'installerHeader.bmp')
    print('wrote build/installerSidebar.bmp, build/uninstallerSidebar.bmp, build/installerHeader.bmp')
