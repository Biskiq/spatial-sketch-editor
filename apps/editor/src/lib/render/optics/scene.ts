import { Box3, BufferAttribute, BufferGeometry, Matrix3, Matrix4, Ray, Vector3 } from 'three';
import { opticalTriangleCast, opticalTreeBytes } from '../bvh-adapter';
import { ownedTracePrimitive, validTransform } from '../correspondence/trace-primitive';
import {
	accelerationClaimOf,
	opticalAccelerationOf,
	opticalAccelerationStore,
} from './acceleration';
import { boxEntry, finiteBounds } from './bounds';
import {
	buildSolidExitTable,
	type SolidAnalyticSphere,
	buildSolidExitTableCooperative,
	type SolidExitBuildOptions,
	type SolidExitCastHit,
	type SolidExitTable,
	type SolidExitTriangle,
} from './solid-exit-table';
import {
	coverageByteLength,
	internCoverage,
	MAX_OPTICAL_COVERAGE_BYTES,
	residentCoveragePlanes,
} from './coverage';
import { freezePublishedOccurrence, publishedOccurrenceTree, readonlyMapView } from './published';
import { buildOccurrenceTree } from './tlas';
import { admitLocalSolid, solidsCross, type LocalSolid } from './solid-admission';
import { meshUploadBytes } from './upload-batches';
import {
	sameEpoch,
	type Epoch,
	type Install,
	type MeshBytes,
	type Occurrence,
	type OccurrenceBoundsChange,
	type OpticalAperture,
	type OpticalMaterial,
	type SolidAdmission,
	type SolidMedium,
	type Update,
} from './types';
import {
	ANALYTIC_RADIUS,
	ANALYTIC_SURFACES,
	SURFACE_BOTTOM,
	SURFACE_SIDE,
	SURFACE_TOP,
	intersectSurface,
	surfacePoint,
	surfaceReach,
	surfaceVolume,
	worldSurface,
	type WorldSurface,
} from './exact-surface';
/** Distinct solids V1 pairs for the crossing test in one install. */
const MAX_SOLIDS = 256;
const localSolids = new WeakMap<object, Map<string, LocalSolid>>();
/** The occurrence's solid boundary: its dielectric ranges, admitted in its local frame. */
function localSolidOf(
	mesh: Mesh,
	materials: readonly (OpticalMaterial | null)[],
): LocalSolid | null {
	const ranges = mesh.ranges.filter(
		({ range }) => materials[range.materialIndex]?.surface.kind === 'dielectric',
	);
	if (ranges.length === 0) return null;
	const media = new Set(
		ranges.map(({ range }) => {
			const surface = materials[range.materialIndex]!.surface;
			return surface.kind === 'dielectric' ? surface.medium.key : '';
		}),
	);
	// One occurrence bounds one medium; two recipes on one closed body have no
	// declared interface between them.
	if (media.size > 1) return { status: 'refused', reason: 'mixed-media' };
	const key = ranges.map(({ range }) => range.materialIndex).join(',');
	const cache = localSolids.get(mesh) ?? new Map<string, LocalSolid>();
	localSolids.set(mesh, cache);
	let solid = cache.get(key);
	if (!solid) {
		const indices = ranges.flatMap(({ primitive }) => Array.from(primitive.indices));
		solid = admitLocalSolid(mesh.data.position, indices);
		cache.set(key, solid);
	}
	return solid;
}
/** Admit every solid occurrence locally, then reject qualified solids whose world bounds meet. */
function admitSolids(occurrences: Map<string, BuiltOccurrence>): [string, SolidAdmission][] {
	const result: [string, SolidAdmission][] = [];
	const qualified: BuiltOccurrence[] = [];
	for (const [path, occurrence] of occurrences) {
		const local = localSolidOf(occurrence.mesh, occurrence.materials);
		occurrence.solid = null;
		if (!local) continue;
		if (local.status === 'refused') {
			occurrence.solid = { status: 'refused', reason: `solid-${local.reason}` };
		} else {
			const dielectric = occurrence.mesh.ranges.filter(
				({ range }) => occurrence.materials[range.materialIndex]?.surface.kind === 'dielectric',
			);
			const medium = dielectric
				.map(({ range }) => occurrence.materials[range.materialIndex]!.surface)
				.find((surface) => surface.kind === 'dielectric');
			if (medium?.kind !== 'dielectric') {
				occurrence.solid = { status: 'refused', reason: 'solid-unadmitted' };
				result.push([path, occurrence.solid]);
				continue;
			}
			occurrence.solid = {
				status: 'qualified',
				volume: occurrence.exact
					? surfaceVolume(occurrence.exact)
					: local.volume * Math.abs(occurrence.world.determinant()),
				components: local.components,
				min: occurrence.bounds.min.toArray(),
				max: occurrence.bounds.max.toArray(),
				mesh: occurrence.mesh.data.key,
				medium: medium.medium,
				materialIndices: [...new Set(dielectric.map(({ range }) => range.materialIndex))],
			};
			qualified.push(occurrence);
		}
		result.push([path, occurrence.solid]);
	}
	if (qualified.length > MAX_SOLIDS) {
		for (const occurrence of qualified)
			occurrence.solid = { status: 'refused', reason: 'solid-budget' };
		return result.map(([path]) => [path, occurrences.get(path)!.solid!]);
	}
	const crossing = new Set<BuiltOccurrence>();
	const toFirst = new Matrix4();
	for (let i = 0; i < qualified.length; i += 1) {
		const a = qualified[i]!;
		for (let j = i + 1; j < qualified.length; j += 1) {
			const b = qualified[j]!;
			if (!a.bounds.intersectsBox(b.bounds)) continue;
			toFirst.multiplyMatrices(a.inverse, b.world);
			const size = a.mesh.bounds.getSize(new Vector3()).length();
			const crosses = a.mesh.ranges.some(
				(ra) =>
					a.materials[ra.range.materialIndex]?.surface.kind === 'dielectric' &&
					b.mesh.ranges.some(
						(rb) =>
							b.materials[rb.range.materialIndex]?.surface.kind === 'dielectric' &&
							solidsCross(ra.tree, rb.tree, toFirst, size),
					),
			);
			if (crosses) {
				crossing.add(a);
				crossing.add(b);
			}
		}
	}
	for (const occurrence of crossing)
		occurrence.solid = { status: 'refused', reason: 'solid-overlapping-media' };
	return result.map(([path]) => [path, occurrences.get(path)!.solid!]);
}
const plainBounds = (box: Box3 | null | undefined) =>
	box ? { min: box.min.toArray(), max: box.max.toArray() } : null;
function buildMesh(data: MeshBytes) {
	const position = new BufferAttribute(data.position, 3);
	if (!position.count || !Number.isInteger(position.count) || !data.position.every(Number.isFinite))
		throw new Error('invalid-position');
	const bounds = new Box3();
	let bytes = data.position.byteLength + (data.index?.byteLength ?? 0);
	let accelerationBytes = 0;
	const point = new Vector3();
	const ranges = data.ranges.map((range) => {
		if (
			!Number.isInteger(range.start / 3) ||
			!Number.isInteger(range.count / 3) ||
			range.start < 0 ||
			range.count < 3 ||
			range.start + range.count > (data.index?.length ?? position.count)
		)
			throw new Error('invalid-range');
		const primitive = ownedTracePrimitive(data.index, [range]);
		// The tree is keyed by the exact coverage it reads, never by the captured
		// mesh key: a body that gains a material range or moves vertices gets a
		// different tree, while an attribute-only change still shares one.
		const claim = accelerationClaimOf(
			{ positions: data.position, index: primitive.indices, ranges: [range] },
			primitive,
		);
		const acceleration = opticalAccelerationStore.intern(
			() => {
				const geometry = new BufferGeometry();
				geometry.setAttribute('position', position);
				geometry.setIndex(new BufferAttribute(primitive.indices, 1));
				return opticalAccelerationOf(geometry, primitive, claim);
			},
			claim,
			'v1',
		);
		const tree = acceleration.bvh;
		for (const vertex of primitive.indices) {
			if (vertex >= position.count) throw new Error('invalid-index');
			bounds.expandByPoint(point.fromBufferAttribute(position, vertex));
		}
		bytes +=
			primitive.indices.byteLength +
			primitive.sourceTriangle.byteLength +
			primitive.rangeIndex.byteLength +
			primitive.materialIndex.byteLength;
		accelerationBytes += opticalTreeBytes(tree);
		return { range, primitive, tree };
	});
	for (const { values, size } of Object.values(data.attributes)) {
		if (values.length !== position.count * size || !values.every(Number.isFinite))
			throw new Error('invalid-attribute');
		bytes += values.byteLength;
	}
	if (data.analytic) {
		if (ANALYTIC_SURFACES[data.analytic.kind]?.version !== data.analytic.version)
			throw new Error('unsupported-analytic-surface');
		if (data.ranges.length !== 1) throw new Error('invalid-analytic-ranges');
		bounds.min.setScalar(-ANALYTIC_RADIUS);
		bounds.max.setScalar(ANALYTIC_RADIUS);
	}
	if (!finiteBounds(bounds)) throw new Error('invalid-local-bounds');
	return { data, bounds, ranges, bytes, accelerationBytes };
}
type Mesh = ReturnType<typeof buildMesh>;
function validMedium(
	medium: Extract<OpticalMaterial['surface'], { kind: 'dielectric' }>['medium'],
) {
	const r = medium.refraction;
	return (
		typeof medium.key === 'string' &&
		medium.transmittance.length === 3 &&
		medium.transmittance.every((t) => Number.isFinite(t) && t >= 0 && t <= 1) &&
		Number.isFinite(medium.distance) &&
		medium.distance > 0 &&
		Number.isFinite(medium.roughness) &&
		medium.roughness >= 0 &&
		medium.roughness <= 1 &&
		(r.kind === 'constant'
			? Number.isFinite(r.ior) && r.ior >= 1 && r.ior <= 2.5
			: Number.isFinite(r.a) && Number.isFinite(r.b) && r.b >= 0)
	);
}

/** The solid's own world box, widened past the rounding of its extremes. */
function exactBounds(surface: WorldSurface): Box3 {
	const reach = new Vector3(...surfaceReach(surface));
	const { centre } = surface;
	const size = surface.kind === 'sphere' ? surface.radius : reach.length();
	reach.addScalar(8 * Number.EPSILON * (size + Math.hypot(...centre)));
	const c = new Vector3(...centre);
	return new Box3(c.clone().sub(reach), c.add(reach));
}

/**
 * The exit cast of an exact cylinder in its mesh's own space. The triangles still name
 * the smooth branches: a hit on a cap or the side reports one triangle of that part.
 */
function cylinderCast(triangles: readonly SolidExitTriangle[]) {
	const unit = worldSurface('cylinder', new Matrix4().elements)!;
	const parts = triangles.map(({ a, b, c }) =>
		a[1] === b[1] && b[1] === c[1] ? (a[1] > 0 ? SURFACE_TOP : SURFACE_BOTTOM) : SURFACE_SIDE,
	);
	return (
		origin: readonly [number, number, number],
		direction: readonly [number, number, number],
		maxDistance: number,
	): SolidExitCastHit | null => {
		const ray = new Ray(new Vector3(...origin), new Vector3(...direction).normalize());
		for (const { distance, part } of intersectSurface(
			ray.origin.toArray(),
			ray.direction.toArray(),
			unit,
		) ?? []) {
			if (!(distance > 1e-9) || distance >= maxDistance) continue;
			const at = surfacePoint(unit, part, ray.at(distance, new Vector3()).toArray());
			if (!at) return null;
			const { position, normal } = at;
			return {
				distance,
				point: position,
				geometricNormal: normal,
				shadingNormal: normal,
				triangle: parts.indexOf(part),
			};
		}
		return null;
	};
}

function buildOccurrence(
	record: Occurrence,
	mesh: Mesh,
	materials: ReadonlyMap<string, OpticalMaterial>,
	previous?: Box3,
) {
	if (!validTransform(record.world)) throw new Error('invalid-transform');
	const world = new Matrix4().fromArray(record.world);
	const { analytic } = mesh.data;
	const exact = analytic ? worldSurface(analytic.kind, record.world) : null;
	if (analytic && !exact) throw new Error('invalid-analytic-transform');
	const bounds = exact ? exactBounds(exact) : mesh.bounds.clone().applyMatrix4(world);
	if (!finiteBounds(bounds)) throw new Error('invalid-world-bounds');
	const inverse = world.clone().invert();
	if (!inverse.elements.every(Number.isFinite)) throw new Error('invalid-inverse');
	return {
		record,
		mesh,
		world,
		inverse,
		bounds,
		/** The accepted exact surface, or null where the triangles are the surface. */
		exact,
		previousBounds: previous ?? null,
		normal: new Matrix3().getNormalMatrix(world),
		parity: world.determinant() < 0 ? (-1 as const) : (1 as const),
		/** G3: this occurrence's solid admission (null when it bounds no optical solid). */
		solid: null as SolidAdmission | null,
		materials: record.materials.map((key) => {
			if (key === null) return null;
			const value = materials.get(key);
			if (!value) throw new Error('missing-material');
			return value;
		}),
	};
}

export type BuiltOccurrence = ReturnType<typeof buildOccurrence>;

/** D3 apertures are vertical wall frames (profile y is world up); pitched/rolled frames are dropped. */
export function validAperture(aperture: OpticalAperture) {
	const { center, tangent, normal, width, height, profile } = aperture;
	const finite = (values: readonly number[]) =>
		values.length === 3 && values.every(Number.isFinite);
	if (!finite(center) || !finite(tangent) || !finite(normal)) return false;
	if (!(width > 0) || !(height > 0)) return false;
	if (Math.abs(Math.hypot(...tangent) - 1) > 1e-6) return false;
	if (Math.abs(Math.hypot(...normal) - 1) > 1e-6) return false;
	if (Math.abs(tangent[0] * normal[0] + tangent[1] * normal[1] + tangent[2] * normal[2]) > 1e-6)
		return false;
	if (Math.abs(tangent[1]) > 1e-6 || Math.abs(normal[1]) > 1e-6) return false;
	if (profile === null) return true;
	if (profile.length < 2) return false;
	let previous = -Infinity;
	for (const [x, y] of profile) {
		if (!Number.isFinite(x) || !Number.isFinite(y) || x < previous) return false;
		if (x < -width / 2 - 1e-9 || x > width / 2 + 1e-9) return false;
		if (y < -height / 2 - 1e-9 || y > height / 2 + 1e-9) return false;
		previous = x;
	}
	// A profile is the entire top boundary: it must reach both jambs. The
	// sampler's support and the physical opening are then the same region.
	if (profile[0]![0] > -width / 2 + 1e-6 || profile[profile.length - 1]![0] < width / 2 - 1e-6)
		return false;
	return true;
}

export class OpticalScene {
	#epoch: Epoch | null = null;
	#latestAcceptance = -1;
	#meshes = new Map<string, Mesh>();
	#stagedMeshes = new Map<string, { mesh: Mesh; bytes: number }>();
	#materials = new Map<string, OpticalMaterial>();
	/** Published generation views are read-only; install() freezes contents and replaces them atomically. */
	#occurrences = new Map<string, BuiltOccurrence>();
	#index = buildOccurrenceTree([]);
	#unqualified: readonly string[] = Object.freeze([]);
	#apertures: readonly OpticalAperture[] = Object.freeze([]);
	get occurrences() {
		return readonlyMapView(this.#occurrences);
	}
	get index() {
		return publishedOccurrenceTree(this.#index);
	}
	get unqualified() {
		return this.#unqualified;
	}
	/** D3: evaluated openings for sampling proposals; never a visibility input. */
	get apertures() {
		return this.#apertures;
	}

	/** G3 navigation: geometry-only solid exit table, shared by mesh/material/medium identity. */
	#solidInput(
		meshKey: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
	): {
		triangles: SolidExitTriangle[];
		cast: (
			origin: readonly [number, number, number],
			direction: readonly [number, number, number],
			maxDistance: number,
		) => SolidExitCastHit | null;
		bounds: { min: [number, number, number]; max: [number, number, number] };
		analytic?: SolidAnalyticSphere;
	} | null {
		const mesh = this.#meshes.get(meshKey);
		if (!mesh) return null;
		const ranges = mesh.ranges.filter(({ range }) => materialIndices.includes(range.materialIndex));
		if (ranges.length === 0) return null;
		const position = mesh.data.position;
		const normalAttribute = mesh.data.attributes.normal;
		const triangles: SolidExitTriangle[] = [];
		const readVec = (
			values: Float32Array | undefined,
			id: number,
			fallback: [number, number, number],
		): [number, number, number] => {
			if (!values) return fallback;
			return [values[id * 3]!, values[id * 3 + 1]!, values[id * 3 + 2]!];
		};
		const v = (id: number): [number, number, number] => [
			position[id * 3]!,
			position[id * 3 + 1]!,
			position[id * 3 + 2]!,
		];
		for (const { primitive } of ranges) {
			const indices = primitive.indices;
			for (let face = 0; face < indices.length; face += 3) {
				const ia = indices[face]!;
				const ib = indices[face + 1]!;
				const ic = indices[face + 2]!;
				const a = v(ia);
				const b = v(ib);
				const c = v(ic);
				const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
				const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
				const cross: [number, number, number] = [
					ab[1] * ac[2] - ab[2] * ac[1],
					ab[2] * ac[0] - ab[0] * ac[2],
					ab[0] * ac[1] - ab[1] * ac[0],
				];
				const l = Math.hypot(cross[0], cross[1], cross[2]);
				const geom: [number, number, number] =
					l > 0 ? [cross[0] / l, cross[1] / l, cross[2] / l] : [0, 0, 1];
				triangles.push({
					a,
					b,
					c,
					na: readVec(normalAttribute?.values, ia, geom),
					nb: readVec(normalAttribute?.values, ib, geom),
					nc: readVec(normalAttribute?.values, ic, geom),
				});
			}
		}
		if (triangles.length === 0) return null;
		const exactCast = mesh.data.analytic?.kind === 'cylinder' ? cylinderCast(triangles) : null;
		const meshCast = (
			origin: readonly [number, number, number],
			direction: readonly [number, number, number],
			maxDistance: number,
		): SolidExitCastHit | null => {
			const ray = new Ray(
				new Vector3().fromArray(origin),
				new Vector3().fromArray(direction).normalize(),
			);
			let best: SolidExitCastHit | null = null;
			let bestDistance = maxDistance;
			let branchBase = 0;
			for (const { primitive, tree } of ranges) {
				const entry = (box: Box3) => boxEntry(box, ray, 0, bestDistance);
				opticalTriangleCast(
					tree,
					entry,
					(box) => entry(box) !== Infinity,
					(triangle, face) => {
						const point = new Vector3();
						if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, point))
							return false;
						const distance = point.distanceTo(ray.origin);
						if (!(distance > 1e-9) || distance >= bestDistance) return false;
						const hitNormal = triangle.getNormal(new Vector3()).normalize();
						const hitShading = hitNormal.clone();
						if (normalAttribute) {
							const weights = triangle.getBarycoord(point, new Vector3());
							if (weights) {
								const ids = [
									primitive.indices[face * 3]!,
									primitive.indices[face * 3 + 1]!,
									primitive.indices[face * 3 + 2]!,
								];
								hitShading.set(0, 0, 0);
								for (let k = 0; k < 3; k += 1) {
									const id = ids[k]!;
									const w = weights.getComponent(k);
									hitShading.x += normalAttribute.values[id * 3]! * w;
									hitShading.y += normalAttribute.values[id * 3 + 1]! * w;
									hitShading.z += normalAttribute.values[id * 3 + 2]! * w;
								}
								if (hitShading.lengthSq() > 0) {
									hitShading.normalize();
									if (hitShading.dot(hitNormal) < 0) hitShading.negate();
								} else hitShading.copy(hitNormal);
							}
						}
						best = {
							distance,
							point: point.toArray(),
							geometricNormal: hitNormal.toArray(),
							shadingNormal: hitShading.toArray(),
							triangle: branchBase + face,
						};
						bestDistance = distance;
						return false;
					},
				);
				branchBase += primitive.triangleCount;
			}
			return best;
		};
		return {
			...(mesh.data.analytic?.kind === 'sphere'
				? {
						analytic: {
							kind: 'sphere',
							center: [0, 0, 0],
							radius: ANALYTIC_RADIUS,
						} as const,
					}
				: {}),
			triangles,
			cast: exactCast ?? meshCast,
			bounds: {
				min: mesh.bounds.min.toArray() as [number, number, number],
				max: mesh.bounds.max.toArray() as [number, number, number],
			},
		};
	}

	/** Prepare an object-local exit table synchronously (tests / probes). */
	solidExitTable(
		meshKey: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
	): SolidExitTable | null {
		const input = this.#solidInput(meshKey, medium, materialIndices);
		if (input === null) return null;
		return buildSolidExitTable({ mesh: meshKey, medium, materialIndices, ...input });
	}

	/** Cooperative worker path: checks cancellation and yields between slices. */
	async solidExitTableCooperative(
		meshKey: string,
		medium: SolidMedium,
		materialIndices: readonly number[],
		options: SolidExitBuildOptions = {},
	): Promise<SolidExitTable | null> {
		const input = this.#solidInput(meshKey, medium, materialIndices);
		if (input === null) return null;
		if (options.signal?.aborted || options.cancelled?.()) return null;
		return buildSolidExitTableCooperative(
			{ mesh: meshKey, medium, materialIndices, ...input },
			options,
		);
	}

	current(epoch: Epoch) {
		return sameEpoch(this.#epoch, epoch);
	}

	/** An update that installs this scene afresh, over the same arrays; `null` before an install. */
	whole(): Update | null {
		if (!this.#epoch) return null;
		return {
			epoch: this.#epoch,
			meshes: [...this.#meshes.values()].map(({ data }) => data),
			materials: [...this.#materials.values()],
			changed: [...this.#occurrences.values()].map(({ record }) => record),
			moved: [],
			removed: [],
			unqualified: this.#unqualified,
			apertures: this.#apertures,
		};
	}

	/** The accepted source/asset generation this resident scene was installed from. */
	epoch(): Epoch | null {
		return this.#epoch;
	}

	/** Build bounded upload batches before the atomic install commit. */
	stageMeshes(
		meshes: readonly MeshBytes[],
	): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
		try {
			for (const mesh of meshes) {
				if (this.#stagedMeshes.has(mesh.key)) continue;
				this.#stagedMeshes.set(mesh.key, {
					mesh: buildMesh(mesh),
					bytes: meshUploadBytes(mesh),
				});
			}
			return { ok: true };
		} catch (error) {
			this.#stagedMeshes.clear();
			return {
				ok: false,
				reason: error instanceof Error ? error.message : 'invalid-staged-mesh',
			};
		}
	}

	discardStaged(): void {
		this.#stagedMeshes.clear();
	}

	/** Each successful acceptance replaces the prior lease. Failed installs have no readable epoch. */
	install(update: Update, stagedMeshKeys?: { readonly keys: readonly string[] }): Install {
		const { epoch } = update;
		const staged = new Map(this.#stagedMeshes);
		this.#stagedMeshes.clear();
		if (epoch.acceptance <= this.#latestAcceptance)
			return { status: 'superseded', epoch, reason: 'obsolete-acceptance' };
		this.#latestAcceptance = epoch.acceptance;
		const previousEpoch = this.#epoch;
		this.#epoch = null;
		const start = performance.now();
		try {
			const sameProject = previousEpoch !== null && previousEpoch.project === epoch.project;
			const meshes = sameProject ? new Map(this.#meshes) : new Map<string, Mesh>();
			const materials = sameProject ? new Map(this.#materials) : new Map<string, OpticalMaterial>();
			const next = sameProject
				? new Map<string, BuiltOccurrence>(
						[...this.#occurrences].map(([path, occurrence]) => [path, { ...occurrence }] as const),
					)
				: new Map<string, BuiltOccurrence>();
			let meshInstalls = 0;
			const before = opticalAccelerationStore.stats('v1');
			let stagedUploadBytes = 0;
			if (stagedMeshKeys !== undefined) {
				for (const key of stagedMeshKeys.keys) {
					const entry = staged.get(key);
					if (entry === undefined) throw new Error('missing-staged-mesh');
					stagedUploadBytes += entry.bytes;
					if (meshes.has(key)) continue;
					meshes.set(key, entry.mesh);
					meshInstalls += 1;
				}
			}
			for (const mesh of update.meshes) {
				if (meshes.has(mesh.key)) continue;
				const prepared = staged.get(mesh.key);
				meshes.set(mesh.key, prepared?.mesh ?? buildMesh(mesh));
				stagedUploadBytes += prepared?.bytes ?? 0;
				meshInstalls += 1;
			}
			const after = opticalAccelerationStore.stats('v1');
			// A tree is built only when the store had no coverage-equal resident
			// entry; every other range install is a reuse of one tree.
			const blasBuilds = after.builds - before.builds;
			const blasReuses = after.reuses - before.reuses;
			const planes = residentCoveragePlanes(materials.values());
			for (const material of update.materials) {
				if (![0, 1, 2].includes(material.side)) throw new Error('invalid-material-side');
				if (material.surface.kind === 'dielectric' && !validMedium(material.surface.medium))
					throw new Error('invalid-solid-medium');
				if (
					material.surface.kind === 'thin-sheet' &&
					material.surface.transmission.some(
						(value) => !Number.isFinite(value) || value < 0 || value > 1,
					)
				)
					throw new Error('invalid-sheet-transmission');
				materials.set(material.id, internCoverage(material, planes));
			}
			let topology = !sameProject;
			const transitions: OccurrenceBoundsChange[] = [];
			for (const path of update.removed) {
				const previous = next.get(path);
				if (!previous) continue;
				transitions.push({ path, previous: plainBounds(previous.bounds), current: null });
				topology = next.delete(path) || topology;
			}
			const boundsChanged: { path: string; bounds: Box3 }[] = [];
			const changed = [...update.changed];
			for (const move of update.moved) {
				const previous = next.get(move.path);
				if (!previous) throw new Error('unknown-occurrence-motion');
				changed.push({ ...previous.record, world: move.world });
			}
			for (const record of changed) {
				const mesh = meshes.get(record.mesh);
				if (!mesh) throw new Error('missing-mesh');
				const previous = next.get(record.path);
				const occurrence = buildOccurrence(record, mesh, materials, previous?.bounds);
				next.set(record.path, occurrence);
				transitions.push({
					path: record.path,
					previous: plainBounds(occurrence.previousBounds),
					current: plainBounds(occurrence.bounds),
				});
				if (!previous || previous.mesh !== mesh) topology = true;
				if (previous && !previous.bounds.equals(occurrence.bounds))
					boundsChanged.push({ path: record.path, bounds: occurrence.bounds });
			}

			const liveMeshes = new Map<string, Mesh>();
			const liveMaterials = new Map<string, OpticalMaterial>();
			for (const { record, mesh, materials: resolved } of next.values()) {
				liveMeshes.set(record.mesh, mesh);
				for (const material of resolved) if (material) liveMaterials.set(material.id, material);
			}
			const textureBytes = coverageByteLength(liveMaterials.values());
			if (textureBytes > MAX_OPTICAL_COVERAGE_BYTES) throw new Error('optical-coverage-budget');
			let tlasBuilds = 0;
			let nodesRefit = 0;
			const rebuild = () => {
				tlasBuilds++;
				return buildOccurrenceTree([...next].map(([path, { bounds }]) => ({ path, bounds })));
			};
			const solids = admitSolids(next);
			for (const occurrence of next.values()) freezePublishedOccurrence(occurrence);
			const apertures = update.apertures ?? [];
			for (const aperture of apertures)
				if (!validAperture(aperture)) throw new Error('invalid-aperture');
			let index = this.#index;
			if (topology) index = rebuild();
			else if (boundsChanged.length) {
				nodesRefit = index.refit(boundsChanged);
				if (index.cost() >= 2 * index.baseline && index.cost() > 0) index = rebuild();
			}
			const sum = <T>(items: Iterable<T>, bytes: (item: T) => number) => {
				let total = 0;
				for (const item of items) total += bytes(item);
				return total;
			};
			this.#meshes = liveMeshes;
			this.#materials = liveMaterials;
			this.#occurrences = next;
			this.#index = index;
			this.#unqualified = Object.freeze([...update.unqualified]);
			this.#apertures = Object.freeze([...apertures]);
			this.#epoch = epoch;
			return {
				status: 'installed',
				epoch,
				bounds: transitions,
				solids,
				work: {
					occurrenceRecords: changed.length,
					transformRecords: update.moved.length,
					removedRecords: update.removed.length,
					meshInstalls,
					blasBuilds,
					blasReuses,
					geometryBytes: sum(liveMeshes.values(), (mesh) => mesh.bytes),
					textureBytes,
					textureUploadBytes: coverageByteLength(update.materials),
					meshUploadBytes: stagedUploadBytes + sum(update.meshes, meshUploadBytes),
					blasBytes: sum(liveMeshes.values(), (mesh) => mesh.accelerationBytes),
					tlasNodes: index.nodes,
					tlasBytes: index.numericBytes,
					nodesRefit,
					tlasBuilds,
					tlasCost: index.cost(),
					milliseconds: performance.now() - start,
				},
			};
		} catch (error) {
			return {
				status: 'refused',
				epoch,
				reason: error instanceof Error ? error.message : 'invalid-snapshot',
			};
		}
	}
}
