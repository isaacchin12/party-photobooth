"""Generates the original placeholder art for events/example (no third-party assets).

  python3 scripts/make-example-art.py

Needs Pillow (pip install pillow). Writes strip-bg.png, strip-fg.png and
icon.png next to events/example/config.json. Replace them with your own art.
"""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), "..", "events", "example")
W, H = 1080, 1920
TOP, BOTTOM = (34, 20, 74), (12, 8, 30)
ACCENT = (255, 122, 26)
PINK = (255, 46, 147)

def font(size):
    return ImageFont.load_default(size=size)

def bg():
    img = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):
        t = y / (H - 1)
        d.line([(0, y), (W, y)], fill=tuple(round(a + (b - a) * t) for a, b in zip(TOP, BOTTOM)))
    d.text((W / 2, 285), "EXAMPLE EVENT", font=font(64), fill=(255, 255, 255), anchor="mm")
    return img

def fg():
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    for i, y in enumerate(range(120, H - 100, 260)):
        for x in (45, W - 45):
            r = 30 if i % 2 else 22
            d.ellipse([x - r, y - r, x + r, y + r], fill=(ACCENT if i % 2 else PINK) + (255,))
    for x, y in ((60, 60), (W - 60, 60), (60, H - 60), (W - 60, H - 60)):
        d.polygon([(x, y - 44), (x + 14, y - 14), (x + 44, y), (x + 14, y + 14),
                   (x, y + 44), (x - 14, y + 14), (x - 44, y), (x - 14, y - 14)], fill=(255, 255, 255, 255))
    return img

def icon():
    img = Image.new("RGB", (256, 256), TOP)
    d = ImageDraw.Draw(img)
    d.ellipse([48, 48, 208, 208], fill=ACCENT)
    d.ellipse([96, 96, 160, 160], fill=TOP)
    return img

os.makedirs(OUT, exist_ok=True)
bg().save(os.path.join(OUT, "strip-bg.png"))
fg().save(os.path.join(OUT, "strip-fg.png"))
icon().save(os.path.join(OUT, "icon.png"))
