/**
 * G4 Stage 6b WS2 · review regression tests.
 *
 * Covers retry backoff under per-frame observe, receiver refusal handling,
 * residency identity loss/replacement and time-sliced cooperative worker work
 * with pre-indexed receiver cell lookup. Receiver accounting and zero-upload
 * invalidation live in `stage-6b-ws2-production.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, DataUtils, Group, Mesh, MeshBasicMaterial } from 'three';
import { CAUSTIC_GENERATION_CONTRACT } from '$lib/render/g4/publication';
import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
import {
	createCausticNavigationStage,
	type CausticNavigationClient,
} from '$lib/render/g4/navigation-controller';
import {
	evaluateCausticNavigation,
	validateCausticNavigationPayload,
	type CausticNavigationBank,
	type CausticNavigationEvaluation,
	type CausticNavigationOutcome,
	type CausticNavigationRequest,
} from '$lib/render/g4/navigation-display';
import {
	findCausticQBindingForPoint,
	findReceiverCellForPoint,
} from '$lib/render/g4/q-receiver';
import { participants } from '$lib/render/skylight/participants';
import { displayPointKey } from '$lib/render/diffuse/display';
import {
	chartPosition,
	SURFACE_ORIGIN_OFFSET,
	type SurfaceChart,
	type SurfaceLayout,
} from '$lib/render/skylight/surface-layout';
import { createWs2Harness, ws2DisplayRequest } from './stage-6b-ws2-harness';
import { until } from './stage-6a-worker-harness';

type Deferred = {
	readonly job: CausticNavigationRequest;
	readonly signal?: AbortSignal;
	readonly resolve: (outcome: CausticNavigationOutcome) => void;
};

const flush = async () => {
	await Promise.resolve();
	await Promise.resolve();
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function controllerFixture(options: { residency?: () => string | null } = {}) {
	const pending: Deferred[] = [];
	const epoch = { project: 'ws2', source: 1, assets: 0, acceptance: 0 };
	const client: CausticNavigationClient = {
		causticNavigation: (job, signal) =>
			new Promise<CausticNavigationOutcome>((resolve) =>
				pending.push({ job, signal, resolve }),
			),
		residencyKey: options.residency ?? (() => 'realm:1:snapshot:1'),
	};
	let layout: {
		level: 'coarse' | 'fine';
		layoutKey: string;
		sites: CausticNavigationRequest['sites'];
		charts: CausticNavigationRequest['charts'];
	} = {
		level: 'coarse',
		layoutKey: 'coarse|1',
		sites: [],
		charts: null,
	};
	const installs: CausticNavigationBank[] = [];
	let clears = 0;
	let invalidations = 0;
	let refuse = false;
	const receiver = {
		installCausticNavigation(bank: CausticNavigationBank | null): boolean {
			if (bank && refuse) return false;
			if (bank) installs.push(bank);
			return true;
		},
		clearCausticNavigation() {
			clears++;
		},
	};
	const navigation = createCausticNavigationStage({
		client,
		receiver,
		display: () => layout,
		invalidate: () => invalidations++,
	});
	const generation = (id: string, epochKey: string) => ({
		contract: CAUSTIC_GENERATION_CONTRACT,
		generationId: id,
		epochKey,
		patchKeysDigest: 'digest',
		residentBytes: 1,
		providerAvailable: true,
		reflectance: [],
		readback: {
			domain: 'world',
			qualified: true,
			causticStatus: 'qualified',
			withholdReason: null,
			fieldStatus: 'measured',
			fieldBasisKey: 'basis',
			patchReturnAvailable: true,
			provenance: {},
		},
	});
	const request = (id: string, epochKey = 'e1') =>
		({
			candidate: { generation: generation(id, epochKey) },
			identity: {},
		}) as unknown as CausticStageRequest;
	const bank = (
		job: CausticNavigationRequest,
		overrides: Partial<CausticNavigationBank> = {},
	): CausticNavigationBank =>
		({
			level: job.level,
			layoutKey: job.layoutKey,
			generationId: job.generationId,
			epochKey: job.epochKey,
			irradiance: new Uint16Array(0),
			exponent: 0,
			surface: null,
			returnSurface: null,
			stats: {
				level: job.level,
				layoutKey: job.layoutKey,
				generationId: job.generationId,
				siteCount: 0,
				siteRays: 0,
				hitRays: 0,
				chartSamples: 0,
				mappedChartSamples: 0,
				unmappedChartSamples: 0,
				rawPeak: 0,
				returnPeak: 0,
				rawExponent: 0,
				returnDecode: 1,
				rawBytes: 0,
				returnBytes: 0,
				bytes: 0,
				zero: true,
			},
			labels: [],
			...overrides,
		}) as CausticNavigationBank;
	const published = (job: CausticNavigationRequest): CausticNavigationOutcome => ({
		status: 'published',
		epoch,
		generationId: job.generationId,
		layoutKey: job.layoutKey,
		level: job.level,
		epochKey: job.epochKey,
		bank: bank(job),
	});
	return {
		navigation,
		pending,
		epoch,
		request,
		published,
		bank,
		installs,
		clears: () => clears,
		invalidations: () => invalidations,
		setLayout(next: { level?: 'coarse' | 'fine'; layoutKey: string }) {
			if (next.level) layout = { ...layout, level: next.level };
			layout = { ...layout, layoutKey: next.layoutKey };
		},
		setRefuse(next: boolean) {
			refuse = next;
		},
	};
}

describe('Stage 6b WS2 · review regressions', () => {
	it('honors retry backoff under per-frame observe and restarts immediately only on target change', async () => {
		const fx = controllerFixture();
		try {
			fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(1);
			const first = fx.pending.shift()!;
			first.resolve({
				status: 'superseded',
				epoch: fx.epoch,
				reason: 'caustic-navigation-display-pending',
			});
			await flush();
			expect(fx.navigation.status().state).toBe('absent');
			expect(fx.navigation.status().reason).toBe('caustic-navigation-display-pending');
			expect(fx.navigation.status().requests).toBe(1);
			expect(fx.invalidations()).toBe(0);

			// Every-frame observe must not bypass the retry backoff or invalidate.
			for (let i = 0; i < 20; i++) fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(0);
			expect(fx.navigation.status().requests).toBe(1);
			expect(fx.invalidations()).toBe(0);

			await wait(260);
			expect(fx.navigation.status().requests).toBe(2);
			expect(fx.pending).toHaveLength(1);
			expect(fx.invalidations()).toBe(1);

			// A target change cancels the pending retry and dispatches at once.
			const second = fx.pending.shift()!;
			second.resolve({
				status: 'superseded',
				epoch: fx.epoch,
				reason: 'caustic-navigation-display-pending',
			});
			await flush();
			fx.setLayout({ layoutKey: 'coarse|2' });
			fx.navigation.observe(fx.request('g1'));
			expect(fx.navigation.status().requests).toBe(3);
			expect(fx.pending).toHaveLength(1);
			await wait(260);
			expect(fx.navigation.status().requests).toBe(3);
			const third = fx.pending.shift()!;
			third.resolve(fx.published(third.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			expect(fx.installs).toHaveLength(1);
		} finally {
			fx.navigation.dispose();
		}
	});

	it('keeps a refused receiver install absent and bounds retries before withholding', async () => {
		const fx = controllerFixture();
		try {
			fx.setRefuse(true);
			fx.navigation.observe(fx.request('g1'));
			const first = fx.pending.shift()!;
			first.resolve(fx.published(first.job));
			await flush();
			expect(fx.installs).toHaveLength(0);
			expect(fx.navigation.status().state).toBe('absent');
			expect(fx.navigation.status().reason).toBe('receiver-rejected');
			expect(fx.navigation.status().installs).toBe(0);
			expect(fx.navigation.status().installedKey).toBeNull();
			expect(fx.navigation.status().rejected).toBe(1);
			expect(fx.navigation.status().bytes).toBe(0);
			for (let i = 0; i < 5; i++) fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(0);

			await wait(260);
			expect(fx.navigation.status().requests).toBe(2);
			const second = fx.pending.shift()!;
			second.resolve(fx.published(second.job));
			await flush();
			expect(fx.navigation.status().rejected).toBe(2);
			expect(fx.navigation.status().state).toBe('absent');

			await wait(260);
			expect(fx.navigation.status().requests).toBe(3);
			const third = fx.pending.shift()!;
			third.resolve(fx.published(third.job));
			await flush();
			expect(fx.navigation.status().rejected).toBe(3);
			expect(fx.navigation.status().state).toBe('withheld');
			expect(fx.navigation.status().reason).toBe('receiver-rejected');
			expect(fx.navigation.status().withheld).toBe(1);
			expect(fx.navigation.status().installs).toBe(0);
			expect(fx.installs).toHaveLength(0);
			fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(0);
			expect(fx.navigation.status().requests).toBe(3);

			fx.setRefuse(false);
			fx.setLayout({ layoutKey: 'coarse|2' });
			fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(1);
			const fourth = fx.pending.shift()!;
			fourth.resolve(fx.published(fourth.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			expect(fx.installs).toHaveLength(1);
		} finally {
			fx.navigation.dispose();
		}
	});

	it('includes epoch, level and residency in the identity and backs off on in-flight residency change', async () => {
		let residency: string | null = 'r1';
		const fx = controllerFixture({ residency: () => residency });
		try {
			fx.navigation.observe(fx.request('g1'));
			expect(fx.pending).toHaveLength(1);
			const job1 = fx.pending.shift()!;
			// Residency lost while a request is in flight: abort, no install, no dispatch.
			residency = null;
			fx.navigation.observe(fx.request('g1'));
			expect(job1.signal?.aborted).toBe(true);
			expect(fx.navigation.status().state).toBe('absent');
			expect(fx.navigation.status().reason).toBe('residency-lost');
			expect(fx.pending).toHaveLength(0);
			job1.resolve(fx.published(job1.job));
			await flush();
			expect(fx.installs).toHaveLength(0);
			fx.navigation.observe(fx.request('g1'));
			expect(fx.navigation.status().requests).toBe(1);
			expect(fx.pending).toHaveLength(0);

			// Restored residency installs with the full identity key.
			residency = 'r2';
			fx.navigation.observe(fx.request('g1'));
			expect(fx.navigation.status().requests).toBe(2);
			const job2 = fx.pending.shift()!;
			job2.resolve(fx.published(job2.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			const installedKey = fx.navigation.status().installedKey ?? '';
			expect(installedKey).toContain('g1');
			expect(installedKey).toContain('e1');
			expect(installedKey).toContain('coarse');
			expect(installedKey).toContain('coarse|1');
			expect(installedKey).toContain('r2');

			// Residency loss while installed withdraws the bank synchronously.
			const clearsBefore = fx.clears();
			residency = null;
			fx.navigation.observe(fx.request('g1'));
			expect(fx.navigation.status().state).toBe('absent');
			expect(fx.navigation.status().reason).toBe('residency-lost');
			expect(fx.navigation.status().installedKey).toBeNull();
			expect(fx.clears()).toBe(clearsBefore + 1);

			// Residency changes while a request is in flight: its reply is
			// superseded and the replacement waits for the backoff timer.
			residency = 'r3';
			fx.navigation.observe(fx.request('g1'));
			expect(fx.navigation.status().requests).toBe(3);
			const job3 = fx.pending.shift()!;
			residency = 'r4';
			job3.resolve(fx.published(job3.job));
			await flush();
			expect(fx.installs).toHaveLength(1);
			expect(fx.navigation.status().state).toBe('absent');
			expect(fx.navigation.status().reason).toBe('residency-changed');
			expect(fx.navigation.status().requests).toBe(3);
			expect(fx.pending).toHaveLength(0);
			await wait(260);
			expect(fx.navigation.status().requests).toBe(4);
			const job4 = fx.pending.shift()!;
			job4.resolve(fx.published(job4.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			expect(fx.navigation.status().installedKey).toContain('r4');
			expect(fx.installs).toHaveLength(2);

			// Epoch change is a new identity: withdraw synchronously, then request.
			const clearsBeforeEpoch = fx.clears();
			fx.navigation.observe(fx.request('g1', 'e2'));
			expect(fx.navigation.status().installedKey).toBeNull();
			expect(fx.clears()).toBe(clearsBeforeEpoch + 1);
			expect(fx.navigation.status().requests).toBe(5);
			const job5 = fx.pending.shift()!;
			expect(job5.job.epochKey).toBe('e2');
			job5.resolve(fx.published(job5.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			expect(fx.navigation.status().installedKey).toContain('e2');
			expect(fx.navigation.status().installedKey).toContain('r4');

			// Level change is a new identity too.
			fx.setLayout({ level: 'fine', layoutKey: 'fine|5' });
			fx.navigation.observe(fx.request('g1', 'e2'));
			expect(fx.navigation.status().installedKey).toBeNull();
			expect(fx.navigation.status().requests).toBe(6);
			const job6 = fx.pending.shift()!;
			expect(job6.job.level).toBe('fine');
			expect(job6.job.layoutKey).toBe('fine|5');
			job6.resolve(fx.published(job6.job));
			await flush();
			expect(fx.navigation.status().state).toBe('installed');
			expect(fx.navigation.status().installedKey).toContain('fine');
			expect(fx.installs).toHaveLength(4);
		} finally {
			fx.navigation.dispose();
		}
	});

	it('time-slices a dense chart layout, matches naive lookup and stops cooperatively', async () => {
		const state = createWs2Harness();
		try {
			await state.settle({ display: ws2DisplayRequest('coarse') });
			for (let i = 0; i < 4; i++) state.frame();
			await until(() => state.controller.stats().published === 1, 'caustic publication');
			for (let i = 0; i < 6; i++) state.frame();
			await until(
				() => state.navigation.status().state === 'installed',
				'navigation bank installed',
			);
			const bank = state.installed()!;
			const inspection = state.worker().inspectGeneration(bank.generationId);
			if (!inspection) throw new Error('missing resident generation');
			const { readback, field, mesh, bindings } = inspection.payload;

			const width = 160;
			const height = 160;
			const chart: SurfaceChart = {
				anchor: [-0.6, 0, -0.6],
				normal: [0, 1, 0],
				edgeU: [1.2, 0, 0],
				edgeV: [0, 0, 1.2],
				rectangle: true,
				tangent: [1, 0, 0],
				inverseU: [1 / 1.2, 0, 0],
				inverseV: [0, 0, 1 / 1.2],
				width,
				height,
				offset: 0,
				cuts: [],
				key: 'dense|c0',
			};
			const layout: SurfaceLayout = {
				charts: [chart],
				ranges: Int32Array.from([0, 1]),
				samples: width * height,
				capacity: width * height,
				omitted: 0,
				trimmed: 0,
				coarseLevel: 0,
				pages: [],
			};
			const request: CausticNavigationRequest = {
				generationId: bank.generationId,
				epochKey: bank.epochKey,
				level: 'coarse',
				layoutKey: 'coarse|dense',
				sites: state.sites,
				charts: layout,
			};
			const syntheticField = {
				...field,
				cells: Object.fromEntries(
					Object.entries(field.cells).map(([id, cell]) => [
						id,
						{ ...cell, combinedValues: [0.5, 0.4, 0.3] },
					]),
				),
			};
			const payload = { ...inspection.payload, field: syntheticField };
			const raysFor = () => ({
				origin: [0, 0, 0] as [number, number, number],
				target: Int32Array.from([0]),
				indices: Int32Array.from([0]),
				distance: Float32Array.from([1]),
				transmission: new Map(),
			});
			const points = new Map<string, ReturnType<typeof raysFor>>();
			for (const site of state.sites)
				if (site) points.set(displayPointKey('coarse', site, null), raysFor());
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++)
					points.set(displayPointKey('coarse', chartPosition(chart, x, y), chart.normal), raysFor());
			const display = {
				state: { points },
				set: { patches: readback.ordinary.patches.keys.map((key) => ({ key })) },
			};
			const offset = [
				chart.normal[0] * SURFACE_ORIGIN_OFFSET,
				chart.normal[1] * SURFACE_ORIGIN_OFFSET,
				chart.normal[2] * SURFACE_ORIGIN_OFFSET,
			];
			let expectedMapped = 0;
			for (let y = 0; y < height; y++)
				for (let x = 0; x < width; x++) {
					const sampled = chartPosition(chart, x, y);
					const point = [
						sampled[0] - offset[0]!,
						sampled[1] - offset[1]!,
						sampled[2] - offset[2]!,
					] as [number, number, number];
					const match = findCausticQBindingForPoint(bindings, point);
					if (!match) continue;
					const cell = findReceiverCellForPoint(mesh, match.binding, match.point);
					if (cell) expectedMapped++;
				}
			expect(expectedMapped).toBeGreaterThan(0);

			const pauseTimes: number[] = [];
			const started = performance.now();
			const outcome = await evaluateCausticNavigation({
				request,
				payload: payload as CausticNavigationEvaluation['payload'],
				display: display as unknown as CausticNavigationEvaluation['display'],
				epoch: state.queries.epoch(),
				isLive: () => ({ live: true }),
				shouldStop: () => false,
				pause: async () => {
					pauseTimes.push(performance.now());
				},
			} as CausticNavigationEvaluation);
			expect(outcome.status).toBe('published');
			if (outcome.status !== 'published') return;
			expect(outcome.bank.stats.chartSamples).toBe(width * height);
			expect(outcome.bank.stats.mappedChartSamples).toBe(expectedMapped);
			expect(pauseTimes.length).toBeGreaterThanOrEqual(2);
			let maxSlice = pauseTimes.length > 0 ? pauseTimes[0]! - started : 0;
			for (let i = 1; i < pauseTimes.length; i++)
				maxSlice = Math.max(maxSlice, pauseTimes[i]! - pauseTimes[i - 1]!);
			expect(maxSlice).toBeLessThan(100);
			const surface = outcome.bank.surface!;
			let decodedRaw = 0;
			for (let i = 0; i < surface.values.length; i += 4) {
				const value = DataUtils.fromHalfFloat(surface.values[i]!) * surface.decode;
				if (value > 1e-6) {
					decodedRaw = value;
					break;
				}
			}
			expect(decodedRaw).toBeGreaterThan(0);
			expect(Math.abs(decodedRaw - 0.5)).toBeLessThanOrEqual(0.01);

			let pauses = 0;
			const cancelled = await evaluateCausticNavigation({
				request,
				payload: payload as CausticNavigationEvaluation['payload'],
				display: display as unknown as CausticNavigationEvaluation['display'],
				epoch: state.queries.epoch(),
				isLive: () => ({ live: true }),
				shouldStop: () => pauses >= 2,
				pause: async () => {
					pauses++;
				},
			} as CausticNavigationEvaluation);
			expect(cancelled.status).toBe('cancelled');
			expect(pauses).toBeGreaterThanOrEqual(2);

			// D1 solves no patch under glass. Light through the glass still shows there; none returns.
			const withoutPatches = (underDielectric: boolean) =>
				evaluateCausticNavigation({
					request,
					payload: {
						...payload,
						bindings: bindings.map((binding) => ({ ...binding, patchKey: `${binding.patchKey}~glass~x`, underDielectric })),
					} as CausticNavigationEvaluation['payload'],
					display: display as unknown as CausticNavigationEvaluation['display'],
					epoch: state.queries.epoch(),
					isLive: () => ({ live: true }),
					shouldStop: () => false,
					pause: async () => {},
				} as CausticNavigationEvaluation);
			const glassed = await withoutPatches(true);
			expect(glassed).toMatchObject({ status: 'published' });
			if (glassed.status !== 'published') return;
			expect(glassed.bank.stats.mappedChartSamples).toBe(expectedMapped);
			expect(glassed.bank.surface!.values).toEqual(surface.values);
			expect(await withoutPatches(false)).toMatchObject({ reason: 'patch-key-mismatch' });
		} finally {
			state.dispose();
		}
	}, 60_000);
	it('keeps the renderer-owned G3 overlay out of capture participants', () => {
		const root = new Group();
		const body = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
		const overlay = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
		overlay.userData.g3Overlay = true;
		root.add(body, overlay);
		const entries = participants([root]);
		expect(entries).toHaveLength(1);
		expect(entries[0]!.mesh).toBe(body);
	});

	it('scales readback negation tolerance and enforces the certified D1 bound', () => {
		const empty = [0, 0, 0] as const;
		const fixture = (options: {
			readonly exitance?: number;
			readonly total?: readonly number[];
			readonly bounce?: readonly number[];
			readonly firstResponse?: readonly number[];
			readonly bound?: number;
			readonly certificate?: unknown;
			/** Three signed numbers that stand for a spectrum, not red, green and blue. */
			readonly spectral?: boolean;
		} = {}) => {
			const channels = 3;
			const ordinary = new Float64Array(channels).fill(options.exitance ?? 1);
			const combined = new Float64Array(channels).fill(options.exitance ?? 1);
			const total = new Float64Array(options.total ?? empty);
			const bounce = new Float64Array(options.bounce ?? empty);
			const firstResponse = new Float64Array(options.firstResponse ?? empty);
			const certificate =
				options.certificate === undefined
					? {
							kind: 'd1-physical',
							residual: 0,
							bound: options.bound ?? 0,
							contraction: 0.5,
							status: 'converged',
							quality: 'qualified',
						}
					: options.certificate;
			const payload = {
				readback: {
					domain: 'world',
					causticStatus: 'qualified',
					qualified: true,
					provenance: {
						basisKey: 'basis',
						fieldStatus: 'measured',
						...(certificate === null ? {} : { d1Certificate: certificate }),
					},
					ordinary: { patches: { keys: ['p'], exitance: ordinary } },
					combined: { patches: { exitance: combined } },
					caustic: { patches: { firstResponse, total, bounce } },
				},
				field: {
					status: 'measured',
					basisKey: 'basis',
					dimension: 3,
					...(options.spectral ? { channelSignedness: [true, true, true] } : {}),
				},
				mesh: { cells: [] },
				bindings: [{}],
			};
			return validateCausticNavigationPayload(
				payload as never,
				{ layoutKey: 'coarse|1', level: 'coarse', sites: [] } as never,
				{ project: 'ws2', source: 1, assets: 0, acceptance: 0 } as never,
			);
		};

		// Cancellation error scales with the ordinary/combined exitance magnitude.
		expect(fixture({ exitance: 1e12, total: [-500, 0, 0] })).toBeNull();
		expect(fixture({ exitance: 1e12, total: [0, -2000, 0] })).toBe(
			'invalid-caustic-navigation-total',
		);
		expect(fixture({ exitance: 1e12, bounce: [-500, 0, 0] })).toBeNull();
		expect(fixture({ exitance: 1e12, bounce: [0, 0, -2000] })).toBe(
			'invalid-caustic-navigation-bounce',
		);

		// The certified D1 bound is doubled to cover both the ordinary baseline
		// and the combined solve; -0.015 passes only with the factor of two.
		expect(fixture({ bound: 0.01, bounce: [-0.015, 0, 0] })).toBeNull();
		expect(fixture({ bound: 0.01, bounce: [-0.025, 0, 0] })).toBe(
			'invalid-caustic-navigation-bounce',
		);
		expect(fixture({ bound: 0.01, total: [-0.015, 0, 0] })).toBeNull();

		// Spectral light has the same tolerance on its luminance: one patch that a rounding error made
		// darker than black once took away all the light of a World.
		const spectral = true;
		expect(fixture({ spectral, bounce: [-2.7755575615628914e-17, 0, 0] })).toBeNull();
		expect(fixture({ spectral, total: [0, -1e-10, 0] })).toBeNull();
		expect(fixture({ spectral, exitance: 1e12, bounce: [0, -500, 0] })).toBeNull();
		expect(fixture({ spectral, bound: 0.01, bounce: [0, -0.015, 0] })).toBeNull();
		expect(fixture({ spectral, bound: 0.01, bounce: [0, -0.04, 0] })).toBe(
			'invalid-caustic-navigation-bounce',
		);
		expect(fixture({ spectral, total: [0, -1e-6, 0] })).toBe('invalid-caustic-navigation-total');
		// A colour outside the display's is no error, as long as it shines.
		expect(fixture({ spectral, bounce: [-0.1, 1, 0] })).toBeNull();

		// Missing, non-physical or non-finite certificates do not widen tolerance.
		for (const bound of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(fixture({ bound, bounce: [-0.015, 0, 0] })).toBe(
				'invalid-caustic-navigation-bounce',
			);
		}
		expect(fixture({ certificate: null, bounce: [-0.015, 0, 0] })).toBe(
			'invalid-caustic-navigation-bounce',
		);
		expect(
			fixture({
				certificate: { kind: 'explicit-no-d1', route: 'studio-no-d1', fieldStatus: 'measured' },
				bounce: [-0.015, 0, 0],
			}),
		).toBe('invalid-caustic-navigation-bounce');
		expect(fixture({ total: [Number.NaN, 0, 0] })).toBe('invalid-caustic-navigation-total');
	});
});
