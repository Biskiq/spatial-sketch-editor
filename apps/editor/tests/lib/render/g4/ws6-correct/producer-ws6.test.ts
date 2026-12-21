/**
 * WS6-correct Slice 4 + Slice 3 production wiring tests.
 *
 * Proves that the real producer runs the `ws6-neumann-1` operator, the WS6
 * validation-pilot allocator (configured budget as hard cap) and a geometry
 * launch guide built from the caster's actual world bounds.
 */
import { describe, expect, it } from 'vitest';
import { produceCaustic, type CausticOutcome } from '$lib/render/g4/caustic-producer';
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
		const leaves = outcome.candidate.mesh.cells.filter((cell) => cell.isLeaf);
		const domains = new Set(leaves.map((cell) => cell.domainKey)).size;
		const d = outcome.candidate.field.dimension;
		expect(outcome.report.memory!.storeMomentBytes).toBe(
			8 * (leaves.length + domains) * (d + (d * (d + 1)) / 2) * 2 * 1,
		);
	}, 60_000);

	it('fails closed when the validation pilot cannot run in direct mode', async () => {
		const fixture = await settled();
		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 2, rootsPerReplicate: 1, cellSizeM: 0.25 }),
			() => false,
		);
		expect(outcome.status).toBe('withheld');
		if (outcome.status !== 'withheld') return;
		expect(outcome.reason).toBe('ws6-allocation-refused');
		expect(outcome.report.allocation).toBeNull();
		expect(outcome.report.detail).toBe('pilot-too-few-roots');
	}, 60_000);

	it('skips the validation pilot on an 8 × 512 first-light run', async () => {
		const fixture = await settled();
		const outcome = await run(fixture, { replicates: 8, rootsPerReplicate: 512, cellSizeM: 0.25 });
		expect(outcome.report.labels).toContain('ws6-first-light');
		expect(outcome.report.labels).not.toContain('ws6-allocation');
		expect(outcome.report.allocation).toBeNull();
		expect(outcome.report.roots).toBe(8 * 512);
	}, 60_000);

	it('allocates with a validation pilot and honors the configured budget cap', async () => {
		const fixture = await settled();
		const outcome = await run(fixture);
		const allocation = outcome.report.allocation!;
		expect(allocation).not.toBeNull();
		expect(allocation.status).toBe('allocated');
		expect(allocation.reason).toBeNull();
		expect(allocation.planKey).toBeTruthy();
		expect(allocation.pilotReplicates).toBe(1);
		expect(allocation.pilotRootsPerReplicate).toBe(32);
		expect(allocation.budgetCapped).toBe(true);
		expect(allocation.sources).toHaveLength(1);
		expect(allocation.sources[0]).toMatchObject({
			sourceId: 'sun',
			actualRootsPerReplicate: 128,
			budgetCapped: true,
		});
		expect(allocation.sources[0]!.allocatedRoots).toBeGreaterThanOrEqual(32768);
		expect(outcome.report.labels).toContain('ws6-allocation');
		expect(outcome.report.labels).toContain('ws6-allocation-capped');
		// Production roots only: the independent pilot roots are not mixed in.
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
		expect(second.report.allocation!.planKey).toBe(first.report.allocation!.planKey);
		expect(second.candidate.field).toEqual(first.candidate.field);
		expect(second.report.reconstruction).toEqual(first.report.reconstruction);
		expect(second.report.variability).toEqual(first.report.variability);
	}, 60_000);

	it('allocates per source for two distant sources and reports per-source lanes', async () => {
		const fixture = await settled({ twoSources: true });
		const outcome = await run(fixture, { ...SMALL, rootsPerReplicate: 256 });
		const allocation = outcome.report.allocation!;
		expect(allocation.status).toBe('allocated');
		expect(allocation.sources.map((source) => source.sourceId)).toEqual(['moon', 'sun']);
		for (const source of allocation.sources) expect(source.actualRootsPerReplicate).toBe(256);
		expect(outcome.report.roots).toBe(2 * 2 * 256);
		expect(outcome.report.reconstruction!.laneCount).toBe(6);
		expect(outcome.candidate.field.effectiveMethodBySource).toMatchObject({
			sun: 'ws6-neumann-1',
			moon: 'ws6-neumann-1',
		});
		expect(outcome.report.labels).toContain('ws6-launch-guide');
	}, 60_000);
});
