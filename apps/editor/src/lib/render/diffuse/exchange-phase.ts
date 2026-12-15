import type { OpticalScene } from '../optics/scene';
import { castInto, emptyRow, extendRow, recount, type PatchSet, type RayRow } from './exchange';
import { disagreement } from './operator';
import type { PortalGuide } from './portal';
import { streamForKey } from './random';
import { cloneRow, samePatch, staleRecords, type Box } from './retention';
import type { DiffuseOptions } from './types';
import type { DiffuseWork } from './passes';

export type ExchangePhaseResult = {
	rows: RayRow[];
	exchangeChanged: boolean;
};

/**
 * Carry, invalidate, recast and refine exchange rows for one update. Proposal
 * changes recast the full row under the guide's fresh stream domain; retained
 * rows under the same proposal keep their prefix and domain.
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
}): Promise<ExchangePhaseResult> {
	const { scene, set, previous, reused, boxes, options: o, work, guide, checkpoint } = args;
	let exchangeChanged = !previous || previous.set.patches.length !== set.patches.length;
	const rows: RayRow[] = [];
	for (const [i, patch] of set.patches.entries()) {
		await checkpoint();
		const old = previous ? samePatch(previous.set, patch, reused) : undefined;
		const proposal = guide?.key ?? '';
		if (old === undefined) {
			exchangeChanged = true;
			const row = emptyRow(patch.key);
			row.proposal = proposal;
			row.streamDomain = guide?.streamDomain ?? '';
			extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, guide);
			rows.push(row);
			continue;
		}
		const row = cloneRow(previous!.rows[old]!);
		if (old !== i) exchangeChanged = true;
		// A retained ray's weight belongs to the proposal that cast it. When the
		// pinned proposal changes (area → histogram, or a new aperture frame),
		// every retained record is recast with a fresh sampling domain: a
		// direction-selected subset must not be mixed with fresh samples under
		// another density or reuse the histogram's training randomization.
		const proposalChanged = row.proposal !== proposal;
		const stale = proposalChanged
			? Array.from({ length: row.stored }, (_, k) => k)
			: staleRecords(row, previous!.set, set, reused, boxes);
		if (proposalChanged) {
			row.proposal = proposal;
			row.streamDomain = guide?.streamDomain ?? '';
		}
		if (stale.length) {
			exchangeChanged = true;
			const sample = streamForKey(o.seed, patch.samplingKey ?? patch.key, row.streamDomain);
			const occurrence = scene.occurrences.get(patch.path)!;
			for (const k of stale)
				castInto(scene, set, patch, occurrence, sample, row, k, o.offset, work.exchange, guide);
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
		extendRow(scene, set, i, row, o.rays, o.seed, o.offset, work.exchange, guide);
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
