/**
 * D1's solved exitance as radiance at any V1 hit, for whoever holds the patches: the worker that
 * solved them, or one that was sent a copy.
 */
import type { OpticalHit } from '../optics/types';
import type { DiffuseClosure } from './engine-types';
import { globalPatch, type OccurrenceEntry } from './exchange';
import { patchTargets } from './guide-targets';
import { patchOfHit, type PatchGeometry } from './patches';

export type ClosureState = {
	readonly patches: readonly PatchGeometry[];
	readonly occurrences: ReadonlyMap<string, OccurrenceEntry>;
	/** Three values per patch. */
	readonly exitance: Float64Array;
	/** Patches that must not be read. */
	readonly withheld: Uint8Array | null;
};

export function closureOf(state: ClosureState): DiffuseClosure {
	const { patches, occurrences, exitance: x, withheld } = state;
	const patchAt = (hit: OpticalHit): number => {
		if (!hit.receives) return -1;
		const entry = occurrences.get(hit.instancePath);
		if (!entry) return -1;
		const local = patchOfHit(entry.local, hit);
		if (local < 0) return -1;
		const g = globalPatch(entry, local, hit.position);
		return g < 0 || withheld?.[g] ? -1 : g;
	};
	return {
		patches: patches.length,
		radiance(hit) {
			const g = patchAt(hit);
			if (g < 0) return null;
			return [x[3 * g]! / Math.PI, x[3 * g + 1]! / Math.PI, x[3 * g + 2]! / Math.PI];
		},
		targets: () => patchTargets(patches, x, patchAt),
		solution: x,
		parts: () => closureParts(state),
		state: () => state,
	};
}

/** A closure in pieces that each take little time to post. */
export type ClosurePart =
	| { readonly path: string; readonly entry: OccurrenceEntry }
	| {
			readonly patches: number;
			readonly exitance: Float64Array;
			readonly withheld: Uint8Array | null;
	  };

function* closureParts(state: ClosureState): Generator<ClosurePart, void, void> {
	// Only the solver asks what a solid buries.
	for (const [path, entry] of state.occurrences)
		yield { path, entry: { ...entry, local: { ...entry.local, solid: null } } };
	yield {
		patches: state.patches.length,
		exitance: state.exitance,
		withheld: state.withheld,
	};
}

/** The closure whose parts arrived, in their order. */
export function joinClosure(parts: readonly ClosurePart[]): DiffuseClosure | null {
	const occurrences = new Map<string, OccurrenceEntry>();
	for (const part of parts) {
		if ('entry' in part) {
			occurrences.set(part.path, part.entry);
			continue;
		}
		const patches = new Array<PatchGeometry>(part.patches);
		for (const { local, global, splits } of occurrences.values()) {
			global.forEach((g, i) => {
				if (g >= 0) patches[g] = local.patches[i]!;
			});
			for (const { split, first } of splits.values())
				split.patches.forEach((patch, c) => {
					patches[first + c] = patch;
				});
		}
		return closureOf({
			patches,
			occurrences,
			exitance: part.exitance,
			withheld: part.withheld,
		});
	}
	return null;
}
