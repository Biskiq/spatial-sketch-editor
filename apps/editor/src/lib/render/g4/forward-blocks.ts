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
import { ws6RootScore } from './ws6-pilots';

/** Roots traced between two pauses. */
const MICRO_BATCH_ROOTS = 8;
/** Blocks that may be finished before their turn: about 15 MB, and seconds of work for helpers. */
const WINDOW = 512;

export type ForwardBlock = {
	/** Names the plan it was traced for. */
	readonly planId: string;
	readonly range: OrderedRootRange;
	readonly prepared: PrepareOrderedResult<PreparedOrderedBlock>;
	readonly stats: ForwardRangeAggregateStats;
	readonly labels: readonly string[];
	/** Names the first root that ended unresolved. */
	readonly note: string;
	readonly deposits: readonly KeptDeposit[];
	/** Of each root that met a caster: which one first, and how much light it brought. */
	readonly casters: {
		readonly paths: readonly string[];
		readonly path: Uint16Array;
		readonly score: Float64Array;
	};
};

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
			const paths: string[] = [];
			const met = roots.flatMap((root) => {
				const path = root.firstCasterOccurrencePath;
				if (path === undefined) return [];
				let index = paths.indexOf(path);
				if (index < 0) index = paths.push(path) - 1;
				return [[index, ws6RootScore(root)] as const];
			});
			return {
				planId: planIdOf(sourceId),
				range,
				prepared: refusal ?? (opened as Extract<typeof opened, { ok: true }>).value.finish(),
				...aggregateRoots(roots),
				note: unresolvedNote(roots),
				deposits: roots.flatMap((root) =>
					(root.closedRoot?.deposits ?? []).map((deposit) => ({
						leafId: deposit.leafId,
						sourceId: deposit.sourceId,
						payload: deposit.payload,
						incomingDirection: deposit.incomingDirection,
						address: { shadingNormal: deposit.address.shadingNormal },
					})),
				),
				casters: {
					paths,
					path: Uint16Array.from(met, ([index]) => index),
					score: Float64Array.from(met, ([, score]) => score),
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
	/** `null` when it cannot do it after all. */
	trace(range: OrderedRootRange): Promise<ForwardBlock | null>;
};

export type ForwardBlocks = ReturnType<typeof createForwardBlocks>;

/** The blocks of `ranges`, given out in that order. */
export function createForwardBlocks(input: {
	readonly ranges: readonly OrderedRootRange[];
	readonly tracer: ForwardBlockTracer;
	readonly helpers?: () => readonly ForwardHelper[];
}) {
	const { ranges, tracer } = input;
	/** Blocks traced but not yet given out, by their place in `ranges`. */
	const waiting = new Map<number, ForwardBlock>();
	const returned: number[] = [];
	let next = 0;
	let given = 0;
	let released = false;
	const open = () => next < ranges.length && next < given + WINDOW;

	function share(): void {
		if (released) return;
		for (const helper of input.helpers?.() ?? [])
			while (helper.room > 0 && open()) {
				const k = next++;
				void helper.trace(ranges[k]!).then((block) => {
					if (released) return;
					if (block?.planId === tracer.planIdOf(ranges[k]!.sourceId)) waiting.set(k, block);
					else returned.push(k);
					share();
				});
			}
	}

	return {
		share,
		/** The next block; traced here when no helper has it. */
		*nextSteps(): Generator<void, ForwardBlock, void> {
			for (;;) {
				share();
				const ready = waiting.get(given);
				if (ready) {
					waiting.delete(given++);
					return ready;
				}
				const k = returned.pop() ?? (open() ? next++ : null);
				if (k === null) yield;
				else waiting.set(k, yield* tracer.steps(ranges[k]!));
			}
		},
		release() {
			released = true;
			waiting.clear();
		},
	};
}
