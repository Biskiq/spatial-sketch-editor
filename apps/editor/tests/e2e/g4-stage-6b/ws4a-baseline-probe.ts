/**
 * G4 Stage 6b WS4a · paired lifecycle probe for the pinned baseline and the
 * WS4a candidate. Compatible with the baseline worker harness (no WS4a-only
 * options or statistics are required) so the same file runs unchanged at the
 * pinned baseline commit and on the WS4a branch.
 *
 *   npx vite-node --config apps/editor/vitest.config.ts \
 *     apps/editor/tests/e2e/g4-stage-6b/ws4a-baseline-probe.ts <output.json>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setup, until } from '../../lib/render/g4/stage-6a-worker-harness';

const round = (value: number, digits = 4) => Number(value.toPrecision(digits));
const outPath = resolve(process.cwd(), process.argv[2] ?? '/tmp/ws4a-lifecycle-probe.json');
const label = process.argv[3] ?? process.env.G4_WS4A_PROBE_LABEL ?? 'unlabelled';

async function measure() {
	const state = setup();
	try {
		await state.settle();
		const initialFrame = state.frame();
		if (initialFrame.state === 'valid') throw new Error('unexpected pre-solve presentation');
		await until(() => state.controller.stats().published === 1, 'initial publication');
		const presented = state.frame();
		if (presented.state !== 'valid') throw new Error('initial presentation is not valid');
		const initial = state.controller.stats();
		const initialRequests = state.worker().causticRequests;

		// Camera rest: views change, no physical dependency changes.
		for (const view of ['view-b', 'view-c', 'view-a']) {
			if (state.frame(view).state !== 'valid') throw new Error(`orbit view ${view} lost presentation`);
		}
		const afterOrbit = state.controller.stats();
		const orbit = {
			startsDelta: afterOrbit.starts - initial.starts,
			publishedDelta: afterOrbit.published - initial.published,
			workerRequestsDelta: state.worker().causticRequests - initialRequests,
		};

		// D1 transition with unchanged physical dependencies (display-page replan / camera rest).
		state.unsettle();
		const hidden = state.frame();
		const settleStarted = performance.now();
		await state.settle();
		const d1SettleMs = performance.now() - settleStarted;
		const before = state.controller.stats();
		const requestsBefore = state.worker().causticRequests;
		const presentationStarted = performance.now();
		const firstFrame = state.frame();
		let validAfterResettle = firstFrame.state === 'valid';
		if (!validAfterResettle) {
			await until(
				() => state.controller.stats().published === before.published + 1,
				'post-D1 caustic publication',
			);
			validAfterResettle = state.frame().state === 'valid';
		}
		const timeToValidAfterResettleMs = performance.now() - presentationStarted;
		const after = state.controller.stats();
		const d1Transition = {
			hiddenFailClosed: hidden.state !== 'valid',
			validAfterResettle,
			frameWasValidImmediately: firstFrame.state === 'valid',
			startsDelta: after.starts - before.starts,
			publishedDelta: after.published - before.published,
			workerRequestsDelta: state.worker().causticRequests - requestsBefore,
			reusedDelta:
				typeof after.reused === 'number' && typeof before.reused === 'number'
					? after.reused - before.reused
					: null,
			d1SettleMs: round(d1SettleMs, 4),
			timeToValidAfterResettleMs: round(timeToValidAfterResettleMs, 4),
			totalAfterD1Ms: round(d1SettleMs + timeToValidAfterResettleMs, 4),
		};

		// Receiver geometry: eight distinct shading keys in one geometry epoch.
		const roughnesses = [0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16];
		const shading = [];
		let expected = after.published;
		for (const roughness of roughnesses) {
			state.mirrorMaterial.roughness = roughness;
			const hiddenNow = state.frame().state !== 'valid';
			const started = performance.now();
			await until(
				() => state.controller.stats().published === expected + 1,
				`shading publication ${roughness}`,
			);
			expected += 1;
			const status = state.frame();
			const latencyMs = performance.now() - started;
			const stats = state.controller.stats();
			const report = stats.lastReport;
			shading.push({
				roughness,
				hiddenFailClosed: hiddenNow,
				valid: status.state === 'valid',
				latencyMs: round(latencyMs, 4),
				receiverTimingsMs: round(report?.timingsMs?.receivers ?? 0, 4),
				totalTimingsMs: round(report?.timingsMs?.total ?? 0, 4),
				geometryReused: report?.lifecycle?.receiverGeometryReused ?? null,
				geometryCache: report?.lifecycle?.receiverGeometryCache
					? {
							builds: report.lifecycle.receiverGeometryCache.builds,
							reuses: report.lifecycle.receiverGeometryCache.reuses,
							invalidations: report.lifecycle.receiverGeometryCache.invalidations,
							releases: report.lifecycle.receiverGeometryCache.releases,
						}
					: null,
				starts: stats.starts,
				published: stats.published,
				workerRequests: state.worker().causticRequests,
			});
		}
		const final = state.controller.stats();
		return {
			label,
			initial: {
				starts: initial.starts,
				published: initial.published,
				workerRequests: initialRequests,
			},
			orbit,
			d1Transition,
			shading,
			shadingSummary: {
				edits: shading.length,
				receiverTimingsTotalMs: round(
					shading.reduce((sum, row) => sum + row.receiverTimingsMs, 0),
					4,
				),
				receiverTimingsMedianMs: round(
					[...shading].map((row) => row.receiverTimingsMs).sort((a, b) => a - b)[
						Math.floor(shading.length / 2)
					] ?? 0,
					4,
				),
				latencyTotalMs: round(
					shading.reduce((sum, row) => sum + row.latencyMs, 0),
					4,
				),
				latencyMedianMs: round(
					[...shading].map((row) => row.latencyMs).sort((a, b) => a - b)[
						Math.floor(shading.length / 2)
					] ?? 0,
					4,
				),
				totalTimingsTotalMs: round(
					shading.reduce((sum, row) => sum + row.totalTimingsMs, 0),
					4,
				),
				geometryCacheAvailable: shading.at(-1)?.geometryCache != null,
				geometryBuilds: shading.at(-1)?.geometryCache
					? shading.at(-1)!.geometryCache!.builds
					: shading.length,
				geometryReuses: shading.at(-1)?.geometryCache
					? shading.at(-1)!.geometryCache!.reuses
					: 0,
			},
			final: {
				starts: final.starts,
				published: final.published,
				workerRequests: state.worker().causticRequests,
				valid: state.frame().state === 'valid',
			},
		};
	} finally {
		state.dispose();
	}
}

const result = await measure();
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`);
console.log(
	JSON.stringify({
		label,
		outPath,
		orbit: result.orbit,
		d1Transition: result.d1Transition,
		shadingSummary: result.shadingSummary,
	}),
);
