"""Make the panel finish textures for the 3D model from the brochure's panel photos.

Each photo in assets/img/finiture shows one 500 mm board in the same 3/4 view. The board face is
rectified to a flat 500 x 500 mm square (1 px per mm) and its plain faces are cut out:

  * "doga centrale" boards (pitch 250): the face above the central groove and the face below it,
    200 mm each, stacked;
  * "piano" boards (pitch 500): the whole face, 440 mm.

The 3D model already carries the boards' joints and grooves, so the texture must not repeat them.
The studio shading of the photo is taken out, so only the finish remains: its colour and its
relief, which the viewer uses as a bump map. Both go into one 512 x 1024 image, so a finish is a
single download: the colour of the two faces in the top half (each 512 x 256; a piano board's face
is simply cut in two), their relief as grey in the bottom half (128 = flat).
A small copy of one face's colour goes to tex/flat/ for the configurator's 2D drawing.

  * smooth colours (liscio RAL): one flat colour, the photo's median. A painted panel has no
    pattern, and what looks like one in the photo is the studio's reflection;
  * polygrain: the same, plus the photo's fine speckle around it, for its fine grain;
  * embossed (goffrato): the same flat colour. The photo shows about one pixel every 2 mm, too
    few for the embossing: what it has at that scale are the blocks of its JPEG compression. So the
    relief is drawn: short, broken, lengthwise streaks 2 to 3 mm high, as on the brochure's boards;
  * wood print (noce): the print is kept, only the large light falloff is evened out.

Scale. The board is 500 mm high (the brochure's pitch) and its 40 mm thickness shows on the
photo's left edge as an 11.8 px band while the near edge of the face is 342 px high: so the board
is turned about 25 degrees and its face is about 500 mm wide. The textures keep 480 mm of the
width and 190 mm of each face (doga) or 430 mm of the face (piano); the viewer has the same
numbers (TEXTURE in viewer3d.js).

    python3 -m venv .venv && .venv/bin/pip install pillow numpy scipy
    .venv/bin/python tools/panel_textures.py
"""
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'assets' / 'img' / 'finiture'
OUT = SRC / 'tex'

# Corners of the board face in every 378 x 423 photo (same render setup for all 16):
# top-left, top-right, bottom-right, bottom-left.
FACE = [(57, 47), (334, 62), (334, 345), (57, 389)]
SIDE = 500  # rectified board face, 1 px per mm
COLUMNS = (8, 488)
# rows of the plain faces in the rectified board (the joint is at the top, the groove at 256-286)
DOGA = [(56, 246), (296, 486)]
PIANO = [(56, 486)]
STRIP = (512, 256)  # each face (or half of a piano face) in the atlas


def homography(src, dst):
    # coefficients for PIL's perspective transform, mapping output (dst) to input (src) pixels
    a = []
    for (x, y), (u, v) in zip(dst, src):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y, -u])
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y, -v])
    _, _, vt = np.linalg.svd(np.array(a, float))
    h = vt[-1] / vt[-1][-1]
    return tuple(h[:8])


def kind(name):
    if 'noce' in name:
        return 'wood'
    if 'goffrato' in name:
        return 'embossed'
    return 'grain' if 'polygrain' in name else 'smooth'


def smooth(a, sigma):
    # blur without pulling in the outside of the strip
    return ndimage.gaussian_filter(a, sigma, mode='nearest')


def embossing(shape, seed):
    """Lengthwise streaks around 0, about as strong as the photos' relief."""
    noise = np.random.default_rng(seed).standard_normal((shape[0] + 40, shape[1] + 80))
    # each streak wanders up and down a little on its way
    drift = ndimage.gaussian_filter(np.random.default_rng(seed + 1).standard_normal(noise.shape), 14)
    drift *= 2.2 / drift.std()
    streaks = ndimage.gaussian_filter(noise, (0.9, 7)) - ndimage.gaussian_filter(noise, (2.2, 9))
    rows, columns = np.mgrid[:noise.shape[0], :noise.shape[1]]
    streaks = ndimage.map_coordinates(streaks, [rows + drift, columns], order=1, mode='reflect')
    # denser here, sparser there
    patches = ndimage.gaussian_filter(np.random.default_rng(seed + 2).standard_normal(noise.shape), (9, 22))
    streaks = np.tanh(streaks / streaks.std() * 0.8) * (1 + 0.35 * patches / patches.std())
    return (streaks * 3.4)[20:-20, 40:-40].astype(np.float32)


def finish(faces, what):
    """faces: float RGB of the plain faces. Returns [(rgb, relief)] with relief around 0."""
    out = []
    if what == 'wood':
        level = np.mean([f.mean() for f in faces])
        for face in faces:
            lum = face.mean(-1)
            # even out the light falloff, keep the print
            shade = smooth(lum, 70)
            fine = lum - smooth(lum, 2.5)  # the grain's fine lines: darker is deeper
            out.append((face * (level / shade)[..., None], fine * 0.9))
        return out
    flat = np.median(np.concatenate([f.reshape(-1, 3) for f in faces]), axis=0)
    # how much of the photo's fine detail stays in the colour and how much becomes relief
    keep, gain = {'embossed': (0, 0), 'grain': (0.4, 0.8), 'smooth': (0, 0)}[what]
    for i, face in enumerate(faces):
        if what == 'embossed':
            relief = embossing(face.shape[:2], 7 + 10 * i)
            out.append((flat + relief[..., None] * 0.35, relief))
            continue
        lum = face.mean(-1)
        detail = lum - smooth(lum, 5)
        out.append((flat + (detail * keep)[..., None], detail * gain))
    return out


def texture(path):
    name = path.name.replace('-378.webp', '')
    im = Image.open(path).convert('RGB')
    coeffs = homography(FACE, [(0, 0), (SIDE, 0), (SIDE, SIDE), (0, SIDE)])
    flat = np.asarray(im.transform((SIDE, SIDE), Image.PERSPECTIVE, coeffs, Image.BICUBIC), np.float32)
    rows = PIANO if name.startswith('piano') else DOGA
    parts = finish([flat[a:b, COLUMNS[0]:COLUMNS[1]] for a, b in rows], kind(name))
    rgb = np.concatenate([p[0] for p in parts])
    relief = np.concatenate([p[1] for p in parts])
    # two strips each: the two faces of a doga board, or the two halves of a piano face
    half = rgb.shape[0] // 2
    tiles = []
    for layer in (np.clip(rgb, 0, 255), np.repeat(np.clip(128 + relief * 4, 0, 255)[..., None], 3, -1)):
        for part in (layer[:half], layer[half:]):
            tiles.append(Image.fromarray(part.astype(np.uint8)).resize(STRIP, Image.LANCZOS))
    atlas = Image.new('RGB', (STRIP[0], STRIP[1] * 4))
    for i, tile in enumerate(tiles):
        atlas.paste(tile, (0, i * STRIP[1]))
    return name, atlas, tiles[0], np.median(rgb.reshape(-1, 3), axis=0)


def main():
    OUT.mkdir(exist_ok=True)
    (OUT / 'flat').mkdir(exist_ok=True)
    for path in sorted(SRC.glob('*-378.webp')):
        name, image, face, colour = texture(path)
        target = OUT / f'{name}.webp'
        image.save(target, quality=86, method=6)
        # one face's colour alone, for the configurator's 2D drawing
        face.resize((256, 128), Image.LANCZOS).save(OUT / 'flat' / f'{name}.webp', quality=80, method=6)
        print(f'{name:28} {kind(name):9} #{int(colour[0]):02x}{int(colour[1]):02x}{int(colour[2]):02x}  {target.stat().st_size / 1024:.1f} KB')


if __name__ == '__main__':
    main()
