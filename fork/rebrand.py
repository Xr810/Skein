#!/usr/bin/env python3
"""Replace T3 logos, icons and product name with this fork's own branding.

Safe to run again, for example after rebasing onto a new upstream release:

    pip install pillow && python3 fork/rebrand.py

Interface sentences that mention "T3 Code" are left alone on purpose. They are looked up by a
hash of the English text, so editing them would drop their translations.
"""

import re
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw

NAME = "Skein"
ROOT = Path(__file__).resolve().parent.parent
FOREGROUND = (255, 209, 102, 255)
BACKGROUNDS = {"dev": (38, 70, 120), "nightly": (74, 40, 92), "prod": (18, 60, 52)}

# A skein of geese: five birds flying in a V. It fills the box the T3 mark used,
# x 15.53 to 109.93 and y 37 to 93.96, so every viewBox and size stays valid.
LEFT, TOP, RIGHT, BOTTOM = 15.5309, 37.0, 109.925, 93.96


def bird(x, y, wing=11.5, rise=10, body=12):
    """A chevron with its beak at x, y."""
    return [(x, y), (x + wing, y + rise), (x + wing, y + rise + body), (x, y + body),
            (x - wing, y + rise + body), (x - wing, y + rise)]


BIRDS = [bird(62.73, 37), bird(44.88, 54.5), bird(80.58, 54.5), bird(27.03, 72), bird(98.43, 72)]
T3_PATH = re.compile(r"M33\.4509[ ,]93V47\.56[^\"]*?93\.96Z")
MARK_PATH = "".join("M" + "L".join(f"{x:.2f} {y:.2f}" for x, y in shape) + "Z" for shape in BIRDS)


def draw_mark(image, box, color):
    """Draw the mark centered in box, antialiased, and keep its proportions."""
    left, top, right, bottom = box
    scale = min((right - left) / (RIGHT - LEFT), (bottom - top) / (BOTTOM - TOP))
    dx = (left + right - (LEFT + RIGHT) * scale) / 2
    dy = (top + bottom - (TOP + BOTTOM) * scale) / 2
    mask = Image.new("L", (image.width * 4, image.height * 4))
    pen = ImageDraw.Draw(mask)
    for shape in BIRDS:
        pen.polygon([((x * scale + dx) * 4, (y * scale + dy) * 4) for x, y in shape], fill=255)
    image.paste(color, mask=mask.resize(image.size, Image.Resampling.LANCZOS))


def icon(source, background):
    """Keep the outline and shadow of the source icon, replace everything inside it."""
    source = source.convert("RGBA")
    alpha = source.getchannel("A")
    solid = alpha.point(lambda a: 255 if a > 200 else 0)
    shadow = Image.new("RGBA", source.size, (0, 0, 0, 0))
    shadow.putalpha(alpha)
    body = Image.new("RGBA", source.size, (*background, 255))
    body.putalpha(alpha)
    result = Image.composite(body, shadow, solid)
    left, top, right, bottom = solid.getbbox() or (0, 0, *source.size)
    inset = (right - left) * 0.18
    draw_mark(result, (left + inset, top + inset, right - inset, bottom - inset), FOREGROUND)
    return result


def save(image, path):
    if path.suffix == ".webp":
        image.save(path, lossless=True)
    else:
        image.save(path)


def replace_icon(path, background):
    with Image.open(path) as source:
        if path.suffix != ".ico":
            save(icon(source, background), path)
            return
        sizes = sorted(source.info["sizes"])
        source.size = sizes[-1]
        largest = icon(source, background)
    largest.save(path, sizes=sizes)


def replace_mark(path):
    """An image that is only the mark on transparency."""
    with Image.open(path) as source:
        source = source.convert("RGBA")
    result = Image.new("RGBA", source.size, (0, 0, 0, 0))
    color = (28, 30, 34, 255) if "welcome-motion" in path.parts else (255, 255, 255, 255)
    draw_mark(result, source.getbbox(), color)
    save(result, path)


def replace_picture(path):
    """Artwork and screenshots that show T3 branding become a plain card with the mark."""
    light = path.stem.endswith("light")
    with Image.open(path) as source:
        size = source.size
    result = Image.new("RGB", size, (255, 255, 255) if light else BACKGROUNDS["prod"])
    width, height = size
    box = (width * 0.4, height * 0.3, width * 0.6, height * 0.7)
    draw_mark(result, box, BACKGROUNDS["prod"] if light else FOREGROUND[:3])
    save(result, path)


def replace_images():
    for channel, background in BACKGROUNDS.items():
        for path in (ROOT / "assets" / channel).glob("*.*"):
            if path.suffix in (".png", ".ico"):
                replace_icon(path, background)

    # The web app ships the development icons as its public copies.
    for source in (ROOT / "assets/dev").glob("blueprint-web-*"):
        name = source.name.removeprefix("blueprint-web-")
        name = "apple-touch-icon.png" if name == "apple-touch-180.png" else name
        (ROOT / "apps/web/public" / name).write_bytes(source.read_bytes())

    for name in (
        "docs/public/apple-touch-icon.png",
        "docs/public/favicon.ico",
        "marketing/public/apple-touch-icon.png",
        "marketing/public/favicon-16x16.png",
        "marketing/public/favicon-32x32.png",
        "marketing/public/favicon.ico",
        "marketing/src/assets/icon.webp",
        "marketing/src/assets/icon-nightly.webp",
    ):
        channel = "nightly" if "nightly" in name else "prod"
        replace_icon(ROOT / "apps" / name, BACKGROUNDS[channel])

    for name in (
        "mobile/assets/android-icon-foreground.png",
        "mobile/assets/android-icon-mark.png",
        "mobile/assets/android-notification-icon.png",
        "mobile/assets/welcome-motion/light/mark.png",
        "mobile-nitro/android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
    ):
        replace_mark(ROOT / "apps" / name)

    pictures = [
        ROOT / "apps/mobile/assets/splash/welcome-dark.png",
        ROOT / "apps/mobile/assets/splash/welcome-light.png",
        ROOT / "apps/marketing/src/assets/social-card.webp",
        ROOT / "apps/marketing/src/assets/app-desktop.webp",
        *(ROOT / "apps/marketing/public/95/t3-code-concepts").glob("*.webp"),
    ]
    for path in pictures:
        replace_picture(path)
    (ROOT / ".github/readme/hero.webp").unlink(missing_ok=True)


def replace_vector_marks():
    found = subprocess.run(
        ["git", "grep", "-lE", r"M33\.4509[ ,]93V", "--", ".", ":!fork"],
        cwd=ROOT, capture_output=True, text=True,
    ).stdout.split()
    for name in found:
        path = ROOT / name
        path.write_text(T3_PATH.sub(MARK_PATH, path.read_text()))


def replace_name():
    swaps = {
        "apps/web/src/branding.ts": [('?? "T3 Code"', f'?? "{NAME}"')],
        "apps/web/vite.config.ts": [('baseName: "T3 Code"', f'baseName: "{NAME}"')],
        "apps/web/public/manifest.webmanifest": [('"T3 Code"', f'"{NAME}"')],
        "apps/web/index.html": [
            ("<title>T3 Code</title>", f"<title>{NAME}</title>"),
            ('"T3 Code splash screen"', f'"{NAME} splash screen"'),
            ('alt="T3 Code"', f'alt="{NAME}"'),
        ],
        "apps/web/src/components/sidebar/SidebarChrome.tsx": [
            ('<T3Wordmark aria-label="T3" ', "<T3Wordmark aria-hidden "),
            ('{"Code"}', f'{{"{NAME}"}}'),
        ],
        "apps/web/src/components/ui/standalone-page.tsx": [
            (' role="img" aria-label="T3 Code"', ""),
            (">Code</span>", f">{NAME}</span>"),
        ],
    }
    for name, pairs in swaps.items():
        path = ROOT / name
        text = path.read_text()
        for old, new in pairs:
            if old not in text and new not in text:
                raise SystemExit(f"{name}: upstream changed, cannot find {old!r}")
            text = text.replace(old, new)
        path.write_text(text)


replace_images()
replace_vector_marks()
replace_name()
