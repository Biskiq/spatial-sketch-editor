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
import type { Epoch, MeshBytes, Occurrence, OpticalMaterial, SolidMedium, Update } from './types';
import { sheetTransmission, srgbToLinear } from '../optical/sheet-optics';
import {
	evaluatePaneGeometry,
	findPaneOverlaps,
	type PaneQualified,
	type PaneRefusal,
} from '../optical/pane-admission';
import { worldTriangles } from '../optical/pane-geometry';
import { transformAperture } from '../layout-apertures';
import type { OpticalAperture } from './types';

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

async function digest(array: Uint8Array<ArrayBuffer>) {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', array)), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('');
}

const planeDigests = new WeakMap<Uint8Array, Promise<string>>();

function digestPlane(pixels: Uint8Array): Promise<string> {
	let cached = planeDigests.get(pixels);
	if (cached === undefined) {
		cached = digest(new Uint8Array(pixels));
		planeDigests.set(pixels, cached);
	}
	return cached;
}

type CoveragePlane = NonNullable<NonNullable<OpticalMaterial['coverage']>['map']>;

async function stableCoveragePlane(plane: CoveragePlane) {
	return {
		width: plane.width,
		height: plane.height,
		channel: plane.channel,
		matrix: plane.matrix,
		wrapS: plane.wrapS,
		wrapT: plane.wrapT,
		flipY: plane.flipY,
		nearest: plane.nearest,
		pixels: await digestPlane(plane.pixels),
	};
}

/**
 * Stable content identity of one resolved optical material. Runtime UUIDs and
 * texture resource keys never enter: equal optical content (side, interface,
 * cutoff/opacity/vertex coverage and decoded coverage pixels) yields one key,
 * and any alpha-cutout or transmission change yields another.
 */
async function stableMaterialContent(material: OpticalMaterial): Promise<string> {
	const coverage = material.coverage;
	const content = {
		side: material.side,
		blockBothSides: material.blockBothSides === true,
		surface: material.surface,
		coverage:
			coverage === null
				? null
				: {
						cutoff: coverage.cutoff,
						opacity: coverage.opacity,
						vertex: coverage.vertex,
						map: coverage.map === null ? null : await stableCoveragePlane(coverage.map),
						alpha: coverage.alpha === null ? null : await stableCoveragePlane(coverage.alpha),
					},
	};
	return digest(new TextEncoder().encode(JSON.stringify(content)));
}

async function contentKey(data: Omit<MeshBytes, 'key'>) {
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
	// The key is the captured content itself. Acceleration identity is derived
	// later from the bytes a tree reads, so an attribute-only change still
	// produces a new captured mesh while an unchanged body still shares a tree.
	return { ...data, key: await contentKey(data) };
}

export function occurrencePath(mesh: Mesh) {
	const children: number[] = [];
	const component: unknown = mesh.userData.sceneComponentId;
	const repeat = mesh.userData.sceneRepeatIdentity as
		| import('./types').OpticalRepeatIdentity
		| undefined;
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
				repeat,
			};
		if (item.parent) children.push(item.parent.children.indexOf(item));
	}
	return {
		path: JSON.stringify(['mesh', mesh.uuid]),
		identity: null as OpticalIdentity | null,
		repeat,
	};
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
	/**
	 * Stable SHA-256 of the accepted optical structure: occurrence identities,
	 * mesh content keys, resolved optical material content (side, interface and
	 * coverage pixels/sampling), local roles, quantized world transforms and
	 * apertures. Independent of runtime UUIDs and presentation state, so an
	 * internal geometry edit, asset replacement, alpha-cutout or transmission
	 * change in the same bounds changes it while equivalent rebuilds stay equal.
	 */
	dependency: string;
};

type PaneLook = { colour: string; roughness: number };

/** A qualified pane's plain-data tag, or null for every other surface. */
function paneSurface(material: SourceMaterial): PaneLook | null {
	const tag = (material.userData as { biskiqOpticalPane?: unknown } | undefined)
		?.biskiqOpticalPane as { colour?: unknown; roughness?: unknown } | undefined;
	if (!tag) return null;
	if (typeof tag.colour !== 'string' || typeof tag.roughness !== 'number') return null;
	return { colour: tag.colour, roughness: tag.roughness };
}

/**
 * One evaluated pane admission per occurrence, before any material is
 * snapshotted. The stage runs the same `pane-admission.ts` on the same world
 * triangles, so V1 cannot admit a pane playback refuses (or the reverse). A
 * refused occurrence becomes an `unsupported` surface with the shared reason; D1
 * labels every receiver behind it.
 */
function paneAdmissions(
	sources: readonly { mesh: Mesh; source: readonly SourceMaterial[] }[],
	paneSurface: (material: SourceMaterial) => PaneLook | null,
): Map<string, PaneRefusal | null> {
	const paneDecisions = new Map<string, PaneRefusal | null>();
	const admitted: { key: string; admission: PaneQualified }[] = [];
	const local = new Matrix4();
	for (const { mesh, source } of sources) {
		const paneIndices = source
			.map((material, index) => (paneSurface(material) !== null ? index : -1))
			.filter((index) => index >= 0);
		if (paneIndices.length === 0) continue;
		// Multi-material panes are handled per occurrence below; their geometry is
		// still evaluated only when they are single-material.
		if (Array.isArray(mesh.material)) continue;
		const { path } = occurrencePath(mesh);
		const instanced = mesh as InstancedMesh;
		const instances = instanced.isInstancedMesh ? instanced.count : 1;
		for (let instance = 0; instance < instances; instance += 1) {
			const world = mesh.matrixWorld.clone();
			if (instanced.isInstancedMesh) {
				instanced.getMatrixAt(instance, local);
				if (!(local.determinant() > 0)) continue;
				world.multiply(local);
			}
			const id = instanced.isInstancedMesh ? path + '/instance/' + instance : path;
			const triangles = worldTriangles(mesh, world);
			const admission = triangles
				? evaluatePaneGeometry(triangles.points, triangles.triangles)
				: ({ status: 'refused', reason: 'nonplanar' } as const);
			for (const materialIndex of paneIndices) {
				const key = id + '\0' + materialIndex;
				paneDecisions.set(key, admission.status === 'qualified' ? null : admission.reason);
				if (admission.status === 'qualified') admitted.push({ key, admission });
			}
		}
	}
	const overlaps = findPaneOverlaps(admitted.map((entry) => entry.admission));
	for (const [index, entry] of admitted.entries())
		if (overlaps.has(index)) paneDecisions.set(entry.key, 'overlapping');
	return paneDecisions;
}

/** A qualified solid's plain-data medium tag, or null for every other surface. */
function solidSurface(material: SourceMaterial): SolidMedium | null {
	const tag = (material.userData as { biskiqOpticalSolid?: SolidMedium } | undefined)
		?.biskiqOpticalSolid;
	return tag && typeof tag.key === 'string' ? tag : null;
}

type MaterialResolver = {
	snapshot(material: SourceMaterial | undefined, paneRefusal?: PaneRefusal): string | null;
};

/** The per-material identity and surface resolution of one capture. */
function createMaterialResolver(
	coverage: ReturnType<typeof captureCoverage>,
	resolved: Map<string, OpticalMaterial>,
	materials: Set<string>,
): MaterialResolver {
	return {
		snapshot(material, paneRefusal) {
			if (!material?.visible || material.isShadowMaterial) return null;
			const pane = paneSurface(material);
			const solid = solidSurface(material);
			const procedural = material.maskNode != null && !isSliceClipMask(material.maskNode);
			const unsupportedMaterial =
				pane === null && solid === null && (procedural || uncertainCoverage(material));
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
				solid?.key ?? null,
				// The shared admission decision is part of the material identity: a
				// refused occurrence must not reuse a qualified occurrence's sheet.
				paneRefusal ?? null,
			]);
			const prior = resolved.get(key);
			if (prior) return prior.id;
			// A refused pane is an unsupported interface: it keeps no coverage and
			// it never carries a thin-sheet transmission into V1 or D1.
			const layers =
				unsupportedMaterial || paneRefusal || solid !== null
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
						? paneRefusal
							? { kind: 'unsupported', reason: `pane-${paneRefusal}` }
							: {
									kind: 'thin-sheet',
									// Normal incidence is the canonical carrier; a query multiplies
									// the actual incidence through the same sheet model.
									transmission: sheetTransmission(1, pane.colour),
									sheetColour: srgbToLinear(pane.colour),
								}
						: solid !== null
							? { kind: 'dielectric', medium: solid }
							: unsupported
								? { kind: 'unsupported', reason: unsupported }
								: { kind: 'opaque' },
				coverage: layers.coverage,
			};
			coverage.keep(result.coverage);
			resolved.set(key, result);
			materials.add(id);
			return id;
		},
	};
}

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
		const apertures = new Map<string, OpticalAperture>();
		const coverage = captureCoverage(previous?.coveragePlanes);
		const stableOccurrences: {
			identity: OpticalIdentity | null;
			mesh: string;
			materials: readonly (string | null)[];
			localRoles: Occurrence['localRoles'];
			world: readonly number[];
		}[] = [];
		let bytes = 0;

		const resolver = createMaterialResolver(coverage, resolved, materials);

		const sources = participants(roots);

		const paneDecisions = paneAdmissions(sources, paneSurface);

		for (const { mesh, source } of sources) {
			signal?.throwIfAborted();
			const { path, identity, repeat } = occurrencePath(mesh);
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
			const paneMultiMaterial = Array.isArray(mesh.material);
			const baseIds = source.map((material, index) =>
				activeMaterials.has(index) ? resolver.snapshot(material) : null,
			);
			if (ranges.every(({ materialIndex }) => baseIds[materialIndex] == null)) continue;
			if (!meshes.has(entry.key)) {
				bytes += entry.bytes;
				if (bytes > MAX_GEOMETRY_BYTES) throw new Error('geometry-budget');
				meshes.add(entry.key);
			}
			const localRoles = roleTable(geometry);
			const declared = geometry.userData.opticalApertures as readonly OpticalAperture[] | undefined;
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
				if (declared && declared.length > 0) {
					for (const aperture of declared) {
						const placed = instanced.isInstancedMesh
							? transformAperture(
									aperture,
									world.elements.slice(12, 15) as [number, number, number],
									world.elements,
								)
							: aperture;
						apertures.set(placed.id, placed);
					}
				}
				// A pane's admission is occurrence-specific, so its material variant is
				// resolved here, after the instance's world matrix is known.
				let materialIds = baseIds;
				if (paneDecisions.size > 0 || paneMultiMaterial) {
					let overridden = false;
					const variants = source.map((material, materialIndex) => {
						const base = baseIds[materialIndex] ?? null;
						if (base === null) return null;
						const decision =
							paneMultiMaterial && paneSurface(material) !== null
								? 'multi-material'
								: paneDecisions.get(id + '\0' + materialIndex);
						if (decision === undefined || decision === null) return base;
						overridden = true;
						return resolver.snapshot(material, decision);
					});
					if (overridden) materialIds = variants;
				}
				const record: Occurrence = {
					path: id,
					identity,
					mesh: entry.key,
					world: world.toArray(),
					materials: materialIds,
					localRoles,
					...(repeat === undefined ? {} : { repeat }),
				};
				stableOccurrences.push({
					identity: record.identity,
					mesh: record.mesh,
					materials: record.materials,
					localRoles,
					world: record.world.map((value) => Math.round(value * 1e6) / 1e6),
				});
				const structure = JSON.stringify([
					record.identity,
					record.mesh,
					record.materials,
					localRoles,
					repeat ?? null,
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
			apertures: [...apertures.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
		};
		const stableMaterial = new Map<string, string>();
		await Promise.all(
			[...resolved.values()].map(async (material) => {
				stableMaterial.set(material.id, await stableMaterialContent(material));
			}),
		);
		const stable = stableOccurrences.map((entry) =>
			JSON.stringify([
				entry.identity,
				entry.mesh,
				entry.materials.map((id) => (id === null ? null : (stableMaterial.get(id) ?? id))),
				entry.localRoles,
				entry.world,
			]),
		);
		stable.push(JSON.stringify(['apertures', update.apertures ?? []]));
		const dependency = await digest(new TextEncoder().encode(stable.sort().join('\n')));
		return {
			update,
			lease: {
				occurrences,
				meshes,
				materials,
				coveragePlanes: coverage.retained,
				dependency,
			} satisfies CaptureLease,
		};
	};
}
