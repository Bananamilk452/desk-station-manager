# LOCAL ADDITION (desk-station-manager, not in Hermes upstream; see
# vendor/hermes/UPSTREAM.md). Registers Pretendard TTF with reportlab so
# Korean text renders instead of empty boxes. Falls back to the built-in
# Helvetica names when the font files are absent (e.g. on a dev machine).
"""Shared reportlab font registration (Pretendard Regular/Bold). Not a CLI."""
from __future__ import annotations

import os

FONT_DIR = os.environ.get("DOCRUNNER_FONT_DIR", "/usr/share/fonts/truetype/pretendard")

REGULAR = "Helvetica"
BOLD = "Helvetica-Bold"
_registered = False


def register() -> tuple[str, str]:
    """Register Pretendard once; return (regular, bold) font names to use."""
    global REGULAR, BOLD, _registered
    if _registered:
        return REGULAR, BOLD
    _registered = True
    regular_path = os.path.join(FONT_DIR, "Pretendard-Regular.ttf")
    bold_path = os.path.join(FONT_DIR, "Pretendard-Bold.ttf")
    if not (os.path.isfile(regular_path) and os.path.isfile(bold_path)):
        return REGULAR, BOLD
    from reportlab.lib.fonts import addMapping
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    pdfmetrics.registerFont(TTFont("Pretendard", regular_path))
    pdfmetrics.registerFont(TTFont("Pretendard-Bold", bold_path))
    # Paragraph markup (<b>, <i>) resolves through the family mapping.
    # Pretendard has no italic, so italic maps to the upright faces.
    addMapping("Pretendard", 0, 0, "Pretendard")
    addMapping("Pretendard", 1, 0, "Pretendard-Bold")
    addMapping("Pretendard", 0, 1, "Pretendard")
    addMapping("Pretendard", 1, 1, "Pretendard-Bold")
    # Initial font of every new canvas (otherwise each page references Helvetica).
    from reportlab import rl_config
    rl_config.canvas_basefontname = "Pretendard"
    REGULAR, BOLD = "Pretendard", "Pretendard-Bold"
    return REGULAR, BOLD


_BOLD_FACES = {"Helvetica-Bold", "Helvetica-BoldOblique", "Times-Bold",
               "Times-BoldItalic", "Courier-Bold", "Courier-BoldOblique"}


def apply_to_stylesheet(styles) -> None:
    """Point every style of a getSampleStyleSheet() at the registered fonts."""
    regular, bold = register()
    if regular == "Helvetica":
        return
    for style in styles.byName.values():
        name = getattr(style, "fontName", None)
        if name is None:
            continue
        style.fontName = bold if name in _BOLD_FACES else regular
