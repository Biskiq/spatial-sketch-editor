/**
 * G4 · CP3C.2 accuracy targets that were kept are held against their seal before they are used again.
 *
 * A kept design and finished light both carry sealed targets, and both are opened, scaled and sealed
 * anew. Bytes that changed in between used to come out under a digest that vouched for them.
 *
 * What a session has checked it owns: whoever handed the targets in can change its own bytes at any
 * later time, and nothing that is published moves.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { produceCaustic, type CausticReport } from '$lib/render/g4/caustic-producer';
import { createDesignStore, type DesignStore } from '$lib/render/g4/kept-design';
import { createCausticRelightableStore } from '$lib/render/g4/relightable-store';
import { verifyWs6PlanForm, verifyWs6ProductionPlan, type Ws6ProductionPlan } from '$lib/render/g4/ws6-allocation';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import type { Ws6SealedTerminalTargets } from '$lib/render/g4/ws6-terminal-checks';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { mirrorScene } from './stage-6a-fixtures';

const BUDGET = { replicates: 8, rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true } as const;
type Light = ReturnType<typeof createCausticRelightableStore>;

async function setup(stores: { designs?: DesignStore; relightable?: Light }) {
	const fixture = await mirrorScene();
	const epoch = fixture.epoch();
	let id = 1;
	const jobAt = async (gain: number) => {
		const sources = {
			...fixture.sources,
			key: `sun:gain=${gain}`,
			lights: fixture.sources.lights.map((light) =>
				light.kind === 'distant'
					? { ...light, irradiance: light.irradiance.map((value) => value * gain) as [number, number, number] }
					: light,
			),
		};
		expect((await fixture.host.run(id++, epoch, { ...fixture.d1Job(), sources })).status).toBe('published');
		return { ...fixture.causticJob(BUDGET), sources };
	};
	const allocate = async (gain = 1) => {
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job: await jobAt(gain), stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, observers: stores, id: id++ });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 1000));
		return { common, planned };
	};
	return {
		allocate,
		/**
		 * A whole solve, which leaves its design and its light in the stores. `opening` is told while the
		 * plan is looked over, and `admitted` once it was taken in, before the first step.
		 */
		async solve({ opening, admitted, beforeLast }: Partial<Record<'opening' | 'admitted' | 'beforeLast', (plan: Ws6ProductionPlan) => unknown>> = {}) {
			const { common, planned } = await allocate();
			const pending = openCausticContinuation({
				...common,
				observers: stores,
				job: { ...common.job, ws6Allocation: planned.allocation },
				id: id++,
				continuationId: 'kept-targets',
				plan: planned.plan,
				physicalKey: 'physical',
				realizationKey: 'realization',
				epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
				captureKey: 'capture',
			});
			await opening?.(planned.plan);
			const opened = await pending;
			if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 1000));
			admitted?.(planned.plan);
			let report: CausticReport | null = null;
			for (const [step, { ranges }] of planned.plan.milestones.entries()) {
				const finalSeal = step === planned.plan.milestones.length - 1;
				if (finalSeal) beforeLast?.(planned.plan);
				const outcome = await opened.continuation.runStep({ step, ranges, finalSeal });
				if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 1000));
				report = outcome.report;
			}
			return { plan: planned.plan, report: report! };
		},
		async direct(gain: number) {
			const outcome = await produceCaustic(fixture.world.scene, fixture.host, id++, epoch, await jobAt(gain), () => false, stores);
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 1000));
			return outcome.report;
		},
	};
}

/** Loosens the first goal where it is kept, and leaves its seal as it was. */
function corrupt(sealed: Ws6SealedTerminalTargets) {
	const rows = new Float64Array(sealed.bytes.buffer, sealed.bytes.byteOffset, sealed.ends[0]! / 8);
	expect(rows[3]).toBeLessThan(0.5);
	rows[3] = 0.789;
}

/** The targets that a store of designs was given. */
function watchedDesigns() {
	const designs = createDesignStore(createOpticalCapacity());
	const kept: Ws6SealedTerminalTargets[] = [];
	return {
		kept,
		designs: {
			...designs,
			keep(design) {
				if (design.plan.terminalTargets) kept.push(design.plan.terminalTargets);
				designs.keep(design);
			},
		} as DesignStore,
	};
}

/** What a solve proves of its accuracy. */
const evidenceOf = ({ terminal, accuracy, baselineInventory, reconciliation, variability }: CausticReport) =>
	structuredClone({ terminal, accuracy, baselineInventory, reconciliation, variability });

describe('kept accuracy targets', () => {
	let light: Light | null = null;
	afterEach(() => {
		light?.releaseAll();
		light = null;
	});

	it('of a design are refused once their bytes changed, and the World is designed again', async () => {
		const { designs, kept } = watchedDesigns();
		const { solve, allocate } = await setup({ designs });
		const { plan } = await solve();
		const digest = plan.terminalTargets!.digest;
		const again = (await allocate()).planned;
		expect(again.labels).toContain('ws6-design-kept');
		expect(again.plan.terminalTargets!.digest).toBe(digest);

		// The store has bytes of its own, and nothing that was handed out is planned from again.
		expect(kept.at(-1)).not.toBe(plan.terminalTargets);
		const handed = (await allocate(1.25)).planned.plan;
		const sound = handed.terminalTargets!.digest;
		corrupt(handed.terminalTargets!);
		expect(verifyWs6ProductionPlan(handed).issues).toEqual(['terminal-targets-seal-broken']);
		const after = (await allocate(1.25)).planned.plan;
		expect(after.terminalTargets!.digest).toBe(sound);
		expect(after.planKey).toBe(handed.planKey);
		expect(verifyWs6ProductionPlan(after).issues).toEqual([]);
		corrupt(kept.at(-1)!);
		corrupt(plan.terminalTargets!);
		expect(verifyWs6PlanForm(plan).ok).toBe(true);
		expect(verifyWs6ProductionPlan(plan).issues).toEqual(['terminal-targets-seal-broken']);
		const anew = (await allocate()).planned;
		expect(anew.labels).not.toContain('ws6-design-kept');
		expect(anew.labels).toContain('ws6-design-broken');
		// What the pilots say now is what they said then.
		expect(anew.plan.terminalTargets!.digest).toBe(digest);
		expect(verifyWs6ProductionPlan(anew.plan).issues).toEqual([]);
		// The broken one is gone, so that the next solve keeps its own.
		await solve();
		expect((await allocate()).planned.labels).toContain('ws6-design-kept');
	}, 60_000);

	it('of finished light are refused once their bytes changed, by a plan and by a direct relight', async () => {
		light = createCausticRelightableStore(createOpticalCapacity());
		const acquire = light.acquire.bind(light);
		let held: Ws6SealedTerminalTargets | null = null;
		const watched = Object.assign(Object.create(light) as Light, {
			acquire(...asked: Parameters<Light['acquire']>) {
				const found = acquire(...asked);
				if (found.hit) held = found.entry.ws6Design?.terminalTargets ?? null;
				return found;
			},
		});
		const { solve, allocate, direct } = await setup({ relightable: watched });
		const { plan } = await solve();
		const sound = (await allocate(1.5)).planned;
		expect(sound.allocation.reason).toBe('relight-reused');
		expect((await direct(1.5)).lifecycle.relight.mode).toBe('recombined');

		// Bytes of the plan that was handed in are not those that the light keeps.
		corrupt(plan.terminalTargets!);
		expect((await allocate(1.5)).planned.allocation.reason).toBe('relight-reused');
		corrupt(held!);
		const planned = (await allocate(1.5)).planned;
		expect(planned.allocation.reason).not.toBe('relight-reused');
		expect(planned.labels).toContain('relight-replay-retained-targets-broken');
		expect(verifyWs6ProductionPlan(planned.plan).ok).toBe(true);
		const report = await direct(1.5);
		expect(report.lifecycle.relight).toMatchObject({ mode: 'traced', missReason: 'retained-targets-broken' });
		expect(report.roots).toBeGreaterThan(0);
	}, 60_000);

	it('that a session took in are its own: later changes by others reach nothing that it publishes', async () => {
		const sound = evidenceOf((await (await setup({})).solve()).report);
		expect(sound.terminal!.groups.some(({ missed }) => missed > 0)).toBe(true);
		const spoil = ({ terminalTargets }: Ws6ProductionPlan) => {
			corrupt(terminalTargets!);
			terminalTargets!.ends.fill(0);
		};
		for (const when of ['admitted', 'beforeLast'] as const) {
			const { designs, kept } = watchedDesigns();
			const { solve } = await setup({ designs });
			const { plan, report } = await solve({
				[when]: (own: Ws6ProductionPlan) => {
					spoil(own);
					for (const other of kept) corrupt(other);
				},
			});
			expect(verifyWs6ProductionPlan(plan).ok).toBe(false);
			expect(evidenceOf(report)).toEqual(sound);
		}
	}, 60_000);

	it('that change while they are looked over are refused, or were taken in before', async () => {
		const sound = evidenceOf((await (await setup({})).solve()).report);
		for (const turns of [0, 2, 8]) {
			const { solve } = await setup({});
			await solve({
				async opening({ terminalTargets }) {
					for (let i = 0; i < turns; i++) await new Promise((resolve) => setTimeout(resolve));
					corrupt(terminalTargets!);
				},
			}).then(
				({ report }) => expect(evidenceOf(report)).toEqual(sound),
				(error: Error) => expect(error.message).toContain('terminal-targets-seal-broken'),
			);
		}
	}, 60_000);
});
