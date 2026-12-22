/**
 * G4 Stage 3a · single D1 solve coupling witnesses.
 *
 * One D1 solve `(I − K) x = b_ordinary + b_caustic_Q`, unchanged ordinary
 * control, geometric feedback series, black/sealed-lossless controls, linearity,
 * World/Lab attribution and D2/D4 coexistence.
 */
import { describe, expect, it } from 'vitest';
import {
	DiffuseEngine,
	type DiffuseCausticRequest,
	type DiffuseResult,
} from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import {
	buildCausticLabReadback,
	buildCausticWorldReadback,
	readbackQualified,
} from '$lib/render/g4/caustic-readback';
import { card, group, lambert, sealedRoom, uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { IDENTITY } from './stage-3a-fixtures';

const NONE: DiffuseSources = { sky: null, lights: [], key: 'none' };
const point = (position: [number, number, number], i: number): DiffuseSources => ({
	sky: null,
	lights: [{ kind: 'point', key: 'p', position, intensity: [i, i, i] }],
	key: 'point',
});

async function run(
	world: ReturnType<typeof opticalWorld>,
	changes: ReturnType<ReturnType<typeof opticalWorld>['take']>,
	sources: DiffuseSources,
	options: Partial<DiffuseOptions> & {
		readonly gathers?: number;
		readonly receiver?: {
			readonly position: [number, number, number];
			readonly normal: [number, number, number];
		};
	} = {},
	caustic?: DiffuseCausticRequest,
): Promise<DiffuseResult> {
	const { gathers, receiver, ...engineOptions } = options;
	const gatherReceiver = receiver ?? (gathers ? { position: [0, 0.01, -1.5] as [number, number, number], normal: [0, 1, 0] as [number, number, number] } : null);
	const result = await new DiffuseEngine(engineOptions).update(world.scene, {
		reflectance: world.reflectance(),
		sources,
		receivers: gatherReceiver ? [gatherReceiver] : [],
		...(gathers ? { gatherRays: gathers } : {}),
		changes,
		...(caustic ? { caustic } : {}),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result;
}

describe('G4 Stage 3a · D1 readback qualification labels', () => {
	it('ignores only metallic, emissive and measured-mean material labels and keeps transport labels blocked', () => {
		const provisional = (labels: string[], status: DiffuseResult['status'] = 'converged') =>
			({ quality: 'provisional', status, labels }) as unknown as DiffuseResult;
		expect(readbackQualified(provisional(['metallic']))).toBe(true);
		expect(readbackQualified(provisional(['emissive', 'metallic']))).toBe(true);
		expect(readbackQualified(provisional(['mean-reflectance', 'metallic']))).toBe(true);
		for (const label of ['textured-reflectance', 'vertex-colour', 'procedural-reflectance', 'unlit'])
			expect(readbackQualified(provisional(['mean-reflectance', label]))).toBe(false);
		expect(readbackQualified(provisional(['metallic', 'unqualified-lobe']))).toBe(false);
		expect(readbackQualified(provisional(['metallic'], 'unsupported-lossless'))).toBe(false);
	});
});

function causticRequest(
	ordinary: DiffuseResult,
	rhsFor: (patchIndex: number, channel: number) => number,
	overrides: Partial<DiffuseCausticRequest> = {},
): DiffuseCausticRequest {
	const n = ordinary.patches.keys.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	for (let i = 0; i < n; i++)
		for (let c = 0; c < 3; c++) {
			rhs[i * 3 + c] = rhsFor(i, c);
			incident[i * 3 + c] = 1;
		}
	return {
		status: 'qualified',
		identity: IDENTITY,
		expected: IDENTITY,
		patchKeys: ordinary.patches.keys,
		rhs,
		incident,
		provenance: { labels: ['measured'], fieldStatus: 'measured', areaUncertaintyM2: 0 },
		...overrides,
	};
}

const tight: Partial<DiffuseOptions> = {
	rays: 256,
	maxRays: 256,
	tolerance: 1e-8,
	maxSweeps: 2000,
	solver: 'cg',
};

describe('G4 Stage 3a single D1 solve coupling', () => {
	it('keeps the ordinary D1 control bit-identical when caustic is absent or zero', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		expect(ordinary.quality).toBe('qualified');
		expect(ordinary.caustic).toBeUndefined();
		const zero = await run(
			world,
			changes,
			point([0.4, 1.2, -1], 10),
			tight,
			causticRequest(ordinary, () => 0),
		);
		expect(zero.status).toBe(ordinary.status);
		expect(zero.quality).toBe('qualified');
		expect(zero.labels).toEqual(ordinary.labels);
		expect(zero.patches.b).toEqual(ordinary.patches.b);
		expect(zero.receivers).toEqual(ordinary.receivers);
		const { milliseconds: _zeroMs, ...zeroSolve } = zero.solve;
		const { milliseconds: _ordinaryMs, ...ordinarySolve } = ordinary.solve;
		expect(zeroSolve).toEqual(ordinarySolve);
		expect(zero.caustic?.status).toBe('off');
		expect(zero.caustic?.reason).toBe('zero-caustic-rhs');
		expect(zero.caustic?.bytes).toBe(0);
		expect(zero.work.memory).not.toBeNull();
		expect(zero.work.memory?.caustic).toBe(0);
		expect(zero.work.retainedBytes).toBe(ordinary.work.retainedBytes);
	});

		it('withholds caustic readback when residency is released during an async update pause', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const base = causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c);
		let live = true;
		let liveChecks = 0;
		let pausedAfterResolve = false;
		const result = await new DiffuseEngine(tight).update(world.scene, {
			reflectance: world.reflectance(),
			sources: point([0.4, 1.2, -1], 10),
			receivers: [],
			changes,
			slice: -1,
			pause: async () => {
				if (liveChecks > 0 && live) {
					live = false;
					pausedAfterResolve = true;
				}
			},
			caustic: {
				...base,
				isLive: () => {
					liveChecks++;
					return live
						? { live: true }
						: { live: false, reason: 'store-released' };
				},
			},
		});
		expect(result).not.toBe('cancelled');
		if (result === 'cancelled') return;
		expect(pausedAfterResolve).toBe(true);
		expect(result.quality).toBe('qualified');
		expect(result.patches.b).toEqual(ordinary.patches.b);
		expect(result.receivers).toEqual(ordinary.receivers);
		expect(result.caustic?.status).toBe('withheld');
		expect(result.caustic?.reason).toBe('store-released');
		expect(result.caustic?.bytes).toBe(0);
		expect(result.caustic?.patchKeys).toEqual([]);
		expect(result.caustic?.incident).toBeNull();
		expect(result.caustic?.firstResponse).toBeNull();
		expect(result.caustic?.receiverFirstResponse).toBeNull();
		const readback = buildCausticWorldReadback({
			ordinary,
			combined: result,
			identity: IDENTITY,
		});
		expect(readback.ok).toBe(true);
		if (readback.ok) {
			expect(readback.readback.causticStatus).toBe('withheld');
			expect(readback.readback.withholdReason).toBe('store-released');
			expect(readback.readback.qualified).toBe(true);
		}
	});

	it('keeps D1 caustic buffers separate from caller residency in the memory ledger', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const base = causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c);
		const noResidency = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			bytes: 0,
		});
		const declaredResidency = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			bytes: 4096,
		});
		expect(noResidency.caustic?.status).toBe('qualified');
		expect(declaredResidency.caustic?.status).toBe('qualified');
		const without = noResidency.work.memory!;
		const withResidency = declaredResidency.work.memory!;
		const ownBytes = declaredResidency.caustic!.bytes;
		expect(ownBytes).toBeGreaterThan(0);
		expect(ownBytes).toBe(noResidency.caustic!.bytes);
		expect(withResidency.caustic).toBe(ownBytes);
		expect(without.caustic).toBe(ownBytes);
		expect(withResidency.retained).toBe(without.retained);
		expect(withResidency.retained).toBe(ordinary.work.memory!.retained);
		expect(declaredResidency.work.retainedBytes).toBe(ordinary.work.retainedBytes);
		expect(withResidency.peak).toBe(
			withResidency.previous +
				withResidency.retained +
				withResidency.caustic +
				withResidency.scratch +
				withResidency.transfer,
		);
		expect(withResidency.peak).toBe(ordinary.work.memory!.peak + ownBytes);
	});

	it('matches the closed-form sealed-room feedback series for ρ = 0.5 and 0.85', async () => {
		for (const rho of [0.5, 0.85]) {
			const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
			await world.install();
			const changes = world.take();
			const ordinary = await run(world, changes, NONE, tight);
			expect(ordinary.status).toBe('converged');
			const E = 1;
			const request = causticRequest(ordinary, () => rho * E);
			const combined = await run(world, changes, NONE, tight, request);
			expect(combined.quality).toBe('qualified');
			expect(combined.status).toBe('converged');
			expect(combined.caustic?.status).toBe('qualified');
			expect(Number.isFinite(combined.solve.residual)).toBe(true);
			expect(Number.isFinite(combined.solve.bound)).toBe(true);
			expect(combined.solve.q).toBeLessThan(1);
			let weighted = 0;
			let area = 0;
			let first = 0;
			for (let i = 0; i < combined.patches.area.length; i++) {
				weighted += combined.patches.area[i]! * combined.patches.b[i * 3]!;
				area += combined.patches.area[i]!;
				first += combined.patches.area[i]! * combined.caustic!.firstResponse![i * 3]!;
			}
			const analytic = (rho * E) / (1 - rho);
			expect(weighted / area).toBeGreaterThan(0);
			expect(Math.abs(weighted / area / analytic - 1)).toBeLessThan(1e-4);
			expect(Math.abs(first / area / (rho * E) - 1)).toBeLessThan(1e-12);
			// caustic-driven bounce is total minus first response
			const totalFirst = combined.caustic!.firstResponse!;
			const total = combined.caustic!.receiverFirstResponse!;
			expect(total.length).toBe(0);
			expect(totalFirst.length).toBe(3 * combined.patches.keys.length);
		}
	}, 30_000);

	it('has zero caustic-driven bounce on a black patch while keeping first response exact', async () => {
		const world = opticalWorld([group(sealedRoom([3, 3, 3], lambert(0)))]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, NONE, tight);
		const combined = await run(world, changes, NONE, tight, causticRequest(ordinary, () => 1));
		expect(combined.quality).toBe('qualified');
		expect(combined.caustic?.status).toBe('qualified');
		for (let i = 0; i < combined.patches.b.length; i++) {
			expect(combined.patches.b[i]).toBeCloseTo(1, 12);
			expect(combined.caustic!.firstResponse![i]).toBeCloseTo(1, 12);
		}
		// Scroll through every patch: total − first = 0 exactly on ρ = 0.
		for (let i = 0; i < combined.patches.keys.length; i++) {
			for (let c = 0; c < 3; c++) {
				const index = i * 3 + c;
				const total = combined.patches.b[index]! - ordinary.patches.b[index]!;
				expect(total - combined.caustic!.firstResponse![index]!).toBeCloseTo(0, 12);
			}
		}
		const readback = buildCausticWorldReadback({
			ordinary,
			combined,
			identity: IDENTITY,
		});
		expect(readback.ok).toBe(true);
		if (readback.ok) {
			const bounce = readback.readback.caustic.patches!.bounce;
			for (const value of bounce) expect(Math.abs(value)).toBeLessThan(1e-11);
		}
	});

	it('withholds a sealed lossless (ρ = 1) room instead of fabricating qualification', async () => {
		const world = opticalWorld([group(sealedRoom([3, 3, 3], lambert(1)))]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, NONE, tight);
		const combined = await run(world, changes, NONE, tight, causticRequest(ordinary, () => 1));
		expect(combined.status).toBe('unsupported-lossless');
		expect(combined.quality).toBe('unsupported');
		expect(combined.labels).toContain('unsupported-lossless');
		expect([...combined.patches.withheld].every((value) => value === 1)).toBe(true);
		expect(combined.caustic?.status).toBe('withheld');
		expect(combined.caustic?.reason).toBe('unsupported-lossless');
		expect([...combined.patches.b].every((value) => value === 0)).toBe(true);
	});

	it('enforces linearity solve(b_ord + b_Q) = solve(b_ord) + solve(b_Q) on the frozen operator', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const rhsFor = (i: number, c: number) => 0.2 * (i + 1) + 0.05 * c;
		const only = await run(world, changes, NONE, tight, causticRequest(ordinary, rhsFor));
		const combined = await run(
			world,
			changes,
			point([0.4, 1.2, -1], 10),
			tight,
			causticRequest(ordinary, rhsFor),
		);
		expect(only.quality).toBe('qualified');
		expect(combined.quality).toBe('qualified');
		let maxAbs = 0;
		let maxValue = 1e-12;
		for (let i = 0; i < combined.patches.b.length; i++) {
			const expected = ordinary.patches.b[i]! + only.patches.b[i]!;
			maxAbs = Math.max(maxAbs, Math.abs(combined.patches.b[i]! - expected));
			maxValue = Math.max(maxValue, Math.abs(expected));
		}
		expect(maxAbs / maxValue).toBeLessThan(1e-7);
	});

	it('exposes World/Lab attribution, per-term separation and the D1 physical certificate', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const options = { ...tight, gathers: 1024 };
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), options);
		const combined = await run(
			world,
			changes,
			point([0.4, 1.2, -1], 10),
			options,
			causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c),
		);
		expect(combined.quality).toBe('qualified');
		const worldReadback = buildCausticWorldReadback({ ordinary, combined, identity: IDENTITY });
		const labReadback = buildCausticLabReadback({ ordinary, combined, identity: IDENTITY });
		expect(worldReadback.ok).toBe(true);
		expect(labReadback.ok).toBe(true);
		if (!worldReadback.ok || !labReadback.ok) return;
		expect(worldReadback.readback.domain).toBe('world');
		expect(labReadback.readback.domain).toBe('lab');
		const rb = worldReadback.readback;
		expect(rb.qualified).toBe(true);
		expect(rb.causticStatus).toBe('qualified');
		expect(rb.withholdReason).toBeNull();
		expect(rb.provenance.snapshotKey).toBe(IDENTITY.snapshotKey);
		expect(rb.provenance.partitionGeneration).toBe(IDENTITY.partitionGeneration);
		expect(rb.provenance.coverageRevision).toBe(IDENTITY.coverageRevision);
		expect(rb.provenance.contactRevision).toBe(IDENTITY.contactRevision);
		expect(rb.provenance.basisKey).toBe(IDENTITY.basisKey);
		expect(rb.provenance.areaUncertaintyM2).toBe(0);
		expect(rb.provenance.labels).toContain('measured');
		expect(rb.provenance.d1Certificate).toMatchObject({
			kind: 'd1-physical',
			residual: combined.solve.residual,
			bound: combined.solve.bound,
			contraction: combined.solve.q,
			status: combined.solve.status,
			quality: combined.quality,
		});
		const n = ordinary.patches.keys.length;
		for (let i = 0; i < 3 * n; i++) {
			const ordinaryExit = ordinary.patches.b[i]!;
			const combinedExit = combined.patches.b[i]!;
			expect(rb.ordinary.patches.exitance[i]).toBeCloseTo(ordinaryExit, 12);
			const firstOrd = ordinary.patches.rho[i]! * ordinary.patches.h0[i]!;
			expect(rb.ordinary.patches.firstResponse[i]).toBeCloseTo(firstOrd, 12);
			expect(rb.ordinary.patches.bounce[i]).toBeCloseTo(ordinaryExit - firstOrd, 12);
			const injectedTotal = combinedExit - ordinaryExit;
			expect(rb.caustic.patches!.total[i]).toBeCloseTo(injectedTotal, 10);
			expect(rb.caustic.patches!.firstResponse[i]).toBeCloseTo(
				combined.caustic!.firstResponse![i]!,
				12,
			);
			expect(rb.caustic.patches!.bounce[i]).toBeCloseTo(
				injectedTotal - combined.caustic!.firstResponse![i]!,
				10,
			);
			expect(rb.combined.patches.exitance[i]).toBeCloseTo(combinedExit, 12);
			expect(rb.combined.patches.bounce[i]).toBeCloseTo(
				combinedExit -
					combined.patches.rho[i]! * combined.patches.h0[i]! -
					combined.caustic!.firstResponse![i]!,
				12,
			);
		}
		const receiverCount = ordinary.receivers.direct.length / 3;
		expect(receiverCount).toBe(1);
		expect(rb.ordinary.receivers.total[0]).toBeCloseTo(
			ordinary.receivers.direct[0]! +
				ordinary.receivers.sky[0]! +
				ordinary.receivers.bounceOne[0]! +
				ordinary.receivers.remaining[0]!,
			12,
		);
		expect(rb.caustic.receivers.firstResponse).not.toBeNull();
		expect(rb.caustic.receivers.total).not.toBeNull();
		const combinedTotal =
			combined.receivers.direct[0]! +
			combined.receivers.sky[0]! +
			combined.receivers.bounceOne[0]! +
			combined.receivers.remaining[0]!;
		expect(rb.caustic.receivers.total![0]).toBeCloseTo(
			combinedTotal - rb.ordinary.receivers.total[0]!,
			10,
		);
		expect(rb.caustic.receivers.bounce![0]).toBeCloseTo(
			rb.caustic.receivers.total![0]! - rb.caustic.receivers.firstResponse![0]!,
			10,
		);
		expect(rb.combined.receivers.total[0]).toBeCloseTo(combinedTotal, 12);
	});

	it('withholds provisional/stale/released requests and keeps the ordinary field qualified', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const base = causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c);
		const provisional = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			status: 'provisional',
		});
		expect(provisional.quality).toBe('qualified');
		expect(provisional.patches.b).toEqual(ordinary.patches.b);
		expect(provisional.caustic?.status).toBe('withheld');
		expect(provisional.caustic?.reason).toBe('provisional-field-not-permitted');
		const staleIdentity = { ...IDENTITY, snapshotKey: 'stale-snapshot' };
		const stale = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			identity: staleIdentity,
			expected: IDENTITY,
		});
		expect(stale.quality).toBe('qualified');
		expect(stale.patches.b).toEqual(ordinary.patches.b);
		expect(stale.caustic?.status).toBe('withheld');
		expect(stale.caustic?.reason).toBe('snapshot-key-mismatch');
		const staleReadback = buildCausticWorldReadback({ ordinary, combined: stale, identity: IDENTITY });
		expect(staleReadback.ok).toBe(true);
		if (staleReadback.ok) {
			expect(staleReadback.readback.causticStatus).toBe('withheld');
			expect(staleReadback.readback.withholdReason).toBe('snapshot-key-mismatch');
			expect(staleReadback.readback.qualified).toBe(true);
			expect(staleReadback.readback.caustic.patches).toBeNull();
		}
		const staleEpochReadback = buildCausticWorldReadback({
			ordinary,
			combined: stale,
			identity: staleIdentity,
		});
		expect(staleEpochReadback.ok).toBe(false);
		if (!staleEpochReadback.ok) expect(staleEpochReadback.reason).toBe('snapshot-key-mismatch');
		let live = true;
		const released = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			isLive: () => ({ live, reason: 'store-released' }),
		});
		expect(released.caustic?.status).toBe('qualified');
		live = false;
		const afterRelease = await run(world, changes, point([0.4, 1.2, -1], 10), tight, {
			...base,
			isLive: () => ({ live, reason: 'store-released' }),
		});
		expect(afterRelease.quality).toBe('qualified');
		expect(afterRelease.patches.b).toEqual(ordinary.patches.b);
		expect(afterRelease.caustic?.status).toBe('withheld');
		expect(afterRelease.caustic?.reason).toBe('store-released');
	});

	it('keeps provisional diagnostic opt-in certified but never qualified', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const diagnostic = await run(
			world,
			changes,
			point([0.4, 1.2, -1], 10),
			tight,
			causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c, {
				status: 'provisional',
				allowProvisional: true,
				provenance: { labels: ['measured'], fieldStatus: 'provisional', areaUncertaintyM2: 0 },
			}),
		);
		expect(diagnostic.status).toBe('converged');
		expect(diagnostic.quality).toBe('provisional');
		expect(diagnostic.labels).toContain('caustic-provisional-diagnostic');
		expect(diagnostic.caustic?.status).toBe('provisional');
		expect(diagnostic.caustic?.diagnosticOptIn).toBe(true);
		const readback = buildCausticLabReadback({ ordinary, combined: diagnostic, identity: IDENTITY });
		expect(readback.ok).toBe(true);
		if (readback.ok) {
			expect(readback.readback.qualified).toBe(false);
			expect(readback.readback.causticStatus).toBe('provisional');
			expect(readback.readback.provenance.diagnosticOptIn).toBe(true);
			const certificate = readback.readback.provenance.d1Certificate;
			expect(certificate.kind).toBe('d1-physical');
			if (certificate.kind === 'd1-physical')
				expect(certificate.quality).toBe('provisional');
		}
	});

	it('meets diffuse-field accuracy gates against the analytic sealed-room reference', async () => {
		const rho = 0.5;
		const E = 1;
		const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, NONE, tight);
		const combined = await run(
			world,
			changes,
			NONE,
			{
				...tight,
				gathers: 1024,
				receiver: { position: [2, 1.5, 2.5], normal: [0, 1, 0] },
			},
			causticRequest(ordinary, () => rho * E),
		);
		expect(
			combined.quality,
			JSON.stringify({ status: combined.status, labels: combined.labels, solve: combined.solve }),
		).toBe('qualified');
		const analytic = (rho * E) / (1 - rho);
		const n = combined.patches.keys.length;
		const relativeErrors: number[] = [];
		let areaSum = 0;
		let sqSum = 0;
		let l1Num = 0;
		let l1Den = 0;
		let l2Num = 0;
		let l2Den = 0;
		let peakNum = 0;
		let peakDen = 0;
		let leaving = 0;
		let injected = 0;
		for (let i = 0; i < n; i++) {
			const area = combined.patches.area[i]!;
			const value = combined.patches.b[i * 3]!;
			const injectedValue = combined.caustic!.firstResponse![i * 3]!;
			areaSum += area;
			const rel = Math.abs(value - analytic) / analytic;
			relativeErrors.push(rel);
			sqSum += area * rel * rel;
			l1Num += area * Math.abs(value - analytic);
			l1Den += area * analytic;
			l2Num += area * (value - analytic) ** 2;
			l2Den += area * analytic ** 2;
			peakNum = Math.max(peakNum, Math.abs(value - analytic));
			peakDen = Math.max(peakDen, analytic);
			leaving += area * value;
			injected += area * injectedValue;
		}
		const normalizedRms = Math.sqrt(sqSum / areaSum);
		const sorted = [...relativeErrors].sort((a, b) => a - b);
		const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
		expect(normalizedRms).toBeLessThanOrEqual(0.05);
		expect(p95).toBeLessThanOrEqual(0.1);
		expect(l1Num / l1Den).toBeLessThanOrEqual(0.05);
		expect(Math.sqrt(l2Num / l2Den)).toBeLessThanOrEqual(0.05);
		expect(peakNum / peakDen).toBeLessThanOrEqual(0.1);
		const massRelativeError = Math.abs(leaving - injected / (1 - rho)) / (injected / (1 - rho));
		expect(massRelativeError).toBeLessThanOrEqual(0.05);
		expect(combined.solve.q).toBeLessThan(1);
		expect(combined.solve.residual).toBeLessThanOrEqual(combined.solve.bound);
		const remoteTotal = combined.receivers.bounceOne[0]! + combined.receivers.remaining[0]!;
		expect(remoteTotal).toBeGreaterThan(0);
		expect(Math.abs(remoteTotal / analytic - 1)).toBeLessThanOrEqual(0.1);
	}, 30_000);

	it('removes or doubles only the caustic term for owner-off and doubled-owner controls', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const rhsFor = (i: number, c: number) => 0.1 * (i + 1) + 0.01 * c;
		const off = await run(world, changes, point([0.4, 1.2, -1], 10), tight, causticRequest(ordinary, () => 0));
		expect(off.caustic?.status).toBe('off');
		expect(off.patches.b).toEqual(ordinary.patches.b);
		const base = await run(world, changes, point([0.4, 1.2, -1], 10), tight, causticRequest(ordinary, rhsFor));
		const doubled = await run(
			world,
			changes,
			point([0.4, 1.2, -1], 10),
			tight,
			causticRequest(ordinary, (i, c) => 2 * rhsFor(i, c)),
		);
		const baseRead = buildCausticWorldReadback({ ordinary, combined: base, identity: IDENTITY });
		const doubledRead = buildCausticWorldReadback({ ordinary, combined: doubled, identity: IDENTITY });
		expect(baseRead.ok && doubledRead.ok).toBe(true);
		if (!baseRead.ok || !doubledRead.ok) return;
		const baseTerms = baseRead.readback.caustic.patches!;
		const doubledTerms = doubledRead.readback.caustic.patches!;
		for (let i = 0; i < baseTerms.total.length; i++) {
			const scale = Math.max(1e-12, Math.abs(baseTerms.total[i]!));
			expect(Math.abs(doubledTerms.total[i]! - 2 * baseTerms.total[i]!) / scale).toBeLessThan(1e-6);
			expect(Math.abs(doubledTerms.bounce[i]! - 2 * baseTerms.bounce[i]!) / Math.max(1e-12, Math.abs(baseTerms.bounce[i]!))).toBeLessThan(1e-6);
			expect(doubledRead.readback.ordinary.patches.exitance[i]).toBeCloseTo(
				ordinary.patches.b[i]!,
				12,
			);
		}
		// Ordinary direct/sky terms are unchanged by the caustic gain.
		expect(doubled.receivers.direct).toEqual(ordinary.receivers.direct);
		expect(doubled.receivers.sky).toEqual(ordinary.receivers.sky);
	});

	it('keeps the D1 certificate valid for opt-in D2 and D4 comparators with caustic', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.3));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const changes = world.take();
		const ordinary = await run(world, changes, point([0.4, 1.2, -1], 10), tight);
		const request = causticRequest(ordinary, (i, c) => 0.1 * (i + 1) + 0.01 * c);
		for (const comparator of [
			{ multigrid: 'graph' as const, mgTarget: 64 },
			{ assemblies: 'shared' as const },
		]) {
			const combined = await run(world, changes, point([0.4, 1.2, -1], 10), {
				...tight,
				...comparator,
			}, request);
			expect(combined.status).toBe('converged');
			expect(combined.quality).toBe('qualified');
			expect(combined.caustic?.status).toBe('qualified');
			expect(combined.solve.q).toBeLessThan(1);
			expect(Number.isFinite(combined.solve.residual)).toBe(true);
			expect(Number.isFinite(combined.solve.bound)).toBe(true);
			const readback = buildCausticWorldReadback({ ordinary, combined, identity: IDENTITY });
			expect(readback.ok).toBe(true);
			if (readback.ok) {
				expect(readback.readback.qualified).toBe(true);
				expect(readback.readback.provenance.d1Certificate.kind).toBe('d1-physical');
			}
		}
	});
});
