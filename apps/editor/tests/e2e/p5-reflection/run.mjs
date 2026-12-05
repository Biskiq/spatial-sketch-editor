import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const port = process.env.D8C_PROBE_PORT ?? '5379';
const out = process.argv[2];
if (!out) throw new Error('Provide a directory for the proof results');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
async function waitForMounted(page, ready) {
	const deadline = Date.now() + 25_000;
	let state;
	do {
		state = await page.evaluate(() => window.p5ReadMountedWorld?.());
		if (state?.keys.length && ready(state)) return state;
		await setTimeout(100);
	} while (Date.now() < deadline);
	throw new Error(`Prepared renderer did not settle: ${JSON.stringify(state)}`);
}

try {
	for (const backend of ['webgpu', 'webgl2']) {
		const page = await browser.newPage();
		page.on('pageerror', console.error);
		page.on('console', (message) => {
			if (['warning', 'error'].includes(message.type())) console.error(message.text());
		});
		await page.goto(`http://127.0.0.1:${port}/tests/e2e/p5-reflection/index.html?backend=${backend}`);
		await page.waitForFunction(() => 'p5Proof' in window);
		const { frames, ...report } = await page.evaluate(() => window.p5Proof);
		if (report.backend !== backend) throw new Error(`Expected ${backend}, observed ${report.backend}`);
		for (const [name, png] of Object.entries(frames)) {
			await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(png, 'base64'));
		}
		await writeFile(join(out, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(backend, report.beforeTeardown, report.teardown);
		await page.close();
		const parity = await browser.newPage();
		if (backend === 'webgl2') {
			await parity.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		parity.on('pageerror', console.error);
		await parity.goto(`http://127.0.0.1:${port}/tests/e2e/p5-reflection/index.html?parity`);
		await parity.waitForFunction(() => 'p5Proof' in window);
		const { frames: parityFrames, ...parityReport } = await parity.evaluate(() => window.p5Proof);
		if (parityReport.backend !== backend) throw new Error(`Unexpected parity backend: ${parityReport.backend}`);
		for (const [name, png] of Object.entries(parityFrames)) {
			await writeFile(join(out, `${backend}-${name}.png`), Buffer.from(png, 'base64'));
		}
		await writeFile(join(out, `${backend}-parity.json`), JSON.stringify(parityReport, null, 2));
		await parity.close();
		const mounted = await browser.newPage({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1 });
		if (backend === 'webgl2') {
			await mounted.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
		}
		mounted.on('pageerror', console.error);
		await mounted.goto(`http://127.0.0.1:${port}/tests/e2e/p5-reflection/mounted.html`);
		await waitForMounted(mounted, (state) => state.backend === backend);
		await mounted.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
		const golden = await mounted.evaluate(() => window.p5ReadMountedWorld());
		if (golden.backend !== backend || golden.global) throw new Error('Unexpected prepared World renderer');
		let committed = null;
		const readings = {};
		for (const [index, action] of ['preview', 'cancel', 'preview', 'commit', 'reopen'].entries()) {
			await mounted.evaluate((action) => window.p5EditSky(action), action);
			await mounted.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
			const state = await mounted.evaluate(() => window.p5ReadMountedWorld());
			const equal = JSON.stringify(state.keys) === JSON.stringify(golden.keys);
			if (action === 'commit') committed = state;
			if (action === 'reopen' && JSON.stringify(committed.keys) !== JSON.stringify(state.keys)) {
				throw new Error('Reopened accepted bytes allocated a duplicate target');
			}
			readings[action] = state.stats;
			if (equal !== (action === 'preview' || action === 'cancel') || state.global) {
				throw new Error(`Unexpected accepted reflection on ${action}: ${JSON.stringify({ golden, state })}`);
			}
			await mounted.screenshot({ path: join(out, `${backend}-prepared-${index}-${action}.png`) });
		}
		const recovery = [];
		if (backend === 'webgpu') {
			for (const [generation, expected] of [[1, 'webgpu'], [2, 'webgl2']]) {
				await mounted.evaluate(() => window.p5LoseDevice());
				recovery.push(await waitForMounted(mounted, (state) =>
					state.generation === generation && state.backend === expected));
			}
			await mounted.screenshot({ path: join(out, 'webgpu-recovered-webgl2.png') });
		}
		await mounted.evaluate(() => window.p5ReplaceRoute());
		const replacement = await waitForMounted(mounted, (state) => state.route === 2 && state.backend === backend);
		const retired = await mounted.evaluate(() => window.p5RetiredWorld ?? []);
		if (retired.length < (backend === 'webgpu' ? 3 : 1)) throw new Error('Missing Canvas teardown observations');
		if (retired.some((state) => state.ready !== 0 || state.running !== 0)) throw new Error('Retired Canvas kept PMREM targets');
		await writeFile(join(out, `${backend}-prepared.json`), JSON.stringify({ readings, recovery, replacement, retired }, null, 2));
		await mounted.close();
	}
} finally {
	await browser.close();
}
