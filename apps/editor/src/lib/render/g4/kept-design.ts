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
	/** Strength of each light now by its strength when this was designed. */
	readonly gains?: Gains;
};

type Gains = Readonly<Record<string, number>>;

export type DesignStore = {
	/** Keep this design in place of the one used longest ago, if there is room for it. */
	keep(design: KeptDesign): void;
	/** The design of `from` serves the lights of `key` too, which differ by these gains. */
	scaled(from: string, key: string, gains: Gains): void;
	find(key: string): KeptDesign | null;
	/** The receivers that a kept design was just fitted to. */
	fitted(mesh: ReceiverMesh | null): void;
	/** The receivers of a solve. They are found again while a picture or a solve holds them. */
	used(mesh: ReceiverMesh): void;
	/** Hands them over: the solve that takes them accounts for them. */
	receivers(partitionGeneration: string): ReceiverMesh | null;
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
	cellIds.length * CELL_ID_BYTES +
	2 * (plan.terminalTargets?.chunks.reduce((sum, chunk) => sum + chunk.length, 0) ?? 0);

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
		release() {
			forget(() => true);
			mesh = null;
		},
	};
}

/** What a design is made for: the objects that throw light, the lights and the limits. */
export function causticDesignKey(scene: OpticalScene, job: CausticJob): string {
	const shading = new Map(job.shading);
	const { admission } = scanCausticCasters(scene, shading);
	const budget = { ...DEFAULT_CAUSTIC_BUDGET, ...job.budget };
	// An object that is built anew has new material ids: a material is named by the place where it is used.
	const places = new Map<string, string>();
	for (const [path, { materials }] of scene.occurrences)
		materials.forEach((material, i) => {
			for (const id of material ? [material.id, material.drawableId] : [])
				if (id && !places.has(id)) places.set(id, `${path}#${i}`);
		});
	const placed = (text: string) => {
		for (const [id, place] of places) if (text.includes(id)) text = text.replaceAll(id, place);
		return text;
	};
	return encodeCanonicalTuple([
		'g4-kept-design/v1',
		producerCasterBoxes(scene, admission).map(({ occurrencePath }) => {
			const { mesh, world } = scene.occurrences.get(occurrencePath)!.record;
			return [occurrencePath, mesh, ...world].join();
		}),
		admission
			.map((entry) =>
				placed(
					JSON.stringify([entry, entry.kind === 'specular' ? shading.get(entry.caster) : null]),
				),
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
