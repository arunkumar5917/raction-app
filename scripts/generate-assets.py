#!/usr/bin/env python3
"""Generate app icons and splash artwork for Android, Desktop and the web app.

Usage: python3 scripts/generate-assets.py
Requires: Pillow (pip install pillow) and macOS iconutil for the .icns file.
"""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent

BG_TOP = (18, 63, 44)
BG_BOTTOM = (6, 35, 24)
WHITE = (245, 252, 248)
PALE = (191, 232, 209)
GRID_PATTERN = [
    [WHITE, PALE, WHITE],
    [PALE, WHITE, PALE],
    [WHITE, PALE, WHITE],
]
CANVAS = 1024


def make_background(size: int) -> Image.Image:
    """Dark green diagonal gradient with a soft highlight."""
    img = Image.new("RGB", (size, size), BG_TOP)
    px = img.load()
    for y in range(size):
        ty = y / (size - 1)
        for x in range(size):
            tx = x / (size - 1)
            t = (tx * 0.35 + ty * 0.65)
            r = BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t
            g = BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t
            b = BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t
            # Soft radial highlight near the top-left.
            dx, dy = tx - 0.28, ty - 0.22
            glow = max(0.0, 1.0 - (dx * dx + dy * dy) ** 0.5 / 0.72) ** 2
            r += 16 * glow
            g += 30 * glow
            b += 20 * glow
            px[x, y] = (int(min(255, r)), int(min(255, g)), int(min(255, b)))
    return img


def draw_grid(img: Image.Image, span: int) -> Image.Image:
    """Draw the 3x3 store-grid mark centred on a transparent layer."""
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    cell = int(span * 0.262)
    gap = (span - cell * 3) // 2
    radius = max(4, int(cell * 0.075))
    start = (img.size[0] - span) // 2
    for row in range(3):
        for col in range(3):
            x = start + col * (cell + gap)
            y = start + row * (cell + gap)
            draw.rounded_rectangle(
                (x, y, x + cell, y + cell), radius=radius, fill=GRID_PATTERN[row][col] + (255,)
            )
    return Image.alpha_composite(img.convert("RGBA"), layer)


def legacy_icon(size: int) -> Image.Image:
    base = make_background(CANVAS).convert("RGBA")
    icon = draw_grid(base, 636)
    return icon.resize((size, size), Image.LANCZOS)


def round_icon(size: int) -> Image.Image:
    base = make_background(CANVAS).convert("RGBA")
    mask = Image.new("L", (CANVAS, CANVAS), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, CANVAS - 1, CANVAS - 1), fill=255)
    base.putalpha(mask)
    icon = draw_grid(base, 600)
    # Clip the grid to the circle as well.
    icon.putalpha(mask)
    return icon.resize((size, size), Image.LANCZOS)


def adaptive_foreground(size: int) -> Image.Image:
    # 108dp adaptive canvas with the mark kept inside the 66dp safe zone.
    layer = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    grid = draw_grid(layer, 520)
    return grid.resize((size, size), Image.LANCZOS)


def splash_image() -> Image.Image:
    base = make_background(CANVAS).convert("RGBA")
    icon = draw_grid(base, 460)
    return icon


def save_png(img: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "PNG", optimize=True)


def generate_android() -> None:
    res = ROOT / "android" / "res"
    densities = {
        "mdpi": (48, 108),
        "hdpi": (72, 162),
        "xhdpi": (96, 216),
        "xxhdpi": (144, 324),
        "xxxhdpi": (192, 432),
    }
    for density, (legacy, foreground) in densities.items():
        folder = res / f"mipmap-{density}"
        save_png(legacy_icon(legacy), folder / "ic_launcher.png")
        save_png(round_icon(legacy), folder / "ic_launcher_round.png")
        save_png(adaptive_foreground(foreground), folder / "ic_launcher_foreground.png")
    save_png(splash_image(), res / "drawable-nodpi" / "splash_logo.png")


def generate_web_and_desktop() -> None:
    hero = legacy_icon(1024)
    save_png(hero, ROOT / "assets" / "icon-only.png")
    save_png(legacy_icon(192), ROOT / "icons" / "icon-192.png")
    save_png(legacy_icon(512), ROOT / "icons" / "icon-512.png")
    save_png(legacy_icon(180), ROOT / "icons" / "apple-touch-icon.png")
    save_png(adaptive_foreground(1024), ROOT / "assets" / "icon-foreground.png")

    build = ROOT / "build"
    save_png(hero, build / "icon.png")
    for size in (16, 24, 32, 48, 64, 128, 256, 512, 1024):
        save_png(hero.resize((size, size), Image.LANCZOS), build / "icons" / f"{size}x{size}.png")

    # Windows .ico
    ico_sizes = [16, 24, 32, 48, 64, 128, 256]
    hero.resize((256, 256), Image.LANCZOS).save(
        build / "icon.ico", format="ICO", sizes=[(s, s) for s in ico_sizes]
    )

    # macOS .icns (via iconutil when available)
    if shutil.which("iconutil"):
        iconset = build / "icon.iconset"
        shutil.rmtree(iconset, ignore_errors=True)
        iconset.mkdir(parents=True)
        mapping = {
            "icon_16x16.png": 16,
            "icon_16x16@2x.png": 32,
            "icon_32x32.png": 32,
            "icon_32x32@2x.png": 64,
            "icon_128x128.png": 128,
            "icon_128x128@2x.png": 256,
            "icon_256x256.png": 256,
            "icon_256x256@2x.png": 512,
            "icon_512x512.png": 512,
            "icon_512x512@2x.png": 1024,
        }
        for name, size in mapping.items():
            save_png(hero.resize((size, size), Image.LANCZOS), iconset / name)
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(build / "icon.icns")], check=True
        )
        shutil.rmtree(iconset, ignore_errors=True)


def main() -> None:
    generate_android()
    generate_web_and_desktop()
    print("Generated Android, Desktop and web icons.")


if __name__ == "__main__":
    main()
