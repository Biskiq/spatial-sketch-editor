/**
 * G4 · CP3C.2 who gathers the direct light of a source on a cell, settled before anything is drawn.
 *
 * The table is plain data in the setup of the gather blocks, so the blocks of this worker, of its
 * helpers and of the GPU read one owner. A cell of a source is either in the table, and then the
 * reverse integral has all of its direct light, or it is not, and then the point route has all of it.
 * No route decides for itself, and no result of a draw moves a cell.
 */
import type { G4ExecutionMode } from './execution-mode';
import type { GatheredSource } from './receiver-gather';
import {
	certifyReverseGather,
	type ReverseGatherCertificate,
	type ReverseGatherReceiver,
	type ReverseGatherRefusal,
	type ReverseGatherScene,
} from './reverse-planar-gather';

export type ReverseGatherRow = {
	/** Index into the sources of the setup. */
	readonly source: number;
	/** Cells it owns, ascending. */
	readonly cells: Uint32Array;
};

export type ReverseGatherExclusion =
	| ReverseGatherRefusal
	/** The mode compares other estimators, so it must not hold this one. */
	| 'control-mode'
	/**
	 * The GPU gathers, and only cells whose light needs no samples of its own can be computed beside
	 * it (`gpu-photons/owned-gather.ts`): those of a source that eye paths sample for themselves.
	 */
	| 'device-gather'
	/** The paired comparison did not admit this kind of source. */
	| 'not-admitted';

export type ReverseGatherDispatch = {
	readonly contract: 'g4-reverse-gather-dispatch/v1';
	readonly rows: readonly ReverseGatherRow[];
	/** Cells left to the point route, by source and reason. */
	readonly excluded: readonly {
		readonly source: number;
		readonly reason: ReverseGatherExclusion;
		readonly cells: number;
	}[];
};

/**
 * Kinds of source whose certified cells the integral owns in production. The paired comparison in
 * `broad-research/…/synthesis/c2-reverse.ts` admits distant light where workers gather. A sky can be certified only where
 * nothing else stands in the scene, so its cells stay with the point route.
 */
export const REVERSE_GATHER_ADMITTED: ReadonlySet<GatheredSource['kind']> = new Set(['distant']);

export function* freezeReverseGatherSteps(input: {
	readonly mode: G4ExecutionMode;
	readonly deviceGather?: boolean;
	readonly sources: readonly GatheredSource[];
	readonly count: number;
	readonly receiver: (cell: number) => ReverseGatherReceiver | null;
	/** Opened only when a source may own cells at all. */
	readonly open: () => ReverseGatherScene;
	readonly admitted?: ReadonlySet<GatheredSource['kind']>;
}): Generator<void, ReverseGatherDispatch, void> {
	const admitted = input.admitted ?? REVERSE_GATHER_ADMITTED;
	const rows: ReverseGatherRow[] = [];
	const excluded: ReverseGatherDispatch['excluded'][number][] = [];
	let ctx: ReverseGatherScene | null = null;
	for (const [index, source] of input.sources.entries()) {
		const all: ReverseGatherExclusion | null =
			input.mode !== 'resident-integrated'
				? 'control-mode'
				: !admitted.has(source.kind)
					? 'not-admitted'
					: input.deviceGather && source.kind !== 'distant'
						? 'device-gather'
						: null;
		if (all) {
			excluded.push({ source: index, reason: all, cells: input.count });
			continue;
		}
		ctx ??= input.open();
		const cells: number[] = [];
		const refused = new Map<ReverseGatherExclusion, number>();
		for (let i = 0; i < input.count; i++) {
			if (i % 64 === 63) yield;
			const receiver = input.receiver(i);
			const found = receiver ? certifyReverseGather(ctx, source, receiver) : null;
			if (found?.certified) cells.push(i);
			else {
				const reason = found ? found.reason : 'receiver-not-planar';
				refused.set(reason, (refused.get(reason) ?? 0) + 1);
			}
		}
		if (cells.length > 0) rows.push({ source: index, cells: Uint32Array.from(cells) });
		for (const [reason, n] of [...refused].sort(([a], [b]) => (a < b ? -1 : 1)))
			excluded.push({ source: index, reason, cells: n });
	}
	return { contract: 'g4-reverse-gather-dispatch/v1', rows, excluded };
}

/** Membership of a frozen table, for one source. */
export function reverseOwned(
	dispatch: ReverseGatherDispatch | null | undefined,
	source: number,
): ReadonlySet<number> | null {
	const row = dispatch?.rows.find((entry) => entry.source === source);
	return row ? new Set(row.cells) : null;
}

/** The proof of a cell that the table owns. Whoever computes it has to find the same. */
export function reverseCertificate(
	ctx: ReverseGatherScene,
	source: GatheredSource,
	receiver: ReverseGatherReceiver | null,
): ReverseGatherCertificate {
	const found = receiver && certifyReverseGather(ctx, source, receiver);
	if (!found?.certified) throw new Error('reverse-gather-dispatch-mismatch');
	return found;
}
