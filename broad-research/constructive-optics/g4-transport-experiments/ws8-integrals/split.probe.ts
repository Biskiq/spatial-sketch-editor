// Replay two unmodified kernel versions over a single, current validated plan.
// Do this while bindings are live. Only producer-owned roots get committed.
import { it, vi } from 'vitest';
import { buildReal } from 'lab-fixture';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import * as prev from 'previous-walk';
const hook = vi.hoisted(() => ({ probe: null }));
vi.mock('$lib/render/g4/forward-transport', async (orig) => {
	const current = await orig();
	return {
		...current,
		traceForwardRoot(...args) {
			const r = current.traceForwardRoot(...args);
			if (
				hook.probe &&
				r.rawHistory.sourceId === 'sun' &&
				!/pilot|design|valid/i.test(r.rawHistory.measurementEpoch)
			) {
				const call = hook.probe;
				hook.probe = null;
				call(current, args[0]);
			}
			return r;
		},
	};
});
it('warm same-plan split timing', async () => {
	const fx = await buildReal(),
		epoch = fx.epoch();
	fx.sources.lights = fx.sources.lights.filter((v) => v.kind === 'distant');
	fx.sources.sky = null;
	fx.sources.skyIrradiance = [0, 0, 0];
	fx.sources.key = 'real-sun';
	await fx.host.run(1, epoch, fx.d1Job(), () => false);
	const n = 1024;
	hook.probe = (current, ctx) => {
		const kernels = [prev, current];
		const runs = kernels.map((f) =>
			Array.from({ length: 8 }, (_, j) => {
				const bind = f.validateForwardProducerBinding(ctx, 'r' + j, 0, n);
				if (!bind.ok) throw Error(bind.reason);
				return bind;
			}),
		);
		function one(which) {
			const f = kernels[which];
			let nodes = 0,
				split = 0,
				lost = 0;
			const t = performance.now();
			for (let j = 0; j < 8; j++)
				for (let i = 0; i < n; i++) {
					const r = f.traceForwardRoot(ctx, 'r' + j, i, runs[which][j]);
					nodes += r.rawHistory.descendants.length;
					if (r.rawHistory.descendants.some((e) => e.expectedChildCount > 1)) split++;
					if (!r.closedRoot) lost++;
				}
			return { ms: performance.now() - t, nodes, split, lost };
		}
		const paired = [];
		for (let j = 0; j < 10; j++) {
			const v = [];
			for (const a of j % 2 ? [1, 0] : [0, 1]) v[a] = one(a);
			paired.push(v);
		}
		console.log('split', JSON.stringify({ n: n * 8, paired }));
	};
	const out = await produceCaustic(
		fx.scene,
		fx.host,
		2,
		epoch,
		{
			sources: fx.sources,
			shading: fx.shading,
			reflectance: fx.reflectance,
			revision: fx.revision,
			options: fx.d1Job().options,
			budget: {
				replicates: 8,
				rootsPerReplicate: n,
				cellSizeM: 0.125,
				maxLeaves: 262144,
				cpuBytes: 4096 * 2 ** 20,
			},
			spectral: 'spectral-first',
		},
		() => false,
		{},
	);
	if (hook.probe || !out.candidate) throw Error(out.reason + ' ' + out.detail);
});
