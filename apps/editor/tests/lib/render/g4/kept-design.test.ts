/** G4 WS10 · an edit that leaves the lights and what throws light alone keeps the design. */
import { BoxGeometry, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { createDesignStore, keptDesignFor, type DesignStore } from '$lib/render/g4/kept-design';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import { verifyWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { mirrorScene } from './stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
let serial = 0;

/** The mirror's floor with a box on it, which throws no light itself. */
async function boxed() {
	const fixture = await mirrorScene({ twoSources: true });
	const box = new Mesh(new BoxGeometry(0.4, 0.4, 0.4), fixture.floor.material);
	box.uuid = 'box';
	box.position.set(1.2, 1, 0.2);
	fixture.floor.add(box);
	const accept = async () => {
		await fixture.world.install();
		fixture.host.installed(fixture.world.take());
	};
	await accept();
	return { fixture, box, accept };
}

const jobOf = (fixture: Fixture) =>
	fixture.causticJob({ rootsPerReplicate: 8192, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true });

async function solve(fixture: Fixture, designs?: DesignStore) {
	const epoch = fixture.epoch();
	expect((await fixture.host.run(++serial, epoch, fixture.d1Job())).status).toBe('published');
	const common = {
		scene: fixture.world.scene,
		d1: fixture.host,
		epoch,
		job: jobOf(fixture),
		stopped: () => false,
		observers: designs ? { designs } : {},
	};
	const planned = await allocateCausticProductionPlan({ ...common, id: ++serial });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const { plan } = planned;
	expect(verifyWs6ProductionPlan(plan).ok).toBe(true);
	const opened = await openCausticContinuation({
		...common,
		job: { ...common.job, ws6Allocation: planned.allocation },
		id: ++serial,
		continuationId: 'kept',
		plan,
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
		captureKey: 'capture',
	});
	if (!opened.ok) throw new Error(JSON.stringify(opened.outcome));
	for (const [step, { ranges }] of plan.milestones.entries()) {
		const finalSeal = step === plan.milestones.length - 1;
		const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		if (finalSeal)
			return {
				plan,
				kept: planned.labels.includes('ws6-design-kept'),
				field: outcome.candidate.field,
				flux: outcome.report.variability!.perSource,
			};
	}
	throw new Error('no milestones');
}

describe('a kept design', () => {
	it('serves an edit and its undo, and gives the light of a design of its own', async () => {
		const capacity = createOpticalCapacity();
		const designs = createDesignStore(capacity);
		const { fixture, box, accept } = await boxed();
		const first = await solve(fixture, designs);
		expect(first.kept).toBe(false);
		expect(capacity.stats().used.cpu).toBeGreaterThan(0);

		box.position.x = 0.3;
		await accept();
		const moved = await solve(fixture, designs);
		const fresh = await solve(fixture);
		expect([moved.kept, fresh.kept]).toEqual([true, false]);
		expect(moved.plan.sources).toEqual(first.plan.sources);
		// The moon stands behind the mirror.
		expect(Object.values(fresh.flux).filter(({ flux }) => flux > 0)).toHaveLength(1);
		for (const [id, { flux, standardError }] of Object.entries(fresh.flux)) {
			const now = moved.flux[id]!;
			expect(Math.abs(now.flux - flux)).toBeLessThanOrEqual(4 * Math.hypot(standardError, now.standardError));
		}
		expect(moved.field).not.toEqual(first.field);

		box.position.x = 1.2;
		await accept();
		const undone = await solve(fixture, designs);
		expect(undone.kept).toBe(true);
		// All but the name of the partition, which knows how often the scene changed.
		expect(undone.plan.sources).toEqual(first.plan.sources);
		expect(undone.plan.partitionRefinement!.splitRounds).toEqual(first.plan.partitionRefinement!.splitRounds);
		expect(undone.plan.terminalTargets).toEqual(first.plan.terminalTargets);
		expect(undone.flux).toEqual(first.flux);

		designs.release();
		expect(capacity.stats().used.cpu).toBe(0);
	}, 120_000);

	it('is not used once a light, what throws light or a limit differs', async () => {
		const designs = createDesignStore(createOpticalCapacity());
		const { fixture, accept } = await boxed();
		await solve(fixture, designs);
		const job = jobOf(fixture);
		const { scene } = fixture.world;
		expect(keptDesignFor(designs, scene, job)).not.toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, sources: { ...job.sources, key: 'other' } })).toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, budget: { ...job.budget, cellSizeM: 0.4 } })).toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, budget: { ...job.budget, rootsPerReplicate: 1 } })).toBeNull();
		const duller = job.shading.map(([id, shading]) =>
			[id, shading.metalness === 1 ? { ...shading, f0: [0.5, 0.5, 0.5] as const } : shading] as const);
		expect(keptDesignFor(designs, scene, { ...job, shading: duller as typeof job.shading })).toBeNull();
		fixture.mirror.position.y += 0.1;
		await accept();
		expect(keptDesignFor(designs, scene, jobOf(fixture))).toBeNull();
		fixture.mirror.position.y -= 0.1;
		await accept();
		expect(keptDesignFor(designs, scene, jobOf(fixture))).not.toBeNull();
	}, 120_000);
});
