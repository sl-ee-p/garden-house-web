"""Bakes light on a list of points with Blender Cycles, for prep-model.mjs (model v3).

    blender -b --factory-startup -P light.py -- JOB_DIR

JOB_DIR/job.json lists the scenes: opaque triangles with a grey albedo, the height of the
ground, and points with a normal and a size. Every point becomes a tiny square just off the
surface that nothing else can see, with a pixel of its own to bake into, so vertices and
texels go through the same light. Written next to it, three floats per point:
  sky   light from an evenly white sky, with what the ground and the walls bounce back
  sun   the key light after at least one bounce (1 = facing the key light, over pi)
  lamp  the lamp inside, direct and bounced (1 = facing the lamp from 1 m, over pi)
Units: metres, CAD axes (y up).
"""
import json
import math
import pathlib
import sys
import time

import bpy
import numpy as np

job_dir = pathlib.Path(sys.argv[sys.argv.index('--') + 1])
job = json.loads((job_dir / 'job.json').read_text())
WIDTH = 1024


def turned(a):
    """CAD axes -> Blender's (z up)."""
    return np.stack([a[:, 0], -a[:, 2], a[:, 1]], 1)


def grey(name, albedo):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    tree = m.node_tree
    tree.nodes.clear()
    out, bsdf = tree.nodes.new('ShaderNodeOutputMaterial'), tree.nodes.new('ShaderNodeBsdfDiffuse')
    bsdf.inputs['Color'].default_value = (albedo, albedo, albedo, 1)
    tree.links.new(bsdf.outputs[0], out.inputs['Surface'])
    return m


def mesh(name, corners, sides, material):
    n = len(corners) // sides
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(corners))
    me.vertices.foreach_set('co', turned(corners).astype('f').ravel())
    me.loops.add(len(corners))
    me.loops.foreach_set('vertex_index', np.arange(len(corners)))
    me.polygons.add(n)
    me.polygons.foreach_set('loop_start', np.arange(n) * sides)
    me.materials.append(material)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def probes(points):
    """One little square per point (x, y, z, nx, ny, nz, size), each on its own pixel."""
    p, n, size = points[:, :3], points[:, 3:6], points[:, 6:7]
    height = math.ceil(len(p) / WIDTH)
    up = np.where(np.abs(n[:, 1:2]) < 0.9, [[0, 1.0, 0]], [[1.0, 0, 0]])
    t = np.cross(up, n)
    t /= np.linalg.norm(t, axis=1, keepdims=True)
    b = np.cross(n, t)
    at, t, b = p + n * 4e-4, t * size / 2, b * size / 2
    ob = mesh('probes', np.stack([at - t - b, at + t - b, at + t + b, at - t + b], 1).reshape(-1, 3), 4, grey('probe', 0.5))
    i = np.arange(len(p))
    x, y = i % WIDTH, i // WIDTH
    uv = np.stack([np.stack([(x + a) / WIDTH, (y + c) / height], 1) for a, c in ((0, 0), (1, 0), (1, 1), (0, 1))], 1)
    ob.data.uv_layers.new(name='pixel').data.foreach_set('uv', uv.astype('f').ravel())
    # (not visible_camera: without it Cycles leaves the object out of the bake)
    for ray in ('visible_diffuse', 'visible_glossy', 'visible_transmission', 'visible_volume_scatter', 'visible_shadow'):
        setattr(ob, ray, False)
    image = bpy.data.images.new('light', WIDTH, height, float_buffer=True, alpha=False)
    tree = ob.data.materials[0].node_tree
    node = tree.nodes.new('ShaderNodeTexImage')
    node.image = image
    tree.nodes.active = node
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    return image


def bake(image, count, kinds, samples):
    bpy.context.scene.cycles.samples = samples
    bpy.ops.object.bake(type='DIFFUSE', pass_filter=kinds, margin=0, use_clear=True)
    pixels = np.empty(image.size[0] * image.size[1] * 4, 'f')
    image.pixels.foreach_get(pixels)
    return pixels.reshape(-1, 4)[:count, 0]


for spec in job['scenes']:
    started = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = scene.cycles.diffuse_bounces = 8
    scene.cycles.sample_clamp_indirect = 0
    for i, solid in enumerate(spec['solids']):
        mesh(f'solid-{i}', np.fromfile(job_dir / solid['file'], 'f').reshape(-1, 3), 3, grey(f'solid-{i}', solid['albedo']))
    far, y = 60, spec['ground']
    mesh('ground', np.array([[-far, y, far], [far, y, far], [far, y, -far], [-far, y, -far]], 'f'), 4, grey('ground', job['groundAlbedo']))
    points = np.fromfile(job_dir / spec['points'], 'f').reshape(-1, 7)
    image = probes(points)

    world = scene.world = bpy.data.worlds.new('sky')
    world.use_nodes = True
    background = world.node_tree.nodes['Background'].inputs
    background['Color'].default_value = (1, 1, 1, 1)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy, sun.data.angle = 1, 0.03
    from mathutils import Vector
    k = job['key']
    sun.rotation_euler = Vector((k[0], -k[2], k[1])).to_track_quat('Z', 'Y').to_euler()
    lamp = bpy.data.objects.new('lamp', bpy.data.lights.new('lamp', 'AREA'))
    lamp.data.energy, lamp.data.size = math.pi, job['lamp']['size']  # radiance times area = 1
    x, h, z = job['lamp']['centre']
    lamp.location = (x, -z, h)
    for light in (sun, lamp):
        scene.collection.objects.link(light)

    result = []
    for name in ('sky', 'sun', 'lamp'):
        background['Strength'].default_value = float(name == 'sky')
        sun.hide_render, lamp.hide_render = name != 'sun', name != 'lamp'
        result.append(bake(image, len(points), {'INDIRECT'} if name == 'sun' else {'DIRECT', 'INDIRECT'}, job['samples']))
    np.stack(result, 1).astype('f').tofile(job_dir / spec['out'])
    print(f"LIGHT {spec['name']}: {len(points)} points in {time.time() - started:.0f} s; sky, sun, lamp means",
          *(f'{r.mean():.3f}' for r in result), flush=True)
