import { Mesh, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { readbackQualified } from '$lib/render/g4/caustic-readback';
import {
	allocateCausticProductionPlan,
	openCausticContinuation,
} from '$lib/render/g4/ws6-caustic-continuation';
import {
	buildWs6CoverageReport,
	buildWs6ProductionStrata,
	ws6ProductionSupportObserved,
} from '$lib/render/g4/ws6-coverage-accounting';
import { createWs6FluxObjective, summarizeWs6PilotVariance } from '$lib/render/g4/ws6-allocation';
import {
	scaleWs6TerminalTargets,
	ws6GainsBreakTargets,
	type Ws6TerminalEvidence,
	type Ws6TerminalObjective,
	type Ws6TerminalTargets,
} from '$lib/render/g4/ws6-terminal-checks';
import { reconcileWs6TerminalChecks } from '$lib/render/g4/ws6-terminal-reconciliation';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { mirrorScene } from './stage-6a-fixtures';

describe('CP3C.2 D5 coverage, atmosphere and unseen-stratum accounting', () => {
	it('traces present inputs, refusals and fallbacks to the actual drawn result', () => {
		const report = buildWs6CoverageReport({
			outcome: 'published',
			published: true,
			readbackQualified: false,
			d1Labels: ['fog-isotropic-sky-inscatter'],
			labels: [
				'source-withheld:unverifiable-sky-identity',
				'receiver-family-withheld:mat-1',
				'preview-approx-transmission',
			],
			untransported: ['emissive-mesh'],
			casterAdmission: [
				{ caster: 'mirror', kind: 'specular', admitted: true, reason: null },
				{ caster: 'glass', kind: 'dielectric', admitted: false, reason: 'ordinary-partition-unqualified' },
			],
			transmissionFallback: 'preview-approx-transmission',
			fogCount: 1,
			weatherBodies: 2,
			gathered: [],
			planar: [{ sourceId: 'sun', fallbackOverlaps: 3 }],
			allocationSources: [
				{ sourceId: 'sun', sparse: true, unresolvedFlags: ['sparse-objective:peak:voted-interior'] },
			],
			dispersiveReplay: { required: true, admitted: false, reason: 'dispersive-eye-suffix-replay-required' },
		});
		expect(report.contract).toBe('g4-ws6-coverage-report/v1');
		expect(report.drawn).toBe(false);
		expect(report.outcome).toBe('published');
		const byId = new Map(report.gaps.map((gap) => [gap.id, gap]));
		expect(byId.get('atmosphere-fog')).toMatchObject({
			input: 'fog:1',
			disposition: 'withheld',
			reason: 'fog-isotropic-sky-inscatter',
			drawnResult: 'withheld',
		});
		expect(byId.get('atmosphere-cloud')).toMatchObject({
			disposition: 'withheld',
			drawnResult: 'withheld',
		});
		// Even a qualified readback cannot dispatch light while fog/cloud D1 labels remain.
		const qualifiedFog = buildWs6CoverageReport({
			outcome: 'published',
			published: true,
			readbackQualified: true,
			d1Labels: ['fog-extinction-only-surface-transport'],
			labels: [],
			untransported: [],
			casterAdmission: [],
			transmissionFallback: null,
			fogCount: 1,
			weatherBodies: 0,
			gathered: [],
			planar: [],
			allocationSources: [],
			dispersiveReplay: { required: false, admitted: false, reason: null },
		});
		expect(qualifiedFog.drawn).toBe(false);
		expect(qualifiedFog.gaps.find((gap) => gap.id === 'atmosphere-fog')).toMatchObject({
			disposition: 'withheld',
			reason: 'fog-extinction-only-surface-transport',
			drawnResult: 'withheld',
		});
		expect(byId.get('untransported-source:emissive-mesh')).toMatchObject({
			disposition: 'refused',
			reason: 'untransported-emissive-mesh',
		});
		expect(byId.get('source-withheld:unverifiable-sky-identity')).toMatchObject({ disposition: 'refused' });
		expect(byId.get('receiver-family-withheld:mat-1')).toMatchObject({ disposition: 'withheld' });
		expect(byId.get('caster-refused:dielectric:glass')).toMatchObject({
			disposition: 'refused',
			reason: 'ordinary-partition-unqualified',
		});
		expect(byId.get('presentation-transmission-fallback')).toMatchObject({ disposition: 'fallback' });
		expect(byId.get('planar-fallback:sun')).toMatchObject({
			disposition: 'fallback',
			reason: 'fallbackOverlaps=3',
		});
		expect(byId.get('sparse-source:sun')).toMatchObject({ disposition: 'withheld' });
		expect(byId.get('unresolved-objective:sun:sparse-objective:peak:voted-interior')).toMatchObject({
			disposition: 'withheld',
		});
		expect(byId.get('dispersive-eye-replay')).toMatchObject({ disposition: 'withheld' });

		const refused = buildWs6CoverageReport({
			outcome: 'withheld',
			outcomeReason: 'caustic-caster-refused',
			published: false,
			readbackQualified: true,
			d1Labels: [],
			labels: ['caustic-caster-refused'],
			untransported: [],
			casterAdmission: [
				{ caster: 'glass', kind: 'dielectric', admitted: false, reason: 'ordinary-partition-unqualified' },
			],
			transmissionFallback: null,
			fogCount: 0,
			weatherBodies: 0,
			gathered: [],
			planar: [],
			allocationSources: [],
			dispersiveReplay: { required: false, admitted: false, reason: null },
		});
		expect(refused.drawn).toBe(false);
		expect(refused.gaps.every((gap) => gap.drawnResult === 'no-draw')).toBe(true);
	});

	it('keeps atmosphere withheld through the actual D1 readback and a production run', async () => {
		const provisional = {
			quality: 'provisional',
			status: 'converged',
			labels: ['fog-isotropic-sky-inscatter'],
		} as unknown as Parameters<typeof readbackQualified>[0];
		expect(readbackQualified(provisional)).toBe(false);

		const fixture = await mirrorScene({ noMirror: true });
		const pane = new Mesh(
			new PlaneGeometry(1.5, 1.5),
			createThinPaneMaterial({ colour: '#ffffff', roughness: 0.3 }).material,
		);
		pane.uuid = 'pane';
		pane.position.set(0.5, 0, 1);
		fixture.floor.add(pane);
		await fixture.world.install();
		fixture.host.installed(fixture.world.take());
		const epoch = fixture.epoch();
		const fog = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [5, 2, 5],
				yaw: 0,
				density: 0.2,
				albedo: [0.5, 0.5, 0.5],
				g: 0,
			},
		] as unknown as NonNullable<typeof fixture.sources.fog>;
		const sources = { ...fixture.sources, fog, key: 'sun+fog' };
		const job = {
			...fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096, pathBudgets: true }),
			sources,
		};
		expect((await fixture.host.run(1, epoch, { ...fixture.d1Job(), sources })).status).toBe('published');
		const common = { scene: fixture.world.scene, d1: fixture.host, epoch, job, stopped: () => false };
		const planned = await allocateCausticProductionPlan({ ...common, observers: {}, id: 2 });
		if (!planned.ok) throw new Error(JSON.stringify(planned).slice(0, 1000));
		const opened = await openCausticContinuation({
			...common,
			observers: {},
			job: { ...job, ws6Allocation: planned.allocation },
			id: 3,
			continuationId: 'fog',
			plan: planned.plan,
			physicalKey: 'physical',
			realizationKey: 'realization',
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: 'capture',
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 1000));
		let outcome: Awaited<ReturnType<typeof opened.continuation.runStep>> | null = null;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			outcome = await opened.continuation.runStep({
				step,
				ranges,
				finalSeal: step === planned.plan.milestones.length - 1,
			});
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 1000));
		}
		if (!outcome || outcome.status !== 'published') throw new Error('no outcome');
		expect(outcome.candidate.readback.qualified).toBe(false);
		expect(outcome.report.labels).toContain('sky-field-origin-independent');
		expect(outcome.report.coverage?.gaps).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: 'atmosphere-fog',
					disposition: 'withheld',
					drawnResult: 'withheld',
				}),
			]),
		);
		expect(outcome.report.coverage?.drawn).toBe(false);
	}, 120_000);

	it('accounts for every required stratum and leaves unbounded sparse casters limited', () => {
		const objective = (id: string, over: Partial<Ws6TerminalObjective> = {}): Ws6TerminalObjective => ({
			objectiveId: id,
			kind: 'flux',
			regionKind: 'base-tile',
			channel: 0,
			leaves: [0],
			areasM2: null,
			fraction: 0.1,
			scaleBySource: [0],
			floorFraction: 0,
			floorBySource: [0],
			...over,
		});
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun'],
			leafCount: 1,
			objectives: [objective('dark:met'), objective('dark:limited')],
			requiredCasters: [['mirror', 'glass']],
		};
		const evidence: Ws6TerminalEvidence = {
			varianceBySource: [[0, 0]],
			casters: [
				{ sourceId: 'sun', casterId: 'mirror', sparse: false, reasons: [] },
				{ sourceId: 'sun', casterId: 'glass', sparse: true, reasons: ['fewer-than-32-positive-roots'] },
				{ sourceId: 'sun', casterId: 'pane', sparse: true, reasons: [], gathered: true, blocked: true },
			],
		};
		const support = ws6ProductionSupportObserved(targets, evidence);
		expect(support.size).toBe(0);
		const reconciliation = reconcileWs6TerminalChecks({ targets, evidence, supportObserved: support });
		expect(reconciliation.objectives.every((row) => row.status === 'limited')).toBe(true);
		expect(reconciliation.objectives.every((row) => row.cause === 'dark-support-unobserved')).toBe(true);

		const strata = buildWs6ProductionStrata({
			targets,
			evidence,
			allocation: {
				sources: [
					{
						sourceId: 'sun',
						sparse: true,
						unresolvedFlags: ['sparse-objective:peak:voted-interior', 'zero-denominator:field'],
					},
				],
			},
		});
		const byId = new Map(strata.strata.map((row) => [row.stratumId, row]));
		expect(byId.get('sun\u0000mirror')).toMatchObject({ status: 'observed' });
		expect(byId.get('sun\u0000pane')).toMatchObject({ status: 'observed', supportBound: 0 });
		expect(byId.get('sun\u0000glass')).toMatchObject({ status: 'limited', supportBound: null });
		expect(byId.get('sun\u0000sparse-caster-support')).toMatchObject({ status: 'limited' });
		expect(byId.get('sun\u0000sparse-objective:peak:voted-interior')).toMatchObject({ status: 'limited' });
		expect(byId.get('sun\u0000zero-denominator:field')).toMatchObject({ status: 'limited' });
		expect(strata.limited).toContain('sun\u0000glass');
		expect(strata.required).toBeGreaterThanOrEqual(5);

		const observed: Ws6TerminalEvidence = {
			...evidence,
			casters: [
				{ sourceId: 'sun', casterId: 'mirror', sparse: false, reasons: [] },
				{ sourceId: 'sun', casterId: 'glass', sparse: false, reasons: [] },
				{ sourceId: 'sun', casterId: 'pane', sparse: false, reasons: [], gathered: true },
			],
		};
		expect(ws6ProductionSupportObserved(targets, observed).size).toBe(2);
	});

	it('recomputes independent pilot objectives on a gain change', () => {
		const roots = [1, 2, 3, 4];
		const base = createWs6FluxObjective({
			objectiveId: 'o',
			regionId: 'r',
			regionKind: 'base-tile',
			pilotRootValuesBySource: { sun: roots },
			gainsBySource: { sun: 1 },
			chartAbsoluteFlux: 0,
			local: false,
		});
		const dimmed = createWs6FluxObjective({
			objectiveId: 'o',
			regionId: 'r',
			regionKind: 'base-tile',
			pilotRootValuesBySource: { sun: roots },
			gainsBySource: { sun: 0.5 },
			chartAbsoluteFlux: 0,
			local: false,
		});
		expect(base.ok && dimmed.ok).toBe(true);
		if (!base.ok || !dimmed.ok) return;
		expect(dimmed.objective.target).toBeCloseTo(base.objective.target * 0.5, 12);
		expect(dimmed.objective.vBySource.sun).toBeCloseTo(base.objective.vBySource.sun! * 0.25, 12);
		const summary = summarizeWs6PilotVariance(roots, 0.5);
		expect(summary.ok).toBe(true);
		if (summary.ok) expect(summary.summary.variance).toBeCloseTo(
			(summarizeWs6PilotVariance(roots, 1) as { ok: true; summary: { variance: number } }).summary.variance * 0.25,
			12,
		);
		// A lower gain tightens the target relative to SE, so a previously met target can break.
		const targets: Ws6TerminalTargets = {
			contract: 'g4-ws6-terminal-targets/v1',
			sourceIds: ['sun', 'moon'],
			leafCount: 1,
			objectives: [
				{
					objectiveId: 'o',
					kind: 'flux',
					regionKind: 'base-tile',
					channel: 0,
					leaves: [0],
					areasM2: null,
					fraction: 0.1,
					scaleBySource: [100, 0],
					floorFraction: 0,
					floorBySource: [0, 0],
				},
			],
			requiredCasters: [[], []],
		};
		const evidence: Ws6TerminalEvidence = { varianceBySource: [[0], [20]], casters: [] };
		// Moon noise does not scale the frozen sun-only target, so raising the moon gain breaks it.
		expect(ws6GainsBreakTargets(targets, evidence, { moon: 3 })).toBe(true);
		const scaled = scaleWs6TerminalTargets(targets, { moon: 3 });
		const reconciled = reconcileWs6TerminalChecks({ targets: scaled, evidence, gains: { moon: 3 } });
		expect(reconciled.objectives[0]).toMatchObject({ target: 10, se: Math.sqrt(180), status: 'missed' });
	});

	it('re-runs independent pilots when a source gain changes the production plan', async () => {
		const fixture = await mirrorScene();
		const epoch = fixture.epoch();
		let id = 1;
		const allocateAt = async (gain: number) => {
			const sources = {
				...fixture.sources,
				key: `sun:gain=${gain}`,
				lights: fixture.sources.lights.map((light) =>
					light.kind === 'distant'
						? { ...light, irradiance: light.irradiance.map((value) => value * gain) as [number, number, number] }
						: light,
				),
			};
			const job = {
				...fixture.causticJob({ rootsPerReplicate: 4096, cellSizeM: 0.5, maxLeaves: 4096 }),
				sources,
			};
			const settled = await fixture.host.run(id++, epoch, { ...fixture.d1Job(), sources });
			expect(settled.status).toBe('published');
			return allocateCausticProductionPlan({
				scene: fixture.world.scene,
				d1: fixture.host,
				epoch,
				job,
				stopped: () => false,
				observers: {},
				id: id++,
			});
		};
		const base = await allocateAt(1);
		const dimmed = await allocateAt(0.5);
		if (!base.ok || !dimmed.ok) throw new Error('allocation failed');
		expect(base.labels).toContain('ws6-pilot-independent');
		expect(dimmed.labels).toContain('ws6-pilot-independent');
		expect(dimmed.labels).toContain('ws6-allocation');
		expect(dimmed.plan.planKey).not.toBe(base.plan.planKey);
		expect(dimmed.allocation.sources[0]!.allocatedRoots).toBeGreaterThan(0);
		expect(dimmed.allocation.pilotReplicates).toBe(8);
	}, 120_000);
});
