"""Path-traced stills of the house with Blender Cycles (called by tools/model_stills.py).

    blender -b --factory-startup -P still.py -- .cache/still.glb OUT.png day|night WIDTH HEIGHT SAMPLES RELIEF.png

The camera, the light and the colours are the viewer's (viewer3d.js), so the poster that
stands in for the 3D model looks like it. The background is transparent; the ground only
catches the shadow. .cache/still.glb is written by prep-model.mjs.
"""
import math
import sys

import bpy
from mathutils import Vector

src, out, state, width, height, samples, relief = sys.argv[sys.argv.index('--') + 1:][:7]
night = state == 'night'

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
scene = bpy.context.scene
house = [o for o in scene.objects if o.type == 'MESH']
corners = [o.matrix_world @ Vector(c) for o in house if o.name.split('.')[0] not in ('base', 'glass') for c in o.bound_box]
low = Vector(min(c[k] for c in corners) for k in range(3))
high = Vector(max(c[k] for c in corners) for k in range(3))
size, middle = high - low, (low + high) / 2


class Material:
    def __init__(self, name):
        self.material = bpy.data.materials[name]
        self.material.use_nodes = True
        self.tree = self.material.node_tree
        self.tree.nodes.clear()
        self.out = self.node('OutputMaterial')

    def node(self, kind, **inputs):
        n = self.tree.nodes.new('ShaderNode' + kind)
        for key, value in inputs.items():
            socket = n.inputs[key.replace('_', ' ')]
            if hasattr(value, 'is_output'):
                self.tree.links.new(value, socket)
            else:
                socket.default_value = value
        return n

    def surface(self, socket):
        self.tree.links.new(socket, self.out.inputs['Surface'])

    def math(self, operation, a, b=0.0, c=0.0):
        n = self.tree.nodes.new('ShaderNodeMath')
        n.operation = operation
        for i, value in enumerate((a, b, c)):
            if hasattr(value, 'is_output'):
                self.tree.links.new(value, n.inputs[i])
            else:
                n.inputs[i].default_value = value
        return n.outputs[0]


def linear(hexa):
    c = [int(hexa[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return (*(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c), 1)


def painted(name, colour, roughness, metallic=0.0):
    m = Material(name)
    bsdf = m.node('BsdfPrincipled', Base_Color=colour, Roughness=roughness, Metallic=metallic)
    m.surface(bsdf.outputs[0])
    return m, bsdf


painted('structure', linear('F9FAF7'), 0.48)
painted('panel-inner', (0.75, 0.76, 0.76, 1), 0.6)
painted('roof', (0.35, 0.36, 0.37, 1), 0.55)
painted('lining', (0.012, 0.012, 0.012, 1), 0.85)
painted('steel', (0.5, 0.49, 0.46, 1), 0.35, 0.9)

# the default finish: doga centrale goffrato RAL 9010, with the relief of its texture
m, bsdf = painted('panel', linear('E5DFD5'), 0.6)
at = m.node('SeparateXYZ', Vector=m.node('NewGeometry').outputs['Position'])
along = m.math('ADD', at.outputs['X'], at.outputs['Y'])
image = m.node('TexImage', Vector=m.node('CombineXYZ', X=m.math('DIVIDE', along, 0.48), Y=m.math('DIVIDE', at.outputs['Z'], 0.38)).outputs[0])
image.image = bpy.data.images.load(relief)
image.image.colorspace_settings.name = 'Non-Color'
bump = m.node('Bump', Strength=0.35, Distance=0.0012, Height=image.outputs['Color'])
m.tree.links.new(bump.outputs[0], bsdf.inputs['Normal'])

# glass: reflects by Fresnel, lets the rest through a little dimmed
m = Material('glass')
clear = 0.75 if night else 0.42
through = m.node('BsdfTransparent', Color=(clear, clear * 1.01, clear * 0.99, 1))
mirror = m.node('BsdfGlossy', Roughness=0.02)
mix = m.node('MixShader', Fac=m.node('Fresnel', IOR=2.0).outputs[0])
m.tree.links.new(through.outputs[0], mix.inputs[1])
m.tree.links.new(mirror.outputs[0], mix.inputs[2])
m.surface(mix.outputs[0])

# travertine slabs of 600 x 400 mm in half bond
m, bsdf = painted('base', (0.47, 0.435, 0.37, 1), 0.7)
at = m.node('SeparateXYZ', Vector=m.node('NewGeometry').outputs['Position'])
def within(value, size):  # the sides carry on the top's joints, as in the viewer
    return m.math('MINIMUM', m.math('MAXIMUM', value, 0.006), size - 0.006)


place = m.node('CombineXYZ', X=within(m.math('ADD', at.outputs['X'], 1.65), 3.3), Y=within(m.math('ADD', at.outputs['Y'], 1.55), 2.8)).outputs[0]
bricks = m.node('TexBrick', Vector=place, Color1=(0.5, 0.465, 0.4, 1), Color2=(0.43, 0.395, 0.33, 1), Mortar=(0.15, 0.14, 0.12, 1),
                Scale=1.0, Mortar_Size=0.0025, Brick_Width=0.6, Row_Height=0.4)
bricks.offset = 0.5
veins = m.node('TexNoise', Vector=m.node('Mapping', Vector=place, Scale=(4, 34, 1)).outputs[0], Detail=4.0)
tone = m.node('MixRGB', Fac=0.35, Color1=bricks.outputs['Color'], Color2=veins.outputs['Fac'])
tone.blend_type = 'SOFT_LIGHT'
m.tree.links.new(tone.outputs[0], bsdf.inputs['Base Color'])

for ob in house:
    if ob.name.split('.')[0] == 'glass':
        ob.visible_shadow = False  # as in the viewer: the panes cast none

bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, -0.04))
ground = bpy.context.object
ground.is_shadow_catcher = True
ground.data.materials.append(bpy.data.materials.new('ground'))
m = Material('ground')  # sends back as much light as in the bake (ALBEDO in prep-model.mjs)
m.surface(m.node('BsdfDiffuse', Color=(0.38, 0.37, 0.345, 1)).outputs[0])

# ---- light: the viewer's key light, sky and lamp
key = Vector((-0.412, -0.527, 0.743))
sun = bpy.data.objects.new('key', bpy.data.lights.new('key', 'SUN'))
sun.rotation_euler = key.to_track_quat('Z', 'Y').to_euler()
sun.data.angle = 0.02
sun.data.color = (0.46, 0.63, 1) if night else (1, 0.985, 0.955)
sun.data.energy = 1.35 if night else 3.5
scene.collection.objects.link(sun)
if night:
    lamp = bpy.data.objects.new('lamp', bpy.data.lights.new('lamp', 'AREA'))
    lamp.data.energy, lamp.data.size, lamp.data.color = 2.2 * math.pi ** 2, 0.4, (1, 0.6, 0.27)
    lamp.location = (0, 0.0135, 2.25)
    scene.collection.objects.link(lamp)
world = scene.world = bpy.data.worlds.new('sky')
world.use_nodes = True
tree = world.node_tree
ramp = tree.nodes.new('ShaderNodeValToRGB')
split, coords = tree.nodes.new('ShaderNodeSeparateXYZ'), tree.nodes.new('ShaderNodeTexCoord')
tree.links.new(coords.outputs['Generated'], split.inputs[0])
half = tree.nodes.new('ShaderNodeMapRange')
half.inputs['From Min'].default_value = -1
tree.links.new(split.outputs['Z'], half.inputs['Value'])
tree.links.new(half.outputs[0], ramp.inputs['Fac'])
tree.links.new(ramp.outputs['Color'], tree.nodes['Background'].inputs['Color'])
tree.nodes['Background'].inputs['Strength'].default_value = 2.2 if night else 1.2
zenith, horizon = ((0.004, 0.006, 0.017), (0.022, 0.03, 0.055)) if night else ((0.42, 0.44, 0.5), (0.98, 0.95, 0.9))  # by day with the glow and the clouds spread over it
stops = [(0.0, (0.008, 0.01, 0.014)), (0.495, (0.013, 0.017, 0.023)), (0.5, (0.003, 0.004, 0.005)), (0.55, (0.003, 0.004, 0.005))] if night else \
        [(0.0, (0.17, 0.17, 0.145)), (0.495, (0.27, 0.27, 0.235)), (0.5, (0.04, 0.045, 0.032)), (0.55, (0.06, 0.067, 0.048))]
for z in (0.15, 0.3, 0.5, 0.75, 1.0):  # the viewer's gradient (skyTexture), by height
    t = (1 - math.asin(z) / (math.pi / 2)) ** 3
    stops.append((0.5 + z / 2, tuple(a + (b - a) * t for a, b in zip(zenith, horizon))))
ramp.color_ramp.elements.remove(ramp.color_ramp.elements[0])
for i, (where, colour) in enumerate(stops):
    e = ramp.color_ramp.elements[0] if i == 0 else ramp.color_ramp.elements.new(where)
    e.position, e.color = where, (*colour, 1)

# ---- the viewer's starting corner
azimuth, distance = math.radians(35), size.length * 2.05
elevation = min(math.radians(14), math.asin(size.z * (0.97 - 0.45) / distance))  # never above the roof
target = Vector((middle.x, middle.y, low.z + size.z * 0.45))
camera = bpy.data.objects.new('camera', bpy.data.cameras.new('camera'))
camera.location = target + distance * Vector((math.cos(elevation) * math.sin(azimuth), -math.cos(elevation) * math.cos(azimuth), math.sin(elevation)))
camera.rotation_euler = (camera.location - target).to_track_quat('Z', 'Y').to_euler()
camera.data.sensor_fit = 'VERTICAL'
camera.data.angle = math.radians(30)
scene.collection.objects.link(camera)
scene.camera = camera

r = scene.render
r.engine = 'CYCLES'
r.resolution_x, r.resolution_y, r.resolution_percentage = int(width), int(height), 100
r.film_transparent = True
r.image_settings.file_format, r.image_settings.color_mode = 'PNG', 'RGBA'
r.filepath = out
scene.cycles.device = 'CPU'
scene.cycles.samples = int(samples)
scene.cycles.use_denoising = False
scene.cycles.sample_clamp_indirect = 4
scene.view_settings.view_transform = 'Khronos PBR Neutral'
scene.view_settings.exposure = math.log2(1.1)
bpy.ops.render.render(write_still=True)
print('STILL wrote', out)
