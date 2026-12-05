"""Render captured TUI frames (JSON) into PNG screenshots for the README.

Each frame comes from the real app rendered by OpenTUI's test renderer
(`packages/cli/scripts/capture-screens.tsx`). This script turns the captured
grid of styled spans into a terminal-window image.

Usage:
    python scripts/render-frames.py
"""

from __future__ import annotations

import json
import os
import sys
from collections import Counter
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "docs" / "screenshots"
SCALE = 2
FONT_SIZE = 15 * SCALE
CELL_H = 19 * SCALE

TITLES = {
    "onboarding-theme": "racore · first run",
    "onboarding-agents": "racore · onboarding — agents",
    "home": "racore",
    "agents": "racore · agents & ides",
    "config": "racore · configuration",
}

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\consola.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/System/Library/Fonts/Menlo.ttc",
]
BOLD_CANDIDATES = [
    r"C:\Windows\Fonts\consolab.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/System/Library/Fonts/Menlo.ttc",
]
SYMBOL_CANDIDATES = [
    r"C:\Windows\Fonts\seguisym.ttf",
    r"C:\Windows\Fonts\seguiemj.ttf",
]


def pick_font(candidates: list[str]) -> str | None:
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate
    return None


def parse_color(value: str, fallback: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    if not value or not value.startswith("#") or len(value) < 7:
        return fallback
    try:
        r = int(value[1:3], 16)
        g = int(value[3:5], 16)
        b = int(value[5:7], 16)
    except ValueError:
        return fallback
    alpha = 255
    if len(value) >= 9:
        try:
            percent = int(value[7:9], 16)
        except ValueError:
            percent = 100
        alpha = 0 if percent <= 0 else 255
    return (r, g, b, alpha)


class Fonts:
    def __init__(self) -> None:
        regular = pick_font(FONT_CANDIDATES)
        bold = pick_font(BOLD_CANDIDATES)
        symbol = pick_font(SYMBOL_CANDIDATES)
        if not regular:
            raise SystemExit("No monospace font found")
        self.regular_path = regular
        self.regular = ImageFont.truetype(regular, FONT_SIZE)
        self.bold = ImageFont.truetype(bold or regular, FONT_SIZE)
        self.symbol = ImageFont.truetype(symbol, FONT_SIZE) if symbol else self.regular
        self.cell_w = max(1, round(self.regular.getlength("M")))

    def for_char(self, char: str, bold: bool) -> ImageFont.FreeTypeFont:
        # Consolas has the block/box glyphs; the decorative sparkles do not.
        if char in "✶✸✦✷":
            return self.symbol
        return self.bold if bold else self.regular


def render(frame: dict, title: str, fonts: Fonts, out: Path) -> None:
    cols = frame["cols"]
    rows = frame["rows"]
    lines = frame["lines"]

    backgrounds = Counter()
    for line in lines:
        for span in line:
            color = parse_color(span["bg"], (0, 0, 0, 0))
            if color[3] > 0:
                backgrounds[color[:3]] += len(span["text"]) or 1
    background = backgrounds.most_common(1)[0][0] if backgrounds else (13, 15, 20)

    padding = 10 * SCALE
    chrome_h = 28 * SCALE
    body_w = cols * fonts.cell_w
    body_h = rows * CELL_H
    width = body_w + padding * 2
    height = body_h + chrome_h + padding

    image = Image.new("RGB", (width, height), (10, 12, 16))
    draw = ImageDraw.Draw(image)

    # Window chrome
    draw.rounded_rectangle(
        [0, 0, width - 1, height - 1], radius=9 * SCALE, fill=(18, 20, 26)
    )
    draw.ellipse([14 * SCALE, 9 * SCALE, 22 * SCALE, 17 * SCALE], fill=(255, 95, 86))
    draw.ellipse([27 * SCALE, 9 * SCALE, 35 * SCALE, 17 * SCALE], fill=(255, 189, 46))
    draw.ellipse([40 * SCALE, 9 * SCALE, 48 * SCALE, 17 * SCALE], fill=(39, 201, 63))
    title_font = ImageFont.truetype(fonts.regular_path, 10 * SCALE)
    draw.text(
        (width / 2, chrome_h / 2 - 2 * SCALE),
        title,
        font=title_font,
        fill=(140, 148, 160),
        anchor="mm",
    )

    # Terminal body
    body_x = padding
    body_y = chrome_h
    draw.rectangle([body_x, body_y, body_x + body_w, body_y + body_h], fill=background)

    for row, line in enumerate(lines):
        x = body_x
        y = body_y + row * CELL_H
        for span in line:
            text = span["text"]
            if not text:
                continue
            bg = parse_color(span["bg"], (0, 0, 0, 0))
            fg = parse_color(span["fg"], (255, 255, 255, 255))
            span_w = max(0, int(span["width"])) * fonts.cell_w
            if span_w == 0:
                span_w = max(1, round(fonts.regular.getlength(text)))
            if bg[3] > 0 and bg[:3] != background:
                draw.rectangle([x, y, x + span_w, y + CELL_H], fill=bg[:3])
            bold = bool(span.get("attr", 0) & 1)
            cursor = x
            for char in text:
                font = fonts.for_char(char, bold)
                draw.text((cursor, y), char, font=font, fill=fg[:3])
                cursor += fonts.cell_w
                if cursor > x + span_w + fonts.cell_w:
                    break
            x += span_w

    image.save(out, optimize=True)
    print(f"wrote {out.relative_to(ROOT)} ({width}x{height})")


def main() -> int:
    frames = sorted(SRC.glob("*.json"))
    if not frames:
        print("No frames captured. Run packages/cli/scripts/capture-screens.tsx first.")
        return 1

    fonts = Fonts()
    for frame_path in frames:
        data = json.loads(frame_path.read_text(encoding="utf8"))
        name = data["name"]
        title = TITLES.get(name, f"racore · {name.replace('-', ' ')}")
        render(data, title, fonts, SRC / f"{name}.png")
    return 0


if __name__ == "__main__":
    sys.exit(main())
