/** G4 WS10 · an edit that leaves the lights and what throws light alone keeps the design. */
import { BoxGeometry, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { causticDesignKey, createDesignStore, keptDesignFor, type DesignStore, type KeptDesign } from '$lib/render/g4/kept-design';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';
import { openWs6TerminalTargetsSteps } from '$lib/render/g4/ws6-terminal-checks';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import type { Ws6FieldPilot } from '$lib/render/g4/ws6-field-targets';
import { verifyWs6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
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

type Plan = Awaited<ReturnType<typeof solve>>['plan'];
const goalsOf = ({ terminalTargets }: Plan) =>
	terminalTargets && drainSteps(openWs6TerminalTargetsSteps(terminalTargets));
/** The same cells and the same goals, which nothing from before the edit has a say in. */
function expectSameGoals(a: Plan, b: Plan) {
	expect(a.partitionRefinement?.splitRounds).toEqual(b.partitionRefinement?.splitRounds);
	expect(goalsOf(a)?.objectives).toEqual(goalsOf(b)?.objectives);
}

type Finished = ReturnType<typeof createCausticRelightableStore>;

async function solve(fixture: Fixture, designs?: DesignStore, relightable?: Finished, whenPlanned = () => {}) {
	const epoch = fixture.epoch();
	expect((await fixture.host.run(++serial, epoch, fixture.d1Job())).status).toBe('published');
	const common = {
		scene: fixture.world.scene,
		d1: fixture.host,
		epoch,
		job: jobOf(fixture),
		stopped: () => false,
		observers: { ...(designs ? { designs } : {}), ...(relightable ? { relightable } : {}) },
	};
	const planned = await allocateCausticProductionPlan({ ...common, id: ++serial });
	if (!planned.ok) throw new Error(JSON.stringify(planned));
	const { plan } = planned;
	expect(verifyWs6ProductionPlan(plan).ok).toBe(true);
	whenPlanned();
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
		// Nothing is lit: the plan is all there is.
		if (outcome.status === 'absent') break;
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		if (finalSeal)
			return {
				plan,
				reason: planned.allocation.reason,
				pilot: planned.allocation.fieldPilot,
				told: outcome.report.allocation?.fieldPilot,
				labels: outcome.report.labels,
				kept: planned.labels.includes('ws6-design-kept'),
				field: outcome.candidate.field,
				flux: outcome.report.variability!.perSource,
			};
	}
	const none: Record<string, { flux: number; standardError: number }> = {};
	return { plan, reason: planned.allocation.reason, pilot: undefined, told: undefined, labels: [], kept: planned.labels.includes('ws6-design-kept'), flux: none, field: null };
}

/** Pilots of `first` as the same lights would have given them at these strengths. */
function expectPilot(own: Ws6FieldPilot | undefined, first: Ws6FieldPilot | undefined, gains: Record<string, number>) {
	const by = first!.sources.map(({ sourceId }) => gains[sourceId] ?? 1);
	expect(own!.sources.map(({ sourceId }) => sourceId)).toEqual(first!.sources.map(({ sourceId }) => sourceId));
	first!.sources.forEach(({ rootNoise }, i) => expect(own!.sources[i]!.rootNoise).toBeCloseTo(rootNoise * by[i]! ** 2, 12));
	expect(Math.max(...first!.sources.map(({ rootNoise }) => rootNoise))).toBeGreaterThan(1e-9);
	first!.products.forEach((product, at) =>
		expect(own!.products[at]).toBeCloseTo(product * by[Math.floor(at / by.length)]! * by[at % by.length]!, 12));
}

describe('a kept design', () => {
	it('serves the same World again; an edit keeps only its aims', async () => {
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
		expect([moved.kept, fresh.kept]).toEqual([false, false]);
		expect(moved.plan.sources.map(({ aims }) => aims)).toEqual(first.plan.sources.map(({ aims }) => aims));
		expectSameGoals(moved.plan, fresh.plan);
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

	it('finds the cells and goals of light that an edit uncovers', async () => {
		const designs = createDesignStore(createOpticalCapacity());
		const { fixture, box, accept } = await boxed();
		box.scale.setScalar(4);
		// The floor's own axes: its z points up.
		box.position.set(-0.1, 0, 1.2);
		await accept();
		const covered = await solve(fixture, designs);
		const goals = (plan: Plan) => goalsOf(plan)?.objectives.length ?? 0;
		box.position.set(1.2, 1.2, 0.8);
		await accept();
		const uncovered = await solve(fixture, designs);
		const fresh = await solve(fixture);
		expect(uncovered.kept).toBe(false);
		expect(goals(fresh.plan)).toBeGreaterThan(goals(covered.plan));
		expect(fresh.plan.partitionRefinement!.splitRounds.length).toBeGreaterThan(0);
		expectSameGoals(uncovered.plan, fresh.plan);
	}, 120_000);

	it('is not used once anything in the World, a light, a limit or the randomization differs', async () => {
		const designs = createDesignStore(createOpticalCapacity());
		const { fixture, box, accept } = await boxed();
		await solve(fixture, designs);
		const job = jobOf(fixture);
		const { scene } = fixture.world;
		expect(keptDesignFor(designs, scene, job)).not.toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, sources: { ...job.sources, key: 'other' } })).toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, budget: { ...job.budget, cellSizeM: 0.4 } })).toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, budget: { ...job.budget, rootsPerReplicate: 1 } })).toBeNull();
		// More paths would split further, too.
		expect(keptDesignFor(designs, scene, { ...job, budget: { ...job.budget, rootsPerReplicate: 65_536 } })).toBeNull();
		expect(keptDesignFor(designs, scene, { ...job, designEpochTag: 'run-1' })).toBeNull();
		const duller = job.shading.map(([id, shading]) =>
			[id, shading.metalness === 1 ? { ...shading, f0: [0.5, 0.5, 0.5] as const } : shading] as const);
		expect(keptDesignFor(designs, scene, { ...job, shading: duller as typeof job.shading })).toBeNull();
		fixture.mirror.position.y += 0.1;
		await accept();
		expect(keptDesignFor(designs, scene, jobOf(fixture))).toBeNull();
		fixture.mirror.position.y -= 0.1;
		box.position.x += 0.1;
		await accept();
		expect(keptDesignFor(designs, scene, jobOf(fixture))).toBeNull();
		box.position.x = 1.2;
		await accept();
		expect(keptDesignFor(designs, scene, jobOf(fixture))).not.toBeNull();
	}, 120_000);

	it('knows an object again whose materials were built anew', async () => {
		const { fixture } = await boxed();
		const key = causticDesignKey(fixture.world.scene, jobOf(fixture));
		const { scene } = fixture.world;
		const renamed = {
			occurrences: new Map([...scene.occurrences].map(([path, occurrence]) => [path, {
				...occurrence,
				materials: occurrence.materials.map((m) => m && { ...m, id: `new-${m.id}`, ...(m.drawableId ? { drawableId: `new-${m.drawableId}` } : {}) }),
			}])),
		} as unknown as typeof scene;
		const job = jobOf(fixture);
		const shading = job.shading.map(([id, surface]) => [`new-${id}`, surface] as const);
		expect(causticDesignKey(renamed, { ...job, shading } as typeof job)).toBe(key);
		// The mirror is found by its shading, so a duller one has another key.
		expect(causticDesignKey(renamed, job)).not.toBe(key);
	}, 60_000);

	it('serves other strengths of its lights, asking for as much of each as they give', async () => {
		const capacity = createOpticalCapacity();
		const designs = createDesignStore(capacity);
		const finished = createCausticRelightableStore(capacity);
		const { fixture, box, accept } = await boxed();
		const first = await solve(fixture, designs, finished);
		const held = capacity.stats().used.cpu;
		const sun = fixture.sources.lights.find((light) => light.key === 'sun') as unknown as { irradiance: number[] };
		sun.irradiance = sun.irradiance.map((value) => value * 2);
		(fixture.sources as { key: string }).key = 'brighter';
		const brighter = await solve(fixture, designs, finished);
		expect(brighter.reason).toBe('relight-reused');
		expect(brighter.plan.milestones).toHaveLength(1);
		expect(capacity.stats().used.cpu).toBeLessThan(held * 1.5);

		box.position.x = 0.3;
		await accept();
		const moved = await solve(fixture, designs, finished);
		box.position.x = 1.2;
		await accept();
		// Without its finished light, the design still serves these lights, each goal by its strength.
		const undone = await solve(fixture, designs);
		expect(undone.kept).toBe(true);
		// Its pilots are of these strengths too: later gains count from the light that is traced now.
		expectPilot(undone.pilot, first.pilot, { sun: 2 });
		expect(undone.told).toEqual(undone.pilot);
		const scales = (plan: Plan) => {
			const targets = goalsOf(plan)!;
			const at = targets.sourceIds.indexOf('sun');
			return new Map(targets.objectives.map((o) => [`${o.objectiveId}:${o.kind}:${o.channel}`, o.scaleBySource[at]]));
		};
		const [before, after] = [scales(first.plan), scales(undone.plan)];
		const shared = [...after].filter(([id]) => (before.get(id) ?? 0) > 0);
		expect(shared.length).toBeGreaterThan(0);
		for (const [id, scale] of shared) expect(scale! / before.get(id)!).toBeCloseTo(2, 9);
		box.position.x = 0.3;
		await accept();
		expect(moved.kept).toBe(false);
		expect(moved.labels).not.toContain('relight-reused');
		const fresh = await solve(fixture);
		for (const [id, { flux, standardError }] of Object.entries(fresh.flux)) {
			const now = moved.flux[id]!;
			expect(Math.abs(now.flux - flux)).toBeLessThanOrEqual(4 * Math.hypot(standardError, now.standardError));
		}
		finished.releaseAll();
		designs.release();
	}, 120_000);

	it('has its paths traced again when its light is evicted after the plan', async () => {
		const capacity = createOpticalCapacity();
		const finished = createCausticRelightableStore(capacity);
		const { fixture } = await boxed();
		const first = await solve(fixture, undefined, finished);
		expect(first.plan.sources.every(({ aims }) => aims)).toBe(true);
		for (const light of fixture.sources.lights as unknown as { irradiance: number[] }[]) light.irradiance = light.irradiance.map((value) => value * 2);
		(fixture.sources as { key: string }).key = 'brighter';
		const again = await solve(fixture, undefined, finished, () => finished.releaseAll());
		expect(again.reason).toBe('relight-reused');
		expect(again.labels).not.toContain('relight-reused');
		const both = Object.fromEntries(first.pilot!.sources.map(({ sourceId }) => [sourceId, 2]));
		expectPilot(again.told, first.pilot, both);
		// The light that was traced anew is kept with them, and the next gain is weighed from there.
		for (const light of fixture.sources.lights as unknown as { irradiance: number[] }[]) light.irradiance = light.irradiance.map((value) => value * 0.75);
		(fixture.sources as { key: string }).key = 'dimmer';
		const third = await solve(fixture, undefined, finished);
		expect(third.reason).toBe('relight-reused');
		expect(third.labels).toContain('relight-reused');
		expectPilot(third.pilot, first.pilot, Object.fromEntries(Object.keys(both).map((id) => [id, 1.5])));
		expectPilot(third.told, first.pilot, Object.fromEntries(Object.keys(both).map((id) => [id, 1.5])));
		expect(again.plan.sources.map(({ aims }) => aims)).toEqual(first.plan.sources.map(({ aims }) => aims));
		// The same paths, so twice the light to the last digits, not another estimate of it.
		for (const [id, { flux, standardError }] of Object.entries(first.flux)) {
			expect(Math.abs(again.flux[id]!.flux - 2 * flux)).toBeLessThanOrEqual(1e-9 * flux);
			expect(Math.abs(again.flux[id]!.standardError - 2 * standardError)).toBeLessThanOrEqual(1e-9 * standardError + 1e-15);
		}
		finished.releaseAll();
	}, 120_000);

	it('stays beside the one before it, and forgets strengths before designs', () => {
		const capacity = createOpticalCapacity();
		const designs = createDesignStore(capacity);
		const design = (key: string) => ({ key, plan: { planKey: key, sources: [] }, allocation: {}, cellIds: ['a'] }) as unknown as KeptDesign;
		designs.keep(design('morning'));
		designs.keep(design('noon'));
		expect(designs.find('morning')?.key).toBe('morning');
		// Noon was used longest ago.
		designs.keep(design('evening'));
		expect(designs.find('noon')).toBeNull();
		expect(designs.find('morning')?.gains).toBeUndefined();

		designs.scaled('morning', 'half', { lamp: 0.5 });
		designs.scaled('half', 'quarter', { lamp: 0.5, sun: 2 });
		designs.scaled('unknown', 'lost', { lamp: 0.5 });
		expect(designs.find('quarter')).toMatchObject({ key: 'quarter', gains: { lamp: 0.25, sun: 2 }, cellIds: ['a'] });
		expect(designs.find('lost')).toBeNull();
		for (let i = 0; i < 20; i++) designs.scaled('morning', `drag-${i}`, { lamp: i });
		expect(designs.find('half')).toBeNull();
		expect([designs.find('drag-19')?.gains, designs.find('morning')?.gains]).toEqual([{ lamp: 19 }, undefined]);

		designs.release();
		expect(capacity.stats().used.cpu).toBe(0);
		expect(designs.find('morning')).toBeNull();
	});
});
