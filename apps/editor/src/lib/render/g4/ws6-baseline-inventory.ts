/**
 * G4 · CP3C.2 six-family baseline inventory.
 *
 * Turns the frozen terminal targets and production evidence into a per-objective
 * inventory with stable physical IDs, source and technique shares, scored roots
 * and seed identities. Field noise is reported separately. The numeric gate in
 * `ws6-terminal-checks.ts` stays authoritative; this module only exports what it
 * scored.
 */
import {
	evaluateWs6TerminalChecks,
	ws6ObjectiveNumbers,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from './ws6-terminal-checks';
import {
	reconcileWs6TerminalChecks,
	type Ws6ObjectiveDiagnostics,
	type Ws6TerminalObjectiveStatus,
	type Ws6TerminalCause,
} from './ws6-terminal-reconciliation';
import type { Ws6DarkProofs } from './ws6-dark-support';
import type { Ws6FieldNoise } from './ws6-field-noise';

export const WS6_INVENTORY_FAMILIES = [
	'flux:base-tile',
	'flux:chart-component',
	'flux:d1-patch',
	'flux:display-footprint',
	'flux:voted-interior',
	'peak:voted-interior',
] as const;

export type Ws6InventoryFamily = (typeof WS6_INVENTORY_FAMILIES)[number];

export type Ws6InventoryTechnique = 'forward' | 'gather' | 'planar' | 'combined';

export type Ws6InventoryTechniqueShare = {
	readonly sourceId: string;
	/** `combined` where only the spread of all techniques together was measured. */
	readonly technique: Ws6InventoryTechnique;
	/** Standard error of the production mean on the same worst slot as the row. */
	readonly se: number;
	/** Share of this technique's variance in the combined row variance. */
	readonly varianceShare: number;
	/** Share of the source's target contribution in the row target. */
	readonly targetShare: number;
	/** Replicates in which it brought this slot any light; `null` when nobody kept them apart. */
	readonly scoringReplicates: number | null;
	/** Roots that lit this slot, counted one by one; `null` where nobody counted. */
	readonly scoredRoots: number | null;
};

export type Ws6InventoryRow = {
	readonly objectiveId: string;
	readonly family: string;
	readonly kind: Ws6TerminalObjective['kind'];
	readonly regionKind: Ws6TerminalObjective['regionKind'];
	readonly channel: number;
	readonly leafCount: number;
	readonly target: number;
	readonly se: number;
	readonly ratio: number;
	readonly status: Ws6TerminalObjectiveStatus;
	readonly cause: Ws6TerminalCause;
	readonly dominantTechnique: Ws6InventoryTechnique;
	readonly sources: readonly Ws6InventoryTechniqueShare[];
};

export type Ws6InventoryFamilySummary = {
	readonly family: string;
	readonly objectives: number;
	readonly met: number;
	readonly missed: number;
	readonly unsupported: number;
	readonly limited: number;
	readonly dominantTechniques: Readonly<Record<string, number>>;
};

export type Ws6BaselineInventory = {
	readonly contract: 'g4-ws6-baseline-inventory/v2';
	readonly designEpoch: string | null;
	readonly planKey: string | null;
	readonly replicates: number;
	readonly sources: readonly {
		readonly sourceId: string;
		/** What each technique drew for the whole source: never what reached one objective. */
		readonly techniques: readonly {
			readonly technique: Ws6InventoryTechnique;
			/** `null` where the draws were not kept with the light. */
			readonly drawnPerReplicate: readonly number[] | null;
		}[];
		readonly seeds: readonly string[];
	}[];
	readonly families: readonly Ws6InventoryFamilySummary[];
	readonly rows: readonly Ws6InventoryRow[];
	/** Field noise is an aim of its own and is never folded into the six families. */
	readonly fieldNoise: Ws6FieldNoise | null;
};

export type Ws6TechniqueEvidence = {
	/** Of the mean on every objective slot. */
	readonly variance: readonly number[];
	readonly drawnPerReplicate: readonly number[] | null;
	readonly scoringReplicates?: readonly number[] | null;
	readonly scoredRoots?: readonly number[] | null;
};

/** What each technique of a source measured by itself. A technique that did not run is absent. */
export type Ws6SourceTechniques = Partial<
	Record<Exclude<Ws6InventoryTechnique, 'combined'>, Ws6TechniqueEvidence>
>;

export type Ws6BaselineInventoryInput = {
	readonly targets: Ws6TerminalTargets;
	readonly evidence: Ws6TerminalEvidence;
	/** Current gains relative to the evidence radiometry; targets are already current. */
	readonly gains?: Readonly<Record<string, number>>;
	/** Production randomization identities, one per replicate for each source. */
	readonly randomizationIdsBySource?: Readonly<Record<string, readonly string[]>>;
	readonly designEpoch?: string | null;
	readonly planKey?: string | null;
	/** By source in order; `null` where the techniques were only measured together. */
	readonly techniques?: readonly (Ws6SourceTechniques | null)[];
	readonly replicates?: number;
	readonly darkProofs?: Ws6DarkProofs;
	readonly diagnostics?: ReadonlyMap<string, Ws6ObjectiveDiagnostics>;
};

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

const familyOf = (objective: Ws6TerminalObjective): string =>
	`${objective.kind}:${objective.regionKind}`;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

const techniquesOf = (own: Ws6SourceTechniques) =>
	(['forward', 'gather', 'planar'] as const).flatMap((technique) => {
		const measured = own[technique];
		return measured ? [{ technique, measured }] : [];
	});

function buildSourceShares(
	objective: Ws6TerminalObjective,
	index: number,
	slot: number,
	{ targets, evidence, techniques }: Ws6BaselineInventoryInput,
	gains: Readonly<Record<string, number>>,
): {
	readonly shares: readonly Ws6InventoryTechniqueShare[];
	readonly dominant: Ws6InventoryTechnique;
} {
	const squared = targets.sourceIds.map((id) => (gains[id] ?? 1) ** 2);
	const totalVariance = sum(
		squared.map((factor, s) => factor * evidence.varianceBySource[s]![slot]!),
	);
	const weights = targets.sourceIds.map((id, s) => {
		const gathered = (gains[id] ?? 1) * (evidence.gatheredBySource?.[s]?.[index] ?? 0);
		return Math.max(
			objective.fraction * ((objective.scaleBySource[s] ?? 0) + gathered),
			objective.floorFraction * (objective.floorBySource[s] ?? 0),
		);
	});
	const weightTotal = sum(weights);
	const shares = targets.sourceIds.flatMap((sourceId, s): Ws6InventoryTechniqueShare[] => {
		const combined = evidence.varianceBySource[s]![slot]!;
		const own = techniques?.[s];
		const share = (
			technique: Ws6InventoryTechnique,
			variance: number,
			measured?: Ws6TechniqueEvidence,
		): Ws6InventoryTechniqueShare => ({
			sourceId,
			technique,
			se: Math.sqrt(squared[s]! * variance),
			varianceShare: totalVariance > 0 ? (squared[s]! * variance) / totalVariance : 0,
			targetShare: weightTotal > 0 ? weights[s]! / weightTotal : 0,
			scoringReplicates: measured?.scoringReplicates?.[slot] ?? null,
			scoredRoots: measured?.scoredRoots?.[slot] ?? null,
		});
		if (!own) return [share('combined', combined)];
		const parts = techniquesOf(own);
		const apart = sum(parts.map(({ measured }) => measured.variance[slot]!));
		if (!(Math.abs(apart - combined) <= 1e-9 * Math.max(apart, combined)))
			throw new Error(`ws6-inventory-technique-mismatch:${sourceId}:${objective.objectiveId}`);
		return parts.map(({ technique, measured }) =>
			share(technique, measured.variance[slot]!, measured),
		);
	});
	const widest = shares.reduce<Ws6InventoryTechniqueShare | null>(
		(best, own) => (best && best.varianceShare >= own.varianceShare ? best : own),
		null,
	);
	return { shares, dominant: widest?.technique ?? 'combined' };
}

/**
 * Build the complete baseline inventory from the frozen targets and production
 * evidence. Counts, SE and targets are reproduced through the same equations as
 * `evaluateWs6TerminalChecks` and cross-checked against `reconcileWs6TerminalChecks`.
 */
export function buildWs6BaselineInventory(input: Ws6BaselineInventoryInput): Ws6BaselineInventory {
	const { targets, evidence } = input;
	const gains = input.gains ?? {};
	const report = evaluateWs6TerminalChecks(targets, evidence, gains);
	const reconciliation = reconcileWs6TerminalChecks({
		targets,
		evidence,
		gains,
		...(input.darkProofs ? { darkProofs: input.darkProofs } : {}),
		...(input.diagnostics ? { diagnostics: input.diagnostics } : {}),
	});
	const reconciledById = new Map(reconciliation.objectives.map((o) => [o.objectiveId, o]));
	const { slot: scoredSlots } = ws6ObjectiveNumbers(targets, evidence, gains);
	const rows: Ws6InventoryRow[] = [];
	for (const [index, objective] of targets.objectives.entries()) {
		const { shares, dominant } = buildSourceShares(
			objective,
			index,
			scoredSlots[index]!,
			input,
			gains,
		);
		const reconciled = reconciledById.get(objective.objectiveId)!;
		rows.push({
			objectiveId: objective.objectiveId,
			family: familyOf(objective),
			kind: objective.kind,
			regionKind: objective.regionKind,
			channel: objective.channel,
			leafCount: slotCount(objective),
			target: reconciled.target,
			se: reconciled.se,
			ratio: reconciled.ratio,
			status: reconciled.status,
			cause: reconciled.cause,
			dominantTechnique: dominant,
			sources: shares,
		});
	}
	const familyMap = new Map<string, Ws6InventoryRow[]>();
	for (const family of WS6_INVENTORY_FAMILIES) familyMap.set(family, []);
	for (const row of rows) {
		const list = familyMap.get(row.family) ?? [];
		list.push(row);
		familyMap.set(row.family, list);
	}
	const sources = targets.sourceIds.map((sourceId, s) => {
		const own = input.techniques?.[s];
		return {
			sourceId,
			techniques: own
				? techniquesOf(own).map(({ technique, measured }) => ({
						technique,
						drawnPerReplicate: measured.drawnPerReplicate,
					}))
				: [{ technique: 'combined' as const, drawnPerReplicate: null }],
			seeds: [...(input.randomizationIdsBySource?.[sourceId] ?? [])],
		};
	});
	const families: Ws6InventoryFamilySummary[] = [...familyMap.entries()].map(([family, list]) => {
		const dominantTechniques: Record<string, number> = {};
		for (const row of list)
			dominantTechniques[row.dominantTechnique] =
				(dominantTechniques[row.dominantTechnique] ?? 0) + 1;
		return {
			family,
			objectives: list.length,
			met: list.filter((row) => row.status === 'met').length,
			missed: list.filter((row) => row.status === 'missed').length,
			unsupported: list.filter((row) => row.status === 'unsupported').length,
			limited: list.filter((row) => row.status === 'limited').length,
			dominantTechniques,
		};
	});
	// Reproduce the frozen report's families exactly.
	const reportByFamily = new Map(report.groups.map((group) => [group.group, group]));
	for (const family of families) {
		const group = reportByFamily.get(family.family);
		if (!group) {
			if (family.objectives > 0) throw new Error(`ws6-inventory-family-missing:${family.family}`);
			continue;
		}
		if (
			group.objectives !== family.objectives ||
			group.missed !== family.missed ||
			group.unsupported !== family.unsupported
		) {
			throw new Error(`ws6-inventory-group-mismatch:${family.family}`);
		}
	}
	return {
		contract: 'g4-ws6-baseline-inventory/v2',
		designEpoch: input.designEpoch ?? null,
		planKey: input.planKey ?? null,
		replicates: input.replicates ?? Math.max(0, ...sources.map(({ seeds }) => seeds.length)),
		sources,
		families,
		rows,
		fieldNoise: evidence.fieldNoise ?? null,
	};
}
