#!/usr/bin/env python3
"""L0 Mitsuba 3 reference adapter (optional, offline, CPU `scalar_rgb`).

Consumes the same `l0-evaluated-world@2` export as every other reference and
answers its admitted queries with Mitsuba's own estimators; the audit,
admission, uncertainty targets and reading contract are the shared boundary in
`l0_common.py`. Nothing here is imported by Biskiq or run by CI.

Physical equivalence with the Laboratory contract:

* geometry: the exported world-space triangles, unchanged, as one mesh in
  metres; orientation and handedness are the export's (Mitsuba is unitless);
* sources: each admitted constant sky becomes radiance of one `constant`
  emitter (the sum of the group), full sphere, so only `ground: sky` is admitted;
* hemispherical irradiance: an `irradiancemeter` on a 0.2 mm receiver square at
  the footprint point, raised 1 mm along the receiving side, `path` integrator
  with `max_depth` 1 so only rays escaping to the sky contribute (sky-direct);
  occluders are black;
* outgoing radiance: a `radiancemeter` 1 cm above the point looking at it along
  the reversed side, every surface a two-sided Lambert `diffuse` of the declared
  albedo, `max_depth` 2: one reflection of sky-direct light, no further bounce.

Writes `reference-mitsuba.json` (l0-reference-artifact@1).

    <venv>/bin/python -I l0_mitsuba.py EXPORT.json --out DIR [--rays 1024] [--max-rays 65536] [--seeds 11,23,37,51]
"""
import hashlib
import os
import struct
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from l0_common import ORIGIN_OFFSET, World, arguments, run  # noqa: E402

try:
    import drjit
    import mitsuba as mi
except ImportError as error:  # pragma: no cover - optional reference
    raise SystemExit(f'Mitsuba is not installed in this interpreter ({error}); see reference/mitsuba/README.md')

VARIANT = 'scalar_rgb'
RECEIVER_HALF = 1e-4      # metres: half-size of the irradiancemeter square
VIEW_DISTANCE = 0.01      # metres: radiancemeter standoff for outgoing radiance
FILM = {'type': 'hdrfilm', 'width': 1, 'height': 1, 'rfilter': {'type': 'box'}, 'pixel_format': 'rgb'}


def write_ply(path, tris):
    with open(path, 'wb') as f:
        f.write((f'ply\nformat binary_little_endian 1.0\nelement vertex {3 * len(tris)}\n'
                 'property float x\nproperty float y\nproperty float z\n'
                 f'element face {len(tris)}\nproperty list uchar int vertex_indices\nend_header\n').encode())
        for t in tris:
            for p in t[:3]:
                f.write(struct.pack('<3f', *p))
        for i in range(len(tris)):
            f.write(struct.pack('<B3i', 3, 3 * i, 3 * i + 1, 3 * i + 2))


def derived_seed(seed, query_id, index, rays):
    return int(hashlib.sha256(f'{seed}:{query_id}:{index}:{rays}'.encode()).hexdigest()[:8], 16)


def ground_is_sky(query, sources):
    return [f"unsupported-source: {s['id']} has a ground below the horizon; a constant emitter is a full sphere"
            for s in sources if s['ground'] != 'sky']


def main():
    args = arguments(__doc__, 'mitsuba')
    mi.set_variant(VARIANT)
    world = World(args.export)
    scratch = tempfile.mkdtemp(prefix='l0-mitsuba-')
    mesh_path = os.path.join(scratch, 'world.ply')
    write_ply(mesh_path, world.tris)

    def make_sampler(query, points, sources):
        side = tuple(query['side'])
        radiance = [sum(s['radiance'][k] for s in sources) for k in range(3)]
        outgoing = query['quantity'] == 'outgoing-radiance'
        up = [0, 0, 1] if abs(side[1]) > 0.9 else [0, 1, 0]
        cache = {}

        def scene_for(index):
            if index in cache:
                return cache[index]
            p = points[index]
            if outgoing:
                bsdf = {'type': 'twosided', 'bsdf': {'type': 'diffuse', 'reflectance': {'type': 'rgb', 'value': list(query['albedo'])}}}
                scene = mi.load_dict({
                    'type': 'scene',
                    'integrator': {'type': 'path', 'max_depth': 2},
                    'sky': {'type': 'constant', 'radiance': {'type': 'rgb', 'value': radiance}},
                    'world': {'type': 'ply', 'filename': mesh_path, 'face_normals': True, 'bsdf': bsdf},
                })
                sensor = mi.load_dict({'type': 'radiancemeter', 'film': FILM,
                                       'origin': [p[k] + VIEW_DISTANCE * side[k] for k in range(3)],
                                       'direction': [-side[k] for k in range(3)]})
            else:
                origin = [p[k] + ORIGIN_OFFSET * side[k] for k in range(3)]
                frame = mi.ScalarTransform4f().look_at(origin=origin, target=[origin[k] + side[k] for k in range(3)], up=up)
                scene = mi.load_dict({
                    'type': 'scene',
                    'integrator': {'type': 'path', 'max_depth': 1},
                    'sky': {'type': 'constant', 'radiance': {'type': 'rgb', 'value': radiance}},
                    'world': {'type': 'ply', 'filename': mesh_path, 'face_normals': True,
                              'bsdf': {'type': 'diffuse', 'reflectance': {'type': 'rgb', 'value': [0, 0, 0]}}},
                    'receiver': {'type': 'rectangle',
                                 'to_world': frame @ mi.ScalarTransform4f().scale([RECEIVER_HALF, RECEIVER_HALF, 1]),
                                 'sensor': {'type': 'irradiancemeter', 'film': FILM}},
                })
                sensor = scene.sensors()[0]
            cache[index] = (scene, sensor)
            return cache[index]

        def sample(seed, rays, index):
            scene, sensor = scene_for(index)
            image = mi.render(scene, sensor=sensor, seed=derived_seed(seed, query['id'], index, rays), spp=rays)
            values = image.array
            return [float(values[0]), float(values[1]), float(values[2])]

        return sample

    meta = {'name': f'mitsuba-{VARIANT}-path', 'version': f'mitsuba {mi.__version__}', 'deterministic': False,
            'notes': ['irradiance: irradiancemeter, path max_depth 1, black occluders',
                      'outgoing radiance: radiancemeter, two-sided Lambert of the declared albedo, path max_depth 2',
                      'independent sample stream per seed, query, point and sample count']}
    environment = {'python': sys.version.split()[0], 'mitsuba': mi.__version__, 'drjit': drjit.__version__,
                   'variant': VARIANT}
    return run(world, args, 'l0-mitsuba-reference', meta, make_sampler, extra_admission=ground_is_sky,
               environment=environment)


if __name__ == '__main__':
    sys.exit(main())
