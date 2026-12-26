/**
 * Stage 6a · the production caustic producer on real V1: admission, analytic
 * energy, reconstruction selection, accounting, per-update variability,
 * cancellation at every phase, supersession and release on every exit.
 */
import { describe, expect, it } from 'vitest';
import {
	produceCaustic,
	type CausticD1Host,
	type CausticOutcome,
	type CausticReleaseState,
} from '$lib/render/g4/caustic-producer';
import { WS6_SOLVE_CELL_BYTES } from '$lib/render/g4/ws6-reconstruction';
import type { DiffuseJob } from '$lib/render/diffuse/host';
import { CAUSTIC_MODES, selectCausticModes } from '$lib/render/g4/caustic-modes';
import { ANALYTIC_CAUSTIC_FLUX, mirrorScene, type MirrorSceneOptions } from './stage-6a-fixtures';

type Fixture = Awaited<ReturnType<typeof mirrorScene>>;
type Published = Extract<CausticOutcome, { status: 'published' }>;

/** A small update: two replicates, coarse cells (fast; not an accuracy run). */
const SMALL = { replicates: 2, rootsPerReplicate: 128, cellSizeM: 0.25 } as const;

async function settled(options: MirrorSceneOptions = {}): Promise<Fixture> {
	const fixture = await mirrorScene(options);
	const outcome = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	expect(outcome.status).toBe('published');
	expect(fixture.host.closure(fixture.epoch(), fixture.sources.key)).not.toBeNull();
	return fixture;
}

async function run(
	fixture: Fixture,
	budget: Parameters<Fixture['causticJob']>[0] = SMALL,
	extra: {
		stopped?: () => boolean;
		onPhase?: (phase: string) => void;
		epoch?: ReturnType<Fixture['epoch']>;
		/** Explicit labelled RGB comparison control; production default is spectral-first. */
		spectral?: 'spectral-first' | 'rgb-control';
	} = {},
) {
	const released: CausticReleaseState[] = [];
	const phases: string[] = [];
	const outcome = await produceCaustic(
		fixture.world.scene,
		fixture.host,
		2,
		extra.epoch ?? fixture.epoch(),
		{
			...fixture.causticJob(budget),
			...(extra.spectral ? { spectral: extra.spectral } : {}),
		},
		extra.stopped ?? (() => false),
		{
			onPhase: (phase) => {
				phases.push(phase);
				extra.onPhase?.(phase);
			},
			onReleased: (state) => released.push(state),
		},
	);
	return { outcome, released, phases };
}

function expectReleased(released: readonly CausticReleaseState[]) {
	expect(released.length).toBeGreaterThan(0);
	expect(released.at(-1)).toEqual({
		storeReleased: true,
		ledgerReservations: 0,
		ledgerResidentHoldings: 0,
		ledgerRetainedHoldings: 0,
		capacityUsedCpuBytes: 0,
		capacityLeases: 0,
	});
}

function floorFlux(outcome: Published) {
	const { field, mesh } = outcome.candidate;
	const area = new Map<string, number>();
	for (const cell of mesh.cells)
		if (cell.isLeaf)
			area.set(cell.occurrencePath, (area.get(cell.occurrencePath) ?? 0) + cell.coveredAreaM2);
	const floorPath = [...area].sort((a, b) => b[1] - a[1])[0]![0];
	const pathOf = new Map(mesh.cells.map((cell) => [cell.cellId, cell.occurrencePath]));
	let flux = 0;
	for (const id of field.cellIds) {
		if (pathOf.get(id) !== floorPath) continue;
		const cell = field.cells[id]!;
		// Variance report flux is display-luminance weighted; in linear RGB the
		// three lanes are equal, in spectral-first the signed dual lanes project
		// to display luminance with the same rec709 row.
		flux +=
			cell.coveredAreaM2 *
			(0.2126 * cell.combinedValues[0]! +
				0.7152 * cell.combinedValues[1]! +
				0.0722 * cell.combinedValues[2]!);
	}
	return flux;
}

describe('Stage 6a caustic mode registry', () => {
	it('selects only activated mechanisms; experimental and conditional ones stay off', () => {
		const modes = selectCausticModes();
		expect(modes).toMatchObject({
			samplingLaw: 'iid',
			reconstruction: 'neumann-diffusion',
			reconstructionFallback: 'identity',
			splittingFactor: 1,
			adaptiveExchange: false,
			guides: false,
			dielectricCasters: true,
		});
		for (const [name, mode] of Object.entries(CAUSTIC_MODES)) {
			expect(['active', 'conditional', 'experimental', 'rejected']).toContain(mode.disposition);
			expect(mode.evidence.length, name).toBeGreaterThan(0);
		}
		expect(Object.isFrozen(CAUSTIC_MODES)).toBe(true);
	});
});

describe('Stage 6a production caustic producer (real V1)', () => {
	it('publishes the analytic mirror flux at fine cells with Neumann selected and accounted memory', async () => {
		const fixture = await settled();
		// The Stage 6a analytic flux oracle is retained on the labelled RGB
		// comparison control; the spectral-first estimator is verified separately
		// with its signed-dual sampling variance.
		const { outcome, released } = await run(
			fixture,
			{
				replicates: 8,
				rootsPerReplicate: 512,
				cellSizeM: 0.125,
			},
			{ spectral: 'rgb-control' },
		);
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		const variability = outcome.report.variability!;
		const se = variability.meanFlux * variability.meanFluxRelativeSe;
		// Matched accuracy against the analytic flux, within 4 standard errors of
		// this update's own sampling-law-aware uncertainty (no new criterion).
		expect(se).toBeGreaterThan(0);
		expect(Math.abs(variability.meanFlux - ANALYTIC_CAUSTIC_FLUX)).toBeLessThan(4 * se);
		expect(variability.singleReplicateRelativeSd).toBeCloseTo(
			variability.meanFluxRelativeSe * Math.sqrt(8),
			12,
		);
		// The selected reconstruction conserves the measured flux.
		expect(floorFlux(outcome)).toBeCloseTo(variability.meanFlux, 6);
		expect(outcome.report.reconstruction).toMatchObject({
			selected: 'ws6-neumann-1',
			recipe: 'ws6-neumann-1',
			steps: 4,
		});
		const reconstruction = outcome.report.reconstruction!;
		expect(reconstruction.operatorKey.length).toBeGreaterThan(0);
		expect(reconstruction.bandwidthKey.length).toBeGreaterThan(0);
		expect(reconstruction.minimumCumulativeRoots).toBe(8 * 512);
		expect(reconstruction.laneCount).toBe(3);
		expect(reconstruction.massDrift).toBeLessThanOrEqual(1e-8);
		expect(reconstruction.maxRelativeResidualInf).toBeLessThanOrEqual(1e-8);
		expect(reconstruction.patchRelativeL1).toBeUndefined();
		// 8 × 512 is first light: published before any pilot or allocation.
		expect(outcome.report.allocation).toBeNull();
		expect(outcome.report.labels).toContain('ws6-first-light');
		expect(outcome.report.labels).toContain('ws6-launch-guide');
		expect(outcome.report.guideKey).toBeTruthy();
		const memory = outcome.report.memory!;
		expect(memory.denseQualificationMatrixBytes).toBe(0);
		expect(memory.ledgerPeakLiveCpuBytes).toBeGreaterThan(0);
		expect(memory.ledgerPeakLiveCpuBytes).toBeLessThanOrEqual(memory.ledgerCeilingCpuBytes);
		expect(memory.capacityPeakCpuBytes).toBe(memory.rhsResidentBytes);
		expect(memory.graphAdjacencyBytes).toBe(48 * memory.receiverFaceLinks);
		expect(memory.cgTemporaryBytes).toBe(WS6_SOLVE_CELL_BYTES * memory.receiverLeaves);
		expect(memory.receiverMeshBytes).toBe(outcome.candidate.mesh.estimatedBytes);
		expect(memory.receiverMeshBytes).toBeGreaterThan(0);
		expect(memory.receiverWrapperBytes).toBeGreaterThan(0);
		expect(memory.receiverSupportBytes).toBeGreaterThan(0);
		expect(memory.receiverAccountedBytes).toBe(
			memory.receiverMeshBytes + memory.receiverWrapperBytes + memory.receiverSupportBytes,
		);
		expect(memory.transferBytesModeled).toBeGreaterThan(0);
		expect(outcome.casterKey).toBe('mirror-material');
		expect(outcome.report.untransported).toEqual([]);
		expectReleased(released);
	}, 120_000);

	it('reconstructs with ws6-neumann-1 at low root budgets, conserving flux with bounded mass drift', async () => {
		const fixture = await settled();
		const { outcome, released } = await run(fixture, { ...SMALL, rootsPerReplicate: 512 });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		const reconstruction = outcome.report.reconstruction!;
		expect(reconstruction).toMatchObject({
			selected: 'ws6-neumann-1',
			recipe: 'ws6-neumann-1',
			reason: 'ws6-neumann-1',
			steps: 4,
			laneCount: 3,
			minimumCumulativeRoots: 2 * 512,
		});
		expect(reconstruction.massDrift).toBeLessThanOrEqual(1e-8);
		expect(reconstruction.maxRelativeResidualInf).toBeLessThanOrEqual(1e-8);
		expect(outcome.report.labels).not.toContain('reconstruction-identity-fallback');
		expect(outcome.candidate.field.effectiveMethodBySource.sun).toBe('ws6-neumann-1');
		expect(floorFlux(outcome)).toBeCloseTo(outcome.report.variability!.meanFlux, 6);
		expectReleased(released);
	}, 60_000);

	it('is absent with no caster and with a rough mirror (ordinary gloss stays in G3)', async () => {
		for (const options of [{ noMirror: true }, { rough: true }] as const) {
			const fixture = await settled(options);
			const { outcome, released, phases } = await run(fixture);
			expect(outcome).toMatchObject({ status: 'absent', reason: 'no-caustic-caster' });
			// Refused before any transport: nothing was reserved.
			expect(phases).toEqual([]);
			expect(released).toEqual([]);
		}
	});

	it('admits a refractive caster per caster and transports it under the WS1 partition', async () => {
		const fixture = await settled({ dielectric: true });
		const { outcome } = await run(fixture);
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		expect(outcome.report.labels).toContain('dielectric-caster-active');
		const dielectric = outcome.report.casterAdmission.find((c) => c.kind === 'dielectric');
		expect(dielectric?.admitted).toBe(true);
		expect(dielectric?.occurrencePath).not.toBeNull();
		expect(outcome.casterKey).toContain(dielectric!.caster);
		expect(outcome.report.transmissionFallback).toBeNull();
		// Mixing dielectric and specular casters admits both in one scene.
		expect(outcome.report.casters).toContain('mirror-material');
	});

	it('withholds with a reason under a constrained memory budget and releases everything', async () => {
		const fixture = await settled();
		const { outcome, released } = await run(fixture, { ...SMALL, cpuBytes: 256 * 1024 });
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'forward-reservation-refused' });
		expectReleased(released);
	});

	it('classifies deterministic D1 withheld non-injection as withheld instead of superseded', async () => {
		const fixture = await settled();
		const host: CausticD1Host = {
			busy: () => fixture.host.busy(),
			closure: (epoch, sources) => fixture.host.closure(epoch, sources),
			patches: (epoch, sources) => fixture.host.patches(epoch, sources),
			run: async (id, epoch, job) => {
				const outcome = await fixture.host.run(id, epoch, job);
				if (outcome.status !== 'published') return outcome;
				const caustic = outcome.result.caustic;
				if (!caustic) throw new Error('expected caustic readback on the coupled D1 request');
				return {
					...outcome,
					result: {
						...outcome.result,
						ordinary: undefined,
						caustic: { ...caustic, status: 'withheld', reason: 'caustic-live-failure' },
					},
				};
			},
		};
		const outcome = await produceCaustic(
			fixture.world.scene,
			host,
			2,
			fixture.epoch(),
			fixture.causticJob(SMALL),
			() => false,
		);
		expect(outcome).toMatchObject({ status: 'withheld', reason: 'caustic-live-failure' });
		if (outcome.status !== 'withheld') throw new Error('expected withheld outcome');
		expect(outcome.report.labels).toContain('caustic-live-failure');
		expect(outcome.report.lifecycle.receiverGeometryKey).not.toBeNull();
	});

	it('replays an unchanged scene bit-identically, on a new epoch too when its paths are budgeted', async () => {
		const fixture = await settled();
		const a = await run(fixture);
		const b = await run(fixture);
		if (a.outcome.status !== 'published' || b.outcome.status !== 'published')
			throw new Error('cold replay did not publish');
		expect(b.outcome.candidate.field).toEqual(a.outcome.candidate.field);
		expect(b.outcome.report.variability).toEqual(a.outcome.report.variability);
		await fixture.world.install();
		fixture.host.installed(fixture.world.take());
		expect((await fixture.host.run(1, fixture.epoch(), fixture.d1Job())).status).toBe('published');
		const c = await run(fixture);
		if (c.outcome.status !== 'published') throw new Error('later update did not publish');
		expect(c.outcome.report.variability!.meanFlux).toBe(a.outcome.report.variability!.meanFlux);
		// Without a budget the numbers drawn are named by the scene, and so by its epoch.
		const d = await run(fixture, { ...SMALL, pathBudgets: false });
		if (d.outcome.status !== 'published') throw new Error('reseeded update did not publish');
		expect(d.outcome.report.variability!.meanFlux).not.toBe(a.outcome.report.variability!.meanFlux);
	}, 60_000);

	it('is superseded on an obsolete acceptance before reserving anything', async () => {
		const fixture = await settled();
		const epoch = fixture.epoch();
		const { outcome, released } = await run(fixture, SMALL, {
			epoch: { ...epoch, acceptance: epoch.acceptance + 1 },
		});
		expect(outcome).toMatchObject({ status: 'superseded', reason: 'obsolete-acceptance' });
		expect(released).toEqual([]);
	});

	it('cancels at every phase boundary and releases store, ledger and resident on each exit', async () => {
		const fixture = await settled();
		const complete = await run(fixture);
		expect(complete.outcome.status).toBe('published');
		const boundaries = complete.phases;
		expect(boundaries).toEqual([
			'admission',
			'receivers',
			'forward',
			'reconstruction',
			'rhs',
			'coupled-d1',
		]);
		for (const boundary of boundaries) {
			let stop = false;
			const { outcome, released } = await run(fixture, SMALL, {
				stopped: () => stop,
				onPhase: (phase) => {
					if (phase === boundary) stop = true;
				},
			});
			expect(outcome, boundary).toMatchObject({ status: 'cancelled', reason: 'cancelled' });
			// Before transport nothing is reserved; from then on every exit releases.
			if (boundary === 'admission' || boundary === 'receivers') expect(released).toEqual([]);
			else expectReleased(released);
			// D1's settled solve survives every cancelled coupled run.
			expect(fixture.host.closure(fixture.epoch(), fixture.sources.key), boundary).not.toBeNull();
			expect(fixture.host.busy()).toBe(false);
		}
	}, 60_000);

	it('restores the settled D1 solve when the coupled D1 job itself is cancelled', async () => {
		const fixture = await settled();
		let stop = false;
		const { outcome, released } = await run(fixture, SMALL, {
			stopped: () => stop,
			onPhase: (phase) => {
				if (phase !== 'rhs') return;
				stop = true;
				// The worker host cancels the D1 token as the abort arrives.
				queueMicrotask(() => fixture.host.cancel(2));
			},
		});
		expect(outcome.status).toBe('cancelled');
		expectReleased(released);
		expect(fixture.host.closure(fixture.epoch(), fixture.sources.key)).not.toBeNull();
		// And the next update publishes on the restored solve.
		expect((await run(fixture)).outcome.status).toBe('published');
	}, 60_000);

	it('transports each distant source under its own plan and reports per-source variability', async () => {
		const fixture = await settled({ twoSources: true });
		const { outcome, released } = await run(fixture, { ...SMALL, replicates: 8, rootsPerReplicate: 256 });
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome));
		expect([...outcome.report.sources].sort()).toEqual(['moon', 'sun']);
		const perSource = outcome.report.variability!.perSource;
		expect(Object.keys(perSource).sort()).toEqual(['moon', 'sun']);
		for (const entry of Object.values(perSource)) {
			expect(entry.flux).toBeGreaterThanOrEqual(0);
			expect(entry.standardError).toBeGreaterThanOrEqual(0);
		}
		// Two replicates would know their own error too badly for this.
		expect(Math.abs(perSource.sun!.flux - ANALYTIC_CAUSTIC_FLUX)).toBeLessThan(
			4 * perSource.sun!.standardError,
		);
		expectReleased(released);
	}, 60_000);

	it('short-circuits before Phases 1 and 2 when already stopped', async () => {
		const fixture = await settled();
		const { outcome, released, phases } = await run(fixture, SMALL, { stopped: () => true });
		expect(outcome).toMatchObject({ status: 'cancelled', reason: 'cancelled' });
		expect(phases).toEqual([]);
		expect(released).toEqual([]);
	});

	it('keeps ordinary closure available during a restorable coupled D1 solve and never restores stale previous over a superseding D1 job', async () => {
		const fixture = await settled();
		const epoch = fixture.epoch();
		const ordinaryClosureBefore = fixture.host.closure(epoch, fixture.sources.key);
		expect(ordinaryClosureBefore).not.toBeNull();

		let capturedCoupledJob: DiffuseJob | null = null;
		let closureChecksDuringCoupled = 0;
		let closureNullDuringCoupled = 0;

		const observingHost: CausticD1Host = {
			busy: () => fixture.host.busy(),
			closure: (e, s) => fixture.host.closure(e, s),
			patches: (e, s) => fixture.host.patches(e, s),
			run: async (id, e, job) => {
				capturedCoupledJob = job;
				const promise = fixture.host.run(id, e, job);
				// Immediately after starting the restorable coupled solve, closure() must stay live.
				while (fixture.host.busy()) {
					closureChecksDuringCoupled++;
					if (fixture.host.closure(e, fixture.sources.key) === null) closureNullDuringCoupled++;
					await new Promise((resolve) => setTimeout(resolve, 0));
				}
				return promise;
			},
		};

		const outcome = await produceCaustic(
			fixture.world.scene,
			observingHost,
			2,
			epoch,
			fixture.causticJob(SMALL),
			() => false,
		);
		expect(outcome.status).toBe('published');
		expect(closureChecksDuringCoupled).toBeGreaterThan(0);
		expect(closureNullDuringCoupled).toBe(0);
		expect(capturedCoupledJob).not.toBeNull();

		// Now overlap a restorable coupled D1 solve with a superseding skylight D1 job:
		// the cancelled coupled solve must NOT overwrite `solved` with stale `previous`.
		const pCoupled = fixture.host.run(10, epoch, capturedCoupledJob!);
		const supersedingSources = { ...fixture.sources, key: 'sun-superseding' };
		const pSuperseding = fixture.host.run(11, epoch, {
			...fixture.d1Job(),
			sources: supersedingSources,
		});
		// Once the non-restorable superseding job takes ownership, old closure is immediately withheld.
		expect(fixture.host.closure(epoch, fixture.sources.key)).toBeNull();
		const [coupledOutcome, supersedingOutcome] = await Promise.all([pCoupled, pSuperseding]);
		expect(coupledOutcome.status).toBe('cancelled');
		expect(supersedingOutcome.status).toBe('published');
		expect(fixture.host.closure(epoch, supersedingSources.key)).not.toBeNull();
		expect(fixture.host.closure(epoch, fixture.sources.key)).toBeNull();
	}, 60_000);
});
