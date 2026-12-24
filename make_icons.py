"""Generate crisp PNG icons for Katha PWA using only the Python standard library."""
import math
import os
import struct
import zlib

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public", "icons")


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack("!I", len(data))
        + tag
        + data
        + struct.pack("!I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def _write_png(path: str, size: int, pixels: bytes) -> None:
    raw = bytearray()
    stride = size * 4
    for y in range(size):
        raw.append(0)
        raw.extend(pixels[y * stride : (y + 1) * stride])
    ihdr = struct.pack("!IIBBBBB", size, size, 8, 6, 0, 0, 0)
    data = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + _png_chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(data)


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def _blend(dst, src_r, src_g, src_b, src_a):
    sa = max(0.0, min(1.0, src_a))
    dr, dg, db, da = dst
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    out_r = (src_r * sa + dr * da * (1.0 - sa)) / out_a
    out_g = (src_g * sa + dg * da * (1.0 - sa)) / out_a
    out_b = (src_b * sa + db * da * (1.0 - sa)) / out_a
    return (out_r, out_g, out_b, out_a)


def _sd_rounded_box(px: float, py: float, bx: float, by: float, r: float) -> float:
    qx = abs(px) - bx + r
    qy = abs(py) - by + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def _sd_triangle(px, py, ax, ay, bx, by, cx, cy) -> float:
    e0x, e0y = bx - ax, by - ay
    e1x, e1y = cx - bx, cy - by
    e2x, e2y = ax - cx, ay - cy
    v0x, v0y = px - ax, py - ay
    v1x, v1y = px - bx, py - by
    v2x, v2y = px - cx, py - cy

    def clamp01(t):
        return max(0.0, min(1.0, t))

    t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y))
    pq0x, pq0y = v0x - e0x * t0, v0y - e0y * t0
    t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y))
    pq1x, pq1y = v1x - e1x * t1, v1y - e1y * t1
    t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y))
    pq2x, pq2y = v2x - e2x * t2, v2y - e2y * t2

    s = 1.0 if (e0x * e2y - e0y * e2x) >= 0 else -1.0
    d0 = pq0x * pq0x + pq0y * pq0y
    d1 = pq1x * pq1x + pq1y * pq1y
    d2 = pq2x * pq2x + pq2y * pq2y
    c0 = s * (v0x * e0y - v0y * e0x)
    c1 = s * (v1x * e1y - v1y * e1x)
    c2 = s * (v2x * e2y - v2y * e2x)
    return -math.sqrt(min(d0, d1, d2)) * (1.0 if min(c0, c1, c2) >= 0 else -1.0)


def _sd_segment(px, py, ax, ay, bx, by) -> float:
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    h = max(0.0, min(1.0, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
    return math.hypot(pax - bax * h, pay - bay * h)


def render_icon(size: int, maskable: bool = False) -> bytes:
    pixels = bytearray(size * size * 4)
    aa = 1.5 / size
    bubble_scale = 0.72 if maskable else 0.86

    for y in range(size):
        ny = (y + 0.5) / size * 2.0 - 1.0
        for x in range(size):
            nx = (x + 0.5) / size * 2.0 - 1.0
            col = (0.0, 0.0, 0.0, 0.0)

            # Background rounded square (or full bleed for maskable)
            bg_d = -1.0 if maskable else _sd_rounded_box(nx, ny, 0.96, 0.96, 0.42)
            bg_a = 1.0 - _smoothstep(-aa, aa, bg_d)
            if bg_a > 0.0:
                grad = max(0.0, min(1.0, (nx * 0.35 + ny * 0.65 + 1.0) * 0.5))
                # Vibrant teal-emerald WhatsApp-inspired gradient
                r = 37.0 + (0.0 - 37.0) * grad
                g = 211.0 + (152.0 - 211.0) * grad
                b = 128.0 + (116.0 - 128.0) * grad
                col = _blend(col, r, g, b, bg_a)

            # Scaled coordinates for speech bubble emblem
            sx = nx / bubble_scale
            sy = (ny + 0.02) / bubble_scale

            # Subtle drop shadow
            sd_shadow = min(
                math.hypot(sx, sy + 0.01) - 0.58,
                _sd_triangle(sx, sy + 0.01, -0.53, 0.16, -0.60, 0.62, -0.14, 0.46),
            )
            sh_a = (1.0 - _smoothstep(-0.04, 0.10, sd_shadow - 0.05)) * 0.22
            if sh_a > 0.0 and bg_a > 0.0:
                col = _blend(col, 0.0, 50.0, 40.0, sh_a * bg_a)

            # Outer white chat bubble with tail
            outer_circle = math.hypot(sx, sy + 0.05) - 0.57
            outer_tail = _sd_triangle(sx, sy + 0.05, -0.54, 0.14, -0.59, 0.61, -0.12, 0.43)
            bubble_d = min(outer_circle, outer_tail)
            bubble_a = 1.0 - _smoothstep(-aa * 1.4, aa * 1.4, bubble_d)
            if bubble_a > 0.0:
                col = _blend(col, 255.0, 255.0, 255.0, bubble_a)

            # Inner teal accent "K" monogram or three chat pulse dots
            inner_a = 0.0
            dot_r = 0.088
            for dx in (-0.23, 0.0, 0.23):
                dd = math.hypot(sx - dx, sy + 0.05) - dot_r
                inner_a = max(inner_a, 1.0 - _smoothstep(-aa * 1.4, aa * 1.4, dd))

            # Plus subtle sound-wave arc / K stroke? Clean 3 dots inside bubble = crisp & universal!
            if inner_a > 0.0:
                col = _blend(col, 0.0, 148.0, 112.0, inner_a)

            idx = (y * size + x) * 4
            pixels[idx] = int(max(0, min(255, round(col[0]))))
            pixels[idx + 1] = int(max(0, min(255, round(col[1]))))
            pixels[idx + 2] = int(max(0, min(255, round(col[2]))))
            pixels[idx + 3] = int(max(0, min(255, round(col[3] * 255.0))))
    return bytes(pixels)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, size, maskable in [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]:
        path = os.path.join(OUT_DIR, name)
        _write_png(path, size, render_icon(size, maskable=maskable))
        print(f"Generated {path}")


if __name__ == "__main__":
    main()
