// I1 qualification runner. Start the standalone Vite server first from apps/editor:
//   npx vite --config vite.lf3-qualification.config.ts --host 127.0.0.1 --port 5357 --strictPort
// then run:
//   node tests/e2e/i1-qualification/run.mjs <evidence-directory>
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const port = process.env.I1_PORT ?? '5357';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
const errors = [];
let report;
try {
	const page = await browser.newPage({ viewport: { width: 960, height: 700 }, deviceScaleFactor: 1 });
	page.on('pageerror', (error) => errors.push(String(error)));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	await page.goto(`http://127.0.0.1:${port}/tests/e2e/i1-qualification/index.html`);
	await page.waitForFunction(() => window.__i1Qualification !== undefined, null, { timeout: 60_000 });
	report = await page.evaluate(async () => await window.__i1Qualification.result);
	await page.screenshot({ path: join(output, 'i1-page.png') });
	await page.close();
} finally {
	await browser.close();
}
report.errors = errors;

// True cold sliced timing needs a fresh browser/GPU process: the main page has
// already compiled PMREM shaders during its first monolithic filter run.
let isolated;
try {
	const coldBrowser = await chromium.launch({
		headless: true,
		args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	});
	try {
		const coldPage = await coldBrowser.newPage({ viewport: { width: 960, height: 700 }, deviceScaleFactor: 1 });
		await coldPage.goto(
			`http://127.0.0.1:${port}/tests/e2e/i1-qualification/index.html?mode=cold-sliced`,
		);
		await coldPage.waitForFunction(() => window.__i1Qualification !== undefined, null, { timeout: 60_000 });
		isolated = await coldPage.evaluate(async () => await window.__i1Qualification.result);
		await coldPage.close();
	} finally {
		await coldBrowser.close();
	}
} catch (error) {
	isolated = { ok: false, error: String(error) };
}
report.isolatedColdSliced = isolated;
await writeFile(join(output, 'webgpu.json'), JSON.stringify(report, null, 2));
await writeFile(join(output, 'webgpu-cold-sliced.json'), JSON.stringify(isolated, null, 2));

if (!report.ok) {
	console.error('I1 qualification failed:', report.error);
	process.exitCode = 1;
} else {
	const failures = [];
	const expect = (condition, message) => {
		if (!condition) failures.push(message);
	};
	const diff = report.differential;
	expect(diff.slicedCapable === true, 'sliced r187 path is available on WebGPU');
	expect(diff.faces === 6 && diff.mipCount === 6, 'all six faces and six mip levels compared');
	expect(diff.monolithicVsSliced.maxAbs === 0, 'sliced and monolithic results are texel-identical');
	expect(diff.monolithicColdVsWarm.maxAbs === 0, 'monolithic cold and warm results are identical');
	expect(diff.slicedColdVsWarm.maxAbs === 0, 'sliced cold and warm results are identical');
	expect(errors.length === 0, `no browser or GPU validation errors: ${errors.join('; ')}`);

	const production = report.productionCapture;
	expect(production.cold.local.installs === 1, 'cold production capture installs once');
	expect(production.cold.local.slicedFilterRuns === 1, 'cold production capture uses the sliced filter');
	expect(production.cold.local.filterSlices === 7, 'cold production capture submits seven slices');
	expect(production.cold.local.fallbackFilterRuns === 0, 'cold production capture does not fall back');
	expect(production.cold.local.resources.totalBytes > 0, 'cold capture ledger is populated');
	expect(production.cold.coordinator.peakActiveGpuGroups === 1, 'cold capture keeps one GPU group');
	expect(production.cold.coordinator.activeTokens === 0, 'cold capture closes its token after install');
	expect(production.warm.local.installs === 2, 'warm production capture installs once more');
	expect(production.warm.local.slicedFilterRuns === 2, 'warm production capture uses the sliced filter');
	expect(production.warm.local.filterSlices === 14, 'two captures submit fourteen slices');
	expect(production.warm.coordinator.peakActiveGpuGroups === 1, 'warm capture keeps one GPU group');
	expect(production.idle.quiet === true, 'settled production world issues no work');
	expect(production.disposed.ledgerZero === true, 'production capture teardown drains its ledger');

	const lifecycle = report.lifecycle;
	expect(lifecycle.repaintBetweenFaces.error?.startsWith('AbortError'), 'repaint between faces aborts');
	expect(lifecycle.repaintBetweenFaces.local.faces === 2, 'repaint after two faces draws no third face');
	expect(lifecycle.repaintBetweenFaces.local.installs === 0, 'repaint between faces installs nothing');
	expect(lifecycle.repaintBetweenFaces.local.filterRuns === 0, 'repaint between faces never filters');
	expect(lifecycle.repaintBetweenFaces.disposedZero === true, 'repaint between faces drains its ledger');

	expect(lifecycle.undoBeforeFinalMip.error?.startsWith('AbortError'), 'Undo before final mip aborts');
	expect(lifecycle.undoBeforeFinalMip.local.faces === 6, 'Undo before final mip drew all six faces');
	expect(lifecycle.undoBeforeFinalMip.local.installs === 0, 'Undo before final mip installs nothing');
	expect(lifecycle.undoBeforeFinalMip.disposedZero === true, 'Undo before final mip drains its ledger');

	expect(lifecycle.undoLastMip.beforeFinalSlice.slicesSubmitted === 6, 'first six slices advance before cancel');
	expect(lifecycle.undoLastMip.beforeFinalSlice.status === 'cancelled', 'stale guard cancels the final slice');
	expect(lifecycle.undoLastMip.afterFinalMip.steps === 7, 'all seven slices complete before stale verify');
	expect(lifecycle.undoLastMip.afterFinalMip.verified === false, 'stale verify rejects the final handover');
	expect(lifecycle.undoLastMip.afterFinalMip.droppedAfterStaleVerify === true, 'stale target dropped once');
	expect(lifecycle.undoLastMip.ledger.totalTargets === 0, 'stale last-mip filter drains its ledger');

	expect(lifecycle.deviceLoss.error?.startsWith('AbortError'), 'device loss aborts');
	expect(lifecycle.deviceLoss.coordinator.deviceGeneration === 2, 'device generation advanced');
	expect(lifecycle.deviceLoss.local.installs === 0, 'device loss installs nothing');
	expect(lifecycle.deviceLoss.coordinator.activeTokens === 0, 'device loss closes the token');
	expect(lifecycle.deviceLoss.disposedZero === true, 'device loss drains its ledger');

	expect(lifecycle.rapidReversal.staleError?.startsWith('AbortError'), 'reversed run is cancelled');
	expect(lifecycle.rapidReversal.staleLocal.installs === 0, 'cancelled reversal installs nothing');
	expect(lifecycle.rapidReversal.finalProductKey === 'reversal-final', 'only final accepted state installs');
	expect(lifecycle.rapidReversal.finalLocal.installs === 1, 'one install after recovery');
	expect(lifecycle.rapidReversal.disposedZero === true, 'reversal drains its ledger');

	const concurrent = lifecycle.concurrentProducers;
	expect(concurrent.whileProbeHeld.captureFaces === 0, 'capture queues behind another producer GPU group');
	expect(concurrent.whileProbeHeld.coordinator.activeGpuGroups === 1, 'one active GPU group while held');
	expect(concurrent.whileProbeHeld.coordinator.queuedGpu >= 1, 'capture GPU unit waits in the queue');
	expect(concurrent.coordinator.peakActiveGpuGroups === 1, 'concurrent producers never exceed one GPU group');
	expect(concurrent.productKey === 'concurrent-producer', 'queued capture completes after release');
	expect(concurrent.disposedZero === true, 'concurrent producer test drains its ledger');

		const bounded = report.boundedWorker;
	expect(bounded.ack.ok === true, 'bounded worker snapshot is acknowledged only after integration');
	expect(bounded.ack.realm === 1 && bounded.ack.deviceGeneration === 1, 'bounded ack carries complete realm/generation identity');
	expect(bounded.header === true && bounded.page === true, 'bounded product emits header and page through real Worker');
	expect(bounded.pageBytes.slice(0, 8).join(',') === '1,2,3,4,5,6,7,8', 'bounded page bytes preserve snapshot data');
	expect(bounded.liveAfterProduct === 2, 'product header/page leases are owned by their consumer');
	expect(bounded.liveAfterRelease === 0, 'release from the last consumer retires both leases');
	expect(bounded.delayedPages === 0, 'cancelled bounded request publishes no page');
	expect(bounded.delayedError === 'cancelled', 'cancelled bounded request rejects the consumer');
	expect(bounded.stats.cancelled === 1 && bounded.stats.releasedLeases >= 2, 'bounded stats record cancellation and release');
	const legacy = report.sceneCancellation;
	expect(legacy?.baseline?.maxActive === 2, 'early-dispatch baseline shows cancelled and replacement jobs overlapping in the real Worker');
	expect(legacy?.baseline?.overlap === true, 'early-dispatch baseline starts replacement before the cancelled job settles');
	expect(legacy?.baseline?.replacementPostedBeforeCancelAck === true, 'early-dispatch baseline posts replacement before the terminal cancelled reply');
	expect(legacy?.fixed?.maxActive === 1, 'production client keeps real Worker execution at one admitted job across cancellation/replacement');
	expect(legacy?.fixed?.cancelledBeforeSettled === true, 'cancelled job remains active until it settles');
	expect(legacy?.fixed?.settledBeforeCancelAck === true, 'the terminal cancelled reply is sent only after the cancelled job settles');
	expect(legacy?.fixed?.replacementAfterCancelAck === true, 'replacement execution starts only after the terminal cancelled reply');
	expect(legacy?.fixed?.replacementPostedAfterCancelAckReceived === true, 'production client posts replacement only after receiving the terminal cancelled reply');
	expect(legacy?.fixed?.cancelPostedBeforeReplacement === true, 'production client posts cancel before replacement');
	expect(report.errors.length === 0, 'no browser errors after completion');
		expect(report.isolatedColdSliced?.ok === true, 'fresh-browser cold sliced timing completes');
		expect(
			report.isolatedColdSliced?.slicedCapable === true,
			'fresh-browser cold sliced run uses the sliced path',
		);
		expect(
			report.isolatedColdSliced?.timing?.cold?.slices === 7,
			'fresh-browser cold sliced run submits seven slices',
		);
		expect(
			report.isolatedColdSliced?.ledger?.totalTargets === 0,
			'fresh-browser cold sliced ledger drains after disposal',
		);
	if (failures.length > 0) {
		console.error('I1 qualification failed:', failures);
		process.exitCode = 1;
	} else {
		console.log(
			JSON.stringify({
				ok: true,
				differential: {
					texels: diff.monolithicVsSliced.texels,
					maxAbs: diff.monolithicVsSliced.maxAbs,
				},
				timing: {
					monoColdFreshPage: report.timing.directFilters.monolithicCold.totalMs,
					monoWarm: report.timing.directFilters.monolithicWarm.totalMs,
					slicedAfterMonoCold: report.timing.directFilters.slicedCold.totalMs,
					slicedWarm: report.timing.directFilters.slicedWarm.totalMs,
					slicedColdFreshBrowser: report.isolatedColdSliced?.timing?.cold?.totalMs ?? null,
					slicedWarmFreshBrowser: report.isolatedColdSliced?.timing?.warm?.totalMs ?? null,
					productionColdHandover: production.cold.handoverMs,
					productionWarmHandover: production.warm.handoverMs,
				},
				samples: {
					count: report.samples.count,
					worstMonolithicRelError: report.samples.worstMonolithicRelError,
					worstSlicedRelError: report.samples.worstSlicedRelError,
				},
				boundedWorker: {
					ack: report.boundedWorker.ack,
					pageBytes: report.boundedWorker.pageBytes.slice(0, 8),
					delayedError: report.boundedWorker.delayedError,
					delayedPages: report.boundedWorker.delayedPages,
					cancelled: report.boundedWorker.stats.cancelled,
					releasedLeases: report.boundedWorker.stats.releasedLeases,
				},
				sceneCancellation: {
					baseline: {
						maxActive: report.sceneCancellation.baseline.maxActive,
						overlap: report.sceneCancellation.baseline.overlap,
						replacementPostedBeforeCancelAck:
							report.sceneCancellation.baseline.replacementPostedBeforeCancelAck,
					},
					fixed: {
						maxActive: report.sceneCancellation.fixed.maxActive,
						settledBeforeCancelAck: report.sceneCancellation.fixed.settledBeforeCancelAck,
						replacementAfterCancelAck: report.sceneCancellation.fixed.replacementAfterCancelAck,
						replacementPostedAfterCancelAckReceived:
							report.sceneCancellation.fixed.replacementPostedAfterCancelAckReceived,
						firstResultStatus: report.sceneCancellation.fixed.firstResultStatus,
						secondResultStatus: report.sceneCancellation.fixed.secondResultStatus,
					},
				},
				lifecycle: {
					repaint: lifecycle.repaintBetweenFaces.error,
					undoBeforeFinalMip: lifecycle.undoBeforeFinalMip.error,
					deviceLoss: lifecycle.deviceLoss.error,
					rapidReversal: lifecycle.rapidReversal.staleError,
					concurrent: {
						peakActiveGpuGroups: concurrent.coordinator.peakActiveGpuGroups,
						productKey: concurrent.productKey,
					},
				},
			}),
		);
	}
}
