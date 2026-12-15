/**
 * X1 · approved model bytes as qualified imported triangle islands.
 *
 * The renderer's model handler already parses GLBs for drawing; the style
 * overlay needs the same pinned topology as mark surfaces. This module loads
 * each approved model URL lazily, reads the parser's own `node:mesh:primitive`
 * identity (`extractModelParts` / `modelPartKeyOf`), bakes each mesh's node
 * transform into local positions and normals, and builds one occurrence per
 * scene model entity. The occurrence's stable key is the resource pin hash plus
 * the scene entity id: a rigid move keeps every island role, while a re-export
 * (new pin) regenerates marks.
 *
 * Runtime-safe: no authoring imports, no session state. Parsed primitives are
 * cached per URL map so Stage and Preview reuse one parse without retaining it
 * after a project replacement.
 */
import { Euler, Matrix3, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import {
  isSceneModelEntity,
  type RuntimeScene,
} from '@portfolio/project-model/scene';
import { extractModelParts, modelPartKeyOf } from '$lib/render/models/model-parts';
import type { ImportStyleOccurrence, ImportStylePrimitive } from './import-domains';

export type ModelImportSources = {
  readonly urls: ReadonlyMap<string, string>;
  readonly pins: ReadonlyMap<string, string>;
  readonly scene: RuntimeScene | null;
};

export type ModelImportLoad = {
  readonly occurrences: readonly ImportStyleOccurrence[];
  readonly failures: number;
};

type ParsedPrimitive = ImportStylePrimitive;
type ParsedModel = { readonly primitives: readonly ParsedPrimitive[] };

const parsedCache = new WeakMap<object, Map<string, Promise<ParsedModel>>>();

function loader(): GLTFLoader {
  const gltf = new GLTFLoader();
  gltf.setMeshoptDecoder(MeshoptDecoder);
  return gltf;
}

async function parseModel(url: string, assetId: string): Promise<ParsedModel> {
  const gltf = await loader().loadAsync(url);
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  // Stamps userData['biskiq.modelPart'] = node:mesh:primitive from the parser's
  // associations, before any clone or traversal reorder could change identity.
  extractModelParts(root, gltf.parser.associations, assetId);
  const inverseRoot = root.matrixWorld.clone().invert();
  const primitives: ParsedPrimitive[] = [];
  let ordinal = 0;
  root.traverse((object) => {
    if ((object as Mesh).isMesh !== true) return;
    const mesh = object as Mesh;
    ordinal += 1;
    const partKey = modelPartKeyOf(mesh) ?? undefined;
    const numbers = partKey?.split(':').map(Number);
    const meshIndex = numbers?.[1] ?? ordinal - 1;
    const primitiveIndex = numbers?.[2] ?? 0;
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    if (position === undefined || position.count === 0) return;
    const matrix = inverseRoot.clone().multiply(mesh.matrixWorld);
    const normalMatrix = new Matrix3().getNormalMatrix(matrix);
    const positions = new Float32Array(position.count * 3);
    const point = new Vector3();
    for (let vertex = 0; vertex < position.count; vertex += 1) {
      point
        .set(position.getX(vertex), position.getY(vertex), position.getZ(vertex))
        .applyMatrix4(matrix);
      positions[vertex * 3] = point.x;
      positions[vertex * 3 + 1] = point.y;
      positions[vertex * 3 + 2] = point.z;
    }
    const index = geometry.getIndex();
    const indices = new Uint32Array(index === null ? position.count : index.count);
    if (index === null) {
      for (let vertex = 0; vertex < position.count; vertex += 1) indices[vertex] = vertex;
    } else {
      for (let at = 0; at < index.count; at += 1) indices[at] = index.getX(at);
    }
    const normal = geometry.getAttribute('normal');
    let normals: Float32Array | undefined;
    if (normal !== undefined && normal.count === position.count) {
      normals = new Float32Array(position.count * 3);
      for (let vertex = 0; vertex < position.count; vertex += 1) {
        point
          .set(normal.getX(vertex), normal.getY(vertex), normal.getZ(vertex))
          .applyMatrix3(normalMatrix);
        const length = point.length();
        if (length > 1e-12) {
          normals[vertex * 3] = point.x / length;
          normals[vertex * 3 + 1] = point.y / length;
          normals[vertex * 3 + 2] = point.z / length;
        }
      }
    }
    primitives.push({
      mesh: meshIndex,
      primitive: primitiveIndex,
      ...(partKey === undefined ? {} : { partKey }),
      indices,
      positions,
      ...(normals === undefined ? {} : { normals }),
    });
  });
  return { primitives };
}

function modelFor(
  sources: ModelImportSources,
  assetId: string,
  url: string,
  pin: string,
): Promise<ParsedModel> {
  const cacheKey = sources.urls as object;
  let cache = parsedCache.get(cacheKey);
  if (cache === undefined) {
    cache = new Map();
    parsedCache.set(cacheKey, cache);
  }
  const key = `${assetId}|${pin}|${url}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const pending = parseModel(url, assetId);
  cache.set(key, pending);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

function occurrenceMatrix(
  entity: Extract<RuntimeScene['entities'][number], { kind: 'model' }>,
): number[] {
  const scale = entity.scale ?? 1;
  const matrix = new Matrix4().compose(
    new Vector3(...(entity.position as unknown as [number, number, number])),
    new Quaternion().setFromEuler(
      new Euler(...(entity.rotation as unknown as [number, number, number])),
    ),
    new Vector3(scale, scale, scale),
  );
  return matrix.toArray();
}

/** Resolve every scene model entity with an approved URL and pin into islands. */
export async function loadImportOccurrences(
  sources: ModelImportSources,
): Promise<ModelImportLoad> {
  if (sources.scene === null) return { occurrences: [], failures: 0 };
  const entities = sources.scene.entities.filter(isSceneModelEntity);
  const occurrences: ImportStyleOccurrence[] = [];
  let failures = 0;
  for (const entity of entities) {
    const url = sources.urls.get(entity.assetId);
    const pin = sources.pins.get(entity.assetId);
    if (url === undefined || pin === undefined) {
      failures += 1;
      continue;
    }
    try {
      const parsed = await modelFor(sources, entity.assetId, url, pin);
      if (parsed.primitives.length === 0) {
        failures += 1;
        continue;
      }
      occurrences.push({
        pin,
        occurrence: entity.id,
        primitives: parsed.primitives,
        matrixWorld: occurrenceMatrix(entity),
      });
    } catch {
      failures += 1;
    }
  }
  return { occurrences, failures };
}
