/**
 * WS10 · the design of a solve, kept for the next one. Pilots cost more than the paths they plan. What
 * they decide, how many paths each light gets, where these aim and which cells are split, follows
 * from the lights and the objects that throw light. An edit of anything else leaves it good: any
 * design gives the same light on average, and only its noise depends on how well it fits.
 */
import type { OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import {
	DEFAULT_CAUSTIC_BUDGET,
	causticLanesFor,
	producerCasterBoxes,
	scanCausticCasters,
	type CausticAllocationReport,
	type CausticJob,
} from './caustic-producer';
import { encodeCanonicalTuple } from './contract';
import type { ReceiverMesh } from './receiver-coverage';
import { cellFinder } from './receiver-v1-geometry';
import type { Ws6ProductionPlan } from './ws6-allocation';
import type { Ws6TerminalObjective, Ws6TerminalTargets } from './ws6-terminal-checks';

export type KeptDesign = {
	/** Everything that the design was made for. */
	readonly key: string;
	readonly plan: Ws6ProductionPlan;
	readonly allocation: CausticAllocationReport;
	/** The cells of its receivers in order, as its accuracy targets count them. */
	readonly cellIds: readonly string[];
};

export type DesignStore = {
	/** Keep this design in place of any other, if there is room for it. */
	keep(design: KeptDesign): void;
	find(key: string): KeptDesign | null;
	/** The receivers that a kept design was just fitted to. */
	fitted(mesh: ReceiverMesh | null): void;
	/** Hands them over: the solve that takes them accounts for them. */
	receivers(partitionGeneration: string): ReceiverMesh | null;
	release(): void;
};

/** The time that a kept design saves: the pilots of a gallery on the floor tier. */
const DESIGN_COST_MS = 7000;
const CELL_ID_BYTES = 72;
const OWNER = 'g4-kept-design';

const designBytes = ({ plan, cellIds }: KeptDesign) =>
	cellIds.length * CELL_ID_BYTES +
	2 * (plan.terminalTargets?.chunks.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0);

export function createDesignStore(capacity: OpticalCapacity): DesignStore {
	let held: { readonly design: KeptDesign; readonly forget: () => void } | null = null;
	let mesh: ReceiverMesh | null = null;
	const release = () => {
		held?.forget();
		held = null;
	};
	return {
		keep(design) {
			release();
			const bytes = { gpu: 0, cpu: designBytes(design) };
			const lease = capacity.reserve(OWNER, bytes, 'reproducible-cache');
			if (!lease) return;
			const id = `design:${design.plan.planKey}`;
			capacity.registerCache({
				id,
				owner: OWNER,
				bytes,
				recomputeCostMs: DESIGN_COST_MS,
				evict: release,
			});
			held = {
				design,
				forget() {
					capacity.unregisterCache(id);
					lease.release();
				},
			};
		},
		find: (key) => (held?.design.key === key ? held.design : null),
		fitted(next) {
			mesh = next;
		},
		receivers(generation) {
			if (mesh?.partitionGeneration !== generation) return null;
			const taken = mesh;
			mesh = null;
			return taken;
		},
		release() {
			release();
			mesh = null;
		},
	};
}

/** What a design is made for: the objects that throw light, the lights and the limits. */
export function causticDesignKey(scene: OpticalScene, job: CausticJob): string {
	const shading = new Map(job.shading);
	const { admission } = scanCausticCasters(scene, shading);
	const budget = { ...DEFAULT_CAUSTIC_BUDGET, ...job.budget };
	return encodeCanonicalTuple([
		'g4-kept-design/v1',
		producerCasterBoxes(scene, admission).map(({ occurrencePath }) => {
			const { mesh, world } = scene.occurrences.get(occurrencePath)!.record;
			return [occurrencePath, mesh, ...world].join();
		}),
		admission
			.map((entry) =>
				JSON.stringify([entry, entry.kind === 'specular' ? shading.get(entry.caster) : null]),
			)
			.sort(),
		job.sources.key,
		job.route ?? 'd1-coupled',
		causticLanesFor(job.spectral).spectrumKey,
		job.options.patch ?? 0.5,
		budget.replicates,
		budget.cellSizeM,
		budget.maxLeaves,
		budget.maxBounces,
		budget.cellsByArea,
		budget.pathBudgets,
	]);
}

/** The kept design that this job can use as it is. */
export function keptDesignFor(
	designs: DesignStore,
	scene: OpticalScene,
	job: CausticJob,
): KeptDesign | null {
	const design = designs.find(causticDesignKey(scene, job));
	const budget = { ...DEFAULT_CAUSTIC_BUDGET, ...job.budget };
	const most = budget.replicates * budget.rootsPerReplicate;
	return design?.plan.sources.every(({ targetRoots }) => targetRoots <= most) ? design : null;
}

/** The targets of a design on other receivers: what is gone is no longer asked for. */
export function* fitTargetsSteps(
	targets: Ws6TerminalTargets,
	from: readonly string[],
	to: readonly string[],
	areaOf: (cellId: string) => number,
): Generator<void, Ws6TerminalTargets, void> {
	const find = cellFinder(to);
	const place = new Map(to.map((id, i) => [id, i]));
	const moved: (number | undefined)[] = [];
	for (const [i, id] of from.entries()) {
		if (i % 4096 === 0) yield;
		const now = find(id);
		moved.push(now === undefined ? undefined : place.get(now));
	}
	const objectives: Ws6TerminalObjective[] = [];
	for (const [i, objective] of targets.objectives.entries()) {
		if (i % 256 === 0) yield;
		const leaves = [...new Set(objective.leaves.map((leaf) => moved[leaf]))].filter(
			(leaf) => leaf !== undefined,
		);
		if (leaves.length === 0) continue;
		objectives.push({
			...objective,
			leaves,
			areasM2: objective.areasM2 && leaves.map((leaf) => areaOf(to[leaf]!)),
		});
	}
	return { ...targets, leafCount: to.length, objectives };
}
