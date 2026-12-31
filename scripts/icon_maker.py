import math
from PIL import Image, ImageDraw

# Brand palette matching css/styles.css (v6)
BRAND_DARK = (6, 78, 59)       # #064E3B
BRAND_LIGHT = (15, 118, 110)   # #0F766E
SKY_BLUE = (14, 165, 233)      # #0EA5E9
EMERALD = (16, 185, 129)       # #10B981
AMBER = (245, 158, 11)         # #F59E0B
RED = (239, 68, 68)            # #EF4444
WHITE = (255, 255, 255)


def make_gradient_bg(size):
    """Diagonal linear gradient from #064E3B to #0F766E."""
    img = Image.new("RGBA", (size, size), BRAND_DARK + (255,))
    draw = ImageDraw.Draw(img)
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            r = int(BRAND_DARK[0] + (BRAND_LIGHT[0] - BRAND_DARK[0]) * t)
            g = int(BRAND_DARK[1] + (BRAND_LIGHT[1] - BRAND_DARK[1]) * t)
            b = int(BRAND_DARK[2] + (BRAND_LIGHT[2] - BRAND_DARK[2]) * t)
            draw.point((x, y), fill=(r, g, b, 255))
    return img


def draw_icon(final_size=512):
    """Draw the geometric 4-zone pace dial icon at 4x resolution and downsample."""
    scale = 4
    s = final_size * scale

    # Rounded-square mask for crisp badge edges
    bg = make_gradient_bg(s)
    mask = Image.new("L", (s, s), 0)
    mask_draw = ImageDraw.Draw(mask)
    radius = int(s * 0.22)
    mask_draw.rounded_rectangle([0, 0, s - 1, s - 1], radius=radius, fill=255)

    canvas = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    canvas.paste(bg, (0, 0), mask)
    draw = ImageDraw.Draw(canvas)

    # Subtle radial-like highlight ring behind the dial
    cx, cy = s / 2, s * 0.52
    ring_r = s * 0.31
    stroke = int(s * 0.085)
    bbox = [cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r]

    # Soft inner backdrop circle for extra pop against emerald
    inner_r = ring_r * 0.72
    draw.ellipse(
        [cx - inner_r, cy - inner_r, cx + inner_r, cy + inner_r],
        fill=(255, 255, 255, 26),
    )

    # 4 segmented pace-zone arcs (leaving small crisp gaps between segments)
    # Pillow angles: 0° = 3 o'clock, clockwise. Sweep from 135° (bottom-left) to 405° (bottom-right).
    segments = [
        (135, 198, SKY_BLUE),   # Behind
        (206, 286, EMERALD),    # On Pace (largest focal arc)
        (294, 352, AMBER),      # Maintenance
        (360, 405, RED),        # Over
    ]
    for start, end, color in segments:
        draw.arc(bbox, start=start, end=end, fill=color + (255,), width=stroke)

    # Crisp white indicator dot sitting cleanly on the On-Pace (emerald) arc
    angle_deg = 250
    angle_rad = math.radians(angle_deg)
    dot_x = cx + ring_r * math.cos(angle_rad)
    dot_y = cy + ring_r * math.sin(angle_rad)
    dot_r = s * 0.048
    draw.ellipse(
        [dot_x - dot_r, dot_y - dot_r, dot_x + dot_r, dot_y + dot_r],
        fill=WHITE + (255,),
        outline=BRAND_DARK + (255,),
        width=int(s * 0.014),
    )

    # Minimal 3-dot meal marker centered at the bottom gap (Breakfast, Lunch, Dinner)
    y_dots = cy + ring_r * 0.78
    for dx, r_mult in [(-0.09, 0.022), (0.0, 0.028), (0.09, 0.022)]:
        mx = cx + s * dx
        mr = s * r_mult
        draw.ellipse([mx - mr, y_dots - mr, mx + mr, y_dots + mr], fill=(236, 253, 245, 235))

    return canvas.resize((final_size, final_size), Image.Resampling.LANCZOS)


if __name__ == "__main__":
    base = draw_icon(512)
    base.save("icon-512.png")
    base.resize((192, 192), Image.Resampling.LANCZOS).save("icon-192.png")
    base.resize((180, 180), Image.Resampling.LANCZOS).save("apple-touch-icon.png")
    base.resize((32, 32), Image.Resampling.LANCZOS).save("favicon-32x32.png")
    base.resize((16, 16), Image.Resampling.LANCZOS).save("favicon-16x16.png")
    base.save("favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])
    print("Generated icon pack: icon-512.png, icon-192.png, apple-touch-icon.png, favicon-32x32.png, favicon-16x16.png, favicon.ico")