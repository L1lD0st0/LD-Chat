"""Generate high-DPI, crystal-clear NSIS installer header and sidebar bitmaps from the LD Chat brand icon.

Features:
1. 4x supersampling with Lanczos downsampling for ultra-crisp, anti-aliased graphics and typography.
2. Uses the regenerated LD Chat RGBA icon (`src-tauri/icons/icon.png`) derived from `static/brand/ld-chat-logo.svg`.
3. Full Turkish character support (Segoe UI) for slogans ('Gizlilik · Hız · Özgürlük', 'Uçtan Uca Şifreli İletişim').
4. Clean LD Apps branding at the bottom matching `tauri.conf.json`.
5. Clean right-aligned header badge seamlessly matching the white NSIS header bar without text clipping.
"""

from PIL import Image, ImageDraw, ImageFont
import numpy as np
import pathlib

BASE = pathlib.Path(__file__).parent  # src-tauri
LOGO = BASE / "icons" / "icon.png"
INSTALLER = BASE / "installer"

SCALE = 4  # 4x supersampling


def get_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    font_files = [
        "C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
    ]
    for fp in font_files:
        p = pathlib.Path(fp)
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size * SCALE)
            except OSError:
                pass
    return ImageFont.load_default()


def load_emblem() -> Image.Image:
    """Loads the LD Chat RGBA brand icon."""
    return Image.open(LOGO).convert("RGBA")


def draw_center_text(draw, y_pos, width, text, fnt, fill, line_gap=0):
    bbox = draw.textbbox((0, 0), text, font=fnt)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    x = (width - tw) // 2 - bbox[0]
    draw.text((x, y_pos - bbox[1]), text, font=fnt, fill=fill)
    return y_pos + th + line_gap


def make_sidebar():
    SW, SH = 164 * SCALE, 314 * SCALE
    emblem = load_emblem()

    # Deep obsidian-slate gradient matching #0B0F17 with a subtle emerald undertone at bottom
    top_c = np.array([11, 15, 23], dtype=float)
    bot_c = np.array([14, 28, 34], dtype=float)
    canvas = np.zeros((SH, SW, 3), dtype=np.uint8)
    for y in range(SH):
        t = y / (SH - 1)
        canvas[y, :] = (top_c + (bot_c - top_c) * t).astype(np.uint8)

    sidebar = Image.fromarray(canvas, "RGB")
    draw = ImageDraw.Draw(sidebar)

    # Subtle rounded frame around the emblem so it pops against the dark background
    logo_size = int(84 * SCALE)
    logo_resized = emblem.resize((logo_size, logo_size), Image.LANCZOS)
    logo_x = (SW - logo_size) // 2
    logo_y = int(34 * SCALE)

    frame_pad = int(2 * SCALE)
    draw.rounded_rectangle(
        [
            (logo_x - frame_pad, logo_y - frame_pad),
            (logo_x + logo_size + frame_pad, logo_y + logo_size + frame_pad),
        ],
        radius=int(20 * SCALE),
        outline=(52, 211, 153),
        width=int(1.25 * SCALE),
    )
    sidebar.paste(logo_resized, (logo_x, logo_y), logo_resized)

    # Sleek emerald accent divider bar
    div_y = logo_y + logo_size + int(18 * SCALE)
    div_w = int(32 * SCALE)
    draw.rounded_rectangle(
        [(SW // 2 - div_w, div_y), (SW // 2 + div_w, div_y + int(2 * SCALE))],
        radius=int(1 * SCALE),
        fill=(16, 185, 129),
    )

    # Typography with full Turkish characters
    f_title = get_font(22, bold=True)
    f_tagline = get_font(10, bold=False)
    f_feature = get_font(9, bold=False)
    f_brand = get_font(14, bold=True)
    f_sub = get_font(9, bold=False)

    y = div_y + int(14 * SCALE)
    y = draw_center_text(draw, y, SW, "LD Chat", f_title, (248, 250, 252), int(6 * SCALE))
    y = draw_center_text(draw, y, SW, "Gizlilik  ·  Hız  ·  Özgürlük", f_tagline, (186, 200, 214), int(10 * SCALE))
    y = draw_center_text(draw, y, SW, "Uçtan Uca Şifreli İletişim", f_feature, (148, 163, 184), int(6 * SCALE))

    # Bottom branding: LD Apps
    by = SH - int(52 * SCALE)
    draw_center_text(draw, by, SW, "LD Apps", f_brand, (52, 211, 153), int(3 * SCALE))
    draw_center_text(draw, by + int(20 * SCALE), SW, "ttmadethat.shop", f_sub, (148, 163, 184), 0)

    # Downsample with Lanczos for ultra-crisp finish
    final_sidebar = sidebar.resize((164, 314), Image.LANCZOS)
    final_sidebar.save(INSTALLER / "sidebar.bmp", "BMP")
    print(f"sidebar.bmp successfully generated ({final_sidebar.size[0]}x{final_sidebar.size[1]})")


def make_header():
    HW, HH = 150 * SCALE, 57 * SCALE
    emblem = load_emblem()

    # Clean white background matching NSIS header area
    header = Image.new("RGB", (HW, HH), (255, 255, 255))

    # Sleek dark obsidian brand badge on the right side
    badge_w = int(134 * SCALE)
    badge_h = int(43 * SCALE)
    badge_x = HW - badge_w - int(8 * SCALE)
    badge_y = (HH - badge_h) // 2

    badge_img = Image.new("RGBA", (badge_w, badge_h), (0, 0, 0, 0))
    b_draw = ImageDraw.Draw(badge_img)

    b_draw.rounded_rectangle(
        [(0, 0), (badge_w - 1, badge_h - 1)],
        radius=int(9 * SCALE),
        fill=(11, 15, 23, 255),
        outline=(16, 185, 129, 220),
        width=int(1.5 * SCALE),
    )

    # Place icon on the left side of the badge (composite on #0B0F17 before resizing to avoid corner ringing)
    icon_size = int(29 * SCALE)
    icon_bg = Image.new("RGBA", emblem.size, (11, 15, 23, 255))
    icon_bg.alpha_composite(emblem)
    icon_resized = icon_bg.resize((icon_size, icon_size), Image.LANCZOS)
    icon_x = int(10 * SCALE)
    icon_y = (badge_h - icon_size) // 2
    badge_img.paste(icon_resized, (icon_x, icon_y))

    # Place crisp "LD Chat" wordmark beside the icon
    f_hdr = get_font(16, bold=True)
    text = "LD Chat"
    bbox = b_draw.textbbox((0, 0), text, font=f_hdr)
    th = bbox[3] - bbox[1]
    tx = icon_x + icon_size + int(10 * SCALE) - bbox[0]
    ty = (badge_h - th) // 2 - bbox[1]
    b_draw.text((tx, ty), text, font=f_hdr, fill=(248, 250, 252, 255))

    header.paste(badge_img, (badge_x, badge_y), badge_img)

    # Downsample with Lanczos
    final_header = header.resize((150, 57), Image.LANCZOS)
    final_header.save(INSTALLER / "header.bmp", "BMP")
    print(f"header.bmp successfully generated ({final_header.size[0]}x{final_header.size[1]})")


if __name__ == "__main__":
    make_sidebar()
    make_header()
