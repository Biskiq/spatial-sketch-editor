/**
 * G4 Stage 6b WS2 · production-path evidence.
 *
 * Drives the production optical client, coordinator, scene host, caustic
 * controller, publication binding, G3 stage frame hook, navigation controller
 * and receiver-bank install contract through the real bounded worker payload
 * boundary (encode/decode per request and page) using the in-process production
 * harness. It is not a browser/M2 hardware qualification; see
 * docs/qa/g4-stage-6b/ws2-evidence.md for the boundary, WebGPU-exclusive scope
 * and handoff.
 */
import { execFileSync } from 'node:child_process';
import { DataUtils, PerspectiveCamera, Scene } from 'three';
import { createTransportShadingMemo } from '$lib/render/transport/shading';
import { createG3Stage, type TraceClient } from '$lib/render/transport/stage';
import { displayPointKey } from '$lib/render/diffuse/display';
import {
	chartPosition,
	SURFACE_NORMALS,
	SURFACE_ORIGIN_OFFSET,
	type SurfaceChart,
} from '$lib/render/skylight/surface-layout';
import { IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import {
	evaluateCausticNavigation,
	type CausticNavigationBank,
	type CausticNavigationEvaluation,
	type CausticNavigationRequest,
} from '$lib/render/g4/navigation-display';
import { causticNavigationSource } from '$lib/render/g4/navigation-controller';
import {
	findCausticQBindingForPoint,
	findReceiverCellForPoint,
} from '$lib/render/g4/q-receiver';
import { createWs2Harness, ws2DisplayRequest, type Ws2Harness } from './stage-6b-ws2-harness';
import { SMALL_BUDGET, until } from './stage-6a-worker-harness';

type Transfer = {
	requests: number;
	requestBytes: number;
	responseBytes: number;
	pages: number;
	requestSchemaBytes: number;
	responseSchemaBytes: number;
};

const round = (value: number, digits = 6) =>
	Number.isFinite(value) ? Number(value.toPrecision(digits)) : value;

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

function transferSummary(transfer: Transfer) {
	return {
		...transfer,
		requestTotalBytes: transfer.requestBytes + transfer.requestSchemaBytes,
		responseTotalBytes: transfer.responseBytes + transfer.responseSchemaBytes,
	};
}

function chartPoint(chart: SurfaceChart, x: number, y: number): [number, number, number] {
	const point = chartPosition(chart, x, y);
	return [
		point[0] - chart.normal[0] * SURFACE_ORIGIN_OFFSET,
		point[1] - chart.normal[1] * SURFACE_ORIGIN_OFFSET,
		point[2] - chart.normal[2] * SURFACE_ORIGIN_OFFSET,
	];
}

function decodeHalf(values: Uint16Array, index: number, decode: number): number {
	return DataUtils.fromHalfFloat(values[index]!) * decode;
}

function generationEvents(state: Ws2Harness) {
	return state.generationEvents().map((event) => ({
		event: event.event,
		generationId: event.generationId,
		reason: event.reason ?? null,
		stats: event.stats,
	}));
}

function stageHarness(state: Ws2Harness) {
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
		onCaustic: (request) => state.navigation.observe(request),
	});
	return { stage, camera, traceCalls: () => traceCalls };
}

async function waitForInstalled(
	state: Ws2Harness,
	frame: () => void,
	label: string,
	timeoutMs = 15_000,
) {
	const started = performance.now();
	while (performance.now() - started < timeoutMs) {
		const status = state.navigation.status();
		if (status.state === 'installed') return;
		if (status.state === 'withheld')
			throw new Error(`WS2 evidence failed (${label}): withheld ${status.reason}`);
		frame();
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error(`WS2 evidence failed (${label}): navigation install timeout`);
}

type Inspection = NonNullable<
	ReturnType<ReturnType<Ws2Harness['worker']>['inspectGeneration']>
>;

function parityReport(
	state: Ws2Harness,
	bank: CausticNavigationBank,
	inspection: Inspection,
) {
	const { readback, field, mesh, bindings } = inspection.payload;
	const chart = state.charts.charts[0]!;
	const surface = bank.surface!;
	const returnSurface = bank.returnSurface!;
	const ordinaryPatches = readback.ordinary.patches;
	const causticPatches = readback.caustic.patches!;
	let mapped = 0;
	let nonzeroChartSamples = 0;
	let rawTexelsChecked = 0;
	let returnTexelsChecked = 0;
	let rawMaxAbsError = 0;
	let rawMaxRelativeError = 0;
	let returnMaxAbsError = 0;
	let returnMaxRelativeError = 0;
	let compositionMaxAbsError = 0;
	let compositionMaxRelativeError = 0;
	let productionReturnPositive = 0;
	let doubleMultiplyDistinguished = 0;
	for (let y = 0; y < chart.height; y++)
		for (let x = 0; x < chart.width; x++) {
			const match = findCausticQBindingForPoint(bindings, chartPoint(chart, x, y));
			if (!match) continue;
			const cell = findReceiverCellForPoint(mesh, match.binding, match.point);
			if (!cell) continue;
			const fieldCell = field.cells[cell.cellId]!;
			const patchIndex = ordinaryPatches.keys.indexOf(match.binding.patchKey);
			mapped++;
			const sample = chart.offset + y * chart.width + x;
			for (let c = 0; c < 3; c++) {
				const rawExpected = fieldCell.combinedValues[c]!;
				const returnExpected = causticPatches.bounce[patchIndex * 3 + c]! / Math.PI;
				if (rawExpected > 1e-9) nonzeroChartSamples++;
				if (returnExpected > 1e-12) productionReturnPositive++;
				const rho = ordinaryPatches.rho[patchIndex * 3 + c]!;
				const rawIndex = 4 * (SURFACE_NORMALS * sample + 0) + c;
				for (let n = 0; n < SURFACE_NORMALS; n++) {
					const at = rawIndex + 4 * n;
					const rawDecoded = decodeHalf(surface.values, at, surface.decode);
					const returnDecoded = decodeHalf(returnSurface.values, at, returnSurface.decode);
					const rawAbs = Math.abs(rawDecoded - rawExpected);
					const returnAbs = Math.abs(returnDecoded - returnExpected);
					rawTexelsChecked++;
					returnTexelsChecked++;
					rawMaxAbsError = Math.max(rawMaxAbsError, rawAbs);
					returnMaxAbsError = Math.max(returnMaxAbsError, returnAbs);
					if (rawExpected > 1e-9)
						rawMaxRelativeError = Math.max(rawMaxRelativeError, rawAbs / rawExpected);
					if (returnExpected > 1e-12)
						returnMaxRelativeError = Math.max(returnMaxRelativeError, returnAbs / returnExpected);
				}
				const raw = decodeHalf(surface.values, rawIndex, surface.decode);
				const ret = decodeHalf(returnSurface.values, rawIndex, returnSurface.decode);
				const raster = (raw * rho) / Math.PI + ret;
				const receiver = (rho * rawExpected + causticPatches.bounce[patchIndex * 3 + c]!) / Math.PI;
				const abs = Math.abs(raster - receiver);
				compositionMaxAbsError = Math.max(compositionMaxAbsError, abs);
				if (Math.abs(receiver) > 1e-8)
					compositionMaxRelativeError = Math.max(compositionMaxRelativeError, abs / Math.abs(receiver));
				const doubleMultiply = (raw * rho + ret * rho) / Math.PI;
				if (Math.abs(raster - doubleMultiply) > 1e-6) doubleMultiplyDistinguished++;
			}
		}
	const is = IRRADIANCE_SIZE + 2;
	const tileNormals = paddedOctTile(IRRADIANCE_SIZE);
	const siteValues: number[] = [];
	let siteFiniteNonNegative = true;
	for (let site = 0; site < state.sites.length; site++) {
		if (!state.sites[site]) continue;
		for (let texel = 0; texel < tileNormals.length; texel++) {
			const tileX = (site % 16) * is;
			const tileY = Math.floor(site / 16) * is;
			const at = 4 * ((tileY + Math.floor(texel / is)) * 16 * is + (tileX + (texel % is)));
			for (let c = 0; c < 3; c++) {
				const value = decodeHalf(bank.irradiance, at + c, 2 ** -bank.exponent);
				if (!Number.isFinite(value) || value < 0) siteFiniteNonNegative = false;
				siteValues.push(value);
			}
		}
	}
	return {
		chartSamples: bank.stats.chartSamples,
		mappedChartSamples: mapped,
		unmappedChartSamples: bank.stats.unmappedChartSamples,
		nonzeroChartSamples,
		rawTexelsChecked,
		returnTexelsChecked,
		rawMaxAbsError: round(rawMaxAbsError),
		rawMaxRelativeError: round(rawMaxRelativeError),
		returnMaxAbsError: round(returnMaxAbsError),
		returnMaxRelativeError: round(returnMaxRelativeError),
		compositionMaxAbsError: round(compositionMaxAbsError),
		compositionMaxRelativeError: round(compositionMaxRelativeError),
		productionReturnPositiveValues: productionReturnPositive,
		doubleMultiplyDistinguished,
		formula: 'raster = rawLocalIrradiance * rho / pi + returnRadiance; Q_receiver = (rho * rawLocalIrradiance + bounce) / pi',
		siteLattice: {
			activeSites: bank.stats.siteCount,
			valuesChecked: siteValues.length,
			finiteNonNegative: siteFiniteNonNegative,
			peakDecoded: round(Math.max(0, ...siteValues)),
			note: 'Site tiles carry raw local incident Q irradiance (already-reflected return integrated through the site directions); the return chart bank has no site texture.',
		},
	};
}

async function syntheticReturnReport(
	state: Ws2Harness,
	bank: CausticNavigationBank,
	inspection: Inspection,
) {
	const { readback, field, mesh, bindings } = inspection.payload;
	const ordinaryPatches = readback.ordinary.patches;
	const keys = ordinaryPatches.keys;
	const bounce = new Float64Array(3 * keys.length);
	const total = new Float64Array(3 * keys.length);
	for (let i = 0; i < keys.length; i++)
		for (let c = 0; c < 3; c++) {
			const value = 0.25 + i * 0.001 + c * 0.05;
			bounce[i * 3 + c] = value;
			total[i * 3 + c] = readback.caustic.patches!.firstResponse[i * 3 + c]! + value;
		}
	const payload = {
		...inspection.payload,
		readback: {
			...readback,
			caustic: {
				...readback.caustic,
				patches: { ...readback.caustic.patches!, bounce, total },
			},
		},
	};
	const request: CausticNavigationRequest = {
		generationId: bank.generationId,
		epochKey: bank.epochKey,
		level: 'coarse',
		layoutKey: 'coarse|synthetic-return',
		sites: state.sites,
		charts: state.charts,
	};
	const raysFor = () => ({ target: Int32Array.from([0]), indices: Int32Array.from([0]) });
	const points = new Map<string, ReturnType<typeof raysFor>>();
	for (const site of state.sites)
		if (site) points.set(displayPointKey('coarse', site, null), raysFor());
	for (const chart of state.charts.charts)
		for (let y = 0; y < chart.height; y++)
			for (let x = 0; x < chart.width; x++)
				points.set(displayPointKey('coarse', chartPosition(chart, x, y), chart.normal), raysFor());
	const display = {
		state: { points },
		set: { patches: keys.map((key) => ({ key })) },
	} as unknown as CausticNavigationEvaluation['display'];
	const outcome = await evaluateCausticNavigation({
		request,
		payload,
		display,
		epoch: state.queries.epoch(),
		isLive: () => ({ live: true }),
		shouldStop: () => false,
		pause: async () => {},
	} as unknown as CausticNavigationEvaluation);
	if (outcome.status !== 'published')
		throw new Error(`WS2 evidence failed: synthetic return evaluation ${outcome.status}`);
	const rawSurface = outcome.bank.surface!;
	const returnSurface = outcome.bank.returnSurface!;
	const chart = state.charts.charts[0]!;
	let samples = 0;
	let maxCompositionError = 0;
	let distinguished = 0;
	let maxReturnError = 0;
	for (let y = 0; y < chart.height; y++)
		for (let x = 0; x < chart.width; x++) {
			const match = findCausticQBindingForPoint(bindings, chartPoint(chart, x, y));
			if (!match) continue;
			const cell = findReceiverCellForPoint(mesh, match.binding, match.point);
			if (!cell) continue;
			const fieldCell = field.cells[cell.cellId]!;
			const patchIndex = keys.indexOf(match.binding.patchKey);
			const sample = chart.offset + y * chart.width + x;
			samples++;
			for (let c = 0; c < 3; c++) {
				const at = 4 * (SURFACE_NORMALS * sample + 0) + c;
				const raw = decodeHalf(rawSurface.values, at, rawSurface.decode);
				const ret = decodeHalf(returnSurface.values, at, returnSurface.decode);
				const rho = ordinaryPatches.rho[patchIndex * 3 + c]!;
				const expectedReturn = bounce[patchIndex * 3 + c]! / Math.PI;
				maxReturnError = Math.max(maxReturnError, Math.abs(ret - expectedReturn));
				const once = (raw * rho) / Math.PI + ret;
				const receiver = (rho * fieldCell.combinedValues[c]! + bounce[patchIndex * 3 + c]!) / Math.PI;
				maxCompositionError = Math.max(maxCompositionError, Math.abs(once - receiver));
				const twice = (raw * rho + ret * rho) / Math.PI;
				if (Math.abs(once - twice) > 1e-6) distinguished++;
			}
		}
	return {
		note: 'The fixture has no reflected return (production bounce = 0 up to roundoff). To exercise the nonzero return channel, the qualified production payload is reused with positive patch bounce and evaluated through the same production evaluator.',
		returnPeak: round(outcome.bank.stats.returnPeak),
		rawExponent: outcome.bank.stats.rawExponent,
		returnDecode: outcome.bank.stats.returnDecode,
		chartSamples: samples,
		maxReturnDecodeError: round(maxReturnError),
		maxCompositionAbsError: round(maxCompositionError),
		doubleMultiplyDistinguished: distinguished,
		labels: outcome.bank.labels,
	};
}

export async function runStage6bWs2Evidence() {
	const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	const sourceBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
		encoding: 'utf8',
	}).trim();
	const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
	if (dirty.length > 0)
		throw new Error(`WS2 evidence requires a clean worktree at the source commit:\n${dirty}`);

	const state = createWs2Harness();
	let stage: ReturnType<typeof stageHarness>['stage'] | null = null;
	const report: Record<string, unknown> = {};
	try {
		await state.settle({ display: ws2DisplayRequest('coarse') });
		const g3 = stageHarness(state);
		stage = g3.stage;
		for (let i = 0; i < 4; i++) stage.frame();
		await until(() => state.controller.stats().published === 1, 'caustic publication');
		for (let i = 0; i < 4; i++) stage.frame();
		await waitForInstalled(state, () => stage!.frame(), 'first navigation install');
		const bank = state.installed();
		if (!bank) throw new Error('WS2 evidence failed: no installed bank');
		const inspection = state.worker().inspectGeneration(bank.generationId);
		if (!inspection) throw new Error('WS2 evidence failed: resident generation missing');
		const navTransfer = transferOf(state, 'g4-caustic-navigation');
		const quick = parityReport(state, bank, inspection);
		const syntheticReturn = await syntheticReturnReport(state, bank, inspection);

		report.publication = {
			boundary: 'production G3 stage frame hook → caustic controller request → production navigation controller → in-process worker boundary',
			generationId: bank.generationId,
			epochKey: bank.epochKey,
			level: bank.level,
			layoutKey: bank.layoutKey,
			stats: bank.stats,
			labels: bank.labels,
			bankBytes: {
				siteIrradiance: bank.irradiance.byteLength,
				chartRaw: bank.surface?.values.byteLength ?? 0,
				chartReturn: bank.returnSurface?.values.byteLength ?? 0,
			},
			navigationController: state.navigation.status(),
			transfer: transferSummary(navTransfer),
			otherTransfers: {
				g4Caustic: transferSummary(transferOf(state, 'g4-caustic')),
				d1Diffuse: transferSummary(transferOf(state, 'd1-diffuse')),
			},
			workerGenerationEvents: generationEvents(state),
			parity: quick,
			syntheticReturn,
		};

		// Camera motion over the installed world-space bank.
		const navBefore = transferOf(state, 'g4-caustic-navigation').requests;
		const d1Before = transferOf(state, 'd1-diffuse').requests;
		const causticBefore = transferOf(state, 'g4-caustic').requests;
		const controllerBefore = state.controller.stats();
		const traceBefore = g3.traceCalls();
		const installsBefore = state.installs.length;
		for (let i = 0; i < 12; i++) {
			g3.camera.position.set(1.5 + i * 0.05, 1.6 + (i % 3) * 0.04, 2.2 - i * 0.03);
			g3.camera.lookAt(0, 0.4, 0);
			g3.camera.updateMatrixWorld(true);
			stage.frame();
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
		report.cameraMotion = {
			frames: 12,
			navigationRequestsDelta: transferOf(state, 'g4-caustic-navigation').requests - navBefore,
			d1DiffuseRequestsDelta: transferOf(state, 'd1-diffuse').requests - d1Before,
			g4CausticRequestsDelta: transferOf(state, 'g4-caustic').requests - causticBefore,
			g3TraceCallsDelta: g3.traceCalls() - traceBefore,
			controllerPublishedDelta: state.controller.stats().published - controllerBefore.published,
			installsDelta: state.installs.length - installsBefore,
			installedBankUnchanged: state.installed() === bank,
			status: state.navigation.status().state,
			note: 'No caustic, D1 exchange or G3 view trace request is launched during camera motion; the installed bank is world-space and persists across view changes.',
		};

		// Display layout change: old term withdrawn synchronously, new layout installed.
		const navBeforeLayout = transferOf(state, 'g4-caustic-navigation').requests;
		state.setLayout({ layoutKey: 'coarse|2' });
		stage.frame();
		const withdrawnOnLayoutFrame = state.installed() === null;
		const pendingAfterLayoutFrame = state.navigation.status().state === 'pending';
		await waitForInstalled(state, () => stage!.frame(), 'layout change navigation install');
		const layoutBank = state.installed();
		report.layoutChange = {
			newLayoutKey: layoutBank?.layoutKey ?? null,
			oldTermWithdrawnSynchronously: withdrawnOnLayoutFrame,
			pendingImmediatelyAfterObserve: pendingAfterLayoutFrame,
			navigationRequestsDelta: transferOf(state, 'g4-caustic-navigation').requests - navBeforeLayout,
			d1DiffuseRequestsDelta:
				transferOf(state, 'd1-diffuse').requests - d1Before - (report.cameraMotion as { d1DiffuseRequestsDelta: number }).d1DiffuseRequestsDelta,
			installsTotal: state.installs.length,
			sameGeneration: layoutBank?.generationId === bank.generationId,
		};

		// Fine display layout with no retained fine display rays: fail closed.
		state.setLayout({ level: 'fine', layoutKey: 'fine|3' });
		stage.frame();
		const withdrawnOnFineFrame = state.installed() === null;
		await until(
			() => state.navigation.status().state === 'withheld',
			'layout mismatch withheld',
		);
		const mismatch = state.navigation.status();
		report.layoutMismatch = {
			layoutKey: 'fine|3',
			withdrawnSynchronously: withdrawnOnFineFrame,
			state: mismatch.state,
			reason: mismatch.reason,
			bytes: mismatch.bytes,
			installsTotal: state.installs.length,
		};

		// Worker-boundary fail-closed checks for unknown generation and stale epoch.
		const currentRequest = state.controller.read();
		const source = causticNavigationSource(currentRequest, state.layout());
		if (!source) throw new Error('WS2 evidence failed: expected qualified navigation source');
		const validJob: CausticNavigationRequest = {
			generationId: source.generationId,
			epochKey: source.epochKey,
			level: 'coarse',
			layoutKey: 'coarse|3',
			sites: state.sites,
			charts: state.charts,
		};
		const unknown = await state.queries.causticNavigation({
			...validJob,
			generationId: 'missing-generation',
		});
		const staleEpoch = await state.queries.causticNavigation({
			...validJob,
			epochKey: 'obsolete-epoch',
		});
		const good = await state.queries.causticNavigation(validJob);
		report.workerFailClosed = {
			unknownGeneration:
				unknown.status === 'withheld'
					? { status: unknown.status, reason: unknown.reason }
					: { status: unknown.status },
			staleEpoch:
				staleEpoch.status === 'withheld'
					? { status: staleEpoch.status, reason: staleEpoch.reason }
					: { status: staleEpoch.status },
			validRequest:
				good.status === 'published'
					? { status: good.status, layoutKey: good.layoutKey }
					: { status: good.status },
		};

		// Invalidation/edit: withdraw on the first affected frame and release the generation.
		state.setLayout({ level: 'coarse', layoutKey: 'coarse|4' });
		await waitForInstalled(state, () => stage!.frame(), 'restore coarse layout');
		const beforeEditBank = state.installed();
		if (!beforeEditBank) throw new Error('WS2 evidence failed: no bank before edit');
		const clearsBeforeEdit = state.receiverClears();
		const releaseRequestsBefore = state.controller.stats().releaseRequests;
		state.mirrorMaterial.roughness = 0.6;
		stage.frame();
		const clearedOnEditFrame = state.installed() === null;
		const statusAfterEdit = state.navigation.status();
		const clearsDeltaEdit = state.receiverClears() - clearsBeforeEdit;
		await until(() => state.controller.stats().absent === 1, 'rough mirror absent');
		await until(
			() => state.controller.stats().pendingReleases === 0 &&
				state.generationEvents().some((event) => event.event === 'released'),
			'generation release acknowledged',
		);
		const oldRequest = await state.queries.causticNavigation({
			generationId: beforeEditBank.generationId,
			epochKey: beforeEditBank.epochKey,
			level: 'coarse',
			layoutKey: 'coarse|4',
			sites: state.sites,
			charts: state.charts,
		});
		report.invalidation = {
			edit: 'mirror material roughness 0.6 (non-caster; caustic superset becomes absent)',
			oldGenerationId: beforeEditBank.generationId,
			termWithdrawnOnFirstAffectedFrame: clearedOnEditFrame,
			receiverClearsDelta: clearsDeltaEdit,
			navigationStatusAfterFrame: statusAfterEdit.state,
			bindingStatusAfterFrame: stage.stats().caustic?.state ?? null,
			controllerAbsent: state.controller.stats().absent,
			releaseRequestsDelta: state.controller.stats().releaseRequests - releaseRequestsBefore,
			releasedGenerations: state.controller.stats().releasedGenerations,
			acknowledgedReleases: state.controller.stats().acknowledgedReleases,
			pendingReleases: state.controller.stats().pendingReleases,
			workerGenerationEvents: generationEvents(state),
			oldGenerationRequest:
				oldRequest.status === 'withheld'
					? { status: oldRequest.status, reason: oldRequest.reason }
					: { status: oldRequest.status },
		};

		// Restore caster, regenerate, then simulate worker realm loss.
		state.mirrorMaterial.roughness = 0;
		const restoreStarted = performance.now();
		while (state.controller.stats().published < 2 && performance.now() - restoreStarted < 15_000) {
			stage.frame();
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		if (state.controller.stats().published < 2)
			throw new Error('WS2 evidence failed: second caustic publication timeout');
		state.setLayout({ level: 'coarse', layoutKey: 'coarse|5' });
		await waitForInstalled(state, () => stage!.frame(), 'second navigation install');
		const secondBank = state.installed();
		if (!secondBank) throw new Error('WS2 evidence failed: no second bank');
		const clearsBeforeCrash = state.receiverClears();
		state.worker().onerror?.({ message: 'ws2-evidence-crash' });
		stage.frame();
		const crashCleared = state.installed() === null;
		report.workerLoss = {
			firstGenerationId: beforeEditBank.generationId,
			secondGenerationId: secondBank.generationId,
			newGenerationAfterRestore: secondBank.generationId !== beforeEditBank.generationId,
			termWithdrawnOnCrashFrame: crashCleared,
			receiverClearsDelta: state.receiverClears() - clearsBeforeCrash,
			navigationStatus: state.navigation.status().state,
			controllerGenerationId: state.controller.stats().generationId,
		};

		report.declaredTargets = {
			navigationInducedCausticDisappearance: {
				target: 'Zero',
				measured:
					report.cameraMotion && (report.cameraMotion as { installedBankUnchanged: boolean }).installedBankUnchanged
						? 'Zero: navigation bank stayed installed and unchanged across 12 camera-motion frames.'
						: 'FAILED',
				evidence: 'cameraMotion, layoutChange',
			},
			cameraMotionTriggeredWorldSampling: {
				target: 'Zero',
				measured:
					(report.cameraMotion as { navigationRequestsDelta: number }).navigationRequestsDelta === 0 &&
					(report.cameraMotion as { d1DiffuseRequestsDelta: number }).d1DiffuseRequestsDelta === 0 &&
					(report.cameraMotion as { g4CausticRequestsDelta: number }).g4CausticRequestsDelta === 0 &&
					(report.cameraMotion as { g3TraceCallsDelta: number }).g3TraceCallsDelta === 0
						? 'Zero: no navigation, D1 exchange, G4 caustic or G3 trace request during camera motion.'
						: 'FAILED',
				evidence: 'cameraMotion',
			},
			staleFieldOrWrongEpochPresentation: {
				target: 'Zero',
				measured:
					(report.layoutMismatch as { state: string; reason: string | null }).state === 'withheld' &&
					(report.workerFailClosed as { unknownGeneration: { status: string } }).unknownGeneration.status === 'withheld' &&
					(report.workerFailClosed as { staleEpoch: { status: string } }).staleEpoch.status === 'withheld' &&
					(report.invalidation as { oldGenerationRequest: { status: string } }).oldGenerationRequest.status === 'withheld' &&
					(report.invalidation as { termWithdrawnOnFirstAffectedFrame: boolean }).termWithdrawnOnFirstAffectedFrame
						? 'Zero: stale-layout, wrong-generation, wrong-epoch and released-generation requests were withheld and cleared; controller unit tests cover late-reply discard and wrong-identity rejection.'
						: 'FAILED',
				evidence: 'layoutMismatch, workerFailClosed, invalidation, stage-6b-ws2-production.test.ts',
			},
		};
	} finally {
		stage?.dispose();
		state.dispose();
	}

	return {
		workStream: 'G4 Stage 6b WS2 · Navigation Illumination',
		generatedAtUtc: new Date().toISOString(),
		sourceCommit,
		sourceBranch,
		backendScope: {
			directive: 'Owner directive (2026-12-20): WebGPU is the sole supported backend for G4 development, optimization and qualification.',
			application:
				'Applied. No WebGL2-specific WS2 implementation, investigation or qualification was performed; historical WebGL2 evidence is preserved unchanged.',
			webgpuExclusive: true,
		},
		webgl2ObligationsSuperseded: [
			'Dual-backend implementation and parity for the WS2 raster navigation illumination term.',
			'WebGL2 measurement, performance calibration, mounted verification and acceptance for WS2 navigation continuity.',
			'WebGL2 backend-specific qualification of navigation-bank persistence, camera-motion world-sampling targets and stale-field/wrong-epoch presentation targets.',
			'These obligations are superseded by owner directive, not failed, deferred or passed. Existing non-G4 WebGL2 compatibility and historical WebGL2 evidence are unchanged.',
		],
		hardwareQualification: {
			m2Run: false,
			reason:
				'M2 hardware qualification was not run: WS6-measure holds exclusive M2 access to avoid concurrent hardware-sensitive measurement. This record is production-path worker-boundary evidence, not class D physical M2 evidence.',
		},
		evidenceClass: {
			class: 'Production-path worker-boundary evidence (K/production path); not class D and not a booted-browser class P run.',
			fixture:
				'stage-6a two-surface scene with a synthetic 4×4 LF floor chart centered on the mirror axis, 3 active sites and 1 null site; small budget 2 replicates × 128 roots, 0.25 m cells.',
			budget: SMALL_BUDGET,
			driver: 'apps/editor/tests/e2e/g4-stage-6b/ws2-evidence.ts via apps/editor/tests/lib/render/g4/stage-6b-ws2-evidence.ts',
			focusedTests: 'apps/editor/tests/lib/render/g4/stage-6b-ws2-production.test.ts (4 tests)',
		},
		production: report,
	};
}
