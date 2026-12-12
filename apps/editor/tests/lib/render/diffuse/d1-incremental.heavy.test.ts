/**
 * Incremental versus full reconstruction with identical seeds on the LF6 room.
 * Every record is a deterministic function of (seed, owner key, index), so a
 * retained update must reproduce a cold engine's exchange, H0 and gather exactly;
 * only B differs, by the warm-started solve's own tolerance.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { cardReceivers } from '../../../e2e/d1-qualification/depth-one';
import { INITIAL, lf6Specimen, type State } from '../../../e2e/d1-qualification/lf6-specimen';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const STEPS: [string, Partial<State>][] = [
	['cold', {}],
	['shutter-open-east', { opening: 'east' }],
	['shutter-sealed', { opening: 'sealed' }],
	['undo-to-west', {}],
	['inserted-blocker', { occluder: 'near' }],
	['moved-blocker', { occluder: 'far' }],
	['repaint-vivid', { occluder: 'far', vivid: true }],
	['source-only-practical', { occluder: 'far', vivid: true, practical: true }],
	['remote-change', { occluder: 'far', vivid: true, practical: true, remote: 1 }],
	['undo-all', {}],
];
const OPTIONS = { rays: 64, maxRays: 256 };

const maxRelative = (a: ArrayLike<number>, b: ArrayLike<number>) => {
	let peak = 0;
	for (let i = 0; i < a.length; i++) peak = Math.max(peak, Math.abs(b[i]!));
	let worst = 0;
	for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i]! - b[i]!));
	return peak > 0 ? worst / peak : worst;
};

it('reproduces full reconstruction after every accepted edit', { timeout: 1_800_000 }, async () => {
	const specimen = lf6Specimen();
	const world = opticalWorld([specimen.root]);
	const receivers = specimen.patches.flatMap(cardReceivers);
	const retained = new DiffuseEngine(OPTIONS);
	const report: Record<string, unknown>[] = [];
	for (const [name, partial] of STEPS) {
		specimen.apply({ ...INITIAL, ...partial });
		await world.install();
		const request = {
			reflectance: world.reflectance(),
			sources: specimen.sources(),
			receivers,
			gatherRays: 256,
		};
		const incremental = (await retained.update(world.scene, {
			...request,
			changes: world.take(),
		})) as DiffuseResult;
		const full = (await new DiffuseEngine(OPTIONS).update(world.scene, {
			...request,
			changes: [],
		})) as DiffuseResult;
		expect(incremental.patches.keys, name).toEqual(full.patches.keys);
		expect(incremental.operator.nonzeros, name).toBe(full.operator.nonzeros);
		expect(incremental.operator.rawMass, name).toBe(full.operator.rawMass);
		expect(maxRelative(incremental.patches.h0, full.patches.h0), name).toBe(0);
		expect(maxRelative(incremental.receivers.sky, full.receivers.sky), name).toBe(0);
		expect(maxRelative(incremental.receivers.direct, full.receivers.direct), name).toBe(0);
		expect(maxRelative(incremental.receivers.bounceOne, full.receivers.bounceOne), name).toBe(0);
		const bError = maxRelative(incremental.patches.b, full.patches.b);
		expect(bError, name).toBeLessThan(5e-3);
		const w = incremental.work;
		const fw = full.work;
		const total = (x: DiffuseResult['work']) =>
			Object.values(x.milliseconds).reduce((a, b) => a + b, 0);
		const row = {
			step: name,
			patches: w.patches,
			patchesRebuilt: w.patchesRebuilt,
			exchangeRays: w.exchange.rays,
			fullExchangeRays: fw.exchange.rays,
			exchangeRecast: w.exchange.recast,
			exchangeRetained: w.exchange.retained,
			shadowRays: w.shadow.rays,
			fullShadowRays: fw.shadow.rays,
			gatherRays: w.gather.rays,
			fullGatherRays: fw.gather.rays,
			operatorRebuilt: w.operatorRebuilt,
			sweeps: incremental.solve.sweeps,
			fullSweeps: full.solve.sweeps,
			bRelativeDifference: bError,
			ms: Math.round(total(w)),
			fullMs: Math.round(total(fw)),
			phases: Object.fromEntries(
				Object.entries(w.milliseconds).map(([k, v]) => [k, Math.round(v)]),
			),
			retainedBytes: w.retainedBytes,
		};
		report.push(row);
		console.log(JSON.stringify(row));
	}
	// Retention pays off only if edits recast a minority of the full ray work.
	const edits = report.slice(1).filter((r) => r.step !== 'undo-all');
	for (const r of edits)
		expect((r.exchangeRays as number) < (r.fullExchangeRays as number), String(r.step)).toBe(true);
	mkdirSync('tests/e2e/d1-qualification/evidence', { recursive: true });
	writeFileSync(
		'tests/e2e/d1-qualification/evidence/incremental.json',
		JSON.stringify(report, null, 1),
	);
});
