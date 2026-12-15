/**
 * D3 · paired-estimator evidence, including the regimes where correlation is
 * worthless or harmful: a source-only edit (retained rays already exact, zero
 * new rays), a small move (strong correlation), and a moving edge that changes
 * the visible opening (weak correlation). The paired arm is compared with the
 * retained/fresh row on the same scene, source, seed and ray budget.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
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

describe('D3 paired evidence', () => {
	it('records source-edit, moving-edge and forced-paired regimes', { timeout: 300_000 }, async () => {
		const { root, screen } = stage();
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 4,
			paired: 'auto',
			pairedRays: 32,
		});
		const request = (sky: DiffuseSources) => ({
			reflectance: world.reflectance(),
			sources: sky,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 2048,
		});
		const cold = await engine.update(world.scene, request(sources(1)));
		if (cold === 'cancelled') throw new Error('cancelled');
		const sourceStarted = performance.now();
		const edited = await engine.update(world.scene, request(sources(2)));
		const sourceMs = performance.now() - sourceStarted;
		if (edited === 'cancelled') throw new Error('cancelled');
		expect(edited.work.gather.recast).toBe(0);
		expect(edited.work.exchange.recast).toBe(0);
		expect(edited.work.paired.evaluated).toBe(0);
		expect(edited.receivers.sky[0]! / cold.receivers.sky[0]!).toBeCloseTo(2, 10);
		// A moving edge: the screen crosses the visible opening. The retained row
		// is recast where the segment meets the screen, and the pilot sees a large
		// difference — the regime where correlation can make estimation worse.
		screen.position.x -= 0.45;
		screen.updateMatrixWorld(true);
		await world.install();
		const moveStarted = performance.now();
		const moved = await engine.update(world.scene, request(sources(2)));
		const moveMs = performance.now() - moveStarted;
		if (moved === 'cancelled') throw new Error('cancelled');
		expect(moved.work.paired.evaluated).toBe(1);
		expect(moved.work.paired.paired + moved.work.paired.declined).toBe(1);
		expect(moved.work.paired.varianceRatio).toBeGreaterThan(0);
		// Forced arm: same scene and edit, applied regardless of the decision.
		const forcedStage = stage();
		const forcedWorld = opticalWorld([forcedStage.root]);
		await forcedWorld.install();
		const forced = new DiffuseEngine({
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 4,
			paired: 'force',
			pairedRays: 32,
		});
		const forcedRequest = (sky: DiffuseSources) => ({
			reflectance: forcedWorld.reflectance(),
			sources: sky,
			receivers: [RECEIVER],
			changes: forcedWorld.take(),
			gatherRays: 2048,
		});
		const forcedCold = await forced.update(forcedWorld.scene, forcedRequest(sources(1)));
		if (forcedCold === 'cancelled') throw new Error('cancelled');
		await forced.update(forcedWorld.scene, forcedRequest(sources(2)));
		forcedStage.screen.position.x -= 0.45;
		forcedStage.screen.updateMatrixWorld(true);
		await forcedWorld.install();
		const forcedResult = await forced.update(forcedWorld.scene, forcedRequest(sources(2)));
		if (forcedResult === 'cancelled') throw new Error('cancelled');
		expect(forcedResult.work.paired.paired + forcedResult.work.paired.declined).toBe(1);
		// A forced estimate that would publish a negative or non-finite component
		// is refused: the forced arm may therefore decline, and that is recorded.
		if (forcedResult.work.paired.paired === 1) {
			expect(forcedResult.labels).toContain('paired-estimate');
			expect([...forcedResult.receivers.sky].every((value) => value >= 0)).toBe(true);
		} else {
			expect(forcedResult.labels).toContain('paired-declined');
			expect(forcedResult.work.paired.reasons).toContain('invalid-component');
		}
		expect([...forcedResult.receivers.sky].every(Number.isFinite)).toBe(true);
		mkdirSync(dirname(EVIDENCE), { recursive: true });
		writeFileSync(
			EVIDENCE,
			JSON.stringify(
				{
					sourceEdit: {
						recast: edited.work.gather.recast,
						exchangeRecast: edited.work.exchange.recast,
						pairedEvaluated: edited.work.paired.evaluated,
						skyRatio: edited.receivers.sky[0]! / cold.receivers.sky[0]!,
						milliseconds: sourceMs,
					},
					movingEdge: {
						recast: moved.work.gather.recast,
						baselineBytes: moved.work.paired.baselineBytes,
						baselineRays: moved.work.paired.baselineRays,
						evaluated: moved.work.paired.evaluated,
						paired: moved.work.paired.paired,
						declined: moved.work.paired.declined,
						varianceRatio: moved.work.paired.varianceRatio,
						varianceCostRatio: moved.work.paired.varianceCostRatio,
						timeCostRatio: moved.work.paired.timeCostRatio,
						pilotRays: moved.work.paired.pilotRays,
						productionRays: moved.work.paired.productionRays,
						auditRays: moved.work.paired.auditRays,
						auditZ: moved.work.paired.auditZ,
						reasons: moved.work.paired.reasons,
						pilotMilliseconds: moved.work.paired.pilotMilliseconds,
						productionMilliseconds: moved.work.paired.productionMilliseconds,
						auditMilliseconds: moved.work.paired.auditMilliseconds,
						pairedMilliseconds: moved.work.paired.milliseconds,
						updateMilliseconds: moveMs,
					},
					forced: {
						paired: forcedResult.work.paired.paired,
						declined: forcedResult.work.paired.declined,
						productionRays: forcedResult.work.paired.productionRays,
						auditRays: forcedResult.work.paired.auditRays,
						varianceCostRatio: forcedResult.work.paired.varianceCostRatio,
						timeCostRatio: forcedResult.work.paired.timeCostRatio,
						reasons: forcedResult.work.paired.reasons,
						varianceRatio: forcedResult.work.paired.varianceRatio,
						sky: [...forcedResult.receivers.sky],
						bounceOne: [...forcedResult.receivers.bounceOne],
						remaining: [...forcedResult.receivers.remaining],
						labels: forcedResult.labels,
						baselineBytes: forcedResult.work.paired.baselineBytes,
					},
				},
				null,
				1,
			),
		);
	});
});
