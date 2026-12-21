/**
 * G4 Stage 6b WS2 · mounted WebGPU Class P live-pixel verification.
 *
 * Usage (repo root):
 *   node apps/editor/tests/e2e/g4-stage-6b/ws2-mounted-webgpu.mjs [outDir]
 *
 * Boots the real production Stage surface on the compact WS2 multi-diffuse
 * exhibition World, waits for the production D1/G3/G4 chain and the raster
 * navigation bank to settle, then records live-pixel proof for:
 * (a) nonzero raster caustic contribution during navigation (chart raw/return
 *     and site lattice banks active, visible in linear pixels with the G3
 *     overlay hidden);
 * (b) premultiplied G3 replacement without double counting on settled owned
 *     pixels (the linear capture equals the bilinearly filtered G3 pass over
 *     the hidden-overlay capture, and the raster navigation A/B delta is zero);
 * (c) zero new world/transport/navigation requests during active camera motion.
 *
 * Writes a compact JSON record and PNG captures to outDir (default:
 * docs/qa/g4-stage-6b/evidence) and exits non-zero on a failed gate.
 */
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

const editorDir = resolve(import.meta.dirname, '../../..');
const repoDir = resolve(import.meta.dirname, '../../../../..');
const outArg = process.argv[2];
const outDir = resolve(outArg ?? join(repoDir, 'docs/qa/g4-stage-6b/evidence'));

const RECEIVERS = [
	{ name: 'floor below mirror', position: [2.6, 0.02, 2.6] },
	{ name: 'floor in front of mirror', position: [2.9, 0.02, 3.6] },
	{ name: 'floor near bench', position: [4.0, 0.02, 2.0] },
	{ name: 'north diffuse wall', position: [3.0, 1.5, 0.33] },
	{ name: 'diffuse bench top', position: [4.1, 0.56, 1.4] },
];
const POSE = { eye: [3.0, 1.6, 5.35], target: [2.6, 0.75, 2.6], fov: 58 };
const MOVE_EYE = [2.55, 1.72, 5.5];
const CAUSTIC_BUDGET = { replicates: 2, rootsPerReplicate: 256, cellSizeM: 0.25 };
const CAUSTIC_PROGRESSIVE = false;

const round = (value, digits = 6) =>
	typeof value === 'number' && Number.isFinite(value) ? Number(value.toPrecision(digits)) : value;
const roundArray = (values, digits = 6) => values?.map((v) => round(v, digits)) ?? null;

function git(args, trim = true) {
	try {
		const output = execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
		return trim ? output.trim() : output.replace(/\n$/, '');
	} catch {
		return null;
	}
}

function provenance() {
	// Keep the leading status column: trimming it here would make slice(3)
	// misread the first dirty path and let evidence edits look like source edits.
	const lines = (git(['status', '--porcelain'], false) ?? '').split('\n').filter(Boolean);
	const evidencePrefix = 'docs/qa/g4-stage-6b/evidence/';
	const sourceDirty = lines.filter((line) => {
		const path = line.slice(3).trim();
		return !path.startsWith(evidencePrefix);
	});
	return {
		sourceCommit: git(['rev-parse', 'HEAD']),
		sourceBranch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
		sourceClean: sourceDirty.length === 0,
		sourceDirtyPaths: sourceDirty.slice(0, 40),
	};
}

const decodePng = async (dataUrl) => {
	if (typeof dataUrl !== 'string') return null;
	const prefix = 'data:image/png;base64,';
	if (!dataUrl.startsWith(prefix)) return null;
	return Buffer.from(dataUrl.slice(prefix.length), 'base64');
};

const captureSummary = (capture) => {
	if (!capture?.ok) return capture ?? null;
	const { dataUrl, ...rest } = capture;
	return { ...rest, dataUrlBytes: dataUrl ? dataUrl.length : 0 };
};

const inspectionSummary = (inspection) =>
	inspection
		? {
				rawEnabled: inspection.rawEnabled,
				returnEnabled: inspection.returnEnabled,
				siteAllocated: inspection.siteAllocated,
				siteVersion: inspection.siteVersion,
				site: inspection.site,
				raw: inspection.raw,
				ret: inspection.ret,
				surfaceVersion: inspection.surfaceVersion,
			}
		: null;

const transferRequests = (snapshot) => {
	const transfers = snapshot?.optical?.transfers ?? {};
	const out = {};
	for (const [name, entry] of Object.entries(transfers)) out[name] = entry.requests ?? 0;
	return out;
};

const requestCounters = (snapshot) => ({
	navigationRequests: snapshot?.causticNavigation?.requests ?? 0,
	navigationInstalls: snapshot?.causticNavigation?.installs ?? 0,
	causticStarts: snapshot?.caustic?.starts ?? 0,
	causticPublished: snapshot?.caustic?.published ?? 0,
	causticWithheld: snapshot?.caustic?.withheld ?? 0,
	g3Requested: snapshot?.g3?.requested ?? 0,
	g3Published: snapshot?.g3?.published ?? 0,
	g3Finals: snapshot?.g3?.finals ?? 0,
	coordinatorRequested: snapshot?.coordinator?.requested ?? 0,
	coordinatorStarted: snapshot?.coordinator?.started ?? 0,
	coordinatorCompleted: snapshot?.coordinator?.completed ?? 0,
	transfers: transferRequests(snapshot),
});

const deltaCounters = (before, after) => {
	const flat = {};
	for (const key of [
		'navigationRequests',
		'navigationInstalls',
		'causticStarts',
		'causticPublished',
		'causticWithheld',
		'g3Requested',
		'g3Published',
		'g3Finals',
		'coordinatorRequested',
		'coordinatorStarted',
		'coordinatorCompleted',
	]) {
		flat[key] = (after[key] ?? 0) - (before[key] ?? 0);
	}
	const producers = new Set([...Object.keys(before.transfers ?? {}), ...Object.keys(after.transfers ?? {})]);
	const transfers = {};
	for (const name of [...producers].sort()) {
		transfers[name] = (after.transfers?.[name] ?? 0) - (before.transfers?.[name] ?? 0);
	}
	const transferTotal = Object.values(transfers).reduce((sum, value) => sum + value, 0);
	const flatValues = Object.values(flat);
	return {
		...flat,
		transfers,
		transferTotal,
		total: flatValues.reduce((sum, value) => sum + value, 0) + transferTotal,
	};
};

const server = await createServer({
	root: editorDir,
	configFile: join(editorDir, 'tests/e2e/g4-stage-6b/vite.config.ts'),
	server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
	logLevel: 'error',
});

let browser;
const failures = [];
const gate = (name, ok, detail) => {
	if (!ok) failures.push(`${name}: ${detail}`);
	return { name, ok: Boolean(ok), detail };
};

try {
	await server.listen();
	const baseUrl = server.resolvedUrls.local[0];
	browser = await chromium.launch({
		channel: 'chromium',
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	const page = await browser.newPage({ viewport: { width: 1920, height: 600 }, deviceScaleFactor: 1 });
	const pageErrors = [];
	page.on('pageerror', (error) => {
		pageErrors.push(String(error).slice(0, 800));
		console.log('PAGEERROR', String(error).slice(0, 800));
	});
	page.on('console', (message) => {
		if (message.type() === 'error') console.log('CONSOLE ERROR', message.text().slice(0, 800));
	});
	await page.addInitScript(
		({ causticBudget, causticProgressive }) => {
			globalThis.__BISKIQ_PERF__ = { enabled: true };
			globalThis.__biskiqCausticBudget = causticBudget;
			// Qualification budget runs one settled pass; WS5 progressive stages are
			// exercised by their own lane and would re-key the bounded WS2 run.
			globalThis.__biskiqCausticProgressive = causticProgressive;
			globalThis.__biskiqG3Passes = [1];
		globalThis.__biskiqHoldG3 = true;
		const pickPass = (pass) =>
			pass
				? {
						at: pass.at ?? null,
						final: pass.final ?? null,
						epoch: pass.epoch ?? null,
						epochCurrent: pass.epochCurrent ?? null,
						width: pass.width ?? null,
						height: pass.height ?? null,
						samples: pass.samples ?? null,
						passCount: pass.passCount ?? null,
					}
				: null;
		globalThis.__ws2State = () => {
			const qual = globalThis.__biskiqWorldQualification?.stage;
			if (!qual?.snapshot) return { phase: 'no-hooks' };
			const snap = qual.snapshot();
			const inspection = qual.causticNavigationInspection?.() ?? null;
			const caustic = snap.caustic;
			const nav = snap.causticNavigation;
			const g3 = snap.g3;
			return {
				phase: 'ok',
				d1: snap.skylight?.bounce?.d1
					? {
							status: snap.skylight.bounce.d1.status,
							quality: snap.skylight.bounce.d1.quality,
							level: snap.skylight.bounce.d1.level,
							labels: snap.skylight.bounce.d1.labels ?? null,
						}
					: null,
				caustic: caustic
					? {
							starts: caustic.starts,
							published: caustic.published,
							withheld: caustic.withheld,
							absent: caustic.absent ?? 0,
							lastStatus: caustic.lastStatus ?? null,
							lastReason: caustic.lastReason ?? null,
							generationId: caustic.generationId ?? null,
							lastReportLabels: caustic.lastReport?.labels ?? null,
						}
					: null,
				causticEvents:
					qual
						.telemetry?.()
						?.events?.caustic?.slice(-8)
						?.map((event) => ({
							event: event.event,
							reason: event.reason ?? null,
						})) ?? null,
				navigation: nav
					? {
							state: nav.state,
							reason: nav.reason ?? null,
							requests: nav.requests ?? 0,
							installs: nav.installs ?? 0,
							bytes: nav.bytes ?? 0,
							layoutKey: nav.layoutKey ?? null,
							level: nav.level ?? null,
							generationId: nav.generationId ?? null,
							installedKey: nav.installedKey ?? null,
							withheld: nav.withheld ?? 0,
							superseded: nav.superseded ?? 0,
							rejected: nav.rejected ?? 0,
							labels: nav.labels ?? null,
							stats: nav.lastStats ?? null,
						}
					: null,
				inspection: inspection
					? {
							rawEnabled: inspection.rawEnabled,
							returnEnabled: inspection.returnEnabled,
							siteAllocated: inspection.siteAllocated,
							siteVersion: inspection.siteVersion,
							site: inspection.site,
							raw: inspection.raw,
							ret: inspection.ret,
							surfaceVersion: inspection.surfaceVersion,
						}
					: null,
				g3: g3
					? {
							requested: g3.requested,
							published: g3.published,
							finals: g3.finals,
							shown: g3.shown ?? null,
							shownEpoch: g3.shownEpoch ?? null,
							epoch: g3.epoch ?? null,
						}
					: null,
				lastPass: pickPass(snap.lastPass),
				coordinator: snap.coordinator
					? {
							requested: snap.coordinator.requested ?? 0,
							started: snap.coordinator.started ?? 0,
							completed: snap.coordinator.completed ?? 0,
						}
					: null,
				optical: {
					transfers: Object.fromEntries(
						Object.entries(snap.optical?.transfers ?? {}).map(([name, entry]) => [
							name,
							{ requests: entry.requests ?? 0 },
						]),
					),
				},
			};
		};
	},
		{ causticBudget: CAUSTIC_BUDGET, causticProgressive: CAUSTIC_PROGRESSIVE },
	);
	await page.goto(`${baseUrl}tests/e2e/g4-stage-6b/mounted.html?backend=webgpu`);
	await page.waitForFunction(
		() =>
			typeof window.g4Exhibition?.load === 'function' &&
			typeof window.g4Control?.readState === 'function',
		null,
		{ timeout: 60_000 },
	);
	await page.evaluate(
		(options) => window.g4Exhibition.load(options),
		{ variant: 'ws2', compact: true, preview: false, revisionId: 'ws2-mounted-webgpu-1' },
	);
	await page.waitForFunction(
		() =>
			typeof window.__biskiqWorldQualification?.stage?.setPassCapture === 'function' &&
			typeof window.__biskiqWorldQualification?.stage?.retuneQualificationCaster === 'function' &&
			typeof window.__biskiqWorldQualification?.stage?.g3Readback === 'function' &&
			typeof window.__biskiqCanvasQualification?.stage?.read === 'function',
		null,
		{ timeout: 60_000 },
	);
	const retuned = await page.evaluate(() => {
		const qual = window.__biskiqWorldQualification.stage;
		qual.setPassCapture(true);
		const telemetry = qual.startTelemetry(2000);
		return { retuned: qual.retuneQualificationCaster({ ior: 6.5 }), telemetry };
	});
	console.log('RETUNE', JSON.stringify(retuned));

	const started = Date.now();
	let settledState = null;
	let holdReleased = false;
	let holdReleaseState = null;
	let lastLog = 0;
	let stableCount = 0;
	let stableSignature = '';
	let stallSignature = '';
	let stallSince = 0;
	let holdCandidateSignature = '';
	let holdCandidateCount = 0;
	while (Date.now() - started < 600_000) {
		const state = await page.evaluate(() => globalThis.__ws2State());
		if (Date.now() - lastLog > 10_000) {
			lastLog = Date.now();
			console.log(
				'POLL',
				Date.now() - started,
				JSON.stringify({
					d1: state.d1,
					caustic: state.caustic,
					nav: state.navigation
						? {
								state: state.navigation.state,
								reason: state.navigation.reason,
								requests: state.navigation.requests,
								installs: state.navigation.installs,
								generationId: state.navigation.generationId,
								layoutKey: state.navigation.layoutKey,
								withheld: state.navigation.withheld,
								superseded: state.navigation.superseded,
								labels: state.navigation.labels,
							}
						: null,
					g3: state.g3,
					pass: state.lastPass,
					causticEvents: state.causticEvents,
					coordinator: state.coordinator,
					optical: state.optical,
				}),
			);
		}
		if (
			!holdReleased &&
			state.phase === 'ok' &&
			state.d1?.status === 'converged' &&
			state.d1?.quality === 'qualified' &&
			state.d1?.level === 'fine' &&
			state.caustic?.published >= 1 &&
			state.caustic?.generationId
		) {
			// The coarse-D1 caustic attempt can legitimately answer absent
			// (zero-caustic-rhs); only a stable fine-D1 published generation is
			// the release point for the held G3 trace.
			const candidate = `${state.caustic.starts}|${state.caustic.published}|${state.caustic.absent}|${state.caustic.generationId}`;
			if (candidate === holdCandidateSignature) holdCandidateCount += 1;
			else {
				holdCandidateSignature = candidate;
				holdCandidateCount = 1;
			}
			if (holdCandidateCount >= 2) {
				holdReleased = true;
				holdReleaseState = state;
				console.log(
					'RELEASE_HOLD',
					Date.now() - started,
					JSON.stringify({ d1: state.d1, caustic: state.caustic }),
				);
				await page.evaluate(() => {
					globalThis.__biskiqHoldG3 = false;
				});
			}
		} else if (!holdReleased) {
			holdCandidateSignature = '';
			holdCandidateCount = 0;
		}
		const ready =
			state.phase === 'ok' &&
			state.d1?.status === 'converged' &&
			state.d1?.quality === 'qualified' &&
			state.d1?.level === 'fine' &&
			state.caustic?.starts >= 1 &&
			state.caustic?.published >= 1 &&
			state.caustic?.generationId &&
			state.navigation?.state === 'installed' &&
			state.navigation?.stats?.zero === false &&
			state.g3?.shown === true &&
			state.g3?.finals >= 1 &&
			state.lastPass?.final === true &&
			state.lastPass?.epochCurrent === true;
		if (ready) {
			const signature = `${state.lastPass.at}|${state.lastPass.epoch}|${state.caustic.generationId}|${state.navigation.generationId}|${state.g3.finals}`;
			if (signature === stableSignature) stableCount += 1;
			else {
				stableSignature = signature;
				stableCount = 1;
			}
			if (stableCount >= 2) {
				settledState = state;
				break;
			}
		} else {
			stableCount = 0;
			stableSignature = '';
		}
		if (
			state.phase === 'ok' &&
			state.d1?.status === 'converged' &&
			state.d1?.level === 'fine' &&
			(state.caustic?.published < 1 || !state.caustic?.generationId) &&
			!holdReleased
		) {
			const signature = `${state.d1.level}|${state.caustic.starts}|${state.caustic.published}|${state.caustic.absent}|${state.caustic.generationId}|${state.caustic.lastReason}`;
			if (signature === stallSignature) {
				if (Date.now() - stallSince > 20_000) {
					console.log('CAUSTIC_STALL', JSON.stringify({ d1: state.d1, caustic: state.caustic, events: state.causticEvents }));
					throw new Error('setup-stalled: fine D1 settled but caustic did not publish');
				}
			} else {
				stallSignature = signature;
				stallSince = Date.now();
			}
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	if (!settledState) throw new Error('setup-timeout: production chain did not settle within 600s');
	console.log('SETTLED', JSON.stringify({ ...settledState, causticEvents: undefined }));

	const points = RECEIVERS.map((receiver) => receiver.position)
	const settledPair = await page.evaluate(async ({ points }) => {
		const qual = window.__biskiqWorldQualification.stage;
		const capture = window.__biskiqCanvasCapture;
		if (typeof capture !== 'function') return { error: 'no-canvas-capture' };
		const before = globalThis.__ws2State();
		const viewBefore = window.__biskiqCanvasView?.('stage') ?? null;
		const t0 = performance.now();
		const on = await capture('stage', { mode: 'linear', points });
		const tOn = performance.now();
		qual.setCausticNavigationPresentation(false);
		const off = await capture('stage', { mode: 'linear', points });
		const tOff = performance.now();
		qual.setCausticNavigationPresentation(true);
		const after = globalThis.__ws2State();
		const viewAfter = window.__biskiqCanvasView?.('stage') ?? null;
		const raw = qual.g3Readback(
			points.map((position, index) => ({ name: `receiver-${index}`, position })),
		);
		let readback = raw;
		if (raw && typeof raw === 'object') {
			const { images, ...rest } = raw;
			readback = { ...rest, imagesBytes: Array.isArray(images) ? images.length : 0 };
		}
		const afterReadback = globalThis.__ws2State();
		return {
			before,
			after,
			afterReadback,
			viewBefore,
			viewAfter,
			on,
			off,
			readback,
			elapsed: { onMs: tOn - t0, offMs: tOff - tOn, totalMs: performance.now() - t0 },
		};
	}, { points });

	if (settledPair.error) throw new Error(`settled-pair: ${settledPair.error}`);
	console.log(
		'SETTLED_PAIR',
		JSON.stringify({
			elapsed: settledPair.elapsed,
			on: { ...captureSummary(settledPair.on), points: settledPair.on?.points },
			off: { ...captureSummary(settledPair.off), points: settledPair.off?.points },
			readback: settledPair.readback,
			counters: deltaCounters(settledPair.before, settledPair.after),
		}).slice(0, 12000),
	);

	// Bilinear pass-neighbour readback for the exact displayed G3 value.
	const passWidth = settledPair.readback?.width ?? 0;
	const passHeight = settledPair.readback?.height ?? 0;
	const capWidth = settledPair.on?.width ?? 0;
	const capHeight = settledPair.on?.height ?? 0;
	const neighborKeys = [];
	const sampleMapping = [];
	if (passWidth > 0 && passHeight > 0 && capWidth > 0 && capHeight > 0) {
		for (let index = 0; index < RECEIVERS.length; index += 1) {
			const point = settledPair.on?.points?.[index];
			if (!point?.inside) {
				sampleMapping.push(null);
				continue;
			}
			const cx = point.pixel[0];
			const cy = point.pixel[1];
			const tx = ((cx + 0.5) / capWidth) * passWidth - 0.5;
			const ty = ((cy + 0.5) / capHeight) * passHeight - 0.5;
			const x0 = Math.floor(tx);
			const y0 = Math.floor(ty);
			const fx = tx - x0;
			const fy = ty - y0;
			const corners = [
				{ x: Math.min(passWidth - 1, Math.max(0, x0)), y: Math.min(passHeight - 1, Math.max(0, y0)), w: (1 - fx) * (1 - fy) },
				{ x: Math.min(passWidth - 1, Math.max(0, x0 + 1)), y: Math.min(passHeight - 1, Math.max(0, y0)), w: fx * (1 - fy) },
				{ x: Math.min(passWidth - 1, Math.max(0, x0)), y: Math.min(passHeight - 1, Math.max(0, y0 + 1)), w: (1 - fx) * fy },
				{ x: Math.min(passWidth - 1, Math.max(0, x0 + 1)), y: Math.min(passHeight - 1, Math.max(0, y0 + 1)), w: fx * fy },
			];
			for (const corner of corners) neighborKeys.push([corner.x, corner.y]);
			sampleMapping.push({ cx, cy, tx, ty, x0, y0, fx, fy, corners });
		}
	}
	const neighborReadback = await page.evaluate((pixels) => {
		const qual = window.__biskiqWorldQualification?.stage;
		if (typeof qual?.g3Readback !== 'function') return { available: false, reason: 'no-hook' };
		const raw = qual.g3Readback([], pixels);
		return raw ? { available: Boolean(raw.available), pixels: raw.pixels ?? [] } : null;
	}, neighborKeys);
	const afterNeighbors = await page.evaluate(() => globalThis.__ws2State());
	const rawPixelMap = new Map(
		(neighborReadback?.pixels ?? []).map((entry) => [`${entry.pixel[0]},${entry.pixel[1]}`, entry.radiance]),
	);

	const settledSamples = [];
	let maxAbsResidual = 0;
	let maxRelResidual = 0;
	let maxNavDelta = 0;
	let maxAbsDoubleCountError = 0;
	let maxOwnedMagnitude = 0;
	let ownedCount = 0;
	for (let index = 0; index < RECEIVERS.length; index += 1) {
		const onPoint = settledPair.on?.points?.[index] ?? null;
		const offPoint = settledPair.off?.points?.[index] ?? null;
		const rbSample = settledPair.readback?.samples?.[index] ?? null;
		const mapping = sampleMapping[index] ?? null;
		const record = {
			name: RECEIVERS[index].name,
			inside: onPoint?.inside ?? false,
			pixel: onPoint?.pixel ?? null,
			nav: onPoint?.nav ?? null,
		};
		if (!onPoint?.value || !offPoint?.value || !mapping) {
			settledSamples.push({ ...record, skipped: true });
			continue;
		}
		let alphaSum = 0;
		const premulSum = [0, 0, 0];
		for (const corner of mapping.corners) {
			const radiance = rawPixelMap.get(`${corner.x},${corner.y}`);
			if (!radiance) continue;
			const a = radiance[3];
			alphaSum += corner.w * a;
			for (let c = 0; c < 3; c += 1) premulSum[c] += corner.w * radiance[c] * a;
		}
		const predicted = premulSum.map((sum, c) => sum + offPoint.value[c] * (1 - alphaSum));
		const navDelta = onPoint.value.map((v, c) => v - offPoint.value[c]);
		const residual = [0, 1, 2].map((c) => onPoint.value[c] - predicted[c]);
		const doubleCountError = [0, 1, 2].map(
			(c) => onPoint.value[c] - (predicted[c] + offPoint.value[c]),
		);
		const absResidualMax = Math.max(...residual.map(Math.abs));
		const predictedMax = Math.max(...predicted.map(Math.abs));
		const onMax = Math.max(...[0, 1, 2].map((c) => Math.abs(onPoint.value[c])));
		const relResidual = absResidualMax / Math.max(1e-6, predictedMax);
		const navDeltaMax = Math.max(...[0, 1, 2].map((c) => Math.abs(navDelta[c])));
		const doubleCountMax = Math.max(...doubleCountError.map(Math.abs));
		const owned = alphaSum >= 0.99;
		if (owned) {
			ownedCount += 1;
			maxAbsResidual = Math.max(maxAbsResidual, absResidualMax);
			maxRelResidual = Math.max(maxRelResidual, relResidual);
			maxNavDelta = Math.max(maxNavDelta, navDeltaMax);
			maxAbsDoubleCountError = Math.max(maxAbsDoubleCountError, doubleCountMax);
			maxOwnedMagnitude = Math.max(maxOwnedMagnitude, onMax);
		}
		settledSamples.push({
			...record,
			passAlphaInterpolated: round(alphaSum),
			passRadianceStraight: rbSample ? roundArray(rbSample.radiance) : null,
			captureOn: roundArray(onPoint.value),
			captureOff: roundArray(offPoint.value),
			navDelta: roundArray(navDelta),
			predicted: roundArray(predicted),
			residual: roundArray(residual),
			residualAbsMax: round(absResidualMax),
			residualRelToPredicted: round(relResidual),
			doubleCountErrorAbsMax: round(doubleCountMax),
			owned,
			ownedCounted: owned,
		});
	}

	// Moved-pose pair with a 1e-6 m camera jitter: keeps the view-settle timer
	// cleared so the pair snapshots the settled G3-hidden raster bank, then runs
	// a continuous 45-frame orbit burst in the same task before any rest timer.
	const moved = await page.evaluate(async ({ eye, target, fov, points, frames }) => {
		const qual = window.__biskiqWorldQualification.stage;
		const capture = window.__biskiqCanvasCapture;
		if (typeof capture !== 'function') return { error: 'no-canvas-capture' };
		// StageCamera realizes the evaluated lens before every frame, so a harness
		// pose change must go through the fixture evaluation (setPose), not the
		// raw CanvasCapture lens setter.
		const setView = (position) =>
			window.g4Exhibition.setPose({ eye: position, target, fov });
		const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
		setView(eye);
		let guard = 0;
		let postMoveShown = null;
		while (guard < 16) {
			guard += 1;
			await frame();
			const s = globalThis.__ws2State();
			postMoveShown = s?.g3?.shown ?? null;
			if (postMoveShown === false) break;
		}
		const afterMoveState = globalThis.__ws2State();
		let jitterOn = true;
		let flip = 0;
		const jitter = () => {
			if (!jitterOn) return;
			const delta = flip++ % 2 === 0 ? 1e-6 : -1e-6;
			setView([eye[0] + delta, eye[1], eye[2]]);
			requestAnimationFrame(jitter);
		};
		requestAnimationFrame(jitter);
		await frame();
		await frame();
		const before = globalThis.__ws2State();
		const t0 = performance.now();
		const on = await capture('stage', { mode: 'linear', points });
		const tOn = performance.now();
		qual.setCausticNavigationPresentation(false);
		const off = await capture('stage', { mode: 'linear', points });
		const tOff = performance.now();
		qual.setCausticNavigationPresentation(true);
		const after = globalThis.__ws2State();
		jitterOn = false;
		const motionBefore = globalThis.__ws2State();
		const viewStart = window.__biskiqCanvasView?.('stage') ?? null;
		const frameTimes = [];
		let viewSweepMax = 0;
		for (let index = 0; index < frames; index += 1) {
			const phase = (index + 1) / frames;
			const angle = 0.42 * Math.sin(phase * Math.PI * 2);
			const lift = 0.1 * Math.sin(phase * Math.PI * 3);
			setView([
				eye[0] + 0.35 * Math.sin(angle),
				eye[1] + lift,
				eye[2] + 0.35 * (1 - Math.cos(angle)),
			]);
			const f0 = performance.now();
			await frame();
			frameTimes.push(performance.now() - f0);
			const current = window.__biskiqCanvasView?.('stage');
			if (current?.position && viewStart?.position) {
				const dx = current.position[0] - viewStart.position[0];
				const dy = current.position[1] - viewStart.position[1];
				const dz = current.position[2] - viewStart.position[2];
				viewSweepMax = Math.max(viewSweepMax, Math.hypot(dx, dy, dz));
			}
		}
		const motionAfter = globalThis.__ws2State();
		const viewEnd = window.__biskiqCanvasView?.('stage') ?? null;
		return {
			afterMoveState,
			postMoveShown,
			guard,
			before,
			after,
			motionBefore,
			motionAfter,
			viewStart,
			viewEnd,
			viewSweepMax,
			on,
			off,
			frameCount: frameTimes.length,
			motionElapsedMs: frameTimes.reduce((sum, value) => sum + value, 0),
			movedShownBefore: before.g3?.shown ?? null,
			movedShownAfter: after.g3?.shown ?? null,
			elapsed: { onMs: tOn - t0, offMs: tOff - tOn, pairMs: tOff - t0 },
		};
	}, { eye: MOVE_EYE, target: POSE.target, fov: POSE.fov, points, frames: 45 });
	console.log(
		'MOVED',
		JSON.stringify({
			guard: moved.guard,
			postMoveShown: moved.postMoveShown,
			movedShownBefore: moved.movedShownBefore,
			movedShownAfter: moved.movedShownAfter,
			elapsed: moved.elapsed,
			frameCount: moved.frameCount,
			motionElapsedMs: round(moved.motionElapsedMs),
			viewSweepMax: round(moved.viewSweepMax),
			viewStart: moved.viewStart ? { position: moved.viewStart.position, fov: moved.viewStart.fov } : null,
			viewEnd: moved.viewEnd ? { position: moved.viewEnd.position, fov: moved.viewEnd.fov } : null,
			pairDelta: deltaCounters(moved.before, moved.after),
			motionDelta: deltaCounters(moved.motionBefore, moved.motionAfter),
			on: { ...captureSummary(moved.on), points: moved.on?.points },
			off: { ...captureSummary(moved.off), points: moved.off?.points },
		}).slice(0, 14000),
	);

	const movedSamples = [];
	let movedPositive = 0;
	let movedMaxDelta = 0;
	let movedPairMaxDelta = 0;
	for (let index = 0; index < RECEIVERS.length; index += 1) {
		const onPoint = moved.on?.points?.[index] ?? null;
		const offPoint = moved.off?.points?.[index] ?? null;
		const record = { name: RECEIVERS[index].name, inside: onPoint?.inside ?? false, pixel: onPoint?.pixel ?? null };
		if (!onPoint?.value || !offPoint?.value) {
			movedSamples.push({ ...record, skipped: true });
			continue;
		}
		const delta = onPoint.value.map((v, c) => v - offPoint.value[c]);
		const deltaMax = Math.max(...delta.map(Math.abs));
		const pairDelta = settledPair.on?.points?.[index]?.value
			? onPoint.value.map((v, c) => v - settledPair.on.points[index].value[c])
			: null;
		const pairDeltaMax = pairDelta ? Math.max(...pairDelta.map(Math.abs)) : 0;
		if (deltaMax > 0.1) movedPositive += 1;
		movedMaxDelta = Math.max(movedMaxDelta, deltaMax);
		movedPairMaxDelta = Math.max(movedPairMaxDelta, pairDeltaMax);
		movedSamples.push({
			...record,
			captureOn: roundArray(onPoint.value),
			captureOff: roundArray(offPoint.value),
			navDelta: roundArray(delta),
			navDeltaMax: round(deltaMax),
			poseDeltaMax: round(pairDeltaMax),
			positive: deltaMax > 0.1,
		});
	}

	let backendRead = null;
	try {
		backendRead = await page.evaluate(() => window.__biskiqCanvasQualification.stage.read());
	} catch (error) {
		backendRead = { error: String(error) };
	}
	const backend = backendRead
		? {
				backend: backendRead.backend ?? null,
				observedBackend: backendRead.observedBackend ?? null,
				backendMatches: backendRead.backendMatches ?? null,
				rendererBackendFlag: backendRead.rendererBackendFlag ?? null,
				backendClass: backendRead.backendClass ?? null,
				rendererClass: backendRead.rendererClass ?? null,
				canvas: backendRead.device?.canvas ?? null,
				navigatorGpu: backendRead.device?.navigatorGpu ?? null,
				userAgent: backendRead.device?.userAgent ?? null,
				webgpu: backendRead.device?.webgpu ?? null,
				toneMapping: backendRead.renderer?.toneMapping ?? null,
				outputColorSpace: backendRead.renderer?.outputColorSpace ?? null,
			}
		: null;

	const settledDelta = deltaCounters(settledPair.before, settledPair.after);
	const afterReadbackDelta = deltaCounters(settledPair.after, settledPair.afterReadback);
	const neighborsDelta = deltaCounters(settledPair.afterReadback, afterNeighbors);
	const movedPairDelta = deltaCounters(moved.before, moved.after);
	const motionDelta = deltaCounters(moved.motionBefore, moved.motionAfter);
	const settledInspection = inspectionSummary(settledPair.after?.inspection);
	const movedInspection = inspectionSummary(moved.after?.inspection);
	const motionInspection = inspectionSummary(moved.motionAfter?.inspection);
	const productionNonZero = (state, inspection) => {
		const stats = state?.navigation?.stats;
		return Boolean(
			state?.navigation?.state === 'installed' &&
				stats &&
				stats.zero === false &&
				stats.siteCount > 0 &&
				stats.chartSamples > 0 &&
				stats.mappedChartSamples > 0 &&
				(stats.unmappedChartSamples ?? 0) === 0 &&
				stats.rawPeak > 0 &&
				stats.returnPeak > 0 &&
				inspection?.rawEnabled === true &&
				inspection?.returnEnabled === true &&
				inspection?.site?.nonzero > 0 &&
				inspection?.raw?.nonzero > 0 &&
				inspection?.ret?.nonzero > 0,
		);
	};
	const viewMoved = moved.viewSweepMax > 0.1;
	const passAtStable =
		settledPair.before?.lastPass?.at === settledPair.after?.lastPass?.at &&
		settledPair.after?.lastPass?.at === settledPair.afterReadback?.lastPass?.at &&
		settledPair.afterReadback?.lastPass?.at === afterNeighbors?.lastPass?.at &&
		settledPair.after?.lastPass?.at === moved.before?.lastPass?.at &&
		moved.before?.lastPass?.at === moved.after?.lastPass?.at;
	const navStable =
		settledPair.after?.navigation?.state === 'installed' &&
		settledPair.after?.navigation?.generationId === settledState.navigation?.generationId &&
		settledPair.after?.navigation?.layoutKey === settledState.navigation?.layoutKey &&
		moved.after?.navigation?.state === 'installed' &&
		moved.after?.navigation?.generationId === settledState.navigation?.generationId &&
		moved.after?.navigation?.layoutKey === settledState.navigation?.layoutKey &&
		moved.motionAfter?.navigation?.state === 'installed' &&
		moved.motionAfter?.navigation?.generationId === settledState.navigation?.generationId &&
		moved.motionAfter?.navigation?.layoutKey === settledState.navigation?.layoutKey &&
		moved.motionAfter?.g3?.shown === false;

	const gates = [
		gate(
			'webgpu-backend',
			backend?.backend === 'webgpu' &&
				backend?.observedBackend === 'webgpu' &&
				backend?.backendMatches === true &&
				backend?.rendererBackendFlag === true &&
				backend?.navigatorGpu === true,
			JSON.stringify({
				backend: backend?.backend,
				observedBackend: backend?.observedBackend,
				backendMatches: backend?.backendMatches,
				rendererBackendFlag: backend?.rendererBackendFlag,
				navigatorGpu: backend?.navigatorGpu,
			}),
		),
		gate(
			'production-nonzero-source-banks',
			productionNonZero(settledState, settledInspection),
			JSON.stringify({ stats: settledState.navigation?.stats, inspection: settledInspection }),
		),
		gate(
			'no-page-errors',
			pageErrors.length === 0,
			JSON.stringify(pageErrors.slice(0, 5)),
		),
		gate(
			'settled-ready-before-captures',
			Boolean(
				settledPair.before?.g3?.shown === true &&
					settledPair.before?.lastPass?.final === true &&
					settledPair.before?.navigation?.state === 'installed' &&
					settledPair.readback?.available === true &&
					settledPair.readback?.final === true &&
					settledPair.readback?.epochCurrent === true &&
					settledPair.readback?.shown === true,
			),
			JSON.stringify({
				g3: settledPair.before?.g3,
				lastPass: settledPair.before?.lastPass,
				readback: settledPair.readback
					? {
							available: settledPair.readback.available,
							final: settledPair.readback.final,
							epochCurrent: settledPair.readback.epochCurrent,
							shown: settledPair.readback.shown,
							width: settledPair.readback.width,
							height: settledPair.readback.height,
						}
					: null,
			}),
		),
		gate(
			'g3-overlay-visible-on-settled-samples',
			settledSamples.length === RECEIVERS.length && ownedCount >= 3,
			JSON.stringify({
				ownedCount,
				requiredOwned: 3,
				samples: settledSamples.map((s) => ({
					name: s.name,
					owned: s.owned,
					passAlphaInterpolated: s.passAlphaInterpolated,
				})),
			}),
		),
		gate(
			'settled-g3-premultiplied-no-double-count',
			settledPair.readback?.g4?.additiveOk === true &&
				settledPair.readback?.g4?.recomputedMaxAdditiveError === 0 &&
				settledPair.readback?.g4?.ownedPixels > 0 &&
				ownedCount >= 3 &&
				maxRelResidual <= 0.005 &&
				maxAbsResidual <= Math.max(0.01, 0.005 * maxOwnedMagnitude) &&
				maxNavDelta <= 0.01 &&
				maxAbsDoubleCountError > maxAbsResidual * 5 + 0.5,
			JSON.stringify({
				g4: settledPair.readback?.g4,
				ownedCount,
				maxAbsResidual: round(maxAbsResidual),
				maxRelResidual: round(maxRelResidual),
				maxNavDelta: round(maxNavDelta),
				maxAbsDoubleCountError: round(maxAbsDoubleCountError),
				maxOwnedMagnitude: round(maxOwnedMagnitude),
			}),
		),
		gate(
			'settled-pair-no-requests',
			settledDelta.total === 0 && afterReadbackDelta.total === 0 && neighborsDelta.total === 0,
			JSON.stringify({ settledDelta, afterReadbackDelta, neighborsDelta }),
		),
		gate(
			'settled-pass-and-navigation-stable',
			passAtStable && navStable,
			JSON.stringify({ passAtStable, navStable }),
		),
		gate(
			'moved-overlay-hidden-before-and-after-pair',
			moved.postMoveShown === false &&
				moved.movedShownBefore === false &&
				moved.movedShownAfter === false &&
				moved.before?.g3?.finals === settledState.g3?.finals,
			JSON.stringify({
				guard: moved.guard,
				postMoveShown: moved.postMoveShown,
				before: moved.movedShownBefore,
				after: moved.movedShownAfter,
				g3Finals: { settled: settledState.g3?.finals, before: moved.before?.g3?.finals, after: moved.after?.g3?.finals },
			}),
		),
		gate(
			'moved-raster-nonzero-caustic-contribution',
			productionNonZero(moved.after, movedInspection) &&
				movedPositive === RECEIVERS.length &&
				movedMaxDelta > 0.1 &&
				movedPairMaxDelta > 0.01,
			JSON.stringify({
				positive: movedPositive,
				required: RECEIVERS.length,
				maxDelta: round(movedMaxDelta),
				maxPoseDelta: round(movedPairMaxDelta),
				stats: moved.after?.navigation?.stats,
				inspection: movedInspection,
			}),
		),
		gate(
			'moved-pair-no-requests',
			movedPairDelta.total === 0,
			JSON.stringify(movedPairDelta),
		),
		gate(
			'active-motion-zero-new-requests',
			motionDelta.total === 0 &&
				moved.motionBefore?.navigation?.state === 'installed' &&
				moved.motionAfter?.navigation?.state === 'installed' &&
				moved.motionAfter?.g3?.shown === false &&
				productionNonZero(moved.motionAfter, motionInspection),
			JSON.stringify({
				motionDelta,
				navBefore: moved.motionBefore?.navigation?.state,
				navAfter: moved.motionAfter?.navigation?.state,
				g3ShownAfter: moved.motionAfter?.g3?.shown,
				inspection: motionInspection,
			}),
		),
		gate(
			'active-motion-view-changed',
			moved.frameCount >= 45 && moved.motionElapsedMs > 100 && viewMoved,
			JSON.stringify({
				frameCount: moved.frameCount,
				motionElapsedMs: round(moved.motionElapsedMs),
				viewSweepMax: round(moved.viewSweepMax),
				viewStart: moved.viewStart?.position ?? null,
				viewEnd: moved.viewEnd?.position ?? null,
			}),
		),
	];

	const record = {
		schema: 'biskiq.g4-stage-6b.ws2-mounted-webgpu/1',
		title: 'G4 Stage 6b WS2 mounted WebGPU Class P live-pixel evidence',
		qualificationClass: 'P',
		classification:
			'Class P live-pixel proof on a mounted production WebGPU canvas; not a Class D physical M2 timing or memory measurement (stays WS6-measure).',
		generatedAt: new Date().toISOString(),
		run: {
			command: 'node apps/editor/tests/e2e/g4-stage-6b/ws2-mounted-webgpu.mjs <outDir>',
			url: 'tests/e2e/g4-stage-6b/mounted.html?backend=webgpu',
			load: { variant: 'ws2', compact: true, preview: false, revisionId: 'ws2-mounted-webgpu-1' },
			devControls: {
				holdG3UntilFineCausticPublished: true,
				causticBudget: CAUSTIC_BUDGET,
				causticProgressive: CAUSTIC_PROGRESSIVE,
				g3Passes: [1],
				setPassCapture: true,
				qualificationCasterIor: 6.5,
				restore: 'setCausticNavigationPresentation(true) after every hidden-overlay capture',
			},
			receivers: RECEIVERS,
			pose: POSE,
			movedPose: { eye: MOVE_EYE, target: POSE.target, fov: POSE.fov },
			proc: {
				platform: process.platform,
				arch: process.arch,
				node: process.version,
				cpus: (await import('node:os')).cpus().length,
				chromiumArgs: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
				channel: 'chromium',
				viewport: { width: 1920, height: 600, deviceScaleFactor: 1 },
			},
		},
		provenance: provenance(),
		backend,
		holdRelease: holdReleaseState,
		setup: settledState,
		settled: {
			elapsed: settledPair.elapsed,
			viewBefore: settledPair.viewBefore,
			viewAfter: settledPair.viewAfter,
			stateBefore: settledPair.before,
			stateAfter: settledPair.after,
			stateAfterReadback: settledPair.afterReadback,
			stateAfterNeighbors: afterNeighbors,
			captureOn: captureSummary(settledPair.on),
			captureOff: captureSummary(settledPair.off),
			readback: settledPair.readback,
			neighborReadback: {
				available: neighborReadback?.available ?? null,
				pixelCount: neighborReadback?.pixels?.length ?? 0,
				uniquePassPixels: rawPixelMap.size,
			},
			samples: settledSamples,
			aggregate: {
				ownedCount,
				requiredOwned: 3,
				maxAbsResidual: round(maxAbsResidual),
				maxRelResidual: round(maxRelResidual),
				maxNavDelta: round(maxNavDelta),
				maxAbsDoubleCountError: round(maxAbsDoubleCountError),
				maxOwnedMagnitude: round(maxOwnedMagnitude),
				bilinearMapping: 'tx=((cx+0.5)/captureWidth)*passWidth-0.5; premultiplied rgb*a weighted sum plus captureOff*(1-alphaSum)',
			},
			deltas: {
				capturePair: settledDelta,
				readback: afterReadbackDelta,
				neighborReadback: neighborsDelta,
			},
		},
		moved: {
			elapsed: moved.elapsed,
			frameCount: moved.frameCount,
			motionElapsedMs: round(moved.motionElapsedMs),
			viewSweepMax: round(moved.viewSweepMax),
			guard: moved.guard,
			postMoveShown: moved.postMoveShown,
			viewStart: moved.viewStart,
			viewEnd: moved.viewEnd,
			stateAfterMove: moved.afterMoveState,
			stateBefore: moved.before,
			stateAfter: moved.after,
			stateMotionBefore: moved.motionBefore,
			stateMotionAfter: moved.motionAfter,
			captureOn: captureSummary(moved.on),
			captureOff: captureSummary(moved.off),
			samples: movedSamples,
			positiveSamples: movedPositive,
			maxDelta: round(movedMaxDelta),
			maxPoseDelta: round(movedPairMaxDelta),
			deltas: { capturePair: movedPairDelta, motionBurst: motionDelta },
		},
		gates,
		failures,
		acceptance: {
			nonZeroRasterCausticContributionDuringNavigation: gates.find(
				(g) => g.name === 'moved-raster-nonzero-caustic-contribution',
			)?.ok === true,
			cleanG3ReplacementNoDoubleCountOnSettledOwnedPixels: gates.find(
				(g) => g.name === 'settled-g3-premultiplied-no-double-count',
			)?.ok === true,
			zeroNewRequestsDuringActiveCameraMotion: gates.find(
				(g) => g.name === 'active-motion-zero-new-requests',
			)?.ok === true,
			allGatesPass: failures.length === 0,
		},
	};
	await mkdir(outDir, { recursive: true });
	const jsonPath = join(outDir, 'ws2-mounted-webgpu.json');
	await writeFile(jsonPath, `${JSON.stringify(record, null, 2)}\n`);
	const settledPng = await decodePng(settledPair.on?.dataUrl);
	if (settledPng) await writeFile(join(outDir, 'ws2-live-pixel-settled-on.png'), settledPng);
	const movedPng = await decodePng(moved.on?.dataUrl);
	if (movedPng) await writeFile(join(outDir, 'ws2-live-pixel-moved-on.png'), movedPng);
	console.log('WROTE', jsonPath);
	console.log('GATES', JSON.stringify(gates.map((g) => ({ name: g.name, ok: g.ok }))));
	console.log('ACCEPTANCE', JSON.stringify(record.acceptance));
	if (failures.length > 0) {
		console.log('FAILURES', JSON.stringify(failures));
		process.exitCode = 1;
	}
} catch (error) {
	console.log('RUNNER ERROR', error?.stack ?? String(error));
	process.exitCode = 1;
} finally {
	await browser?.close().catch(() => {});
	await server.close().catch(() => {});
}
