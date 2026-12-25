import type { OpticalScene } from '../optics/scene';
import type { SharedExchange } from './assembly-shared';
import {
	castInto,
	emptyRow,
	extendRow,
	recount,
	type PatchSet,
	type RayRow,
	type RowCast,
} from './exchange';
import { disagreement } from './operator';
import type { PointHelp } from './point-blocks';
import type { PortalGuide } from './portal';
import { streamForKey } from './random';
import { castRowsTogether } from './row-blocks';
import { retainRow, samePatch, staleRecords, type Box } from './retention';
import type { DiffuseOptions } from './types';
import type { DiffuseWork } from './passes';

export type ExchangePhaseResult = {
	rows: RayRow[];
	exchangeChanged: boolean;
};

/**
 * Carry, invalidate, recast and refine exchange rows for one update. Proposal
 * changes recast the full row under the guide's fresh stream domain; retained
 * rows under the same proposal keep their prefix and domain. A prepared shared
 * assembly caster substitutes only its promoted patch rows; every other row
 * uses the conventional cast unchanged.
 */
export async function exchangePhase(args: {
	scene: OpticalScene;
	set: PatchSet;
	previous: import('./passes').State | null;
	reused: ReadonlySet<string>;
	boxes: readonly Box[];
	options: DiffuseOptions;
	work: DiffuseWork;
	guide: PortalGuide | null;
	checkpoint: () => Promise<void>;
	shared?: SharedExchange | null;
	help?: PointHelp | null;
}): Promise<ExchangePhaseResult> {
	const { scene, set, previous, reused, boxes, options: o, work, guide, checkpoint, shared } = args;
	const together = async (wanted: Parameters<typeof castRowsTogether>[0]['wanted']) => {
		if (!args.help) return false;
		const { seed, offset } = o;
		const cast = { scene, set, wanted, seed, offset, guide, checkpoint, help: args.help };
		return castRowsTogether({ ...cast, work: work.exchange });
	};
	/** Has the rays that these rows lack cast by whoever helps; `extendRow` casts what is left. */
	const store = (counts: ReadonlyMap<number, number>) =>
		together(
			[...counts]
				.filter(([index]) => !casterFor(index))
				.map(([index, count]) => ({ index, row: rows[index]!, count })),
		);
	let exchangeChanged = !previous || previous.set.patches.length !== set.patches.length;
	const rows: RayRow[] = [];
	const recast: { index: number; row: RayRow; count: number; stale: readonly number[] }[] = [];
	const casterFor = (index: number): RowCast | null => shared?.castFor(index) ?? null;
	for (const [i, patch] of set.patches.entries()) {
		await checkpoint();
		const old = previous ? samePatch(previous.set, patch, reused) : undefined;
		const proposal = guide?.key ?? '';
		if (old === undefined) {
			exchangeChanged = true;
			const row = emptyRow(patch.key);
			row.proposal = proposal;
			row.streamDomain = guide?.streamDomain ?? '';
			rows.push(row);
			continue;
		}
		const kept = previous!.rows[old]!;
		if (old !== i) exchangeChanged = true;
		const proposalChanged = kept.proposal !== proposal;
		const { stale, target } = proposalChanged
			? { stale: Array.from({ length: kept.stored }, (_, k) => k), target: null }
			: staleRecords(kept, previous!.set, set, reused, boxes);
		// Under a new proposal every record is recast: the row takes the previous
		// epoch's arrays over, and an emptied row replaces it there, so old and new
		// records never coexist and a cancelled update leaves a consistent epoch.
		if (proposalChanged) previous!.rows[old] = emptyRow(kept.key);
		const row = retainRow(kept, stale.length > 0 && !proposalChanged, target);
		if (proposalChanged) {
			row.proposal = proposal;
			row.streamDomain = guide?.streamDomain ?? '';
		}
		if (stale.length) {
			exchangeChanged = true;
			const cast = casterFor(i);
			if (cast) {
				const sample = streamForKey(o.seed, patch.samplingKey ?? patch.key, row.streamDomain);
				const occurrence = scene.occurrences.get(patch.path)!;
				for (const k of stale)
					cast({
						scene,
						set,
						patch,
						occurrence,
						sample,
						row,
						k,
						offset: o.offset,
						work: work.exchange,
						guide,
					});
				recount(row);
			} else recast.push({ index: i, row, count: row.stored, stale });
			work.exchange.recast += stale.length;
		}
		work.exchange.retained += row.stored - stale.length;
		rows.push(row);
	}

	const recastTogether = recast.length > 0 && (await together(recast));
	for (const { index, row, stale } of recast) {
		if (!recastTogether) {
			await checkpoint();
			const patch = set.patches[index]!;
			const sample = streamForKey(o.seed, patch.samplingKey ?? patch.key, row.streamDomain);
			const occurrence = scene.occurrences.get(patch.path)!;
			for (const k of stale)
				castInto(scene, set, patch, occurrence, sample, row, k, o.offset, work.exchange, guide);
		}
		recount(row);
	}

	// Deterministic refinement replayed on retained prefixes.
	const before = rows.map((row) => row.cast);
	await store(new Map(rows.map((_, i) => [i, o.rays])));
	for (const [i, row] of rows.entries()) {
		await checkpoint();
		extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, guide, casterFor(i));
	}
	for (let pass = 0; o.rays * 2 ** pass < o.maxRays; pass++) {
		const z = disagreement(set, rows);
		let refined = 0;
		const finer = new Map<number, number>();
		for (const [i, row] of rows.entries())
			if (z[i]! > 2 && row.cast < o.maxRays) finer.set(i, Math.min(o.maxRays, row.cast * 2));
		await store(finer);
		for (const [i, row] of rows.entries())
			if (finer.has(i)) {
				await checkpoint();
				extendRow(
					scene,
					set,
					i,
					row,
					finer.get(i)!,
					o.seed,
					o.offset,
					work.exchange,
					guide,
					casterFor(i),
				);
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
	return { rows, exchangeChanged };
}
