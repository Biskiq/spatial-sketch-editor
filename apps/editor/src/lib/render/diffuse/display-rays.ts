/**
 * Retained hits of one D1 display point: direction indices shared by every point
 * of one hemisphere, targets (Int16 while every patch index fits, lossless) and
 * distances. A refresh remaps targets into the next patch set and recasts stale
 * segments copy-on-write, so an unchanged point shares the previous epoch's arrays.
 */
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import type { DirectRow } from './direct';
import type { DirectionSet } from './directions';
import { castRay, classify, countHit, type CastWork, type PatchSet } from './exchange';
import { samePatch, segmentHits, type Box } from './retention';
import { ENVELOPE } from './sources';
import { ESCAPE, UNCERTAIN } from './types';

/** Retained hits of one display point along its direction subset. */
export type PointRays = {
	origin: Vec3;
	/** Direction indices, shared by every point with the same hemisphere. */
	indices: Uint16Array;
	/** Int16 while every patch index fits (lossless), else Int32. */
	target: Int16Array | Int32Array;
	distance: Float32Array;
	transmission: Map<number, Vec3>;
	/** Retained finite-emitter samples of each replaced G1 source. */
	direct: Map<string, DirectRow>;
};

export function castPoint(
	scene: OpticalScene,
	set: Pick<PatchSet, 'occurrences'>,
	ds: DirectionSet,
	rays: PointRays,
	k: number,
	work: CastWork,
) {
	const d = ds.direction[rays.indices[k]!]!;
	// Display gather is RGB-exact (per-channel transmission scaling), so a
	// chromatic chord stays valid here while scalar exchange declines it.
	const hit = classify(set, castRay(scene, rays.origin, d, work), 'rgb');
	countHit(work, hit.target);
	if (hit.chromaticChordGated) work.chromaticChordGated = (work.chromaticChordGated ?? 0) + 1;
	rays.target[k] = hit.target;
	rays.distance[k] = hit.distance;
	// Radiance scales a diffuse patch only for a straight chord (other opaque
	// hits carry a dummy zero transmission that is not a weight), and an escape
	// by its sky transmittance. A zero-scoring target (uncertain, occluded,
	// G4-owned sky, buried, removed) never reads it, so storing those entries
	// would retain millions of dead map records for window chords. Unchanged
	// rays keep no entry (bit-identical glass-free display).
	const scales = (hit.target >= 0 && hit.chord) || hit.target === ESCAPE;
	if (scales && hit.transmission.some((t) => t !== 1)) rays.transmission.set(k, hit.transmission);
	else rays.transmission.delete(k);
}

/**
 * Remap retained targets into `set`, and tell which records have to be cast again: those whose
 * target patch was rebuilt or whose segment meets a changed box. Their place in `rays` is its own.
 *
 * What is to be cast again names no patch any more: an index is only good in the set it was made
 * for, and an update that is stopped hands these rays on to one with yet another set. Such a ray
 * says `UNCERTAIN`, which every later update casts anew, so nobody has to be told which they are.
 */
export function staleRays(
	previous: PatchSet,
	set: PatchSet,
	reused: ReadonlySet<string>,
	boxes: readonly Box[],
	ds: DirectionSet,
	rays: PointRays,
): number[] {
	const recast: number[] = [];
	const d = new Float64Array(3);
	const o = Float64Array.from(rays.origin);
	// Copy-on-write: an unchanged point keeps sharing the previous epoch's arrays.
	const wide = set.patches.length > 0x7fff && rays.target instanceof Int16Array;
	let owned = false;
	const own = () => {
		if (owned) return;
		owned = true;
		rays.target = wide ? Int32Array.from(rays.target) : rays.target.slice();
		rays.distance = rays.distance.slice();
	};
	if (wide) own();
	for (let k = 0; k < rays.target.length; k++) {
		const t = rays.target[k]!;
		let stale = t === UNCERTAIN;
		if (t >= 0) {
			const patch = previous.patches[t]!;
			const mapped = samePatch(set, patch, reused);
			if (mapped === undefined) stale = true;
			else if (mapped !== t) {
				own();
				rays.target[k] = mapped;
			}
		}
		if (!stale && boxes.length) {
			d.set(ds.direction[rays.indices[k]!]!);
			const length = Number.isFinite(rays.distance[k]!) ? rays.distance[k]! : ENVELOPE;
			stale = segmentHits(boxes, o, d, 0, length);
		}
		if (stale) {
			own();
			rays.target[k] = UNCERTAIN;
			recast.push(k);
		}
	}
	return recast;
}
