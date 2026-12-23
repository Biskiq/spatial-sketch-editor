import type { OpticalScene } from '../optics/scene';
import type { SharedExchange } from './assembly-shared';
import {
	castInto,
	emptyRow,
	extendRow,
	recount,
	type ChordMode,
	type PatchSet,
	type RayRow,
	type RowCast,
} from './exchange';
import { disagreement } from './operator';
import type { PortalGuide } from './portal';
import { streamForKey } from './random';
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
	chordMode?: ChordMode;
}): Promise<ExchangePhaseResult> {
	const { scene, set, previous, reused, boxes, options: o, work, guide, checkpoint, shared } = args;
	const chordMode = args.chordMode ?? 'rgb';
	// A chord-mode change invalidates recorded spectral chord weights: cast fresh
	// rows so a spectral solve never falls back to RGB chord transmission.
	const modeChanged = previous !== null && (previous.operatorChordMode ?? 'rgb') !== chordMode;
	let exchangeChanged = !previous || modeChanged || previous.set.patches.length !== set.patches.length;
	const rows: RayRow[] = [];
	const casterFor = (index: number): RowCast | null => shared?.castFor(index) ?? null;
	for (const [i, patch] of set.patches.entries()) {
		await checkpoint();
		const old = previous && !modeChanged ? samePatch(previous.set, patch, reused) : undefined;
		const proposal = guide?.key ?? '';
		if (old === undefined) {
			exchangeChanged = true;
			const row = emptyRow(patch.key);
			row.proposal = proposal;
			row.streamDomain = guide?.streamDomain ?? '';
			extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, guide, casterFor(i), chordMode);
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
			const sample = streamForKey(o.seed, patch.samplingKey ?? patch.key, row.streamDomain);
			const occurrence = scene.occurrences.get(patch.path)!;
			const cast = casterFor(i);
			if (cast) {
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
			} else {
				for (const k of stale)
					castInto(scene, set, patch, occurrence, sample, row, k, o.offset, work.exchange, guide, chordMode);
			}
			work.exchange.recast += stale.length;
			recount(row);
		}
		work.exchange.retained += row.stored - stale.length;
		rows.push(row);
	}

	// Deterministic refinement replayed on retained prefixes.
	const before = rows.map((row) => row.cast);
	for (const [i, row] of rows.entries()) {
		await checkpoint();
		extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, guide, casterFor(i), chordMode);
	}
	for (let pass = 0; o.rays * 2 ** pass < o.maxRays; pass++) {
		const z = disagreement(set, rows);
		let refined = 0;
		for (const [i, row] of rows.entries())
			if (z[i]! > 2 && row.cast < o.maxRays) {
				await checkpoint();
				extendRow(
					scene,
					set,
					i,
					row,
					Math.min(o.maxRays, row.cast * 2),
					o.seed,
					o.offset,
					work.exchange,
					guide,
					casterFor(i),
					chordMode,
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
