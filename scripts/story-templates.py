"""Canva guide templates for an event's Instagram-story strip styles.

Reads the geometry from events/<slug>/config.json, so the templates can't
drift from what composeStrip() draws. Needs Pillow (pip install pillow) and
macOS system fonts.

  python3 scripts/story-templates.py events/example           # canva/story-template-<id>.png
  python3 scripts/story-templates.py events/example --mocks   # + canva/story-mock-<id>.png (fake IG overlay)
  python3 scripts/story-templates.py events/example --placeholder-art   # overwrites strip-bg/fg-<id>.png!
"""
import json, os, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

EVENT_DIR = sys.argv[1]
FLAGS = set(sys.argv[2:])
OUT = os.path.join(EVENT_DIR, "canva")
os.makedirs(OUT, exist_ok=True)
CFG = json.load(open(os.path.join(EVENT_DIR, "config.json")))
W, H = CFG["layout"]["W"], CFG["layout"]["H"]
DEAD_TOP, DEAD_BOT = 250, 250
SAFE_BOTTOM = H - DEAD_BOT  # 1670
SIDE_SAFE = 60

LAYOUTS = {}
for st in CFG["styles"]:
    L = {**CFG["layout"], **st["layout"]}
    LAYOUTS[st["id"]] = dict(n=L.get("COUNT", 3), cols=L.get("COLS", 1), **{k: L[k] for k in
                             ("SIDE_PAD", "PHOTO_H", "PHOTO_GAP", "HEADER_H", "FOOTER_H", "captionY", "dateY")})

def font(size, bold=True, mono=False):
    if mono:
        return ImageFont.truetype("/System/Library/Fonts/Menlo.ttc", size, index=1 if bold else 0)
    return ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf" if bold
                              else "/System/Library/Fonts/Supplemental/Arial.ttf", size)

def windows(L):
    cols = L.get("cols", 1)
    g = L["PHOTO_GAP"]
    pw = (W - 2 * L["SIDE_PAD"] - g * (cols - 1)) // cols
    rows = L["n"] // cols
    out = []
    for i in range(L["n"]):
        r, c = divmod(i, cols)
        out.append((L["SIDE_PAD"] + c * (pw + g), L["HEADER_H"] + r * (L["PHOTO_H"] + g), pw, L["PHOTO_H"]))
    footer_top = L["HEADER_H"] + rows * L["PHOTO_H"] + (rows - 1) * g
    assert footer_top + L["FOOTER_H"] == H, (footer_top, L)
    return out, footer_top

def ctext(d, xy, s, f, fill, anchor="mm"):
    d.text(xy, s, font=f, fill=fill, anchor=anchor)

def hatch(img, box, color, alpha, label, sub):
    x0, y0, x1, y1 = box
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    d.rectangle(box, fill=color + (alpha,))
    for k in range(-H, W + H, 28):
        d.line([(x0 + k, y0), (x0 + k + (y1 - y0), y1)], fill=color + (90,), width=3)
    img.alpha_composite(ov)
    d = ImageDraw.Draw(img)
    cy = (y0 + y1) // 2
    ctext(d, (W // 2, cy - 22), label, font(34), (150, 20, 20))
    ctext(d, (W // 2, cy + 24), sub, font(24, bold=False), (150, 20, 20))

def dashed_v(d, x, y0, y1, fill, dash=14, gap=10, width=2):
    y = y0
    while y < y1:
        d.line([(x, y), (x, min(y + dash, y1))], fill=fill, width=width)
        y += dash + gap

def template(name, L):
    img = Image.new("RGBA", (W, H), (244, 241, 236, 255))
    d = ImageDraw.Draw(img)
    wins, footer_top = windows(L)

    # Title zone (safe, above photos)
    d.rectangle((0, DEAD_TOP, W, L["HEADER_H"]), fill=(214, 228, 250, 255))
    ctext(d, (W // 2, (DEAD_TOP + L["HEADER_H"]) // 2), "TITLE ZONE  (your art)", font(30), (40, 80, 160))

    # Caption/date zone (booth prints this)
    d.rectangle((0, footer_top, W, SAFE_BOTTOM), fill=(214, 240, 220, 255))
    cap_y = footer_top + L["captionY"]
    date_y = footer_top + L["dateY"]
    ctext(d, (W // 2, cap_y), "booth prints caption here (white) · keep art dark", font(26), (30, 120, 60), anchor="ms")
    ctext(d, (W // 2, date_y), "DD · MM · YYYY  (date)", font(20, mono=True), (30, 120, 60), anchor="ms")

    # Side art zones (label only when there's room)
    if L["SIDE_PAD"] >= 200:
        for x in (L["SIDE_PAD"] // 2, W - L["SIDE_PAD"] // 2):
            lab = Image.new("RGBA", (700, 60), (0, 0, 0, 0))
            ImageDraw.Draw(lab).text((350, 30), "ART / STICKERS", font=font(30), fill=(150, 140, 120), anchor="mm")
            lab = lab.rotate(90, expand=True)
            img.alpha_composite(lab, (x - 30, (L["HEADER_H"] + footer_top) // 2 - 350))

    # Photo windows
    for i, (x, y, w, h) in enumerate(wins):
        d.rectangle((x, y, x + w - 1, y + h - 1), fill=(170, 170, 170, 255), outline=(60, 60, 60, 255), width=3)
        d.line([(x, y), (x + w, y + h)], fill=(150, 150, 150), width=2)
        d.line([(x + w, y), (x, y + h)], fill=(150, 150, 150), width=2)
        ctext(d, (x + w // 2, y + h // 2 - 24), f"PHOTO {i + 1}", font(44), (30, 30, 30))
        ctext(d, (x + w // 2, y + h // 2 + 26), f"{w}×{h}  ·  x{x} y{y}", font(24, mono=True), (30, 30, 30))

    # Dead bands (drawn last so they read on top)
    hatch(img, (0, 0, W, DEAD_TOP), (220, 40, 40), 55, "INSTAGRAM UI  ·  0–250px",
          "art bleed OK · no text, logos or faces")
    hatch(img, (0, SAFE_BOTTOM, W, H), (220, 40, 40), 55, f"INSTAGRAM UI  ·  {SAFE_BOTTOM}–{H}px",
          "reply bar · art bleed OK · no text")
    d = ImageDraw.Draw(img)
    for x in (SIDE_SAFE, W - SIDE_SAFE):
        dashed_v(d, x, DEAD_TOP, SAFE_BOTTOM, (220, 40, 40))
    ctext(d, (W - 12, DEAD_TOP + 8), f"1080×1920 · {L['n']}-up · keep text 60px from edges",
          font(16, bold=False), (120, 120, 120), anchor="rt")
    img.convert("RGB").save(os.path.join(OUT, f"story-template-{name}.png"))

def standin(w, h, seed):
    """Synthetic 'guest' photo: coloured backdrop + simple silhouettes."""
    palettes = [((70, 40, 90), (240, 130, 60)), ((30, 50, 80), (200, 90, 150)), ((50, 30, 30), (250, 180, 80))]
    a, b = palettes[seed % 3]
    im = Image.new("RGB", (w, h))
    px = im.load()
    for yy in range(h):
        t = yy / h
        c = tuple(int(a[k] * (1 - t) + b[k] * t) for k in range(3))
        for xx in range(w):
            px[xx, yy] = c
    d = ImageDraw.Draw(im)
    people = 2 + seed % 2
    for p in range(people):
        cx = int(w * (p + 1) / (people + 1)) + (seed * 17 % 30) - 15
        r = int(h * 0.13)
        cy = int(h * 0.42) + (p % 2) * 12
        d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(25, 18, 30))
        d.rounded_rectangle((cx - int(r * 1.9), cy + int(r * 1.15), cx + int(r * 1.9), h + 40), radius=r, fill=(25, 18, 30))
    return im.filter(ImageFilter.GaussianBlur(1))

def mock(name, L):
    img = Image.new("RGBA", (W, H))
    px = img.load()
    for yy in range(H):
        t = yy / H
        c = (int(20 + 25 * t), int(10 + 8 * t), int(35 + 20 * (1 - t)), 255)
        for xx in range(W):
            px[xx, yy] = c
    d = ImageDraw.Draw(img)
    wins, footer_top = windows(L)
    # a few "sticker" blobs in the dead bands / side margins to show art bleed
    for (x, y, r) in [(90, 150, 70), (990, 120, 55), (120, 1800, 80), (960, 1780, 65), (60, 900, 40), (1020, 1100, 45)]:
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 122, 26, 255))
    ctext(d, (W // 2, (DEAD_TOP + L["HEADER_H"]) // 2 + 4), "EXAMPLE EVENT", font(52 if L["n"] == 3 else 58), (255, 122, 26))
    for i, (x, y, w, h) in enumerate(wins):
        img.paste(standin(w, h, i), (x, y))
    cap_y = footer_top + L["captionY"]
    date_y = footer_top + L["dateY"]
    ctext(d, (W // 2, cap_y), "Thanks for coming", font(30), (255, 255, 255), anchor="ms")
    ctext(d, (W // 2, date_y), "DD · MM · YYYY", font(18, mono=True), (230, 230, 230), anchor="ms")

    # Fake Instagram story chrome
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    o = ImageDraw.Draw(ov)
    o.rectangle((0, 0, W, 230), fill=(0, 0, 0, 70))
    o.rounded_rectangle((24, 36, W - 24, 42), radius=3, fill=(255, 255, 255, 220))
    o.ellipse((32, 70, 112, 150), fill=(200, 200, 200, 255), outline=(255, 255, 255, 255), width=4)
    o.text((130, 110), "example  ·  2h", font=font(34), fill=(255, 255, 255, 255), anchor="lm")
    o.text((W - 60, 110), "···   ✕", font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", 40), fill=(255, 255, 255, 255), anchor="rm")
    o.rectangle((0, H - 220, W, H), fill=(0, 0, 0, 90))
    o.rounded_rectangle((32, H - 170, W - 250, H - 70), radius=50, outline=(255, 255, 255, 230), width=3)
    o.text((80, H - 120), "Send message", font=font(34, bold=False), fill=(255, 255, 255, 230), anchor="lm")
    o.text((W - 60, H - 120), "♡   ➤", font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", 54), fill=(255, 255, 255, 255), anchor="rm")
    img.alpha_composite(ov)
    img.convert("RGB").save(os.path.join(OUT, f"story-mock-{name}.png"))

for name, L in LAYOUTS.items():
    template(name, L)
    if "--mocks" in FLAGS:
        mock(name, L)

def placeholder_art(name, L, outdir):
    """Stand-in strip-bg/strip-fg until the real Canva art lands."""
    bg = Image.new("RGBA", (W, H))
    px = bg.load()
    for yy in range(H):
        t = yy / H
        c = (int(20 + 25 * t), int(10 + 8 * t), int(35 + 20 * (1 - t)), 255)
        for xx in range(W):
            px[xx, yy] = c
    d = ImageDraw.Draw(bg)
    wins, footer_top = windows(L)
    for (x, y, w, h) in wins:
        d.rectangle((x - 8, y - 8, x + w + 7, y + h + 7), fill=(255, 122, 26, 255))
        d.rectangle((x, y, x + w - 1, y + h - 1), fill=(12, 8, 16, 255))
    for (x, y, r) in [(90, 150, 70), (990, 120, 55), (120, 1800, 80), (960, 1780, 65)]:
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 122, 26, 255))
    bg.convert("RGB").save(os.path.join(outdir, f"strip-bg-{name}.png"))

    fg = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(fg)
    ctext(d, (W // 2, (DEAD_TOP + L["HEADER_H"]) // 2 + 4), "EXAMPLE EVENT",
          font(52 if L["n"] == 3 else 58), (255, 122, 26, 255))
    x, y, w, h = wins[0]
    d.ellipse((x + w - 40, y - 30, x + w + 30, y + 40), fill=(255, 122, 26, 255))  # sticker overlapping a photo edge
    fg.save(os.path.join(outdir, f"strip-fg-{name}.png"))

if "--placeholder-art" in FLAGS:
    for name, L in LAYOUTS.items():
        placeholder_art(name, L, EVENT_DIR)
print("wrote", ", ".join(sorted(os.listdir(OUT))))
