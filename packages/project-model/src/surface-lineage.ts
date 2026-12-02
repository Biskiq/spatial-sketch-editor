/**
 * Scene-owned application of runtime-only Layout surface lineage.
 *
 * Finish assignments stay shared by identity. Layout describes which stable
 * surface refs survive a topology edit; this module copies assignment records
 * from the accepted Scene snapshot, validates the correspondence, and prunes
 * refs whose Layout identity retired.
 */
import {
	normalizeLayoutSurfaceLineage,
	resolveLayoutSurface,
	surfaceKey,
	type LayoutSurfaceLineage,
	type LayoutSurfaceLineageEntry,
	type LayoutSurfaceRef,
} from '@portfolio/layout-core/plan';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import {
	sameMetricAlignment,
	shiftMetricAlignment,
	type MetricAlignment,
} from './materials/alignment';
import type { CameraFreeSceneDocument } from './units/types';
import type { SceneSurfaceFinish, SceneSurfaceRef } from './scene';

export type SurfaceLineageReport = {
	readonly replaced: readonly {
		readonly target: LayoutSurfaceRef;
		readonly winner: LayoutSurfaceRef;
		readonly losing: LayoutSurfaceRef;
	}[];
	readonly dropped: readonly SceneSurfaceRef[];
	readonly pruned: readonly SceneSurfaceRef[];
	/**
	 * A local alignment that could not be carried and is **incompatible** or out
	 * of the authored bound: a reversed/unproved basis, or a shifted offset
	 * outside ±10 000 m. The Finish is retained; only the adjustment is cleared.
	 * A merely absent chart witness is deferred instead, not cleared.
	 */
	readonly clearedAlignments: readonly {
		readonly target: LayoutSurfaceRef;
		readonly reason: string;
	}[];
	/**
	 * A correspondence Layout has not supplied yet. This is **not** an
	 * incompatible predecessor: do not guess or silently clear. The target keeps
	 * its shared Finish without a local Align, and the call is reported so it is
	 * visible and undoable. Source retirement is still governed by Layout
	 * acceptance; retaining it across retirement needs a pending-state design.
	 */
	readonly deferredAlignments: readonly {
		readonly target: LayoutSurfaceRef;
		readonly source: LayoutSurfaceRef;
		readonly reason: string;
	}[];
	/** Two source pieces whose Aligns cannot yet be compared: no chart witness. */
	readonly deferredComparisons: readonly {
		readonly target: LayoutSurfaceRef;
		readonly winner: LayoutSurfaceRef;
		readonly losing: LayoutSurfaceRef;
		readonly reason: string;
	}[];
};

/**
 * A Wall side needs its own chart witness; a horizontal face's chart is world
 * X/−Z, so absence is world phase and needs none (C6).
 */
function chartShiftOf(
	entry: LayoutSurfaceLineageEntry,
	target: LayoutSurfaceRef,
	source: LayoutSurfaceRef,
): readonly [number, number] | null {
	if (target.kind === 'wall-side' || source.kind === 'wall-side') {
		return entry.chartShift ?? null;
	}
	return entry.chartShift ?? [0, 0];
}

/**
 * Carry one local adjustment across the lineage's chart relation. The same
 * scale and angle survive; the offset moves by `A·d`. An absent chart witness
 * is **deferred** (reported, not cleared); a shift outside the authored bound
 * is cleared because it is an actual incompatibility with the accepted basis.
 */
export function transportSurfaceAlignment(
	alignment: MetricAlignment | undefined,
	entry: LayoutSurfaceLineageEntry,
	target: LayoutSurfaceRef,
	source: LayoutSurfaceRef,
):
	| { readonly kind: 'none' }
	| { readonly kind: 'kept'; readonly alignment: MetricAlignment }
	| { readonly kind: 'cleared'; readonly reason: string }
	| { readonly kind: 'deferred'; readonly reason: string } {
	if (alignment === undefined) return { kind: 'none' };
	if (surfaceKey(target) === surfaceKey(source) && entry.chartShift === undefined) {
		return { kind: 'kept', alignment };
	}
	const shift = chartShiftOf(entry, target, source);
	if (shift === null) {
		// Absence of a witness is not a conflict. Defer instead of clearing so
		// a temporary geometry gap cannot permanently discard a valid edit.
		return {
			kind: 'deferred',
			reason: 'Layout has not supplied a chart witness for this Wall correspondence.',
		};
	}
	const moved = shiftMetricAlignment(alignment, shift);
	return moved === null
		? { kind: 'cleared', reason: 'The carried Align offset leaves the authored bound.' }
		: { kind: 'kept', alignment: moved };
}

function surfaceLabel(surface: LayoutSurfaceRef): string {
	switch (surface.kind) {
		case 'wall-side':
			return `Wall ${surface.wallId} ${surface.side}`;
		case 'room-floor':
			return `Space ${surface.roomId} floor`;
		case 'room-lid':
			return `Space ${surface.roomId} lid`;
		case 'region-face':
			return `Region ${surface.regionId} ${surface.face}`;
	}
}

/** One deterministic preview line derived from the report the commit uses. */
export function surfaceLineageConsequence(report: SurfaceLineageReport): string {
	const lines: string[] = [];
	for (const { target, winner, losing } of report.replaced) {
		lines.push(
			`On ${surfaceLabel(target)}, keep the Finish from ${surfaceLabel(winner)}; replace the Finish from ${surfaceLabel(losing)}.`,
		);
	}
	for (const { target, reason } of report.clearedAlignments) {
		lines.push(`On ${surfaceLabel(target)}, clear its local Align: ${reason}`);
	}
	for (const { target, source, reason } of report.deferredAlignments) {
		lines.push(
			`On ${surfaceLabel(target)}, keep the shared Finish and defer the local Align from ${surfaceLabel(source)}: ${reason}`,
		);
	}
	for (const { target, winner, losing, reason } of report.deferredComparisons) {
		lines.push(
			`On ${surfaceLabel(target)}, keep the Align from ${surfaceLabel(winner)} and defer comparison with ${surfaceLabel(losing)}: ${reason}`,
		);
	}
	for (const { target, source, reason } of report.deferredAlignments) {
		lines.push(
			`On ${surfaceLabel(target)}, keep the shared Finish and defer the local Align from ${surfaceLabel(source)}: ${reason}`,
		);
	}
	return lines.length === 0 ? 'No competing surface Finishes.' : lines.join(' ');
}

export type SurfaceLineageResult =
	| {
			readonly kind: 'ready';
			readonly scene: CameraFreeSceneDocument;
			readonly report: SurfaceLineageReport;
	  }
	| {
			readonly kind: 'rejected';
			readonly code: 'surface_lineage_invalid' | 'surface_reference_orphaned';
			readonly message: string;
	  };

/**
 * Apply one Layout topology operation's correspondence to the baseline Scene.
 * All sources are read from `beforeScene`; a transfer never observes another
 * transfer's output.
 */
export function applySurfaceLineage(input: {
	readonly beforeScene: CameraFreeSceneDocument;
	readonly beforeLayout: LayoutDocumentWallFirst;
	readonly afterLayout: LayoutDocumentWallFirst;
	readonly lineage: LayoutSurfaceLineage;
}): SurfaceLineageResult {
	const before = input.beforeScene.surfaceFinishes ?? [];
	const beforeByKey = new Map(
		before.map((assignment) => [surfaceKey(assignment.surface), assignment]),
	);
	for (const entry of input.lineage) {
		for (const source of entry.from) {
			if (
				beforeByKey.has(surfaceKey(source)) &&
				resolveLayoutSurface(input.beforeLayout, source) === 'retired'
			) {
				return {
					kind: 'rejected',
					code: 'surface_lineage_invalid',
					message: `Surface lineage source "${surfaceKey(source)}" is retired in the accepted Layout.`,
				};
			}
		}
	}
	const normalized = normalizeLayoutSurfaceLineage({
		beforeLayout: input.beforeLayout,
		afterLayout: input.afterLayout,
		lineage: input.lineage,
	});
	if (normalized.kind === 'rejected') {
		return { kind: 'rejected', code: 'surface_lineage_invalid', message: normalized.message };
	}
	const seenTargets = new Set<string>();
	for (const entry of normalized.lineage) {
		const targetKey = surfaceKey(entry.to);
		if (seenTargets.has(targetKey)) {
			return {
				kind: 'rejected',
				code: 'surface_lineage_invalid',
				message: `Surface lineage has duplicate target "${targetKey}".`,
			};
		}
		seenTargets.add(targetKey);
		if (resolveLayoutSurface(input.afterLayout, entry.to) === 'retired') {
			return {
				kind: 'rejected',
				code: 'surface_lineage_invalid',
				message: `Surface lineage target "${targetKey}" is retired in the candidate Layout.`,
			};
		}
		for (const source of entry.from) {
			if (resolveLayoutSurface(input.beforeLayout, source) === 'retired') {
				return {
					kind: 'rejected',
					code: 'surface_lineage_invalid',
					message: `Surface lineage source "${surfaceKey(source)}" is retired in the accepted Layout.`,
				};
			}
		}
	}

	const assignments = new Map(beforeByKey);
	const replaced: SurfaceLineageReport['replaced'][number][] = [];
	const clearedAlignments: SurfaceLineageReport['clearedAlignments'][number][] = [];
	const deferredAlignments: SurfaceLineageReport['deferredAlignments'][number][] = [];
	const deferredComparisons: SurfaceLineageReport['deferredComparisons'][number][] = [];
	const movedFrom = new Set<string>();

	for (const entry of normalized.lineage) {
		const targetKey = surfaceKey(entry.to);
		let winner: SceneSurfaceFinish | undefined;
		let winnerRef: LayoutSurfaceRef | undefined;
		let winnerKey: string | undefined;
		for (const source of entry.from) {
			const key = surfaceKey(source);
			const assignment = beforeByKey.get(key);
			if (assignment === undefined) continue;
			if (winner === undefined) {
				winner = assignment;
				winnerRef = source;
				winnerKey = key;
			} else if (
				JSON.stringify(assignment.finish) !== JSON.stringify(winner.finish) ||
				!sameMetricAlignment(assignment.alignment, winner.alignment)
			) {
				// Two different source pieces can only be compared when a chart
				// witness relates them. Without one, keep the winner and defer; a
				// distinct-ref disagreement is not an incompatible predecessor.
				if (key === winnerKey) {
					replaced.push({ target: entry.to, winner: winnerRef!, losing: source });
				} else {
					deferredComparisons.push({
						target: entry.to,
						winner: winnerRef!,
						losing: source,
						reason: 'The source Aligns come from different charts; no witness compares them.',
					});
				}
			}
		}
		assignments.delete(targetKey);
		if (winner !== undefined) {
			const carried = transportSurfaceAlignment(winner.alignment, entry, entry.to, winnerRef!);
			if (carried.kind === 'cleared') {
				clearedAlignments.push({ target: entry.to, reason: carried.reason });
			} else if (carried.kind === 'deferred') {
				deferredAlignments.push({
					target: entry.to,
					source: winnerRef!,
					reason: carried.reason,
				});
			}
			assignments.set(
				targetKey,
				carried.kind === 'kept'
					? { surface: entry.to, finish: winner.finish, alignment: carried.alignment }
					: { surface: entry.to, finish: winner.finish },
			);
			for (const source of entry.from) {
				if (beforeByKey.has(surfaceKey(source))) movedFrom.add(surfaceKey(source));
			}
		}
	}

	const pruned: SceneSurfaceRef[] = [];
	for (const [key, assignment] of assignments) {
		if (resolveLayoutSurface(input.afterLayout, assignment.surface) === 'retired') {
			assignments.delete(key);
			pruned.push(assignment.surface);
		}
	}

	const dropped = before
		.filter(
			(assignment) =>
				resolveLayoutSurface(input.afterLayout, assignment.surface) === 'retired' &&
				!movedFrom.has(surfaceKey(assignment.surface)),
		)
		.map((assignment) => assignment.surface);
	const surfaceFinishes = [...assignments.values()].sort((a, b) => {
		const left = surfaceKey(a.surface);
		const right = surfaceKey(b.surface);
		return left < right ? -1 : left > right ? 1 : 0;
	});
	const scene: CameraFreeSceneDocument = { ...input.beforeScene };
	if (surfaceFinishes.length === 0)
		delete (scene as { surfaceFinishes?: readonly SceneSurfaceFinish[] }).surfaceFinishes;
	else scene.surfaceFinishes = surfaceFinishes;
	return {
		kind: 'ready',
		scene,
		report: {
			replaced,
			dropped,
			pruned,
			clearedAlignments,
			deferredAlignments,
			deferredComparisons,
		},
	};
}

/** Identity set of assignments that are already retired in the given Layout. */
export function retiredSurfaceReferenceKeys(
	scene: Pick<CameraFreeSceneDocument, 'surfaceFinishes'>,
	layout: LayoutDocumentWallFirst,
): ReadonlySet<string> {
	return new Set(
		(scene.surfaceFinishes ?? [])
			.filter((assignment) => resolveLayoutSurface(layout, assignment.surface) === 'retired')
			.map((assignment) => surfaceKey(assignment.surface)),
	);
}

/** Find retired refs introduced by a candidate, by stable identity set. */
export function newlyRetiredSurfaceReferenceKeys(input: {
	readonly beforeScene: Pick<CameraFreeSceneDocument, 'surfaceFinishes'>;
	readonly beforeLayout: LayoutDocumentWallFirst;
	readonly afterScene: Pick<CameraFreeSceneDocument, 'surfaceFinishes'>;
	readonly afterLayout: LayoutDocumentWallFirst;
}): readonly string[] {
	const previous = retiredSurfaceReferenceKeys(input.beforeScene, input.beforeLayout);
	return [...retiredSurfaceReferenceKeys(input.afterScene, input.afterLayout)]
		.filter((key) => !previous.has(key))
		.sort();
}
