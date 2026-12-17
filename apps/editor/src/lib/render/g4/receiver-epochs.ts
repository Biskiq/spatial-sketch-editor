/**
 * G4 Stage 2c · fresh independent pilot epochs, pilot/training exclusion and
 * pilot-only provisional previews (B8, C8).
 *
 * Every refinement epoch allocates fresh discovery/split-a/split-b/training
 * pilots validated by `validatePilotIndependence` and Authority 2's
 * `validateProposalOrigin`. Pilot and training plans never enter
 * `RawMeasureStore` or reported estimation totals. Pilot-derived previews are
 * explicitly tagged `status: 'provisional'` and stay refused by default
 * integration unless `allowProvisional: true` is passed.
 */
import { basisLayoutKey, type BasisLayout } from './basis-layout';
import type { Point2 } from './chart-geometry';
import { freezeContract, issue, type ValidationIssue } from './contract';
import { validateProposalOrigin, type ProposalOrigin } from './random-coordinates';
import {
	validatePilotIndependence,
	type EstimationIdentity,
	type PilotIdentity,
	type PilotPurpose,
} from './receiver-pilots';
import type { BandwidthPlan } from './receiver-bandwidth';
import { isRegisteredReceiverMesh, type ReceiverMesh } from './receiver-coverage';
import {
	buildDeferredReconstructionField,
	type RawReceiverCellSource,
	type RawReceiverField,
	type RawReceiverFieldCell,
	type RawReceiverFieldSource,
	type ReconstructedReceiverField,
	type ReconstructionMethod,
} from './receiver-reconstruction';
import { projectFunctionalVector, type ScopedFunctional } from './measure-types';
import type { SourceUnits } from './units';

export type PilotEpoch = {
	readonly epochId: string;
	readonly sourceId: string;
	readonly measurementEpoch: string;
	readonly designEpoch: string;
	readonly proposalEpoch: string;
	readonly randomizationIds: Readonly<Record<PilotPurpose, string>>;
	readonly pilots: readonly PilotIdentity[];
	readonly proposalOrigin: ProposalOrigin;
};

export type PilotEpochAllocation =
	| { readonly ok: true; readonly epoch: PilotEpoch }
	| {
			readonly ok: false;
			readonly reason: string;
			readonly message: string;
			readonly issues?: readonly ValidationIssue[];
	  };

export type PilotEpochRegistry = {
	readonly contract: 'g4-pilot-epoch-registry/v1';
	allocate(input: {
		readonly sourceId: string;
		readonly estimation: EstimationIdentity;
		readonly epochIndex?: number;
		readonly purposes?: readonly PilotPurpose[];
	}): PilotEpochAllocation;
	validate(
		epoch: PilotEpoch,
		estimation: EstimationIdentity,
	): { readonly ok: boolean; readonly issues: readonly ValidationIssue[] };
	recordPilotRoots(epochId: string, sourceId: string, roots: number): void;
	getPilotTotals(): Readonly<Record<string, number>>;
	getReportedEstimationTotals(
		estimationRootsBySource: Readonly<Record<string, number>>,
	): Readonly<Record<string, number>>;
	isPilotRandomization(randomizationId: string): boolean;
	listEpochs(): readonly PilotEpoch[];
};

const DEFAULT_PILOT_PURPOSES: readonly PilotPurpose[] = [
	'discovery',
	'split-a',
	'split-b',
	'training',
];

function validateEpochAgainstEstimation(
	epoch: PilotEpoch,
	estimation: EstimationIdentity,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const independence = validatePilotIndependence(epoch.pilots, estimation);
	issues.push(...independence.issues);
	const estimationRandomizations = new Set(estimation.randomizationIds);
	validateProposalOrigin(
		epoch.proposalOrigin,
		{
			purpose: 'estimation',
			measurementEpoch: estimation.measurementEpoch,
			proposalEpoch: epoch.proposalEpoch,
			designEpoch: estimation.designEpoch,
			randomizationIds: estimationRandomizations,
		},
		'$.proposalOrigin',
		issues,
	);
	if (epoch.measurementEpoch === estimation.measurementEpoch)
		issues.push(
			issue(
				'$.measurementEpoch',
				'shared-measurement-epoch',
				'Pilot epoch measurementEpoch must differ from estimation.',
			),
		);
	if (epoch.designEpoch === estimation.designEpoch)
		issues.push(
			issue(
				'$.designEpoch',
				'shared-design-epoch',
				'Pilot epoch designEpoch must differ from estimation.',
			),
		);
	for (const randomizationId of Object.values(epoch.randomizationIds)) {
		if (estimationRandomizations.has(randomizationId))
			issues.push(
				issue(
					'$.randomizationIds',
					'shared-randomization',
					`Pilot randomization ${randomizationId} is shared with estimation.`,
				),
			);
	}
	return issues;
}

export function createPilotEpochRegistry(): PilotEpochRegistry {
	const epochs = new Map<string, PilotEpoch>();
	const usedMeasurementEpochs = new Set<string>();
	const usedDesignEpochs = new Set<string>();
	const usedProposalEpochs = new Set<string>();
	const usedRandomizations = new Set<string>();
	const pilotTotals: Record<string, number> = {};
	let sequence = 0;

	const uniqueId = (base: string, used: Set<string>, forbidden: ReadonlySet<string>): string => {
		let candidate = base;
		let suffix = 0;
		while (used.has(candidate) || forbidden.has(candidate)) {
			suffix += 1;
			candidate = `${base}-${suffix}`;
		}
		return candidate;
	};

	return {
		contract: 'g4-pilot-epoch-registry/v1',
		allocate(input) {
			if (typeof input.sourceId !== 'string' || input.sourceId.length === 0)
				return {
					ok: false,
					reason: 'invalid-source',
					message: 'Pilot epoch requires a nonempty source id.',
				};
			const estimation = input.estimation;
			const estimationRandomizations = new Set(estimation.randomizationIds);
			const epochIndex = input.epochIndex ?? sequence + 1;
			const purposes = input.purposes ?? DEFAULT_PILOT_PURPOSES;
			if (purposes.length === 0 || new Set(purposes).size !== purposes.length)
				return {
					ok: false,
					reason: 'invalid-purposes',
					message: 'Pilot epoch purposes must be nonempty and unique.',
				};
			const measurementEpoch = uniqueId(
				`pilot-measure-${epochIndex}-${input.sourceId}`,
				usedMeasurementEpochs,
				new Set([estimation.measurementEpoch]),
			);
			const designEpoch = uniqueId(
				`pilot-design-${epochIndex}-${input.sourceId}`,
				usedDesignEpochs,
				new Set([estimation.designEpoch]),
			);
			const proposalEpoch = uniqueId(
				`pilot-proposal-${epochIndex}-${input.sourceId}`,
				usedProposalEpochs,
				new Set([estimation.measurementEpoch]),
			);
			const randomizationIds = {} as Record<PilotPurpose, string>;
			for (const purpose of purposes) {
				randomizationIds[purpose] = uniqueId(
					`pilot-rand-${purpose}-${epochIndex}-${input.sourceId}`,
					usedRandomizations,
					estimationRandomizations,
				);
			}
			const pilots: PilotIdentity[] = purposes.map((purpose) =>
				freezeContract({
					purpose,
					sourceId: input.sourceId,
					measurementEpoch,
					designEpoch,
					randomizationId: randomizationIds[purpose]!,
				}),
			);
			const proposalOrigin: ProposalOrigin = freezeContract({
				kind: 'frozen-pilot' as const,
				pilotPurpose: 'discovery' as const,
				pilotMeasurementEpoch: measurementEpoch,
				pilotDesignEpoch: designEpoch,
				pilotRandomizationIds: purposes.map((purpose) => randomizationIds[purpose]!),
			});
			const epoch: PilotEpoch = freezeContract({
				epochId: `pilot-epoch-${epochIndex}-${input.sourceId}-${sequence + 1}`,
				sourceId: input.sourceId,
				measurementEpoch,
				designEpoch,
				proposalEpoch,
				randomizationIds,
				pilots,
				proposalOrigin,
			});
			const issues = validateEpochAgainstEstimation(epoch, estimation);
			if (issues.length > 0)
				return {
					ok: false,
					reason: 'pilot-epoch-not-independent',
					message: 'Pilot epoch failed independence validation.',
					issues,
				};
			sequence += 1;
			epochs.set(epoch.epochId, epoch);
			usedMeasurementEpochs.add(measurementEpoch);
			usedDesignEpochs.add(designEpoch);
			usedProposalEpochs.add(proposalEpoch);
			for (const randomizationId of Object.values(randomizationIds))
				usedRandomizations.add(randomizationId);
			return { ok: true, epoch };
		},
		validate(epoch, estimation) {
			const issues = validateEpochAgainstEstimation(epoch, estimation);
			return { ok: issues.length === 0, issues };
		},
		recordPilotRoots(epochId, sourceId, roots) {
			if (!epochs.has(epochId)) throw new Error(`Unknown pilot epoch ${epochId}.`);
			if (!Number.isInteger(roots) || roots < 0)
				throw new Error('Pilot roots must be a nonnegative integer.');
			pilotTotals[sourceId] = (pilotTotals[sourceId] ?? 0) + roots;
		},
		getPilotTotals() {
			return freezeContract({ ...pilotTotals });
		},
		getReportedEstimationTotals(estimationRootsBySource) {
			// Pilot and training roots are tracked separately and never added here.
			return freezeContract({ ...estimationRootsBySource });
		},
		isPilotRandomization(randomizationId) {
			return usedRandomizations.has(randomizationId);
		},
		listEpochs() {
			return Object.freeze([...epochs.values()]);
		},
	};
}

/** Reject pilot/training plans that share randomization ids with estimation/store plans. */
export function assertPilotPlansExcluded(input: {
	readonly epoch: PilotEpoch;
	readonly estimationRandomizationIds: readonly string[];
}): { readonly ok: boolean; readonly sharedRandomizationIds: readonly string[] } {
	const estimation = new Set(input.estimationRandomizationIds);
	const shared = Object.values(input.epoch.randomizationIds).filter((id) => estimation.has(id));
	return { ok: shared.length === 0, sharedRandomizationIds: shared };
}

export type PilotPreviewObservation = {
	readonly sourceId: string;
	readonly cellId: string;
	readonly pointChart: Point2;
	readonly weight: number;
	readonly rootId?: string;
	/** Optional per-channel score; defaults to scalar weight in channel 0. */
	readonly scoreBase?: readonly number[];
};

export type PilotProvisionalPreview = {
	readonly status: 'provisional';
	readonly epochId: string;
	readonly rawField: RawReceiverField;
	readonly field: ReconstructedReceiverField;
	readonly pilotRoots: number;
};

export type PilotPreviewResult =
	| { readonly ok: true; readonly preview: PilotProvisionalPreview }
	| { readonly ok: false; readonly reason: string; readonly message: string };

/**
 * Build a pilot-only provisional preview. The returned raw and reconstructed
 * fields are tagged `status: 'provisional'`; default integration refuses them.
 */
export function buildPilotProvisionalPreview(input: {
	readonly mesh: ReceiverMesh;
	readonly layout: BasisLayout;
	readonly sourceUnits: SourceUnits;
	readonly functional?: ScopedFunctional;
	readonly sourceBaseGains: Readonly<Record<string, number>>;
	readonly epoch: PilotEpoch;
	readonly observations: readonly PilotPreviewObservation[];
	readonly method: ReconstructionMethod;
	readonly bandwidthPlan?: BandwidthPlan;
	readonly generation?: number;
	readonly channelSignedness?: readonly boolean[];
}): PilotPreviewResult {
	if (!isRegisteredReceiverMesh(input.mesh))
		return {
			ok: false,
			reason: 'unregistered-receiver-mesh',
			message: 'Pilot preview requires a registered ReceiverMesh.',
		};
	if (!Array.isArray(input.observations) || input.observations.length === 0)
		return {
			ok: false,
			reason: 'empty-pilot-observations',
			message: 'Pilot preview requires at least one pilot observation.',
		};
	const functional: ScopedFunctional = input.functional ?? { kind: 'basis-channels' };
	const unitsProbe = projectFunctionalVector(
		new Array(input.layout.dimension).fill(0),
		input.layout,
		functional,
	);
	if (!unitsProbe.ok)
		return {
			ok: false,
			reason: 'invalid-functional',
			message: 'Functional projection is invalid for this basis layout.',
		};
	const dimension = unitsProbe.value.values.length;
	const channelUnits = unitsProbe.value.units;
	const channelSignedness =
		input.channelSignedness !== undefined
			? [...input.channelSignedness]
			: functional.kind === 'basis-channels'
				? input.layout.channels.map((channel) => channel.signed === true)
				: new Array<boolean>(dimension).fill(false);
	if (channelSignedness.length !== dimension)
		return {
			ok: false,
			reason: 'invalid-channel-signedness',
			message: 'channelSignedness must match the projected dimension.',
		};
	const leaves = input.mesh.cells
		.filter((cell) => cell.isLeaf)
		.sort((a, b) => (a.cellId < b.cellId ? -1 : a.cellId > b.cellId ? 1 : 0));
	const leafById = new Map(leaves.map((cell) => [cell.cellId, cell]));
	const fluxByCell = new Map<string, Map<string, number[]>>();
	const rootsBySource: Record<string, number> = {};
	const rootIdsBySource = new Map<string, Set<string>>();
	for (const observation of input.observations) {
		const cell = leafById.get(observation.cellId);
		if (!cell)
			return {
				ok: false,
				reason: 'unknown-pilot-cell',
				message: `Pilot observation targets unknown receiver cell ${observation.cellId}.`,
			};
		const gain = input.sourceBaseGains[observation.sourceId];
		if (!(gain !== undefined && Number.isFinite(gain) && gain >= 0))
			return {
				ok: false,
				reason: 'missing-source-gain',
				message: `Pilot observation source ${observation.sourceId} has no base gain.`,
			};
		if (!Number.isFinite(observation.weight) || observation.weight < 0)
			return {
				ok: false,
				reason: 'invalid-pilot-weight',
				message: 'Pilot observation weight must be finite and nonnegative.',
			};
		const score =
			observation.scoreBase !== undefined
				? [...observation.scoreBase]
				: [observation.weight, ...new Array<number>(Math.max(0, dimension - 1)).fill(0)];
		if (score.length !== dimension || !score.every((value) => Number.isFinite(value)))
			return {
				ok: false,
				reason: 'invalid-pilot-score',
				message: 'Pilot observation score must match the projected dimension and be finite.',
			};
		let bySource = fluxByCell.get(cell.cellId);
		if (!bySource) {
			bySource = new Map();
			fluxByCell.set(cell.cellId, bySource);
		}
		let flux = bySource.get(observation.sourceId);
		if (!flux) {
			flux = new Array<number>(dimension).fill(0);
			bySource.set(observation.sourceId, flux);
		}
		for (let channel = 0; channel < dimension; channel++)
			flux[channel] = flux[channel]! + score[channel]!;
		let rootIds = rootIdsBySource.get(observation.sourceId);
		if (!rootIds) {
			rootIds = new Set();
			rootIdsBySource.set(observation.sourceId, rootIds);
		}
		rootIds.add(observation.rootId ?? `pilot-${observation.sourceId}-${rootIds.size}`);
	}
	let pilotRoots = 0;
	const sources: Record<string, RawReceiverFieldSource> = {};
	for (const sourceId of [...rootIdsBySource.keys()].sort()) {
		const roots = rootIdsBySource.get(sourceId)!.size;
		pilotRoots += roots;
		rootsBySource[sourceId] = roots;
		sources[sourceId] = freezeContract({
			sourceId,
			baseGain: input.sourceBaseGains[sourceId]!,
			roots,
			misses: 0,
		});
	}
	const cells: Record<string, RawReceiverFieldCell> = {};
	for (const cell of leaves) {
		const perSource: Record<string, RawReceiverCellSource> = {};
		for (const sourceId of Object.keys(sources).sort()) {
			const roots = rootsBySource[sourceId]!;
			const flux =
				fluxByCell.get(cell.cellId)?.get(sourceId) ?? new Array<number>(dimension).fill(0);
			const density = flux.map((value) => value / (roots * Math.max(cell.coveredAreaM2, 1e-30)));
			perSource[sourceId] = freezeContract({
				sourceId,
				roots,
				fluxBase: [...flux],
				densityBase: density,
				absFluxBase: flux.map((value) => Math.abs(value)),
				inheritedCount: 0,
				collapsedFraction: 0,
			});
		}
		cells[cell.cellId] = freezeContract({
			cellId: cell.cellId,
			supportLeafId: cell.measureLeafId,
			coveredAreaM2: cell.coveredAreaM2,
			perSource,
		});
	}
	const rawField: RawReceiverField = freezeContract({
		contract: 'g4-raw-receiver-field/v1' as const,
		generation: input.generation ?? 0,
		status: 'provisional' as const,
		basisKey: basisLayoutKey(input.layout),
		dimension,
		channelSignedness,
		channelUnits,
		sources,
		cells,
		omittedMassBound: 0,
	});
	const reconstructed = buildDeferredReconstructionField({
		mesh: input.mesh,
		rawField,
		gains: input.sourceBaseGains,
		sourceFilter: null,
		method: input.method,
		allowProvisional: true,
		...(input.bandwidthPlan ? { bandwidthPlan: input.bandwidthPlan } : {}),
	});
	if (!reconstructed.ok)
		return {
			ok: false,
			reason: reconstructed.reason,
			message: reconstructed.message,
		};
	if (reconstructed.field.status !== 'provisional')
		return {
			ok: false,
			reason: 'provisional-status-lost',
			message: 'Pilot preview reconstruction did not preserve provisional status.',
		};
	return {
		ok: true,
		preview: freezeContract({
			status: 'provisional' as const,
			epochId: input.epoch.epochId,
			rawField,
			field: reconstructed.field,
			pilotRoots,
		}),
	};
}
