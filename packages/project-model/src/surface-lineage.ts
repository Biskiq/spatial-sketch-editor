/**
 * Scene-owned application of runtime-only Layout surface lineage.
 *
 * Finish assignments stay shared by identity. Layout describes which stable
 * surface refs survive a topology edit; this module copies assignment records
 * from the accepted Scene snapshot, validates the correspondence, and prunes
 * refs whose Layout identity retired.
 */
import { isProceduralRecipe, isOpticalInterfaceRecipe } from './materials/types';
import {
	normalizeLayoutSurfaceLineage,
	resolveLayoutSurface,
	surfaceKey,
	type LayoutSurfaceLineage,
	type LayoutSurfaceLineageEntry,
	type LayoutSurfaceRef,
} from '@portfolio/layout-core/plan';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';
import {
	isIdentityMetricAlignment,
	sameAlignmentSampling,
	sameMetricAlignment,
	shiftMetricAlignment,
	type MetricAlignment,
} from './materials/alignment';
import { catalogueRecipe } from './materials/catalogue';
import { mappingOfBinding } from './materials/recipe';
import { MATERIAL_MAP_ROLES, type Mapping, type Recipe } from './materials/types';
import type { CameraFreeSceneDocument, ProjectEnvelope } from './units/types';
import type { SceneSurfaceFinish, SceneSurfaceRef } from './scene';

export type SurfaceLineageReport = {
	readonly replaced: readonly {
		readonly target: LayoutSurfaceRef;
		readonly winner: LayoutSurfaceRef;
		readonly losing: LayoutSurfaceRef;
		/** The losing local Align was replaced while the Finish stayed shared. */
		readonly localAlignment?: true;
	}[];
	readonly dropped: readonly SceneSurfaceRef[];
	readonly pruned: readonly SceneSurfaceRef[];
	/**
	 * A local alignment that is **incompatible** with the surviving predecessor
	 * or the authored bound: a reversed orientation, a different canonical
	 * projected phase, or a shifted offset outside ±10 000 m. The Finish is
	 * retained; only the adjustment is cleared.
	 */
	readonly clearedAlignments: readonly {
		readonly target: LayoutSurfaceRef;
		readonly reason: string;
	}[];
};

const IDENTITY_ALIGNMENT: MetricAlignment = { scale: 1, angle: 0, offsetMeters: [0, 0] };

/**
 * Every enabled metric role's own base sampling, in native UVs. Align works on
 * a metre chart (`uvMeters = [1, 1]`), so a role's repeat is `1 / tileMeters`.
 * Two lifted translations render the same phase only when their difference is
 * a whole tile for every one of these roles, never for an assumed native tile.
 */
type RenderedSamplingBase = {
	readonly repeat: readonly [number, number];
	readonly rotation: number;
};

function sameRenderedAlignment(
	left: MetricAlignment | undefined,
	right: MetricAlignment | undefined,
	bases: readonly RenderedSamplingBase[] | null,
): boolean {
	const a = left ?? IDENTITY_ALIGNMENT;
	const b = right ?? IDENTITY_ALIGNMENT;
	// Without a readable Finish recipe the role bases are unknown. Compare the
	// canonical projected adjustment exactly rather than inventing a period and
	// potentially hiding a real phase difference.
	if (bases === null || bases.length === 0) return sameMetricAlignment(a, b);
	return bases.every((base) => sameAlignmentSampling(a, b, base));
}

/** The Finish's effective mapped-role bases, or null when its recipe is unreadable. */
function finishSamplingBases(
	finish: SceneSurfaceFinish['finish'],
	scene: Pick<CameraFreeSceneDocument, 'materials'>,
	recipes: ReadonlyMap<string, Recipe> | undefined,
): readonly RenderedSamplingBase[] | null {
	let recipe: Recipe | null = null;
	let overrides: import('./materials/types').FinishOverrides | undefined;
	if ('materialId' in finish) {
		recipe = catalogueRecipe(finish.materialId) ?? null;
	} else {
		const instance = scene.materials.find(
			(candidate) => candidate.id === finish.materialInstanceId,
		);
		if (instance === undefined) return null;
		overrides = instance.overrides;
		recipe =
			'catalogue' in instance.base
				? (catalogueRecipe(instance.base.catalogue) ?? null)
				: (recipes?.get(instance.base.material) ?? null);
	}
	if (recipe === null || isProceduralRecipe(recipe) || isOpticalInterfaceRecipe(recipe))
		return null;
	const setMapping = overrides?.mapping ?? recipe.mapping;
	const bases: RenderedSamplingBase[] = [];
	for (const role of MATERIAL_MAP_ROLES) {
		const override = overrides?.maps?.[role];
		if (override === null) continue;
		const base = (recipe.maps as Readonly<Record<string, { mapping?: Mapping } | undefined>>)[role];
		if (override === undefined && base === undefined) continue;
		// An overriding role binding inherits the set mapping when it has no
		// mapping of its own, never the original role binding's mapping.
		const mapping = mappingOfBinding(override ?? base, setMapping);
		if (mapping === undefined) continue;
		// An explicit UV role cannot share the metric chart; the Align planner
		// refuses it, and a legacy assignment is compared exactly.
		if (mapping.kind === 'uv') return null;
		const candidate = {
			repeat: [1 / mapping.metric.tileMeters[0], 1 / mapping.metric.tileMeters[1]] as const,
			rotation: mapping.metric.rotation,
		};
		if (
			!bases.some(
				(existing) =>
					existing.repeat[0] === candidate.repeat[0] &&
					existing.repeat[1] === candidate.repeat[1] &&
					existing.rotation === candidate.rotation,
			)
		)
			bases.push(candidate);
	}
	return bases;
}

type SourceChart =
	| { readonly kind: 'witness'; readonly shift: readonly [number, number] }
	| { readonly kind: 'reversed' }
	| { readonly kind: 'missing' };

/**
 * The source→target chart relation. A Wall side needs its own witness; a
 * horizontal face's chart is world X/−Z, so absence is world phase (C6).
 * Reversal is a known, permanent P4 limitation, distinct from a missing
 * witness.
 */
function sourceChart(
	entry: LayoutSurfaceLineageEntry,
	target: LayoutSurfaceRef,
	source: LayoutSurfaceRef,
): SourceChart {
	if (entry.reversedSources?.some((candidate) => surfaceKey(candidate) === surfaceKey(source))) {
		return { kind: 'reversed' };
	}
	if (entry.sourceChartShifts !== undefined) {
		const own = entry.sourceChartShifts.find(
			(candidate) => surfaceKey(candidate.source) === surfaceKey(source),
		);
		return own === undefined ? { kind: 'missing' } : { kind: 'witness', shift: own.chartShift };
	}
	if (target.kind !== 'wall-side' && source.kind !== 'wall-side') {
		return { kind: 'witness', shift: entry.chartShift ?? [0, 0] };
	}
	return entry.chartShift === undefined
		? { kind: 'missing' }
		: { kind: 'witness', shift: entry.chartShift };
}

/**
 * Carry one local adjustment across the lineage's chart relation. The same
 * scale and angle survive; the offset moves by `A·d`. An absent chart witness
 * is **unwitnessed**: the caller must refuse the topology transaction rather
 * than commit without the adjustment. A shift outside the authored bound is
 * cleared because it is an actual incompatibility with the accepted basis.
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
	| { readonly kind: 'unwitnessed'; readonly reason: string } {
	if (alignment === undefined) return { kind: 'none' };
	const chart = sourceChart(entry, target, source);
	if (chart.kind === 'reversed') {
		return {
			kind: 'cleared',
			reason: 'The source orientation is reversed; Align has no reflection support.',
		};
	}
	if (chart.kind === 'missing') {
		// Absence of a witness is not a conflict, and discarding the Align here
		// would make temporary evidence loss permanent. Report it unwitnessed;
		// `applySurfaceLineage` refuses the transaction so nothing is dropped.
		return {
			kind: 'unwitnessed',
			reason:
				surfaceKey(target) === surfaceKey(source)
					? 'The same-key Wall correspondence has no chart witness; its datum may have changed.'
					: 'Layout has not supplied a chart witness for this Wall correspondence.',
		};
	}
	const moved = shiftMetricAlignment(alignment, chart.shift);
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
	for (const { target, winner, losing, localAlignment } of report.replaced) {
		lines.push(
			localAlignment
				? `On ${surfaceLabel(target)}, keep the Finish and local Align from ${surfaceLabel(winner)}; replace the local Align from ${surfaceLabel(losing)}.`
				: `On ${surfaceLabel(target)}, keep the Finish from ${surfaceLabel(winner)}; replace the Finish from ${surfaceLabel(losing)}.`,
		);
	}
	for (const { target, reason } of report.clearedAlignments) {
		lines.push(`On ${surfaceLabel(target)}, clear its local Align: ${reason}`);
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
			readonly code:
				| 'surface_lineage_invalid'
				| 'surface_lineage_unwitnessed'
				| 'surface_reference_orphaned';
			readonly message: string;
	  };

/**
 * Apply one Layout topology operation's correspondence to the baseline Scene.
 * All sources are read from `beforeScene`; a transfer never observes another
 * transfer's output.
 */
export function applySurfaceLineage(input: {
	readonly beforeScene: CameraFreeSceneDocument;
	readonly beforeLayout: LayoutDocumentFields;
	readonly afterLayout: LayoutDocumentFields;
	readonly lineage: LayoutSurfaceLineage;
	/** The accepted project, for a project Finish's material recipes. */
	readonly source?: ProjectEnvelope;
}): SurfaceLineageResult {
	const recipes = input.source === undefined ? undefined : materialRecipeMap(input.source);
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
	const movedFrom = new Set<string>();
	const unwitnessed = (
		target: LayoutSurfaceRef,
		source: LayoutSurfaceRef,
		reason: string,
	): SurfaceLineageResult => ({
		kind: 'rejected',
		code: 'surface_lineage_unwitnessed',
		message: `Cannot carry the local Align from ${surfaceLabel(source)} onto ${surfaceLabel(target)}: ${reason} The operation was refused so the adjustment is not discarded.`,
	});

	for (const entry of normalized.lineage) {
		const targetKey = surfaceKey(entry.to);
		let winner: SceneSurfaceFinish | undefined;
		let winnerRef: LayoutSurfaceRef | undefined;
		let clearWinnerAlignment = false;
		// A local-Align replacement may only be reported once the winner's own
		// transport is known: its claim that the winner adjustment survives must
		// not contradict a clear transport performs later.
		const replacedLocalAlignments: {
			readonly target: LayoutSurfaceRef;
			readonly winner: LayoutSurfaceRef;
			readonly losing: LayoutSurfaceRef;
		}[] = [];
		for (const source of entry.from) {
			const key = surfaceKey(source);
			const assignment = beforeByKey.get(key);
			if (assignment === undefined) continue;
			if (winner === undefined) {
				winner = assignment;
				winnerRef = source;
			} else if (JSON.stringify(assignment.finish) !== JSON.stringify(winner.finish)) {
				// Finish precedence is independent of chart evidence. A different
				// Finish always replaces the losing predecessor's Finish.
				replaced.push({ target: entry.to, winner: winnerRef!, losing: source });
			} else if (winner.alignment !== undefined || assignment.alignment !== undefined) {
				// Compare only after both predecessors are expressed in the target's
				// common chart. Equal source offsets can render differently once their
				// different origins are applied, and unequal offsets can coincide.
				const winnerChart = sourceChart(entry, entry.to, winnerRef!);
				const losingChart = sourceChart(entry, entry.to, source);
				if (winnerChart.kind === 'reversed') {
					// Only the winner's own reversed chart invalidates a surviving
					// adjustment. A reversed loser is incompatible with that Align, so
					// the loser's local adjustment is replaced while the winner
					// survives; an absent winner adjustment is the identity and has
					// nothing to clear.
					if (winner.alignment === undefined) {
						replacedLocalAlignments.push({
							target: entry.to,
							winner: winnerRef!,
							losing: source,
						});
					} else {
						clearWinnerAlignment = true;
						clearedAlignments.push({
							target: entry.to,
							reason: `${surfaceLabel(winnerRef!)} runs the opposite chart orientation from ${surfaceLabel(entry.to)}; Align has no reflection support.`,
						});
					}
				} else if (losingChart.kind === 'reversed') {
					replacedLocalAlignments.push({
						target: entry.to,
						winner: winnerRef!,
						losing: source,
					});
				} else if (winnerChart.kind === 'missing' || losingChart.kind === 'missing') {
					return unwitnessed(
						entry.to,
						source,
						'Layout supplied no common output-chart witness for the predecessor comparison.',
					);
				} else {
					const winnerLift = shiftMetricAlignment(
						winner.alignment ?? IDENTITY_ALIGNMENT,
						winnerChart.shift,
					);
					const losingLift = shiftMetricAlignment(
						assignment.alignment ?? IDENTITY_ALIGNMENT,
						losingChart.shift,
					);
					if (
						winnerLift === null ||
						losingLift === null ||
						!sameRenderedAlignment(
							winnerLift,
							losingLift,
							finishSamplingBases(winner.finish, input.beforeScene, recipes),
						)
					) {
						// The survivor is the approved deterministic winner. Its transported
						// Align stays valid; only the incompatible losing Align is replaced.
						replacedLocalAlignments.push({
							target: entry.to,
							winner: winnerRef!,
							losing: source,
						});
					}
				}
			}
		}
		assignments.delete(targetKey);
		if (winner !== undefined) {
			const carried: ReturnType<typeof transportSurfaceAlignment> = clearWinnerAlignment
				? { kind: 'none' }
				: transportSurfaceAlignment(winner.alignment, entry, entry.to, winnerRef!);
			if (carried.kind === 'cleared') {
				clearedAlignments.push({ target: entry.to, reason: carried.reason });
			} else if (carried.kind === 'unwitnessed') {
				return unwitnessed(entry.to, winnerRef!, carried.reason);
			}
			// The report must match the committed result: transport can clear the
			// winner's Align, and an absent adjustment is a surviving identity
			// rather than a lost Align.
			const winnerAlignSurvives = carried.kind === 'kept' || winner.alignment === undefined;
			for (const replacement of replacedLocalAlignments) {
				replaced.push(winnerAlignSurvives ? { ...replacement, localAlignment: true } : replacement);
			}
			assignments.set(
				targetKey,
				carried.kind === 'kept' && !isIdentityMetricAlignment(carried.alignment)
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
		},
	};
}

function materialRecipeMap(source: ProjectEnvelope): ReadonlyMap<string, Recipe> {
	return new Map(
		source.units.resources.data.resources
			.filter((resource) => resource.kind === 'material' && resource.material !== undefined)
			.map((resource) => [resource.id, resource.material!.recipe]),
	);
}

/** Identity set of assignments that are already retired in the given Layout. */
export function retiredSurfaceReferenceKeys(
	scene: Pick<CameraFreeSceneDocument, 'surfaceFinishes'>,
	layout: LayoutDocumentFields,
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
	readonly beforeLayout: LayoutDocumentFields;
	readonly afterScene: Pick<CameraFreeSceneDocument, 'surfaceFinishes'>;
	readonly afterLayout: LayoutDocumentFields;
}): readonly string[] {
	const previous = retiredSurfaceReferenceKeys(input.beforeScene, input.beforeLayout);
	return [...retiredSurfaceReferenceKeys(input.afterScene, input.afterLayout)]
		.filter((key) => !previous.has(key))
		.sort();
}
