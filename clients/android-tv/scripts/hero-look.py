#!/usr/bin/env python3
"""Reads raw `adb exec-out screencap` frames (no -p) and prints, for the Home banner's right side (where the page is see-through
while a native preview plays), the mean brightness and how much the picture changed between frames (a playing trailer moves).
  hero-look.py frame1.raw frame2.raw ...  -> one line: mean=<0-255> spread=<std dev> moved=<mean abs diff between consecutive frames>"""
import struct, sys

def load(p):
    b = open(p, 'rb').read()
    w, h, fmt = struct.unpack('<III', b[:12])
    # API 28+ adds a colour-space word: the header is 16 bytes when the rest is exactly w*h*4 after it
    off = 16 if len(b) - 16 == w * h * 4 else 12
    return w, h, b[off:]

def region(w, h, px):
    x0, x1, y0, y1 = int(w * 0.55), int(w * 0.95), int(h * 0.12), int(h * 0.55)
    out = []
    for y in range(y0, y1, 6):
        row = y * w * 4
        for x in range(x0, x1, 6):
            i = row + x * 4
            out.append((px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) // 1000)
    return out

frames = [region(*load(p)) for p in sys.argv[1:]]
if not frames:
    sys.exit('no frames')
last = frames[-1]
mean = sum(last) / len(last)
spread = (sum((v - mean) ** 2 for v in last) / len(last)) ** 0.5
moved = 0.0
for a, b in zip(frames, frames[1:]):
    moved = max(moved, sum(abs(x - y) for x, y in zip(a, b)) / len(a))
print(f'mean={mean:.1f} spread={spread:.1f} moved={moved:.1f}')
