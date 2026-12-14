/**
 * S2 · shared evaluated geometry, intrinsic frame tables and acceleration.
 *
 * T5's definition source is the only authority for a native assembly's bodies.
 * This module evaluates it once per **exact definition content** and shares, for
 * every placed occurrence of that content:
 *
 * - the evaluated definition (drawn members, resolved ports, contact);
 * - one canonical `FormMesh` per leaf body, through the editor's existing form
 *   cache, so an identical pin never evaluates twice;
 * - the intrinsic frame table (one chart per triangle, keyed by surface role)
 *   built once per mesh and reused by every reader — correspondence, material
 *   frames and trace hits;
 * - the LF6/S1 acceleration (owned primitive, BVH and slot order) per leaf.
 *
 * Occurrence-specific facts are deliberately **not** shared: a placed root keeps
 * its own transform, path, material lease and lighting. `traceOccurrenceOf`
 * composes a fresh occurrence over the shared acceleration, so two identical
 * bays share every buffer and every BVH node while each keeps its own identity.
 *
 * The cache is bounded and keyed by exact canonical content, never by a hash.
 * Eviction costs a re-evaluation, never correctness. Nothing here is serialized.
 */
import { BufferAttribute, BufferGeometry } from 'three';
import {
	type FormChartFrame,
	type FormMesh,
	type FormTriangleChart,
	type RevolveTriangleChart,
	formTriangleChart,
	revolveTriangleChart,
} from '@portfolio/geometry-core';
import {
	objectDefinitionContentKey,
	objectMemberUses,
	type ObjectComponent,
	type ObjectDefinition,
	type ObjectMemberFrame,
	type ObjectMemberPath,
	type ObjectMemberUse,
} from '@portfolio/project-model/scene-planning';
import { evaluatedDefinitionOf } from '$lib/content/definition-evaluation';
import { evaluateFormMesh, formEvaluationKey } from '$lib/content/form-evaluation';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import {
	accelerationClaimOf,
	opticalAccelerationOf,
	opticalAccelerationStore,
	type OpticalAcceleration,
} from '$lib/render/optics/acceleration';
import type { buildOpticalMeshBVH } from '$lib/render/bvh-adapter';
import {
	prepareTraceOccurrence,
	type SurfaceEvaluator,
	type TraceOccurrence,
	type TraceOccurrenceRefusal,
} from './correspondence/trace-correspondence';
import {
	activeTraceRanges,
	ownedTracePrimitive,
	type Matrix4Elements,
	type OwnedTracePrimitive,
} from './correspondence/trace-primitive';

/** Highest number of distinct definitions retained before the oldest is evicted. */
export const DEFINITION_EVALUATION_CACHE_LIMIT = 64;
/** Highest number of distinct leaf bodies retained before the oldest is evicted. */
export const DEFINITION_SURFACE_CACHE_LIMIT = 512;

/** One leaf body's evaluated surface, shared by every identical pin. */
export type MemberSurface =
	| {
			readonly kind: 'extrude';
			readonly formKey: string;
			readonly mesh: FormMesh;
			readonly frame: FormChartFrame;
	  }
	| {
			readonly kind: 'revolve';
			readonly formKey: string;
			readonly mesh: FormMesh;
	  };

export type MemberChart = FormTriangleChart | RevolveTriangleChart;

export type MemberSurfaceTable = {
	readonly surface: MemberSurface;
	/** One chart per evaluated triangle, in triangle order; null when refused. */
	readonly charts: readonly MemberChart[] | null;
};

/** One evaluated member of a definition, with its definition-local frame. */
export type EvaluatedMember = {
	readonly path: ObjectMemberPath;
	readonly memberId: string;
	readonly role: 'literal' | 'repeat-member';
	readonly repeatId?: string;
	readonly ordinal?: number;
	readonly suppressed: boolean;
	readonly frame: ObjectMemberFrame;
	readonly surface: MemberSurfaceTable | null;
};

export type EvaluatedDefinition = {
	readonly contentKey: string;
	readonly members: readonly EvaluatedMember[];
	/** Lowest local Y of every drawn member, or null when nothing is drawn. */
	readonly contactMinY: number | null;
	/** The accepted definition revision this evaluation belongs to, when known. */
	readonly revision?: string;
};

export type DefinitionGeometryStats = {
	readonly surfacesEvaluated: number;
	readonly surfacesReused: number;
	readonly chartTablesBuilt: number;
	readonly chartTablesReused: number;
	readonly accelerationsBuilt: number;
	readonly accelerationsReused: number;
};

type DefinitionBase = Omit<EvaluatedDefinition, 'revision'>;
/** The content-derived evaluation only; a revision is supplied per request. */
const definitionCache = new Map<string, DefinitionBase | null>();
const surfaceCache = new Map<string, MemberSurface>();
const chartCache = new WeakMap<FormMesh, readonly MemberChart[] | null>();

let counters = emptyCounters();

function emptyCounters(): Mutable<DefinitionGeometryStats> {
	return {
		surfacesEvaluated: 0,
		surfacesReused: 0,
		chartTablesBuilt: 0,
		chartTablesReused: 0,
		accelerationsBuilt: 0,
		accelerationsReused: 0,
	};
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Diagnostics: the work this module avoided. */
export function definitionGeometryStats(): DefinitionGeometryStats {
	// Acceleration is owned by the optical world, so its working counts come
	// from this module's own traffic, not from a second cache here.
	const acceleration = opticalAccelerationStore.stats('s2');
	return {
		...counters,
		accelerationsBuilt: acceleration.builds,
		// A view hit is reuse too: the tree did not move, only the small record.
		accelerationsReused: counters.accelerationsReused + acceleration.reuses,
	};
}

/** Test and diagnostic hook: drop every retained evaluation. */
export function resetDefinitionGeometryCaches(): void {
	definitionCache.clear();
	surfaceCache.clear();
	// Only the view is dropped. The store owns residency, so its trees stay
	// until the LRU evicts them; a cleared view re-asks and reuses them.
	sharedAccelerations.clear();
	counters = emptyCounters();
}

function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number): T {
	cache.set(key, value);
	while (cache.size > limit) {
		const oldest = cache.keys().next();
		if (oldest.done === true) break;
		cache.delete(oldest.value);
	}
	return value;
}

/** The shared leaf body of one component or repeat template. */
export function memberSurfaceOf(leaf: ObjectComponent['leaf']): MemberSurface | null {
	const form = leaf.form;
	const formKey = formEvaluationKey(form);
	const hit = surfaceCache.get(formKey);
	if (hit !== undefined) {
		counters.surfacesReused += 1;
		return hit;
	}
	const mesh = evaluateFormMesh(form);
	if (mesh === null) return null;
	const surface: MemberSurface =
		form.generator.kind === 'revolve'
			? { kind: 'revolve', formKey, mesh }
			: {
					kind: 'extrude',
					formKey,
					mesh,
					frame: {
						plane: form.generator.plane,
						extent: form.generator.extent,
						scale: form.scale,
					},
				};
	counters.surfacesEvaluated += 1;
	return remember(surfaceCache, formKey, surface, DEFINITION_SURFACE_CACHE_LIMIT);
}

/** The profile-plane frame a Form reader needs; a turned body ignores it. */
export function memberFrame(surface: MemberSurface): FormChartFrame {
	return surface.kind === 'extrude'
		? surface.frame
		: { plane: 'plan', extent: 0, scale: [1, 1, 1] };
}

/**
 * The intrinsic frame table of one surface: one chart per evaluated triangle,
 * built once per mesh and shared by every occurrence and every reader.
 */
export function chartTableOf(surface: MemberSurface): MemberSurfaceTable['charts'] {
	const cached = chartCache.get(surface.mesh);
	if (cached !== undefined) {
		counters.chartTablesReused += 1;
		return cached;
	}
	const triangles = surface.mesh.indices.length / 3;
	const charts: MemberChart[] = [];
	let refused = false;
	for (let triangle = 0; triangle < triangles; triangle += 1) {
		const chart =
			surface.kind === 'revolve'
				? revolveTriangleChart(surface.mesh, triangle)
				: formTriangleChart(surface.mesh, surface.frame, triangle);
		if ('kind' in chart) {
			refused = true;
			break;
		}
		charts.push(chart);
	}
	const table = refused ? null : charts;
	counters.chartTablesBuilt += 1;
	chartCache.set(surface.mesh, table);
	return table;
}

/**
 * Evaluate one definition and its drawn members. The result is shared by every
 * placed occurrence of equal content; a caller must not mutate it.
 */
export function evaluatedDefinition(
	definition: ObjectDefinition,
	revision?: string,
): EvaluatedDefinition | null {
	const contentKey = objectDefinitionContentKey(definition);
	let base = definitionCache.get(contentKey);
	if (base === undefined) {
		const evaluated = evaluatedDefinitionOf(definition);
		if (evaluated === null) {
			remember(definitionCache, contentKey, null, DEFINITION_EVALUATION_CACHE_LIMIT);
			return null;
		}
		base = memberTableOf(contentKey, definition, evaluated);
		remember(definitionCache, contentKey, base, DEFINITION_EVALUATION_CACHE_LIMIT);
	}
	// The revision is the caller's accepted identity, never part of the shared
	// content-derived table: equal content under a new revision must report the
	// new revision, and an unversioned read must not poison a later one.
	return base === null ? null : revision === undefined ? base : { ...base, revision };
}

function memberTableOf(
	contentKey: string,
	definition: ObjectDefinition,
	evaluated: NonNullable<ReturnType<typeof evaluatedDefinitionOf>>,
): DefinitionBase {
	const uses = new Map<string, ObjectMemberUse>();
	for (const use of objectMemberUses(definition)) uses.set(use.memberId, use);
	const members: EvaluatedMember[] = [];
	for (const part of evaluated.parts) {
		const use = uses.get(part.id);
		if (use === undefined) continue;
		const surface = part.suppressed ? null : memberSurfaceOf(part.component.leaf);
		members.push({
			path: use.path,
			memberId: part.id,
			role: use.role,
			...(use.repeatId === undefined ? {} : { repeatId: use.repeatId }),
			...(use.ordinal === undefined ? {} : { ordinal: use.ordinal }),
			suppressed: part.suppressed,
			frame: use.frame,
			surface: surface === null ? null : { surface, charts: chartTableOf(surface) },
		});
	}
	const drawn = members.some((member) => member.surface !== null);
	return {
		contentKey,
		members,
		contactMinY: drawn ? evaluated.bounds.min[1] : null,
	} as DefinitionBase;
}

/** The evaluated member that owns one definition path, or null. */
export function memberAt(
	evaluated: EvaluatedDefinition,
	path: ObjectMemberPath,
): EvaluatedMember | null {
	return evaluated.members.find((member) => member.path === path) ?? null;
}

/* -------------------------------------------------------------------------- */
/* Acceleration                                                                */
/* -------------------------------------------------------------------------- */

export type SharedAcceleration = {
	readonly formKey: string;
	readonly primitive: OwnedTracePrimitive;
	readonly slotOrder: Uint32Array;
	readonly bvh: ReturnType<typeof buildOpticalMeshBVH>;
	/** The owned primitive's geometry, retained because the tree reads it. */
	readonly owned: BufferGeometry;
	/** The store record this view was built from; validated before every reuse. */
	readonly record: OpticalAcceleration;
};

const sharedAccelerations = new Map<string, SharedAcceleration | null>();

/**
 * The acceleration for one leaf body, keyed by the evaluated form content. Two
 * identical bays share every node; the occurrence is composed per use.
 *
 * The tree itself belongs to `opticalAccelerationStore`, the same owner V1's
 * optical world uses, so a body captured by V1 and traced here has one tree.
 * Only the small view over it is cached here; eviction of the optical entry
 * costs a rebuild, never correctness.
 */
export function sharedAcceleration(surface: MemberSurface): SharedAcceleration | null {
	const cached = sharedAccelerations.get(surface.formKey);
	if (cached !== undefined) {
		// The store owns residency. A view whose record is no longer the resident
		// entry is stale even if the tree object is still valid; re-ask.
		if (cached === null || opticalAccelerationStore.holds(cached.record)) {
			if (cached !== null) counters.accelerationsReused += 1;
			return cached;
		}
		sharedAccelerations.delete(surface.formKey);
	}
	let primitive: ReturnType<typeof ownedTracePrimitive>;
	let owned: BufferGeometry;
	let claim: ReturnType<typeof accelerationClaimOf>;
	try {
		const rendered = buildFormGeometry(surface.mesh, memberFrame(surface).plane);
		const index = rendered.getIndex();
		const position = rendered.getAttribute('position');
		const ranges = activeTraceRanges({
			indexCount: index ? index.count : position.count,
			drawRange: rendered.drawRange,
			// A native Form draws its whole index; the LF6 group policy adds nothing.
			groups: null,
		});
		if ('kind' in ranges) throw new Error(ranges.code);
		primitive = ownedTracePrimitive(index ? index.array : null, ranges);
		owned = new BufferGeometry();
		owned.setAttribute('position', position);
		owned.setIndex(new BufferAttribute(primitive.indices, 1));
		rendered.dispose();
		claim = accelerationClaimOf(
			{ positions: position.array, index: primitive.indices, ranges },
			primitive,
		);
	} catch {
		// An empty or unaligned range has no tree; remember the refusal.
		remember(sharedAccelerations, surface.formKey, null, DEFINITION_SURFACE_CACHE_LIMIT);
		return null;
	}
	// A coverage disagreement is a defect, not a refusal: let it surface.
	const acceleration: OpticalAcceleration = opticalAccelerationStore.intern(
		() => opticalAccelerationOf(owned, primitive, claim),
		claim,
		's2',
	);
	const shared: SharedAcceleration = {
		formKey: surface.formKey,
		primitive: acceleration.primitive,
		slotOrder: acceleration.slotOrder,
		bvh: acceleration.bvh,
		owned: acceleration.geometry,
		record: acceleration,
	};
	remember(sharedAccelerations, surface.formKey, shared, DEFINITION_SURFACE_CACHE_LIMIT);
	return shared;
}

/** Compose one occurrence over shared acceleration. Identity is per use. */
export function traceOccurrenceOf(
	shared: SharedAcceleration,
	input: {
		readonly instancePath: string;
		readonly meshRevision: string;
		readonly evaluator: string;
		readonly matrixWorld: Matrix4Elements;
		readonly evaluate: SurfaceEvaluator;
	},
): TraceOccurrence | TraceOccurrenceRefusal {
	return prepareTraceOccurrence({
		instancePath: input.instancePath,
		meshRevision: input.meshRevision,
		evaluator: input.evaluator,
		primitive: shared.primitive,
		slotOrder: shared.slotOrder,
		matrixWorld: input.matrixWorld,
		evaluate: input.evaluate,
	});
}
