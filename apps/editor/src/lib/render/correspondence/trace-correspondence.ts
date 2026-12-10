/**
 * S1 · trace-hit correspondence on the qualified BV1 indirect convention.
 *
 * A packed GPU hit names an occurrence (`objectIndex`), a traversal slot
 * (`indices.w`) and barycentrics weighting the slot triangle's corners in
 * index order. The slot resolves to the original triangle exactly once through
 * the tree's own order; the indirect root has one group, so the material group
 * and surface role come from this side table keyed by the original triangle,
 * never from the BVH. Each occurrence traces an owned primitive holding only
 * its active draw range, so the source draw indices stay intact and a
 * triangle outside the range can never be hit.
 *
 * The side table is plain typed arrays and interned records; nothing here is
 * serialized and nothing reconstructs identity from positions.
 */

/** Column-major 4×4, as Three's `Matrix4.elements`. */
export type Matrix4Elements = readonly number[];
type Vec3 = readonly [number, number, number];

/** The owner's answer for one source triangle and barycentric. */
export type SurfaceAnswer =
	| {
			readonly kind: 'persistent';
			/** Definition-level persistent role, e.g. a Layout surface key. */
			readonly roleKey: string;
			readonly chartKind: string;
			readonly intrinsic: readonly [number, number];
			/** Definition-local position, normal and first derivatives. */
			readonly position: Vec3;
			readonly normal: Vec3;
			readonly dPda: Vec3;
			readonly dPdb: Vec3;
	  }
	| { readonly kind: 'revision-local'; readonly position: Vec3; readonly normal: Vec3 }
	| { readonly kind: 'refused'; readonly code: string };

export type TraceOccurrence = {
	readonly instancePath: string;
	readonly meshRevision: string;
	/** First source triangle of the active draw range. */
	readonly rangeStart: number;
	readonly triangleCount: number;
	/** Slot → triangle of the owned primitive, from `opticalBvhSlotOrder`. */
	readonly slotOrder: Uint32Array;
	/** Material group per source triangle. */
	readonly materialGroups: Int32Array;
	readonly matrixWorld: Matrix4Elements;
	readonly evaluate: (
		sourceTriangle: number,
		barycentric: readonly [number, number, number],
	) => SurfaceAnswer;
};

export type PackedTraceHit = {
	readonly objectIndex: number;
	readonly slot: number;
	readonly barycentric: readonly [number, number, number];
};

export type TraceHitRecord = {
	readonly instancePath: string;
	readonly meshRevision: string;
	/** Revision-local triangle identity: never persisted. */
	readonly sourceTriangle: number;
	readonly barycentric: readonly [number, number, number];
	readonly materialGroup: number;
	/** −1 when the occurrence transform mirrors (winding reverses in world). */
	readonly parity: 1 | -1;
	readonly answer: SurfaceAnswer;
	readonly worldPosition: Vec3 | null;
	readonly worldNormal: Vec3 | null;
	readonly worldDPda: Vec3 | null;
	readonly worldDPdb: Vec3 | null;
};

export type TraceRefusal = {
	readonly kind: 'refused';
	readonly code: 'unknown-occurrence' | 'slot-out-of-range' | 'bad-barycentric';
};

/**
 * Copy the active draw range into an owned index primitive. The source index
 * array is never modified; the owned primitive's triangle `t` is source
 * triangle `rangeStart + t`.
 */
export function ownedRangeIndices(
	indices: ArrayLike<number>,
	drawStart: number,
	drawCount: number,
): { readonly indices: Uint32Array; readonly rangeStart: number } {
	const start = Math.max(0, drawStart - (drawStart % 3));
	const end = Math.min(
		indices.length,
		Number.isFinite(drawCount) ? drawStart + drawCount : indices.length,
	);
	const count = Math.max(0, end - start - ((end - start) % 3));
	const owned = new Uint32Array(count);
	for (let index = 0; index < count; index += 1) owned[index] = indices[start + index]!;
	return { indices: owned, rangeStart: start / 3 };
}

const linear = (m: Matrix4Elements, v: Vec3): Vec3 => [
	m[0]! * v[0] + m[4]! * v[1] + m[8]! * v[2],
	m[1]! * v[0] + m[5]! * v[1] + m[9]! * v[2],
	m[2]! * v[0] + m[6]! * v[1] + m[10]! * v[2],
];
const affine = (m: Matrix4Elements, v: Vec3): Vec3 => {
	const [x, y, z] = linear(m, v);
	return [x + m[12]!, y + m[13]!, z + m[14]!];
};

function determinant(m: Matrix4Elements): number {
	return (
		m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
		m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
		m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!)
	);
}

/** Normal by the inverse transpose (cofactor form), renormalised. */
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
	const sign = Math.sign(determinant(m)) || 1;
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
	const occurrence = occurrences[hit.objectIndex];
	if (occurrence === undefined) return { kind: 'refused', code: 'unknown-occurrence' };
	if (!(hit.slot >= 0 && hit.slot < occurrence.triangleCount) || !Number.isInteger(hit.slot))
		return { kind: 'refused', code: 'slot-out-of-range' };
	const sum = hit.barycentric[0] + hit.barycentric[1] + hit.barycentric[2];
	if (!hit.barycentric.every(Number.isFinite) || Math.abs(sum - 1) > 1e-6)
		return { kind: 'refused', code: 'bad-barycentric' };
	// Exactly one resolution: the slot order already is slot → original.
	const sourceTriangle = occurrence.rangeStart + occurrence.slotOrder[hit.slot]!;
	const answer = occurrence.evaluate(sourceTriangle, hit.barycentric);
	const m = occurrence.matrixWorld;
	const persistent = answer.kind === 'persistent' ? answer : null;
	return {
		instancePath: occurrence.instancePath,
		meshRevision: occurrence.meshRevision,
		sourceTriangle,
		barycentric: hit.barycentric,
		materialGroup: occurrence.materialGroups[sourceTriangle] ?? -1,
		parity: determinant(m) < 0 ? -1 : 1,
		answer,
		worldPosition: answer.kind === 'refused' ? null : affine(m, answer.position),
		worldNormal: answer.kind === 'refused' ? null : transformNormal(m, answer.normal),
		worldDPda: persistent ? linear(m, persistent.dPda) : null,
		worldDPdb: persistent ? linear(m, persistent.dPdb) : null,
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

export type PackedTraceRecords = {
	readonly instances: readonly string[];
	readonly roles: readonly string[];
	readonly instance: Uint32Array;
	readonly triangle: Uint32Array;
	/** Interned persistent role, or 0xffffffff for revision-local / refused. */
	readonly role: Uint32Array;
	readonly intrinsic: Float64Array;
	readonly position: Float64Array;
	readonly normal: Float64Array;
	readonly parity: Int8Array;
};

/** Bulk form: interned strings plus packed typed arrays. */
export function packTraceRecords(records: readonly TraceHitRecord[]): PackedTraceRecords {
	const instances = new RecordIntern();
	const roles = new RecordIntern();
	const count = records.length;
	const packed = {
		instance: new Uint32Array(count),
		triangle: new Uint32Array(count),
		role: new Uint32Array(count).fill(0xffffffff),
		intrinsic: new Float64Array(count * 2).fill(Number.NaN),
		position: new Float64Array(count * 3).fill(Number.NaN),
		normal: new Float64Array(count * 3).fill(Number.NaN),
		parity: new Int8Array(count),
	};
	records.forEach((record, index) => {
		packed.instance[index] = instances.id(`${record.instancePath}@${record.meshRevision}`);
		packed.triangle[index] = record.sourceTriangle;
		packed.parity[index] = record.parity;
		if (record.answer.kind === 'persistent') {
			packed.role[index] = roles.id(record.answer.roleKey);
			packed.intrinsic.set(record.answer.intrinsic, index * 2);
		}
		if (record.worldPosition) packed.position.set(record.worldPosition, index * 3);
		if (record.worldNormal) packed.normal.set(record.worldNormal, index * 3);
	});
	return { instances: instances.values, roles: roles.values, ...packed };
}
