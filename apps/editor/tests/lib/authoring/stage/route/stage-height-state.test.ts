// @vitest-environment jsdom
/**
 * ML9 — the transient Level notice follows the accepted datum.
 *
 * The removal is the past fact; the elevation in the sentence is read from the
 * working Level and the live horizon each time it renders. A datum edit while
 * the pill is visible must state the committed elevation, not the one captured
 * when the Level was removed.
 */
import { describe, expect, it } from 'vitest';
import {
	createStageHeightSheet,
	formatHorizonMeters,
	type StageHorizonLevel,
} from '$lib/authoring/stage/stage-height-sheet';
import { mountStageHeightState } from './__fixtures__/stage-height-state-root.svelte';

const levels: readonly StageHorizonLevel[] = [
	{ id: 'floor', name: 'Floor', elevationMeters: 5, nextElevationMeters: 8 },
	{ id: 'gallery', name: 'Gallery', elevationMeters: 8, nextElevationMeters: null },
];

describe('the Stage height state', () => {
	it('re-reads a visible removal notice after the datum edit commits', () => {
		const sheet = createStageHeightSheet({ levels });
		sheet.setHorizon({ levelId: 'gallery', heightMeters: 0 }, 'tick');
		const mounted = mountStageHeightState({
			sheet,
			lensWorld: () => true,
			reducedMotion: () => true,
		});
		try {
			// Removing the working Level rehomes the horizon to Floor and shows the pill.
			expect(sheet.setLevels([{ ...levels[0]! }])).not.toBeNull();
			mounted.flush();
			const before = mounted.state.levelNotice;
			expect(before).toBe(
				`Gallery was removed. Working on Floor at ${formatHorizonMeters(mounted.state.meters)}.`,
			);
			expect(before).toContain('+3.00 m');

			// The datum edit carries the same world height; the pill must read the
			// committed Floor elevation, not the one captured at removal.
			sheet.setLevels([{ ...levels[0]!, elevationMeters: 5.25 }]);
			mounted.flush();
			const after = mounted.state.levelNotice;
			expect(after).not.toBe(before);
			expect(after).toBe(
				`Gallery was removed. Working on Floor at ${formatHorizonMeters(mounted.state.meters)}.`,
			);
			expect(after).toContain('+2.75 m');
		} finally {
			mounted.dispose();
		}
	});
});
