/**
 * D3 · retires the paired estimator from production and preserves its negative
 * research result.
 *
 * The archived `d3-paired-retired.json` is the pre-retirement measurement: on a
 * moving edge the paired variance ratio was 626 and no tested regime beat the
 * retained full-sample row. That result is why the production-capable path is
 * gone. This test now checks that `paired: 'research'` only stages bounded
 * baseline snapshots and never changes receiver values.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { uniformSky } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';
import { matte, openingRecord, panel, roomWithOpenings } from '../../../e2e/d3-qualification/fixtures';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '../../../e2e/d3-qualification/evidence/d3-paired.json');
const WINDOW = openingRecord('paired/window', 2, 1, 1, 1.2);
const RECEIVER: Receiver = { position: [2, 1.5, 3], normal: [0, 0, -1] };
const sources = (L: number): DiffuseSources => ({ sky: uniformSky(L), lights: [], key: `paired-${L}` });

function stage() {
	const root = roomWithOpenings(
		[4, 3, 5],
		[{ x: 2, sill: 1, width: 1, height: 1.2 }],
		matte([0.55, 0.55, 0.55]),
		[WINDOW],
	);
	const screen = panel([3.1, 1.5, 1.5], [0, 0, 1], 2.2, 3, matte([0.55, 0.55, 0.55]));
	root.add(screen);
	return { root, screen };
}

function values(result: DiffuseResult) {
	return [
		...result.receivers.sky,
		...result.receivers.bounceOne,
		...result.receivers.remaining,
	];
}

describe('D3 paired retirement evidence', () => {
	it('preserves the negative result while research snapshots never alter output', { timeout: 300_000 }, async () => {
		const researchStage = stage();
		const researchWorld = opticalWorld([researchStage.root]);
		await researchWorld.install();
		const research = new DiffuseEngine({
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 4,
			paired: 'research',
		});
		const request = (world: ReturnType<typeof opticalWorld>, sky: DiffuseSources) => ({
			reflectance: world.reflectance(),
			sources: sky,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 2048,
		});
		const cold = await research.update(researchWorld.scene, request(researchWorld, sources(1)));
		if (cold === 'cancelled') throw new Error('cancelled');
		const sourceStarted = performance.now();
		const edited = await research.update(researchWorld.scene, request(researchWorld, sources(2)));
		const sourceMs = performance.now() - sourceStarted;
		if (edited === 'cancelled') throw new Error('cancelled');
		expect(edited.work.gather.recast).toBe(0);
		expect(edited.work.exchange.recast).toBe(0);
		expect(edited.work.paired.mode).toBe('research');
		expect(edited.work.paired.baselines).toBe(1);
		expect(edited.labels).not.toContain('paired-estimate');
		expect(edited.receivers.sky[0]! / cold.receivers.sky[0]!).toBeCloseTo(2, 10);

		researchStage.screen.position.x -= 0.45;
		researchStage.screen.updateMatrixWorld(true);
		await researchWorld.install();
		const moveStarted = performance.now();
		const moved = await research.update(researchWorld.scene, request(researchWorld, sources(2)));
		const moveMs = performance.now() - moveStarted;
		if (moved === 'cancelled') throw new Error('cancelled');
		expect(moved.work.paired.mode).toBe('research');
		expect(moved.work.paired.baselines).toBe(1);
		expect(moved.labels).not.toContain('paired-estimate');

		// The identical scene and edit with pairing off must publish the same values.
		const offStage = stage();
		const offWorld = opticalWorld([offStage.root]);
		await offWorld.install();
		const off = new DiffuseEngine({
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 4,
			paired: 'off',
		});
		const offCold = await off.update(offWorld.scene, request(offWorld, sources(1)));
		if (offCold === 'cancelled') throw new Error('cancelled');
		const offEdited = await off.update(offWorld.scene, request(offWorld, sources(2)));
		if (offEdited === 'cancelled') throw new Error('cancelled');
		offStage.screen.position.x -= 0.45;
		offStage.screen.updateMatrixWorld(true);
		await offWorld.install();
		const offMoved = await off.update(offWorld.scene, request(offWorld, sources(2)));
		if (offMoved === 'cancelled') throw new Error('cancelled');
		expect(values(edited)).toEqual(values(offEdited));
		expect(values(moved)).toEqual(values(offMoved));
		expect(offMoved.work.paired.baselines).toBe(0);

		mkdirSync(dirname(EVIDENCE), { recursive: true });
		writeFileSync(
			EVIDENCE,
			JSON.stringify(
				{
					status: 'retired',
					archivedResearch: 'evidence/d3-paired-retired.json',
					byteAccounting: {
						baselineBytesScope: 'typed arrays of one staged snapshot',
						canonicalKeysAndMaps: 'excluded from baselineBytes and the per-snapshot cap',
						oldNewCoexistence: 'charged to work.memory.peak',
						peakBytes: moved.work.memory?.peak ?? 0,
						retainedBytes: moved.work.retainedBytes,
					},
					retiredReason:
						'Disjoint subsets of one Cranley-Patterson randomized Halton sequence are not independent randomizations; IID sample variance is not a valid randomized-QMC variance estimate. No tested regime beat the fresh row.',
					sourceEdit: {
						recast: edited.work.gather.recast,
						exchangeRecast: edited.work.exchange.recast,
						baselines: edited.work.paired.baselines,
						baselineBytes: edited.work.paired.baselineBytes,
						skyRatio: edited.receivers.sky[0]! / cold.receivers.sky[0]!,
						milliseconds: sourceMs,
					},
					movingEdge: {
						recast: moved.work.gather.recast,
						baselines: moved.work.paired.baselines,
						baselineBytes: moved.work.paired.baselineBytes,
						baselineRays: moved.work.paired.baselineRays,
						milliseconds: moveMs,
						pairedLabel: moved.labels.includes('paired-estimate'),
						matchesOff: JSON.stringify(values(moved)) === JSON.stringify(values(offMoved)),
					},
				},
				null,
				1,
			),
		);
	});
});
