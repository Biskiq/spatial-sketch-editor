/**
 * G4 C1d · how the patches of an occurrence were cut into cells, for the next World to go on from.
 *
 * An occurrence that an edit leaves alone has the same matrix object in the next World, for one is made
 * each time that an occurrence is. So are its patches the same then, and a patch has the same pieces where the same solids touch it, and a piece the same cells in
 * the same frame at the same size. What is found here is what the cutting would give again, and it
 * goes with that matrix.
 */
import type { Solid } from '../diffuse/contact';
import type { OccurrencePatches, PatchGeometry } from '../diffuse/patches';
import type { OpticalCapacity } from '../optics/capacity';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { Polygon2 } from './chart-geometry';
import type { ReceiverBounds } from './receiver-coverage';

/** A cell of a piece. Without polygons it is covered all over. */
export type CutCell = {
	readonly bounds: ReceiverBounds;
	readonly boundsArea: number;
	readonly area: number;
	readonly polygons?: Polygon2[];
};
export type KeptPatches = Pick<OccurrencePatches, 'patches' | 'solid'>;
type KeptPieces = { readonly pieces: readonly PatchGeometry[] };
type Touching = readonly { readonly solid: Solid; readonly dielectric: boolean }[];
type Frame = { readonly [name: string]: number | readonly number[] };
type PieceCuts<Outline> = {
	readonly frame: Frame;
	readonly outline: Outline;
	/** How many cells it has at each size that was asked for, and those of the last one. */
	readonly counts: Map<number, number>;
	last: {
		readonly size: number;
		readonly cells: readonly CutCell[];
		readonly points: number;
	} | null;
};
type Kept = Pick<BuiltOccurrence, 'mesh' | 'materials'> & {
	readonly patchSizeM: number;
	readonly patches: KeptPatches;
	readonly pieces: Map<PatchGeometry, { readonly touching: Touching; readonly found: KeptPieces }>;
};

/** Of a cell, of a corner of what covers it, and of a patch or a piece with all else about it. */
const CELL_BYTES = 128;
const POINT_BYTES = 64;
const PIECE_BYTES = 1024;
const OWNER = 'g4-receiver-cuts';
/** What cutting a piece anew takes, about: it says which cache goes first. */
const PIECE_MS = 0.1;

const kept = new WeakMap<BuiltOccurrence['world'], Kept>();
const cuts = new WeakMap<PatchGeometry, PieceCuts<unknown>>();

export function patchesKept(occurrence: BuiltOccurrence, patchSizeM: number): KeptPatches | null {
	const { world, mesh, materials } = occurrence;
	const own = kept.get(world);
	const same = own?.patchSizeM === patchSizeM && own.mesh === mesh && own.materials === materials;
	return same ? own.patches : null;
}
export function keepPatches(
	occurrence: BuiltOccurrence,
	patchSizeM: number,
	{ patches, solid }: KeptPatches,
): KeptPatches {
	const own = { patches, solid };
	const { world, mesh, materials } = occurrence;
	kept.set(world, { mesh, materials, patchSizeM, patches: own, pieces: new Map() });
	return own;
}

/** A solid is what its faces are: every World names it anew. */
const alike = (a: Touching, b: Touching) =>
	a.length === b.length &&
	a.every(
		({ solid, dielectric }, i) =>
			solid.path === b[i]!.solid.path &&
			solid.faces === b[i]!.solid.faces &&
			dielectric === b[i]!.dielectric,
	);
/** The pieces that these solids leave of a patch. */
export function piecesKept<Pieces extends KeptPieces>(
	occurrence: BuiltOccurrence,
	patch: PatchGeometry,
	touching: Touching,
	cut: () => Pieces,
): Pieces {
	const pieces = kept.get(occurrence.world)?.pieces;
	const before = pieces?.get(patch);
	if (before && alike(before.touching, touching)) return before.found as Pieces;
	const found = cut();
	pieces?.set(patch, { touching, found });
	return found;
}

const sameFrame = (a: Frame, b: Frame) =>
	Object.entries(a).every(([name, value]) => {
		const other = b[name]!;
		return typeof value === 'number'
			? value === other
			: value.every((v, i) => v === (other as readonly number[])[i]);
	});
/** What a piece is in its frame: `measure` says so if that is not known. */
export function cutsOf<Outline>(
	piece: PatchGeometry,
	frame: Frame,
	measure: () => Outline,
): PieceCuts<Outline> {
	let own = cuts.get(piece) as PieceCuts<Outline> | undefined;
	if (!own || !sameFrame(own.frame, frame)) {
		own = { frame, outline: measure(), counts: new Map(), last: null };
		cuts.set(piece, own);
	}
	return own;
}
/** The cells of a piece at this size. */
export function cellsOf(
	own: PieceCuts<unknown>,
	size: number,
	cut: () => readonly CutCell[],
): readonly CutCell[] {
	if (own.last?.size !== size) {
		const cells = cut();
		let points = 0;
		for (const { polygons } of cells) for (const { length } of polygons ?? []) points += length;
		own.last = { size, cells, points };
		own.counts.set(size, own.last.cells.length);
	}
	return own.last.cells;
}

const charges = new WeakMap<OpticalScene, () => void>();
let serial = 0;
/**
 * Charges what is kept of the World that is installed, once its receivers are built. It goes when any
 * work needs the room, and at once if there is none.
 */
export function chargeCuts(
	scene: OpticalScene,
	capacity: OpticalCapacity | null | undefined,
): void {
	charges.get(scene)?.();
	charges.delete(scene);
	if (!capacity) return;
	const worlds = [...scene.occurrences.values()].map(({ world }) => world);
	let [cpu, all] = [0, 0];
	for (const world of worlds)
		for (const [patch, { found }] of kept.get(world)?.pieces ?? []) {
			// A patch that nothing touches is its own only piece.
			for (const piece of new Set([patch, ...found.pieces])) {
				const last = cuts.get(piece)?.last;
				all += 1;
				cpu += PIECE_BYTES;
				if (last) cpu += CELL_BYTES * last.cells.length + POINT_BYTES * last.points;
			}
		}
	if (all === 0) return;
	const forget = () => {
		for (const world of worlds) {
			const own = kept.get(world);
			if (own) {
				for (const [patch, { found }] of own.pieces) {
					cuts.delete(patch);
					for (const piece of found.pieces) cuts.delete(piece);
				}
				kept.delete(world);
			}
		}
	};
	const savesMs = PIECE_MS * all;
	let lease: ReturnType<OpticalCapacity['reserve']> = null;
	try {
		lease = capacity.reserve(OWNER, { gpu: 0, cpu }, 'reproducible-cache', savesMs);
		if (!lease) {
			forget();
			return;
		}
		const owned = lease;
		const id = `${OWNER}:${++serial}`;
		capacity.registerCache({
			id,
			owner: OWNER,
			bytes: { gpu: 0, cpu },
			recomputeCostMs: savesMs,
			yields: true,
			evict: () => {
				forget();
				owned.release();
				charges.delete(scene);
			},
		});
		charges.set(scene, () => {
			capacity.unregisterCache(id);
			owned.release();
		});
	} catch (err) {
		forget();
		lease?.release();
		throw err;
	}
}

/** Lets go of all that is kept of this World. */
export function releaseCuts(scene: OpticalScene): void {
	chargeCuts(scene, null);
	for (const { world } of scene.occurrences.values()) kept.delete(world);
}
