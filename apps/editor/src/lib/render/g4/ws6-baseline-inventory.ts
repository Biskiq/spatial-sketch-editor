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
	readonly technique: Ws6InventoryTechnique;
	/** Standard error of the production mean on the same worst slot as the row. */
	readonly se: number;
	/** Share of this source's variance in the combined row variance. */
	readonly varianceShare: number;
	/** Share of this source's target contribution in the row target. */
	readonly targetShare: number;
	/** Production roots scored for this source across replicates. */
	readonly scoredRoots: number;
	readonly rootsPerReplicate: readonly number[];
	readonly seeds: readonly string[];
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
	readonly scoredRoots: number;
	readonly seeds: readonly string[];
	readonly sources: readonly Ws6InventoryTechniqueShare[];
};

export type Ws6InventoryFamilySummary = {
	readonly family: string;
	readonly objectives: number;
	readonly met: number;
	readonly missed: number;
	readonly unsupported: number;
	readonly limited: number;
	readonly scoredRootsBySource: Readonly<Record<string, number>>;
	readonly seedsBySource: Readonly<Record<string, readonly string[]>>;
	readonly dominantTechniques: Readonly<Record<string, number>>;
};

export type Ws6BaselineInventory = {
	readonly contract: 'g4-ws6-baseline-inventory/v1';
	readonly designEpoch: string | null;
	readonly planKey: string | null;
	readonly replicates: number;
	readonly sources: readonly {
		readonly sourceId: string;
		readonly scoredRoots: number;
		readonly rootsPerReplicate: readonly number[];
		readonly seeds: readonly string[];
	}[];
	readonly families: readonly Ws6InventoryFamilySummary[];
	readonly rows: readonly Ws6InventoryRow[];
	/** Field noise is an aim of its own and is never folded into the six families. */
	readonly fieldNoise: Ws6FieldNoise | null;
};

export type Ws6InventoryTechniqueEvidence = {
	/** Per-source variance slots for photons, direct gather and planar integration. */
	readonly forward?: readonly (readonly number[])[];
	readonly gather?: readonly (readonly number[])[];
	readonly planar?: readonly (readonly number[])[];
};

export type Ws6BaselineInventoryInput = {
	readonly targets: Ws6TerminalTargets;
	readonly evidence: Ws6TerminalEvidence;
	/** Current gains relative to the evidence radiometry; targets are already current. */
	readonly gains?: Readonly<Record<string, number>>;
	/** Per-source roots per replicate that scored the evidence. */
	readonly rootsBySource?: readonly (readonly number[])[];
	/** Production randomization identities, one per replicate for each source. */
	readonly randomizationIdsBySource?: Readonly<Record<string, readonly string[]>>;
	readonly designEpoch?: string | null;
	readonly planKey?: string | null;
	readonly technique?: Ws6InventoryTechniqueEvidence;
	readonly supportObserved?: ReadonlySet<string> | readonly boolean[];
	readonly diagnostics?: ReadonlyMap<string, Ws6ObjectiveDiagnostics>;
};

const slotCount = (objective: Ws6TerminalObjective): number =>
	objective.kind === 'peak' ? objective.leaves.length : 1;

const familyOf = (objective: Ws6TerminalObjective): string =>
	`${objective.kind}:${objective.regionKind}`;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function buildSourceShares(
	objective: Ws6TerminalObjective,
	slot: number,
	targets: Ws6TerminalTargets,
	evidence: Ws6TerminalEvidence,
	gains: Readonly<Record<string, number>>,
	rootsBySource: readonly (readonly number[])[] | undefined,
	randomizationIdsBySource: Readonly<Record<string, readonly string[]>> | undefined,
	technique: Ws6InventoryTechniqueEvidence | undefined,
): { readonly shares: readonly Ws6InventoryTechniqueShare[]; readonly dominant: Ws6InventoryTechnique } {
	const hasBreakdown =
		technique?.forward !== undefined ||
		technique?.gather !== undefined ||
		technique?.planar !== undefined;
	const totalVariance = targets.sourceIds.reduce((total, id, s) => {
		const factor = gains[id] ?? 1;
		return total + factor * factor * (evidence.varianceBySource[s]?.[slot] ?? 0);
	}, 0);
	const fraction = objective.fraction;
	const floorFraction = objective.floorFraction;
	const sourceWeights = targets.sourceIds.map((id, s) => {
		const factor = gains[id] ?? 1;
		const gathered = factor * (evidence.gatheredBySource?.[s]?.[slot] ?? 0);
		const scale = fraction * ((objective.scaleBySource[s] ?? 0) + gathered);
		const floor = floorFraction * (objective.floorBySource[s] ?? 0);
		return Math.max(0, Math.max(scale, floor));
	});
	const weightTotal = sum(sourceWeights);
	const shares: Ws6InventoryTechniqueShare[] = [];
	for (const [s, sourceId] of targets.sourceIds.entries()) {
		const roots = rootsBySource?.[s] ?? [];
		const seeds = randomizationIdsBySource?.[sourceId] ?? [];
		const factor = gains[sourceId] ?? 1;
		const combinedVar = factor * factor * (evidence.varianceBySource[s]?.[slot] ?? 0);
		const forwardVar = hasBreakdown ? factor * factor * (technique?.forward?.[s]?.[slot] ?? 0) : null;
		const gatherVar = hasBreakdown ? factor * factor * (technique?.gather?.[s]?.[slot] ?? 0) : null;
		const planarVar = hasBreakdown ? factor * factor * (technique?.planar?.[s]?.[slot] ?? 0) : null;
		const parts: readonly { readonly technique: Ws6InventoryTechnique; readonly variance: number }[] = hasBreakdown
			? [
					{ technique: 'forward', variance: forwardVar ?? 0 },
					{ technique: 'gather', variance: gatherVar ?? 0 },
					{ technique: 'planar', variance: planarVar ?? 0 },
				]
			: [{ technique: 'combined', variance: combinedVar }];
		const ownTotal = hasBreakdown
			? (forwardVar ?? 0) + (gatherVar ?? 0) + (planarVar ?? 0)
			: combinedVar;
		const sourceShare = weightTotal > 0 ? sourceWeights[s]! / weightTotal : 1 / targets.sourceIds.length;
		for (const part of parts) {
			shares.push({
				sourceId,
				technique: part.technique,
				se: Math.sqrt(Math.max(0, part.variance)),
				varianceShare: totalVariance > 0 ? part.variance / totalVariance : 0,
				targetShare: sourceShare,
				scoredRoots: sum(roots),
				rootsPerReplicate: roots,
				seeds,
			});
		}
	}
	let dominant: Ws6InventoryTechnique = shares[0]?.technique ?? 'combined';
	let dominantShare = shares[0]?.varianceShare ?? -1;
	for (const share of shares)
		if (share.varianceShare > dominantShare) {
			dominant = share.technique;
			dominantShare = share.varianceShare;
		}
	return { shares, dominant };
}

/**
 * Build the complete baseline inventory from the frozen targets and production
 * evidence. Counts, SE and targets are reproduced through the same equations as
 * `evaluateWs6TerminalChecks` and cross-checked against `reconcileWs6TerminalChecks`.
 */
export function buildWs6BaselineInventory(
	input: Ws6BaselineInventoryInput,
): Ws6BaselineInventory {
	const { targets, evidence } = input;
	const gains = input.gains ?? {};
	const report = evaluateWs6TerminalChecks(targets, evidence, gains);
	const reconciliation = reconcileWs6TerminalChecks({
		targets,
		evidence,
		gains,
		...(input.supportObserved ? { supportObserved: input.supportObserved } : {}),
		...(input.diagnostics ? { diagnostics: input.diagnostics } : {}),
	});
	const reconciledById = new Map(reconciliation.objectives.map((o) => [o.objectiveId, o]));
	const squared = targets.sourceIds.map((id) => (gains[id] ?? 1) ** 2);
	const gatheredLight = (index: number) =>
		(evidence.gatheredBySource ?? []).reduce(
			(total, scales, s) => total + (gains[targets.sourceIds[s]!] ?? 1) * (scales[index] ?? 0),
			0,
		);
	const rows: Ws6InventoryRow[] = [];
	let slotBase = 0;
	for (const [index, objective] of targets.objectives.entries()) {
		const slots = slotCount(objective);
		let worstSlot = 0;
		let maxVariance = -1;
		for (let slot = 0; slot < slots; slot++) {
			let combined = 0;
			for (let s = 0; s < squared.length; s++)
				combined += squared[s]! * (evidence.varianceBySource[s]?.[slotBase + slot] ?? 0);
			if (combined > maxVariance) {
				maxVariance = combined;
				worstSlot = slot;
			}
		}
		const se = Math.sqrt(Math.max(0, maxVariance));
		const target = Math.max(
			objective.fraction * (sum(objective.scaleBySource) + gatheredLight(index)),
			objective.floorFraction * sum(objective.floorBySource),
		);
		const ratio = target === 0 ? (se === 0 ? 0 : Number.POSITIVE_INFINITY) : se / target;
		const slot = slotBase + worstSlot;
		const { shares, dominant } = buildSourceShares(
			objective,
			slot,
			targets,
			evidence,
			gains,
			input.rootsBySource,
			input.randomizationIdsBySource,
			input.technique,
		);
		const reconciled = reconciledById.get(objective.objectiveId)!;
		const allSeeds = [...new Set(shares.flatMap((share) => share.seeds))];
		const scoredRoots = shares
			.filter((share) => share.technique === (shares[0]?.technique ?? 'combined'))
			.reduce((total, share) => total + share.scoredRoots, 0);
		rows.push({
			objectiveId: objective.objectiveId,
			family: familyOf(objective),
			kind: objective.kind,
			regionKind: objective.regionKind,
			channel: objective.channel,
			leafCount: slots,
			target: reconciled.target,
			se: reconciled.se,
			ratio: reconciled.ratio,
			status: reconciled.status,
			cause: reconciled.cause,
			dominantTechnique: dominant,
			scoredRoots,
			seeds: allSeeds,
			sources: shares,
		});
		// Guard the duplicate numeric equation against the authoritative reconciliation.
		if (
			Math.abs(target - reconciled.target) > 1e-12 * Math.max(1, Math.abs(target)) ||
			Math.abs(se - reconciled.se) > 1e-12 * Math.max(1, se) ||
			(Number.isFinite(ratio) && Number.isFinite(reconciled.ratio) && Math.abs(ratio - reconciled.ratio) > 1e-12 * Math.max(1, ratio))
		) {
			throw new Error(`ws6-inventory-accounting-mismatch:${objective.objectiveId}`);
		}
		slotBase += slots;
	}
	const familyMap = new Map<string, Ws6InventoryRow[]>();
	for (const family of WS6_INVENTORY_FAMILIES) familyMap.set(family, []);
	for (const row of rows) {
		const list = familyMap.get(row.family) ?? [];
		list.push(row);
		familyMap.set(row.family, list);
	}
	const rootsBySource = input.rootsBySource ?? [];
	const sources = targets.sourceIds.map((sourceId, s) => ({
		sourceId,
		scoredRoots: sum(rootsBySource[s] ?? []),
		rootsPerReplicate: [...(rootsBySource[s] ?? [])],
		seeds: [...(input.randomizationIdsBySource?.[sourceId] ?? [])],
	}));
	const families: Ws6InventoryFamilySummary[] = [...familyMap.entries()].map(([family, list]) => {
		const scoredRootsBySource: Record<string, number> = {};
		const seedsBySource: Record<string, readonly string[]> = {};
		const dominantTechniques: Record<string, number> = {};
		for (const sourceId of targets.sourceIds) {
			scoredRootsBySource[sourceId] = sum(input.rootsBySource?.[targets.sourceIds.indexOf(sourceId)] ?? []);
			seedsBySource[sourceId] = [...(input.randomizationIdsBySource?.[sourceId] ?? [])];
		}
		for (const row of list)
			dominantTechniques[row.dominantTechnique] = (dominantTechniques[row.dominantTechnique] ?? 0) + 1;
		return {
			family,
			objectives: list.length,
			met: list.filter((row) => row.status === 'met').length,
			missed: list.filter((row) => row.status === 'missed').length,
			unsupported: list.filter((row) => row.status === 'unsupported').length,
			limited: list.filter((row) => row.status === 'limited').length,
			scoredRootsBySource,
			seedsBySource,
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
		contract: 'g4-ws6-baseline-inventory/v1',
		designEpoch: input.designEpoch ?? null,
		planKey: input.planKey ?? null,
		replicates: Math.max(
			0,
			...targets.sourceIds.map(
				(sourceId) => input.randomizationIdsBySource?.[sourceId]?.length ?? 0,
			),
			...rootsBySource.map((roots) => roots.length),
		),
		sources,
		families,
		rows,
		fieldNoise: evidence.fieldNoise ?? null,
	};
}
