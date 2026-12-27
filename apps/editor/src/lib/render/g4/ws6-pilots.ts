/**
 * G4 Stage 6b WS6-correct · blind pilot tracing.
 *
 * One pilot block per source supplies the whole design: caster evidence, the two
 * independent halves that choose the partition, and the root variances that set
 * production targets. Pilot roots never enter a production store: each closed
 * root is folded into compact design evidence and dropped.
 */
import { drainSteps, type SliceClock } from '../optics/cooperative';
import type { ForwardTransportContext } from './forward-surface-address';
import {
	type ForwardRootTraceResult,
	primeForwardPlanSteps,
	traceForwardRoot,
	validateForwardProducerBinding,
} from './forward-transport';
import { pathAim, pathShares, type AimEvidence, type PathBudget } from './path-budgets';
import { projectSpectralBundle } from './wavelength-lanes';
import { recordedPilotSteps } from './photon-block';
import type { PhotonRecords } from './photon-records';
import {
	markRayInNoteGrid,
	NOTE_ALWAYS,
	spatialNoteGridOf,
	type PilotRepairCache,
} from './pilot-repair';
import type { PathRecorder } from './solve-help';
import type { ReceiverCell, ReceiverMesh } from './receiver-coverage';
import type {
	Ws6CasterEvidence,
	Ws6PilotStream,
	Ws6ReceiverObservation,
} from './ws6-adaptive-mesh';
import { WS6_BASE_ROOTS, WS6_REPLICATE_COUNT } from './ws6-allocation';
import type { Ws6ValidationAllocationSource } from './ws6-validation-allocation';

/** Roots traced between deadline and cancellation checks (contract: 1–16). */
export const WS6_PILOT_MICRO_BATCH_ROOTS = 8;

/** Distinct scored roots and root ESS that prove one source × caster in a pilot. */
export const WS6_CASTER_EVIDENCE_MINIMUM = 64;

const LUMA = [0.2126, 0.7152, 0.0722] as const;

type PilotDeposit = NonNullable<ForwardRootTraceResult['closedRoot']>['deposits'][number];

/** What a pilot asks of a root, whoever traced it. */
export type PilotRoot = {
	readonly firstCasterOccurrencePath?: string | undefined;
	readonly closedRoot?: {
		readonly deposits: readonly (Pick<PilotDeposit, 'leafId' | 'payload'> & {
			readonly address: Pick<PilotDeposit['address'], 'chart'>;
		})[];
	} | null;
	readonly stats: Pick<ForwardRootTraceResult['stats'], 'queries'> & {
		/** Absent where nobody counted them. */
		readonly triangles?: number;
	};
	/** Conservative 64-bit spatial note over the scene's note grid (including misses). */
	readonly note?: readonly [number, number];
};

/**
 * Absolute physical scores of one deposit: `ranking` sums the linear channels
 * (planner and guide), `luma` weights them, `channels` keeps each apart.
 */
export function ws6PilotDepositScores(payload: PilotDeposit['payload']): {
	readonly ranking: number;
	readonly luma: number;
	readonly channels: readonly number[];
} {
	const channels =
		payload.kind === 'rgb-control'
			? payload.linearRgb.map(Math.abs)
			: payload.kind === 'spectral-bundle'
				? projectSpectralBundle(payload).map(Math.abs)
				: payload.lanes.map((lane) => Math.abs(lane.extensiveWeight));
	let ranking = 0;
	for (const value of channels) ranking += value;
	const luma =
		channels.length === 3
			? LUMA[0] * channels[0]! + LUMA[1] * channels[1]! + LUMA[2] * channels[2]!
			: ranking;
	return { ranking, luma, channels };
}

/** Trace `[0, count)` of one pilot replicate; resolves `false` when cancelled. */
export async function traceWs6PilotRange(input: {
	readonly transport: ForwardTransportContext;
	readonly replicateId: string;
	readonly count: number;
	readonly clock: SliceClock;
	readonly phase: string;
	readonly shouldStop: () => boolean;
	/** What another tracer wrote down of these roots, if one did. */
	readonly records?: Promise<PhotonRecords | null> | null;
	/** Optional spatial note grid for conservative CPU ray-note recording. */
	readonly noteGrid?: import('./pilot-repair').SpatialNoteGrid | undefined;
	readonly onRoot: (trace: PilotRoot, ordinal: number) => void;
}): Promise<boolean> {
	const { transport, replicateId, count, clock, shouldStop, onRoot } = input;
	const binding = validateForwardProducerBinding(transport, replicateId, 0, count);
	if (!binding.ok)
		throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
	clock.beginUnit(input.phase);
	for (const _ of primeForwardPlanSteps(binding))
		if (!(await clock.checkpoint(shouldStop))) return false;
	if (input.records) {
		clock.endUnit();
		const records = await input.records;
		if (shouldStop()) return false;
		clock.beginUnit(input.phase);
		if (records) {
			const range = {
				sourceId: transport.source.sourceId,
				replicateId,
				firstOrdinal: 0,
				count,
			};
			for (const _ of recordedPilotSteps({
				ctx: transport,
				binding,
				range,
				records,
				noteGrid: input.noteGrid,
				onRoot,
			}))
				if (!(await clock.checkpoint(shouldStop))) return false;
			return true;
		}
	}
	for (let ordinal = 0; ordinal < count; ordinal++) {
		// The first root of a session runs cold and can cost most of a slice alone.
		const paused = ordinal <= 1 || ordinal % WS6_PILOT_MICRO_BATCH_ROOTS === 0;
		if (paused && !(await clock.checkpoint(shouldStop))) return false;
		if (input.noteGrid) {
			const notePair: [number, number] = [0, 0];
			const traced = traceForwardRoot(transport, replicateId, ordinal, binding, (o, d, t) =>
				markRayInNoteGrid(input.noteGrid!, o, d, t, notePair),
			);
			onRoot({ ...traced, note: notePair }, ordinal);
		} else {
			onRoot(traceForwardRoot(transport, replicateId, ordinal, binding), ordinal);
		}
	}
	return !shouldStop();
}

/** Mean root work `1 + traversed interactions + evaluated guide boxes`, summed over roots. */
export class Ws6PilotWork {
	#roots = 0;
	#interactions = 0;
	readonly #guideBoxes: number;

	constructor(guideBoxes: number) {
		this.#guideBoxes = guideBoxes;
	}

	add(interactions: number): void {
		this.#roots += 1;
		this.#interactions += interactions;
	}

	get mean(): number {
		return this.#roots === 0 ? 1 : 1 + this.#interactions / this.#roots + this.#guideBoxes;
	}
}

/** Distinct scored roots and weight ESS grouped by the first caster actually hit. */
export class Ws6CasterTally {
	readonly #groups = new Map<string, { roots: number; sum: number; squares: number }>();

	add(casterId: string, rootScore: number): void {
		if (!(Number.isFinite(rootScore) && rootScore > 0)) return;
		const group = this.#groups.get(casterId) ?? { roots: 0, sum: 0, squares: 0 };
		group.roots += 1;
		group.sum += rootScore;
		group.squares += rootScore * rootScore;
		this.#groups.set(casterId, group);
	}

	casters(): readonly string[] {
		return [...this.#groups.keys()].sort();
	}

	evidence(): Record<string, Ws6CasterEvidence> {
		return Object.fromEntries(
			this.casters().map((casterId) => {
				const group = this.#groups.get(casterId)!;
				return [
					casterId,
					{ scoredRoots: group.roots, ess: (group.sum * group.sum) / group.squares },
				];
			}),
		);
	}

	/** Whether every named caster has at least 64 distinct scored roots and ESS 64. */
	proves(casterIds: readonly string[]): boolean {
		const evidence = this.evidence();
		return casterIds.every((casterId) => {
			const entry = evidence[casterId];
			return (
				entry !== undefined &&
				entry.scoredRoots >= WS6_CASTER_EVIDENCE_MINIMUM &&
				entry.ess >= WS6_CASTER_EVIDENCE_MINIMUM - 1e-9
			);
		});
	}
}

/** Total chart-resident ranking score of one root. */
export function ws6RootScore(trace: PilotRoot): number {
	let total = 0;
	for (const deposit of trace.closedRoot?.deposits ?? []) {
		if (deposit.address.chart.kind !== 's1-chart') continue;
		const { ranking } = ws6PilotDepositScores(deposit.payload);
		if (Number.isFinite(ranking) && ranking > 0) total += ranking;
	}
	return total;
}

/** Fold one root into receiver observations; returns its total ranking score. */
export function collectWs6PilotObservations(
	trace: PilotRoot,
	rootId: string,
	target: Ws6ReceiverObservation[],
	options: { readonly channels: boolean },
): number {
	const casterId = trace.firstCasterOccurrencePath ?? 'unknown';
	let total = 0;
	for (const deposit of trace.closedRoot?.deposits ?? []) {
		if (deposit.address.chart.kind !== 's1-chart') continue;
		const scores = ws6PilotDepositScores(deposit.payload);
		if (!(Number.isFinite(scores.ranking) && scores.ranking > 0)) continue;
		total += scores.ranking;
		target.push({
			cellId: deposit.leafId,
			pointChart: [deposit.address.chart.u, deposit.address.chart.v],
			weight: scores.ranking,
			...(options.channels ? { lumaWeight: scores.luma, channelWeights: scores.channels } : {}),
			rootId,
			casterId,
		});
	}
	return total;
}

/** Work of a ray in units of a triangle test. A tracer without a count of them goes by its rays. */
export const RAY_WORK = 24;

/** Pilot roots per source before and after the one extension for weak casters. */
export const WS6_PILOT_WAVE_ROOTS = WS6_BASE_ROOTS / 2;
export const PILOT_WAVES = 2;

export type Ws6DesignPilot = {
	readonly stream: Ws6PilotStream;
	readonly allocation: Ws6ValidationAllocationSource;
	readonly rootsPerReplicate: number;
	/** Every required caster reached 64 scored roots and ESS 64. */
	readonly evidenceSatisfied: boolean;
	/** Required casters that remained short of pilot evidence (used to prioritize aimed slots). */
	readonly sparseCasters: readonly string[];
	/** Of budgeted pilots: how much noise each aim left, and at what work. */
	readonly aims?: { readonly pilot: PathBudget; readonly evidence: readonly AimEvidence[] };
};

/**
 * Trace one source's design pilot. A caster still short of evidence buys one
 * extension; the extension appends, so no root is traced twice. `null` means
 * cancelled.
 */
export async function runWs6DesignPilot(input: {
	readonly sourceId: string;
	readonly requiredCasters: readonly string[];
	readonly guideBoxes: number;
	/** Someone who traces budgeted roots of the scene, and faster. */
	readonly recorder?:
		| ((transport: ForwardTransportContext, most: number) => ReturnType<PathRecorder['record']>)
		| null;
	/** Optional valid spatial pilot repair cache (reuses untouched roots with bitwise fresh parity). */
	readonly pilotRepair?: PilotRepairCache | null;
	/** Valid receiver leaf IDs for spatial pilot repair validity checks. */
	readonly validLeafIds?: ReadonlySet<string> | null;
	readonly openWave: (wave: number, rootsPerReplicate: number) => ForwardTransportContext;
	/** Area of a receiver cell, which turns its light into field noise. */
	readonly cellAreaM2: (cellId: string) => number;
	readonly onObservations: (added: number) => void;
	readonly clock: SliceClock;
	readonly shouldStop: () => boolean;
}): Promise<Ws6DesignPilot | null> {
	const perWave = WS6_PILOT_WAVE_ROOTS / WS6_REPLICATE_COUNT;
	const halves = [[], []] as [Ws6ReceiverObservation[], Ws6ReceiverObservation[]];
	const tally = new Ws6CasterTally();
	const work = new Ws6PilotWork(input.guideBoxes);
	const casterRootSums = new Map<string, number[][]>();
	let budget: PathBudget | undefined;
	let aims: { noise: number; roots: number; work: number }[] = [];
	let waves = 0;
	let satisfied = false;
	while (waves < PILOT_WAVES && !satisfied) {
		const transport = input.openWave(waves, perWave);
		budget = transport.pathBudget;
		if (budget && !aims.length)
			aims = [budget.general, ...budget.aimed].map(() => ({ noise: 0, roots: 0, work: 0 }));
		const validLeaves = input.validLeafIds ?? new Set(transport.domain.listLeafIds());
		const repairPlans = input.pilotRepair
			? Array.from({ length: WS6_REPLICATE_COUNT }, (_, replicate) =>
					input.pilotRepair!.plan({
						transport,
						wave: waves,
						replicateId: `r${replicate}`,
						count: perWave,
						validLeafIds: validLeaves,
					}),
				)
			: null;
		// Only launch GPU recording for replicates that actually need a full fresh trace.
		const canUseRepairFor = (r: number) => {
			const plan = repairPlans?.[r];
			if (!plan) return false;
			if (plan.dirtyCount === 0) return true;
			// When <= 35% of roots are dirty (e.g. local non-caster blocker edit), exact CPU
			// retracing of only the dirty roots avoids a full GPU pilot pass and achieves bitwise parity.
			return !input.recorder || plan.dirtyCount <= Math.floor(perWave * 0.35);
		};
		const anyNeedsFullGpu = Array.from(
			{ length: WS6_REPLICATE_COUNT },
			(_, r) => !canUseRepairFor(r),
		).some(Boolean);
		const recording = budget && anyNeedsFullGpu ? input.recorder?.(transport, perWave) : null;
		const records = Array.from({ length: recording ? WS6_REPLICATE_COUNT : 0 }, (_, replicate) =>
			canUseRepairFor(replicate)
				? null
				: recording!.records({
						sourceId: input.sourceId,
						replicateId: `r${replicate}`,
						firstOrdinal: 0,
						count: perWave,
					}),
		);
		const noteGrid = input.pilotRepair
			? spatialNoteGridOf(transport.aperture.bounds.min, transport.aperture.bounds.max)
			: null;
		for (let replicate = 0; replicate < WS6_REPLICATE_COUNT; replicate++) {
			const target = halves[replicate % 2]!;
			const replicateId = `r${replicate}`;
			const emitRoot = (trace: PilotRoot, ordinal: number) => {
				const aim = budget ? pathAim(budget, ordinal) : null;
				// An idle root costs nothing and leaves nothing.
				if (budget && !aim) return;
				// Rays are all that every tracer counts, though the CPU's count has those that find the
				// solids around the light too. That moves a budget a little and no light.
				const { queries, triangles } = trace.stats;
				const interactions = budget ? RAY_WORK * queries : queries + (triangles ?? 0);
				work.add(interactions);
				const before = target.length;
				const score = collectWs6PilotObservations(
					trace,
					`${waves}:${replicate}:${ordinal}`,
					target,
					{ channels: true },
				);
				input.onObservations(target.length - before);
				if (aim) {
					const aimEntry = aims[aim.box + 1]!;
					aimEntry.roots += 1;
					aimEntry.work += 1 + interactions;
					for (let i = before; i < target.length; i++) {
						const { cellId, channelWeights = [] } = target[i]!;
						const squares = channelWeights.reduce((sum, value) => sum + value * value, 0);
						aimEntry.noise += squares / input.cellAreaM2(cellId);
					}
				}
				const caster = trace.firstCasterOccurrencePath;
				if (caster === undefined || !(score > 0)) return;
				tally.add(caster, score);
				let sums = casterRootSums.get(caster);
				if (!sums) {
					sums = Array.from({ length: WS6_REPLICATE_COUNT }, () => []);
					casterRootSums.set(caster, sums);
				}
				sums[replicate]!.push(score);
			};

			if (canUseRepairFor(replicate)) {
				const plan = repairPlans![replicate]!;
				const nextRoots = plan.cachedRoots.slice();
				const nextNotes = plan.cachedNotes.slice();
				if (plan.dirtyCount > 0) {
					const binding = validateForwardProducerBinding(transport, replicateId, 0, perWave);
					if (!binding.ok)
						throw new Error(`Producer binding refused (${binding.reason}): ${binding.message}`);
					input.clock.beginUnit('ws6-design-pilot-repair');
					for (const _ of primeForwardPlanSteps(binding))
						if (!(await input.clock.checkpoint(input.shouldStop))) {
							recording?.end();
							return null;
						}
					for (let di = 0; di < plan.dirtyIndices.length; di++) {
						if (
							di % WS6_PILOT_MICRO_BATCH_ROOTS === 0 &&
							!(await input.clock.checkpoint(input.shouldStop))
						) {
							recording?.end();
							return null;
						}
						const ordinal = plan.dirtyIndices[di]!;
						const notePair: [number, number] = [0, 0];
						const traced = traceForwardRoot(
							transport,
							replicateId,
							ordinal,
							binding,
							noteGrid ? (o, d, t) => markRayInNoteGrid(noteGrid, o, d, t, notePair) : undefined,
						);
						nextRoots[ordinal] = traced;
						nextNotes[2 * ordinal] = noteGrid ? notePair[0] : NOTE_ALWAYS[0];
						nextNotes[2 * ordinal + 1] = noteGrid ? notePair[1] : NOTE_ALWAYS[1];
					}
					input.clock.endUnit();
				}
				for (let ordinal = 0; ordinal < perWave; ordinal++) {
					emitRoot(nextRoots[ordinal]!, ordinal);
				}
				if (plan.dirtyCount > 0) {
					input.pilotRepair!.store({
						transport,
						wave: waves,
						replicateId,
						count: perWave,
						roots: nextRoots,
						notes: nextNotes,
					});
				}
				continue;
			}

			const capturedRoots = input.pilotRepair ? new Array<PilotRoot>(perWave) : null;
			const capturedNotes = input.pilotRepair ? new Uint32Array(perWave * 2) : null;
			const completed = await traceWs6PilotRange({
				transport,
				replicateId,
				count: perWave,
				records: records[replicate] ?? null,
				clock: input.clock,
				phase: 'ws6-design-pilot',
				shouldStop: input.shouldStop,
				noteGrid: noteGrid ?? undefined,
				onRoot(trace, ordinal) {
					if (capturedRoots && capturedNotes) {
						capturedRoots[ordinal] = trace;
						const note = trace.note ?? NOTE_ALWAYS;
						capturedNotes[2 * ordinal] = note[0];
						capturedNotes[2 * ordinal + 1] = note[1];
					}
					emitRoot(trace, ordinal);
				},
			});
			if (!completed) {
				recording?.end();
				return null;
			}
			if (input.pilotRepair && capturedRoots && capturedNotes) {
				input.pilotRepair.store({
					transport,
					wave: waves,
					replicateId,
					count: perWave,
					roots: capturedRoots,
					notes: capturedNotes,
				});
			}
		}
		recording?.end();
		waves += 1;
		satisfied = tally.proves(input.requiredCasters);
	}
	const evidence = tally.evidence();
	const sparseCasters = input.requiredCasters.filter((casterId) => {
		const entry = evidence[casterId];
		return (
			entry === undefined ||
			entry.scoredRoots < WS6_CASTER_EVIDENCE_MINIMUM ||
			entry.ess < WS6_CASTER_EVIDENCE_MINIMUM - 1e-9
		);
	});
	return {
		stream: {
			sourceId: input.sourceId,
			roots: (waves * WS6_PILOT_WAVE_ROOTS) / 2,
			a: halves[0],
			b: halves[1],
		},
		allocation: {
			sourceId: input.sourceId,
			// A slot of the plan is a root or idle.
			meanWork:
				work.mean * (budget ? pathShares(budget).reduce((sum, share) => sum + share, 0) : 1),
			requiredCasters: input.requiredCasters,
			casterRootSums,
			observedCasters: tally.casters(),
		},
		rootsPerReplicate: waves * perWave,
		evidenceSatisfied: satisfied,
		sparseCasters,
		...(budget
			? {
					aims: {
						pilot: budget,
						evidence: aims.map(({ noise, roots, work }) => ({
							noise,
							work: work / Math.max(1, roots),
						})),
					},
				}
			: {}),
	};
}

/** Readdress pilot observations from the traced leaves to their descendants in `mesh`. */
export function relocateWs6PilotStream(stream: Ws6PilotStream, mesh: ReceiverMesh): Ws6PilotStream {
	return drainSteps(relocateWs6PilotStreamSteps(stream, mesh));
}

/** Observations moved between two pauses. */
const RELOCATE_STEP = 256;

export function* relocateWs6PilotStreamSteps(
	stream: Ws6PilotStream,
	mesh: ReceiverMesh,
): Generator<void, Ws6PilotStream, void> {
	const cells = new Map(mesh.cells.map((cell) => [cell.cellId, cell] as const));
	const contains = (cell: ReceiverCell, u: number, v: number) =>
		u >= cell.bounds.uMin && u < cell.bounds.uMax && v >= cell.bounds.vMin && v < cell.bounds.vMax;
	const relocate = (observation: Ws6ReceiverObservation): Ws6ReceiverObservation => {
		let cell = cells.get(observation.cellId);
		if (!cell || cell.isLeaf) return observation;
		const [u, v] = observation.pointChart;
		while (!cell.isLeaf) {
			const next: ReceiverCell | undefined = cell.childCellIds
				.map((id) => cells.get(id))
				.find((child) => child !== undefined && contains(child, u, v));
			// A point on an outer edge or an uncovered sliver has no child here.
			if (!next) return observation;
			cell = next;
		}
		return { ...observation, cellId: cell.cellId };
	};
	const relocateAll = function* (observations: readonly Ws6ReceiverObservation[]) {
		const moved: Ws6ReceiverObservation[] = [];
		for (const observation of observations) {
			moved.push(relocate(observation));
			if (moved.length % RELOCATE_STEP === 0) yield;
		}
		return moved;
	};
	return { ...stream, a: yield* relocateAll(stream.a), b: yield* relocateAll(stream.b) };
}
