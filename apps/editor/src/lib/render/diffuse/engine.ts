/**
 * The retained D1 engine: one committed solution per accepted V1 epoch.
 *
 * An update builds the next patch set, carries retained exchange, shadow and gather
 * records forward, recasts only invalidated ones against the whole current scene,
 * replays the deterministic refinement on the retained prefixes, rebuilds the
 * operator generation when any exchange record changed, re-derives H0, closes the
 * global residual from a warm start and re-evaluates the gather. Work happens on
 * copies; nothing is committed unless the whole update completes, so a cancelled
 * update leaves the previous solution and its dependencies intact. Local
 * invalidation and global residual closure are separate: any change to F or H0 is
 * followed by a whole-domain residual check.
 */
import type { OpticalScene } from '../optics/scene';
import type { OccurrenceBoundsChange } from '../optics/types';
import {
	buildPatchSet,
	castInto,
	emptyRow,
	extendRow,
	recount,
	type CastWork,
	type PatchSet,
	type RayRow,
} from './exchange';
import { applyGather, castReceiverRay, compressGather, gatherRays, receiverKey } from './gather';
import { buildOperator, disagreement, type Operator } from './operator';
import { stream, vec3 } from './random';
import { cloneRow, cloneShadow, changedBoxes, rowBytes, shadowBytes, staleRecords, staleShadows } from './retention';
import { solve, type Solution } from './solve';
import { addDirect, castShadow, emptyShadow, rejectShadow, shadowKey, skyIrradiance, skyRadiance, type ShadowRow } from './sources';
import { coveredAt, samplePatch } from './exchange';
import {
	DEFAULT_OPTIONS,
	type Components,
	type DiffuseOptions,
	type DiffuseSources,
	type Receiver,
	type ReflectanceTable,
} from './types';

export type DiffuseRequest = {
	reflectance: ReflectanceTable;
	sources: DiffuseSources;
	receivers: readonly Receiver[];
	/** Every occurrence bounds change accepted since the last committed update. */
	changes: readonly OccurrenceBoundsChange[];
	gatherRays?: number;
	/** Polled at every checkpoint; true abandons the update without committing. */
	shouldStop?: () => boolean;
	/** Awaited at checkpoints once a time slice has elapsed (a worker yields its task here). */
	pause?: () => Promise<void>;
	/** Milliseconds of work between pauses (default 12). */
	slice?: number;
};

export type Phase = 'patches' | 'exchange' | 'refine' | 'operator' | 'shadows' | 'solve' | 'gather';

export type DiffuseWork = {
	patches: number;
	patchesRebuilt: number;
	/** Point probes cast by contact cuts (contact.ts). */
	contactProbes: number;
	exchange: CastWork & { recast: number; retained: number };
	shadow: CastWork & { recast: number };
	gather: CastWork & { recast: number; retained: number };
	refinedRows: number;
	operatorRebuilt: boolean;
	milliseconds: Record<Phase, number>;
	retainedBytes: number;
};

export type DiffuseResult = {
	status: Solution['status'];
	generation: number;
	patches: { keys: string[]; area: Float64Array; rho: Float64Array; h0: Float64Array; b: Float64Array; withheld: Uint8Array };
	receivers: Components;
	solve: Omit<Solution, 'x' | 'withheld'>;
	operator: { nonzeros: number; projectionMass: number; rawMass: number; bytes: number; q: number };
	labels: string[];
	work: DiffuseWork;
};

class Cancelled extends Error {
	constructor() {
		super('cancelled');
	}
}

type ReceiverState = { row: RayRow; shadows: Map<string, ShadowRow> };

type State = {
	optionsKey: string;
	set: PatchSet;
	rows: RayRow[];
	shadows: Map<string, ShadowRow[]>;
	receivers: Map<string, ReceiverState>;
	operator: Operator;
	x: Float64Array;
};

const now = () => performance.now();

export class DiffuseEngine {
	#state: State | null = null;
	#generation = 0;
	readonly options: DiffuseOptions;

	constructor(options: Partial<DiffuseOptions> = {}) {
		this.options = { ...DEFAULT_OPTIONS, ...options };
	}

	/** Drop every retained dependency (next update is cold). */
	reset() {
		this.#state = null;
	}

	async update(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult | 'cancelled'> {
		try {
			return await this.#update(scene, request);
		} catch (error) {
			if (error instanceof Cancelled) return 'cancelled';
			throw error;
		}
	}

	async #update(scene: OpticalScene, request: DiffuseRequest): Promise<DiffuseResult> {
		const o = this.options;
		const prior = this.#state;
		const cast = (): CastWork & { recast: number; retained: number } => ({ rays: 0, triangles: 0, uncertain: 0, recast: 0, retained: 0 });
		const work: DiffuseWork = {
			patches: 0,
			patchesRebuilt: 0,
			contactProbes: 0,
			exchange: cast(),
			shadow: cast(),
			gather: cast(),
			refinedRows: 0,
			operatorRebuilt: false,
			milliseconds: { patches: 0, exchange: 0, refine: 0, operator: 0, shadows: 0, solve: 0, gather: 0 },
			retainedBytes: 0,
		};
		let mark = now();
		let resumed = mark;
		const slice = request.slice ?? 12;
		// The scene may change while paused: stop is checked after every pause, before any read.
		const checkpoint = async () => {
			if (request.pause && now() - resumed > slice) {
				const t = now();
				await request.pause();
				resumed = now();
				mark += resumed - t;
			}
			if (request.shouldStop?.()) throw new Cancelled();
		};
		const lap = async (phase: Phase) => {
			const t = now();
			work.milliseconds[phase] += t - mark;
			mark = t;
			await checkpoint();
		};
		const optionsKey = JSON.stringify([o.patch, o.rays, o.maxRays, o.shadowRays, o.seed, o.offset, o.projection]);
		const previous = prior && prior.optionsKey === optionsKey ? prior : null;

		// Patches.
		const { set, rebuilt, probes } = buildPatchSet(scene, o.patch, previous?.set ?? null, request.changes, o.offset);
		work.patches = set.patches.length;
		work.patchesRebuilt = rebuilt;
		work.contactProbes = probes;
		const reused = new Set<string>();
		for (const [path, { local }] of set.occurrences)
			if (previous?.set.occurrences.get(path)?.local === local) reused.add(path);
		const { boxes } = changedBoxes(request.changes, previous?.set ?? null, set);
		await lap('patches');

		// Exchange records: carry, invalidate, recast, birth.
		let exchangeChanged = !previous || previous.set.patches.length !== set.patches.length;
		const rows: RayRow[] = [];
		for (const [i, patch] of set.patches.entries()) {
			await checkpoint();
			const old = reused.has(patch.path) ? previous?.set.index.get(patch.key) : undefined;
			if (old === undefined) {
				exchangeChanged = true;
				const row = emptyRow(patch.key);
				extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange);
				rows.push(row);
				continue;
			}
			const row = cloneRow(previous!.rows[old]!);
			if (old !== i) exchangeChanged = true;
			const stale = staleRecords(row, previous!.set, set, reused, boxes);
			if (stale.length) {
				exchangeChanged = true;
				const sample = stream(o.seed, patch.key);
				const occurrence = scene.occurrences.get(patch.path)!;
				for (const k of stale) castInto(scene, set, patch, occurrence, sample, row, k, o.offset, work.exchange);
				work.exchange.recast += stale.length;
				recount(row);
			}
			work.exchange.retained += row.stored - stale.length;
			rows.push(row);
		}
		await lap('exchange');

		// Deterministic refinement replayed on retained prefixes.
		const before = rows.map((row) => row.cast);
		for (const [i, row] of rows.entries()) {
			await checkpoint();
			extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange);
		}
		for (let pass = 0; o.rays * 2 ** pass < o.maxRays; pass++) {
			const z = disagreement(set, rows);
			let refined = 0;
			for (const [i, row] of rows.entries())
				if (z[i]! > 2 && row.cast < o.maxRays) {
					await checkpoint();
					extendRow(scene, set, i, row, Math.min(o.maxRays, row.cast * 2), o.seed, o.offset, work.exchange);
					refined++;
				}
			if (!refined) break;
		}
		rows.forEach((row, i) => {
			if (row.cast !== before[i]) {
				exchangeChanged = true;
				if (row.cast > o.rays) work.refinedRows++;
			}
		});
		await lap('refine');

		const operator = !exchangeChanged && previous ? previous.operator : buildOperator(set, rows, ++this.#generation, o.projection);
		work.operatorRebuilt = operator !== previous?.operator;
		await lap('operator');

		// H0: sky from exchange escapes, direct from shadow rows.
		const n = set.patches.length;
		const h0 = new Float64Array(3 * n);
		const radiance = skyRadiance(request.sources.sky);
		rows.forEach((row, i) => skyIrradiance(row, radiance, h0, i * 3));
		const shadows = new Map<string, ShadowRow[]>();
		for (const light of request.sources.lights) {
			const key = shadowKey(light);
			const retained = previous?.shadows.get(key);
			const list: ShadowRow[] = [];
			for (const [i, patch] of set.patches.entries()) {
				await checkpoint();
				const old = retained && reused.has(patch.path) ? previous!.set.index.get(patch.key) : undefined;
				if (old !== undefined) {
					const row = cloneShadow(retained![old]!);
					const stale = staleShadows(row, boxes);
					if (stale.length) this.#castPatchShadows(scene, set, i, light, row, stale, work);
					work.shadow.recast += stale.length;
					list.push(row);
					continue;
				}
				const row = emptyShadow(o.shadowRays);
				this.#castPatchShadows(scene, set, i, light, row, Array.from({ length: o.shadowRays }, (_, k) => k), work);
				list.push(row);
			}
			list.forEach((row, i) => addDirect(row, light, h0, i * 3));
			shadows.set(key, list);
		}
		await lap('shadows');

		// Reflectance and warm start.
		const labels = new Set<string>();
		const rho = new Float64Array(3 * n);
		set.patches.forEach((patch, i) => {
			const entry = request.reflectance.get(patch.material);
			if (!entry) labels.add('missing-reflectance');
			for (const label of entry?.labels ?? []) labels.add(label);
			rho.set(entry?.rho ?? [0, 0, 0], i * 3);
		});
		let x0: Float64Array | null = null;
		if (previous) {
			x0 = new Float64Array(3 * n);
			set.patches.forEach((patch, i) => {
				const old = previous.set.index.get(patch.key);
				if (old !== undefined) x0!.set(previous.x.subarray(old * 3, old * 3 + 3), i * 3);
			});
		}
		const solution = solve(operator, rho, h0, x0, o);
		if (solution.status === 'unsupported-lossless') labels.add('unsupported-lossless');
		await lap('solve');

		// Gather at receivers.
		const gatherCount = request.gatherRays ?? 256;
		const receiverStates = new Map<string, ReceiverState>();
		const gathered: ReceiverState[] = [];
		for (const receiver of request.receivers) {
			await checkpoint();
			const key = receiverKey(receiver);
			const old = previous?.receivers.get(key);
			let row: RayRow;
			if (old) {
				row = cloneRow(old.row);
				const stale = staleRecords(row, previous!.set, set, reused, boxes);
				const sample = stream(o.seed, key);
				for (const k of stale) castReceiverRay(scene, set, receiver, row, sample, k, o.offset, work.gather);
				work.gather.recast += stale.length;
				work.gather.retained += row.stored - stale.length;
				row = gatherRays(scene, set, receiver, row, gatherCount, o.seed, o.offset, work.gather);
			} else row = gatherRays(scene, set, receiver, null, gatherCount, o.seed, o.offset, work.gather);
			const state: ReceiverState = { row, shadows: new Map() };
			for (const light of request.sources.lights) {
				const lk = shadowKey(light);
				const prior = old?.shadows.get(lk);
				let s: ShadowRow;
				if (prior) {
					s = cloneShadow(prior);
					const stale = staleShadows(s, boxes);
					for (const k of stale) castShadow(scene, light, vec3((j) => receiver.position[j]! + receiver.normal[j]! * o.offset), receiver.normal, s, k, work.shadow);
					work.shadow.recast += stale.length;
				} else {
					s = emptyShadow(1);
					castShadow(scene, light, vec3((j) => receiver.position[j]! + receiver.normal[j]! * o.offset), receiver.normal, s, 0, work.shadow);
				}
				state.shadows.set(lk, s);
			}
			receiverStates.set(key, state);
			gathered.push(state);
		}
		const m = request.receivers.length;
		const W = compressGather(gathered.map((g) => g.row));
		const first = new Float64Array(3 * n);
		const rest = new Float64Array(3 * n);
		for (let k = 0; k < 3 * n; k++) {
			first[k] = rho[k]! * h0[k]!;
			rest[k] = solution.x[k]! - first[k]!;
		}
		const receivers: Components = {
			direct: new Float64Array(3 * m),
			sky: new Float64Array(3 * m),
			bounceOne: applyGather(W, first),
			remaining: applyGather(W, rest),
			uncertain: W.uncertain,
		};
		gathered.forEach((g, r) => {
			skyIrradiance(g.row, radiance, receivers.sky, r * 3);
			for (const light of request.sources.lights) addDirect(g.shadows.get(shadowKey(light))!, light, receivers.direct, r * 3);
		});
		await lap('gather');

		let retainedBytes = operator.bytes + W.bytes;
		for (const row of rows) retainedBytes += rowBytes(row);
		for (const list of shadows.values()) for (const row of list) retainedBytes += shadowBytes(row);
		for (const g of gathered) {
			retainedBytes += rowBytes(g.row);
			for (const s of g.shadows.values()) retainedBytes += shadowBytes(s);
		}
		work.retainedBytes = retainedBytes;
		if (work.exchange.uncertain || work.gather.uncertain || work.shadow.uncertain) labels.add('uncertain-rays');

		this.#state = { optionsKey, set, rows, shadows, receivers: receiverStates, operator, x: solution.x };
		const { x, withheld, ...stats } = solution;
		return {
			status: solution.status,
			generation: operator.generation,
			patches: { keys: set.patches.map((p) => p.key), area: operator.area, rho, h0, b: x, withheld },
			receivers,
			solve: stats,
			operator: {
				nonzeros: operator.col.length,
				projectionMass: operator.projectionMass,
				rawMass: operator.rawMass,
				bytes: operator.bytes,
				q: solution.q,
			},
			labels: [...labels].sort(),
			work,
		};
	}

	#castPatchShadows(
		scene: OpticalScene,
		set: PatchSet,
		i: number,
		light: DiffuseRequest['sources']['lights'][number],
		row: ShadowRow,
		samples: readonly number[],
		work: DiffuseWork,
	) {
		const patch = set.patches[i]!;
		const occurrence = scene.occurrences.get(patch.path)!;
		const sample = stream(this.options.seed, `${patch.key}#shadow`);
		for (const k of samples) {
			const point = samplePatch(patch, sample(k, 0), sample(k, 1), sample(k, 2));
			if (patch.covered && !coveredAt(occurrence, patch, point.face, point.position)) {
				rejectShadow(row, k);
				continue;
			}
			const origin = vec3((j) => point.position[j]! + point.normal[j]! * this.options.offset);
			castShadow(scene, light, origin, point.normal, row, k, work.shadow, (hit) => !!set.occurrences.get(hit.instancePath)?.local.closed);
		}
	}
}
