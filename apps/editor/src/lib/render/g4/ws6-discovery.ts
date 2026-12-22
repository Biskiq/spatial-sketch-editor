/**
 * G4 Stage 6b WS6-correct · geometry-guided discovery for one source.
 *
 * Every wave launches with the analytic geometry guide. Receiver scores are
 * ranked in the planner's base quadrants, and each complete target-branch root
 * feeds its launch bin. Base-branch roots count as evidence but never fit.
 */
import { runCooperativeSteps, type SliceClock } from '../optics/cooperative';
import type { ForwardTransportContext } from './forward-surface-address';
import {
	createDiscoveryEvidenceCollector,
	receiverLaunchGuideSteps,
	type DiscoveryRootRecord,
	discoveryWaveIntervalsFromDiagnostics,
	frozenPilotProvenance,
	type LaunchGuide,
} from './launch-guide';
import type { ReceiverMesh } from './receiver-coverage';
import type { createWs6BaseQuadrantLocator } from './ws6-adaptive-mesh';
import { traceWs6PilotRange, Ws6CasterTally, ws6PilotDepositScores } from './ws6-pilots';

export const WS6_DISCOVERY_FIRST_WAVE_ROOTS = 8192;
export const WS6_DISCOVERY_MAX_ROOTS = 65_536;

export type Ws6SourceDiscovery = {
	/** Receiver-fitted guide, or null when no face earned a fitted table. */
	readonly fittedGuide: LaunchGuide | null;
	/** Fitting was refused by its memory reservation. */
	readonly fittingRefused: boolean;
	readonly observedCasters: readonly string[];
	readonly litChartKeys: readonly string[];
	/** Every required caster reached 64 scored roots and ESS 64. */
	readonly evidenceSatisfied: boolean;
	readonly roots: number;
};

/** Run discovery waves and freeze the source guide; `null` means cancelled. */
export async function runWs6SourceDiscovery(input: {
	readonly sourceId: string;
	/** Analytic guide usable for this source; absent sources launch unguided. */
	readonly geometryGuide: LaunchGuide | undefined;
	readonly requiredCasters: readonly string[];
	readonly mesh: ReceiverMesh;
	readonly locator: ReturnType<typeof createWs6BaseQuadrantLocator>;
	readonly openWave: (
		wave: number,
		roots: number,
	) => {
		readonly transport: ForwardTransportContext;
		readonly randomizationIds: readonly string[];
	};
	readonly pilotEpoch: string;
	/** Bytes admitted for the fit, or null when no shared ledger is present. */
	readonly availableBytes: number | null;
	readonly clock: SliceClock;
	readonly shouldStop: () => boolean;
}): Promise<Ws6SourceDiscovery | null> {
	const { geometryGuide, locator } = input;
	const chartByLeaf = new Map(
		input.mesh.cells
			.filter((cell) => cell.isLeaf)
			.map((cell) => [cell.cellId, cell.chartKey] as const),
	);
	const boxes = geometryGuide?.boxes.map(({ targetId, occurrencePath, min, max }) => ({
		targetId,
		occurrencePath,
		min,
		max,
	}));
	let collector: ReturnType<typeof createDiscoveryEvidenceCollector> | null = null;
	if (boxes && boxes.length > 0) {
		collector = createDiscoveryEvidenceCollector({ boxes });
		if (!collector.ok)
			throw new Error(`WS6 discovery collector refused: ${collector.issues[0]?.message}`);
	}
	const tally = new Ws6CasterTally();
	const litCharts = new Set<string>();
	const randomizationIds: string[] = [];
	let cumulative = 0;
	let satisfied = false;
	for (let wave = 0; cumulative < WS6_DISCOVERY_MAX_ROOTS && !satisfied; wave++) {
		const count = wave === 0 ? WS6_DISCOVERY_FIRST_WAVE_ROOTS : cumulative;
		const opened = input.openWave(wave, count);
		randomizationIds.push(...opened.randomizationIds);
		const records: DiscoveryRootRecord[] = [];
		const completed = await traceWs6PilotRange({
			transport: opened.transport,
			replicateId: 'r0',
			count,
			clock: input.clock,
			phase: 'ws6-discovery',
			shouldStop: input.shouldStop,
			onRoot(trace, ordinal) {
				const observations: { quadrantId: string; rankingScalar: number }[] = [];
				let score = 0;
				for (const deposit of trace.closedRoot?.deposits ?? []) {
					const chart = deposit.address.chart;
					const chartKey = chartByLeaf.get(deposit.leafId);
					if (chart.kind !== 's1-chart' || chartKey === undefined) continue;
					const { ranking } = ws6PilotDepositScores(deposit.payload);
					if (!(Number.isFinite(ranking) && ranking > 0)) continue;
					const quadrantId = locator.locate(chartKey, [chart.u, chart.v]);
					if (quadrantId === null) continue;
					score += ranking;
					litCharts.add(chartKey);
					observations.push({ quadrantId, rankingScalar: ranking });
				}
				if (trace.firstCasterOccurrencePath !== undefined)
					tally.add(trace.firstCasterOccurrencePath, score);
				if (!collector) return;
				const launch = trace.launchTrace;
				const targeted = launch !== undefined && launch.target >= 0;
				records.push({
					wave,
					ordinal,
					rootId: `${wave}:${ordinal}`,
					observations,
					targetBranch: targeted,
					target: targeted ? launch.target : 0,
					face: targeted ? launch.face : 0,
					bin: targeted ? launch.bin : 0,
					// Deposit scores already carry the full reciprocal mixture density.
					mixtureWeight: 1,
				});
			},
		});
		if (!completed) return null;
		if (collector?.ok) {
			input.clock.beginUnit('ws6-guide-fit');
			const wrote = await runCooperativeSteps(
				collector.value.addWaveSteps(records),
				input.clock,
				input.shouldStop,
			);
			input.clock.endUnit();
			if (!wrote) return null;
			const added = wrote.value;
			if (!added.ok) throw new Error(`WS6 discovery wave refused: ${added.message}`);
		}
		cumulative += count;
		satisfied = tally.proves(input.requiredCasters);
	}
	const base = {
		observedCasters: tally.casters(),
		litChartKeys: [...litCharts].sort(),
		evidenceSatisfied: satisfied,
		roots: cumulative,
	};
	if (!geometryGuide || !boxes || !collector?.ok)
		return { ...base, fittedGuide: null, fittingRefused: false };
	const sealed = collector.value.seal();
	if (!sealed.ok) throw new Error('WS6 discovery evidence could not be sealed.');
	input.clock.beginUnit('ws6-guide-fit');
	const fit = receiverLaunchGuideSteps({
		supportKey: geometryGuide.supportKey,
		pilotKey: input.pilotEpoch,
		boxes,
		evidence: sealed.value.evidence,
		provenance: frozenPilotProvenance({
			pilotKind: 'ws6-receiver-discovery',
			pilotMeasurementEpoch: `pilot-measure:${input.pilotEpoch}`,
			pilotDesignEpoch: input.pilotEpoch,
			pilotRandomizationIds: randomizationIds,
			discoveryWaveIntervals: discoveryWaveIntervalsFromDiagnostics(sealed.value.diagnostics),
		}),
		...(input.availableBytes !== null
			? {
					reservation: {
						availableBytes: input.availableBytes,
						baseQuadrants: locator.quadrantCount,
						activeTrainingSources: 1,
					},
				}
			: {}),
	});
	const settled = await runCooperativeSteps(fit, input.clock, input.shouldStop);
	input.clock.endUnit();
	if (!settled) return null;
	const frozen = settled.value;
	if (!frozen.ok) {
		if (frozen.issues.some((entry) => entry.code === 'insufficient-guide-capacity'))
			return { ...base, fittedGuide: null, fittingRefused: true };
		throw new Error(`WS6 launch guide refused: ${frozen.issues[0]?.message}`);
	}
	const fitted = frozen.value.boxes.some((box) =>
		box.tables.some((table) => table.mode === 'fitted'),
	);
	return { ...base, fittedGuide: fitted ? frozen.value : null, fittingRefused: false };
}
