/**
 * WS6-correct Slice 4 + Slice 3 production wiring tests.
 *
 * Proves that the real producer runs the `ws6-neumann-1` operator, the WS6
 * validation-pilot allocator (configured budget as hard cap) and a geometry
 * launch guide built from the caster's actual world bounds.
 */
import { describe, expect, it } from 'vitest';
import { produceCaustic, type CausticOutcome } from '$lib/render/g4/caustic-producer';
import { momentEntryBytes } from '$lib/render/g4/forward-executor';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { shadow, type Weather } from '$lib/render/weather/clouds';
import { mirrorScene } from '../stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Published = Extract<CausticOutcome, { status: 'published' }>;

const SMALL = { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 } as const;

async function settled(options: { twoSources?: boolean } = {}): Promise<Fixture> {
	const fixture = await mirrorScene(options);
	const outcome = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	expect(outcome.status).toBe('published');
	return fixture;
}

async function run(
	fixture: Fixture,
	budget: Parameters<Fixture['causticJob']>[0] = SMALL,
): Promise<Published> {
	const outcome = await produceCaustic(
		fixture.world.scene,
		fixture.host,
		2,
		fixture.epoch(),
		fixture.causticJob(budget),
		() => false,
	);
	if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
	return outcome;
}

describe('WS6-correct production producer wiring', () => {
	it('runs ws6-neumann-1 with operator, bandwidth and mass checks', async () => {
		const fixture = await settled();
		const outcome = await run(fixture);
		const report = outcome.report.reconstruction!;
		expect(report.selected).toBe('ws6-neumann-1');
		expect(report.recipe).toBe('ws6-neumann-1');
		expect(report.operatorKey.length).toBeGreaterThan(0);
		expect(report.bandwidthKey.length).toBeGreaterThan(0);
		expect(report.steps).toBe(4);
		expect(report.minimumCumulativeRoots).toBe(2 * 128);
		expect(report.laneCount).toBe(3);
		expect(report.iterations).toBeGreaterThanOrEqual(0);
		expect(report.maxRelativeResidualInf).toBeLessThanOrEqual(1e-8);
		expect(report.massDrift).toBeLessThanOrEqual(1e-8);
		expect(report.patchRelativeL1).toBeUndefined();
		expect(outcome.candidate.field.effectiveMethodBySource.sun).toBe('ws6-neumann-1');
		expect(outcome.candidate.field.diagnostics.operatorFallbackSources).toEqual([]);
		// One entry per lit leaf and domain in each of two replicates; unlit leaves cost nothing.
		const leaves = outcome.candidate.mesh.cells.filter((cell) => cell.isLeaf);
		const domains = new Set(leaves.map((cell) => cell.domainKey)).size;
		const lit = Object.values(outcome.candidate.field.cells).filter((cell) =>
			cell.perSource.sun!.densityBase.some((value) => value !== 0),
		).length;
		const d = outcome.candidate.field.dimension;
		const entries =
			outcome.report.memory!.storeMomentBytes / ((d + (d * (d + 1)) / 2) * 8 + 160);
		expect(lit).toBeGreaterThan(0);
		expect(lit).toBeLessThan(leaves.length);
		expect(entries).toBeGreaterThan(lit);
		expect(entries).toBeLessThanOrEqual(2 * (lit + domains));
	}, 60_000);

	it('sends the light of the sun through the clouds', async () => {
		const fixture = await settled();
		const layer = {
			base: 100,
			top: 200,
			coverage: 1,
			opticalDepth: 1.2,
			originX: 0,
			originZ: 0,
			phaseX: 0,
			phaseZ: 0,
			seed: 1,
			precipitation: 0,
		};
		const { direction } = fixture.sources.lights[0] as unknown as { direction: [number, number, number] };
		const flux = async (seed: number, weather?: Weather) => {
			const job = fixture.causticJob(SMALL);
			const field = {
				layout: 'e1-horizon/1',
				width: 2,
				height: 2,
				observerHeightMeters: 0,
				frame: { up: [0, 1, 0], east: [1, 0, 0], north: [0, 0, -1] },
				profileKey: '',
				sourcesKey: '',
				recipeKey: '',
				data: new Float32Array(12),
			};
			const sky = { field: { ...field, ...(weather ? { weather } : {}) } };
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				2,
				fixture.epoch(),
				{ ...job, designEpochTag: `seed-${seed}`, sources: { ...job.sources, sky } as unknown as typeof job.sources },
				() => false,
			);
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
			return outcome.report.variability!.perSource.sun!.flux as unknown as number;
		};
		const covered = {
			layer,
			bodies: [{ direction, directNormalIlluminance: [0, 0, 0] }],
			sky: [0, 0, 0],
			ground: [0, 0, 0],
			clear: new Float32Array(12),
		} as unknown as Weather;
		// A complete cover is even, so all of the light is dimmed by one factor. The two runs aim
		// their paths differently: one pair scatters by 5% (54 seeds), the mean of eight by 1.8%.
		const ratios: number[] = [];
		for (let seed = 0; seed < 8; seed++) {
			const clear = await flux(seed);
			expect(clear).toBeGreaterThan(0);
			ratios.push((await flux(seed, covered)) / clear);
		}
		const dimmed = ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length;
		expect(Math.abs(dimmed / shadow(layer, [0, 0, 0], direction) - 1)).toBeLessThan(0.05);
	}, 60_000);

	it('charges statistics as cells light up and stops when they no longer fit', async () => {
		const fixture = await settled();
		// A block reaches 256 * 15 of the cells, so a few lit entries need a second step.
		const budget = {
			replicates: 2,
			rootsPerReplicate: 2048,
			cellSizeM: 0.05,
			maxBounces: 14,
			maxLeaves: 32_768,
		};
		const trace = async (fillAfterFirstSlice: boolean) => {
			const capacity = createOpticalCapacity({ gpu: 0, cpu: 512 * 1024 * 1024 });
			const charged: number[] = [];
			const outcome = await produceCaustic(
				fixture.world.scene,
				fixture.host,
				2,
				fixture.epoch(),
				fixture.causticJob(budget),
				() => false,
				{
					capacity,
					onSlice: () => {
						const { used, limits } = capacity.stats();
						charged.push(used.cpu);
						if (fillAfterFirstSlice && charged.length === 1)
							capacity.require('test-fill', { gpu: 0, cpu: limits.cpu - used.cpu }, 'pinned-structural');
					},
				},
			);
			return { outcome, charged };
		};
		const free = await trace(false);
		expect(free.outcome.status).toBe('published');
		if (free.outcome.status !== 'published') return;
		expect(free.outcome.candidate.mesh.leafCount).toBeGreaterThan(256 * 15);
		const steps = free.charged.slice(1).map((bytes, i) => bytes - free.charged[i]!);
		expect(steps.filter((step) => step !== 0)).toEqual([4096 * momentEntryBytes(3)]);

		const full = await trace(true);
		expect(full.outcome).toMatchObject({
			status: 'withheld',
			reason: 'capacity-admission-refused',
		});
		expect(full.charged.length).toBeGreaterThan(0);
		expect(full.charged.length).toBeLessThan(free.charged.length);
	}, 60_000);

	it('skips the validation pilot on an 8 × 512 first-light run', async () => {
		const fixture = await settled();
		const outcome = await run(fixture, { replicates: 8, rootsPerReplicate: 512, cellSizeM: 0.25 });
		expect(outcome.report.labels).toContain('ws6-first-light');
		expect(outcome.report.labels).not.toContain('ws6-allocation');
		expect(outcome.report.allocation).toBeNull();
		expect(outcome.report.roots).toBe(8 * 512);
	}, 60_000);

	it('spends exactly its fixed budget from geometry guides in direct mode', async () => {
		const fixture = await settled();
		const outcome = await run(fixture);
		expect(outcome.report.allocation).toBeNull();
		expect(outcome.report.labels).toContain('ws6-fixed-budget');
		expect(outcome.report.labels).not.toContain('ws6-allocation');
		expect(outcome.report.roots).toBe(2 * 128);
		expect(outcome.report.variability!.replicates).toBe(2);
		expect(outcome.report.variability!.rootsPerReplicate).toBe(128);
	}, 60_000);

	it('builds and applies a geometry launch guide with a deterministic key', async () => {
		const fixture = await settled();
		const first = await run(fixture);
		expect(first.report.guideKey).toBeTruthy();
		expect(first.report.labels).toContain('ws6-launch-guide');
		expect(first.report.labels).not.toContain('ws6-launch-guide-unavailable');
		const second = await run(fixture);
		expect(second.report.guideKey).toBe(first.report.guideKey);
		expect(second.candidate.field).toEqual(first.candidate.field);
		expect(second.report.reconstruction).toEqual(first.report.reconstruction);
		expect(second.report.variability).toEqual(first.report.variability);
	}, 60_000);

	it('traces two distant sources and reports per-source lanes', async () => {
		const fixture = await settled({ twoSources: true });
		const outcome = await run(fixture, { ...SMALL, rootsPerReplicate: 256 });
		expect(outcome.report.roots).toBe(2 * 2 * 256);
		expect(outcome.report.reconstruction!.laneCount).toBe(6);
		expect(outcome.candidate.field.effectiveMethodBySource).toMatchObject({
			sun: 'ws6-neumann-1',
			moon: 'ws6-neumann-1',
		});
		expect(outcome.report.labels).toContain('ws6-launch-guide');
	}, 60_000);
});
