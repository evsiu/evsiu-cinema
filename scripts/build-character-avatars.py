#!/usr/bin/env python3
"""Character profile pictures, the way streaming services do them: ONE subject cut out of TMDB art on a single-tone colour.

For every entry of shared/avatar-catalog.json (title -> background colours) this
  1. lists the title's TEXTLESS art on TMDB (posters + backdrops with no language: usually the characters, no logo, no tagline),
  2. cuts each candidate out with rembg (u2net) and keeps the one whose foreground blob is a clean, centred, large subject,
  3. finds the head with OpenCV (face cascade for live action, the top of the blob for animation/anime/cartoons),
  4. crops a square around the head+shoulders, flattens it onto the entry's single-tone background (slightly lighter centre),
  5. writes <out>/<id>.webp at 384 px (~12-20 KB each; the whole catalog is ~6 MB, written once, nothing per request).
The server serves <cacheDir>/avatars/<id>.webp first (server/src/app.ts cutoutFile) and falls back to the TMDB poster, so a
failed entry costs nothing. Run on the NAS (needs TMDB_READ_TOKEN and `pip install rembg onnxruntime opencv-python-headless pillow numpy`):
  python3 scripts/build-character-avatars.py --out /mnt/tank/appdata/evsiu-cinema/cache/avatars [--only star-wars-rebels] [--limit 20]
A contact sheet (contact.jpg) and report.json (per entry: source, score, face/no face) land beside the pictures for a quick eye-check.
"""
import argparse, io, json, math, os, sys, urllib.request
import cv2, numpy as np
from PIL import Image

SIZE = 384
CDN = 'https://image.tmdb.org/t/p'


def get(url, token=None):
    req = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}'} if token else {})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def _words(t):
    import re, unicodedata
    t = unicodedata.normalize('NFKD', t or '').lower()
    return {w for w in re.split(r'[^a-z0-9]+', t) if len(w) >= 3 and w not in ('the', 'and', 'part')}


def resolve_id(entry, kind, token):
    """the catalog id when TMDB agrees it is that title, else the best search hit for the label (a wrong id heals itself)"""
    want = _words(entry['label'])
    try:
        j = json.loads(get(f"https://api.themoviedb.org/3/{kind}/{entry['tmdb']}", token))
        if not want or want & (_words(j.get('title')) | _words(j.get('name')) | _words(j.get('original_title')) | _words(j.get('original_name'))):
            return entry['tmdb']
    except Exception:
        pass
    import urllib.parse
    r = json.loads(get(f"https://api.themoviedb.org/3/search/{kind}?query={urllib.parse.quote(entry['label'])}", token))
    for h in r.get('results', [])[:5]:
        if want & (_words(h.get('title')) | _words(h.get('name')) | _words(h.get('original_title')) | _words(h.get('original_name'))):
            return h['id']
    return entry['tmdb']


def candidates(entry, token):
    """textless posters first, then textless backdrops, best-voted first (at most 6 tries per title)"""
    kind = 'tv' if entry['kind'] == 'tv' else 'movie'
    tid = resolve_id(entry, kind, token)
    j = json.loads(get(f"https://api.themoviedb.org/3/{kind}/{tid}/images?include_image_language=null", token))
    posters = sorted(j.get('posters', []), key=lambda x: -x.get('vote_average', 0))[:3]
    backs = sorted(j.get('backdrops', []), key=lambda x: -x.get('vote_average', 0))[:3]
    return [f"{CDN}/w780{p['file_path']}" for p in posters + backs]


_session = None


def cutout(img):
    global _session
    from rembg import new_session, remove
    _session = _session or new_session('u2net')
    return remove(img, session=_session, only_mask=False)


def hex_rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def analyse(rgba):
    """(score, bbox, head_y, face) for a cutout: reward ONE big, centred, uncut subject"""
    a = np.array(rgba)[:, :, 3]
    h, w = a.shape
    mask = (a > 128).astype(np.uint8)
    n, lab, stats, cent = cv2.connectedComponentsWithStats(mask, 8)
    if n < 2:
        return 0, None, None, None
    # the subject is the biggest blob that is not lettering: skip wide/low blobs before choosing
    ok = [i for i in range(1, n) if stats[i, cv2.CC_STAT_AREA] > 0.01 * w * h and not (stats[i, cv2.CC_STAT_WIDTH] > 1.6 * stats[i, cv2.CC_STAT_HEIGHT] and stats[i, cv2.CC_STAT_TOP] > 0.6 * h)]
    order = sorted(ok or range(1, n), key=lambda i: -stats[i, cv2.CC_STAT_AREA])
    i = order[0]
    x, y, bw, bh, area = stats[i]
    total = mask.sum() or 1
    dominance = area / total  # one subject, not a crowd of fragments
    size = min(1.0, area / (0.35 * w * h))
    cx = abs((x + bw / 2) / w - 0.5)
    centred = 1 - min(1, cx * 2)
    touches_edge = (x <= 1) + (x + bw >= w - 1)  # cut by the side edges = a crowd or a cropped figure
    low = (y + bh / 2) / h > 0.72  # title lettering / credits sit at the bottom
    flat = bw / max(bh, 1) > 1.6  # a wide, short blob is text or scenery, not a person
    score = -0.4 * low - 0.4 * flat + dominance * 0.45 + size * 0.35 + centred * 0.2 - 0.25 * touches_edge
    return score, (x, y, bw, bh), lab == i, None


def head_box(rgba, bbox, comp):
    """face cascade inside the main blob; else the top ~38% of the blob (animation, masks, helmets)"""
    x, y, bw, bh = bbox
    rgb = cv2.cvtColor(np.array(rgba)[:, :, :3], cv2.COLOR_RGB2GRAY)
    try:  # OpenCV 4.x ships the Haar face cascade; 5.x dropped it, so the blob-top rule below carries on without a face
        cas = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')
        faces = cas.detectMultiScale(rgb[y:y + bh, x:x + bw], 1.1, 5, minSize=(max(24, bw // 10),) * 2)
    except AttributeError:
        faces = []
    if len(faces):
        fx, fy, fw, fh = max(faces, key=lambda f: f[2] * f[3])
        return (x + fx + fw / 2, y + fy + fh / 2, fw * 2.4, True)
    return (x + bw / 2, y + bh * 0.22, min(bw * 1.15, bh * 0.62), False)


def compose(rgba, bbox, comp, bg):
    cx, cy, side, face = head_box(rgba, bbox, comp)
    side = max(side, 64)
    x0, y0 = int(cx - side / 2), int(cy - side * 0.42)
    side = int(side)
    arr = np.array(rgba)
    arr[:, :, 3] = np.where(comp, arr[:, :, 3], 0)  # only the chosen subject; neighbours stay masked out
    canvas = Image.fromarray(arr).crop((x0, y0, x0 + side, y0 + side)).resize((SIZE, SIZE), Image.LANCZOS)
    c1, c2 = hex_rgb(bg[0]), hex_rgb(bg[1])
    yy, xx = np.mgrid[0:SIZE, 0:SIZE]
    d = np.clip(np.hypot(xx - SIZE / 2, yy - SIZE * 0.4) / (SIZE * 0.75), 0, 1)[..., None]
    base = (np.array(c1) * (1 - d) + np.array(c2) * d).astype(np.uint8)  # single hue, soft vignette
    out = Image.fromarray(base).convert('RGBA')
    out.alpha_composite(canvas)
    return out.convert('RGB'), face


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--catalog', default=os.path.join(os.path.dirname(__file__), '..', 'shared', 'avatar-catalog.json'))
    ap.add_argument('--out', required=True)
    ap.add_argument('--only')
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--redo', action='store_true')
    ap.add_argument('--image', help='test one local image instead of TMDB (with --only for the colours)')
    a = ap.parse_args()
    token = os.environ.get('TMDB_READ_TOKEN')
    if not token and not a.image:
        sys.exit('TMDB_READ_TOKEN is not set')
    os.makedirs(a.out, exist_ok=True)
    cat = json.load(open(a.catalog))
    if a.only:
        cat = [e for e in cat if e['id'] == a.only]
    report, tiles = {}, []
    for n, e in enumerate(cat):
        if a.limit and n >= a.limit:
            break
        dst = os.path.join(a.out, f"{e['id']}.webp")
        if os.path.exists(dst) and not a.redo:
            continue
        best = None
        try:
            urls = [a.image] if a.image else candidates(e, token)
            for u in urls:
                raw = open(u, 'rb').read() if a.image else get(u)
                img = Image.open(io.BytesIO(raw)).convert('RGB')
                img.thumbnail((640, 640))
                rgba = cutout(img)
                score, bbox, comp, _ = analyse(rgba)
                if bbox and (not best or score > best[0]):
                    best = (score, rgba, bbox, comp, u)
                if best and best[0] > 0.8:
                    break
        except Exception as ex:  # a title with no art simply keeps the poster fallback
            report[e['id']] = {'error': str(ex)[:120]}
            continue
        if not best or best[0] < 0.25:
            report[e['id']] = {'skipped': 'no clean subject', 'score': round(best[0], 2) if best else 0}
            continue
        im, face = compose(best[1], best[2], best[3], e.get('bg') or ['#355', '#122'])
        im.save(dst, 'WEBP', quality=82, method=6)
        report[e['id']] = {'score': round(best[0], 2), 'face': face, 'src': best[4], 'bytes': os.path.getsize(dst)}
        tiles.append(im.resize((128, 128)))
        print(e['id'], report[e['id']], flush=True)
    if tiles:
        cols = 10
        sheet = Image.new('RGB', (cols * 128, math.ceil(len(tiles) / cols) * 128))
        for i, t in enumerate(tiles):
            sheet.paste(t, ((i % cols) * 128, (i // cols) * 128))
        sheet.save(os.path.join(a.out, 'contact.jpg'), quality=85)
    json.dump(report, open(os.path.join(a.out, 'report.json'), 'w'), indent=1)
    ok = sum(1 for v in report.values() if 'score' in v and 'skipped' not in v)
    print(f'done: {ok} pictures, {len(report) - ok} kept on the poster fallback')


if __name__ == '__main__':
    main()
