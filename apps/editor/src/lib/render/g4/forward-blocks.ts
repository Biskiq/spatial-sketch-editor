/**
 * G4 Stage 6b WS8 · photon tracing in blocks that several workers share.
 *
 * A block is one run of planned roots. Its roots draw from random streams of their own, so
 * whoever traces it, and whenever, gets the same numbers. It is admitted root by root where it was
 * traced and reduced to what the session keeps: moments, digests, ledgers and the deposits that a
 * glossy receiver stores. The session commits blocks in the order of the plan, whoever sent them.
 */
import {
	aggregateRoots,
	unresolvedNote,
	type ForwardRangeAggregateStats,
} from './forward-executor';
import {
	bindingCovers,
	primeForwardPlanSteps,
	traceForwardRoot,
	validateForwardProducerBinding,
	type ForwardRootTraceResult,
	type ForwardTransportContext,
	type ProducerBindingCheck,
} from './forward-transport';
import type { RawMeasureStore } from './measure-store';
import type { OrderedRootRange, PreparedOrderedBlock, PrepareOrderedResult } from './measure-types';
import { hashString128 } from './measure-stage';
import type { KeptDeposit } from './production-u-store';
import { recordedRootsSteps, type RecordedRoots, type TakenRoot } from './photon-block';
import type { PhotonRecords } from './photon-records';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from './spectral-contract';
import { chooseHelpers, createWaker } from '../optics/shared-blocks';
import { SPECTRAL_BUNDLE_LANES } from './wavelength-lanes';
import { ws6RootScore } from './ws6-pilots';

/** Roots traced between two pauses. */
const MICRO_BATCH_ROOTS = 8;
/** Most bytes of blocks finished before their turn, and what one is taken for until one is seen. */
export const AHEAD_BYTES = 48 * 2 ** 20;
const TYPICAL_BYTES = 64 * 2 ** 10;
/** How far ahead the session itself traces while it waits for a block. */
const OWN_AHEAD = 32;
/** Direction, normal, first node, lanes, weights in use, weights. */
const LIGHT = 9 + SPECTRAL_BUNDLE_LANES;

const NO_CHARGE = { release: () => {} };

/** Deposits as flat arrays; those of the RGB control stay as they are. */
export type KeptDeposits =
	| readonly KeptDeposit[]
	| {
			readonly names: readonly string[];
			readonly place: Uint32Array;
			readonly light: Float64Array;
	  };

export type ForwardBlock = {
	/** Names the plan it was traced for. */
	readonly planId: string;
	readonly range: OrderedRootRange;
	readonly prepared: PrepareOrderedResult<PreparedOrderedBlock>;
	readonly stats: ForwardRangeAggregateStats;
	readonly labels: readonly string[];
	/** Names the first root that ended unresolved. */
	readonly note: string;
	readonly deposits: KeptDeposits;
	/** What it can be repaired by; absent when the roots were not written down. */
	readonly roots?: RecordedRoots;
	/** Of each root that met a caster: which one first, and how much light it brought. */
	readonly casters: {
		readonly paths: readonly string[];
		readonly path: Uint16Array;
		/** Its place in the block. */
		readonly root: Uint16Array;
		readonly score: Float64Array;
	};
};

type PackedDeposits = Exclude<KeptDeposits, readonly KeptDeposit[]>;

/** The deposits of `roots`, with those of an earlier block where a root only counts them. */
function repairedDeposits(
	roots: readonly TakenRoot[],
	earlier: PackedDeposits,
	{ depositEnds }: RecordedRoots,
): KeptDeposits {
	const fresh = packDeposits(
		roots.flatMap(({ deposits }) => (typeof deposits === 'number' ? [] : deposits)),
	);
	if (!('place' in fresh)) throw new Error('repair-needs-packed-deposits');
	const names = new Map<string, number>();
	const count = roots.reduce(
		(sum, { deposits }) => sum + (typeof deposits === 'number' ? deposits : deposits.length),
		0,
	);
	const place = new Uint32Array(count);
	const light = new Float64Array(count * LIGHT);
	let to = 0;
	let next = 0;
	for (const [i, { deposits }] of roots.entries()) {
		const again = typeof deposits === 'number';
		const from = again ? earlier : fresh;
		const length = again ? deposits : deposits.length;
		const first = again ? depositEnds[i]! - length : next;
		if (!again) next += length;
		light.set(from.light.subarray(first * LIGHT, (first + length) * LIGHT), to * LIGHT);
		for (let k = first; k < first + length; k++) {
			const name = from.names[from.place[k]!]!;
			if (!names.has(name)) names.set(name, names.size);
			place[to++] = names.get(name)!;
		}
	}
	return { names: [...names.keys()], place, light };
}

function packDeposits(deposits: readonly KeptDeposit[]): KeptDeposits {
	const names = new Map<string, number>();
	const place = new Uint32Array(deposits.length);
	const light = new Float64Array(deposits.length * LIGHT);
	for (const [i, { leafId, payload, incomingDirection, address }] of deposits.entries()) {
		if (
			payload.kind !== 'spectral-bundle' ||
			payload.weights.length > SPECTRAL_BUNDLE_LANES ||
			payload.spectralBasisId !== DEFAULT_SPECTRAL_BASIS.basisId ||
			payload.measureTag !== SPECTRAL_MEASURE_TAG
		)
			return deposits.map((deposit) => ({
				leafId: deposit.leafId,
				sourceId: deposit.sourceId,
				payload: deposit.payload,
				incomingDirection: deposit.incomingDirection,
				address: { shadingNormal: deposit.address.shadingNormal },
			}));
		if (!names.has(leafId)) names.set(leafId, names.size);
		place[i] = names.get(leafId)!;
		light.set(
			[
				...incomingDirection,
				...address.shadingNormal,
				payload.firstNode,
				payload.laneCount,
				payload.weights.length,
				...payload.weights,
			],
			i * LIGHT,
		);
	}
	return { names: [...names.keys()], place, light };
}

/** The deposits of a block, in the order its roots left them. */
export function depositsOf({ deposits, range }: ForwardBlock): readonly KeptDeposit[] {
	if (!('place' in deposits)) return deposits;
	const { names, place, light } = deposits;
	return Array.from(place, (name, i) => {
		const at = light.subarray(i * LIGHT, (i + 1) * LIGHT);
		return {
			leafId: names[name]!,
			sourceId: range.sourceId,
			payload: {
				kind: 'spectral-bundle',
				spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
				measureTag: SPECTRAL_MEASURE_TAG,
				firstNode: at[6]!,
				laneCount: at[7]!,
				weights: Array.from(at.subarray(9, 9 + at[8]!)),
			},
			incomingDirection: [at[0]!, at[1]!, at[2]!],
			address: { shadingNormal: [at[3]!, at[4]!, at[5]!] },
		};
	});
}

/** The arrays of a block, to move rather than copy. */
export function blockBuffers({ prepared, deposits, casters, roots }: ForwardBlock): ArrayBuffer[] {
	const arrays: ArrayBufferView[] = [casters.path, casters.root, casters.score];
	if (prepared.ok)
		for (const { place, sums, ends } of [prepared.value.leaves, prepared.value.domains])
			arrays.push(place, sums, ends);
	if ('place' in deposits) arrays.push(deposits.place, deposits.light);
	if (roots) arrays.push(roots.words, roots.depositEnds, roots.sensorPower, roots.score);
	return arrays.map((array) => array.buffer as ArrayBuffer);
}

export function blockBytes(block: ForwardBlock): number {
	const { prepared, deposits } = block;
	const text = (names: readonly string[]) => names.reduce((sum, name) => sum + 32 + name.length, 0);
	let bytes = 2048;
	for (const buffer of blockBuffers(block)) bytes += 96 + buffer.byteLength;
	if (prepared.ok) bytes += text(prepared.value.leaves.names) + text(prepared.value.domains.names);
	return bytes + ('place' in deposits ? text(deposits.names) : deposits.length * 600);
}

/** The parts of a block by which it can be repaired, if it has them. */
export function repairable({ prepared, deposits, roots }: ForwardBlock) {
	return prepared.ok && roots && 'place' in deposits
		? { prepared: prepared.value, deposits, roots }
		: null;
}

const takenRoot = (root: ForwardRootTraceResult): TakenRoot => ({
	tally: root,
	deposits: root.closedRoot?.deposits ?? [],
	score: ws6RootScore(root),
});

/** Traces blocks of the plans that `transportOf` knows, for one store. */
export function createForwardBlockTracer(input: {
	readonly store: RawMeasureStore;
	readonly transportOf: (sourceId: string) => ForwardTransportContext;
	/** Planned roots of each replicate. */
	readonly plannedOf: (sourceId: string) => number;
}) {
	const bindings = new Map<string, ProducerBindingCheck>();
	const planIds = new Map<string, string>();

	/** A binding describes the whole scene, so one serves all blocks of a replicate. */
	const bindingOf = ({ sourceId, replicateId, firstOrdinal, count }: OrderedRootRange) => {
		const transport = input.transportOf(sourceId);
		const key = JSON.stringify([sourceId, replicateId]);
		const known = bindings.get(key);
		if (known && bindingCovers(known, transport, replicateId, firstOrdinal, count)) return known;
		const binding = validateForwardProducerBinding(
			transport,
			replicateId,
			0,
			input.plannedOf(sourceId),
		);
		bindings.set(key, binding);
		return binding;
	};
	const planIdOf = (sourceId: string): string => {
		const { planKey } = input.transportOf(sourceId).plan;
		const known = planIds.get(planKey);
		if (known !== undefined) return known;
		const id = hashString128(planKey);
		planIds.set(planKey, id);
		return id;
	};

	const blockOf = (
		range: OrderedRootRange,
		prepared: ForwardBlock['prepared'],
		roots: readonly TakenRoot[],
		note: string,
		deposits: KeptDeposits = packDeposits(
			roots.flatMap((root) => (typeof root.deposits === 'number' ? [] : root.deposits)),
		),
	): ForwardBlock => {
		const paths: string[] = [];
		const met = roots.flatMap(({ tally, score }, root) => {
			const path = tally.firstCasterOccurrencePath;
			if (path === undefined) return [];
			let index = paths.indexOf(path);
			if (index < 0) index = paths.push(path) - 1;
			return [[index, root, score] as const];
		});
		return {
			planId: planIdOf(range.sourceId),
			range,
			prepared,
			...aggregateRoots(roots.map(({ tally }) => tally)),
			note,
			deposits,
			casters: {
				paths,
				path: Uint16Array.from(met, ([index]) => index),
				root: Uint16Array.from(met, ([, root]) => root),
				score: Float64Array.from(met, ([, , score]) => score),
			},
		};
	};

	return {
		transportOf: input.transportOf,
		bindingOf,
		planIdOf,
		*steps(range: OrderedRootRange): Generator<void, ForwardBlock, void> {
			const { sourceId, replicateId, firstOrdinal, count } = range;
			const transport = input.transportOf(sourceId);
			const binding = bindingOf(range);
			if (!binding.ok) throw new Error(`Producer binding refused: ${binding.reason}`);
			yield* primeForwardPlanSteps(binding);
			const opened = input.store.prepareOrderedBlock?.(range);
			if (!opened) throw new Error('ordered-prefix-required');
			let refusal = opened.ok ? null : opened;
			const roots: ForwardRootTraceResult[] = [];
			let added = 0;
			for (let i = 0; i <= count; i++) {
				// The first root of a session runs cold and can cost most of a slice alone.
				if (i <= 1 || i === count || i % MICRO_BATCH_ROOTS === 0) {
					if (opened.ok && !refusal && i > added) {
						const into = opened.value.add(roots.slice(added, i).map((root) => root.rawHistory));
						if (!into.ok) refusal = into;
						added = i;
					}
					yield;
				}
				if (i < count)
					roots.push(traceForwardRoot(transport, replicateId, firstOrdinal + i, binding));
			}
			return blockOf(
				range,
				refusal ?? (opened as Extract<typeof opened, { ok: true }>).value.finish(),
				roots.map(takenRoot),
				unresolvedNote(roots),
			);
		},
		/**
		 * The same block from what another tracer wrote down of its roots; of an earlier block, where
		 * there is one, only what is stale has to be written down again.
		 */
		*recordedSteps(
			range: OrderedRootRange,
			records: PhotonRecords,
			earlier?: { readonly block: ForwardBlock; readonly stale: Uint8Array },
		): Generator<void, ForwardBlock, void> {
			// Every root left what it left before, so all that is said of them is said already.
			if (earlier && !earlier.stale.includes(1))
				return { ...earlier.block, planId: planIdOf(range.sourceId) };
			const ctx = input.transportOf(range.sourceId);
			const binding = bindingOf(range);
			if (!binding.ok) throw new Error(`Producer binding refused: ${binding.reason}`);
			yield* primeForwardPlanSteps(binding);
			const opened = input.store.prepareOrderedBlock?.(range);
			if (!opened) throw new Error('ordered-prefix-required');
			if (!opened.ok) return blockOf(range, opened, [], '');
			const preparation = opened.value;
			const known = earlier && repairable(earlier.block);
			if (earlier && !known) throw new Error('block-not-repairable');
			const { words, roots, refusal } = yield* recordedRootsSteps({
				ctx,
				binding,
				preparation,
				range,
				records,
				...(known ? { earlier: { ...known, stale: earlier!.stale } } : {}),
			});
			const retraced = roots.filter((root): root is ForwardRootTraceResult => 'rawHistory' in root);
			const taken = roots.map((root) => ('rawHistory' in root ? takenRoot(root) : root));
			const block = blockOf(
				range,
				refusal ?? preparation.finish(),
				taken,
				unresolvedNote(retraced),
				known ? repairedDeposits(taken, known.deposits, known.roots) : undefined,
			);
			let landed = 0;
			return {
				...block,
				roots: {
					words,
					paths: records.paths,
					labels: records.labels,
					depositEnds: Uint32Array.from(
						taken,
						({ deposits }) => (landed += typeof deposits === 'number' ? deposits : deposits.length),
					),
					sensorPower: Float64Array.from(taken, ({ tally }) => tally.sensorPower),
					score: Float64Array.from(taken, ({ score }) => score),
				},
			};
		},
	};
}
export type ForwardBlockTracer = ReturnType<typeof createForwardBlockTracer>;

/** Someone else who traces blocks. */
export type ForwardHelper = {
	/** How many more blocks it can take now. */
	readonly room: number;
	/** Takes every block while it is here, also when it has no room yet. */
	readonly alone?: boolean;
	/** `null` when it cannot do it after all. */
	trace(range: OrderedRootRange): Promise<ForwardBlock | null>;
};

export type ForwardBlocks = ReturnType<typeof createForwardBlocks>;

/** The blocks of `ranges`, given out in that order. */
export function createForwardBlocks(input: {
	readonly ranges: readonly OrderedRootRange[];
	/** The session's own, once it can trace. */
	readonly tracer: () => ForwardBlockTracer | null;
	readonly helpers?: () => readonly ForwardHelper[];
	/** Room for blocks that wait for their turn; when refused, nobody helps. */
	readonly reserve?: (bytes: number) => { release(): unknown } | null;
}) {
	const { ranges } = input;
	/** Blocks traced but not yet given out, by their place in `ranges`. */
	const waiting = new Map<number, { readonly block: ForwardBlock; readonly bytes: number }>();
	/** Blocks that the helper which is alone gave back: any other may trace them. */
	const handedOn: number[] = [];
	/** Blocks that another helper gave back: they are traced here. */
	const returned: number[] = [];
	let next = 0;
	let given = 0;
	let released = false;
	let held = 0;
	let typical = TYPICAL_BYTES;
	/** Not asked for until a helper is there. */
	let room: { release(): unknown } | null | undefined;
	const roomAhead = () =>
		next < ranges.length &&
		held + (next - given - waiting.size + 1) * typical <= AHEAD_BYTES &&
		(room ??= room === null ? null : input.reserve ? input.reserve(AHEAD_BYTES) : NO_CHARGE) !==
			null;

	const waker = createWaker();

	function keep(k: number, block: ForwardBlock): void {
		waker.wake();
		if (k < given || waiting.has(k)) return;
		const bytes = blockBytes(block);
		waiting.set(k, { block, bytes });
		held += bytes;
		typical = Math.max(typical, bytes);
	}

	function share(): void {
		if (released) return;
		waker.wake();
		const { first, rest } = chooseHelpers(input.helpers?.() ?? []);
		const give = (helper: ForwardHelper, k: number) =>
			void helper.trace(ranges[k]!).then((block) => {
				if (released) return;
				if (block) keep(k, block);
				else (helper.alone ? handedOn : returned).push(k);
				share();
			});
		for (const helper of rest)
			while (helper.room > 0 && handedOn.length > 0) give(helper, handedOn.pop()!);
		for (const helper of first) while (helper.room > 0 && roomAhead()) give(helper, next++);
	}

	return {
		share,
		/** The next block; traced here when no helper has it. */
		*nextSteps(): Generator<void | Promise<unknown>, ForwardBlock, void> {
			const tracer = input.tracer()!;
			for (;;) {
				share();
				const ready = waiting.get(given);
				if (ready) {
					held -= ready.bytes;
					waiting.delete(given);
					if (ready.block.planId === tracer.planIdOf(ranges[given]!.sourceId)) {
						given++;
						return ready.block;
					}
					returned.push(given);
				}
				const { alone } = chooseHelpers(input.helpers?.() ?? []);
				if (alone && !returned.length && !handedOn.length && (given < next || alone.room === 0)) {
					yield waker.wait();
					continue;
				}
				// When none is left to take, trace one that is still out: whichever copy is first counts.
				const k =
					returned.pop() ??
					handedOn.pop() ??
					(next < ranges.length && next < given + OWN_AHEAD ? next++ : given);
				const steps = tracer.steps(ranges[k]!);
				while (k >= given && !waiting.has(k)) {
					const step = steps.next();
					if (step.done) keep(k, step.value);
					else yield;
				}
			}
		},
		release() {
			released = true;
			waiting.clear();
			room?.release();
			room = null;
		},
	};
}
