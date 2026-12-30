/**
 * The phases of one D1 engine update (engine.ts) after the operator: direct H0 from
 * retained shadow rows, receiver gathers and LF display receivers. Each carries its
 * retained records forward, recasts only what a changed box invalidates and works on
 * copies, so a cancelled update commits nothing.
 */
import type { OpticalScene } from '../optics/scene';
import { type CastWork, type ChordMode, type PatchSet, type RayRow, samplePatch } from './exchange';
import { castReceiverRay, gatherRays, receiverKey } from './gather';
import type { AnyOperator } from './operator';
import type { Hierarchy } from './hierarchy';
import type { MultigridStats } from './multigrid';
import { stream, streamForKey, vec3 } from './random';
import {
	type Box,
	retainRow,
	cloneShadow,
	rowBytes,
	samePatch,
	shadowBytes,
	staleRecords,
	staleShadows,
} from './retention';
import {
	addDirect,
	shadowValue,
	castShadow,
	copyShadow,
	emptyShadow,
	type ShadowRow,
	shadowKey,
} from './sources';
import {
	type DisplayLevel,
	type DisplayProduct,
	type DisplayRequest,
	type DisplayState,
	gatherDisplay,
} from './display';
import type { PatchGeometry } from './patches';
import type { PointHelp } from './point-blocks';
import { castPatchShadows, castShadowsTogether } from './shadow-blocks';
import type { MemoryLedger } from './memory';
import type { PortalGuide, PortalStats } from './portal';
import { newPairedWork, type PairedWork } from './paired';
import {
	BURIED,
	type DiffuseLight,
	type DiffuseOptions,
	type Receiver,
	REMOVED,
	UNCERTAIN,
} from './types';

export type Phase =
	| 'patches'
	| 'exchange'
	| 'refine'
	| 'operator'
	| 'hierarchy'
	| 'shadows'
	| 'solve'
	| 'gather'
	| 'display';

export type DiffuseWork = {
	patches: number;
	patchesRebuilt: number;
	/** Contact cuts (contact.ts): patches clipped, area removed, m². */
	contact: {
		clipped: number;
		removedArea: number;
	};
	exchange: CastWork & {
		recast: number;
		retained: number;
		buried: number;
		removed: number;
	};
	shadow: CastWork & { recast: number; buried: number; removed: number };
	gather: CastWork & {
		recast: number;
		retained: number;
		buried: number;
		removed: number;
	};
	refinedRows: number;
	operatorRebuilt: boolean;
	/** D2 diagnostics of this update's solve, or null when the accelerator is off. */
	multigrid: MultigridStats | null;
	/** D2 hierarchy construction and retention. */
	hierarchy: {
		built: boolean;
		arm: string;
		coarse: number;
		/** The achieved bottom reached the dense bound, so the cycle may run. */
		bounded: boolean;
		levels: number;
		dipoles: number;
		bytes: number;
	} | null;
	milliseconds: Record<Phase, number>;
	retainedBytes: number;
	/** Uncertain and contact-lost records in the complete current product (retainedDiagnostics). */
	retainedUncertain: number;
	retainedLost: number;
	/** D3 portal proposal: pinned table, mixture shares and measured crossings. */
	portal: PortalStats;
	/** D3 correlated differences: admission, pilot and the chosen estimator. */
	paired: PairedWork;
	/** D4 shared prototype-row attempt and its physical certificate. */
	assembly: import('./assembly-shared').SharedAssemblyWork | null;
	/** Worker byte ledger (memory.ts): retained, coexistence peak, scratch and transfer. */
	memory: MemoryLedger | null;
	/** `outside-domain`: the World exceeds RETENTION_EXTENT; nothing was retained. */
	/** `discarded-invalid`: this result was invalid, so nothing it built is kept. */
	retention: 'retained' | 'outside-domain' | 'discarded-invalid';
};

export type ReceiverState = { row: RayRow; shadows: Map<string, ShadowRow> };
/** Retained display rays of one level, the set they index and every changed box since. */
export type DisplayRetained = { state: DisplayState; set: PatchSet; boxes: Box[] };

export type State = {
	optionsKey: string;
	set: PatchSet;
	rows: RayRow[];
	shadows: Map<string, ShadowRow[]>;
	receivers: Map<string, ReceiverState>;
	operator: AnyOperator;
	/** WS8 chord weights the operator was built with; absent when no chord meets a patch. */
	operatorChordMode?: ChordMode;
	mediumKey?: string;
	/** WS1b dielectric medium/caster revision key this state was built for. */
	dielectricKey?: string;
	/** Exchange rays on the device; then `rows` has none. */
	exchange: import('./resident-exchange').ResidentExchange | null;
	/** Shadow samples on the device; then `shadows` has none. */
	lamps: import('./resident-shadows').ResidentShadows | null;
	x: Float64Array;
	/** What of `x` left by the matte part of each patch. */
	matte: Float64Array;
	display: Map<DisplayLevel, DisplayRetained>;
	/** Retained D2 partition; the factorization cache lives on the engine. */
	hierarchy: Hierarchy | null;
	hierarchyKey: string;
	/** Pinned D3 proposal built by this update (sampled by the next one). */
	portal: import('./portal').PortalTable | null;
	/** One preceding bounded research baseline snapshot, or null. */
	paired: import('./paired').PairedStore | null;
	/** Committed adaptive-histogram epoch for independent stream domains. */
	portalEpoch: number;
};

/** What a phase needs of the update in progress. */
export type Pass = {
	scene: OpticalScene;
	set: PatchSet;
	previous: State | null;
	/** Occurrence paths whose local patches are unchanged since `previous`. */
	reused: ReadonlySet<string>;
	boxes: readonly Box[];
	options: DiffuseOptions;
	work: DiffuseWork;
	/** The pinned proposal for this batch, or null when portals are off. */
	guide: PortalGuide | null;
	checkpoint: () => Promise<void>;
};

export function newWork(): DiffuseWork {
	const cast = (): CastWork & {
		recast: number;
		retained: number;
		buried: number;
		removed: number;
	} => ({
		rays: 0,
		triangles: 0,
		uncertain: 0,
		recast: 0,
		retained: 0,
		buried: 0,
		removed: 0,
	});
	return {
		patches: 0,
		patchesRebuilt: 0,
		contact: { clipped: 0, removedArea: 0 },
		exchange: cast(),
		shadow: cast(),
		gather: cast(),
		refinedRows: 0,
		operatorRebuilt: false,
		multigrid: null,
		hierarchy: null,
		milliseconds: {
			patches: 0,
			exchange: 0,
			refine: 0,
			operator: 0,
			hierarchy: 0,
			shadows: 0,
			solve: 0,
			gather: 0,
			display: 0,
		},
		retainedBytes: 0,
		retainedUncertain: 0,
		retainedLost: 0,
		portal: {
			mode: 'area',
			resolution: 4,
			portals: 0,
			cells: 0,
			crossings: 0,
			zeroCells: 0,
			portalRays: 0,
			portalHits: 0,
			skyRays: 0,
			cosineRays: 0,
			densityEvaluations: 0,
			densityMisses: 0,
			portalShare: 0,
			skyShare: 0,
			cosineShare: 1,
			streamDomain: '',
			tableMilliseconds: 0,
			guideMilliseconds: 0,
			bytes: 0,
			typedBytes: 0,
			canonicalCharacters: 0,
		},
		paired: newPairedWork(),
		assembly: null,
		memory: null,
		retention: 'retained',
	};
}

/** Direct H0 per light from shadow rows, retained where still valid; adds into `h0`. */
export async function shadowPhase(
	pass: Pass,
	lights: readonly DiffuseLight[],
	h0: Float64Array,
	sources?: import('./types').DiffuseSources,
	help: PointHelp | null = null,
) {
	const { scene, set, previous, reused, boxes, options: o, work, checkpoint } = pass;
	const shadows = new Map<string, ShadowRow[]>();
	const all = Array.from({ length: o.shadowRays }, (_, k) => k);
	/** The kept row of a patch under a light, and which of its samples no longer hold. */
	const kept = new Map<DiffuseLight, Map<PatchGeometry, { row: ShadowRow; stale: number[] }>>();
	for (const light of lights) {
		const retained = previous?.shadows.get(shadowKey(light));
		if (!retained) continue;
		const own: NonNullable<ReturnType<typeof kept.get>> = new Map();
		kept.set(light, own);
		for (const patch of set.patches) {
			await checkpoint();
			const old = samePatch(previous!.set, patch, reused);
			if (old === undefined) continue;
			const row = retained[old]!;
			own.set(patch, { row, stale: staleShadows(row, light, boxes) });
		}
	}
	const shared = help
		? await castShadowsTogether({
				scene,
				wanted: lights.map((light) => {
					const own = kept.get(light);
					const stale = [...(own ?? [])].flatMap(([patch, { stale }]) =>
						stale.length ? [[patch, stale] as const] : [],
					);
					return {
						light,
						patches: own ? set.patches.filter((patch) => !own.has(patch)) : set.patches,
						stale: new Map(stale),
					};
				}),
				count: o.shadowRays,
				seed: o.seed,
				offset: o.offset,
				help,
				checkpoint,
				work: work.shadow,
			})
		: null;
	for (const light of lights) {
		const key = shadowKey(light);
		const list: ShadowRow[] = [];
		for (const patch of set.patches) {
			await checkpoint();
			const old = kept.get(light)?.get(patch);
			let row = shared?.get(light)?.get(patch);
			if (old) {
				// Shared with the previous epoch unless a sample is recast (copy-on-write).
				const { stale } = old;
				const next = stale.length ? cloneShadow(old.row) : old.row;
				if (row) for (const k of stale) copyShadow(next, row, k);
				else if (stale.length) castPatchShadows(scene, patch, light, next, stale, o, work.shadow);
				work.shadow.recast += stale.length;
				list.push(next);
				continue;
			}
			if (!row) {
				row = emptyShadow(o.shadowRays, light);
				castPatchShadows(scene, patch, light, row, all, o, work.shadow);
			}
			list.push(row);
		}
		list.forEach((row, i) => {
			addDirect(row, light, h0, i * 3, sources);
		});
		shadows.set(key, list);
	}
	shareStarts([...shadows.values()]);
	return shadows;
}

/**
 * Every source's samples of a patch start at the same points (one stream per
 * patch): bitwise-equal starts are held once. A row shared with the previous
 * epoch is replaced by a copy, never changed.
 */
function shareStarts(lists: ShadowRow[][]) {
	const first = lists[0];
	if (!first) return;
	for (const list of lists.slice(1))
		list.forEach((row, i) => {
			const start = first[i]!.start;
			if (row.start === start || row.start.length !== start.length) return;
			const a = new Uint32Array(row.start.buffer, row.start.byteOffset, row.start.length);
			const b = new Uint32Array(start.buffer, start.byteOffset, start.length);
			for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return;
			list[i] = { ...row, start };
		});
}

/** Receiver gather rows and their per-light shadow rows. */
export async function gatherPhase(
	pass: Pass,
	receivers: readonly Receiver[],
	lights: readonly DiffuseLight[],
	gatherCount: number,
) {
	const { scene, set, previous, reused, boxes, options: o, work, checkpoint } = pass;
	const guide = o.portalGather ? pass.guide : null;
	const receiverStates = new Map<string, ReceiverState>();
	const gathered: ReceiverState[] = [];
	for (const receiver of receivers) {
		await checkpoint();
		const key = receiverKey(receiver);
		const old = previous?.receivers.get(key);
		let row: RayRow;
		if (old) {
			const { stale, target } =
				old.row.proposal !== (guide?.key ?? '')
					? { stale: Array.from({ length: old.row.stored }, (_, k) => k), target: null }
					: staleRecords(old.row, previous!.set, set, reused, boxes);
			row = retainRow(old.row, true, target);
			if (row.proposal !== (guide?.key ?? '')) row.streamDomain = guide?.streamDomain ?? '';
			row.proposal = guide?.key ?? '';
			const sample = streamForKey(o.seed, key, row.streamDomain);
			for (const k of stale)
				castReceiverRay(scene, set, receiver, row, sample, k, o.offset, work.gather, guide);
			work.gather.recast += stale.length;
			work.gather.retained += row.stored - stale.length;
			row = gatherRays(
				scene,
				set,
				receiver,
				row,
				gatherCount,
				o.seed,
				o.offset,
				work.gather,
				guide,
			);
		} else
			row = gatherRays(
				scene,
				set,
				receiver,
				null,
				gatherCount,
				o.seed,
				o.offset,
				work.gather,
				guide,
			);
		const state: ReceiverState = { row, shadows: new Map() };
		const origin = vec3((j) => receiver.position[j]! + receiver.normal[j]! * o.offset);
		for (const light of lights) {
			const lk = shadowKey(light);
			const prior = old?.shadows.get(lk);
			// A G1 rectangle is a finite source: its receiver averages shadowRays
			// shared-sampler emitter points; a punctual or distant source is one segment.
			const uv = stream(o.seed, `${key}#emitter:${lk}`);
			const cast = (row: ShadowRow, k: number) =>
				castShadow(scene, light, origin, receiver.normal, row, k, work.shadow, undefined, [
					uv(k, 0),
					uv(k, 1),
				]);
			let s: ShadowRow;
			if (prior) {
				s = cloneShadow(prior);
				const stale = staleShadows(s, light, boxes);
				for (const k of stale) cast(s, k);
				work.shadow.recast += stale.length;
			} else {
				s = emptyShadow(light.kind === 'rect' ? o.shadowRays : 1, light);
				for (let k = 0; k < s.count; k++) cast(s, k);
			}
			state.shadows.set(lk, s);
		}
		receiverStates.set(key, state);
		gathered.push(state);
	}
	return { receiverStates, gathered };
}

/** LF display receivers along LF directions, retained per level across updates. */
export async function displayPhase(
	pass: Pass,
	request: DisplayRequest | undefined,
	x: { x: Float64Array; first: Float64Array; fog?: import('../weather/bounds').Fog },
	lights: readonly DiffuseLight[],
	help: PointHelp | null = null,
	/** Nothing but the request differs from the update that left this state. */
	same = false,
	/** For when it is stopped: the display with what was gathered so far. */
	onStart?: (soFar: () => Map<DisplayLevel, DisplayRetained> | null) => void,
) {
	const { scene, set, previous, boxes, checkpoint, options } = pass;
	const display = new Map<DisplayLevel, DisplayRetained>();
	for (const [level, kept] of previous?.display ?? [])
		display.set(level, { ...kept, boxes: [...kept.boxes, ...boxes] });
	let product: DisplayProduct | null = null;
	if (request) {
		const kept = display.get(request.level);
		const keptReused = new Set<string>();
		if (kept)
			for (const [path, { local }] of set.occurrences)
				if (kept.set.occurrences.get(path)?.local === local) keptReused.add(path);
		const gathered = await gatherDisplay(
			scene,
			set,
			x,
			request,
			{
				state: kept?.state ?? { points: new Map(), set: null },
				previous: kept?.set ?? null,
				reused: keptReused,
				boxes: kept?.boxes ?? [],
				same,
				onStart: (soFar) =>
					onStart?.(() => {
						// What an older scene left is not mixed with rays of this one.
						const before = kept?.set === set && kept.boxes.length === 0 ? kept.state : null;
						const gathered = soFar();
						if (!gathered) return null;
						const { points, recorded, ...state } = gathered;
						const known =
							before?.recorded?.solution === recorded?.solution ? before?.recorded : null;
						return new Map(display).set(request.level, {
							state: {
								...state,
								points: new Map([...((!gathered.resident && before?.points) || []), ...points]),
								...(recorded
									? {
											recorded: {
												...recorded,
												points: new Map([...(known?.points ?? []), ...recorded.points]),
											},
										}
									: {}),
							},
							set,
							boxes: [],
						});
					}),
			},
			checkpoint,
			lights,
			options.offset,
			options.shadowRays,
			options.seed,
			help,
		);
		product = gathered.product;
		display.set(request.level, {
			state: gathered.state,
			set,
			boxes: [],
		});
	}
	return { display, product };
}

export function retainedTotal(
	operator: AnyOperator,
	gatherBytes: number,
	rows: readonly RayRow[],
	shadows: Map<string, ShadowRow[]>,
	gathered: readonly ReceiverState[],
	product: DisplayProduct | null,
): number {
	let retainedBytes = operator.bytes + gatherBytes;
	for (const row of rows) retainedBytes += rowBytes(row);
	for (const list of shadows.values()) for (const row of list) retainedBytes += shadowBytes(row);
	for (const g of gathered) {
		retainedBytes += rowBytes(g.row);
		for (const s of g.shadows.values()) retainedBytes += shadowBytes(s);
	}
	if (product) retainedBytes += product.stats.bytes;
	return retainedBytes;
}

/**
 * Uncertainty and contact loss over the complete current product: every retained
 * and newly cast exchange, receiver and shadow record, not this update's cast
 * counters, so a label survives source-only edits and every other reuse path, and
 * clears only when the records that carried it are recast.
 */
export function retainedDiagnostics(
	rows: readonly RayRow[],
	shadows: Map<string, ShadowRow[]>,
	gathered: readonly ReceiverState[],
): { uncertain: number; lost: number } {
	const out = { uncertain: 0, lost: 0 };
	const ray = (row: RayRow) => {
		for (let k = 0; k < row.stored; k++) {
			const t = row.target[k]!;
			if (t === UNCERTAIN) out.uncertain++;
			else if (t === BURIED || t === REMOVED) out.lost++;
		}
	};
	const shadow = (row: ShadowRow) => {
		for (let k = 0; k < row.count; k++) {
			if (row.uncertain[k]) out.uncertain++;
			else if (!Number.isNaN(row.start[k * 3]!) && Number.isNaN(shadowValue(row, k, 0))) out.lost++;
		}
	};
	for (const row of rows) ray(row);
	for (const list of shadows.values()) for (const row of list) shadow(row);
	for (const g of gathered) {
		ray(g.row);
		for (const row of g.shadows.values()) shadow(row);
	}
	return out;
}
