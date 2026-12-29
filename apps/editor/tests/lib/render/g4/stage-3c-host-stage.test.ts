/**
 * G4 Stage 3c · host/stage integration: ordinary G3 bit-identical with G4
 * absent, real Stage 3a witness composition on the Cabinet, strict
 * valid→invalid clearing, no ghost frames and shared-ledger release.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoxGeometry, MeshStandardMaterial, PerspectiveCamera, Scene } from 'three';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { Epoch } from '$lib/render/optics/types';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createTraceHost, type TraceJob, type TraceOutcome } from '$lib/render/transport/host';
import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
import { uniformSky } from '../diffuse/fixtures';
import { glass, world } from '../transport/fixtures';
import {
	STAGE3C_EPOCH,
	buildCabinetWorld,
	cabinetCamera,
	cabinetClosureSource,
	loadStage3cWitness,
	traceViewOf,
	witnessBindingIdentity,
	witnessCandidate,
	witnessPublication,
	witnessStageRequest,
} from './stage-3c-fixtures';
import type { CausticConsumerOutcome } from '$lib/render/g4/publication-binding';
import { ADDITIVE_TOLERANCE } from '$lib/render/g4/composition-policy';

const EPOCH: Epoch = STAGE3C_EPOCH;
const G3_EPOCH: Epoch = { project: 'g3', source: 1, assets: 0, acceptance: 1 };
const sources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(2),
	lights: [],
	key: 'sky',
} as unknown as DiffuseSources & D1Settled['sources'];

function ownedChannelsError(pass: Extract<TraceOutcome, { status: 'pass' }>['pass']) {
	let maxError = 0;
	const g4 = pass.g4;
	if (!g4) throw new Error('missing g4 pass');
	for (let i = 0; i < pass.width * pass.height; i++) {
		if (pass.radiance[i * 4 + 3] === 0) continue;
		for (let c = 0; c < 3; c++) {
			const index = i * 3 + c;
			const sum =
				g4.channels.ordinary[index]! +
				g4.channels.retainedQ[index]! +
				g4.channels.explicitU[index]!;
			maxError = Math.max(maxError, Math.abs(sum - g4.channels.combined[index]!));
			maxError = Math.max(
				maxError,
				Math.abs(g4.channels.combined[index]! - pass.radiance[i * 4 + c]! * pass.radiance[i * 4 + 3]!),
			);
		}
	}
	return maxError;
}

function retainedQSum(pass: Extract<TraceOutcome, { status: 'pass' }>['pass']): number {
	return pass.g4 ? pass.g4.channels.retainedQ.reduce((sum, value) => sum + value, 0) : 0;
}

async function paneScene() {
	const floor = new MeshStandardMaterial({ metalness: 0.9, roughness: 0.1 });
	const built = await world([
		{
			geometry: new BoxGeometry(1, 1, 1),
			material: createOpticalSolidMaterial(glass()),
			at: [0, 0, 0],
		},
		{ geometry: new BoxGeometry(20, 20, 0.5), material: floor, at: [0, 0, -3] },
	]);
	const shading: TraceJob['shading'] = [
		[
			floor.uuid,
			{
				rho: [0.5, 0.5, 0.5],
				f0: [0.9, 0.9, 0.9],
				roughness: 0.1,
				metalness: 0.9,
				emission: [0, 0, 0],
				labels: [],
			},
		],
	];
	const camera = new PerspectiveCamera(40, 1.5, 0.1, 100);
	camera.position.set(0, 0, 6);
	camera.lookAt(0, 0, 0);
	return { ...built, shading, camera };
}

describe('Stage 3c host composition', () => {
	it('keeps ordinary G3 bit-identical when G4 is absent and additive when present', async () => {
		const { scene, shading, camera } = await paneScene();
		const host = createTraceHost(scene, () => null);
		const view = traceViewOf(camera, 'pane-view', 40, 28);
		const baseline = await host.run(
			1,
			G3_EPOCH,
			{ view, sources, shading, passes: [2] },
			() => {},
		);
		expect(baseline.status).toBe('pass');
		if (baseline.status !== 'pass') return;
		expect(baseline.pass.g4).toBeUndefined();
		expect(baseline.pass.owned).toBeGreaterThan(0);
		const baselineRadiance = baseline.pass.radiance.slice();

		// A job with a real Stage 3a witness publication keeps the ordinary stream.
		const witness = await loadStage3cWitness();
		const publication = witnessPublication(witness, {
			identity: { sceneRevision: 'pane-observer' },
			view: { key: 'pane-view', width: 40, height: 28 },
		});
		const withG4 = await host.run(
			2,
			G3_EPOCH,
			{
				view,
				sources,
				shading,
				passes: [2],
				caustic: publication.trace,
			},
			() => {},
		);
		expect(withG4.status).toBe('pass');
		if (withG4.status !== 'pass') return;
		const pass = withG4.pass;
		expect(pass.g4).toBeDefined();
		if (!pass.g4) return;
		expect(pass.labels).toEqual(
			expect.arrayContaining(['g4-caustic-composed']),
		);
		expect(pass.g4.maxAdditiveError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
		expect(ownedChannelsError(pass)).toBeLessThanOrEqual(1e-5);
		expect(pass.g4.additiveOk).toBe(true);
		for (let i = 0; i < pass.width * pass.height; i++) {
			if (pass.radiance[i * 4 + 3] === 0) continue;
			for (let c = 0; c < 3; c++) {
				const index = i * 3 + c;
				expect(pass.g4.channels.ordinary[index]).toBeCloseTo(
					baselineRadiance[i * 4 + c]!,
					5,
				);
				expect(
					Math.abs(
						pass.g4.channels.ordinary[index]! +
							pass.g4.channels.retainedQ[index]! +
							pass.g4.channels.explicitU[index]! -
							pass.g4.channels.combined[index]!,
					),
				).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
			}
		}
	});

	it('composes the real Stage 3a witness into the W7 Cabinet across owned glass and mirror', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const host = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
		const publication = witnessPublication(witness, {
			view: { key: 'cabinet-primary', width: 36, height: 27 },
		});
		let totalOwned = 0;
		let totalQ = 0;
		let totalU = 0;
		for (const kind of ['primary', 'mirror', 'pane'] as const) {
			const camera = cabinetCamera(kind);
			const view = traceViewOf(camera, `cabinet-${kind}`, 36, 27);
			const outcome = await host.run(
				kind === 'primary' ? 1 : kind === 'mirror' ? 2 : 3,
				EPOCH,
				{
					view,
					sources,
					shading: cabinet.shading,
					passes: [2],
					caustic: publication.trace,
				},
				() => {},
			);
			expect(outcome.status).toBe('pass');
			if (outcome.status !== 'pass') continue;
			const pass = outcome.pass;
			expect(pass.owned).toBeGreaterThan(0);
			expect(pass.g4).toBeDefined();
			if (!pass.g4) continue;
			expect(pass.g4.additiveOk).toBe(true);
			expect(ownedChannelsError(pass)).toBeLessThanOrEqual(1e-5);
			expect(pass.g4.maxAdditiveError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
			totalOwned += pass.owned;
			totalQ += retainedQSum(pass);
			totalU += pass.g4.channels.explicitU.reduce((sum, value) => sum + value, 0);
		}
		expect(totalOwned).toBeGreaterThan(0);
		expect(totalQ).toBeGreaterThan(0);
		expect(totalU).toBeGreaterThanOrEqual(0);
	});

	it('owns and composes a direct primary diffuse-floor caustic witness', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const host = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
		const publication = witnessPublication(witness, {
			view: { key: 'cabinet-diffuse-floor', width: 36, height: 27 },
		});
		const camera = cabinetCamera('diffuse-floor');
		const view = traceViewOf(camera, 'cabinet-diffuse-floor', 36, 27);
		const outcome = await host.run(
			1,
			EPOCH,
			{
				view,
				sources,
				shading: cabinet.shading,
				passes: [2],
				caustic: publication.trace,
			},
			() => {},
		);
		expect(outcome.status).toBe('pass');
		if (outcome.status !== 'pass') return;
		const pass = outcome.pass;
		expect(pass.owned).toBeGreaterThan(0);
		expect(pass.g4).toBeDefined();
		if (!pass.g4) return;
		expect(retainedQSum(pass)).toBeGreaterThan(0);
		expect(pass.g4.additiveOk).toBe(true);
		expect(pass.g4.maxAdditiveError).toBeLessThanOrEqual(ADDITIVE_TOLERANCE);
		expect(ownedChannelsError(pass)).toBeLessThanOrEqual(1e-5);
		expect(pass.g4.qualifiedPixels).toBe(pass.owned);
		expect(pass.g4.refusedPixels).toBe(0);
		expect(pass.g4.coverage.qualified).toBe(true);
		expect(pass.labels).toEqual(expect.arrayContaining(['local-q-exact']));
	});

	it('falls back cleanly with explicit F7 labels for refused path and missing D1/closure', async () => {
		const witness = await loadStage3cWitness();
		const cabinet = await buildCabinetWorld(witness);
		const camera = cabinetCamera('primary');
		const view = traceViewOf(camera, 'cabinet-controls', 28, 21);
		const publication = witnessPublication(witness, {
			view: { key: 'cabinet-controls', width: 28, height: 21 },
		});
		const host = createTraceHost(cabinet.scene, () => null);
		const noD1 = await host.run(
			1,
			EPOCH,
			{
				view,
				sources,
				shading: cabinet.shading,
				passes: [1],
				caustic: publication.trace,
			},
			() => {},
		);
		expect(noD1.status).toBe('pass');
		if (noD1.status !== 'pass') return;
		expect(noD1.pass.g4).toBeDefined();
		expect(noD1.pass.labels).toEqual(
			expect.arrayContaining(['no-d1', 'closure-miss', 'qualified-false']),
		);
		expect(noD1.pass.g4?.coverage.noD1).toBe(true);
		expect(noD1.pass.g4?.coverage.closureMiss).toBe(true);
		expect(noD1.pass.g4?.coverage.qualified).toBe(false);
		expect(noD1.pass.g4?.additiveOk).toBe(true);

		// Same scene with a closure source present but an outdated reflectance: closure miss.
		const host2 = createTraceHost(
			cabinet.scene,
			cabinetClosureSource(cabinet.shading, { mismatch: true }),
		);
		const closureMiss = await host2.run(
			2,
			EPOCH,
			{
				view,
				sources,
				shading: cabinet.shading,
				passes: [1],
				caustic: publication.trace,
			},
			() => {},
		);
		expect(closureMiss.status).toBe('pass');
		if (closureMiss.status !== 'pass') return;
		expect(closureMiss.pass.labels).toEqual(
			expect.arrayContaining(['closure-reflectance-mismatch', 'closure-miss']),
		);
		expect(closureMiss.pass.g4?.coverage.closureMiss).toBe(true);
		expect(closureMiss.pass.g4?.coverage.qualified).toBe(false);

		// A provider whose readback was withheld is refused before any caustic term.
		const refusedTrace = {
			...publication.trace,
			qualified: false,
			readback: {
				...publication.trace.readback,
				qualified: false,
				causticStatus: 'withheld' as const,
				withholdReason: 'test-withheld',
			},
		} as typeof publication.trace;
		const host3 = createTraceHost(cabinet.scene, () => null);
		const refused = await host3.run(
			3,
			EPOCH,
			{
				view,
				sources,
				shading: cabinet.shading,
				passes: [1],
				caustic: refusedTrace,
			},
			() => {},
		);
		expect(refused.status).toBe('pass');
		if (refused.status !== 'pass') return;
		expect(refused.pass.g4?.coverage.refusedPath).toBe(true);
		expect(refused.pass.g4?.coverage.qualified).toBe(false);
		expect(refused.pass.labels).toEqual(
			expect.arrayContaining(['refused-path', 'qualified-false']),
		);
		expect(refused.pass.g4?.channels.retainedQ.every((value) => value === 0)).toBe(true);
		expect(refused.pass.g4?.channels.explicitU.every((value) => value === 0)).toBe(true);
		expect(refused.pass.g4?.additiveOk).toBe(true);
	});
});

describe('Stage 3c stage binding lifecycle', () => {
	afterEach(() => vi.useRealTimers());

	function harness(
		options: {
			capacity?: ReturnType<typeof createOpticalCapacity>;
			drawnOnly?: () => boolean;
			residentPass?: TraceClient['residentPass'];
		} = {},
	) {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		const epoch: Epoch = EPOCH;
		const jobs: {
			job: TraceJob;
			onPass: (outcome: TraceOutcome) => void;
			signal?: AbortSignal;
			resolve: (outcome: TraceOutcome) => void;
		}[] = [];
		const client: TraceClient = {
			epoch: () => epoch,
			...(options.residentPass ? { residentPass: options.residentPass } : {}),
			trace: (job, onPass, signal) =>
				new Promise((resolve) => {
					jobs.push({ job, onPass, signal, resolve });
					signal?.addEventListener('abort', () =>
						resolve({ status: 'cancelled', epoch, reason: 'cancelled' }),
					);
				}),
		};
		const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
		camera.position.set(0, 1.75, 3.4);
		camera.lookAt(0, 0.65, 0);
		camera.updateMatrixWorld();
		const world3 = new Scene();
		const capacity = options.capacity ?? createOpticalCapacity();
		let settled: D1Settled | null = {
			serial: 1,
			sources,
			reflectance: [],
			labels: [],
		};
		let request: ReturnType<typeof witnessStageRequest> | null = null;
		let causticReads = 0;
		let updating = false;
		const outcomes: CausticConsumerOutcome[] = [];
		const stage = createG3Stage({
			client,
			scene: () => world3,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => [32, 24],
			caustic: {
				surface: 'stage',
				capacity,
				read: () => {
					causticReads += 1;
					return request;
				},
				updating: () => updating,
				onOutcome: (outcome) => outcomes.push(outcome),
			},
			invalidate: () => {},
			...(options.drawnOnly ? { drawnOnly: options.drawnOnly } : {}),
		});
		const pass = (job: TraceJob): TraceOutcome => ({
			status: 'pass',
			epoch,
			pass: {
				view: job.view.key,
				width: 32,
				height: 24,
				spp: 1,
				samples: 1,
				radiance: new Float32Array(32 * 24 * 4).fill(0.5),
				guides: new Float32Array(0),
				owned: 32 * 24,
				unresolved: 0,
				final: true,
				labels: [],
				closure: 'd1',
				stats: {} as never,
				milliseconds: 1,
				bytes: 0,
				...(job.caustic
					? {
							g4: {
								publicationVersion: job.caustic.publicationVersion,
								qualified: true,
								diagnostic: false,
								labels: ['g4-caustic-composed'],
								additiveTolerance: ADDITIVE_TOLERANCE,
								maxAdditiveError: 0,
								additiveOk: true,
								ownedPixels: 32 * 24,
								qualifiedPixels: 32 * 24,
								provisionalPixels: 0,
								refusedPixels: 0,
								dispersivePixels: 0,
								coverage: {
									noD1: false,
									closureMiss: false,
									g3OnlyFallback: false,
									noG4: false,
									refusedPath: false,
									provisionalQDiagnostic: false,
									dispersiveRgbBoundary: false,
									qualified: true,
								},
								channels: {
									ordinary: new Float64Array(32 * 24 * 3),
									retainedQ: new Float64Array(32 * 24 * 3),
									explicitU: new Float64Array(32 * 24 * 3),
									combined: new Float64Array(32 * 24 * 3),
								},
							},
						}
					: {}),
			},
		});
		const settle = async () => {
			stage.frame();
			vi.advanceTimersByTime(REST_MS + 1);
			stage.frame();
			await Promise.resolve();
		};
		return {
			stage,
			jobs,
			pass,
			settle,
			capacity,
			world3,
			camera,
			causticReads: () => causticReads,
			outcomes,
			/** The renderer comes to the overlay, with this camera. */
			draw(by: PerspectiveCamera = camera) {
				(stage.overlay.onBeforeRender as (...of: unknown[]) => void)({}, world3, by);
			},
			setRequest(next: typeof request) {
				request = next;
			},
			setSettled(next: D1Settled | null) {
				settled = next;
			},
			setUpdating(next: boolean) {
				updating = next;
			},
			async deliver() {
				const { job, resolve } = jobs.at(-1)!;
				resolve(pass(job));
				await Promise.resolve();
				await Promise.resolve();
			},
		};
	}

	it('gives a view one quick picture during an update, which stays until finished light is traced', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		const finer = { identity: { diagnosticOptIn: true } };
		const visible = () => h.stage.overlay.visible && h.stage.stats().shown;
		h.setUpdating(true);
		await h.settle();
		// Without any caustic light the picture would lack what the update is about to bring.
		expect(h.jobs).toHaveLength(0);
		expect(h.stage.picturing()).toBeNull();

		h.setRequest(witnessStageRequest(witness));
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		expect(h.jobs[0]!.job).toMatchObject({ passes: [1], interim: true });
		expect(h.stage.picturing()).toBe('tracing');
		await h.deliver();
		expect(visible()).toBe(true);
		h.stage.frame();
		expect(h.stage.picturing()).toBeNull();

		// Finer light replaces the light, not the picture, and asks for no other one yet.
		h.setRequest(witnessStageRequest(witness, finer));
		await h.settle();
		expect(h.stage.stats().caustic?.installs).toBe(2);
		expect(visible()).toBe(true);
		expect(h.capacity.stats().used.gpu).toBe(32 * 24 * 8);
		expect(h.jobs).toHaveLength(1);

		h.setUpdating(false);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
		expect(h.jobs[1]!.job.interim).toBeUndefined();
		expect(h.jobs[1]!.job.passes).toBeUndefined();
		expect(visible()).toBe(true);
		await h.deliver();
		expect(visible()).toBe(true);
		await h.settle();
		expect(h.jobs).toHaveLength(2);

		// Light of another scene never keeps the picture, even within one epoch.
		h.setUpdating(true);
		h.setRequest(witnessStageRequest(witness, { identity: { sceneRevision: 'cabinet-v2' } }));
		h.stage.frame();
		expect(visible()).toBe(false);
		expect(h.stage.stats().caustic?.ghostFrames).toBe(0);
		h.stage.dispose();
		expect(h.capacity.stats().leases).toBe(0);
	});

	it('calls light drawn when the renderer draws it, not when it is admitted or traced', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		const first = witnessStageRequest(witness);
		h.setRequest(first);
		await h.settle();
		expect(h.stage.stats().caustic?.state).toBe('valid');
		h.draw();
		await h.deliver();
		h.stage.frame();
		expect(h.stage.overlay.visible).toBe(true);
		expect(h.outcomes).toEqual([]);
		// Another view of the World is not the one that the light is for.
		h.draw(new PerspectiveCamera());
		expect(h.outcomes).toEqual([]);
		h.draw();
		h.draw();
		expect(h.outcomes).toMatchObject([{ status: 'drawn' }]);
		expect(h.outcomes[0]!.candidate).toBe(first.candidate);

		// Finer light is admitted while the picture of the light before it stays: that one is drawn.
		const finer = witnessStageRequest(witness, { identity: { diagnosticOptIn: true } });
		h.setUpdating(true);
		h.setRequest(finer);
		await h.settle();
		h.draw();
		expect(h.stage.stats().caustic?.installs).toBe(2);
		expect(h.outcomes).toHaveLength(1);
		h.setUpdating(false);
		await h.settle();
		await h.deliver();
		h.draw();
		expect(h.outcomes).toHaveLength(2);
		expect(h.outcomes[1]!.candidate).toBe(finer.candidate);

		// What the binding refuses is told at once, with the reason, and once.
		const broken = witnessStageRequest(witness);
		h.setRequest({
			...broken,
			identity: {
				...broken.identity,
				dependencies: { ...broken.identity.dependencies, roughness: Number.NaN },
			},
		});
		h.stage.frame();
		h.stage.frame();
		h.draw();
		expect(h.outcomes.slice(2)).toMatchObject([
			{ status: 'refused', reason: 'invalid-roughness', candidate: broken.candidate },
		]);
		h.stage.dispose();
	});

	it('gives a picture on loan back when another takes its place or it leaves the screen', async () => {
		const witness = await loadStage3cWitness();
		const lent: { key: string; names: readonly string[]; back: boolean }[] = [];
		const h = harness({
			residentPass: (key, names) => {
				const loan = { key, names: names ?? [], back: false };
				lent.push(loan);
				return { display: { key } as never, release: () => void (loan.back = true) };
			},
		});
		h.setRequest(witnessStageRequest(witness));
		await h.settle();
		const send = async (residentKey: string) => {
			const { job, onPass } = h.jobs.at(-1)!;
			const outcome = h.pass(job);
			if (outcome.status !== 'pass') throw new Error('no pass');
			onPass({
				...outcome,
				pass: { ...outcome.pass, radiance: new Float32Array(), residentKey },
			});
			await Promise.resolve();
		};
		await send('a');
		// Only what it shows, or the worker could not free the rest.
		expect(lent).toEqual([{ key: 'a', names: ['display'], back: false }]);
		await send('b');
		expect(lent.map(({ back }) => back)).toEqual([true, false]);
		h.stage.dispose();
		expect(lent.map(({ back }) => back)).toEqual([true, true]);
	});

	it('steps aside for what is only drawn, keeps the solved light, and comes back afterwards', async () => {
		const witness = await loadStage3cWitness();
		let dragged = false;
		const h = harness({ drawnOnly: () => dragged });
		h.setRequest(witnessStageRequest(witness));
		await h.settle();
		await h.deliver();
		h.stage.frame();
		expect(h.stage.overlay.visible).toBe(true);
		const traced = h.jobs.length;

		// The traced picture would lie on top of the ghost of a dragged object.
		dragged = true;
		await h.settle();
		expect(h.stage.overlay.visible).toBe(false);
		expect(h.jobs).toHaveLength(traced);
		expect(h.stage.stats().caustic?.state).toBe('valid');
		expect(h.stage.stats().caustic?.installs).toBe(1);

		dragged = false;
		await h.settle();
		expect(h.jobs.length).toBeGreaterThan(traced);
		await h.deliver();
		h.stage.frame();
		expect(h.stage.overlay.visible).toBe(true);
		h.stage.dispose();
		expect(h.capacity.stats().leases).toBe(0);
	});

	it('gives a view that moves during an update its own quick picture', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		h.setUpdating(true);
		h.setRequest(witnessStageRequest(witness));
		await h.settle();
		await h.deliver();
		h.camera.position.x += 0.1;
		h.stage.frame();
		expect(h.stage.overlay.visible).toBe(false);
		await h.settle();
		expect(h.jobs).toHaveLength(2);
		expect(h.jobs[1]!.job.interim).toBe(true);
		h.setUpdating(false);
		h.stage.frame();
		expect(h.jobs[1]!.signal?.aborted).toBe(true);
	});

	it('installs, clears synchronously on valid→invalid, falls back ordinary and releases capacity', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		const request = witnessStageRequest(witness);
		h.setRequest(request);
		h.stage.frame();
		expect(h.stage.stats().caustic?.state).toBe('valid');
		expect(h.stage.stats().caustic?.overlayBytes).toBe(0);
		expect(h.jobs).toHaveLength(0);
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		expect(h.jobs[0]!.job.caustic).toBeDefined();
		const publication = h.stage.stats().caustic;
		expect(publication?.residencyBytes.cpu).toBeGreaterThan(0);
		expect(publication?.residencyBytes.gpu).toBe(0);
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		expect(h.stage.overlay.visible).toBe(true);
		expect(h.stage.stats().caustic?.overlayBytes).toBe(32 * 24 * 8);
		expect(h.capacity.stats().used.gpu).toBe(32 * 24 * 8);

		// Lens removed: synchronous clear on the frame, tile hidden, bytes cleared, ordinary job starts.
		h.setRequest(
			witnessStageRequest(witness, {
				identity: {
					dependencies: {
						...witnessBindingIdentity(witness).dependencies,
						lensPresent: false,
					},
				},
			}),
		);
		h.stage.frame();
		expect(h.stage.stats().caustic?.state).toBe('invalid');
		expect(h.stage.stats().caustic?.reason).toBe('lens-removed');
		expect(h.stage.stats().shown).toBe(false);
		expect(h.stage.overlay.visible).toBe(false);
		expect(h.stage.stats().textureBytes).toBe(0);
		expect(h.stage.stats().caustic?.overlayBytes).toBe(0);
		expect(h.stage.stats().caustic?.ghostFrames).toBe(0);
		expect(h.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		await h.settle();
		const fallbackJob = h.jobs.at(-1)!;
		expect(fallbackJob.job.caustic).toBeUndefined();
		// Ordinary tile returns without the g4 payload.
		fallbackJob.resolve(h.pass(fallbackJob.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		expect(h.stage.stats().caustic?.state).toBe('invalid');
		expect(h.stage.stats().caustic?.ghostFrames).toBe(0);

		// Release/dispose clears overlay bytes and leaves zero capacity.
		const stage = h.stage;
		stage.dispose();
		expect(stage.overlay.visible).toBe(false);
		expect(stage.stats().textureBytes).toBe(0);
		expect(stage.stats().caustic?.state).toBe('released');
		expect(stage.stats().caustic?.overlayBytes).toBe(0);
		expect(h.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(h.capacity.stats().leases).toBe(0);
	});

	it('schedules a new final pass after a view-interaction burst and after a D1 transition hides the tile', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		h.setRequest(witnessStageRequest(witness));
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);

		// Interaction burst: leave the base view (the tile hides), settle a pass there,
		// then return to the base pose. The base inputs must schedule a new final pass.
		const basePosition = h.camera.position.clone();
		const baseQuaternion = h.camera.quaternion.clone();
		h.camera.position.set(1.2, 2.1, 3.8);
		h.camera.lookAt(0, 0.65, 0);
		h.stage.frame();
		expect(h.stage.stats().shown).toBe(false);
		vi.advanceTimersByTime(REST_MS + 1);
		h.stage.frame();
		expect(h.jobs).toHaveLength(2);
		h.jobs[1]!.resolve(h.pass(h.jobs[1]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
		h.camera.position.copy(basePosition);
		h.camera.quaternion.copy(baseQuaternion);
		h.stage.frame();
		expect(h.stage.stats().shown).toBe(false);
		vi.advanceTimersByTime(REST_MS + 1);
		h.stage.frame();
		expect(h.jobs).toHaveLength(3);
		h.jobs[2]!.resolve(h.pass(h.jobs[2]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);

		// D1 transition: hiding the tile must clear the scheduling record so the same
		// serial/inputs returning can settle a new final pass.
		h.setSettled(null);
		h.stage.frame();
		expect(h.stage.stats().shown).toBe(false);
		h.setSettled({ serial: 1, sources, reflectance: [], labels: [] });
		h.stage.frame();
		vi.advanceTimersByTime(REST_MS + 1);
		h.stage.frame();
		expect(h.jobs).toHaveLength(4);
		h.jobs[3]!.resolve(h.pass(h.jobs[3]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.stats().shown).toBe(true);
	});

	it('lets the caustic controller observe a D1 transition while presentation fails closed', async () => {
		const witness = await loadStage3cWitness();
		const h = harness();
		h.setRequest(witnessStageRequest(witness));
		h.stage.frame();
		expect(h.stage.stats().caustic?.state).toBe('valid');
		expect(h.stage.stats().shown).toBe(false);
		const before = h.causticReads();

		// A D1 transition calls read so the controller stops obsolete work and keeps
		// its proof, but the binding never publishes a caustic layer while unsettled.
		h.setSettled(null);
		h.stage.frame();
		expect(h.causticReads()).toBe(before + 1);
		expect(h.stage.stats().shown).toBe(false);
		expect(h.stage.stats().caustic?.state).not.toBe('valid');

		// Settling again calls read and republishes the verified request.
		h.setSettled({ serial: 2, sources, reflectance: [], labels: [] });
		const afterHidden = h.causticReads();
		h.stage.frame();
		expect(h.causticReads()).toBe(afterHidden + 1);
		expect(h.stage.stats().caustic?.state).toBe('valid');
		h.stage.dispose();
	});

	it('withholds the tile fail-closed when GPU overlay capacity refuses pre-admission', async () => {
		const witness = await loadStage3cWitness();
		const h = harness({ capacity: createOpticalCapacity({ cpu: 10_000_000, gpu: 64 }) });
		h.setRequest(witnessStageRequest(witness));
		h.stage.frame();
		await h.settle();
		expect(h.jobs).toHaveLength(1);
		h.jobs[0]!.resolve(h.pass(h.jobs[0]!.job));
		await Promise.resolve();
		await Promise.resolve();
		expect(h.stage.overlay.visible).toBe(false);
		expect(h.stage.stats().shown).toBe(false);
		expect(h.stage.stats().textureBytes).toBe(0);
		expect(h.stage.stats().caustic?.state).toBe('withheld');
		expect(h.stage.stats().caustic?.reason).toBe('allocation-refused');
		expect(h.stage.stats().caustic?.labels).toEqual(expect.arrayContaining(['allocation-refused']));
		expect(h.stage.stats().caustic?.overlayBytes).toBe(0);
		expect(h.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(h.capacity.stats().leases).toBe(0);
	});

	it('isolates a detached Preview stage from the Stage caustic overlay and camera', async () => {
		const witness = await loadStage3cWitness();
		const client = { epoch: () => EPOCH } as TraceClient;
		const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
		camera.position.set(0, 1.75, 3.4);
		camera.lookAt(0, 0.65, 0);
		camera.updateMatrixWorld();
		const stageScene = new Scene();
		const previewScene = new Scene();
		const settled: D1Settled = { serial: 1, sources, reflectance: [], labels: [] };
		const capacity = createOpticalCapacity();
		const stage = createG3Stage({
			client,
			scene: () => stageScene,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => [32, 24],
			caustic: {
				surface: 'stage',
				capacity,
				read: () => witnessStageRequest(witness),
			},
			invalidate: () => {},
		});
		const preview = createG3Stage({
			client,
			scene: () => previewScene,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => [32, 24],
			invalidate: () => {},
		});
		stage.frame();
		preview.frame();
		expect(stageScene.children).toContain(stage.overlay);
		expect(previewScene.children).not.toContain(stage.overlay);
		expect(previewScene.children).toContain(preview.overlay);
		expect(preview.stats().caustic).toBeUndefined();
		expect(preview.overlay.visible).toBe(false);
		stage.dispose();
		preview.dispose();
		expect(stageScene.children).not.toContain(stage.overlay);
		expect(previewScene.children).not.toContain(preview.overlay);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
	});
});
