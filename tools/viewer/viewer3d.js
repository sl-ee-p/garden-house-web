/* GardenHouse — interactive 3D preview of Sally for the configurator.
   Source for js/viewer3d.js (bundled with three.js by `npm run build`).
   Loaded on demand by js/main.js and js/signature.js.

   The model is a likeness of the house (prep/house.mjs), baked by
   prep-model.mjs: its materials name the configurable groups. Its light is baked too,
   once with the door shut and once with it open: in an atlas for the wide flat faces
   (inside the model, and sally-light-open.webp), per vertex for the narrow ones.
   Four values: the open sky, the lamp inside the house, the key light sent back by the
   ground and the walls, and whether the key light reaches the point.

   What the viewer adds:
   - a day and a night state that blend into each other: two procedural skies as
     environment maps, one key light (sun or moon) and the lamp, which "switches on";
   - the brochure's panel finishes, mapped on the boards at their real size with
     relief and their own roughness, and swept in when the finish changes;
   - glass that reflects by Fresnel and lets the (dark, or lit) inside through;
   - the paved base, whose stone and joints are drawn in the shader, and its off switch;
   - a cheaper tier for weak devices, picked at start and by measuring frames. */
import {
  WebGLRenderer, Scene, PerspectiveCamera, DirectionalLight, Vector2, Vector3, Vector4, Mesh, PlaneGeometry,
  MeshPhysicalMaterial, ShaderMaterial, CanvasTexture, DataTexture, MathUtils, Color,
  PMREMGenerator, NeutralToneMapping, SRGBColorSpace, LinearSRGBColorSpace, NoColorSpace, BufferAttribute,
  TextureLoader, MirroredRepeatWrapping, ClampToEdgeWrapping, HalfFloatType, RGBAFormat, RedFormat, DataUtils,
  EquirectangularReflectionMapping, LinearFilter, NearestFilter, ShaderChunk, AdditiveBlending, BackSide, SphereGeometry,
  CustomBlending, OneFactor, OneMinusSrcAlphaFactor,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

const START_AZIMUTH = MathUtils.degToRad(35); // same corner as the 2D drawing
const START_ELEVATION = MathUtils.degToRad(14); // or as high as the roof plane allows

// Label anchors in the original model's coordinates (metres): a point on the
// surface and the outward normal, so a label hides when its face turns away.
const ANCHORS = {
  finestra: { at: [-0.678, 1.25, 0.905], normal: [0, 0, 1] },
  porta: { at: [0.34, 1.6, 0.905], normal: [0, 0, 1] },
  pannelli: { at: [1.31, 1.1, 0.2], normal: [1, 0, 0] },
};

// Light, in linear values. The night colours are measured on the site's own night
// photo (sally-piscina-notte): a white wall in moonlight reads about (80, 100, 131),
// the sky (8, 11, 20), and the warm glass of finale-notte about (230, 170, 103).
const DAY = { key: [1, 0.985, 0.955], power: 3.5, env: 1.2 };
const NIGHT = { key: [0.46, 0.63, 1], power: 1.35, env: 2.2 };
const KEY_LIGHT = [-0.412, 0.743, 0.527]; // KEY in prep-model.mjs
const BOUNCE = [1, 0.97, 0.91]; // the colour of the ground that sends the key light back
const LAMP = [1, 0.6, 0.27];
const LAMP_POWER = 2.2;
const SWITCH_MS = 1000;

// The finish textures (tools/panel_textures.py): 480 mm wide, the two 190 mm faces of
// a doga board or the 430 mm face of a piano board in the top half, their relief below.
// Roughness, metalness and relief strength by kind of finish.
function finishOf(url) {
  const name = (url || '').split('/').pop();
  const piano = name.startsWith('piano') ? 1 : 0;
  if (!name) return [0, 0, 0.5, 0];
  if (name.includes('noce')) return [piano, 1.2, 0.48, 0]; // wood-print film, satin
  if (name.includes('goffrato')) return [piano, 1.6, 0.6, 0]; // embossed, matt
  if (name.includes('polygrain')) return [piano, 1.2, 0.58, 0];
  if (name.includes('ral9006')) return [piano, 0, 0.4, 0.3]; // metallic paint
  return [piano, 0, 0.4, 0]; // smooth pre-painted steel
}

// Both skies go through the same reflection code: the night one is mixed in by
// ghNight, so the switch needs no new environment and no second render.
ShaderChunk.envmap_physical_pars_fragment = ShaderChunk.envmap_physical_pars_fragment
  .replaceAll('textureCubeUV( envMap, ', 'ghEnv( ')
  .replace('#ifdef USE_ENVMAP', `#ifdef USE_ENVMAP
	uniform sampler2D ghEnvNight;
	uniform float ghNight;
	uniform vec2 ghEnvLevel;
	vec4 ghEnv( vec3 dir, float rough ) {
		if ( ghNight >= 1.0 ) return textureCubeUV( ghEnvNight, dir, rough ) * ghEnvLevel.y;
		vec4 day = textureCubeUV( envMap, dir, rough ) * ghEnvLevel.x;
		if ( ghNight <= 0.0 ) return day;
		return mix( day, textureCubeUV( ghEnvNight, dir, rough ) * ghEnvLevel.y, ghNight );
	}`);

// Fillets are narrower than a pixel. Where one covers only a corner of it, the plain way to
// interpolate takes its values from outside the fillet, and grooves turn into dotted lines:
// what depends on the surface is therefore taken `centroid`, inside it.
// (It halves the frame rate of a phone's GPU, so the cheaper tier does without, and so does the
// walk into the house once the camera is near: by then fillets are wider than a pixel.)
const INSIDE_ONLY = '#if defined( GH_FLAT ) || defined( GH_NEAR )\n\t#define GH_WITHIN\n#else\n\t#define GH_WITHIN centroid\n#endif\n';
for (const chunk of ['normal_pars_vertex', 'normal_pars_fragment']) ShaderChunk[chunk] = ShaderChunk[chunk].replace('varying vec3 vNormal;', '#ifdef GH_WITHIN\n\tGH_WITHIN varying vec3 vNormal;\n#else\n\tvarying vec3 vNormal;\n#endif');

// Baked light: the atlas times what the vertices carry (one of the two is white), for the
// door shut, open or on its way. The first three values are stored as square roots.
const LIGHT_READ = `
uniform sampler2D ghLightShut;
uniform sampler2D ghLightOpen;
uniform float ghOpen;
uniform float ghDark;
GH_WITHIN varying vec2 vLight;
vec4 ghTiles( sampler2D light ) {
	vec2 at = vLight * 0.5;
	vec4 tiles = vec4( texture2D( light, at ).r, 0.0, 0.0, texture2D( light, at + 0.5 ).r );
	// by day the lamp is off; the moon that the ground sends back at night is too faint to see
	if ( ghDark > 0.0 ) tiles.y = texture2D( light, at + vec2( 0.5, 0.0 ) ).r;
	if ( ghDark < 1.0 ) tiles.z = texture2D( light, at + vec2( 0.0, 0.5 ) ).r;
	return tiles;
}
vec4 ghAtlas() {
	if ( ghOpen <= 0.0 ) return ghTiles( ghLightShut );
	if ( ghOpen >= 1.0 ) return ghTiles( ghLightOpen );
	return mix( ghTiles( ghLightShut ), ghTiles( ghLightOpen ), ghOpen );
}`;
const BAKE_VERTEX = `#include <common>
${INSIDE_ONLY}attribute vec4 _bake;
attribute vec2 _light;
GH_WITHIN varying vec4 vBake;
GH_WITHIN varying vec2 vLight;
#ifdef GH_PANEL
	attribute vec4 _piano; // without the central groove
	uniform float ghPiano;
#else
	attribute vec4 _open;
	uniform float ghOpen;
#endif`;
const BAKE_BEGIN = `#include <begin_vertex>
	vLight = _light;
	#ifdef GH_PANEL
		vBake = mix( _bake, _piano, ghPiano );
	#else
		vBake = mix( _bake, _open, ghOpen );
	#endif`;
// The webs behind a profile's skin end right against it, and their edges prick through as
// dashes. Narrow faces (their light is per vertex: they point at the atlas's white corner)
// are drawn as if they lay 2 mm deeper.
const BAKE_PROJECT = `#include <project_vertex>
	if ( max( _light.x, _light.y ) < 0.0156 ) gl_Position.z -= projectionMatrix[ 3 ][ 2 ] * 0.002 / gl_Position.w;`;
const BAKE_FRAGMENT = `#include <common>
${INSIDE_ONLY}GH_WITHIN varying vec4 vBake;
uniform vec3 ghLamp;
uniform vec3 ghBounce;
${LIGHT_READ}
vec4 ghLight() {
	vec4 light = ghAtlas() * vBake;
	return vec4( light.xyz * light.xyz, light.w );
}`;
const BAKE_EMIT = `#include <emissivemap_fragment>
	vec4 ghBaked = ghLight();
	totalEmissiveRadiance += ghLamp * ghBaked.y * diffuseColor.rgb;`;
const BAKE_LIGHT = `
	float ghAo = ghBaked.x;
	reflectedLight.indirectDiffuse = reflectedLight.indirectDiffuse * ghAo + ghBounce * ghBaked.z * material.diffuseColor;
	reflectedLight.indirectSpecular *= saturate( pow( saturate( dot( geometryNormal, geometryViewDir ) ) + ghAo, exp2( - 16.0 * material.roughness - 1.0 ) ) - 1.0 + ghAo );
	reflectedLight.directDiffuse *= ghBaked.w;
	reflectedLight.directSpecular *= ghBaked.w;`;

const PANEL_VERTEX = `${BAKE_VERTEX}
attribute vec3 cad;
varying vec3 vCad;
varying vec3 vCadN;
varying vec3 vGhT;
varying vec3 vGhB;`;
// The stored normals are rounded, so the flattened groove of a piano board is not quite flat.
const PIANO_NORMAL = `#include <morphnormal_vertex>
	if ( ghPiano >= 1.0 ) {
		vec3 plain = normalize( objectNormal );
		if ( abs( plain.x ) > 0.98 ) objectNormal = vec3( sign( plain.x ), 0.0, 0.0 );
		if ( abs( plain.z ) > 0.98 ) objectNormal = vec3( 0.0, 0.0, sign( plain.z ) );
	}`;
const PANEL_FRAGMENT = `${BAKE_FRAGMENT}
uniform sampler2D ghTexA;
uniform sampler2D ghTexB;
uniform vec3 ghColA;
uniform vec3 ghColB;
uniform vec4 ghFinA; // piano, relief, roughness, metalness
uniform vec4 ghFinB;
uniform float ghSweep;
varying vec3 vCad;
varying vec3 vCadN;
varying vec3 vGhT;
varying vec3 vGhB;
float ghHash( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
// The finish on a point of a wall (st: metres along the wall and up it). Boards are
// 500 mm high; a doga board has two faces, a piano board one. Every face starts at
// its own place of the texture, like boards cut from different lengths, so grain
// and knots do not line up from row to row.
vec3 ghFinish( sampler2D tex, vec4 fin, vec2 st, float wall, out vec2 slope ) {
	float h = st.y - 0.0015;
	float board = floor( h / 0.5 );
	float y = h - board * 0.5;
	float upper = step( 0.229, y );
	float rnd = ghHash( vec2( mix( board * 2.0 + upper, board * 2.0 + 0.5, fin.x ), wall ) );
	float v = mix( ( y - mix( 0.012, 0.2611, upper ) ) / 0.19, ( y - 0.019 ) / 0.43, fin.x );
	// past the face (in the groove, on the joint) the texture runs back the other way
	v = 1.0 - clamp( abs( mod( v + 1.0, 2.0 ) - 1.0 ), 0.004, 0.996 );
	// doga: either of the two photographed faces, either way up
	float strip = step( 0.5, fract( rnd * 3.0 ) );
	if ( fract( rnd * 7.0 ) > 0.5 ) v = 1.0 - v;
	vec2 uv = vec2( st.x / 0.48 + rnd * 9.0, mix( ( strip + v ) * 0.25, v * 0.5, fin.x ) );
	float span = mix( 0.76, 0.86, fin.x );
	vec2 dx = vec2( dFdx( st.x ) / 0.48, dFdx( st.y ) / span );
	vec2 dy = vec2( dFdy( st.x ) / 0.48, dFdy( st.y ) / span );
	slope = vec2( 0.0 );
	#ifndef GH_FLAT
	if ( fin.y > 0.0 ) {
		vec2 at = uv + vec2( 0.0, 0.5 );
		float r = textureGrad( tex, at, dx, dy ).g;
		slope = vec2( textureGrad( tex, at + vec2( 1.0 / 512.0, 0.0 ), dx, dy ).g - r, r - textureGrad( tex, at + vec2( 0.0, 1.0 / 1024.0 ), dx, dy ).g ) * fin.y;
	}
	#endif
	return textureGrad( tex, uv, dx, dy ).rgb;
}`;
const PANEL_MAP = `
	vec3 ghAn = abs( vCadN );
	float ghWall = ghAn.x > ghAn.z ? sign( vCadN.x ) + 3.0 : sign( vCadN.z );
	vec2 ghSt = ghAn.x > ghAn.z ? vCad.zy : vCad.xy;
	vec2 ghSlope;
	vec4 ghFin = ghFinA;
	vec3 ghRgb = ghFinish( ghTexA, ghFinA, ghSt, ghWall, ghSlope ) * ghColA;
	if ( ghSweep >= 0.0 ) {
		// the new finish sweeps across the house from the top left
		float ghAt = ( vCad.x + 1.32 ) / 2.64 * 0.65 + ( 1.0 - vCad.y / 2.54 ) * 0.35;
		float ghM = smoothstep( ghAt - 0.12, ghAt + 0.12, ghSweep * 1.24 - 0.12 );
		vec2 ghSlopeB;
		ghRgb = mix( ghRgb, ghFinish( ghTexB, ghFinB, ghSt, ghWall, ghSlopeB ) * ghColB, ghM );
		ghSlope = mix( ghSlope, ghSlopeB, ghM );
		ghFin = mix( ghFinA, ghFinB, ghM );
	}
	diffuseColor.rgb *= ghRgb;`;

// The paved base: slabs in half bond with open joints, each with its own tone and with the
// long, broken veins of travertine. Drawn from where a point is on the ground (metres).
// It is part of the program that also paints the frame: one less for the browser to compile.
const BASE_VERTEX = `${BAKE_VERTEX}
uniform vec2 ghOrigin;
varying vec2 vGhAt;`;
const BASE_FRAGMENT = `${BAKE_FRAGMENT}
uniform float ghStone; // 1 on the base
uniform vec4 ghBase; // x0, z0, x1, z1
uniform vec2 ghSlab;
varying vec2 vGhAt;
float ghHash( vec2 p ) { return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ); }
float ghNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( ghHash( i ), ghHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( ghHash( i + vec2( 0.0, 1.0 ) ), ghHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
// noise that fades to its mean once its cells get smaller than a pixel
float ghGrain( vec2 p, vec2 scale, float px ) { return mix( ghNoise( p * scale ), 0.5, smoothstep( 0.35, 1.0, px * max( scale.x, scale.y ) ) ); }`;
const BASE_MAP = `
	if ( ghStone > 0.0 ) {
		vec2 ghP = clamp( vGhAt, ghBase.xy + 0.006, ghBase.zw - 0.006 ) - ghBase.xy; // the sides carry on the top's joints
		float ghPx = max( length( dFdx( vGhAt ) ), length( dFdy( vGhAt ) ) );
		float ghRow = floor( ghP.y / ghSlab.y );
		vec2 ghCell = vec2( ghP.x / ghSlab.x + 0.5 * mod( ghRow, 2.0 ), ghP.y / ghSlab.y );
		vec2 ghId = floor( ghCell );
		vec2 ghEdge = min( fract( ghCell ), 1.0 - fract( ghCell ) ) * ghSlab;
		float ghTone = ghHash( ghId + 3.0 );
		vec2 ghQ = ghP + ghId * 7.3;
		ghQ.y += 0.05 * ghNoise( ghQ * vec2( 5.0, 3.0 ) );
		float ghVein = ghGrain( ghQ, vec2( 4.0, 34.0 ), ghPx );
		#ifndef GH_FLAT
		ghVein = ghVein * 0.65 + 0.35 * ghGrain( ghQ + 5.0, vec2( 18.0, 110.0 ), ghPx );
		#endif
		float ghCloud = ghNoise( ghQ * 3.1 );
		diffuseColor.rgb *= 0.9 + 0.12 * ghTone + 0.22 * ( ghVein - 0.5 ) + 0.12 * ( ghCloud - 0.5 );
		diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.03, 0.98, 0.9 ), smoothstep( 0.55, 0.9, ghCloud * 0.6 + ghVein * 0.5 ) );
		// a 4 mm joint; further away than a pixel per joint it only gets fainter
		float ghJoint = 1.0 - smoothstep( 0.002, 0.002 + max( 0.001, ghPx ), min( ghEdge.x, ghEdge.y ) );
		diffuseColor.rgb *= 1.0 - 0.6 * ghJoint * min( 1.0, 0.004 / max( ghPx, 0.004 ) + 0.25 );
	}`;

export function supported() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGL2RenderingContext && c.getContext('webgl2'));
  } catch (e) {
    return false;
  }
}

// A sky as a small equirectangular HDR texture: gradient, a glow around the key
// light, a line of hedges and trees on the horizon (so the glass has something
// to reflect) and the ground. Nothing is downloaded.
const hash = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j;
  const a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return (hash(i, j) * (1 - a) + hash(i + 1, j) * a) * (1 - b) + (hash(i, j + 1) * (1 - a) + hash(i + 1, j + 1) * a) * b;
}
function skyTexture(key, night, W = 256) {
  const H = W / 2;
  const data = new Uint16Array(W * H * 4);
  const zenith = night ? [0.004, 0.006, 0.017] : [0.25, 0.4, 0.7];
  const horizon = night ? [0.022, 0.03, 0.055] : [0.93, 0.96, 1];
  const glow = night ? [0.5, 0.62, 0.9] : [1, 0.93, 0.8];
  const trees = night ? [0.003, 0.004, 0.005] : [0.07, 0.078, 0.056];
  const ground = night ? [0.012, 0.016, 0.021] : [0.25, 0.25, 0.215];
  const c = [0, 0, 0];
  for (let i = 0; i < W; i++) {
    const az = ((i + 0.5) / W - 0.5) * Math.PI * 2;
    // hedges and tree tops; the noise runs on a circle, so the two ends of the image meet
    const rx = Math.cos(az), rz = Math.sin(az);
    const tree = 0.05 + 0.2 * noise(rx * 1.6 + 9, rz * 1.6 + 4) ** 2 + 0.05 * noise(rx * 7 + 3, rz * 7) + 0.03 * noise(rx * 19, rz * 19 + 8);
    for (let j = 0; j < H; j++) {
      const el = ((j + 0.5) / H - 0.5) * Math.PI;
      const dx = Math.cos(el) * rx, dy = Math.sin(el), dz = Math.cos(el) * rz;
      if (el < 0) {
        const far = Math.min(1, -el / 0.6);
        for (let k = 0; k < 3; k++) c[k] = ground[k] * (1.1 - 0.35 * far);
      } else {
        const t = Math.pow(1 - el / (Math.PI / 2), 3);
        const angle = Math.acos(Math.min(1, dx * key.x + dy * key.y + dz * key.z));
        const halo = night ? 0.1 * Math.exp(-angle / 0.3) + 1.1 * Math.exp(-angle / 0.045) : 0.5 * Math.exp(-angle / 0.4) + 5 * Math.exp(-angle / 0.07);
        // thin cloud on a ceiling above, fading out towards the horizon
        const px = dx / (dy + 0.25) * 1.3, pz = dz / (dy + 0.25) * 1.3;
        const cloud = Math.max(0, noise(px * 1.5, pz * 1.5) * 0.6 + noise(px * 4 + 5, pz * 4) * 0.3 + noise(px * 9, pz * 9 + 2) * 0.1 - 0.42) * (night ? 0.03 : 0.9);
        const edge = MathUtils.smoothstep(el, tree - 0.015, tree + 0.015);
        // foliage: lighter at the top and in clumps
        const leaf = 0.55 + 0.5 * Math.min(1, el / tree) * (0.5 + noise(rx * 23 + 2, rz * 23 + el * 40));
        for (let k = 0; k < 3; k++) c[k] = MathUtils.lerp(trees[k] * leaf, zenith[k] + (horizon[k] - zenith[k]) * t + glow[k] * halo + cloud, edge);
      }
      const o = (j * W + i) * 4;
      data[o] = DataUtils.toHalfFloat(c[0]); data[o + 1] = DataUtils.toHalfFloat(c[1]); data[o + 2] = DataUtils.toHalfFloat(c[2]);
      data[o + 3] = DataUtils.toHalfFloat(1);
    }
  }
  const tex = new DataTexture(data, W, H, RGBAFormat, HalfFloatType);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = LinearSRGBColorSpace;
  tex.minFilter = tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// A soft warm halo around a lit pane (a cheap stand-in for bloom): light that falls
// off with the distance from the pane's rectangle.
function haloMaterial(halfSize, opacity) {
  return new ShaderMaterial({
    uniforms: { ghHalf: { value: halfSize }, ghGlow: opacity, ghColor: { value: new Color(...LAMP) } },
    vertexShader: 'varying vec2 vAt;\nvoid main() {\n\tvAt = position.xy;\n\tgl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}',
    fragmentShader: `uniform vec2 ghHalf;\nuniform float ghGlow;\nuniform vec3 ghColor;\nvarying vec2 vAt;
void main() {
	float d = length( max( abs( vAt ) - ghHalf, 0.0 ) );
	gl_FragColor = vec4( ghColor, exp( - d * 13.0 ) * ghGlow );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    transparent: true, blending: AdditiveBlending, depthWrite: false,
  });
}

// white where the finish colour goes, flat grey where its relief goes
function blankFinish() {
  const c = document.createElement('canvas');
  c.width = 2; c.height = 4;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 2, 2);
  g.fillStyle = '#808080'; g.fillRect(0, 2, 2, 2);
  const tex = new CanvasTexture(c);
  tex.flipY = false;
  tex.colorSpace = SRGBColorSpace;
  // no smoothing: it would mix the grey into the colour, as dark bands on the boards
  tex.minFilter = tex.magFilter = NearestFilter;
  tex.generateMipmaps = false;
  return tex;
}

// Weak GPUs and small machines get the cheaper tier from the start.
function guessTier(renderer) {
  const gl = renderer.getContext();
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  const weak = /swiftshader|llvmpipe|software|mali-4|mali-t|adreno \(tm\) [2-5]\d\d|powervr|videocore/i.test(gpu);
  const saving = navigator.connection && navigator.connection.saveData;
  return weak || saving || (navigator.hardwareConcurrency || 4) <= 2 || (navigator.deviceMemory || 4) <= 2 ? 'low' : 'high';
}

// Where the camera can go besides the orbit around the house. Close to the door and to the
// punto luce it orbits that instead, within `swing` degrees to each side (metres, house
// coordinates; prep-model.mjs drops what no camera on these orbits can see). `inside` it stands
// in the room (`eye` in the model's extras) and looks around.
const PLACES = {
  door: { target: [0.34, 1.02, 0.9], azimuth: -16, elevation: 5, distance: 4.5, near: 3.4, far: 6, swing: 55 },
  window: { target: [-0.678, 1.22, 0.9], azimuth: 18, elevation: 3, distance: 3.7, near: 3.2, far: 6, swing: 55 },
  gate: { target: [0.3, 1.35, -0.3], azimuth: 3, elevation: 3, distance: 3.3 }, // in front of the door, on the way in and out
};
const FOV = 30;
const INSIDE = { fov: 74, look: [-0.12, -0.03, 1], arm: 0.05, exposure: [3.6, 1.25] }; // exposure: day, night
const EXPOSURE = 1.1;
const DOOR_MS = 1100;
// The handle goes down, the door follows it, and the handle comes back up while the door swings.
const HANDLE = { angle: MathUtils.degToRad(35), down: 300, lead: 250, rest: [500, 950] };
// The entrance (`enter`): the camera ends in front of the back wall, `end` metres from `aim`, a
// point on it straight through the door. `fov` is what it sees by then, `exposure` how bright;
// on a tall screen it sees at least `across` degrees from side to side, or it would have nothing
// but wall before it well ahead of the threshold.
// `startFov` is what it sees at first, when it does not start from the picture on the page.
const WALK = { aim: [0.34, 1.4, -0.93], end: 1.05, elevation: 2.5, fov: 62, across: 46, exposure: 1.9, startFov: 46 };
// A full screen has many more pixels than the box on the page: at most this many are drawn, on a
// touch device and elsewhere. (In 0.7 million the Redmi Note 10 Pro keeps 60 frames a second.)
const WALK_PIXELS = [0.7e6, 2.6e6];

const smooth = (a, b, x) => MathUtils.smoothstep(x, a, b);
const glide = (a, b, x) => MathUtils.smootherstep(x, a, b); // no jolt at either end
// how far something has come that gathers speed for the first half of its way and then keeps it
const depart = (u) => (u < 0.5 ? 8 * u * u * u * (0.5 - u / 2) : u - 0.25) / 0.75;
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Mount the viewer in `host` (an empty element). Resolves once the model is
 * on screen. `options.colors` = { structure, panel, panelTexture } (CSS colours,
 * and the URL of a finish texture). `options.turntable` starts a slow rotation
 * that stops at the first touch. `options.onRender(points)` receives the screen
 * position of each anchor ({ id, x, y, visible }, in CSS pixels of the canvas)
 * after every frame. `options.night` starts in the night state, `options.base`
 * false without the paved base, `options.tier` ('high' or 'low') overrides the
 * automatic choice. `options.onChange({ place, door })` is called when the camera
 * sets off for another place or the door starts to move. `options.ahead`: the way out of the
 * house follows at once, so its light and its shaders are got ready together with the rest.
 */
export async function mount(host, { modelUrl, colors, label, turntable = false, onRender = null, night = false, base = true, tier = '', onChange = null, ahead = false }) {
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.toneMapping = NeutralToneMapping; // keeps the finishes' colours close to the brochure's
  renderer.toneMappingExposure = EXPOSURE;
  renderer.outputColorSpace = SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  canvas.style.touchAction = 'none';

  let quality = tier || guessTier(renderer);
  let pixelRatio = Math.min(window.devicePixelRatio || 1, quality === 'high' ? 2 : 1.5);
  renderer.setPixelRatio(pixelRatio);

  const scene = new Scene();
  const loading = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(modelUrl);

  // the sky is made while the model is on its way
  const keyDirection = new Vector3().fromArray(KEY_LIGHT).normalize();
  const shared = {
    ghNight: { value: 0 },
    ghEnvNight: { value: null },
    ghEnvLevel: { value: new Vector2(DAY.env, NIGHT.env) },
    ghLamp: { value: new Color(0, 0, 0) },
    ghBounce: { value: new Color(0, 0, 0) },
    ghLightShut: { value: null },
    ghLightOpen: { value: null },
    ghOpen: { value: 0 },
    ghDark: { value: 0 }, // ghNight, under a name that does not clash with the reflections' uniform
  };
  // The night sky waits until it is needed, or until there is nothing better to do: the first
  // picture does not wait for it.
  const skies = {}; // day, night: the environment map
  function buildSky(name) {
    if (skies[name]) return;
    const pmrem = new PMREMGenerator(renderer);
    const sky = skyTexture(keyDirection, name === 'night', quality === 'high' ? 256 : 128);
    skies[name] = pmrem.fromEquirectangular(sky);
    sky.dispose();
    pmrem.dispose();
    if (name === 'night') shared.ghEnvNight.value = skies.night.texture; else scene.environment = skies.day.texture;
  }
  buildSky('day');

  const gltf = await loading;
  const model = gltf.scene;
  const baked = model.userData;
  const size = new Vector3().fromArray(baked.bounds.max).sub(new Vector3().fromArray(baked.bounds.min));
  const center = new Vector3().fromArray(baked.bounds.max).add(new Vector3().fromArray(baked.bounds.min)).multiplyScalar(0.5);
  model.position.set(-center.x, -baked.bounds.min[1], -center.z); // stand on the ground, centred
  scene.add(model);

  // ---- light
  if (keyDirection.distanceTo(new Vector3().fromArray(baked.keyLight)) > 1e-3) console.warn('KEY_LIGHT is not the light the model was baked with');
  const key = new DirectionalLight(0xffffff, 1);
  key.position.copy(keyDirection).multiplyScalar(9).add(new Vector3(0, 1.2, 0));
  key.target.position.set(0, 1.2, 0);
  scene.add(key, key.target);

  // the light atlas came with the model; the one for the open door is fetched when it opens
  const lightTexture = (tex) => {
    tex.flipY = false;
    tex.colorSpace = NoColorSpace;
    tex.format = RedFormat;
    tex.generateMipmaps = false;
    tex.minFilter = tex.magFilter = LinearFilter;
    tex.needsUpdate = true;
    return tex;
  };
  const lightShut = lightTexture(await gltf.parser.getDependency('texture', 0));

  shared.ghLightShut.value = shared.ghLightOpen.value = lightShut;

  // ---- materials
  const blank = blankFinish();
  const panelUniforms = {
    ghTexA: { value: blank }, ghTexB: { value: blank },
    ghColA: { value: new Color(1, 1, 1) }, ghColB: { value: new Color(1, 1, 1) },
    ghFinA: { value: new Vector4(0, 0, 0.5, 0) }, ghFinB: { value: new Vector4(0, 0, 0.5, 0) },
    ghSweep: { value: -1 }, ghPiano: { value: 0 },
  };
  const baseUniforms = {
    ghBase: { value: new Vector4(baked.base.x[0], baked.base.z[0], baked.base.x[1], baked.base.z[1]) },
    ghSlab: { value: new Vector2(...baked.base.slab) },
    ghOrigin: { value: new Vector2(model.position.x, model.position.z) },
  };
  function bake(material, panel) {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shared, panel ? panelUniforms : { ...baseUniforms, ghStone: { value: material.name === 'base' ? 1 : 0 } });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', panel ? PANEL_VERTEX : BASE_VERTEX)
        .replace('#include <project_vertex>', BAKE_PROJECT)
        .replace('#include <morphnormal_vertex>', panel ? PIANO_NORMAL : '#include <morphnormal_vertex>')
        .replace('#include <begin_vertex>', `${BAKE_BEGIN}${panel ? `
	vCad = cad;
	vCadN = normal;
	vGhT = normalMatrix * ( abs( normal.x ) > abs( normal.z ) ? vec3( 0.0, 0.0, 1.0 ) : vec3( 1.0, 0.0, 0.0 ) );
	vGhB = normalMatrix * vec3( 0.0, 1.0, 0.0 );` : '\n\tvGhAt = ( modelMatrix * vec4( position, 1.0 ) ).xz - ghOrigin;'}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', panel ? PANEL_FRAGMENT : BASE_FRAGMENT)
        .replace('#include <emissivemap_fragment>', BAKE_EMIT)
        .replace('#include <aomap_fragment>', BAKE_LIGHT);
      if (!panel) shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', BASE_MAP);
      else {
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <map_fragment>', PANEL_MAP)
          .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = ghFin.z;')
          .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = ghFin.w;')
          .replace('#include <normal_fragment_maps>', '\tnormal = normalize( normal - ( vGhT * ghSlope.x + vGhB * ghSlope.y ) * step( 0.9, max( ghAn.x, ghAn.z ) ) );');
      }
    };
    material.customProgramCacheKey = () => (panel ? 'gh-panel' : 'gh-bake') + quality + near;
  }

  // Glass: what it reflects grows towards grazing angles (Fresnel); the rest of the
  // light comes from behind it, a little dimmed, or almost all dimmed by the dark
  // green edge of the unit. Written as premultiplied colour so the reflection stays
  // at full strength where the pane is clear.
  const glass = new MeshPhysicalMaterial({
    name: 'glass', color: 0x1a201e, roughness: 0.03, metalness: 0, ior: 2.3, envMapIntensity: 2.2, transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
  });
  glass.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 _bake;\nvarying float vEdge;').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvEdge = _bake.b;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vEdge;')
      .replace('#include <opaque_fragment>', `
	float ghFresnel = 0.155 + 0.845 * pow( 1.0 - saturate( dot( normal, normalize( vViewPosition ) ) ), 5.0 );
	float ghBody = mix( mix( 0.58, 0.25, ghNight ), 0.92, vEdge ); // by day the inside is dark to an eye used to the sun
	gl_FragColor = vec4( totalSpecular + totalDiffuse * ghBody, 1.0 - ( 1.0 - ghFresnel ) * ( 1.0 - ghBody ) );`);
  };

  // Ground: only what the house does to it. By day a contact and a cast shadow on
  // whatever the page shows; by night a patch of moonlit paving with the pool of
  // light in front of the door.
  const ground = new ShaderMaterial({
    uniforms: { ...shared, ghFloor: { value: new Color(0.03, 0.04, 0.058) }, ghShade: { value: 0.62 } },
    vertexShader: `#define GH_WITHIN
attribute vec2 _light;
varying vec2 vLight;
varying vec2 vAt;
void main() {
	vLight = _light;
	vec4 at = modelMatrix * vec4( position, 1.0 );
	vAt = at.xz;
	gl_Position = projectionMatrix * viewMatrix * at;
}`,
    fragmentShader: `#define GH_WITHIN
uniform vec3 ghLamp;
uniform float ghNight;
uniform vec3 ghFloor;
uniform float ghShade;
varying vec2 vAt;
${LIGHT_READ}
void main() {
	vec4 light = ghAtlas();
	// from the walls outwards, further in front, where the lamp's light falls; no edge on any page
	vec2 away = max( abs( vAt ) - vec2( 1.3, 0.9 ), 0.0 ) * vec2( 1.0, vAt.y > 0.0 ? 0.62 : 1.0 );
	float fade = 1.0 - smoothstep( 0.0, 2.75, length( away ) );
	fade *= mix( 1.0, fade, ghNight );
	float open = light.x * light.x * ( 0.4 + 0.6 * light.w );
	vec3 paving = ghFloor * open + ghLamp * light.y * light.y * 0.36;
	gl_FragColor = vec4( paving * ghNight, mix( ( 1.0 - open ) * ghShade, 0.94, ghNight ) ) * fade;
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
    transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
  });

  const materials = {};
  const meshes = [];
  const panels = [];
  const openParts = []; // what only shows with the door open: hidden while it is shut
  const paving = { on: [], off: [] }; // what shows with the paved base, and without it
  const dequantize = new Vector3();
  model.traverse((o) => {
    if (!o.isMesh) return;
    meshes.push(o);
    if (o.name.startsWith('open-')) { o.visible = false; openParts.push(o); }
    const group = o.material.name;
    if (o.name.startsWith('base')) paving.on.push(o);
    if (o.name === 'ground') paving.off.push(o);
    if (group === 'base') {
      bake(materials.base = o.material, false);
      o.material.color.setRGB(0.47, 0.435, 0.37); // light travertine, as in sally-terrazza
    } else if (group === 'ground') {
      o.material.dispose();
      o.material = ground;
      o.renderOrder = -1;
    } else if (group === 'glass') {
      o.material.dispose();
      o.material = glass;
      o.renderOrder = 2;
    } else if (!materials[group]) bake(materials[group] = o.material, group === 'panel');
    // what the walls hide from most sides comes after them, so it costs nothing where it is hidden
    if (group === 'panel-inner' || group === 'base') o.renderOrder = 1;
    if (group === 'panel') {
      // the boards' texture coordinates come from where a point is on the house (metres)
      const position = o.geometry.attributes.position;
      const cad = new Float32Array(position.count * 3);
      o.updateMatrix();
      for (let i = 0; i < position.count; i++) dequantize.fromBufferAttribute(position, i).applyMatrix4(o.matrix).toArray(cad, i * 3);
      o.geometry.setAttribute('cad', new BufferAttribute(cad, 3));
      panels.push(o);
    }
  });
  materials.glass = glass;
  if (materials.structure) { materials.structure.roughness = 0.48; materials.structure.metalness = 0; } // powder coating

  // warm halos in front of the lit panes
  const halos = [];
  const glow = { value: 0 };
  {
    const door = model.getObjectByName('door');
    for (const pane of baked.panes) {
      const w = pane.max[0] - pane.min[0], h = pane.max[1] - pane.min[1];
      const mesh = new Mesh(new PlaneGeometry(w + 0.7, h + 0.7), haloMaterial(new Vector2(w / 2, h / 2), glow));
      mesh.position.set((pane.min[0] + pane.max[0]) / 2, (pane.min[1] + pane.max[1]) / 2, pane.max[2] + 0.02);
      mesh.renderOrder = 3;
      (pane.door && door ? door : model).add(mesh);
      halos.push(mesh);
    }
  }

  const anchors = Object.entries(ANCHORS).map(([id, a]) => ({
    id,
    at: new Vector3(...a.at).add(model.position),
    normal: new Vector3(...a.normal),
  }));
  const projected = new Vector3();
  const toCamera = new Vector3();
  function reportAnchors() {
    if (!onRender) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    onRender(anchors.map((a) => {
      projected.copy(a.at).project(camera);
      toCamera.copy(camera.position).sub(a.at).normalize();
      return {
        id: a.id,
        x: (projected.x + 1) / 2 * w,
        y: (1 - projected.y) / 2 * h,
        visible: place === 'home' && !way.length && !shot && toCamera.dot(a.normal) > 0.25,
      };
    }));
  }

  const camera = new PerspectiveCamera(FOV, 1, 0.05, 60);
  const target = new Vector3(0, size.y * 0.45, 0);
  const startDistance = size.length() * 2.05;
  const startElevation = Math.min(START_ELEVATION, Math.asin((size.y * 0.97 - target.y) / startDistance));
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = size.length() * 0.9;
  controls.maxDistance = size.length() * 3;
  controls.maxPolarAngle = MathUtils.degToRad(88); // never below the ground
  // Never above the roof: the camera stays under the roof plane at every zoom
  // (so the roof itself is never visible). Horizontal rotation stays free.
  // prep-model.mjs relies on these limits (VIEWS) to drop what no camera sees.
  let place = 'home';
  function limitElevation() {
    if (place === 'inside') return;
    const dist = camera.position.distanceTo(controls.target);
    controls.minPolarAngle = Math.acos(Math.min(1, (size.y * 0.97 - controls.target.y) / dist));
  }
  controls.autoRotateSpeed = 0.55;
  const setTurntable = (on) => { controls.autoRotate = on && !reduceMotion.matches; };
  setTurntable(turntable);
  controls.addEventListener('start', () => setTurntable(false));

  function placeCamera(azimuth, elevation, distance, around = controls.target) {
    camera.position.set(
      around.x + distance * Math.cos(elevation) * Math.sin(azimuth),
      around.y + distance * Math.sin(elevation),
      around.z + distance * Math.cos(elevation) * Math.cos(azimuth),
    );
    camera.lookAt(around);
  }
  function settle() {
    limitElevation();
    controls.update();
  }
  placeCamera(START_AZIMUTH, startElevation, startDistance);
  settle();

  let dirty = true;
  const requestRender = () => { dirty = true; };
  controls.addEventListener('change', requestRender);

  const touch = window.matchMedia('(pointer: coarse)').matches;
  let drawn = ''; // the size of the canvas; setting it clears the picture, even to the same size
  function resize() {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    const ratio = shot ? Math.min(pixelRatio, Math.sqrt(WALK_PIXELS[touch ? 0 : 1] / (w * h))) : pixelRatio;
    if (drawn === `${w} ${h} ${ratio}`) return;
    drawn = `${w} ${h} ${ratio}`;
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h, false);
    if (shot) { shot.show(); return; }
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(host);

  // ---- tiers
  let near = false; // see INSIDE_ONLY
  function setNear(on) {
    if (near === on || quality !== 'high') return;
    near = on;
    applyTier();
  }
  function applyTier() {
    const high = quality === 'high';
    for (const [name, m] of Object.entries(materials)) {
      if (m === glass) continue;
      m.defines = { ...(high ? {} : { GH_FLAT: '' }), ...(near ? { GH_NEAR: '' } : {}), ...(name === 'panel' ? { GH_PANEL: '' } : {}) };
      m.needsUpdate = true;
    }
    for (const h of halos) h.visible = high;
    requestRender();
  }
  applyTier();
  // Frames that take too long while the model moves: first a lower resolution,
  // then the cheaper tier. Never back up, so the picture does not flicker.
  let slow = 0;
  let lastFrame = 0;
  function watchFrame(now, moving) {
    const took = now - lastFrame;
    lastFrame = now;
    if (!moving || took > 400) { slow = Math.max(0, slow - 1); return; }
    slow = took > 34 ? slow + 1 : Math.max(0, slow - 1);
    if (slow < 24 || tier) return;
    slow = 0;
    if (pixelRatio > 1) {
      pixelRatio = Math.max(1, pixelRatio - 0.5);
      resize();
    } else if (quality === 'high') {
      quality = 'low';
      applyTier();
    }
  }

  // ---- day and night
  let nightNow = night ? 1 : 0; // what is shown, 0..1
  let nightGoal = nightNow;
  let nightFrom = nightNow;
  let nightStart = 0;
  const keyColor = new Color();
  // Inside, the eye gets used to the dimmer light, and there is a garden behind the glass:
  // the sky, out of focus, on a sphere of its own.
  let indoors = 0; // 0 outside, 1 in the room
  let backdrop = null;
  function adapt() {
    renderer.toneMappingExposure = MathUtils.lerp(EXPOSURE, MathUtils.lerp(...INSIDE.exposure, nightNow), indoors);
    if (indoors && !backdrop) {
      const maps = [skyTexture(keyDirection, false), skyTexture(keyDirection, true)];
      backdrop = new Mesh(new SphereGeometry(30, 32, 16), new ShaderMaterial({
        uniforms: { ghDay: { value: maps[0] }, ghDark: { value: maps[1] }, ghNight: shared.ghNight, ghShow: { value: 0 } },
        vertexShader: 'varying vec3 vAt;\nvoid main() {\n\tvAt = position;\n\tgl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );\n}',
        fragmentShader: `uniform sampler2D ghDay;
uniform sampler2D ghDark;
uniform float ghNight;
uniform float ghShow;
varying vec3 vAt;
void main() {
	vec3 to = normalize( vAt );
	vec2 at = vec2( atan( to.z, to.x ) * 0.15915494 + 0.5, asin( to.y ) * 0.31830989 + 0.5 );
	gl_FragColor = vec4( min( mix( textureLod( ghDay, at, 0.0 ).rgb * 0.6, textureLod( ghDark, at, 0.0 ).rgb * 2.0, ghNight ), 4.0 ), ghShow );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}`,
        side: BackSide, transparent: true, depthWrite: false,
      }));
      backdrop.renderOrder = -5;
      backdrop.maps = maps;
      scene.add(backdrop);
    }
    if (backdrop) { backdrop.visible = indoors > 0; backdrop.material.uniforms.ghShow.value = indoors; }
    // a floor to stand on, whatever the switch says
    showBase();
  }
  function showNight(n) {
    if (n > 0) buildSky('night');
    nightNow = n;
    shared.ghNight.value = shared.ghDark.value = n;
    keyColor.setRGB(...DAY.key).lerp(new Color(...NIGHT.key), n);
    key.color.copy(keyColor);
    key.intensity = MathUtils.lerp(DAY.power, NIGHT.power, n);
    shared.ghBounce.value.setRGB(...BOUNCE).multiply(keyColor).multiplyScalar(key.intensity * baked.sunMax);
    // the lamp comes on once it is getting dark
    const lamp = MathUtils.smoothstep(n, 0.3, 0.85);
    shared.ghLamp.value.setRGB(...LAMP).multiplyScalar(LAMP_POWER * baked.lampMax * lamp);
    glow.value = 0.2 * lamp;
    adapt();
    requestRender();
  }
  function setNight(on, { instant = false } = {}) {
    nightGoal = on ? 1 : 0;
    if (instant) { showNight(nightGoal); return; }
    nightFrom = nightNow;
    nightStart = performance.now();
  }

  // ---- the paved base (a model without one keeps its plain ground)
  let paved = base && paving.on.length > 0;
  function showBase() {
    const on = paved || (indoors > 0 && paving.on.length > 0);
    for (const m of paving.on) m.visible = on;
    for (const m of paving.off) m.visible = !on;
  }
  function setBase(on) {
    paved = on && paving.on.length > 0;
    showBase();
    requestRender();
  }

  // ---- the door
  const doorNode = model.getObjectByName('door');
  let doorNow = 0; // 0 shut, 1 open
  let doorGoal = 0;
  let doorFrom = 0;
  let doorStart = 0;
  let openLight = null;
  const handleNode = baked.handle ? model.getObjectByName('handle') : null; // the two levers
  let handleStart = 0; // 0: at rest
  function showHandle(amount) {
    if (!handleNode) return;
    const angle = -amount * HANDLE.angle, cos = Math.cos(angle), sin = Math.sin(angle);
    const [x, y] = baked.handle;
    handleNode.rotation.z = angle;
    handleNode.position.set(x - (x * cos - y * sin), y - (x * sin + y * cos), 0);
    requestRender();
  }
  const handleAt = (ms) => smooth(0, HANDLE.down, ms) * (1 - smooth(...HANDLE.rest, ms));
  function loadOpenLight() {
    openLight = openLight || new TextureLoader().loadAsync(new URL(baked.openLight, new URL(modelUrl, document.baseURI)).href)
      .then((tex) => { shared.ghLightOpen.value = lightTexture(tex); }, () => { openLight = null; });
    return openLight || Promise.resolve();
  }
  function showDoor(amount) {
    doorNow = amount;
    const angle = amount * baked.doorOpen, cos = Math.cos(angle), sin = Math.sin(angle);
    const [x, , z] = baked.hinge;
    doorNode.rotation.y = angle;
    doorNode.position.set(x - (x * cos + z * sin), 0, z - (-x * sin + z * cos)); // turn about the hinge
    for (const part of openParts) part.visible = amount > 0;
    shared.ghOpen.value = amount;
    requestRender();
  }
  function setDoor(open) {
    const goal = open ? 1 : 0;
    if (goal === doorGoal) return;
    doorGoal = goal;
    // the light of the open door comes first; without it the door still opens, in the light it had
    loadOpenLight().then(() => {
      const byHandle = doorGoal === 1 && doorNow === 0 && handleNode && !reduceMotion.matches;
      doorFrom = doorNow;
      doorStart = performance.now() + (byHandle ? HANDLE.lead : 0);
      if (byHandle) handleStart = performance.now();
    });
    doorStart = Infinity;
    tell();
  }

  // ---- places
  const tell = () => { if (onChange) onChange({ place, door: doorGoal === 1 }); };
  const inModel = (p) => new Vector3().fromArray(p).add(model.position);
  const eye = baked.eye ? inModel(baked.eye) : null;
  const look = new Vector3().fromArray(INSIDE.look).normalize();
  // a leg of the way: { ms, step(t) }; the camera takes them one after the other
  let way = [];
  let legStart = 0;
  function orbitOf(position, around) {
    const d = position.clone().sub(around), r = d.length();
    return { azimuth: Math.atan2(d.x, d.z), elevation: Math.asin(d.y / r), distance: r };
  }
  function around(to, ms) { // turn about a moving centre, never through the house
    let from, centre;
    return { ms, step(t) {
      if (!from) {
        centre = aim.clone();
        from = orbitOf(camera.position, centre);
        const turn = to.azimuth - from.azimuth;
        to = { ...to, azimuth: from.azimuth + Math.atan2(Math.sin(turn), Math.cos(turn)) };
      }
      aim.lerpVectors(centre, to.target, t);
      placeCamera(MathUtils.lerp(from.azimuth, to.azimuth, t), MathUtils.lerp(from.elevation, to.elevation, t), MathUtils.lerp(from.distance, to.distance, t), aim);
    } };
  }
  function straight(position, target, ms, inside) { // through the door
    let from, look0, was;
    return { ms, step(t) {
      if (!from) { from = camera.position.clone(); look0 = aim.clone(); was = indoors; }
      camera.position.lerpVectors(from, position, t);
      aim.lerpVectors(look0, target, t);
      camera.lookAt(aim);
      indoors = MathUtils.lerp(was, inside, t);
      camera.fov = MathUtils.lerp(FOV, INSIDE.fov, indoors);
      camera.updateProjectionMatrix();
      adapt();
    } };
  }
  function turn(direction, ms) { // on the spot
    let from, by;
    return { ms, step(t) {
      if (!from) {
        from = aim.clone().sub(camera.position).normalize();
        by = Math.atan2(direction.x, direction.z) - Math.atan2(from.x, from.z);
        by = Math.atan2(Math.sin(by), Math.cos(by));
      }
      const a = Math.atan2(from.x, from.z) + by * t, y = MathUtils.lerp(from.y, direction.y, t), flat = Math.sqrt(1 - y * y);
      aim.set(Math.sin(a) * flat, y, Math.cos(a) * flat).add(camera.position);
      camera.lookAt(aim);
    } };
  }
  const aim = target.clone(); // what the camera looks at on its way
  const orbitAt = (p) => ({ target: inModel(p.target), azimuth: MathUtils.degToRad(p.azimuth), elevation: MathUtils.degToRad(p.elevation), distance: p.distance });
  const HOME = { target, azimuth: START_AZIMUTH, elevation: startElevation, distance: startDistance };
  function goTo(name) {
    if (name === 'inside' && !eye) return;
    if (name === place && name !== 'home') return;
    setTurntable(false);
    spin = null;
    if (place === 'inside' && !way.length) aim.copy(controls.target).sub(camera.position).normalize().add(camera.position);
    else if (!way.length) aim.copy(controls.target);
    const wasInside = indoors > 0;
    const gate = orbitAt(PLACES.gate);
    place = name;
    controls.enabled = false;
    way = [];
    if (name === 'inside') {
      setDoor(true);
      if (!wasInside) way.push(around(gate, 1200));
      way.push(straight(eye, new Vector3(eye.x, eye.y - 0.1, eye.z - 1), wasInside ? 600 : 1500, 1), turn(look, 1400));
    } else {
      if (wasInside) {
        const at = new Vector3().setFromSphericalCoords(gate.distance, Math.PI / 2 - gate.elevation, gate.azimuth).add(gate.target);
        const out = at.clone().sub(eye).normalize();
        way.push(turn(out, 700), straight(at, at.clone().add(out), 1300, 0), turn(out.clone().negate(), 900));
      }
      way.push(around(name === 'home' ? HOME : orbitAt(PLACES[name]), 1200));
    }
    legStart = performance.now();
    if (reduceMotion.matches) { for (const leg of way) leg.step(1); settleAt(); }
    requestRender();
    tell();
  }
  function settleAt() {
    way = [];
    const p = PLACES[place], inside = place === 'inside';
    controls.minPolarAngle = inside ? MathUtils.degToRad(50) : 0;
    controls.maxPolarAngle = MathUtils.degToRad(inside ? 125 : 88); // outside never below the ground
    controls.rotateSpeed = inside ? -0.4 : 1; // inside the picture follows the finger, not the camera
    controls.enableZoom = !inside;
    controls.minAzimuthAngle = p ? -MathUtils.degToRad(p.swing) : -Infinity;
    controls.maxAzimuthAngle = p ? MathUtils.degToRad(p.swing) : Infinity;
    controls.minDistance = inside ? INSIDE.arm : p ? p.near : size.length() * 0.9;
    controls.maxDistance = inside ? INSIDE.arm : p ? p.far : size.length() * 3;
    if (inside) controls.target.copy(aim).sub(camera.position).normalize().multiplyScalar(INSIDE.arm).add(camera.position);
    else controls.target.copy(aim);
    controls.enabled = true;
    settle();
  }
  // ---- the entrance: from the page into the house, and out of the light on the next page
  // One clock and overlapping curves, so the camera never stops on its way. While it runs the
  // canvas fills the screen; the lens is given as a focal length in CSS pixels and a shift of the
  // picture, so that the first (or last) frame is exactly the picture in its box on the page.
  let shot = null; // { show(), step(now), hasten() }
  const focalOf = (height, fov = FOV) => height / 2 / Math.tan(MathUtils.degToRad(fov) / 2);
  const shiftOf = (box) => [box.left + box.width / 2 - host.clientWidth / 2, box.top + box.height / 2 - host.clientHeight / 2];
  function draw() { renderer.render(scene, camera); reportAnchors(); dirty = false; }
  function pose({ centre, azimuth, elevation, distance, focal, shift }) {
    const w = host.clientWidth, h = host.clientHeight;
    placeCamera(azimuth, elevation, distance, centre);
    camera.fov = MathUtils.radToDeg(2 * Math.atan(h / 2 / focal));
    camera.setViewOffset(w, h, -shift[0], -shift[1], w, h);
  }
  // `film(t, slow)` shows the shot at t (ms); `slow` once the device turns out too weak for it;
  // `end()` is when it is over
  function roll(film, end, onEnd) {
    let t = 0, last = performance.now(), frames = 0, slowly = false, rate = 1;
    const began = last;
    way = [];
    spin = null;
    setTurntable(false);
    controls.enabled = false;
    shot = {
      show() { film(t); draw(); },
      hasten() { rate = 4; }, // for who does not want to wait
      step(now) {
        // a frame that comes late slows the shot down instead of making it jump; where they all
        // come late there is nothing to spoil, and the end is what counts
        t = Math.min(end(), t + MathUtils.clamp(now - last, 0, slowly ? 250 : 50) * rate);
        last = now;
        if (!slowly && ++frames > 3 && now - began > 700) slowly = (now - began) / frames > 45;
        film(t, slowly);
        draw();
        if (t >= end()) { shot.step = () => {}; onEnd(); }
      },
    };
    drawn = '';
    resize();
  }
  // A copy of the picture as it is, to stand in for the canvas where it was
  function still() {
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    draw(); // (the browser may have cleared it since)
    copy.getContext('2d').drawImage(canvas, 0, 0);
    return copy;
  }
  // Load and upload what the walk needs, so nothing has to be while it runs.
  function prepare() {
    return loadOpenLight().then(() => {
      if (shot || doorNow || !canvas.isConnected) return;
      buildSky('night');
      renderer.initTexture(shared.ghLightOpen.value);
      if (ahead) return; // the first frames of the way out are under the light: they can do the rest
      for (const part of openParts) part.visible = true;
      renderer.render(scene, camera);
      for (const part of openParts) part.visible = false;
      setNear(true); // the shaders of the last metres, compiled ahead
      renderer.render(scene, camera);
      setNear(false);
      draw();
    });
  }
  /** The walk through the door, from the picture on the page to the lit wall that fills the screen,
      as `film(t)` for t from 0 to `total`: either way round. `box()`: where the picture is on the page;
      without it the walk starts from the front. Night falls between the two moments of `dusk`. */
  function walkIn({ box, from, night0, dusk }) {
    const aimEnd = inModel(WALK.aim), h = () => host.clientHeight;
    if (!box) {
      // the whole front, whatever the shape of the screen
      const distance = 3.6 * focalOf(h(), WALK.startFov) / Math.min(h(), host.clientWidth) + inModel([0, 0, 0.9]).z - aimEnd.z;
      from = { centre: inModel([0, 1.3, WALK.aim[2]]), azimuth: MathUtils.degToRad(7), elevation: MathUtils.degToRad(WALK.elevation), distance };
    }
    const back = Math.abs(from.azimuth) / Math.PI; // 0 in front, 1 behind the house
    const turned = box ? 1200 + 900 * back : 1050; // ms
    const total = box ? 3200 + 800 * back : 2950;
    // the handle waits until the front has come round far enough to be seen
    let seen = box ? 500 : 450;
    while (Math.abs(from.azimuth) * (1 - glide(0, turned, seen)) > 0.85) seen += 10;
    const doorOn = seen + (handleNode ? HANDLE.lead : 0);
    const film = (t) => {
      const u = t / total;
      const turn = glide(0, turned, t), away = 1 - glide(0, 1000, t);
      const distance = from.distance * Math.pow(WALK.end / from.distance, depart(u));
      const place = box && box();
      const lens = Math.min(focalOf(h(), WALK.fov), focalOf(host.clientWidth, WALK.across));
      const focal = place ? focalOf(place.height) : focalOf(h(), WALK.startFov);
      showNight(MathUtils.lerp(night0, 1, smooth(...dusk, t)));
      setNear(touch || distance < 5); // (a phone needs the time, and its pixels are fine enough)
      showHandle(handleAt(t - seen));
      showDoor(ease(MathUtils.clamp((t - doorOn) / DOOR_MS, 0, 1)));
      pose({
        centre: aim.lerpVectors(from.centre, aimEnd, glide(0, turned * 1.25, t)),
        azimuth: from.azimuth * (1 - turn),
        elevation: MathUtils.lerp(from.elevation, MathUtils.degToRad(WALK.elevation), turn),
        distance,
        focal: focal * Math.pow(lens / focal, glide(0.15, 0.95, u)),
        shift: place ? shiftOf(place).map((x) => x * away) : [0, 0],
      });
      renderer.toneMappingExposure = MathUtils.lerp(WALK.exposure, EXPOSURE, smooth(1, 2.8, distance));
    };
    return { film, total };
  }
  /** Into the house. `box`: where the picture was on the page before the canvas took the whole
      screen, if the walk is to start from it. `onVeil(0..1)`: how much of the page's plain colour
      covers the picture. `onEnd`: it covers it all. */
  function enter({ box = null, onVeil, onEnd }) {
    if (box && nightNow < 1) buildSky('night');
    const from = { centre: controls.target.clone(), ...orbitOf(camera.position, controls.target) };
    const { film, total } = walkIn({ box: box && (() => box), from, night0: box ? nightNow : 1, dusk: [0, 900] });
    let stop = total; // the light comes earlier on a device too slow for the walk
    roll((t, slowly) => {
      // too few frames for a walk: into the light at once
      if (slowly && stop === total) stop = Math.min(total, t + 450);
      film(t);
      onVeil(smooth(stop - (stop < total ? 420 : 680), stop - 50, t));
    }, () => stop, onEnd);
  }
  /** Out again, on the next page: the same walk backwards, from the lit wall to the picture in
      `box()`, its place on the page. The door shuts behind the camera and the day breaks.
      `onVeil(veil, page)`: also how much of the page is to be seen around the house. */
  function arrive({ box, onVeil, onEnd }) {
    endSweep();
    const from = { centre: target, azimuth: START_AZIMUTH, elevation: startElevation, distance: startDistance };
    const { film, total } = walkIn({ box, from, night0: nightGoal, dusk: [500, 2000] });
    roll((t, slowly) => {
      if (slowly) shot.hasten();
      film(total - t);
      onVeil(1 - smooth(50, 680, t), smooth(total - 900, total - 100, t));
    }, () => total, () => { showNight(nightGoal); onEnd(); });
  }
  /** Back in the box, once the canvas is there again: the shut house, as it was at first. */
  function leave() {
    shot = null;
    setNear(false);
    showHandle(0);
    showDoor(0);
    doorGoal = 0;
    place = 'home';
    camera.clearViewOffset();
    camera.fov = FOV;
    aim.copy(target);
    placeCamera(START_AZIMUTH, startElevation, startDistance, target);
    settleAt();
    adapt();
    drawn = '';
    resize();
    draw();
  }

  setTimeout(() => { if (canvas.isConnected && !shot) { buildSky('night'); requestRender(); } }, 1500);
  showNight(nightNow);

  // Animated azimuth step for the rotate buttons (keyboard-friendly).
  let spin = null;
  function rotate(direction) {
    if (way.length) return;
    const step = (place === 'inside' ? -direction : direction) * MathUtils.degToRad(45);
    const from = controls.getAzimuthalAngle();
    const polar = controls.getPolarAngle();
    const dist = camera.position.distanceTo(controls.target);
    if (reduceMotion.matches) {
      placeCamera(from + step, Math.PI / 2 - polar, dist);
      settle();
      requestRender();
      return;
    }
    spin = { from, to: from + step, polar, dist, t0: performance.now() };
  }

  // ---- finishes and colours
  const loader = new TextureLoader();
  const textures = new Map(); // url -> { promise, texture, used }
  let wanted = null; // the finish asked for last
  let shown = null; // the finish on the model (ghTexA)
  let sweep = null;
  let used = 0;
  function loadTexture(url) {
    let entry = textures.get(url);
    if (!entry) {
      entry = { texture: null, used: 0 };
      entry.promise = loader.loadAsync(url).then((tex) => {
        tex.flipY = false;
        tex.colorSpace = SRGBColorSpace;
        tex.wrapS = MirroredRepeatWrapping;
        tex.wrapT = ClampToEdgeWrapping;
        tex.anisotropy = Math.min(quality === 'high' ? 8 : 2, renderer.capabilities.getMaxAnisotropy());
        entry.texture = tex;
        return tex;
      });
      textures.set(url, entry);
    }
    entry.used = ++used;
    // keep the last few finishes, free the others
    if (textures.size > 5) {
      const old = [...textures].filter(([u, e]) => e.texture && u !== url && e.texture !== panelUniforms.ghTexA.value && e.texture !== panelUniforms.ghTexB.value)
        .sort((a, b) => a[1].used - b[1].used)[0];
      if (old) { old[1].texture.dispose(); textures.delete(old[0]); }
    }
    return entry.promise;
  }
  function endSweep() {
    if (!sweep) return;
    panelUniforms.ghTexA.value = panelUniforms.ghTexB.value;
    panelUniforms.ghColA.value.copy(panelUniforms.ghColB.value);
    panelUniforms.ghFinA.value.copy(panelUniforms.ghFinB.value);
    panelUniforms.ghSweep.value = -1;
    setPiano(panelUniforms.ghFinA.value.x);
    sweep = null;
  }
  function setPiano(amount) {
    panelUniforms.ghPiano.value = amount;
    for (const p of panels) if (p.morphTargetInfluences) p.morphTargetInfluences[0] = amount;
  }
  function showFinish(finish, texture) {
    if (wanted !== finish && shown) return;
    endSweep();
    const color = texture ? new Color(1, 1, 1) : new Color(finish.color);
    const fin = finishOf(texture ? finish.url : '');
    if (!shown) {
      // the first one: no transition
      panelUniforms.ghTexA.value = texture || blank;
      panelUniforms.ghColA.value.copy(color);
      panelUniforms.ghFinA.value.fromArray(fin);
      setPiano(fin[0]);
    } else {
      panelUniforms.ghTexB.value = texture || blank;
      panelUniforms.ghColB.value.copy(color);
      panelUniforms.ghFinB.value.fromArray(fin);
      panelUniforms.ghSweep.value = 0;
      sweep = { t0: performance.now(), from: panelUniforms.ghFinA.value.x, to: fin[0] };
    }
    shown = finish;
    requestRender();
  }
  function setPanel(url, color) {
    if (wanted && wanted.url === (url || '') && wanted.color === color) return;
    const finish = wanted = { url: url || '', color };
    if (!url || !shown) showFinish(url ? { url: '', color } : finish, null); // the flat colour at once
    if (!url) return;
    wanted = finish;
    // the flat colour stands in if the texture fails
    loadTexture(url).then((tex) => showFinish(finish, tex), () => { textures.delete(url); showFinish(finish, null); });
  }
  let tint = null; // the frame's colour change
  function setStructure(color) {
    const to = new Color(color);
    const m = materials.structure;
    if (!m || m.color.equals(to)) return;
    if (!shown) { m.color.copy(to); return; }
    tint = { from: m.color.clone(), to, t0: performance.now() };
  }

  function frame(now) {
    let moving = controls.autoRotate;
    if (shot) {
      shot.step(now);
      lastFrame = now;
      return;
    }
    if (spin) {
      const t = Math.min(1, (now - spin.t0) / 450);
      const e = 1 - Math.pow(1 - t, 3);
      placeCamera(spin.from + (spin.to - spin.from) * e, Math.PI / 2 - spin.polar, spin.dist);
      settle();
      if (t === 1) spin = null;
      dirty = moving = true;
    }
    if (nightNow !== nightGoal) {
      // with reduced motion: a short cross-fade instead of the one-second change
      const t = Math.min(1, (now - nightStart) / (reduceMotion.matches ? 180 : SWITCH_MS));
      showNight(nightFrom + (nightGoal - nightFrom) * (reduceMotion.matches ? t : ease(t)));
      moving = true;
    }
    if (sweep) {
      const t = Math.min(1, (now - sweep.t0) / (reduceMotion.matches ? 160 : 650));
      panelUniforms.ghSweep.value = t;
      setPiano(sweep.from + (sweep.to - sweep.from) * t);
      if (t === 1) endSweep();
      dirty = moving = true;
    }
    if (tint) {
      const t = Math.min(1, (now - tint.t0) / (reduceMotion.matches ? 1 : 350));
      materials.structure.color.copy(tint.from).lerp(tint.to, t);
      if (t === 1) tint = null;
      dirty = moving = true;
    }
    if (handleStart) {
      const ms = now - handleStart;
      showHandle(handleAt(ms));
      if (ms > HANDLE.rest[1]) handleStart = 0;
      moving = true;
    }
    if (doorNow !== doorGoal && now >= doorStart) {
      const t = Math.min(1, (now - doorStart) / (reduceMotion.matches ? 1 : DOOR_MS));
      showDoor(doorFrom + (doorGoal - doorFrom) * ease(t));
      dirty = moving = true;
    }
    if (way.length) {
      const t = Math.min(1, (now - legStart) / way[0].ms);
      way[0].step(ease(t));
      if (t === 1) { way.shift(); legStart = now; }
      if (!way.length) settleAt();
      dirty = moving = true;
    } else limitElevation();
    if ((!way.length && controls.update()) || dirty) {
      renderer.render(scene, camera);
      reportAnchors();
      dirty = false;
      watchFrame(now, moving);
    } else lastFrame = now;
  }

  // A lost context (a phone that switched apps) comes back with empty textures:
  // three restores what it loaded, the skies are made again.
  let running = false;
  function onLost(e) { e.preventDefault(); renderer.setAnimationLoop(null); }
  function onRestored() {
    for (const name of Object.keys(skies)) { skies[name].dispose(); delete skies[name]; buildSky(name); }
    for (const m of [...Object.values(materials), ground]) m.needsUpdate = true;
    requestRender();
    if (running) renderer.setAnimationLoop(frame);
  }
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  const api = {
    canvas,
    camera,
    roofY: size.y,
    get tier() { return quality; },
    get night() { return nightGoal === 1; },
    // `panelTexture` (optional) is the URL of the finish's texture; `panel` stays
    // the flat fallback colour while it loads or if it fails.
    setColors({ structure, panel, panelTexture }) {
      if (structure) setStructure(structure);
      if (panel) setPanel(panelTexture, panel);
      requestRender();
    },
    setNight,
    get base() { return paved; },
    setBase,
    // for a caller that drives the change itself (the home page's scroll)
    setNightAmount(amount) { nightGoal = nightFrom = MathUtils.clamp(amount, 0, 1); showNight(nightGoal); },
    rotate,
    setTurntable,
    // 'home' (the orbit around the house), 'door', 'window' or 'inside'
    goTo,
    get place() { return place; },
    setDoor,
    get door() { return doorGoal === 1; },
    reset() { goTo('home'); },
    // the way into the house and out on the next page (js/signature.js)
    prepare,
    still,
    enter,
    arrive,
    hasten() { if (shot) shot.hasten(); },
    leave,
    // once the finish asked for last is on the model
    finishReady: () => (wanted && wanted.url ? loadTexture(wanted.url).then(() => {}, () => {}) : Promise.resolve()),
    start() { running = true; resize(); renderer.setAnimationLoop(frame); },
    stop() { running = false; renderer.setAnimationLoop(null); },
    info() { return { ...renderer.info.memory, programs: renderer.info.programs.length, textureCache: textures.size, tier: quality, pixelRatio }; },
    // for the tools (tools/enter_film.py)
    internals: { scene, model, controls, renderer, baked, openParts, requestRender, showDoor },
    dispose() {
      api.stop();
      ro.disconnect();
      controls.dispose();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      for (const m of meshes) m.geometry.dispose();
      if (backdrop) for (const m of backdrop.maps) m.dispose();
      for (const h of [...halos, ...(backdrop ? [backdrop] : [])]) { h.geometry.dispose(); h.material.dispose(); }
      for (const m of [...Object.values(materials), ground]) m.dispose();
      for (const e of textures.values()) if (e.texture) e.texture.dispose();
      textures.clear();
      blank.dispose();
      for (const sky of Object.values(skies)) sky.dispose();
      for (const t of new Set([shared.ghLightShut.value, shared.ghLightOpen.value])) t.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };

  api.setColors(colors);
  // all the shaders at once, so the browser can compile them side by side
  renderer.compile(scene, camera);
  if (ahead) {
    loadOpenLight();
    buildSky('night');
    setNear(true);
    renderer.compile(scene, camera);
    setNear(false);
  }
  host.appendChild(canvas);
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  api.start();
  return api;
}
