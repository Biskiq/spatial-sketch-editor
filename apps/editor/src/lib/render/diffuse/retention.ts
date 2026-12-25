/**
 * Retained ray dependencies and their invalidation.
 *
 * A retained record is valid while nothing it depends on changed: its origin patch
 * (same occurrence geometry), its first-hit patch (same occurrence geometry), and
 * the segment it crossed, from its origin to its hit or, for an escape, clipped at
 * ENVELOPE. A geometric change contributes the union of an occurrence's previous
 * and current world bounds; a record whose segment meets any such box is recast
 * against the whole current scene with its original parameters. Repaint (a new
 * drawable with the same coverage and sides) is not geometric and recasts nothing.
 * At World scale a linear slab test over every record is a few milliseconds, so
 * no tile index is kept (see the D1 evidence).
 */
import type { Vec3 } from '../atmosphere/types';
import type { OccurrenceBoundsChange } from '../optics/types';
import { REJECTED, type PatchSet, type RayRow } from './exchange';
import { UNCERTAIN, type DiffuseLight } from './types';
import type { OccurrencePatches, PatchGeometry } from './patches';
import { vec3 } from './random';
import { ENVELOPE, shadowEnd, type ShadowRow } from './sources';

export type Box = { min: Vec3; max: Vec3 };

/**
 * Index in `from` of the same physical patch as `patch`: a reused occurrence, the
 * same stable key and the same sampling domain. A contact component whose key
 * survived a change of its clipped area is a new domain, so every record that
 * originates on it, lands on it or maps a receiver through it is recast.
 */
export function samePatch(
	from: PatchSet,
	patch: PatchGeometry,
	reused: ReadonlySet<string>,
): number | undefined {
	if (!reused.has(patch.path)) return undefined;
	const i = from.index.get(patch.key);
	return i !== undefined && from.patches[i]!.domain === patch.domain ? i : undefined;
}

const PAD = 1e-4;

/** Boxes of geometric changes; repaint-only changes (equal patch signatures) are dropped. */
type Locals = { occurrences: ReadonlyMap<string, { local: OccurrencePatches }> };

export function changedBoxes(
	changes: readonly OccurrenceBoundsChange[],
	previous: Locals | null,
	next: Locals,
) {
	const boxes: Box[] = [];
	const paths = new Set<string>();
	for (const change of changes) {
		const before = previous?.occurrences.get(change.path)?.local;
		const after = next.occurrences.get(change.path)?.local;
		if (before && after && before === after) continue;
		paths.add(change.path);
		for (const box of [change.previous, change.current])
			if (box)
				boxes.push({
					min: vec3((k) => box.min[k]! - PAD),
					max: vec3((k) => box.max[k]! + PAD),
				});
	}
	return { boxes, paths };
}

/**
 * Largest world extent (and coordinate magnitude), m, in which records are
 * retained. Escapes are clipped at ENVELOPE, so every changed box inside a World
 * no wider than ENVELOPE / 2 lies on the clipped segment of any ray that crosses
 * it. Records store origins, directions, distances and shadow endpoints in
 * Float32: the reconstructed segment is off by at most |origin|·2⁻²⁴ plus
 * length·2⁻²³ (direction rounding), which `retentionDomain` adds to the change
 * boxes' padding. Beyond the domain the update rebuilds globally.
 */
export const RETENTION_EXTENT = ENVELOPE / 2;

/** Extra box padding for Float32 record rounding, or null outside the retention domain. */
export function retentionDomain(
	patches: readonly PatchGeometry[],
	boxes: readonly Box[],
): { pad: number; extent: number; magnitude: number } | null {
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	const add = (x: number, k: number) => {
		if (x < min[k]!) min[k] = x;
		if (x > max[k]!) max[k] = x;
	};
	for (const patch of patches)
		for (let i = 0; i < patch.triangles.length; i++) add(patch.triangles[i]!, i % 3);
	for (const box of boxes)
		for (let k = 0; k < 3; k++) {
			add(box.min[k]!, k);
			add(box.max[k]!, k);
		}
	if (!(min[0]! <= max[0]!)) return { pad: 0, extent: 0, magnitude: 0 };
	const extent = Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!);
	const magnitude = Math.max(...min.map(Math.abs), ...max.map(Math.abs));
	if (!(extent <= RETENTION_EXTENT && magnitude <= RETENTION_EXTENT)) return null;
	return { pad: 2 ** -22 * (magnitude + 2 * extent), extent, magnitude };
}

/** Whether the segment p + t d, t ∈ [0, length], meets any box. */
export function segmentHits(
	boxes: readonly Box[],
	p: ArrayLike<number>,
	d: ArrayLike<number>,
	at: number,
	length: number,
) {
	for (const { min, max } of boxes) {
		let near = 0;
		let far = length;
		let inside = true;
		for (let k = 0; k < 3 && inside; k++) {
			const o = p[at + k]!;
			const v = d[at + k]!;
			if (Math.abs(v) < 1e-15) {
				if (o < min[k]! || o > max[k]!) inside = false;
				continue;
			}
			let a = (min[k]! - o) / v;
			let b = (max[k]! - o) / v;
			if (a > b) [a, b] = [b, a];
			near = Math.max(near, a);
			far = Math.min(far, b);
			if (near > far) inside = false;
		}
		if (inside) return true;
	}
	return false;
}

export function cloneRow(row: RayRow): RayRow {
	return {
		...row,
		target: row.target.slice(),
		distance: row.distance.slice(),
		origin: row.origin.slice(),
		direction: row.direction.slice(),
		transmission: row.transmission.slice(),
		chord: row.chord.slice(),
		chordSpectral: row.chordSpectral.slice(),
		spectralChord: row.spectralChord.slice(),
		weight: row.weight.slice(),
	};
}

export function cloneShadow(row: ShadowRow): ShadowRow {
	return {
		count: row.count,
		start: row.start.slice(),
		end: row.end?.slice() ?? null,
		value: row.value.slice(),
		rgb: row.rgb,
		uncertain: row.uncertain.slice(),
		...(row.g4Owned ? { g4Owned: row.g4Owned.slice() } : {}),
		...(row.caster ? { caster: row.caster.slice() } : {}),
	};
}

/**
 * Records of a retained row to recast, and its targets remapped into `next` (a
 * fresh array, or null when every index is unchanged). The retained row is only
 * read: it may still be shared with the previous epoch, which a cancelled update
 * keeps intact.
 */
export function staleRecords(
	row: RayRow,
	previous: PatchSet,
	next: PatchSet,
	reused: ReadonlySet<string>,
	boxes: readonly Box[],
): { stale: number[]; target: Int32Array | null } {
	const stale: number[] = [];
	let target: Int32Array | null = null;
	for (let k = 0; k < row.stored; k++) {
		const t = row.target[k]!;
		if (t === REJECTED) continue; // coverage rejection depends on the origin patch only
		// An uncertain answer depends on the whole scene's admission, not on a segment:
		// it is never retained as an answer, so recovery is seen on the next update.
		if (t === UNCERTAIN) {
			stale.push(k);
			continue;
		}
		if (t >= 0) {
			const patch = previous.patches[t]!;
			const mapped = samePatch(next, patch, reused);
			if (mapped === undefined) {
				stale.push(k);
				continue;
			}
			if (mapped !== t) (target ??= row.target.slice())[k] = mapped;
		}
		const length = Number.isFinite(row.distance[k]!) ? row.distance[k]! : ENVELOPE;
		if (boxes.length && segmentHits(boxes, row.origin, row.direction, k * 3, length)) stale.push(k);
	}
	return { stale, target };
}

/**
 * The next epoch's copy of a retained row: arrays shared with the previous epoch
 * until a record is written (copy-on-write), the remapped targets when any moved.
 */
export function retainRow(row: RayRow, write: boolean, target: Int32Array | null): RayRow {
	const next = write ? cloneRow(row) : { ...row };
	if (target) next.target = target;
	return next;
}

/** Whether the box around all shadow rays of a row meets a changed one. Most rows end here. */
function shadowsNear(row: ShadowRow, light: DiffuseLight, boxes: readonly Box[]): boolean {
	if (!boxes.length) return false;
	const min = [Infinity, Infinity, Infinity];
	const max = [-Infinity, -Infinity, -Infinity];
	for (let k = 0; k < row.count; k++) {
		if (Number.isNaN(row.start[k * 3]!)) continue;
		for (let j = 0; j < 3; j++) {
			const from = row.start[k * 3 + j]!;
			const to = shadowEnd(row, light, k, j);
			min[j] = Math.min(min[j]!, from, to);
			max[j] = Math.max(max[j]!, from, to);
		}
	}
	return boxes.some((box) => min.every((low, j) => low <= box.max[j]! && max[j]! >= box.min[j]!));
}

/** Shadow samples whose segment meets a changed box. */
export function staleShadows(row: ShadowRow, light: DiffuseLight, boxes: readonly Box[]): number[] {
	const stale: number[] = [];
	const d = new Float64Array(3);
	const near = shadowsNear(row, light, boxes);
	for (let k = 0; k < row.count; k++) {
		if (row.uncertain[k]) {
			stale.push(k);
			continue;
		}
		if (!near || Number.isNaN(row.start[k * 3]!)) continue;
		for (let j = 0; j < 3; j++) d[j] = shadowEnd(row, light, k, j) - row.start[k * 3 + j]!;
		const length = Math.hypot(d[0]!, d[1]!, d[2]!);
		if (!(length > 0)) continue;
		for (let j = 0; j < 3; j++) d[j] /= length;
		const p = row.start.subarray(k * 3, k * 3 + 3);
		if (segmentHits(boxes, p, d, 0, length)) stale.push(k);
	}
	return stale;
}

export const rowBytes = (row: RayRow) =>
	row.target.byteLength +
	row.distance.byteLength +
	row.origin.byteLength +
	row.direction.byteLength +
	row.transmission.byteLength +
	row.chord.byteLength +
	row.chordSpectral.byteLength +
	row.spectralChord.byteLength +
	row.weight.byteLength;
export const shadowBytes = (row: ShadowRow) =>
	row.start.byteLength +
	(row.end?.byteLength ?? 0) +
	row.value.byteLength +
	row.uncertain.byteLength +
	(row.g4Owned?.byteLength ?? 0) +
	(row.caster?.reduce((n, tag) => n + 2 * tag.length + 2, 0) ?? 0);
