/**
 * WS10 · the design of a solve, kept for the same World: an undo finds it again. Pilots choose which cells
 * are split and which goals are checked, and both follow from everything that light can meet. Only the
 * aims of the paths outlive an edit: they change the noise and never the light, and the pilots of the
 * new World say whether they still fit.
 */
import type { OpticalCapacity } from '../optics/capacity';
import type { OpticalScene } from '../optics/scene';
import {
	DEFAULT_CAUSTIC_BUDGET,
	causticLanesFor,
	type CausticAllocationReport,
	type CausticJob,
} from './caustic-producer';
import { encodeCanonicalTuple } from './contract';
import { keptPlanningBytes, type KeptPlanningState } from './kept-planning';
import type { ReceiverMesh } from './receiver-coverage';
import type { PlannedAims } from './path-budgets';
import { cellFinder } from './receiver-v1-geometry';
import { worldObjects } from './world-objects';
import type { Ws6ProductionPlan } from './ws6-allocation';
import type { Ws6TerminalObjective, Ws6TerminalTargets } from './ws6-terminal-checks';

export type KeptDesign = {
	/** Everything that the design was made for. */
	readonly key: string;
	readonly plan: Ws6ProductionPlan;
	readonly allocation: CausticAllocationReport;
	/** The cells of its receivers in order, as its accuracy targets count them. */
	readonly cellIds: readonly string[];
	/** Strength of each light now by its strength when this was designed. */
	readonly gains?: Gains;
};

/** How a plan aims the paths of each light. */
export type AimsBySource = Readonly<Record<string, PlannedAims>>;

type Gains = Readonly<Record<string, number>>;

export type DesignStore = {
	/** Keep this design in place of the one used longest ago, if there is room for it. */
	keep(design: KeptDesign): void;
	/** The design of `from` serves the lights of `key` too, which differ by these gains. */
	scaled(from: string, key: string, gains: Gains): void;
	find(key: string): KeptDesign | null;
	/** Lets go of the design that serves `key`, with all that it serves. */
	drop(key: string): void;
	/** How the last solve aimed the paths of each light. */
	aims(): AimsBySource | null;
	/** The receivers that a design was just made for, or a kept one fitted to. */
	fitted(mesh: ReceiverMesh | null): void;
	/** The receivers of a solve. They are found again while a picture or a solve holds them. */
	used(mesh: ReceiverMesh): void;
	/** Hands them over: the solve that takes them accounts for them. */
	receivers(partitionGeneration: string): ReceiverMesh | null;
	/** Retained incremental planning, validation regions, sealed plan, and operator topologies. */
	planning(): KeptPlanningState | null;
	/** Retain incremental planning state charged to capacity, or clear it when `null`. */
	keepPlanning(state: KeptPlanningState | null): void;
	release(): void;
};

/** The time that a kept design saves: the pilots of a gallery on the floor tier. */
const DESIGN_COST_MS = 7000;
const CELL_ID_BYTES = 72;
/** Undoing a change of the lights finds the design from before it. */
const DESIGNS = 2;
/** Strengths of the lights that one design is remembered for. */
const STRENGTHS = 8;
const OWNER = 'g4-kept-design';

const designBytes = ({ plan, cellIds }: KeptDesign) =>
	cellIds.length * CELL_ID_BYTES + (plan.terminalTargets?.bytes.byteLength ?? 0);

export function createDesignStore(capacity: OpticalCapacity): DesignStore {
	/** The one used last comes first. */
	let held: {
		readonly design: KeptDesign;
		/** Every key that it serves, with the gains that it takes. */
		readonly keys: Map<string, Gains | undefined>;
		readonly forget: () => void;
	}[] = [];
	let mesh: ReceiverMesh | null = null;
	let last: WeakRef<ReceiverMesh> | null = null;
	let planningEntry: { readonly state: KeptPlanningState; readonly forget: () => void } | null =
		null;
	let planningSeq = 0;
	const dropPlanning = () => {
		planningEntry?.forget();
		planningEntry = null;
	};
	const forget = (gone: (design: KeptDesign, place: number) => boolean) => {
		const before = held;
		held = before.filter(({ design }, i) => !gone(design, i));
		for (const entry of before) if (!held.includes(entry)) entry.forget();
	};
	return {
		keep(design) {
			forget(({ key }, place) => key === design.key || place >= DESIGNS - 1);
			const bytes = { gpu: 0, cpu: designBytes(design) };
			const lease = capacity.reserve(OWNER, bytes, 'reproducible-cache', DESIGN_COST_MS);
			if (!lease) return;
			const id = `design:${design.key}`;
			capacity.registerCache({
				id,
				owner: OWNER,
				bytes,
				recomputeCostMs: DESIGN_COST_MS,
				evict: () => forget((kept) => kept === design),
			});
			held.unshift({
				design,
				keys: new Map([[design.key, design.gains]]),
				forget() {
					capacity.unregisterCache(id);
					lease.release();
				},
			});
		},
		scaled(from, key, gains) {
			const entry = held.find(({ keys }) => keys.has(from));
			if (!entry || held.some(({ keys }) => keys.has(key))) return;
			const before = entry.keys.get(from);
			entry.keys.set(
				key,
				Object.fromEntries(
					Object.entries(gains).map(([id, gain]) => [id, gain * (before?.[id] ?? 1)]),
				),
			);
			if (entry.keys.size > STRENGTHS)
				entry.keys.delete([...entry.keys.keys()].find((old) => old !== entry.design.key)!);
		},
		find(key) {
			const at = held.findIndex(({ keys }) => keys.has(key));
			if (at < 0) return null;
			if (at > 0) held.unshift(...held.splice(at, 1));
			const { design, keys } = held[0]!;
			const gains = keys.get(key);
			return gains ? { ...design, key, gains } : design;
		},
		drop(key) {
			const entry = held.find(({ keys }) => keys.has(key));
			if (entry) forget((design) => design === entry.design);
		},
		aims() {
			const last = held[0]?.design.plan.sources ?? [];
			const aims = last.flatMap(({ sourceId, aims }) => (aims ? [[sourceId, aims] as const] : []));
			return aims.length ? Object.fromEntries(aims) : null;
		},
		fitted(next) {
			mesh = next;
		},
		used(next) {
			last = new WeakRef(next);
		},
		receivers(generation) {
			const found = [mesh, last?.deref()].find((held) => held?.partitionGeneration === generation);
			if (found === mesh) mesh = null;
			return found ?? null;
		},
		planning() {
			return planningEntry?.state ?? null;
		},
		keepPlanning(next) {
			dropPlanning();
			if (!next) return;
			const cpu = keptPlanningBytes(next);
			const bytes = { gpu: 0, cpu };
			const lease = capacity.reserve('g4-kept-planning', bytes, 'reproducible-cache', 250);
			if (!lease) return;
			const id = `planning:${next.directory.generation}:${++planningSeq}`;
			const state: KeptPlanningState = { ...next, bytes: cpu };
			let active = true;
			const entry = {
				state,
				forget() {
					if (!active) return;
					active = false;
					capacity.unregisterCache(id);
					lease.release();
				},
			};
			capacity.registerCache({
				id,
				owner: 'g4-kept-planning',
				bytes,
				recomputeCostMs: 250,
				yields: true,
				evict: () => {
					if (planningEntry === entry) dropPlanning();
				},
			});
			planningEntry = entry;
		},
		release() {
			dropPlanning();
			forget(() => true);
			mesh = null;
		},
	};
}

/**
 * What a design is made for: everything that its pilots could see. They choose the cells and the accuracy
 * goals too, so an object that uncovers light elsewhere asks for another design, even where it throws none.
 */
export function causticDesignKey(scene: OpticalScene, job: CausticJob): string {
	return encodeCanonicalTuple([
		'g4-kept-design/v2',
		Array.from(worldObjects(scene, new Map(job.shading)), ([path, { is }]) => [path, is]),
		job.sources.key,
		// Another randomization asks for a design of its own: this one carries its random streams.
		job.designEpochTag ?? '',
		job.route ?? 'd1-coupled',
		causticLanesFor(job.spectral).spectrumKey,
		job.options.patch ?? 0.5,
		{ ...DEFAULT_CAUSTIC_BUDGET, ...job.budget },
	]);
}

/** The kept design that this job can use as it is. */
export const keptDesignFor = (
	designs: DesignStore,
	scene: OpticalScene,
	job: CausticJob,
): KeptDesign | null => designs.find(causticDesignKey(scene, job));

/** The targets of a design on the receivers of the same World, named anew; `null` if any is missing. */
export function* fitTargetsSteps(
	targets: Ws6TerminalTargets,
	from: readonly string[],
	to: readonly string[],
	areaOf: (cellId: string) => number,
): Generator<void, Ws6TerminalTargets | null, void> {
	const find = cellFinder(to);
	const place = new Map(to.map((id, i) => [id, i]));
	const moved: (number | undefined)[] = [];
	for (const [i, id] of from.entries()) {
		if (i % 4096 === 0) yield;
		const now = find(id);
		moved.push(now === undefined ? undefined : place.get(now));
	}
	const objectives: Ws6TerminalObjective[] = [];
	/** Objectives share their lists of leaves, before and after. */
	const lists = new Map<readonly number[], number[]>();
	for (const [i, objective] of targets.objectives.entries()) {
		if (i % 256 === 0) yield;
		let leaves = lists.get(objective.leaves);
		if (!leaves) {
			leaves = objective.leaves.map((leaf) => moved[leaf]).filter((leaf) => leaf !== undefined);
			if (new Set(leaves).size !== objective.leaves.length) return null;
			lists.set(objective.leaves, leaves);
		}
		objectives.push({
			...objective,
			leaves,
			areasM2: objective.areasM2 && leaves.map((leaf) => areaOf(to[leaf]!)),
		});
	}
	return { ...targets, leafCount: to.length, objectives };
}
