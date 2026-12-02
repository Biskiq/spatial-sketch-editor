/**
 * Surface identity lifecycle and operation-lineage normalization.
 *
 * Kept beside the lineage vocabulary so `surface-reference.ts` stays one
 * identity resolver plus its authored queries. This module imports only types
 * from that file; it owns the value-level reads and the shrink/normalize pass.
 */
import type { LayoutDocumentWallFirst } from '../wall/types';
import type {
	LayoutSurfaceLineage,
	LayoutSurfaceLineageEntry,
	LayoutSurfaceRef,
} from './surface-reference';

export type LayoutSurfaceLifecycle = 'present' | 'dormant' | 'retired';
export type LayoutSurfaceLineageNormalization =
	| { readonly kind: 'ready'; readonly lineage: LayoutSurfaceLineage }
	| { readonly kind: 'rejected'; readonly message: string };

/** Read the identity lifecycle from authored Layout data only. */
export function resolveLayoutSurface(
	document: LayoutDocumentWallFirst,
	reference: LayoutSurfaceRef,
): LayoutSurfaceLifecycle {
	switch (reference.kind) {
		case 'wall-side':
			return document.walls.some((wall) => wall.id === reference.wallId) ? 'present' : 'retired';
		case 'room-floor':
			return document.rooms.some((room) => room.id === reference.roomId) ? 'present' : 'retired';
		case 'room-lid': {
			const room = document.rooms.find((candidate) => candidate.id === reference.roomId);
			return room === undefined
				? 'retired'
				: room.overhead === 'open-to-sky'
					? 'dormant'
					: 'present';
		}
		case 'region-face':
			return document.regions.some((region) => region.id === reference.regionId)
				? 'present'
				: 'retired';
	}
}

/** Stable structural identity string, used only for equality and sorting. */
export function surfaceKey(reference: LayoutSurfaceRef): string {
	switch (reference.kind) {
		case 'wall-side':
			return JSON.stringify(['wall-side', reference.wallId, reference.side]);
		case 'room-floor':
			return JSON.stringify(['room-floor', reference.roomId]);
		case 'room-lid':
			return JSON.stringify(['room-lid', reference.roomId]);
		case 'region-face':
			return JSON.stringify(['region-face', reference.regionId, reference.face]);
	}
}

/**
 * Collapse surfaces born and retired inside one topology operation so every
 * final lineage source names an identity from the accepted Layout. Operation
 * intermediates with no predecessor are new, unpainted geometry and contribute
 * no persisted source. This keeps the Scene applicator independent of
 * operation-local ids while preserving ordered precedence across composed edits.
 */
export function normalizeLayoutSurfaceLineage(input: {
	readonly beforeLayout: LayoutDocumentWallFirst;
	readonly afterLayout: LayoutDocumentWallFirst;
	readonly lineage: LayoutSurfaceLineage;
}): LayoutSurfaceLineageNormalization {
	const byTarget = new Map<string, LayoutSurfaceLineageEntry>();
	const referencedTargets = new Set<string>();
	for (const entry of input.lineage) {
		const key = surfaceKey(entry.to);
		if (byTarget.has(key)) {
			return { kind: 'rejected', message: `Surface lineage has duplicate target "${key}".` };
		}
		byTarget.set(key, entry);
		for (const source of entry.from) referencedTargets.add(surfaceKey(source));
	}

	const finalLineage: LayoutSurfaceLineageEntry[] = [];
	for (const entry of input.lineage) {
		const targetKey = surfaceKey(entry.to);
		if (resolveLayoutSurface(input.afterLayout, entry.to) === 'retired') {
			if (referencedTargets.has(targetKey)) continue;
			return {
				kind: 'rejected',
				message: `Surface lineage target "${targetKey}" is retired in the candidate Layout.`,
			};
		}

		type ResolvedSource = {
			readonly source: LayoutSurfaceRef;
			readonly shift: readonly [number, number] | null;
		};
		type Resolution = {
			readonly error: string | null;
			readonly sources: readonly ResolvedSource[];
		};
		const edgeShift = (
			owner: LayoutSurfaceLineageEntry,
			source: LayoutSurfaceRef,
		): readonly [number, number] | null => {
			if (owner.sourceChartShifts !== undefined) {
				return (
					owner.sourceChartShifts.find(
						(candidate) => surfaceKey(candidate.source) === surfaceKey(source),
					)?.chartShift ?? null
				);
			}
			return owner.chartShift ?? null;
		};
		const addShift = (
			left: readonly [number, number],
			right: readonly [number, number],
		): readonly [number, number] => [left[0] + right[0], left[1] + right[1]];
		const resolve = (
			owner: LayoutSurfaceLineageEntry,
			source: LayoutSurfaceRef,
			downstream: readonly [number, number] | null,
			path: ReadonlySet<string>,
		): Resolution => {
			const key = surfaceKey(source);
			const edge = edgeShift(owner, source);
			const shift = edge === null || downstream === null ? null : addShift(edge, downstream);
			if (resolveLayoutSurface(input.beforeLayout, source) !== 'retired') {
				return { error: null, sources: [{ source, shift }] };
			}
			const predecessor = byTarget.get(key);
			// An operation-born source with no predecessor contributes no persisted
			// identity; it is new, unpainted geometry rather than a lost witness.
			if (predecessor === undefined) return { error: null, sources: [] };
			if (path.has(key))
				return {
					error: `Surface lineage has a cycle through "${key}".`,
					sources: [],
				};
			const nextPath = new Set(path);
			nextPath.add(key);
			const sources: ResolvedSource[] = [];
			for (const prior of predecessor.from) {
				const expanded = resolve(predecessor, prior, shift, nextPath);
				if (expanded.error !== null) return expanded;
				sources.push(...expanded.sources);
			}
			return { error: null, sources };
		};
		const folded: ResolvedSource[] = [];
		const foldedIndex = new Map<string, number>();
		for (const source of entry.from) {
			const resolved = resolve(entry, source, [0, 0], new Set([targetKey]));
			if (resolved.error !== null) return { kind: 'rejected', message: resolved.error };
			for (const candidate of resolved.sources) {
				const key = surfaceKey(candidate.source);
				const index = foldedIndex.get(key);
				if (index === undefined) {
					foldedIndex.set(key, folded.length);
					folded.push(candidate);
				} else {
					const existing = folded[index]!;
					const same =
						existing.shift === null || candidate.shift === null
							? existing.shift === candidate.shift
							: existing.shift[0] === candidate.shift[0] &&
								existing.shift[1] === candidate.shift[1];
					// Two paths that disagree cannot choose one silently.
					if (!same) folded[index] = { source: existing.source, shift: null };
				}
			}
		}
		const sources = folded.map((resolved) => resolved.source);
		// A chart shift is stated relative to the declared sources. Expansion
		// through intermediate lineage can change that set, so a reversal (which
		// has no composable reflection) is carried only when the sources are
		// exactly the ones Layout stated it against. If a reversed relation
		// expands, every final source must still clear rather than inherit a
		// guessed translation. Forward sources in the same relation keep theirs.
		const sameSources =
			sources.length === entry.from.length &&
			sources.every((source, index) => surfaceKey(source) === surfaceKey(entry.from[index]!));
		const reversedSources =
			entry.reversedSources === undefined || entry.reversedSources.length === 0
				? undefined
				: sameSources
					? entry.reversedSources
					: sources;
		const reversedKeys = new Set((reversedSources ?? []).map(surfaceKey));
		const witnessed = folded.filter(
			(resolved): resolved is ResolvedSource & { shift: readonly [number, number] } =>
				resolved.shift !== null && !reversedKeys.has(surfaceKey(resolved.source)),
		);
		const oneSharedShift =
			witnessed.length > 0 &&
			witnessed.length === sources.length &&
			witnessed.every(
				(resolved) =>
					resolved.shift[0] === witnessed[0]!.shift[0] &&
					resolved.shift[1] === witnessed[0]!.shift[1],
			);
		finalLineage.push({
			to: entry.to,
			from: sources,
			...(oneSharedShift
				? { chartShift: witnessed[0]!.shift }
				: witnessed.length > 0
					? {
							sourceChartShifts: witnessed.map((resolved) => ({
								source: resolved.source,
								chartShift: resolved.shift,
							})),
						}
					: {}),
			...(reversedSources === undefined ? {} : { reversedSources }),
		});
	}
	return { kind: 'ready', lineage: finalLineage };
}
