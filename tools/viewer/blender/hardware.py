"""The door's hardware and the thin dark lines around glass and leaf, for prep-model.mjs.

    blender -b --factory-startup -P hardware.py -- ../source/hardware.glb

Modelled by eye from the site's own photos; no construction data goes into it. The positions
belong to the house of prep/house.mjs, whose measurements are not the real ones.
Units: millimetres (x right, y up, z towards the door side).
"""
import math
import sys

import bmesh
import bpy
from mathutils import Vector

OUT = sys.argv[sys.argv.index('--') + 1]

LEAF_FRONT, LEAF_BACK, JAMB_FRONT = 908.0, 856.0, 900.0
AXIS_X = -50.0      # handle and lock
HANDLE_Y, LOCK_Y = 1070.0, 988.0
PLATE = (28.0, 66.0, 10.0, 9.0)  # width, height, corner radius, thickness
REACH, PROJECT = 125.0, 46.0     # lever: axis to tip, leaf to the lever's centre line
HINGE_Y = (160.0, 1010.0, 1870.0)
HINGE_R, HINGE_H = 8.0, 90.0
# the glass: x0, y0, x1, y1 inside its frame, and its face
GLASS = {'door:line-glass': (-8.0, 815.0, 688.0, 1902.0, 903.0), 'frame:line-glass': (-745.0, 485.0, -610.0, 1960.0, 894.5)}
LEAF = (-98.0, 18.0, 778.0, 1992.0)
HINGE = (778.0 + HINGE_R, JAMB_FRONT + HINGE_R + 0.2)  # x, z


def bl(x, y, z):
    """Millimetres -> Blender metres (the glTF importer's axes)."""
    return Vector((x, -z, y)) / 1000


# ---------------------------------------------------------------- helpers
def finish(bm, name, material, sharp=50):
    """Mesh object with weighted normals: flat faces stay flat, only the soft edges bend the light."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0) < math.radians(sharp)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(bpy.data.materials.get(material) or bpy.data.materials.new(material))
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new('normals', 'WEIGHTED_NORMAL')
    mod.keep_sharp = True
    return ob


def loft(rings, cap=True):
    """Skin over rings of the same number of points."""
    bm = bmesh.new()
    vs = [[bm.verts.new(bl(*p)) for p in r] for r in rings]
    n = len(rings[0])
    for a, b in zip(vs, vs[1:]):
        for i in range(n):
            bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    if cap:
        bm.faces.new(vs[0])
        bm.faces.new(vs[-1])
    return bm


def rounded(w, h, r, steps=4):
    pts = []
    for cx, cy, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for i in range(steps + 1):
            a = math.radians(a0 + 90 * i / steps)
            pts.append((cx * (w / 2 - r) + r * math.cos(a), cy * (h / 2 - r) + r * math.sin(a)))
    return pts


def plate(cx, cy, z0, out, soft=2.0):
    """Handle plate standing `PLATE` thick on the face at z0; `out` is +1 outside, -1 inside."""
    w, h, r, t = PLATE
    rings = []
    for inset, z in ((0, 0), (0, t - soft), (soft * 0.3, t - soft * 0.3), (soft, t)):
        rings.append([(cx + x, cy + y, z0 + out * z) for x, y in rounded(w - 2 * inset, h - 2 * inset, r - inset)])
    return loft(rings)


def lever(cx, cy, z0, out):
    """Round neck that leaves the plate, bends towards the hinges and ends in a flat oval grip."""
    bend = 17.0
    z1 = PROJECT
    path = [((0, z), (0, 1)) for z in (PLATE[3] - 1, z1 - bend)]
    for i in range(1, 7):
        a = math.radians(90 * i / 6)
        path.append(((bend * (1 - math.cos(a)), z1 - bend + bend * math.sin(a)), (math.sin(a), math.cos(a))))
    tip = REACH - 9
    path += [((x, z1), (1, 0)) for x in (45, 80, tip)]
    path += [((tip + 9 * math.sin(math.radians(a)), z1), (1, 0)) for a in (30, 55, 75, 88)]
    rings = []
    for k, ((x, z), (tx, tz)) in enumerate(path):
        grip = min(1, max(0, x / 40))
        half_h = 11 + 2.5 * grip            # along y
        half_d = 11 - 3.5 * grip            # across the path
        if x > tip:
            s = math.sqrt(max(0.0, 1 - ((x - tip) / 9) ** 2))
            half_h, half_d = half_h * (0.35 + 0.65 * s), half_d * max(0.12, s)
        ring = []
        for i in range(16):
            a = 2 * math.pi * i / 16
            c, s = math.cos(a), math.sin(a)
            c, s = math.copysign(abs(c) ** 0.85, c), math.copysign(abs(s) ** 0.85, s)
            ring.append((cx + x + tz * half_d * c, cy + half_h * s, z0 + out * (z - tx * half_d * c)))
        rings.append(ring)
    return loft(rings)


def cylinder(z0, out):
    """Euro profile lock cylinder: the round plug, the slimmer body under it."""
    r, half, low = 8.5, 5.0, 24.5
    a0 = math.degrees(math.asin(half / r))
    pts = [(r * math.sin(math.radians(a)), -r * math.cos(math.radians(a)) ) for a in range(int(a0), 361 - int(a0), 24)]
    pts += [(-half * math.cos(math.radians(a)), -low + half - half * math.sin(math.radians(a))) for a in range(0, 181, 45)]
    body = loft([[(AXIS_X + x * s, LOCK_Y + y * s, z0 + out * z) for x, y in pts] for s, z in ((1, 0), (1, 2.4), (0.95, 3))])
    # keyway: a dark slot lying on the plug
    slot = loft([[(AXIS_X + x, LOCK_Y + y, z0 + out * z) for x, y in ((-1.2, -5), (1.2, -5), (1.2, 5), (-1.2, 5))] for z in (2.5, 3.15)])
    return body, slot


def barrel(y0, y1):
    rings = []
    for r, y in ((HINGE_R - 1.2, y0), (HINGE_R, y0 + 1.2), (HINGE_R, y1 - 1.2), (HINGE_R - 1.2, y1)):
        rings.append([(HINGE[0] + r * math.cos(2 * math.pi * i / 16), y, HINGE[1] + r * math.sin(2 * math.pi * i / 16)) for i in range(16)])
    return loft(rings)


def strips(x0, y0, x1, y1, w, z0, z1, sides='lrtb'):
    """Flat bars of width w just inside a rectangle, from z0 to z1."""
    bm = bmesh.new()
    for side, (a0, b0, a1, b1) in {'l': (x0, y0, x0 + w, y1), 'r': (x1 - w, y0, x1, y1), 't': (x0 + w, y1 - w, x1 - w, y1), 'b': (x0 + w, y0, x1 - w, y0 + w)}.items():
        if side not in sides:
            continue
        v = [[bm.verts.new(bl(x, y, z)) for x, y in ((a0, b0), (a1, b0), (a1, b1), (a0, b1))] for z in (z0, z1)]
        for i in range(4):
            bm.faces.new((v[0][i], v[0][(i + 1) % 4], v[1][(i + 1) % 4], v[1][i]))
        bm.faces.new(v[0])
        bm.faces.new(v[1])
    return bm


# ---------------------------------------------------------------- hardware
bpy.ops.wm.read_factory_settings(use_empty=True)
made = []


def add(bm, name, material):
    made.append(finish(bm, name, material))


add(plate(AXIS_X, HANDLE_Y, LEAF_FRONT, 1), 'door:handle-plate', 'structure')
add(lever(AXIS_X, HANDLE_Y, LEAF_FRONT, 1), 'door:handle-lever', 'structure')
add(plate(AXIS_X, HANDLE_Y, LEAF_BACK, -1), 'door:handle-plate-in', 'structure')
add(lever(AXIS_X, HANDLE_Y, LEAF_BACK, -1), 'door:handle-lever-in', 'structure')
for side, (z, out) in {'': (LEAF_FRONT, 1), '-in': (LEAF_BACK, -1)}.items():
    body, slot = cylinder(z, out)
    add(body, 'door:lock' + side, 'steel')
    add(slot, 'door:keyway' + side, 'lining')
for name, (x0, y0, x1, y1, z) in GLASS.items():
    add(strips(x0, y0, x1, y1, 2.5, z, z + 2.5), name, 'lining')
# the dark line between the leaf and its frame
add(strips(LEAF[0] + 1.5, LEAF[1], LEAF[2] - 1.5, LEAF[3] - 1.5, 4, JAMB_FRONT + 0.2, LEAF_FRONT - 5.7, 'lrt'), 'door:line-leaf', 'lining')
for i, y in enumerate(HINGE_Y):
    add(barrel(y + 0.75, y + HINGE_H / 2), f'door:hinge-{i}', 'structure')   # turns with the leaf
    add(barrel(y - HINGE_H / 2, y - 0.75), f'frame:hinge-{i}', 'structure')  # stays on the jamb


bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_apply=True, export_yup=True, export_materials='EXPORT', export_texcoords=False)
print('hardware', len(made), 'parts ->', OUT)
