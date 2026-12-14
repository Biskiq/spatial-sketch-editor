import {
	Matrix4,
	type BufferGeometry,
	type InstancedMesh,
	type Mesh,
	type Object3D,
	type Texture,
} from 'three';
import type { Layout3dPickRange } from '../../layout/wall-mesh-types';
import { surfaceKey, type LayoutGeometrySurfaceRef } from '@portfolio/layout-core/plan';
import { activeTraceRanges, type ActiveTraceRange } from '../correspondence/trace-primitive';
import { hasOpticalStandIn, opticalIdentityOf, type OpticalIdentity } from './identity';
import { isSliceClipMask } from '../clip/slice-clip-mask';
import { participants, uncertainCoverage, type SourceMaterial } from '../skylight/participants';
import { captureCoverage, type CoveragePlanes } from './coverage';
import type { Epoch, MeshBytes, Occurrence, OpticalMaterial, Update } from './types';
import { sheetTransmission, srgbToLinear } from '../optical/sheet-optics';

const ATTRIBUTES = ['normal', 'tangent', 'uv', 'uv1', 'uv2', 'uv3', 'color'];
const ALL_ATTRIBUTES = ['position', ...ATTRIBUTES];
const MAX_GEOMETRY_BYTES = 96 * 1024 * 1024;
const MAX_OCCURRENCES = 32_768;

type Attribute = ReturnType<BufferGeometry['getAttribute']>;
function attributeVersion(attr: Attribute | null | undefined) {
	if (!attr) return [];
	return 'version' in attr
		? [attr.array, attr.version, attr.count, attr.itemSize, attr.normalized]
		: [
				attr.data.array,
				attr.data.version,
				attr.count,
				attr.itemSize,
				attr.normalized,
				attr.offset,
				attr.data.stride,
			];
}

function sameValues(a: unknown[], b: unknown[]) {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}

function copyAttribute(attr: Attribute, size: number) {
	if (size < 1 || size > 4) throw new Error('unqualified-attribute-size');
	const data = new Float32Array(attr.count * size);
	for (let vertex = 0; vertex < attr.count; vertex++) {
		const start = vertex * size;
		data[start] = attr.getX(vertex);
		if (size > 1) data[start + 1] = attr.getY(vertex);
		if (size > 2) data[start + 2] = attr.getZ(vertex);
		if (size > 3) data[start + 3] = attr.getW(vertex);
	}
	return data;
}

async function contentKey(data: Omit<MeshBytes, 'key'>) {
	const digest = async (array: Uint8Array<ArrayBuffer>) =>
		Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', array)), (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('');
	const parts = [
		data.position,
		data.index,
		...Object.values(data.attributes).map(({ values }) => values),
	];
	const keys = await Promise.all(
		parts.map((part) => (part ? digest(new Uint8Array(part.buffer as ArrayBuffer)) : 'unindexed')),
	);
	const schema = Object.entries(data.attributes).map(([name, { size }]) => [name, size]);
	return digest(new TextEncoder().encode(JSON.stringify([keys, schema, data.ranges])));
}

async function copyMesh(
	geometry: BufferGeometry,
	ranges: readonly ActiveTraceRange[],
): Promise<MeshBytes> {
	const attributes: Record<string, { size: number; values: Float32Array }> = {};
	const position = geometry.getAttribute('position');
	if (!position || position.itemSize !== 3) throw new Error('missing-position');
	const bytes =
		position.count * 12 +
		(geometry.index?.count ?? 0) * 4 +
		ATTRIBUTES.reduce((sum, name) => {
			const attr = geometry.getAttribute(name);
			return sum + (attr ? attr.count * attr.itemSize * 4 : 0);
		}, 0);
	if (bytes > MAX_GEOMETRY_BYTES) throw new Error('geometry-budget');
	for (const name of ATTRIBUTES) {
		const attribute = geometry.getAttribute(name);
		if (attribute)
			attributes[name] = {
				size: attribute.itemSize,
				values: copyAttribute(attribute, attribute.itemSize),
			};
	}
	const index = geometry.index
		? Uint32Array.from({ length: geometry.index.count }, (_, i) => geometry.index!.getX(i))
		: null;
	const data = { index, position: copyAttribute(position, 3), attributes, ranges };
	return { ...data, key: await contentKey(data) };
}

function occurrencePath(mesh: Mesh) {
	const children: number[] = [];
	const component: unknown = mesh.userData.sceneComponentId;
	for (let item: Object3D | null = mesh; item; item = item.parent) {
		const identity = opticalIdentityOf(item);
		if (identity)
			return {
				path: JSON.stringify([
					identity.kind,
					identity.id,
					component ?? null,
					...children.reverse(),
				]),
				identity,
			};
		if (item.parent) children.push(item.parent.children.indexOf(item));
	}
	return { path: JSON.stringify(['mesh', mesh.uuid]), identity: null as OpticalIdentity | null };
}

function textureIdentity(texture: Texture | null) {
	return (
		texture && [
			texture.uuid,
			texture.version,
			texture.source.uuid,
			texture.source.version,
			texture.channel,
			texture.colorSpace,
			texture.wrapS,
			texture.wrapT,
			texture.flipY,
			texture.magFilter,
			texture.minFilter,
			texture.premultiplyAlpha,
			texture.matrixAutoUpdate
				? [
						...texture.offset.toArray(),
						...texture.repeat.toArray(),
						texture.rotation,
						...texture.center.toArray(),
					]
				: texture.matrix.elements,
		]
	);
}

function roleTable(geometry: BufferGeometry): Occurrence['localRoles'] {
	const physical = geometry.userData.physicalSurfaceRoles as readonly string[] | undefined;
	if (physical) return physical;
	const refs = geometry.userData.surfaceRefs as readonly LayoutGeometrySurfaceRef[] | undefined;
	if (refs) return Array.from(refs, (ref) => (ref ? surfaceKey(ref) : null));
	const picks = geometry.userData.pickRanges as readonly Layout3dPickRange[] | undefined;
	if (picks) {
		const roles: (string | null)[] = Array.from(
			{ length: (geometry.index?.count ?? 0) / 3 },
			() => null,
		);
		for (const pick of picks) {
			const key = pick.paintSide
				? surfaceKey({ kind: 'wall-side', wallId: pick.segmentId, side: pick.paintSide })
				: JSON.stringify([
						pick.kind,
						pick.segmentId,
						'openingId' in pick ? pick.openingId : null,
						pick.surface,
					]);
			roles.fill(key, pick.start / 3, (pick.start + pick.count) / 3);
		}
		return roles;
	}
	const regions: unknown = geometry.userData.formRegions;
	if (
		regions instanceof Uint16Array ||
		regions instanceof Uint32Array ||
		regions instanceof Int32Array
	)
		return Array.from(regions);
	return undefined;
}

function deformed(mesh: Mesh, materials: readonly SourceMaterial[]) {
	const dynamic = mesh as Mesh & { isSkinnedMesh?: boolean; isBatchedMesh?: boolean };
	return (
		dynamic.isSkinnedMesh ||
		dynamic.isBatchedMesh ||
		mesh.morphTargetInfluences?.length ||
		materials.some(
			(material) => material.visible && (material.displacementMap || material.positionNode),
		)
	);
}

export type CaptureLease = {
	occurrences: ReadonlyMap<string, { structure: string; transform: string }>;
	meshes: ReadonlySet<string>;
	materials: ReadonlySet<string>;
	coveragePlanes: CoveragePlanes;
};

export function createOpticalCapture() {
	const meshCache = new WeakMap<
		BufferGeometry,
		Map<boolean, { stamp: unknown[]; key: string; bytes: number }>
	>();
	return async function capture(
		roots: readonly Object3D[],
		epoch: Epoch,
		previous: CaptureLease | null,
		signal?: AbortSignal,
	) {
		const occurrences = new Map<string, { structure: string; transform: string }>();
		const meshes = new Set<string>();
		const materials = new Set<string>();
		const changed: Occurrence[] = [];
		const moved: Pick<Occurrence, 'path' | 'world'>[] = [];
		const payload = new Map<string, MeshBytes>();
		const resolved = new Map<string, OpticalMaterial>();
		const unqualified: string[] = [];
		const coverage = captureCoverage(previous?.coveragePlanes);
		let bytes = 0;

		/** A qualified pane's plain-data tag, or null for every other surface. */
		function paneSurface(material: SourceMaterial): { colour: string; roughness: number } | null {
			const tag = (material.userData as { biskiqOpticalPane?: unknown } | undefined)
				?.biskiqOpticalPane as { colour?: unknown; roughness?: unknown } | undefined;
			if (!tag) return null;
			if (typeof tag.colour !== 'string' || typeof tag.roughness !== 'number') return null;
			return { colour: tag.colour, roughness: tag.roughness };
		}

		function snapshotMaterial(material: SourceMaterial | undefined) {
			if (!material?.visible || material.isShadowMaterial) return null;
			const pane = paneSurface(material);
			const procedural = material.maskNode != null && !isSliceClipMask(material.maskNode);
			const unsupportedMaterial = pane === null && (procedural || uncertainCoverage(material));
			const key = JSON.stringify([
				material.uuid,
				material.side,
				unsupportedMaterial,
				material.alphaTest,
				material.opacity,
				material.vertexColors,
				material.colorNode?.uuid,
				material.opacityNode?.uuid,
				material.alphaTestNode?.uuid,
				textureIdentity(material.map),
				textureIdentity(material.alphaMap),
				pane,
			]);
			const prior = resolved.get(key);
			if (prior) return prior.id;
			const layers = unsupportedMaterial
				? { coverage: null, provisional: false }
				: coverage.read(material);
			const unsupported = layers.provisional
				? 'unavailable-coverage'
				: unsupportedMaterial
					? 'unsupported-material'
					: null;
			const id = key + (unsupported ?? '');
			const result: OpticalMaterial = {
				id,
				drawableId: material.uuid,
				side: material.side,
				surface:
					pane !== null
						? {
								kind: 'thin-sheet',
								// Normal incidence is the canonical carrier; a query multiplies
								// the actual incidence through the same sheet model.
								transmission: sheetTransmission(1, pane.colour),
								sheetColour: srgbToLinear(pane.colour),
							}
						: unsupported
							? { kind: 'unsupported', reason: unsupported }
							: { kind: 'opaque' },
				coverage: layers.coverage,
			};
			coverage.keep(result.coverage);
			resolved.set(key, result);
			materials.add(id);
			return id;
		}

		for (const { mesh, source } of participants(roots)) {
			signal?.throwIfAborted();
			const { path, identity } = occurrencePath(mesh);
			if (deformed(mesh, source) || hasOpticalStandIn(mesh) || identity?.kind === 'wall-failure') {
				unqualified.push(path);
				continue;
			}
			const instanced = mesh as InstancedMesh;
			const instances = instanced.isInstancedMesh ? instanced.count : 1;
			if (instances === 0) continue;
			if (occurrences.size + instances > MAX_OCCURRENCES) throw new Error('occurrence-budget');
			const geometry = mesh.geometry;
			const drawMaterials = Array.isArray(mesh.material);
			const ranges = activeTraceRanges({
				indexCount: geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0,
				drawRange: geometry.drawRange,
				groups: drawMaterials ? geometry.groups : null,
			});
			if ('kind' in ranges) {
				if (ranges.code !== 'empty-range' || !geometry.getAttribute('position'))
					unqualified.push(path);
				continue;
			}
			const stamp = [
				JSON.stringify(ranges),
				...attributeVersion(geometry.index),
				...ALL_ATTRIBUTES.flatMap((name) => attributeVersion(geometry.getAttribute(name))),
			];
			const entries = meshCache.get(geometry) ?? new Map();
			meshCache.set(geometry, entries);
			let entry = entries.get(drawMaterials);
			if (
				!entry ||
				!sameValues(stamp, entry.stamp) ||
				(!payload.has(entry.key) && !previous?.meshes.has(entry.key))
			) {
				try {
					const data = await copyMesh(geometry, ranges);
					const dataBytes =
						data.position.byteLength +
						(data.index?.byteLength ?? 0) +
						Object.values(data.attributes).reduce((sum, { values }) => sum + values.byteLength, 0);
					entry = { stamp, key: data.key, bytes: dataBytes };
					entries.set(drawMaterials, entry);
					if (!previous?.meshes.has(data.key)) payload.set(data.key, data);
				} catch {
					unqualified.push(path);
					continue;
				}
			}
			signal?.throwIfAborted();
			const activeMaterials = new Set(ranges.map(({ materialIndex }) => materialIndex));
			const materialIds = source.map((material, index) =>
				activeMaterials.has(index) ? snapshotMaterial(material) : null,
			);
			if (ranges.every(({ materialIndex }) => materialIds[materialIndex] == null)) continue;
			if (!meshes.has(entry.key)) {
				bytes += entry.bytes;
				if (bytes > MAX_GEOMETRY_BYTES) throw new Error('geometry-budget');
				meshes.add(entry.key);
			}
			const localRoles = roleTable(geometry);
			const local = new Matrix4();
			for (let index = 0; index < instances; index++) {
				const world = mesh.matrixWorld.clone();
				if (instanced.isInstancedMesh) {
					instanced.getMatrixAt(index, local);
					// r187 explicitly refuses negative instance matrices; a mirrored Mesh remains qualified.
					if (!(local.determinant() > 0)) {
						unqualified.push(path);
						continue;
					}
					world.multiply(local);
				}
				const id = instanced.isInstancedMesh ? path + '/instance/' + index : path;
				if (occurrences.has(id)) throw new Error('duplicate-occurrence');
				const record: Occurrence = {
					path: id,
					identity,
					mesh: entry.key,
					world: world.toArray(),
					materials: materialIds,
					localRoles,
				};
				const structure = JSON.stringify([
					record.identity,
					record.mesh,
					record.materials,
					localRoles,
				]);
				const transform = JSON.stringify(record.world);
				const old = previous?.occurrences.get(id);
				occurrences.set(id, { structure, transform });
				if (old?.structure !== structure) changed.push(record);
				else if (old.transform !== transform) moved.push({ path: id, world: record.world });
			}
		}
		signal?.throwIfAborted();
		const update: Update = {
			epoch,
			meshes: [...payload.values()].filter(({ key }) => meshes.has(key)),
			changed,
			moved,
			materials: [...resolved.values()].filter(({ id }) => !previous?.materials.has(id)),
			removed: previous
				? [...previous.occurrences.keys()].filter((id) => !occurrences.has(id))
				: [],
			unqualified,
		};
		return {
			update,
			lease: {
				occurrences,
				meshes,
				materials,
				coveragePlanes: coverage.retained,
			} satisfies CaptureLease,
		};
	};
}
