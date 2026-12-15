import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { Receiver, Rgb } from '$lib/render/diffuse/types';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import { coupledPairWorld, type BayWorldOptions } from './fixtures';
import {
	baseOptions,
	bayMean,
	bayMeanDifference,
	bayPaths,
	cavityPaths,
	coupledPairErrorComparison,
	install,
	installCavity,
	relativeCavityMeanDifference,
	relativePatchDifference,
	relativeReceiverDifference,
	run,
	runInstalled,
	positions4,
} from './harness';

const receiptReceivers: Receiver[] = [
	{ position: [1.65, 0.01, 3.1], normal: [0, 1, 0] },
	{ position: [3.3, 1.2, 1.5], normal: [-1, 0, 0] },
];

type Witness = {
	name: string;
	spec: BayWorldOptions;
	promoted: number;
	groups?: number;
	excludedReason?: string;
};

const witnesses: Witness[] = [
	{ name: 'basic', spec: { bays: positions4.map((position) => ({ position })) }, promoted: 4 },
	{
		name: 'colours',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				color: [[0.8, 0.2, 0.1], [0.1, 0.8, 0.2], [0.2, 0.1, 0.8], [0.7, 0.7, 0.2]][i] as Rgb,
			})),
		},
		promoted: 4,
	},
	{
		name: 'rotation',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				rotationY: [0, 0.4, -0.7, 1.1][i]!,
			})),
		},
		promoted: 4,
	},
	{
		name: 'shelf',
		spec: {
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		},
		promoted: 3,
		excludedReason: 'cage-intersected',
	},
	{
		name: 'shaft',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraBoxes: [
				{ id: 'shaft', center: [0.76, 1.4, 1.18], size: [0.06, 1.8, 0.06], color: 0.25 },
			],
		},
		promoted: 3,
		excludedReason: 'cage-intersected',
	},
	{
		name: 'source',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraLights: [{ position: [1.1, 1.61, 1.1], intensity: [40, 40, 40] }],
		},
		promoted: 3,
		excludedReason: 'internal-source',
	},
	{
		name: 'modified',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				...(i === 0 ? { size: [0.7, 0.4, 0.3] as [number, number, number] } : {}),
			})),
		},
		promoted: 4,
		groups: 2,
	},
	{
		name: 'wall',
		spec: {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		},
		promoted: 4,
	},
];

function assemblyOf(result: DiffuseResult) {
	const stats = result.work.assembly;
	expect(stats?.arm).toBe('shared');
	return stats!;
}

function expectPhysicalCertificate(result: DiffuseResult) {
	const cert = result.work.assembly?.certificate;
	expect(cert).not.toBeNull();
	expect(cert!.kind).toBe('d1-physical');
	expect(cert!.status).toBe(result.status);
	expect(cert!.residual).toBe(result.solve.residual);
	expect(cert!.bound).toBe(result.solve.bound);
	expect(cert!.contraction).toBe(result.solve.q);
	expect(Number.isFinite(cert!.residual)).toBe(true);
	expect(Number.isFinite(cert!.bound)).toBe(true);
	expect(cert!.residual).toBeGreaterThanOrEqual(0);
	expect(cert!.bound).toBeGreaterThanOrEqual(0);
}

function energy(result: DiffuseResult): number {
	let total = 0;
	for (let i = 0; i < result.patches.area.length; i++)
		for (let c = 0; c < 3; c++) total += result.patches.area[i]! * result.patches.b[i * 3 + c]!;
	return total;
}

describe('D4 shared prototype-row engine witnesses', () => {
	for (const witness of witnesses) {
		it(`keeps physical accuracy and global closure for ${witness.name}`, async () => {
			const shared = await run(witness.spec, baseOptions({ assemblies: 'shared' }));
			const off = await run(witness.spec, baseOptions({ assemblies: 'off' }));
			const b = assemblyOf(shared.result);
			expect(b.accepted).toBe(true);
			expect(b.fallbackReason).toBeNull();
			expect(b.groups).toBe(witness.groups ?? 1);
			expect(b.promoted).toBe(witness.promoted);
			expect(b.tableMisses).toBe(witness.groups ?? 1);
			expect(b.tableHits).toBe(0);
			expect(b.cacheBytes).toBe(shared.result.work.memory!.assembly);
			expect(b.cacheBytes).toBeGreaterThan(0);
			expect(b.cachePeakBytes).toBeGreaterThanOrEqual(b.cacheBytes);
			expect(b.cacheBudgetBytes).toBe(8 * 1024 * 1024);
			expect(b.prototypeRays).toBeGreaterThan(0);
			expect(b.reusedFraction).toBeGreaterThanOrEqual(0);
			expectPhysicalCertificate(shared.result);
			expect(off.result.work.assembly).toBeNull();
			expect(shared.result.labels).not.toContain('assembly-fallback');
			expect(shared.result.labels).not.toContain('assembly-boundary');
			const diff = bayMeanDifference(shared.result, off.result, shared.world);
			expect(diff).toBeLessThan(0.18);
			const paths = bayPaths(shared.world);
			for (const path of paths) {
				const mean = bayMean(shared.result, path);
				expect(mean.every((v) => Number.isFinite(v))).toBe(true);
				expect(mean.some((v) => v > 0)).toBe(true);
			}
			if (witness.excludedReason) {
				expect(shared.result.quality).not.toBe('invalid');
			}
			if (witness.name === 'basic') {
				expect(b.localPatchesUnique).toBe(6);
				expect(b.cacheEvictedLiveBytes).toBe(0);
				expect(b.cacheLiveBytes).toBe(0);
				// Tested convex boxes have no internal exchange to share; this negative
				// control does not rule out concave single-member reuse.
				expect(b.skippedInternal).toBe(0);
				expect(b.reusedFraction).toBe(0);
			}
			if (witness.name === 'modified') {
				expect(b.localPatchesUnique).toBe(12);
			}
		}, 120000);
	}

	it('gives each promoted occurrence distinct incident illumination', async () => {
		const { result, world } = await run(
			{ bays: positions4.map((position) => ({ position })) },
			baseOptions({ assemblies: 'shared' }),
		);
		expectPhysicalCertificate(result);
		const means = bayPaths(world).map((path) => bayMean(result, path));
		for (const mean of means) expect(mean.every((v) => v > 0)).toBe(true);
		const reds = means.map((m) => m[0]);
		expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(0.005);
		expect(new Set(means.map((m) => m[0].toFixed(5))).size).toBeGreaterThan(1);
	}, 120000);

	it('preserves exterior receiver bounce and distinct red-wall return', async () => {
		const spec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		};
		const shared = await run(spec, baseOptions({ assemblies: 'shared' }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		const off = await run(spec, baseOptions({ assemblies: 'off' }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		expectPhysicalCertificate(shared.result);
		expect(assemblyOf(shared.result).accepted).toBe(true);
		const diff = relativeReceiverDifference(shared.result, off.result, receiptReceivers.length);
		expect(diff).toBeLessThan(0.15);
		for (let i = 0; i < receiptReceivers.length * 3; i++) {
			expect(shared.result.receivers.direct[i]!).toBeCloseTo(off.result.receivers.direct[i]!, 9);
			const total =
				shared.result.receivers.direct[i]! +
				shared.result.receivers.sky[i]! +
				shared.result.receivers.bounceOne[i]! +
				shared.result.receivers.remaining[i]!;
			expect(total).toBeGreaterThan(0);
		}
		let redRemaining = 0;
		for (let r = 0; r < receiptReceivers.length; r++) redRemaining += shared.result.receivers.remaining[r * 3]!;
		expect(redRemaining).toBeGreaterThan(0);
	}, 180000);
});

describe('D4 shared warm recovery, memory and geometry behaviour', () => {
	it('reuses rows, prototype tables and the operator across override, Undo and plateau', async () => {
		const { world } = await installCavity({ count: 16 });
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'shared' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		});
		const cold = (await engine.update(world.scene, request())) as DiffuseResult;
		const b0 = assemblyOf(cold);
		expect(b0.tableMisses).toBe(1);
		expect(b0.tableHits).toBe(0);
		expect(b0.prototypeRays).toBe(1280);
		expect(b0.externalQueries).toBeGreaterThan(0);
		expect(b0.skippedInternal).toBeGreaterThan(b0.externalQueries);
		expect(b0.reusedFraction).toBeGreaterThan(0.7);
		expect(b0.cacheBytes).toBeGreaterThan(0);
		expect(b0.cacheBytes).toBe(cold.work.memory!.assembly);
		expect(b0.cachePeakBytes).toBeGreaterThanOrEqual(b0.cacheBytes);
		expect(b0.cachePeakBytes).toBeLessThanOrEqual(b0.cacheBudgetBytes);
		expect(b0.cacheLiveBytes).toBe(0);
		expect(b0.cacheEvictedLiveBytes).toBe(0);
		expectPhysicalCertificate(cold);

		const original = world.assemblies[0]!.material.color.clone();
		world.assemblies[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await world.install();
		const overridden = (await engine.update(world.scene, request())) as DiffuseResult;
		const b1 = assemblyOf(overridden);
		expect(b1.tableHits).toBe(1);
		expect(b1.tableMisses).toBe(0);
		expect(b1.prototypeRays).toBe(0);
		expect(b1.externalQueries).toBe(0);
		expect(b1.skippedInternal).toBe(0);
		expect(overridden.work.exchange.rays).toBe(0);
		expect(overridden.work.exchange.recast).toBe(0);
		expect(overridden.work.operatorRebuilt).toBe(false);
		expect(overridden.work.patchesRebuilt).toBe(0);
		expect(b1.cacheBytes).toBe(b0.cacheBytes);
		expect(overridden.work.memory!.assembly).toBe(b0.cacheBytes);
		expect(relativePatchDifference(overridden, cold)).toBeGreaterThan(0.05);
		expect(overridden.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(overridden);

		world.assemblies[0]!.material.color.copy(original);
		await world.install();
		const undone = (await engine.update(world.scene, request())) as DiffuseResult;
		const b2 = assemblyOf(undone);
		expect(b2.tableHits).toBe(1);
		expect(b2.tableMisses).toBe(0);
		expect(b2.prototypeRays).toBe(0);
		expect(b2.externalQueries).toBe(0);
		expect(undone.work.exchange.rays).toBe(0);
		expect(undone.work.exchange.recast).toBe(0);
		expect(undone.work.operatorRebuilt).toBe(false);
		expect(relativePatchDifference(undone, cold)).toBeLessThan(1e-4);
		expect(undone.work.memory!.assembly).toBe(b0.cacheBytes);

		const repeat = (await engine.update(world.scene, {
			...request(),
			changes: [],
		})) as DiffuseResult;
		const b3 = assemblyOf(repeat);
		expect(b3.tableHits).toBe(1);
		expect(b3.prototypeRays).toBe(0);
		expect(b3.externalQueries).toBe(0);
		expect(repeat.work.exchange.rays).toBe(0);
		expect(repeat.work.operatorRebuilt).toBe(false);
		expect(relativePatchDifference(repeat, undone)).toBe(0);
		expect(repeat.work.memory!.assembly).toBe(undone.work.memory!.assembly);
		expect(repeat.work.retainedBytes).toBe(undone.work.retainedBytes);
		expectPhysicalCertificate(repeat);
	}, 180000);

	it('falls back within the byte budget, keeps D1 output, and repairs on a later run', async () => {
		const { world } = await installCavity({ count: 16 });
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		});
		const echoed = await new DiffuseEngine(
			baseOptions({ assemblies: 'shared', assemblyMemoryBytes: 0 }),
		).update(world.scene, request());
		const failed = echoed as DiffuseResult;
		const fb = failed.work.assembly!;
		expect(fb.arm).toBe('shared');
		expect(fb.accepted).toBe(false);
		expect(fb.fallbackReason).toBe('assembly-memory-budget');
		expect(fb.cacheBytes).toBe(0);
		expect(fb.cacheBudgetBytes).toBe(0);
		expect(fb.certificate).toBeNull();
		expect(failed.labels).toContain('assembly-fallback');
		expect(failed.labels).not.toContain('assembly-boundary');
		expect(failed.patches.b.every(Number.isFinite)).toBe(true);
		expect(failed.status).toBe('converged');
		expect(failed.quality).toBe('provisional');

		const repaired = (await new DiffuseEngine(
			baseOptions({ assemblies: 'shared' }),
		).update(world.scene, {
			...request(),
			changes: [],
		})) as DiffuseResult;
		const repair = assemblyOf(repaired);
		expect(repair.accepted).toBe(true);
		expect(repair.fallbackReason).toBeNull();
		expect(repaired.labels).not.toContain('assembly-fallback');
		expect(repair.cacheBytes).toBeGreaterThan(0);
		expect(repaired.work.exchange.rays).toBeLessThan(failed.work.exchange.rays);
		expectPhysicalCertificate(repaired);
		expect(relativePatchDifference(repaired, failed)).toBeLessThan(0.03);
	}, 180000);

	it('admits two distinct assembly tables only when both reserves fit the byte budget', async () => {
		const { world } = await installCavity({ count: 4 });
		const panel = world.assemblies[0]!.panels[0]!.mesh;
		panel.geometry = (panel.geometry as import('three').PlaneGeometry).clone();
		panel.geometry.scale(1.1, 1.1, 1);
		panel.geometry.computeVertexNormals();
		await world.install();
		const accepted = await runInstalled(
			world,
			baseOptions({ assemblies: 'shared', assemblyMemoryBytes: 240_000 }),
		);
		const a = assemblyOf(accepted);
		expect(a.accepted).toBe(true);
		expect(a.groups).toBe(2);
		expect(a.tableMisses).toBe(2);
		expect(a.tableHits).toBe(0);
		expect(a.cacheBytes).toBeGreaterThan(60_000);
		expect(a.cacheBytes).toBeLessThanOrEqual(240_000);
		expect(a.cachePeakBytes).toBeLessThanOrEqual(240_000);
		expect(a.cacheBudgetBytes).toBe(240_000);
		expect(accepted.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(accepted);

		const refused = await runInstalled(
			world,
			baseOptions({ assemblies: 'shared', assemblyMemoryBytes: 100_000 }),
		);
		const r = assemblyOf(refused);
		expect(r.accepted).toBe(false);
		expect(r.fallbackReason).toBe('assembly-memory-budget');
		expect(r.cacheBytes).toBe(0);
		expect(refused.labels).toContain('assembly-fallback');
		expect(refused.patches.b.every(Number.isFinite)).toBe(true);
		expect(refused.status).toBe('converged');
	}, 180000);

	it('moves one cavity rigidly: no geometry upload, prototype table hit, recast rows only', async () => {
		const { world, installWork: baseInstall } = await installCavity({ count: 16 });
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'shared' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		});
		const cold = (await engine.update(world.scene, request())) as DiffuseResult;
		const b0 = assemblyOf(cold);
		expect(b0.tableMisses).toBe(1);
		world.assemblies[0]!.group.position.x += 0.1;
		const movedInstall = await world.install();
		expect(movedInstall.work.blasBuilds).toBe(0);
		expect(movedInstall.work.meshInstalls).toBe(0);
		expect(movedInstall.work.meshUploadBytes).toBe(0);
		expect(movedInstall.work.geometryBytes).toBe(baseInstall.geometryBytes);
		const moved = (await engine.update(world.scene, request())) as DiffuseResult;
		const b1 = assemblyOf(moved);
		expect(b1.accepted).toBe(true);
		expect(b1.tableHits).toBe(1);
		expect(b1.tableMisses).toBe(0);
		expect(b1.prototypeRays).toBe(0);
		expect(b1.externalQueries).toBeGreaterThan(0);
		expect(moved.work.exchange.recast).toBeGreaterThan(0);
		expect(moved.labels).not.toContain('assembly-fallback');
		expect(moved.work.memory!.assembly).toBe(b0.cacheBytes);
		expect(b1.cacheBytes).toBe(b0.cacheBytes);
		expect(relativePatchDifference(moved, cold)).toBeGreaterThan(0.001);
		expectPhysicalCertificate(moved);
		const off = await runInstalled(world, baseOptions({ assemblies: 'off' }), {
			changes: [],
		});
		expect(relativePatchDifference(moved, off)).toBeLessThan(0.1);
		expect(relativeCavityMeanDifference(moved, off, world)).toBeLessThan(0.1);
	}, 180000);

	it('refines a highly reflective mutually coupled configuration toward the off baseline', async () => {
		const colors = Array.from({ length: 16 }, () => 0.92);
		const spec64 = { count: 16, roomColor: 0.85, colors };
		const off64 = await runInstalled(
			(await installCavity(spec64)).world,
			baseOptions({ assemblies: 'off' }),
		);
		const shared64 = await runInstalled(
			(await installCavity(spec64)).world,
			baseOptions({ assemblies: 'shared' }),
		);
		const off128 = await runInstalled(
			(await installCavity(spec64)).world,
			baseOptions({ assemblies: 'off', rays: 128, maxRays: 128 }),
		);
		const shared128 = await runInstalled(
			(await installCavity(spec64)).world,
			baseOptions({ assemblies: 'shared', rays: 128, maxRays: 128 }),
		);
		for (const result of [off64, shared64, off128, shared128]) {
			expect(result.status).toBe('converged');
			expect(Number.isFinite(result.solve.q)).toBe(true);
			expect(result.solve.q).toBeLessThan(1);
			expect(Number.isFinite(result.solve.bound)).toBe(true);
			expect(result.solve.bound).toBeGreaterThanOrEqual(result.solve.residual);
			expect(energy(result)).toBeGreaterThan(0);
			expect(result.operator.rawMass).toBeGreaterThan(0);
			expect(Number.isFinite(result.operator.projectionMass)).toBe(true);
			expect(result.operator.projectionMass).toBeGreaterThanOrEqual(0);
		}
		expectPhysicalCertificate(shared64);
		expectPhysicalCertificate(shared128);
		expect(shared64.labels).not.toContain('assembly-fallback');
		expect(shared128.labels).not.toContain('assembly-fallback');
		const diff64 = relativeCavityMeanDifference(shared64, off64, (await installCavity(spec64)).world);
		const diff128 = relativeCavityMeanDifference(shared128, off128, (await installCavity(spec64)).world);
		expect(diff64).toBeLessThan(0.1);
		expect(diff128).toBeLessThan(0.06);
		expect(diff128).toBeLessThan(diff64);
	}, 240000);
});

describe('D4 adoption defaults and fallback boundaries', () => {
	it('keeps production on the off default and promotes only by explicit mode/count', async () => {
		expect(DEFAULT_OPTIONS.assemblies).toBe('off');
		expect(DEFAULT_OPTIONS.assemblyMinInstances).toBe(16);
		expect('assemblies' in PRODUCTION_DIFFUSE_OPTIONS).toBe(false);
		const spec = { bays: positions4.map((position) => ({ position })) };
		const off = await run(spec, baseOptions({ assemblies: 'off' }));
		const autoOff = await run(spec, baseOptions({ assemblies: 'auto' }));
		expect(autoOff.result.work.assembly ?? null).toBeNull();
		expect(relativePatchDifference(autoOff.result, off.result)).toBe(0);

		const four = await installCavity({ count: 4 });
		const autoFour = await runInstalled(four.world, baseOptions({ assemblies: 'auto' }));
		expect(autoFour.work.assembly ?? null).toBeNull();
		const explicitFour = await runInstalled(
			(await installCavity({ count: 4 })).world,
			baseOptions({ assemblies: 'auto', assemblyMinInstances: 4 }),
		);
		const e = assemblyOf(explicitFour);
		expect(e.accepted).toBe(true);
		expect(e.instances).toBe(4);
		expect(e.promoted).toBe(20);

		const sixteen = await runInstalled(
			(await installCavity({ count: 16 })).world,
			baseOptions({ assemblies: 'auto' }),
		);
		const s = assemblyOf(sixteen);
		expect(s.accepted).toBe(true);
		expect(s.instances).toBe(16);
		expect(s.promoted).toBe(80);
		expectPhysicalCertificate(sixteen);
	}, 180000);

	it('fails closed when portal mode is active and keeps the shell independent', async () => {
		const { world } = await installCavity({ count: 4 });
		const result = await runInstalled(
			world,
			baseOptions({ assemblies: 'shared', portals: 'area' }),
		);
		const a = assemblyOf(result);
		expect(a.accepted).toBe(false);
		expect(a.fallbackReason).toBe('portal-mode-active');
		expect(result.labels).toContain('assembly-fallback');
		expect(result.patches.b.every(Number.isFinite)).toBe(true);
		expect(cavityPaths(world).length).toBe(20);
	}, 180000);
});

describe('D4 certificate fallback and refinement memory ceiling', () => {
	it('retries on conventional D1 when the physical certificate is non-finite', async () => {
		const spec = { count: 4, colors: Array.from({ length: 4 }, () => 0.8) };
		const { world } = await installCavity(spec);
		const { world: reference } = await installCavity(spec);
		const badSources = {
			...world.sources,
			lights: world.sources.lights.map((light) =>
				light.kind === 'point' ? { ...light, intensity: [NaN, 95, 88] as Rgb } : light,
			),
		};
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'shared', rays: 16, maxRays: 32 }));
		const failed = (await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: badSources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		})) as DiffuseResult;
		const rejected = assemblyOf(failed);
		expect(rejected.accepted).toBe(false);
		expect(rejected.fallbackReason).toBe('non-finite-certificate');
		expect(rejected.certificate).toBeNull();
		expect(rejected.rejectedCertificate).not.toBeNull();
		expect(Number.isFinite(rejected.rejectedCertificate!.residual)).toBe(false);
		expect(rejected.prototypeRays).toBeGreaterThan(0);
		expect(rejected.cacheBytes).toBeGreaterThan(0);
		expect(failed.work.memory!.assembly).toBe(0);
		expect(failed.labels).toContain('assembly-fallback');
		expect(failed.labels).toContain('non-finite');
		expect(failed.quality).toBe('invalid');
		expect(failed.status).toBe('invalid');

		const off = (await new DiffuseEngine(baseOptions({ assemblies: 'off', rays: 16, maxRays: 32 })).update(
			reference.scene,
			{
				reflectance: reference.reflectance(),
				sources: badSources,
				receivers: [],
				changes: reference.take(),
				gatherRays: 0,
			},
		)) as DiffuseResult;
		expect(failed.work.exchange.rays).toBe(off.work.exchange.rays);
		expect(failed.work.patches).toBe(off.work.patches);

		const recovered = (await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: [],
			gatherRays: 0,
		})) as DiffuseResult;
		const repair = assemblyOf(recovered);
		expect(repair.accepted).toBe(true);
		expect(repair.fallbackReason).toBeNull();
		expect(repair.tableMisses).toBe(1);
		expect(repair.tableHits).toBe(0);
		expect(repair.cacheBytes).toBeGreaterThan(0);
		expect(recovered.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(recovered);
	}, 180000);

	it('refines within the exact memory ceiling, refuses below it, and recovers', async () => {
		const options = baseOptions({ assemblies: 'shared', rays: 32, maxRays: 64, patch: 1, seed: 12 });
		const baseWorld = coupledPairWorld();
		await baseWorld.install();
		const cold = await runInstalled(baseWorld, options);
		const c = assemblyOf(cold);
		expect(cold.work.refinedRows).toBeGreaterThan(0);
		expect(c.accepted).toBe(true);
		expect(c.cacheBytes).toBe(c.cacheReservedBytes);
		expect(c.workingBytes).toBeGreaterThan(0);
		const ceiling = c.cacheBytes + c.workingBytes;
		expect(c.cachePeakBytes).toBe(ceiling);
		expectPhysicalCertificate(cold);

		const fitWorld = coupledPairWorld();
		await fitWorld.install();
		const fit = await runInstalled(
			fitWorld,
			baseOptions({ ...options, assemblyMemoryBytes: ceiling }),
		);
		const f = assemblyOf(fit);
		expect(fit.work.refinedRows).toBeGreaterThan(0);
		expect(f.accepted).toBe(true);
		expect(f.cacheReservedBytes).toBe(c.cacheReservedBytes);
		expect(f.cachePeakBytes).toBe(ceiling);
		expect(fit.work.memory!.assembly).toBe(c.cacheBytes);
		expect(fit.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(fit);

		const refusedWorld = coupledPairWorld();
		await refusedWorld.install();
		const refusedEngine = new DiffuseEngine(
			baseOptions({ ...options, assemblyMemoryBytes: ceiling - 1 }),
		);
		const refused = (await refusedEngine.update(refusedWorld.scene, {
			reflectance: refusedWorld.reflectance(),
			sources: refusedWorld.sources,
			receivers: [],
			changes: refusedWorld.take(),
			gatherRays: 0,
		})) as DiffuseResult;
		const r = assemblyOf(refused);
		expect(r.accepted).toBe(false);
		expect(r.fallbackReason).toBe('assembly-memory-budget');
		expect(r.cacheBytes).toBe(0);
		expect(refused.labels).toContain('assembly-fallback');
		expect(refused.status).not.toBe('invalid');
		expect(refused.patches.b.every(Number.isFinite)).toBe(true);

		const recoveredWorld = coupledPairWorld();
		await recoveredWorld.install();
		const recovered = await runInstalled(
			recoveredWorld,
			baseOptions({ ...options, assemblyMemoryBytes: ceiling }),
		);
		const rec = assemblyOf(recovered);
		expect(recovered.work.refinedRows).toBeGreaterThan(0);
		expect(rec.accepted).toBe(true);
		expect(rec.fallbackReason).toBeNull();
		expect(rec.cachePeakBytes).toBe(ceiling);
		expect(recovered.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(recovered);
	}, 240000);
	it('reports correlated occurrence error scaling against independent off sampling', async () => {
		const comparison = await coupledPairErrorComparison([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(comparison.occurrences).toBe(16);
		expect(comparison.panels).toBe(32);
		expect(comparison.arms.shared.meanEffectiveIndependent).toBeLessThan(
			comparison.arms.off.meanEffectiveIndependent,
		);
		expect(comparison.arms.shared.meanEffectiveIndependent).toBeLessThan(4);
		expect(comparison.arms.off.meanEffectiveIndependent).toBeGreaterThan(8);
		// Repeated occurrences raise per-occurrence error without gaining a
		// corresponding aggregate variance reduction from prototype reuse.
		expect(comparison.arms.shared.meanPerOccurrence).toBeGreaterThan(0);
		expect(comparison.arms.shared.meanAggregate).toBeGreaterThan(0);
	}, 120000);
});
