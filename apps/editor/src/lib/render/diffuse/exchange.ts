/**
 * Patch set assembly and retained exchange rays.
 *
 * Every exchange ray is addressed by (seed, patch key, index): an area-uniform
 * point on the clipped patch and a cosine direction about that triangle's oriented
 * normal. The ray asks V1 for the incident path with one-sided backs blocking (the
 * LF shadow recipe), and is retained with its first-hit class, distance, segment
 * and escape transmission. A ray that crosses an admitted thin sheet before an
 * opaque hit is occluded for exchange: sheet transmission enters H0 once, never F.
 */
import { Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import { drainSteps } from '../optics/cooperative';
import { opacityAt } from '../optics/hit';
import { queryOpticalScene } from '../optics/query';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { OccurrenceBoundsChange, QueryResult } from '../optics/types';
import {
	componentAt,
	contactSplit,
	patchBounds,
	solidOf,
	touchingSolids,
	type ContactSplit,
	type Solid,
} from './contact';
import {
	occurrencePatches,
	occurrenceSignature,
	patchOfHit,
	type OccurrencePatches,
	type PatchGeometry,
} from './patches';
import { basis, cosineDirection, streamForKey, vec3 } from './random';
import type { PortalGuide } from './portal';
import { changedBoxes, type Box } from './retention';
import { BURIED, ESCAPE, G4_OWNED_SKY, NON_RECEIVING, OCCLUDED, REMOVED, UNCERTAIN } from './types';

/** Target code of a coverage-rejected sample: it casts nothing and counts in `cast` only. */
export const REJECTED = OCCLUDED - 100;

export type OccurrenceEntry = {
	local: OccurrencePatches;
	/** Global index of each local patch, −1 where a contact cut split it. */
	global: Int32Array;
	splits: Map<number, { split: ContactSplit; first: number }>;
};

export type PatchSet = {
	patches: PatchGeometry[];
	occurrences: Map<string, OccurrenceEntry>;
	index: Map<string, number>;
	/** Contact cuts by parent patch key (see contact.ts). */
	contacts: Map<string, ContactSplit>;
	h: number;
};

const meets = (a: Box, b: Box) =>
	[0, 1, 2].every((k) => a.min[k]! <= b.max[k]! && b.min[k]! <= a.max[k]!);

/**
 * Reuse every occurrence whose mesh, transform, patch size and material sides are
 * unchanged, and every contact decision whose patch no changed box meets.
 */
export function buildPatchSet(...input: Parameters<typeof patchSetSteps>) {
	return drainSteps(patchSetSteps(...input));
}

/** The same assembly, pausing after every occurrence and every patch tested for contact. */
export function* patchSetSteps(
	scene: OpticalScene,
	h: number,
	previous: PatchSet | null,
	changes: readonly OccurrenceBoundsChange[] = [],
	localFrames: ReadonlySet<string> = new Set(),
) {
	const sorted = [...scene.occurrences].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const locals = new Map<string, { local: OccurrencePatches }>();
	let rebuilt = 0;
	for (const [path, occurrence] of sorted) {
		const prior = previous?.occurrences.get(path)?.local;
		let local = prior;
		const localFrame = localFrames.has(path);
		if (!prior || prior.signature !== occurrenceSignature(occurrence, h, localFrame)) {
			local = occurrencePatches(occurrence, h, localFrame);
			rebuilt++;
		}
		locals.set(path, { local: local! });
		yield;
	}
	const { boxes } = changedBoxes(changes, previous, { occurrences: locals });
	const solids: Solid[] = [];
	for (const [path, { local }] of locals) if (local.solid) solids.push(solidOf(path, local.solid));
	const occurrences = new Map<string, OccurrenceEntry>();
	const contacts = new Map<string, ContactSplit>();
	const patches: PatchGeometry[] = [];
	const contact = { clipped: 0, removedArea: 0 };
	for (const [path, occurrence] of sorted) {
		const { local } = locals.get(path)!;
		const reused = previous?.occurrences.get(path)?.local === local;
		const entry: OccurrenceEntry = {
			local,
			global: new Int32Array(local.patches.length),
			splits: new Map(),
		};
		// A repaint swaps the drawable (its id) without touching geometry or coverage:
		// geometry stays retained and only the reflectance key follows the new material.
		const id = (patch: PatchGeometry) =>
			occurrence.materials[occurrence.mesh.ranges[patch.range]!.range.materialIndex]?.id;
		const push = (patch: PatchGeometry) =>
			patches.push(
				id(patch) === undefined || id(patch) === patch.material
					? patch
					: { ...patch, material: id(patch)! },
			);
		for (const [p, patch] of local.patches.entries()) {
			let split: ContactSplit | null = null;
			if (reused && !boxes.some((box) => meets(box, patchBounds(patch))))
				split = previous!.contacts.get(patch.key) ?? null;
			else {
				const touching = touchingSolids(patch, solids);
				if (touching.length) {
					split = contactSplit(patch, touching);
					contact.clipped++;
				}
				yield;
			}
			if (split) {
				contact.removedArea += patch.area * (1 - split.exposed);
			}
			if (!split) {
				entry.global[p] = patches.length;
				push(patch);
				continue;
			}
			contacts.set(patch.key, split);
			entry.global[p] = -1;
			entry.splits.set(p, { split, first: patches.length });
			for (const part of split.patches) push(part);
		}
		occurrences.set(path, entry);
	}
	const index = new Map(patches.map((patch, i) => [patch.key, i]));
	return {
		set: { patches, occurrences, index, contacts, h } satisfies PatchSet,
		rebuilt,
		contact,
	};
}

/** Global patch of a local patch hit at `position`, through any contact cut. */
export function globalPatch(entry: OccurrenceEntry, local: number, position: Vec3) {
	const cut = entry.splits.get(local);
	if (!cut) return entry.global[local]!;
	const c = componentAt(cut.split, position);
	return c < 0 ? REMOVED : cut.first + c;
}

export type SampleGeometry = Pick<PatchGeometry, 'triangles' | 'normals' | 'faces' | 'cdf'>;

/** One sample point on a patch: position, oriented normal and owned face. */
export function samplePatch(patch: SampleGeometry, u0: number, u1: number, u2: number) {
	let lo = 0;
	let hi = patch.cdf.length - 1;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (patch.cdf[mid]! < u0) lo = mid + 1;
		else hi = mid;
	}
	const t = patch.triangles.subarray(lo * 9, lo * 9 + 9);
	const r = Math.sqrt(u1);
	const [a, b, c] = [1 - r, r * (1 - u2), r * u2];
	const position: Vec3 = vec3((k) => a * t[k]! + b * t[3 + k]! + c * t[6 + k]!);
	const n = patch.normals.subarray(lo * 3, lo * 3 + 3);
	return {
		position,
		normal: [n[0]!, n[1]!, n[2]!] as Vec3,
		face: patch.faces[lo]!,
	};
}

/** Whether a sample point lies on covered material (alpha MASK, vertex alpha, opacity). */
export function coveredAt(
	occurrence: BuiltOccurrence,
	patch: PatchGeometry,
	face: number,
	position: Vec3,
) {
	const range = occurrence.mesh.ranges[patch.range]!;
	const material = occurrence.materials[range.range.materialIndex];
	if (!material?.coverage) return true;
	const ids = [0, 1, 2].map((k) => range.primitive.indices[face * 3 + k]!) as [
		number,
		number,
		number,
	];
	const p = occurrence.mesh.data.position;
	const [a, b, c] = ids.map((v) => new Vector3(p[v * 3]!, p[v * 3 + 1]!, p[v * 3 + 2]!));
	const local = new Vector3(...position).applyMatrix4(occurrence.inverse);
	const weights = new Vector3();
	const v0 = b!.clone().sub(a!);
	const v1 = c!.clone().sub(a!);
	const v2 = local.sub(a!);
	const d00 = v0.dot(v0);
	const d01 = v0.dot(v1);
	const d11 = v1.dot(v1);
	const d20 = v2.dot(v0);
	const d21 = v2.dot(v1);
	const det = d00 * d11 - d01 * d01;
	weights.y = (d11 * d20 - d01 * d21) / det;
	weights.z = (d00 * d21 - d01 * d20) / det;
	weights.x = 1 - weights.y - weights.z;
	const opacity = opacityAt(material, occurrence.mesh.data.attributes, ids, weights.toArray());
	return typeof opacity === 'number';
}

/** Retained rays of one patch row; arrays grow when the row is refined. */
export type RayRow = {
	key: string;
	/** Active rays (accepted or rejected by coverage): the prefix the operator reads. */
	cast: number;
	/** Valid retained records; records past `cast` are kept current for later refinement. */
	stored: number;
	/** Active rays whose origin lay on covered material. */
	accepted: number;
	target: Int32Array;
	distance: Float32Array;
	origin: Float32Array;
	direction: Float32Array;
	transmission: Float32Array;
	/**
	 * 1 where the ray crossed an admitted solid under the guarded straight chord
	 * (policy `chord`). The row weight is then scaled by the RGB mean of
	 * `transmission` (the D1 exchange/gather operator is scalar); non-chord rows
	 * read 1, so glass-free arithmetic is unchanged.
	 */
	chord: Uint8Array;
	/**
	 * WS8 dual-lane chord weights (r, g, b), read only where `spectralChord[k]` is 1.
	 * Empty until `completeSpectralChords` finds a chord that ends on a patch.
	 */
	chordSpectral: Float32Array;
	/** 1 where `chordSpectral` carries a valid dual-lane chord evaluation. */
	spectralChord: Uint8Array;
	/**
	 * cosθ/(π·pdf): 1 for an unmixed cosine sample. The proposal's density and
	 * opening index are not retained: nothing reads them once the weight is formed.
	 */
	weight: Float32Array;
	/** Exact proposal key the stored rays were cast under (`''` for pure cosine). */
	proposal: string;
	/** Named stream domain of the retained randomization (`''` for area rows). */
	streamDomain: string;
};

export function emptyRow(key: string): RayRow {
	return {
		key,
		cast: 0,
		stored: 0,
		accepted: 0,
		target: new Int32Array(0),
		distance: new Float32Array(0),
		origin: new Float32Array(0),
		direction: new Float32Array(0),
		transmission: new Float32Array(0),
		chord: new Uint8Array(0),
		chordSpectral: new Float32Array(0),
		spectralChord: new Uint8Array(0),
		weight: new Float32Array(0),
		proposal: '',
		streamDomain: '',
	};
}

export function grow<T extends Int32Array | Float32Array | Uint8Array>(
	array: T,
	length: number,
): T {
	if (array.length >= length) return array;
	const next = new (array.constructor as new (n: number) => T)(length);
	next.set(array);
	return next;
}

/** `buried` and `removed` count hits on a closed solid's inside or on cut-away area: both
 * mean an unresolved contact and are absorbed (never rejected). */
/** Scalar (RGB mean) chord transmission of one retained ray (1 without a chord). */
export const chordWeight = (row: RayRow, k: number) =>
	row.chord[k]
		? (row.transmission[k * 3]! + row.transmission[k * 3 + 1]! + row.transmission[k * 3 + 2]!) / 3
		: 1;

/** Per-channel chord transmission of one retained ray (1 without a chord). */
export const chordChannelWeight = (row: RayRow, k: number, channel: 0 | 1 | 2) =>
	row.chord[k] ? row.transmission[k * 3 + channel]! : 1;

/** WS8 spectral lane chord weight; falls back to the RGB chord transmission. */
export const chordSpectralWeight = (row: RayRow, k: number, channel: 0 | 1 | 2) =>
	row.spectralChord[k] ? row.chordSpectral[k * 3 + channel]! : chordChannelWeight(row, k, channel);

/** Chord weight for the active operator/gather mode. */
export type ChordMode = 'rgb' | 'spectral';
export const chordModeWeight = (row: RayRow, k: number, channel: 0 | 1 | 2, mode: ChordMode) =>
	mode === 'spectral' ? chordSpectralWeight(row, k, channel) : chordChannelWeight(row, k, channel);
export const chordModeScalar = (row: RayRow, k: number, mode: ChordMode) => {
	if (mode === 'spectral' && row.spectralChord[k])
		return (
			(row.chordSpectral[k * 3]! + row.chordSpectral[k * 3 + 1]! + row.chordSpectral[k * 3 + 2]!) /
			3
		);
	return chordWeight(row, k);
};

/** A chord that ends on a patch: the only ray whose weight depends on the chord mode. */
const weighsChord = (row: RayRow, k: number) => row.chord[k] === 1 && row.target[k]! >= 0;

/** Whether the two chord modes can give these rows different weights. */
export const hasWeighedChords = (rows: readonly RayRow[]): boolean =>
	rows.some((row) => {
		for (let k = 0; k < row.cast; k++) if (weighsChord(row, k)) return true;
		return false;
	});

/**
 * Give every active chord that ends on a patch its spectral weights. The rays are already cast,
 * so a change of mode costs one query per such chord, and rows keep the result until their
 * record is recast. Pauses after each row that needed work.
 */
export function* completeSpectralChords(
	scene: OpticalScene,
	rows: readonly RayRow[],
	work: CastWork,
): Generator<void, void, void> {
	for (const row of rows) {
		let queried = 0;
		for (let k = 0; k < row.cast; k++) {
			if (!weighsChord(row, k) || row.spectralChord[k]) continue;
			row.chordSpectral = grow(row.chordSpectral, row.stored * 3);
			row.spectralChord = grow(row.spectralChord, row.stored);
			const at = (from: Float32Array) => vec3((j) => from[k * 3 + j]!);
			const result = queryOpticalScene(scene, {
				kind: 'incident',
				ray: { origin: at(row.origin), direction: at(row.direction), mip: 0, blockBackfaces: true },
				dielectrics: 'chord',
				spectral: { kind: 'dual-lane' },
			});
			work.triangles += result.work.triangles;
			work.spectralChords = (work.spectralChords ?? 0) + 1;
			const spectral = result.status === 'incident' ? result.dielectric?.spectral : undefined;
			// Stored rays are FP32: one that now grazes another edge keeps its RGB weight.
			row.chordSpectral.set(
				spectral?.kind === 'dual-lane'
					? spectral.laneWeights
					: row.transmission.subarray(k * 3, k * 3 + 3),
				k * 3,
			);
			row.spectralChord[k] = 1;
			if (++queried % 32 === 0) yield;
		}
		if (queried) yield;
	}
}

/** True when any retained chord in `rows` has channel-dependent transmission. */
export function hasChromaticChords(rows: readonly RayRow[], mode: ChordMode = 'rgb'): boolean {
	for (const row of rows)
		for (let k = 0; k < row.cast; k++) {
			if (!row.chord[k]) continue;
			if (mode === 'spectral' && row.spectralChord[k]) {
				const r = row.chordSpectral[k * 3]!;
				const g = row.chordSpectral[k * 3 + 1]!;
				const b = row.chordSpectral[k * 3 + 2]!;
				if (r !== g || g !== b) return true;
				continue;
			}
			const r = row.transmission[k * 3]!;
			const g = row.transmission[k * 3 + 1]!;
			const b = row.transmission[k * 3 + 2]!;
			if (r !== g || g !== b) return true;
		}
	return false;
}

export type CastWork = {
	rays: number;
	triangles: number;
	uncertain: number;
	buried?: number;
	removed?: number;
	/** Chord surface hits declined by the scalar chromatic gate (also counted uncertain). */
	chromaticChordGated?: number;
	/** Chords given spectral weights after the cast. */
	spectralChords?: number;
};

export function countHit(work: CastWork, target: number) {
	if (target === BURIED) work.buried = (work.buried ?? 0) + 1;
	else if (target === REMOVED) work.removed = (work.removed ?? 0) + 1;
}

/**
 * D1 exchange and receiver gather keep each chord's per-channel transmission
 * (the operator and gather rows carry RGB weights when a chord is chromatic).
 * The old scalar gate is kept only as a compatibility field type: no chord is
 * declined as uncertain.
 */
export type Classification = {
	target: number;
	distance: number;
	transmission: Vec3;
	chord: boolean;
	/** Retained for callers of the former scalar gate; never set now. */
	chromaticChordGated?: boolean;
};

/** Classify one V1 incident result for exchange or gather. */
export function classify(
	set: Pick<PatchSet, 'occurrences'>,
	result: QueryResult,
	_mode: 'scalar' | 'rgb' = 'scalar',
): Classification {
	if (result.status === 'uncertain')
		return { target: UNCERTAIN, distance: 0, transmission: [0, 0, 0], chord: false };
	if (result.status !== 'incident' && result.status !== 'segment')
		return { target: OCCLUDED, distance: 0, transmission: [0, 0, 0], chord: false };
	const chord = result.dielectric?.policy === 'chord' && result.dielectric.crossings > 0;
	if (chord) {
		// A ray that escapes through a solid scores zero in D1: G4 owns sky through
		// a dielectric (`L_sky S⁺ Q`). It remains counted in the denominator.
		if (result.termination !== 'surface' || !result.hit)
			return {
				target: G4_OWNED_SKY,
				distance: Infinity,
				transmission: [0, 0, 0],
				chord: true,
			};
		const { hit } = result;
		if (result.dielectric?.g4Owned && hit.mediumInterface.kind === 'thin-sheet')
			return { target: OCCLUDED, distance: hit.distance, transmission: [0, 0, 0], chord: false };
		const entry = set.occurrences.get(hit.instancePath);
		if (!hit.receives)
			return {
				target: entry?.local.closed ? BURIED : NON_RECEIVING,
				distance: hit.distance,
				transmission: [0, 0, 0],
				chord: true,
			};
		const local = patchOfHit(entry?.local, hit);
		if (local < 0)
			return {
				target: local,
				distance: hit.distance,
				transmission: [0, 0, 0],
				chord: true,
			};
		const target = globalPatch(entry!, local, hit.position);
		// A chord ending on area clipped under a dielectric contact has no D1 patch:
		// the dielectric contact owns that domain, so D1 scores zero (not lost).
		if (target === REMOVED)
			return {
				target: OCCLUDED,
				distance: hit.distance,
				transmission: [0, 0, 0],
				chord: true,
			};
		return { target, distance: hit.distance, transmission: result.transmission, chord: true };
	}
	if (result.termination !== 'surface' || !result.hit)
		return {
			target: ESCAPE,
			distance: Infinity,
			transmission: result.transmission,
			chord: false,
		};
	const { hit } = result;
	if (result.transmission.some((t) => t !== 1))
		return {
			target: OCCLUDED,
			distance: hit.distance,
			transmission: [0, 0, 0],
			chord: false,
		};
	const entry = set.occurrences.get(hit.instancePath);
	// Origins lie on exposed area only, so a closed solid's inside face is never seen
	// from a receiver: such a hit is counted (BURIED) as loss, never rejected.
	if (!hit.receives)
		return {
			target: entry?.local.closed ? BURIED : NON_RECEIVING,
			distance: hit.distance,
			transmission: [0, 0, 0],
			chord: false,
		};
	const local = patchOfHit(entry?.local, hit);
	return {
		target: local < 0 ? local : globalPatch(entry!, local, hit.position),
		distance: hit.distance,
		transmission: [0, 0, 0],
		chord: false,
	};
}

/** One ray, cast through V1 as an incident path from an offset origin. */
export function castRay(scene: OpticalScene, origin: Vec3, direction: Vec3, work: CastWork) {
	const result = queryOpticalScene(scene, {
		kind: 'incident',
		ray: { origin, direction, mip: 0, blockBackfaces: true },
		dielectrics: 'chord',
	});
	work.rays++;
	work.triangles += result.work.triangles;
	if (result.status === 'uncertain') work.uncertain++;
	return result;
}

export type CastArgs = {
	scene: OpticalScene;
	set: PatchSet;
	patch: PatchGeometry;
	occurrence: BuiltOccurrence;
	sample: (index: number, dimension: number) => number;
	row: RayRow;
	k: number;
	offset: number;
	work: CastWork;
	guide: PortalGuide | null;
};
export type RowCast = (args: CastArgs) => void;

/** Set the active prefix of `row` (patch `i`) to `count` rays, casting only records not stored. */
export function extendRow(
	scene: OpticalScene,
	set: PatchSet,
	i: number,
	row: RayRow,
	count: number,
	seed: number,
	offset: number,
	work: CastWork,
	guide: PortalGuide | null = null,
	cast: RowCast | null = null,
) {
	if (count > row.stored) {
		const patch = set.patches[i]!;
		const occurrence = scene.occurrences.get(patch.path)!;
		const sample = streamForKey(seed, patch.samplingKey ?? patch.key, row.streamDomain);
		row.target = grow(row.target, count);
		row.distance = grow(row.distance, count);
		row.origin = grow(row.origin, count * 3);
		row.direction = grow(row.direction, count * 3);
		row.transmission = grow(row.transmission, count * 3);
		row.chord = grow(row.chord, count);
		row.weight = grow(row.weight, count);
		for (let k = row.stored; k < count; k++) {
			if (cast) cast({ scene, set, patch, occurrence, sample, row, k, offset, work, guide });
			else castInto(scene, set, patch, occurrence, sample, row, k, offset, work, guide);
		}
		row.stored = count;
		row.proposal = guide?.key ?? '';
	}
	row.cast = count;
	recount(row);
}

export function recount(row: RayRow) {
	let accepted = 0;
	for (let k = 0; k < row.cast; k++) if (row.target[k] !== REJECTED) accepted++;
	row.accepted = accepted;
}

export type PatchRay = {
	readonly origin: Vec3;
	readonly direction: Vec3;
	readonly weight: number;
};

/**
 * Weights go in steps of this, which is as fine as a float between two and four: sums of them are
 * whole numbers of steps, the same whoever adds them up and in whatever order.
 */
export const WEIGHT_STEP = 2 ** -22;

/** Ray `k` of a patch, or `null` where covered material lies on it. */
export function rayOf(
	patch: PatchGeometry,
	occurrence: BuiltOccurrence,
	sample: (index: number, dimension: number) => number,
	k: number,
	offset: number,
	guide: PortalGuide | null,
): PatchRay | null {
	const point = samplePatch(patch, sample(k, 0), sample(k, 1), sample(k, 2));
	if (patch.covered && !coveredAt(occurrence, patch, point.face, point.position)) return null;
	const origin = vec3((j) => point.position[j]! + point.normal[j]! * offset);
	const proposal = guide ? guide.propose(origin, point.normal, sample, k) : null;
	const direction =
		proposal?.direction ??
		cosineDirection(point.normal, basis(point.normal), sample(k, 3), sample(k, 4));
	const weight = proposal ? Math.round(proposal.weight / WEIGHT_STEP) * WEIGHT_STEP : 1;
	return { origin, direction, weight };
}

export function rejectRay(row: RayRow, k: number) {
	row.target[k] = REJECTED;
	row.distance[k] = 0;
	row.weight[k] = 0;
	row.spectralChord[k] = 0;
}

/** Cast ray `k` of a row in the current scene (identical parameters on every recast). */
export function castInto(
	scene: OpticalScene,
	set: PatchSet,
	patch: PatchGeometry,
	occurrence: BuiltOccurrence,
	sample: (index: number, dimension: number) => number,
	row: RayRow,
	k: number,
	offset: number,
	work: CastWork,
	guide: PortalGuide | null = null,
) {
	const ray = rayOf(patch, occurrence, sample, k, offset, guide);
	if (ray) castPatchRay(scene, set, row, k, ray, work);
	else rejectRay(row, k);
}

export function castPatchRay(
	scene: OpticalScene,
	set: Pick<PatchSet, 'occurrences'>,
	row: RayRow,
	k: number,
	{ origin, direction, weight }: PatchRay,
	work: CastWork,
) {
	const hit = classify(set, castRay(scene, origin, direction, work));
	countHit(work, hit.target);
	if (hit.chromaticChordGated) work.chromaticChordGated = (work.chromaticChordGated ?? 0) + 1;
	row.target[k] = hit.target;
	row.distance[k] = hit.distance;
	row.origin.set(origin, k * 3);
	row.direction.set(direction, k * 3);
	row.transmission.set(hit.transmission, k * 3);
	row.chord[k] = hit.chord ? 1 : 0;
	row.spectralChord[k] = 0;
	row.weight[k] = weight;
}
