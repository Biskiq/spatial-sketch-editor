/**
 * G4 Stage 4c software-rendered U1/U3/U4 comparison contact sheets.
 *
 * Uses the real Stage 4c qualification harness (Vite SSR) for matched numeric
 * evidence, then renders real 3D panels in headless Chromium SwiftShader
 * software WebGL2 through the existing product renderer path
 * (`createProductRenderer` + `renderInspectionFrame`). Writes the three
 * labelled contact sheets and visual-evidence.json (default docs/qa/g4-stage-4c).
 *
 * Run from anywhere: node apps/editor/tests/e2e/g4-stage-4c/visual.mjs [out]
 */
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');
const out = resolve(process.argv[2] ?? resolve(repoRoot, 'docs/qa/g4-stage-4c'));
await mkdir(out, { recursive: true });

const server = await createServer({
	configFile: resolve(here, 'vite.config.ts'),
	server: { host: '127.0.0.1', port: 5392 },
	logLevel: 'error',
});
await server.listen();
const base = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5392/';
let browser;
try {
	const qualification = await server.ssrLoadModule('/tests/lib/render/g4/stage-4c-qualification.ts');
	const report = await qualification.runStage4cQualification();
	const failedGuards = report.guards.filter((guard) => !guard.rejected);
	if (failedGuards.length > 0) {
		console.error('Stage 4c qualification guards failed:', JSON.stringify(failedGuards, null, 2));
		process.exitCode = 1;
	}

	browser = await chromium.launch({
		args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
	});
	const page = await browser.newPage({ viewport: { width: 1720, height: 1200 } });
	const pageErrors = [];
	page.on('pageerror', (error) => {
		pageErrors.push(String(error));
		console.error('PAGEERROR', String(error));
	});
	page.on('console', (message) => {
		if (message.type() === 'error') console.error('CONSOLE ERROR', message.text());
	});
	await page.goto(`${base}tests/e2e/g4-stage-4c/visual.html`, { waitUntil: 'load' });
	await page.waitForFunction(() => typeof window.g4VisualRun === 'function', null, { timeout: 30000 });
	const started = Date.now();
	const result = await page.evaluate((reportJson) => window.g4VisualRun(reportJson), report);
	const elapsedMs = Date.now() - started;
	await page.evaluate(async () => {
		await Promise.all(
			Array.from(document.images).map((image) => image.decode().catch(() => undefined)),
		);
		if (document.fonts?.ready) await document.fonts.ready;
	});
	await page.locator('#u1-sheet').screenshot({ path: resolve(out, 'u1-contact-sheet.png') });
	await page.locator('#u3-sheet').screenshot({ path: resolve(out, 'u3-contact-sheet.png') });
	await page.locator('#u4-sheet').screenshot({ path: resolve(out, 'u4-contact-sheet.png') });

	const compactRenders = Object.fromEntries(
		Object.entries(result.renders).map(([group, entries]) => [
			group,
			Object.fromEntries(
				Object.entries(entries).map(([key, entry]) => {
					const { dataUrl: _dataUrl, ...rest } = entry;
					return [key, rest];
				}),
			),
		]),
	);
	const artifact = {
		stage: '4c',
		generatedBy: 'apps/editor/tests/e2e/g4-stage-4c/visual.mjs',
		chromium: browser.version(),
		elapsedMs,
		rendering: result.evidence.rendering,
		backend: result.backend,
		glRenderer: result.glRenderer,
		guards: {
			count: report.guards.length,
			failed: failedGuards.length,
		},
		allGates: result.allGates,
		evidence: result.evidence,
		renders: compactRenders,
	};
	await writeFile(resolve(out, 'visual-evidence.json'), `${JSON.stringify(artifact, null, 2)}\n`);

	const failed = result.allGates.filter((gate) => !gate.passed);
	console.log(
		JSON.stringify(
			{
				out,
				sheets: [
					'u1-contact-sheet.png',
					'u3-contact-sheet.png',
					'u4-contact-sheet.png',
					'visual-evidence.json',
				],
				backend: result.backend,
				glRenderer: result.glRenderer,
				panelsRendered: Object.keys(result.renders.u1).length + Object.keys(result.renders.u3).length + Object.keys(result.renders.u4).length,
				elapsedMs,
				gates: result.allGates.length,
				failedGates: failed,
				pageErrors,
			},
			null,
			2,
		),
	);
	if (failed.length > 0 || pageErrors.length > 0) process.exitCode = 1;
} finally {
	if (browser) await browser.close();
	await server.close();
}
