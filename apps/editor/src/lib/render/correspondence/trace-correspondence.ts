/**
 * S1 · trace-hit correspondence on the qualified BV1 indirect convention.
 *
 * A packed GPU hit names an occurrence (`objectIndex`), a traversal slot
 * (`indices.w`) and barycentrics weighting the slot triangle's corners in
 * index order. The slot resolves to an owned triangle exactly once through
 * the tree's own order; the owned primitive (`trace-primitive.ts`) then names
 * the original triangle, its draw range and its material. The surface owner
 * answers the original triangle; nothing reads identity from the BVH and
 * nothing reconstructs it from positions.
 *
 * Two parities are kept apart: `transformParity` is the sign of the
 * occurrence transform alone (it reverses world winding); the chart-frame
 * parity is the sign of `(∂P/∂a × ∂P/∂b) · n` and composes the owner's
 * intrinsic chart parity with the transform parity.
 *
 * The side table is plain typed arrays and interned records; nothing here is
 * serialized.
 */
import { validBarycentric } from '@portfolio/geometry-core';
import {
	determinant3,
	validSlotOrder,
	validTransform,
	type Matrix4Elements,
	type OwnedTracePrimitive,
} from './trace-primitive';

export type { Matrix4Elements } from './trace-primitive';
type Vec3 = readonly [number, number, number];

export type SurfaceOwner = 'layout' | 'form' | 'import';

/** Construction directions an owner reports at the point. */
export type SurfaceHints = {
	readonly defined: readonly string[];
	readonly extrusionAxis?: Vec3;
	readonly segment?: {
		readonly key: number | string;
		readonly interval: readonly [number, number];
	};
	/** Unit authored turning axis of a revolved role. */
	readonly turningAxis?: Vec3;
	/** Keyed meridian segment of a revolved role: identity and `s` interval. */
	readonly meridian?: {
		readonly key: number | string;
		readonly index: number;
		readonly interval: readonly [number, number];
	};
	/** `θ` period in radians for a revolved role. */
	readonly anglePeriod?: number;
	/** `degenerate` exactly on the turning axis, where an angle has no direction. */
	readonly azimuthal?: 'defined' | 'degenerate';
	readonly provenance?: string;
};

type SurfaceFrame = {
	readonly owner: SurfaceOwner;
	/** Persistent role key, or a revision-scoped key for a revision-local answer. */
	readonly roleKey: string;
	readonly chartKind: string;
	/** The authored side the triangle presents, e.g. `left`, `outward`, `underside`. */
	readonly orientedSide: string;
	readonly intrinsic: readonly [number, number];
	/** Definition-local position, outward normal and first derivatives. */
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly dPda: Vec3;
	readonly dPdb: Vec3;
	/** Sign of `(∂P/∂a × ∂P/∂b) · normal` in the definition frame. */
	readonly chartParity: 1 | -1;
	readonly hints: SurfaceHints;
};

/** The owner's answer for one original triangle and barycentric. */
export type SurfaceAnswer =
	| ({ readonly kind: 'persistent' } & SurfaceFrame)
	/** An evaluable triangle chart whose identity never outlives the revision. */
	| ({ readonly kind: 'revision-local' } & SurfaceFrame)
	| { readonly kind: 'refused'; readonly owner: SurfaceOwner; readonly code: string };

export type SurfaceEvaluator = (
	sourceTriangle: number,
	barycentric: readonly [number, number, number],
	materialIndex: number,
) => SurfaceAnswer;

export type TraceOccurrence = {
	readonly instancePath: string;
	readonly meshRevision: string;
	/** Evaluator identity, e.g. `geometry-core/form-chart/1`. */
	readonly evaluator: string;
	readonly primitive: OwnedTracePrimitive;
	/** Slot → owned triangle, from `opticalBvhSlotOrder`. */
	readonly slotOrder: Uint32Array;
	readonly matrixWorld: Matrix4Elements;
	readonly transformParity: 1 | -1;
	readonly evaluate: SurfaceEvaluator;
};

export type TraceOccurrenceRefusal = {
	readonly kind: 'refused';
	readonly code: 'invalid-slot-order' | 'invalid-transform';
};

/** Validate the slot order and transform once per occurrence. */
export function prepareTraceOccurrence(
	input: Omit<TraceOccurrence, 'transformParity'>,
): TraceOccurrence | TraceOccurrenceRefusal {
	if (!validSlotOrder(input.slotOrder, input.primitive.triangleCount))
		return { kind: 'refused', code: 'invalid-slot-order' };
	if (!validTransform(input.matrixWorld)) return { kind: 'refused', code: 'invalid-transform' };
	return { ...input, transformParity: determinant3(input.matrixWorld) < 0 ? -1 : 1 };
}

export type PackedTraceHit = {
	readonly objectIndex: number;
	readonly slot: number;
	readonly barycentric: readonly [number, number, number];
};

export type TraceHitRecord = {
	readonly objectIndex: number;
	readonly instancePath: string;
	readonly meshRevision: string;
	readonly evaluator: string;
	readonly slot: number;
	/** Revision-local identities: never persisted. */
	readonly ownedTriangle: number;
	readonly rangeIndex: number;
	readonly sourceTriangle: number;
	readonly materialIndex: number;
	readonly barycentric: readonly [number, number, number];
	readonly answer: SurfaceAnswer;
	readonly localToWorld: Matrix4Elements;
	/** Sign of the occurrence transform alone; −1 reverses world winding. */
	readonly transformParity: 1 | -1;
	/** World chart-frame parity: chart parity composed with transform parity. */
	readonly worldChartParity: 1 | -1 | null;
	readonly worldPosition: Vec3 | null;
	readonly worldNormal: Vec3 | null;
	readonly worldDPda: Vec3 | null;
	readonly worldDPdb: Vec3 | null;
};

export type TraceRefusal = {
	readonly kind: 'refused';
	readonly code: 'unknown-occurrence' | 'slot-out-of-range' | 'bad-barycentric';
};

const linear = (m: Matrix4Elements, v: Vec3): Vec3 => [
	m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
	m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
	m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];
const affine = (m: Matrix4Elements, v: Vec3): Vec3 => {
	const [x, y, z] = linear(m, v);
	return [x + m[12]!, y + m[13]!, z + m[14]!];
};

/** Normal by the inverse transpose (signed cofactor form), renormalised. */
function transformNormal(m: Matrix4Elements, n: Vec3): Vec3 {
	const [a, b, c, d, e, f, g, h, i] = [
		m[0]!,
		m[4]!,
		m[8]!,
		m[1]!,
		m[5]!,
		m[9]!,
		m[2]!,
		m[6]!,
		m[10]!,
	];
	const cof = [
		[e * i - f * h, f * g - d * i, d * h - e * g],
		[c * h - b * i, a * i - c * g, b * g - a * h],
		[b * f - c * e, c * d - a * f, a * e - b * d],
	];
	const sign = Math.sign(determinant3(m)) || 1;
	const out = [0, 1, 2].map(
		(row) => sign * (cof[row]![0]! * n[0] + cof[row]![1]! * n[1] + cof[row]![2]! * n[2]),
	);
	const length = Math.hypot(...out) || 1;
	return out.map((value) => value / length) as unknown as Vec3;
}

export function resolveTraceHit(
	occurrences: readonly TraceOccurrence[],
	hit: PackedTraceHit,
): TraceHitRecord | TraceRefusal {
	const occurrence = Number.isInteger(hit.objectIndex) ? occurrences[hit.objectIndex] : undefined;
	if (occurrence === undefined) return { kind: 'refused', code: 'unknown-occurrence' };
	const { primitive } = occurrence;
	if (!Number.isInteger(hit.slot) || !(hit.slot >= 0 && hit.slot < primitive.triangleCount))
		return { kind: 'refused', code: 'slot-out-of-range' };
	if (!validBarycentric(hit.barycentric)) return { kind: 'refused', code: 'bad-barycentric' };
	// Exactly one resolution: the slot order already is slot → owned triangle.
	const ownedTriangle = occurrence.slotOrder[hit.slot]!;
	const sourceTriangle = primitive.sourceTriangle[ownedTriangle]!;
	const materialIndex = primitive.materialIndex[ownedTriangle]!;
	const answer = occurrence.evaluate(sourceTriangle, hit.barycentric, materialIndex);
	const m = occurrence.matrixWorld;
	const framed = answer.kind === 'refused' ? null : answer;
	return {
		objectIndex: hit.objectIndex,
		instancePath: occurrence.instancePath,
		meshRevision: occurrence.meshRevision,
		evaluator: occurrence.evaluator,
		slot: hit.slot,
		ownedTriangle,
		rangeIndex: primitive.rangeIndex[ownedTriangle]!,
		sourceTriangle,
		materialIndex,
		barycentric: hit.barycentric,
		answer,
		localToWorld: m,
		transformParity: occurrence.transformParity,
		worldChartParity: framed ? ((framed.chartParity * occurrence.transformParity) as 1 | -1) : null,
		worldPosition: framed ? affine(m, framed.position) : null,
		worldNormal: framed ? transformNormal(m, framed.normal) : null,
		worldDPda: framed ? linear(m, framed.dPda) : null,
		worldDPdb: framed ? linear(m, framed.dPdb) : null,
	};
}

/** Interns repeated strings (instance paths, role keys) to dense ids. */
export class RecordIntern {
	readonly #ids = new Map<string, number>();
	readonly values: string[] = [];
	id(value: string): number {
		let id = this.#ids.get(value);
		if (id === undefined) {
			id = this.values.length;
			this.values.push(value);
			this.#ids.set(value, id);
		}
		return id;
	}
}

/** Answer kind codes of `PackedTraceRecords.kind`. */
export const PACKED_KIND = { persistent: 0, 'revision-local': 1, refused: 2 } as const;
const NONE = 0xffffffff;

export type PackedTraceRecords = {
	readonly instances: readonly string[];
	readonly roles: readonly string[];
	readonly chartKinds: readonly string[];
	readonly sides: readonly string[];
	readonly evaluators: readonly string[];
	readonly instance: Uint32Array;
	readonly objectIndex: Uint32Array;
	readonly evaluator: Uint32Array;
	readonly triangle: Uint32Array;
	readonly ownedTriangle: Uint32Array;
	readonly material: Int32Array;
	readonly kind: Uint8Array;
	/** Interned role key (persistent or revision-scoped), or 0xffffffff when refused. */
	readonly role: Uint32Array;
	readonly chartKind: Uint32Array;
	readonly side: Uint32Array;
	readonly barycentric: Float64Array;
	readonly intrinsic: Float64Array;
	readonly position: Float64Array;
	readonly normal: Float64Array;
	readonly dPda: Float64Array;
	readonly dPdb: Float64Array;
	readonly transformParity: Int8Array;
	/** World chart-frame parity, 0 when refused. */
	readonly chartParity: Int8Array;
};

/** Bulk form: interned strings plus packed typed arrays. */
export function packTraceRecords(records: readonly TraceHitRecord[]): PackedTraceRecords {
	const intern = {
		instances: new RecordIntern(),
		roles: new RecordIntern(),
		chartKinds: new RecordIntern(),
		sides: new RecordIntern(),
		evaluators: new RecordIntern(),
	};
	const count = records.length;
	const vectors = (width: number) => new Float64Array(count * width).fill(Number.NaN);
	const packed = {
		instance: new Uint32Array(count),
		objectIndex: new Uint32Array(count),
		evaluator: new Uint32Array(count),
		triangle: new Uint32Array(count),
		ownedTriangle: new Uint32Array(count),
		material: new Int32Array(count),
		kind: new Uint8Array(count),
		role: new Uint32Array(count).fill(NONE),
		chartKind: new Uint32Array(count).fill(NONE),
		side: new Uint32Array(count).fill(NONE),
		barycentric: vectors(3),
		intrinsic: vectors(2),
		position: vectors(3),
		normal: vectors(3),
		dPda: vectors(3),
		dPdb: vectors(3),
		transformParity: new Int8Array(count),
		chartParity: new Int8Array(count),
	};
	records.forEach((record, index) => {
		packed.instance[index] = intern.instances.id(`${record.instancePath}@${record.meshRevision}`);
		packed.objectIndex[index] = record.objectIndex;
		packed.evaluator[index] = intern.evaluators.id(record.evaluator);
		packed.triangle[index] = record.sourceTriangle;
		packed.ownedTriangle[index] = record.ownedTriangle;
		packed.material[index] = record.materialIndex;
		packed.kind[index] = PACKED_KIND[record.answer.kind];
		packed.barycentric.set(record.barycentric, index * 3);
		packed.transformParity[index] = record.transformParity;
		packed.chartParity[index] = record.worldChartParity ?? 0;
		const answer = record.answer;
		if (answer.kind === 'refused') return;
		packed.role[index] = intern.roles.id(answer.roleKey);
		packed.chartKind[index] = intern.chartKinds.id(answer.chartKind);
		packed.side[index] = intern.sides.id(answer.orientedSide);
		packed.intrinsic.set(answer.intrinsic, index * 2);
		packed.position.set(record.worldPosition!, index * 3);
		packed.normal.set(record.worldNormal!, index * 3);
		packed.dPda.set(record.worldDPda!, index * 3);
		packed.dPdb.set(record.worldDPdb!, index * 3);
	});
	return {
		instances: intern.instances.values,
		roles: intern.roles.values,
		chartKinds: intern.chartKinds.values,
		sides: intern.sides.values,
		evaluators: intern.evaluators.values,
		...packed,
	};
}
