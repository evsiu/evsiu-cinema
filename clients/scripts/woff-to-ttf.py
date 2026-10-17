"""Convert WOFF (zlib) fonts to TTF for Android res/font. Usage: python3 -I woff-to-ttf.py in.woff out.ttf [...pairs]"""
import sys
from fontTools.ttLib import TTFont

args = sys.argv[1:]
if len(args) % 2:
    sys.exit("pairs of <in.woff> <out.ttf> expected")
for src, dst in zip(args[::2], args[1::2]):
    f = TTFont(src)
    f.flavor = None
    f.save(dst)
    print(f"{dst}")
