#!/usr/bin/env node
/**
 * T2 D8c.2 — reproducible production fixture derivatives.
 *
 *   node apps/editor/assets-source/pipeline/build-fixtures.mjs <retention-root> <out-root>
 *
 * The input is the D8c.1 qualification store, not a new acquisition. This step
 * verifies the two accepted probe derivatives by exact sha256, moves each pivot
 * from the source node origin to the mount datum (the canopy top centre), then
 * runs the production normalization recipe (`normalize-asset.sh
 * fixture-ceiling`), which adds only Meshopt, embedded WebP textures and the
 * 512 texture bound. No material, light or shadow value is edited here.
 *
 * The emitted `fixtures-production.json` is the machine record the admission
 * inventory and its tests read: exact production bytes, budgets, mount datum,
 * contact and transformed emitter anchor in the production asset frame.
 *
 * Sources and probe derivatives stay in the retention store, never in git.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { getBounds } from '@gltf-transform/functions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';

const HERE = dirname(fileURLToPath(import.meta.url));
const EDITOR_ROOT = resolve(HERE, '..', '..');
const REPO_ROOT = resolve(EDITOR_ROOT, '..', '..');
const NORMALIZE = join(HERE, 'normalize-asset.sh');
const CLI = join(REPO_ROOT, 'node_modules', '.bin', 'gltf-transform');

/**
 * The two accepted fixtures, with the qualified emitter and mount facts from
 * the historical `mount-emitter.json` at commit 7bba11020
 * (https://github.com/Biskiq/spatial-sketch-editor/blob/7bba1102050df22c45d6035c0a43648a0ca6efe2/apps/editor/tests/e2e/d8c-probe/evidence/requal/mount-emitter.json)
 * and the accepted probe report. `mountSource` and `anchorSource` are in the probe derivative's
 * node frame; the production frame is that frame translated by `-mountSource`.
 */
const FIXTURES = [
  {
    id: 'fixture-hanging-industrial',
    label: 'Hanging Industrial Lamp',
    slug: 'hanging_industrial_lamp',
    variant: 'stripped',
    derivative: (root) => join(root, 'acquisition', 'hanging_industrial_lamp', 'probe-stripped.glb'),
    derivativeSha256: 'b3453f7431917e8178f02d2e0f5d939e23e255fb4d755891f77b5f9c9faef3aa',
    mount: 'ceiling',
    mountSource: [0, 0.015337205491960049, 0],
    anchorSource: [0, -1.059, 0],
    emitter: {
      light: 'point',
      color: '#ffd6a5',
      intensity: Math.PI,
      range: 6,
      castShadow: false,
    },
    verificationId: 'd8c2-hanging-industrial-production-v1',
  },
  {
    id: 'fixture-lantern-chandelier-01',
    label: 'Lantern Chandelier 01',
    slug: 'lantern_chandelier_01',
    variant: 'graph',
    derivative: (root) =>
      join(root, 'requal-serve', 'lantern_chandelier_01', 'probe-graph.glb'),
    derivativeSha256: '8dd0c521207ed253e5fa513c5100afa1f12212d33d109edead3e9aa87069e9ac',
    mount: 'ceiling',
    mountSource: [0.001171796309850642, 0.012329237947895422, 0.008521324392462535],
    anchorSource: [0.001, -0.516, -0.001],
    emitter: {
      light: 'point',
      color: '#ffd6a5',
      intensity: Math.PI / 2,
      range: 6,
      castShadow: false,
    },
    verificationId: 'd8c2-lantern-chandelier-01-production-v1',
  },
  {
    id: 'fixture-modern-ceiling-lamp-01',
    label: 'Modern Ceiling Lamp 01',
    slug: 'modern_ceiling_lamp_01',
    variant: 'trans100r9',
    derivative: (root) =>
      join(root, 'requal-serve', 'modern_ceiling_lamp_01', 'probe-trans100r9.glb'),
    derivativeSha256: '7c355e54f3d7e0319e3ec6b93490cecbc9e1fcbf3f7073ffadd34eb01b66acb0',
    mount: 'ceiling',
    mountSource: [0, 1.1726436614990234, 0],
    anchorSource: [0, 0.42, 0.002],
    emitter: {
      light: 'point',
      color: '#ffd6a5',
      intensity: Math.PI,
      range: 6,
      castShadow: false,
    },
    verificationId: 'p8-modern-ceiling-lamp-01-production-v1',
  },
];

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const meshoptIo = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function fail(message) {
  console.error(`build-fixtures: ${message}`);
  process.exit(1);
}

/** Apply a column-major 4x4 matrix to one point. */
function applyMatrix(matrix, point) {
  return [
    matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12],
    matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13],
    matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14],
  ];
}

/** Every world-space vertex of every drawn primitive in a plain GLB. */
function worldVertices(document) {
  const points = [];
  for (const node of document.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (mesh === null) continue;
    const matrix = node.getWorldMatrix();
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION');
      if (position === null) continue;
      for (let index = 0; index < position.getCount(); index += 1) {
        points.push(applyMatrix(matrix, position.getElement(index, [0, 0, 0])));
      }
    }
  }
  return points;
}

function boundsOf(points) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  return { min, max };
}

/** The mean X/Z of the vertices within 1 cm of the top, as the probe measured it. */
function topCentreOf(points, bounds) {
  const top = points.filter((point) => point[1] > bounds.max[1] - 0.01);
  if (top.length === 0) fail('a fixture has no top vertices');
  return [
    top.reduce((sum, point) => sum + point[0], 0) / top.length,
    bounds.max[1],
    top.reduce((sum, point) => sum + point[2], 0) / top.length,
  ];
}

/**
 * Move the scene so the measured canopy top centre is the origin. The mount
 * datum is the source `topCentre`; `center --pivot above` would use the X/Z
 * bounding-box centre instead, which differs by several millimetres on the
 * Lantern and would move its emitter.
 */
async function pivotToMountDatum(input, output, fixture) {
  const document = await io.read(input);
  const points = worldVertices(document);
  const bounds = boundsOf(points);
  const top = topCentreOf(points, bounds);
  const delta = [-top[0], -top[1], -top[2]];
  const roots = new Set();
  for (const scene of document.getRoot().listScenes()) {
    for (const child of scene.listChildren()) roots.add(child);
  }
  if (roots.size === 0) fail(`${fixture.id} has no scene root`);
  for (const root of roots) {
    const translation = root.getTranslation();
    root.setTranslation([
      translation[0] + delta[0],
      translation[1] + delta[1],
      translation[2] + delta[2],
    ]);
  }
  await io.write(output, document);

  const check = await io.read(output);
  const checkPoints = worldVertices(check);
  const checkBounds = boundsOf(checkPoints);
  const checkTop = topCentreOf(checkPoints, checkBounds);
  for (const axis of [0, 1, 2]) {
    const actual = axis === 1 ? checkBounds.max[1] : checkTop[axis];
    if (Math.abs(actual) > 1e-6) {
      fail(`${fixture.id}: mount datum did not land at the origin (axis ${axis}: ${actual})`);
    }
  }
  return { sourceTopCentre: top, pivotBounds: checkBounds };
}

async function measure(file, fixture) {
  const document = await meshoptIo.read(file);
  const root = document.getRoot();
  let triangles = 0;
  let materials = 0;
  const textureRows = [];
  for (const material of root.listMaterials()) materials += 1;
  for (const mesh of root.listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const indices = primitive.getIndices();
      if (indices !== null) triangles += indices.getCount() / 3;
      else triangles += (primitive.getAttribute('POSITION')?.getCount() ?? 0) / 3;
    }
  }
  for (const texture of root.listTextures()) {
    const image = texture.getImage();
    if (image === null) continue;
    const metadata = await sharp(Buffer.from(image)).metadata();
    textureRows.push({
      name: texture.getName(),
      mimeType: texture.getMimeType(),
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      bytes: image.byteLength,
    });
  }
  const points = worldVertices(document);
  const bounds = boundsOf(points);
  const mountDatum = [0, 0, 0];
  const contactMinY = bounds.min[1];
  const contactPoints =
    fixture.mount === 'wall'
      ? points.filter((point) => point[2] <= bounds.min[2] + 0.01)
      : points.filter((point) => point[1] >= bounds.max[1] - 0.01);
  if (contactPoints.length === 0) fail(`${fixture.id}: has no contact vertices within 10 mm of datum`);
  const contactBounds = boundsOf(contactPoints);
  const contactOutline =
    fixture.mount === 'wall'
      ? [
          [contactBounds.min[0], contactBounds.min[1]],
          [contactBounds.max[0], contactBounds.min[1]],
          [contactBounds.max[0], contactBounds.max[1]],
          [contactBounds.min[0], contactBounds.max[1]],
        ]
      : [
          [contactBounds.min[0], contactBounds.min[2]],
          [contactBounds.max[0], contactBounds.min[2]],
          [contactBounds.max[0], contactBounds.max[2]],
          [contactBounds.min[0], contactBounds.max[2]],
        ];
  const contact =
    fixture.mount === 'wall'
      ? {
          width: contactBounds.max[0] - contactBounds.min[0],
          depth: contactBounds.max[1] - contactBounds.min[1],
          outline: contactOutline,
        }
      : {
          width: contactBounds.max[0] - contactBounds.min[0],
          depth: contactBounds.max[2] - contactBounds.min[2],
          outline: contactOutline,
        };
  const footprint = {
    width: bounds.max[0] - bounds.min[0],
    depth: bounds.max[2] - bounds.min[2],
    outline: [
      [bounds.min[0], bounds.min[2]],
      [bounds.max[0], bounds.min[2]],
      [bounds.max[0], bounds.max[2]],
      [bounds.min[0], bounds.max[2]],
    ],
  };
  const anchor = fixture.anchorSource.map((value, axis) => value - fixture.mountSource[axis]);
  // The Lantern's named lamp primitive is the recorded emitter source. Its
  // primitive centre must agree with the transformed probe anchor within 1 mm.
  let measuredAnchor = null;
  if (fixture.slug === 'lantern_chandelier_01') {
    for (const node of root.listNodes()) {
      const mesh = node.getMesh();
      if (mesh === null) continue;
      const matrix = node.getWorldMatrix();
      for (const primitive of mesh.listPrimitives()) {
        if (primitive.getMaterial()?.getName() !== 'lantern_chandelier_01_lamp') continue;
        const position = primitive.getAttribute('POSITION');
        if (position === null) continue;
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let index = 0; index < position.getCount(); index += 1) {
          const point = applyMatrix(matrix, position.getElement(index, [0, 0, 0]));
          for (let axis = 0; axis < 3; axis += 1) {
            min[axis] = Math.min(min[axis], point[axis]);
            max[axis] = Math.max(max[axis], point[axis]);
          }
        }
        measuredAnchor = min.map((value, axis) => (value + max[axis]) / 2);
      }
    }
    if (measuredAnchor === null) fail('Lantern has no named lamp primitive to verify the anchor');
    const error = Math.hypot(
      measuredAnchor[0] - anchor[0],
      measuredAnchor[1] - anchor[1],
      measuredAnchor[2] - anchor[2],
    );
    if (error > 1e-3) {
      fail(`Lantern emitter anchor moved ${error} m from the recorded anchor`);
    }
  }
  return {
    id: fixture.id,
    label: fixture.label,
    mount: fixture.mount,
    verificationId: fixture.verificationId,
    productionFile: `/models/fixtures/${fixture.id}.glb`,
    sha256: sha256(file),
    byteSize: statSync(file).size,
    triangles,
    materials,
    textures: textureRows,
    bounds,
    mountDatum,
    contactMinY,
    contact,
    footprint,
    emitterAnchor: anchor,
    measuredEmitterAnchor: measuredAnchor,
    beamAxis: null,
    emitter: fixture.emitter,
    qualifiedDerivative: {
      variant: fixture.variant,
      sha256: fixture.derivativeSha256,
    },
  };
}

function runNormalize(input, output, fixture) {
  execFileSync('sh', [NORMALIZE, input, 'fixture-ceiling', '1', output], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    timeout: 300000,
  });
  const model = join(output, 'model.glb');
  if (!existsSync(model)) fail(`${fixture.id}: normalize-asset.sh produced no model.glb`);
  return model;
}

const [rootArgument, outArgument] = process.argv.slice(2);
if (!rootArgument || !outArgument) {
  fail('usage: node build-fixtures.mjs <retention-root> <out-root>');
}
const retention = resolve(rootArgument);
const outRoot = resolve(outArgument);
mkdirSync(outRoot, { recursive: true });

const records = [];
for (const fixture of FIXTURES) {
  const derivative = fixture.derivative(retention);
  if (!existsSync(derivative)) fail(`${fixture.id}: missing qualified derivative ${derivative}`);
  const actual = sha256(derivative);
  if (actual !== fixture.derivativeSha256) {
    fail(
      `${fixture.id}: qualified derivative ${actual} does not match the accepted ${fixture.derivativeSha256}; stop for owner review`,
    );
  }
  const work = join(outRoot, fixture.id);
  mkdirSync(work, { recursive: true });
  const pivoted = join(work, 'mount-datum.glb');
  const pivot = await pivotToMountDatum(derivative, pivoted, fixture);
  const normalized = runNormalize(pivoted, join(work, 'normalized'), fixture);
  const record = await measure(normalized, fixture);
  console.log(
    `${fixture.id}: ${record.byteSize} B, ${record.triangles} tris, ${record.materials} materials, contact ${record.contactMinY.toFixed(6)} m, anchor ${record.emitterAnchor.map((value) => value.toFixed(4)).join(', ')}`,
  );
  if (record.byteSize > 1024 * 1024) fail(`${fixture.id}: exceeds the 1 MiB budget`);
  if (record.triangles > 15000) fail(`${fixture.id}: exceeds 15,000 triangles`);
  if (record.materials > 3) fail(`${fixture.id}: exceeds 3 materials`);
  for (const texture of record.textures) {
    if (texture.width > 512 || texture.height > 512) {
      fail(`${fixture.id}: texture ${texture.name} exceeds 512 px`);
    }
  }
  records.push({ ...record, sourceTopCentre: pivot.sourceTopCentre, pivotBounds: pivot.pivotBounds });
}

records.sort((left, right) => left.id.localeCompare(right.id));
const manifest = {
  formatVersion: 1,
  note: 'D8c.2 production records. Generated by assets-source/pipeline/build-fixtures.mjs from the D8c.1 qualification store. Sources and probe derivatives stay outside git.',
  fixtures: records,
};
const manifestPath = join(EDITOR_ROOT, 'assets-source', 'models', 'fixtures-production.json');
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
for (const record of records) {
  const destination = join(EDITOR_ROOT, 'static', record.productionFile.slice(1));
  mkdirSync(dirname(destination), { recursive: true });
  const normalized = join(outRoot, record.id, 'normalized', 'model.glb');
  copyFileSync(normalized, destination);
  if (sha256(destination) !== record.sha256) fail(`${record.id}: installed file differs from the measured bytes`);
  console.log(`${record.id}: installed static${record.productionFile.replace('/models', '/models')}`);
}
console.log(`wrote ${manifestPath}`);
