/**
 * G4 Stage 6b WS2 · production-path evidence for raster navigation illumination.
 *
 * The production optical client, coordinator, scene host, caustic controller,
 * publication binding, G3 stage frame hook and navigation controller run
 * through the real bounded worker payload boundary (encoded/decoded per
 * request and page) using the in-process production harness. The display
 * layout uses the LF chart/site layout contract with a real caustic generation
 * and real D1 retained display rays. This is CPU/worker-boundary evidence, not
 * a WebGPU/M2 hardware qualification.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataUtils, PerspectiveCamera, Scene } from 'three';
import { createTransportShadingMemo } from '$lib/render/transport/shading';
import type { TraceClient } from '$lib/render/transport/stage';
import type { TraceJob } from '$lib/render/transport/host';
import { createG3Stage } from '$lib/render/transport/stage';
import { createSkylightReceiver } from '$lib/render/skylight/receiver';
import {
	chartPosition,
	MAX_CHART_CUTS,
	MAX_SURFACE_CHARTS,
	SURFACE_BANKS,
	SURFACE_NORMALS,
	SURFACE_ORIGIN_OFFSET,
	type SurfaceChart,
} from '$lib/render/skylight/surface-layout';
import { surfaceFieldBytes } from '$lib/render/skylight/surface-epoch';
import {
	ATLAS_COLUMNS,
	paddedOctTile,
	IRRADIANCE_SIZE,
	MAX_SITES,
	DIRECTION_COUNT,
	atlasDimensions,
} from '$lib/render/skylight/sampling';
import { CAUSTIC_GENERATION_CONTRACT } from '$lib/render/g4/publication';
import { projectSpectralDisplay } from '$lib/render/g4/spectral-contract';
import {
	createCausticNavigationStage,
	causticNavigationSource,
} from '$lib/render/g4/navigation-controller';
import {
	evaluateCausticNavigation,
	type CausticNavigationBank,
	type CausticNavigationEvaluation,
	type CausticNavigationOutcome,
	type CausticNavigationRequest,
} from '$lib/render/g4/navigation-display';
import { displayPointKey } from '$lib/render/diffuse/display';
import {
	findCausticQBindingForPoint,
	findReceiverCellForPoint,
} from '$lib/render/g4/q-receiver';
import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
import { createWs2Harness, ws2DisplayRequest, type Ws2Harness } from './stage-6b-ws2-harness';
import { until } from './stage-6a-worker-harness';

afterEach(() => {
	vi.unstubAllGlobals();
});

type Transfer = {
	requests: number;
	requestBytes: number;
	responseBytes: number;
	pages: number;
	requestSchemaBytes: number;
	responseSchemaBytes: number;
};

function transferOf(state: Ws2Harness, producer: string): Transfer {
	const transfers = state.queries.stats().transfers as Record<string, Transfer>;
	return (
		transfers[producer] ?? {
			requests: 0,
			requestBytes: 0,
			responseBytes: 0,
			pages: 0,
			requestSchemaBytes: 0,
			responseSchemaBytes: 0,
		}
	);
}

function chartPoint(chart: SurfaceChart, x: number, y: number): [number, number, number] {
	const p = chartPosition(chart, x, y);
	return [
		p[0] - chart.normal[0] * SURFACE_ORIGIN_OFFSET,
		p[1] - chart.normal[1] * SURFACE_ORIGIN_OFFSET,
		p[2] - chart.normal[2] * SURFACE_ORIGIN_OFFSET,
	];
}

function decodeHalf(values: Uint16Array, index: number, decode: number): number {
	return DataUtils.fromHalfFloat(values[index]!) * decode;
}

/** Build the navigation request from the current verified generation and layout. */
function navigationJob(state: Ws2Harness): CausticNavigationRequest {
	const request = state.controller.read();
	if (!request || !('generation' in request.candidate))
		throw new Error('expected a verified resident generation');
	const source = causticNavigationSource(request, state.layout());
	if (!source) throw new Error('expected a qualified navigation source');
	return {
		generationId: source.generationId,
		epochKey: source.epochKey,
		level: source.level,
		layoutKey: source.layoutKey,
		sites: source.sites,
		charts: source.charts,
	};
}

function g3Harness(
	state: Ws2Harness,
	options: {
		readonly onCaustic?: (request: CausticStageRequest | null) => void;
	} = {},
) {
	const camera = new PerspectiveCamera(45, 1.5, 0.1, 50);
	camera.position.set(1.5, 1.6, 2.2);
	camera.lookAt(0, 0.4, 0);
	camera.updateMatrixWorld(true);
	const world = new Scene();
	let traceCalls = 0;
	const client: TraceClient = {
		epoch: () => state.queries.epoch(),
		trace: () => {
			traceCalls++;
			return new Promise<never>(() => {});
		},
		stats: () => ({ install: state.queries.stats().install }),
	};
	const stage = createG3Stage({
		client,
		scene: () => world,
		camera: () => camera,
		roots: () => [state.root],
		settled: () => state.d1Settled(),
		size: () => [48, 32],
		caustic: { surface: 'stage', read: () => state.controller.read() },
		invalidate: () => {},
		shadingMemo: createTransportShadingMemo(),
		...(options.onCaustic ? { onCaustic: options.onCaustic } : {}),
	});
	return { stage, camera, traceCalls: () => traceCalls };
}

describe('Stage 6b WS2 · production raster navigation illumination', () => {
	it('publishes a navigation bank over the worker boundary with Q × response once parity and stays valid during camera motion', async () => {
		// The accepted Q × response parity below is the RGB reference identity;
		// pin the labelled RGB comparison control for it. The production-default
		// spectral-first navigation path (signed field projection) runs in the
		// invalidation test and asserts its spectral-first labels.
		const state = createWs2Harness({ spectral: 'rgb-control' });
		let stage: ReturnType<typeof g3Harness>['stage'] | null = null;
		try {
			expect(Array.isArray(state.charts.charts[0]!.cuts)).toBe(true);
			await state.settle({ display: ws2DisplayRequest('coarse') });
			const g3 = g3Harness(state, { onCaustic: (request) => state.navigation.observe(request) });
			stage = g3.stage;
			// The real G3 frame hook reads the controller and reports the observation.
			for (let i = 0; i < 4; i++) stage.frame();
			await until(() => state.controller.stats().published === 1, 'caustic publication');
			const installStarted = performance.now();
			while (
				state.navigation.status().state !== 'installed' &&
				performance.now() - installStarted < 10_000
			) {
				if (state.navigation.status().state === 'withheld')
					throw new Error(`withheld: ${state.navigation.status().reason}`);
				stage.frame();
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			await until(
				() => state.navigation.status().state === 'installed',
				'navigation bank installed',
			);
			const bank = state.installed();
			expect(bank).not.toBeNull();
			if (!bank) return;
			expect(bank.layoutKey).toBe('coarse|1');
			expect(bank.level).toBe('coarse');
			expect(bank.generationId).toBe(state.controller.stats().generationId);
			expect(state.installs).toHaveLength(1);
			expect(bank.stats.chartSamples).toBe(24);
			expect(bank.stats.mappedChartSamples).toBeGreaterThan(0);
			expect(bank.stats.mappedChartSamples + bank.stats.unmappedChartSamples).toBe(24);
			expect(bank.stats.siteCount).toBe(3);
			expect(bank.stats.hitRays).toBeGreaterThan(0);
			expect(bank.stats.siteRays).toBeGreaterThan(0);
			expect(bank.stats.bytes).toBeGreaterThan(0);
			expect(bank.labels).toContain('raw-local-irradiance');
			expect(bank.labels).toContain('already-reflected-return');

			const inspection = state.worker().inspectGeneration(bank.generationId);
			expect(inspection).not.toBeNull();
			if (!inspection) return;
			const { readback, field, mesh, bindings } = inspection.payload;
			const causticPatches = readback.caustic.patches!;
			const ordinaryPatches = readback.ordinary.patches;
			expect(causticPatches.bounce.length).toBe(3 * ordinaryPatches.keys.length);
			const spectralFirst = Array.isArray(field.channelSignedness) && field.channelSignedness.some(Boolean);
			const displayLane = (values: ArrayLike<number>, offset: number, lane: number): number => {
				if (!spectralFirst) return values[offset + lane]!;
				const projected = projectSpectralDisplay([
					values[offset]!,
					values[offset + 1]!,
					values[offset + 2]!,
				]);
				return projected.status === 'feasible' && projected.projectedRgb
					? projected.projectedRgb[lane]!
					: Number.NaN;
			};

			let mapped = 0;
			let nonzeroSamples = 0;
			let productionReturnPositive = 0;
			let expectedRawPeak = 0;
			let expectedReturnPeak = 0;
			const surface = bank.surface!;
			const retSurface = bank.returnSurface!;
			expect(surface).not.toBeNull();
			expect(retSurface).not.toBeNull();
			for (const chart of state.charts.charts) {
				for (let y = 0; y < chart.height; y++)
					for (let x = 0; x < chart.width; x++) {
						const point = chartPoint(chart, x, y);
						const match = findCausticQBindingForPoint(bindings, point);
						const sample = chart.offset + y * chart.width + x;
						if (!match) continue;
						const cell = findReceiverCellForPoint(mesh, match.binding, match.point);
						expect(cell).not.toBeNull();
						if (!cell) continue;
						const fieldCell = field.cells[cell.cellId]!;
						const patchIndex = ordinaryPatches.keys.indexOf(match.binding.patchKey);
						expect(patchIndex).toBeGreaterThanOrEqual(0);
						mapped++;
						const rho = [
							ordinaryPatches.rho[patchIndex * 3]!,
							ordinaryPatches.rho[patchIndex * 3 + 1]!,
							ordinaryPatches.rho[patchIndex * 3 + 2]!,
						];
						const rawIndex = 4 * (SURFACE_NORMALS * sample + 4);
						for (let c = 0; c < 3; c++) {
							const rawExpected = displayLane(fieldCell.combinedValues, 0, c);
							const returnExpected = displayLane(causticPatches.bounce, patchIndex * 3, c) / Math.PI;
							if (rawExpected > 1e-9) nonzeroSamples++;
							if (returnExpected > 1e-12) productionReturnPositive++;
							expectedRawPeak = Math.max(expectedRawPeak, rawExpected);
							expectedReturnPeak = Math.max(expectedReturnPeak, returnExpected);
							// Every oriented normal carries the same local value at this texel.
							for (let n = 0; n < SURFACE_NORMALS; n++) {
								const at = 4 * (SURFACE_NORMALS * sample + n) + c;
								const rawDecoded = decodeHalf(surface.values, at, surface.decode);
								const retDecoded = decodeHalf(
									retSurface.values,
									at,
									retSurface.decode,
								);
								expect(Math.abs(rawDecoded - rawExpected)).toBeLessThanOrEqual(
									Math.max(1e-9, rawExpected * 3e-3),
								);
								expect(Math.abs(retDecoded - returnExpected)).toBeLessThanOrEqual(
									Math.max(1e-9, returnExpected * 3e-3),
								);
							}
							// Q × local response once: raw local irradiance takes the material
							// direct response `rho/π` and the return radiance is added once.
							const raw = decodeHalf(surface.values, rawIndex + c, surface.decode);
							const ret = decodeHalf(retSurface.values, rawIndex + c, retSurface.decode);
							const raster = (raw * rho[c]!) / Math.PI + ret;
							const qReceiver =
								(rho[c]! * rawExpected + returnExpected * Math.PI) / Math.PI;
							expect(Math.abs(raster - qReceiver)).toBeLessThanOrEqual(
								Math.max(1e-8, Math.abs(qReceiver) * 5e-3),
							);
							if (displayLane(causticPatches.bounce, patchIndex * 3, c) > 1e-6)
								expect(
									Math.abs(raster - (raw * rho[c]! + ret * rho[c]!) / Math.PI),
								).toBeGreaterThan(0);
						}
					}
			}
			expect(mapped).toBe(bank.stats.mappedChartSamples);
			expect(mapped).toBe(24);
			expect(bank.stats.chartSamples).toBe(24);
			expect(nonzeroSamples).toBeGreaterThan(0);
			expect(productionReturnPositive).toBeGreaterThan(0);
			expect(bank.stats.returnPeak).toBeGreaterThan(0);
			expect(bank.stats.rawPeak).toBeGreaterThanOrEqual(expectedRawPeak - 1e-12);
			expect(bank.stats.returnPeak).toBeGreaterThanOrEqual(expectedReturnPeak - 1e-12);
			expect(bank.stats.rawPeak).toBeGreaterThan(0);
			// Multi-diffuse production result: the floor chart carries raw local
			// irradiance, while the diffuse wall chart carries nonzero return.
			const floorChart = state.charts.charts[0]!;
			const wallChart = state.charts.charts[1]!;
			let floorRawPositive = 0;
			for (let y = 0; y < floorChart.height; y++)
				for (let x = 0; x < floorChart.width; x++) {
					const sample = floorChart.offset + y * floorChart.width + x;
					const at = 4 * (SURFACE_NORMALS * sample + 4);
					for (let c = 0; c < 3; c++)
						if (decodeHalf(surface.values, at + c, surface.decode) > 1e-9)
							floorRawPositive++;
				}
			let wallReturnPositive = 0;
			for (let y = 0; y < wallChart.height; y++)
				for (let x = 0; x < wallChart.width; x++) {
					const sample = wallChart.offset + y * wallChart.width + x;
					const at = 4 * (SURFACE_NORMALS * sample + 4);
					for (let c = 0; c < 3; c++)
						if (decodeHalf(retSurface.values, at + c, retSurface.decode) > 1e-12)
							wallReturnPositive++;
				}
			expect(floorRawPositive).toBeGreaterThan(0);
			expect(wallReturnPositive).toBeGreaterThan(0);

			// Site lattice values decode finite and nonnegative (the 8×10×10 padded
			// site tile holds one 3-channel local irradiance per direction texel).
			const is = IRRADIANCE_SIZE + 2;
			const tileNormals = paddedOctTile(IRRADIANCE_SIZE);
			const siteDecoded: number[] = [];
			for (let site = 0; site < state.sites.length; site++) {
				if (!state.sites[site]) continue;
				for (let texel = 0; texel < tileNormals.length; texel++) {
					const row = Math.floor(site / 16);
					const col = site % 16;
					const tileX = col * is;
					const tileY = row * is;
					const tx = texel % is;
					const ty = Math.floor(texel / is);
					const at = 4 * ((tileY + ty) * 16 * is + (tileX + tx));
					for (let c = 0; c < 3; c++) {
						const value = decodeHalf(bank.irradiance, at + c, 2 ** -bank.exponent);
						expect(Number.isFinite(value)).toBe(true);
						expect(value).toBeGreaterThanOrEqual(0);
						siteDecoded.push(value);
					}
				}
			}
			expect(siteDecoded.length).toBe(3 * 64 * 3);
			expect(Math.max(...siteDecoded)).toBeGreaterThan(0);

			// Return-channel parity with a nonzero reflected return: reuse the
			// qualified production payload, replace the (numerically zero) bounce
			// with a positive patch return and evaluate the same production path.
			const ordinaryKeys = ordinaryPatches.keys;
			const patchedBounce = new Float64Array(3 * ordinaryKeys.length);
			const patchedTotal = new Float64Array(3 * ordinaryKeys.length);
			for (let i = 0; i < ordinaryKeys.length; i++)
				for (let c = 0; c < 3; c++) {
					const value = 0.25 + i * 0.001 + c * 0.05;
					patchedBounce[i * 3 + c] = value;
					patchedTotal[i * 3 + c] = readback.caustic.patches!.firstResponse[i * 3 + c]! + value;
				}
			const syntheticField = {
				...field,
				cells: Object.fromEntries(
					Object.entries(field.cells).map(([id, cell]) => [
						id,
						{ ...cell, combinedValues: [0.5, 0.4, 0.3] },
					]),
				),
			};
			const syntheticPayload = {
				...inspection.payload,
				field: syntheticField,
				readback: {
					...readback,
					caustic: {
						...readback.caustic,
						patches: {
							...readback.caustic.patches!,
							bounce: patchedBounce,
							total: patchedTotal,
						},
					},
				},
			};
			const syntheticRequest: CausticNavigationRequest = {
				generationId: bank.generationId,
				epochKey: bank.epochKey,
				level: 'coarse',
				layoutKey: 'coarse|synthetic',
				sites: state.sites,
				charts: state.charts,
			};
			const raysFor = () => ({
				origin: [0, 0, 0] as [number, number, number],
				target: Int32Array.from([0]),
				indices: Int32Array.from([0]),
				distance: Float32Array.from([1]),
			});
			const points = new Map<string, ReturnType<typeof raysFor>>();
			for (const site of state.sites)
				if (site) points.set(displayPointKey('coarse', site, null), raysFor());
			for (const c of state.charts.charts)
				for (let y = 0; y < c.height; y++)
					for (let x = 0; x < c.width; x++)
						points.set(
							displayPointKey('coarse', chartPosition(c, x, y), c.normal),
							raysFor(),
						);
			const syntheticDisplay = {
				state: { points },
				set: { patches: ordinaryKeys.map((key) => ({ key })) },
			} as unknown as CausticNavigationEvaluation['display'];
			const returnOutcome = await evaluateCausticNavigation({
				request: syntheticRequest,
				payload: syntheticPayload,
				display: syntheticDisplay,
				epoch: state.queries.epoch(),
				isLive: () => ({ live: true }),
				shouldStop: () => false,
				pause: async () => {},
			} as unknown as CausticNavigationEvaluation);
			expect(returnOutcome.status).toBe('published');
			if (returnOutcome.status !== 'published') return;
			expect(returnOutcome.bank.stats.returnPeak).toBeGreaterThan(0);
			expect(returnOutcome.bank.stats.zero).toBe(false);
			// Site integration applies the same fog transmittance as the D1 display
			// radiance: one unit chord at density 0.7 attenuates by exp(-0.7).
			const foggedDisplay = {
				...syntheticDisplay,
				state: {
					...(syntheticDisplay as unknown as { state: Record<string, unknown> }).state,
					fog: [
						{
							id: 'ws2-fog',
							center: [0, 0, 0],
							halfSize: [100, 100, 100],
							yaw: 0,
							density: 0.7,
							albedo: [0, 0, 0],
							g: 0,
						},
					],
				},
			} as unknown as CausticNavigationEvaluation['display'];
			const fogOutcome = await evaluateCausticNavigation({
				request: syntheticRequest,
				payload: syntheticPayload,
				display: foggedDisplay,
				epoch: state.queries.epoch(),
				isLive: () => ({ live: true }),
				shouldStop: () => false,
				pause: async () => {},
			} as unknown as CausticNavigationEvaluation);
			expect(fogOutcome.status).toBe('published');
			if (fogOutcome.status !== 'published') return;
			let fogCompared = 0;
			const fogBaseDecode = 2 ** -returnOutcome.bank.exponent;
			const fogDecode = 2 ** -fogOutcome.bank.exponent;
			for (let i = 0; i < returnOutcome.bank.irradiance.length; i += 4) {
				const base = decodeHalf(returnOutcome.bank.irradiance, i, fogBaseDecode);
				if (base <= 1e-6) continue;
				const fogged = decodeHalf(fogOutcome.bank.irradiance, i, fogDecode);
				expect(fogged / base).toBeCloseTo(Math.exp(-0.7), 2);
				fogCompared++;
			}
			expect(fogCompared).toBeGreaterThan(0);
			const returnSurface = returnOutcome.bank.returnSurface!;
			const rawSurface = returnOutcome.bank.surface!;
			const sampleChart = state.charts.charts[0]!;
			let distinguished = 0;
			for (let y = 0; y < sampleChart.height; y++)
				for (let x = 0; x < sampleChart.width; x++) {
					const point = chartPoint(sampleChart, x, y);
					const match = findCausticQBindingForPoint(bindings, point);
					if (!match) continue;
					const cell = findReceiverCellForPoint(mesh, match.binding, match.point);
					if (!cell) continue;
					const fieldCell = syntheticField.cells[cell.cellId]!;
					const patchIndex = ordinaryKeys.indexOf(match.binding.patchKey);
					const sample = sampleChart.offset + y * sampleChart.width + x;
					const at = 4 * (SURFACE_NORMALS * sample + 0);
					const raw = [0, 1, 2].map((c) =>
						decodeHalf(rawSurface.values, at + c, rawSurface.decode),
					);
					const ret = [0, 1, 2].map((c) =>
						decodeHalf(returnSurface.values, at + c, returnSurface.decode),
					);
					for (let c = 0; c < 3; c++) {
						const expectedReturn = patchedBounce[patchIndex * 3 + c]! / Math.PI;
						const expectedRaw = fieldCell.combinedValues[c]!;
						const rho = ordinaryPatches.rho[patchIndex * 3 + c]!;
						expect(Math.abs(ret[c]! - expectedReturn)).toBeLessThanOrEqual(
							Math.max(1e-9, expectedReturn * 3e-3),
						);
						expect(Math.abs(raw[c]! - expectedRaw)).toBeLessThanOrEqual(
							Math.max(1e-9, expectedRaw * 3e-3),
						);
						const once = (raw[c]! * rho) / Math.PI + ret[c]!;
						const receiver =
							(rho * fieldCell.combinedValues[c]! + patchedBounce[patchIndex * 3 + c]!) /
							Math.PI;
						const twice = (raw[c]! * rho + ret[c]! * rho) / Math.PI;
						expect(Math.abs(once - receiver)).toBeLessThanOrEqual(
							Math.max(1e-8, Math.abs(receiver) * 5e-3),
						);
						if (Math.abs(once - twice) > 1e-6) distinguished++;
					}
				}
			expect(distinguished).toBeGreaterThan(0);

			// Camera motion: change the view over many frames. No new navigation
			// request, no new D1/G4 work and the installed world-space bank persists.
			const navRequests = transferOf(state, 'g4-caustic-navigation').requests;
			const d1Requests = transferOf(state, 'd1-diffuse').requests;
			const causticRequests = transferOf(state, 'g4-caustic').requests;
			const publishedBefore = state.controller.stats().published;
			const traceBeforeMotion = g3.traceCalls();
			for (let i = 0; i < 12; i++) {
				g3.camera.position.set(1.5 + i * 0.05, 1.6 + (i % 3) * 0.04, 2.2 - i * 0.03);
				g3.camera.lookAt(0, 0.4, 0);
				g3.camera.updateMatrixWorld(true);
				stage.frame();
			}
			await new Promise((resolve) => setTimeout(resolve, 5));
			expect(transferOf(state, 'g4-caustic-navigation').requests).toBe(navRequests);
			expect(transferOf(state, 'd1-diffuse').requests).toBe(d1Requests);
			expect(transferOf(state, 'g4-caustic').requests).toBe(causticRequests);
			expect(state.controller.stats().published).toBe(publishedBefore);
			expect(g3.traceCalls()).toBe(traceBeforeMotion);
			expect(state.installs).toHaveLength(1);
			expect(state.installed()).toBe(bank);
			expect(state.navigation.status().state).toBe('installed');

			// Display layout change: the old bank is withdrawn synchronously in the
			// observe frame (before any new result) and the new layout installs.
			state.setLayout({ layoutKey: 'coarse|2' });
			stage.frame();
			expect(state.installed()).toBeNull();
			expect(state.navigation.status().state).toBe('pending');
			await until(
				() =>
					state.navigation.status().state === 'installed' &&
					state.installed()?.layoutKey === 'coarse|2',
				'new display layout navigation bank',
			);
			expect(state.installs).toHaveLength(2);
			expect(state.installs[1]!.layoutKey).toBe('coarse|2');
			expect(state.installs[1]!.generationId).toBe(bank.generationId);

			// A fine-level layout has no retained fine display rays yet: the worker
			// fails closed (stale-layout) and never installs a mismatched bank.
			state.setLayout({ level: 'fine', layoutKey: 'fine|3' });
			stage.frame();
			expect(state.installed()).toBeNull();
			await until(
				() =>
					state.navigation.status().state === 'withheld' &&
					state.navigation.status().reason === 'stale-layout',
				'layout mismatch withheld',
			);
			expect(state.installs).toHaveLength(2);
			expect(state.installed()).toBeNull();
			expect(state.navigation.status().bytes).toBe(0);

			// Worker-boundary fail-closed for an unknown generation or epoch.
			const validJob = navigationJob(state);
			const unknown = await state.queries.causticNavigation({
				...validJob,
				layoutKey: 'coarse|3',
				level: 'coarse',
				generationId: 'missing-generation',
			});
			expect(unknown.status).toBe('withheld');
			if (unknown.status === 'withheld') expect(unknown.reason).toBe('generation-not-resident');
			const staleEpoch = await state.queries.causticNavigation({
				...validJob,
				layoutKey: 'coarse|3',
				level: 'coarse',
				epochKey: 'obsolete-epoch',
			});
			expect(staleEpoch.status).toBe('withheld');
			if (staleEpoch.status === 'withheld') expect(staleEpoch.reason).toBe('obsolete-generation-epoch');
			// And without the instruction to stop, a correct request succeeds.
			const good = await state.queries.causticNavigation({
				...validJob,
				layoutKey: 'coarse|3',
				level: 'coarse',
			});
			expect(good.status).toBe('published');
		} finally {
			stage?.dispose();
			state.dispose();
		}
	}, 180_000);

	it('withdraws the navigation bank on the first affected frame after invalidation, release and worker loss', async () => {
		const state = createWs2Harness();
		try {
			await state.settle({ display: ws2DisplayRequest('coarse') });
			for (let i = 0; i < 4; i++) state.frame();
			await until(() => state.controller.stats().published === 1, 'caustic publication');
			for (let i = 0; i < 4; i++) state.frame();
			await until(
				() => state.navigation.status().state === 'installed',
				'first navigation bank',
			);
			const firstBank = state.installed();
			expect(firstBank).not.toBeNull();
			if (!firstBank) return;
			expect(firstBank.labels).toEqual(
				expect.arrayContaining(['linear-spectral-first', 'display-projection-e2']),
			);
			const firstGeneration = firstBank.generationId;
			const clearsBefore = state.receiverClears();

			// A shader edit removes the only caustic caster. The same frame reads
			// null from the controller and withdraws the bank synchronously.
			state.mirrorMaterial.roughness = 0.6;
			const status = state.frame();
			expect(state.installed()).toBeNull();
			expect(state.receiverClears()).toBeGreaterThan(clearsBefore);
			expect(state.navigation.status().state).toBe('absent');
			expect(status.state).not.toBe('valid');
			await until(() => state.controller.stats().absent === 1, 'rough mirror absent');
			await until(
				() => state.generationEvents().at(-1)?.stats.resident === 0,
				'generation released',
			);
			// A late request against the released generation fails closed.
			const stale = await state.queries.causticNavigation({
				generationId: firstGeneration,
				epochKey: firstBank.epochKey,
				level: 'coarse',
				layoutKey: 'coarse|1',
				sites: state.sites,
				charts: state.charts,
			});
			expect(stale.status).toBe('withheld');
			if (stale.status === 'withheld') {
				expect(['generation-not-resident', 'generation-released']).toContain(stale.reason);
			}

			// Restore the caster and let the controller regenerate on the same epoch.
			state.mirrorMaterial.roughness = 0;
			for (let i = 0; i < 8 && state.controller.stats().published < 2; i++) {
				state.frame();
				await new Promise((resolve) => setTimeout(resolve, 2));
			}
			await until(() => state.controller.stats().published === 2, 'second publication');
			for (let i = 0; i < 6 && state.navigation.status().state !== 'installed'; i++) {
				state.frame();
				await new Promise((resolve) => setTimeout(resolve, 2));
			}
			await until(
				() => state.navigation.status().state === 'installed',
				'second navigation bank',
			);
			const secondBank = state.installed();
			expect(secondBank).not.toBeNull();
			if (!secondBank) return;
			expect(secondBank.generationId).not.toBe(firstGeneration);

			// Worker realm loss: the controller releases it and the same frame
			// withdraws the raster navigation term.
			const clearsBeforeCrash = state.receiverClears();
			state.worker().onerror?.({ message: 'ws2-crash' });
			state.frame();
			expect(state.installed()).toBeNull();
			expect(state.receiverClears()).toBeGreaterThan(clearsBeforeCrash);
			expect(state.navigation.status().state).toBe('absent');
			expect(state.controller.stats().generationId).toBeNull();
		} finally {
			state.dispose();
		}
	}, 180_000);

	it('rejects stale-layout, wrong-identity and withheld replies before installation', async () => {
		type Deferred = {
			job: CausticNavigationRequest;
			signal?: AbortSignal;
			resolve: (outcome: CausticNavigationOutcome) => void;
		};
		const pending: Deferred[] = [];
		const epoch = { project: 'ws2', source: 1, assets: 0, acceptance: 0 };
		const client = {
			causticNavigation: (job: CausticNavigationRequest, signal?: AbortSignal) =>
				new Promise<CausticNavigationOutcome>((resolve) => pending.push({ job, signal, resolve })),
			residencyKey: () => 'realm:1:snapshot:1',
		};
		let layout = { level: 'coarse' as const, layoutKey: 'coarse|1', sites: [], charts: null };
		const installs: CausticNavigationBank[] = [];
		let clears = 0;
		let invalidations = 0;
		const invalidationListeners = new Set<() => void>();
		const receiver = {
			installCausticNavigation(bank: CausticNavigationBank | null) {
				if (bank) installs.push(bank);
				return true;
			},
			clearCausticNavigation() {
				clears++;
			},
			subscribeCausticNavigationInvalidated(listener: () => void) {
				invalidationListeners.add(listener);
				return () => invalidationListeners.delete(listener);
			},
		};
		const invalidateReceiver = () => {
			for (const listener of [...invalidationListeners]) listener();
		};
		const navigation = createCausticNavigationStage({
			client,
			receiver,
			display: () => layout,
			invalidate: () => invalidations++,
		});
		const generation = (id: string, readback: Record<string, unknown> = {}) => ({
			contract: CAUSTIC_GENERATION_CONTRACT,
			generationId: id,
			epochKey: 'e1',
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
				...readback,
			},
		});
		const request = (id: string, readback: Record<string, unknown> = {}) =>
			({
				candidate: { generation: generation(id, readback) },
				identity: {},
			}) as unknown as CausticStageRequest;
		const bank = (job: CausticNavigationRequest, overrides: Partial<CausticNavigationBank> = {}) =>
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
		const flush = async () => {
			await Promise.resolve();
			await Promise.resolve();
		};

		// Unqualified/provisional requests never produce a navigation source.
		expect(causticNavigationSource(request('g1'), layout)).not.toBeNull();
		expect(
			causticNavigationSource(request('g1', { qualified: false }), layout),
		).toBeNull();
		expect(
			causticNavigationSource(request('g1', { causticStatus: 'provisional' }), layout),
		).toBeNull();
		expect(
			causticNavigationSource(request('g1', { fieldStatus: 'provisional' }), layout),
		).toBeNull();
		expect(
			causticNavigationSource(request('g1', { patchReturnAvailable: false }), layout),
		).toBeNull();
		expect(causticNavigationSource(request('g1', { domain: 'lab' }), layout)).toBeNull();

		navigation.observe(request('g1'));
		expect(pending).toHaveLength(1);
		const first = pending.shift()!;
		const firstJob = first.job;
		// Layout changes before the reply: the old transfer is aborted and cleared,
		// and its late published reply is discarded, never installed.
		layout = { ...layout, layoutKey: 'coarse|2' };
		navigation.observe(request('g1'));
		expect(first.signal?.aborted).toBe(true);
		expect(pending).toHaveLength(1);
		const second = pending.shift()!;
		first.resolve({
			status: 'published',
			epoch,
			generationId: firstJob.generationId,
			layoutKey: firstJob.layoutKey,
			level: firstJob.level,
			epochKey: firstJob.epochKey,
			bank: bank(firstJob),
		});
		await flush();
		expect(installs).toHaveLength(0);
		expect(navigation.status().state).toBe('pending');
		second.resolve({
			status: 'published',
			epoch,
			generationId: second.job.generationId,
			layoutKey: second.job.layoutKey,
			level: second.job.level,
			epochKey: second.job.epochKey,
			bank: bank(second.job),
		});
		await flush();
		expect(installs).toHaveLength(1);
		expect(installs[0]!.layoutKey).toBe('coarse|2');
		expect(navigation.status().state).toBe('installed');

		// A receiver-side clear (new display/sky publication, detach, forget or
		// dispose) retires the installed bank; the controller drops its stale
		// installed identity and re-requests on the next observe.
		invalidateReceiver();
		expect(navigation.status().state).toBe('absent');
		expect(navigation.status().reason).toBe('receiver-cleared');
		expect(navigation.status().installedKey).toBeNull();
		expect(navigation.status().generationId).toBeNull();
		expect(navigation.status().layoutKey).toBeNull();
		expect(navigation.status().level).toBeNull();
		navigation.observe(request('g1'));
		const rebuilt = pending.shift()!;
		rebuilt.resolve({
			status: 'published',
			epoch,
			generationId: rebuilt.job.generationId,
			layoutKey: rebuilt.job.layoutKey,
			level: rebuilt.job.level,
			epochKey: rebuilt.job.epochKey,
			bank: bank(rebuilt.job),
		});
		await flush();
		expect(installs).toHaveLength(2);
		expect(navigation.status().state).toBe('installed');

		// Wrong-identity published reply (mismatched generation or layout) is
		// rejected fail-closed and clears the installed term.
		layout = { ...layout, layoutKey: 'coarse|3' };
		navigation.observe(request('g1'));
		const third = pending.shift()!;
		third.resolve({
			status: 'published',
			epoch,
			generationId: 'g-other',
			layoutKey: third.job.layoutKey,
			level: third.job.level,
			epochKey: third.job.epochKey,
			bank: bank(third.job, { generationId: 'g-other' }),
		});
		await flush();
		expect(installs).toHaveLength(2);
		expect(navigation.status().state).toBe('withheld');
		expect(navigation.status().reason).toBe('stale-layout');

		// A withheld worker answer (e.g. unqualified/released generation) clears
		// and stays withheld for that generation/layout until either changes.
		layout = { ...layout, layoutKey: 'coarse|4' };
		navigation.observe(request('g2'));
		const fourth = pending.shift()!;
		const withheld: CausticNavigationOutcome = {
			status: 'withheld',
			epoch,
			reason: 'q-readback-unqualified',
			labels: ['q-readback-unqualified'],
		};
		fourth.resolve(withheld);
		await flush();
		expect(installs).toHaveLength(2);
		expect(navigation.status().state).toBe('withheld');
		expect(navigation.status().reason).toBe('q-readback-unqualified');
		navigation.observe(request('g2'));
		expect(pending).toHaveLength(0);
		expect(navigation.status().state).toBe('withheld');

		// A transiently unavailable display (pending D1 solve/layout) answers
		// superseded: it clears and schedules a retry instead of staying withheld.
		layout = { ...layout, layoutKey: 'coarse|5' };
		navigation.observe(request('g1'));
		const fifth = pending.shift()!;
		fifth.resolve({
			status: 'superseded',
			epoch,
			reason: 'caustic-navigation-display-pending',
		});
		await flush();
		expect(installs).toHaveLength(2);
		expect(navigation.status().state).toBe('absent');
		expect(navigation.status().superseded).toBeGreaterThanOrEqual(1);

		// Invalidation/epoch loss withdraws at once.
		navigation.observe(null);
		expect(navigation.status().state).toBe('absent');
		expect(clears).toBeGreaterThanOrEqual(1);
		expect(invalidations).toBeGreaterThanOrEqual(1);
		navigation.dispose();
		navigation.dispose();
	});

	it('allocates and retires the receiver navigation banks with the display layout', () => {
		const receiver = createSkylightReceiver();
		try {
			const grid = {
				origin: [0, 0, 0] as [number, number, number],
				dimensions: [2, 1, 2] as [number, number, number],
				spacing: 1,
				far: 10,
				count: 4,
			};
			const [iw, ih] = atlasDimensions(MAX_SITES, IRRADIANCE_SIZE + 2);
			const [mw, mh] = atlasDimensions(MAX_SITES, 6);
			const atlas = {
				irradiance: new Uint16Array(4 * iw * ih),
				moments: new Uint16Array(2 * mw * mh),
				depth: new Float32Array(DIRECTION_COUNT * MAX_SITES),
				sites: new Float32Array(4 * MAX_SITES),
				exponent: 0,
			} as never;
			const charts = ws2DisplayRequest('coarse')!.charts!;
			const capacity = charts.capacity;
			const visibility = {
				...charts,
				escaped: new Uint32Array(1),
				hits: new Float32Array(0),
				facings: new Int8Array(0),
				primitives: new Uint32Array(0),
				hitOffsets: new Uint32Array(1),
				provisional: 0,
			};
			const light = {
				values: new Uint16Array(4 * SURFACE_NORMALS * capacity),
				decode: 1,
			};
			// Capacity accounting matches the five allocated surface banks 1:1.
			const bankBytes = SURFACE_BANKS * capacity * SURFACE_NORMALS * 8;
			const metaBytes = MAX_SURFACE_CHARTS * (20 + MAX_CHART_CUTS * 4) * 4;
			expect(SURFACE_BANKS).toBe(5);
			expect(surfaceFieldBytes(capacity, 0, false).resident.gpu).toBe(bankBytes + metaBytes);
			expect(surfaceFieldBytes(capacity, 0, false).reserve.gpu).toBe(2 * bankBytes + metaBytes);
			expect(surfaceFieldBytes(capacity, 0, false, true).reserve.gpu).toBe(0);
			receiver.install(grid as never, atlas, { light, visibility, objects: new Map() } as never);
			const base = receiver.displayBytes();
			expect(base).toBeGreaterThan(0);
			// G4 off: no caustic site atlas is allocated or charged yet.
			const off = receiver.inspectCausticNavigation()!;
			expect(off.rawEnabled).toBe(false);
			expect(off.returnEnabled).toBe(false);
			expect(off.siteAllocated).toBe(false);
			expect(off.site.length).toBe(0);
			expect(off.siteVersion).toBe(0);
			const causticFieldBytes = new Uint16Array(4 * iw * ih).byteLength;
			// Worker-shaped active-grid prefix: 4 site rows of one atlas row, not
			// the receiver's fixed MAX_SITES atlas. The prefix must install live.
			const packedSites = new Uint16Array(
				4 * ATLAS_COLUMNS * Math.ceil(4 / ATLAS_COLUMNS) * (IRRADIANCE_SIZE + 2) ** 2,
			);
			packedSites.fill(DataUtils.toHalfFloat(1));
			const rawValues = new Uint16Array(4 * SURFACE_NORMALS * capacity);
			rawValues.fill(DataUtils.toHalfFloat(0.5));
			const returnValues = new Uint16Array(4 * SURFACE_NORMALS * capacity);
			returnValues.fill(DataUtils.toHalfFloat(0.25));
			const chartRaw = { values: rawValues, decode: 2 ** -2 };
			const chartReturn = { values: returnValues, decode: 2 ** -4 };
			let notifications = 0;
			const stopNotifications = receiver.subscribeCausticNavigationInvalidated(() => {
				notifications++;
			});
			expect(
				receiver.installCausticNavigation({
					irradiance: packedSites,
					exponent: 3,
					surface: chartRaw,
					returnSurface: chartReturn,
				}),
			).toBe(true);
			expect(receiver.displayBytes()).toBe(base + causticFieldBytes);
			const installed = receiver.inspectCausticNavigation()!;
			expect(installed.rawEnabled).toBe(true);
			expect(installed.returnEnabled).toBe(true);
			expect(installed.siteDecode).toBe(2 ** -3);
			expect(installed.siteAllocated).toBe(true);
			expect(installed.siteVersion).toBeGreaterThan(0);
			expect(installed.site.length).toBe(4 * iw * ih);
			expect(installed.site.subarray(0, packedSites.length)).toEqual(packedSites);
			expect(installed.site.subarray(packedSites.length).every((v) => v === 0)).toBe(true);
			expect(installed.surfaces).not.toBeNull();
			if (!installed.surfaces) return;
			expect(installed.surfaces.raw.decode).toBe(2 ** -2);
			expect(installed.surfaces.ret.decode).toBe(2 ** -4);
			expect(installed.surfaces.raw.values.length).toBeGreaterThan(rawValues.length);
			expect(installed.surfaces.raw.values.subarray(0, rawValues.length)).toEqual(rawValues);
			expect(installed.surfaces.raw.values.subarray(rawValues.length).every((v) => v === 0)).toBe(
				true,
			);
			expect(installed.surfaces.ret.values.subarray(0, returnValues.length)).toEqual(
				returnValues,
			);
			expect(installed.surfaces.ret.values.subarray(returnValues.length).every((v) => v === 0)).toBe(
				true,
			);
			const installedSiteVersion = installed.siteVersion;
			const installedSurfaceVersion = installed.surfaces.version;
			// Public withdrawal disables both reads and resets decodes without
			// zero-filling or uploading either caustic texture; it is deliberately silent.
			receiver.clearCausticNavigation();
			expect(notifications).toBe(0);
			const cleared = receiver.inspectCausticNavigation()!;
			expect(cleared.rawEnabled).toBe(false);
			expect(cleared.returnEnabled).toBe(false);
			expect(cleared.siteDecode).toBe(1);
			expect(cleared.siteVersion).toBe(installedSiteVersion);
			expect(cleared.surfaces?.raw.decode).toBe(1);
			expect(cleared.surfaces?.ret.decode).toBe(1);
			expect(cleared.surfaces?.version).toBe(installedSurfaceVersion);
			expect(cleared.site.some((v) => v !== 0)).toBe(true);
			expect(cleared.surfaces?.raw.values.subarray(0, rawValues.length)).toEqual(rawValues);
			expect(cleared.surfaces?.ret.values.subarray(0, returnValues.length)).toEqual(
				returnValues,
			);
			// Oversize site and non-finite scales fail closed across both channels
			// before any mutation, so no texture uploads and both enables stay off.
			const oversized = new Uint16Array(4 * iw * ih + 1);
			expect(
				receiver.installCausticNavigation({
					irradiance: oversized,
					exponent: 3,
					surface: chartRaw,
					returnSurface: chartReturn,
				}),
			).toBe(false);
			const rejectedOversize = receiver.inspectCausticNavigation()!;
			expect(rejectedOversize.rawEnabled).toBe(false);
			expect(rejectedOversize.returnEnabled).toBe(false);
			expect(rejectedOversize.siteVersion).toBe(installedSiteVersion);
			expect(rejectedOversize.surfaces?.version).toBe(installedSurfaceVersion);
			expect(
				receiver.installCausticNavigation({
					irradiance: packedSites,
					exponent: Number.NaN,
					surface: chartRaw,
					returnSurface: chartReturn,
				}),
			).toBe(false);
			expect(
				receiver.installCausticNavigation({
					irradiance: packedSites,
					exponent: 3,
					surface: { values: rawValues, decode: Number.NaN },
					returnSurface: chartReturn,
				}),
			).toBe(false);
			const rejectedScale = receiver.inspectCausticNavigation()!;
			expect(rejectedScale.rawEnabled).toBe(false);
			expect(rejectedScale.returnEnabled).toBe(false);
			expect(rejectedScale.siteVersion).toBe(installedSiteVersion);
			expect(rejectedScale.surfaces?.version).toBe(installedSurfaceVersion);
			// Internal display retirement disables reads without uploading the
			// caustic site atlas, and notifies the owner.
			expect(
				receiver.installCausticNavigation({
					irradiance: packedSites,
					exponent: 3,
					surface: chartRaw,
					returnSurface: chartReturn,
				}),
			).toBe(true);
			const beforeDisplayRetire = receiver.inspectCausticNavigation()!;
			receiver.installDisplay(null);
			expect(notifications).toBe(1);
			const afterDisplayRetire = receiver.inspectCausticNavigation()!;
			expect(afterDisplayRetire.rawEnabled).toBe(false);
			expect(afterDisplayRetire.returnEnabled).toBe(false);
			expect(afterDisplayRetire.siteVersion).toBe(beforeDisplayRetire.siteVersion);
			// Raw-only install keeps the return channel off; detach/forget retire
			// without uploading caustic bytes.
			expect(
				receiver.installCausticNavigation({
					irradiance: packedSites,
					exponent: 3,
					surface: chartRaw,
				}),
			).toBe(true);
			const rawOnly = receiver.inspectCausticNavigation()!;
			expect(rawOnly.rawEnabled).toBe(true);
			expect(rawOnly.returnEnabled).toBe(false);
			receiver.detach();
			expect(notifications).toBe(2);
			const afterDetach = receiver.inspectCausticNavigation()!;
			expect(afterDetach.rawEnabled).toBe(false);
			expect(afterDetach.siteVersion).toBe(rawOnly.siteVersion);
			receiver.forget();
			expect(notifications).toBe(3);
			stopNotifications();
			receiver.setGeographic(true);
		} finally {
			receiver.dispose();
		}
	});
});
