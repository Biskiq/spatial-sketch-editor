/**
 * X1 · production Stage and Live Preview check.
 *
 *   node tests/e2e/x1-qualification/stage.mjs <seeds.json> <output-dir>
 *
 * Needs the local stack (`npm run dev:local`) and the LF1 study seeds. It drives
 * the real `/project/<id>/spatial` route: the production Stage camera and the
 * production StyleOverlay, then the detached visitor Preview with the same
 * session choice. It does not call any test-only material or mark code.
 *
 * The check is deliberately small: every backend must show three visibly
 * different frames (physical, illustrated, painterly), a physical reset that
 * matches the first frame, imported island marks from the pinned Study model,
 * and a Preview that mounts its canvas without an error. Headless CDP cannot
 * capture the continuously rendering Preview canvas; that limitation is
 * recorded, not treated as a product failure.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const seedsPath = process.argv[2];
const output = process.argv[3];
if (!seedsPath || !output) throw new Error('usage: stage.mjs <seeds.json> <output-dir>');
await mkdir(output, { recursive: true });
const seeds = JSON.parse(await readFile(seedsPath, 'utf8'));

async function raw(path) {
	const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height };
}

/** Mean absolute channel difference between two same-size frames. */
/** Standard deviation of the luma: a blank canvas is near zero. */
async function contrast(path) {
	const { data } = await raw(path);
	let sum = 0;
	let squares = 0;
	const count = data.length / 3;
	for (let index = 0; index < data.length; index += 3) {
		const luma = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
		sum += luma;
		squares += luma * luma;
	}
	const mean = sum / count;
	return Math.sqrt(Math.max(0, squares / count - mean * mean));
}

async function difference(a, b) {
	const [one, two] = await Promise.all([raw(a), raw(b)]);
	if (one.width !== two.width || one.height !== two.height) return Number.POSITIVE_INFINITY;
	let total = 0;
	for (let index = 0; index < one.data.length; index += 1) total += Math.abs(one.data[index] - two.data[index]);
	return total / one.data.length;
}

const failures = [];
const reports = {};
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal']
});
try {
	for (const seed of seeds) {
		const backend = seed.backend;
		const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
		if (backend === 'webgl2') {
			await context.addInitScript(() => {
				Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
			});
		}
		const errors = [];
		const page = await context.newPage();
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text().slice(0, 500));
		});
		page.on('pageerror', (error) => errors.push(String(error).slice(0, 500)));
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};

		await page.goto(`${seed.editor}/`, { waitUntil: 'domcontentloaded' });
		const login = await context.request.post(`${seed.editor}/api/auth/login`, {
			data: { username: seed.username, password: seed.password },
			headers: { Origin: seed.editor }
		});
		assert.equal(login.status(), 200, `${backend}: sign in as the seeded owner`);
		await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectId)}/spatial`, {
			waitUntil: 'domcontentloaded'
		});
		await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
		await page.waitForTimeout(2500);
		const live = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		expect(live === backend, `the Stage runs on ${backend} (saw ${live})`);

		// The Stage renders on demand; a first pointer pass wakes the frame loop in a
		// headless profile, exactly as a creator's first look at the World would.
		await page.mouse.move(700, 420);
		await page.mouse.down();
		await page.mouse.move(742, 438, { steps: 5 });
		await page.mouse.up();
		await page.waitForTimeout(2200);

		await page.getByRole('button', { name: /^Environment/ }).first().click();
		await page.waitForTimeout(800);
		// The Environment popover opens on Sky; the World presentation lives on Looks.
		const looksTab = page.getByRole('tab', { name: 'Looks', exact: true });
		if (await looksTab.count()) await looksTab.first().click();
		else await page.getByRole('button', { name: 'Looks', exact: true }).last().click();
		await page.waitForTimeout(700);
		const presentation = page.getByRole('group', { name: 'Presentation' });
		expect((await presentation.count()) === 1, 'the World presentation control is present');

		const path = (name) => join(output, `${backend}-stage-${name}.png`);
		// The World view left of the Looks panel: the UI reading is captured with it
		// in the full-page preview plate, not compared as a "style difference".
		const view = { x: 290, y: 120, width: 720, height: 620 };
		await page.screenshot({ path: path('physical'), clip: view });
		const worldContrast = await contrast(path('physical'));
		expect(worldContrast > 3, `the Stage draws the World (luma σ ${worldContrast.toFixed(1)})`);
		const reading = () => page.locator('[data-style-reading]').innerText();

		await presentation.getByRole('button', { name: 'Illustrated' }).click();
		await page.waitForTimeout(1600);
		await page.screenshot({ path: path('illustrated'), clip: view });
		const illustratedReading = await reading();
		// The seeded Study carries a pinned shipped lantern. The style source must
		// consume its approved static bytes as imported islands, not only the room.
		await page
			.waitForFunction(() => window.__biskiqStyleStats?.imports > 0, { timeout: 15_000 })
			.catch(() => undefined);
		const styleStats = await page.evaluate(() => window.__biskiqStyleStats ?? null);
		expect(styleStats?.imports > 0, 'the Stage style source consumes the pinned imported model');
		expect(styleStats?.importDomains > 0, 'the imported model contributes qualified triangle islands');

		await presentation.getByRole('button', { name: 'Painterly' }).click();
		await page.waitForTimeout(1600);
		await page.screenshot({ path: path('painterly'), clip: view });
		const painterlyReading = await reading();

		await presentation.getByRole('button', { name: 'Physical' }).click();
		await page.waitForTimeout(1600);
		await page.screenshot({ path: path('reset'), clip: view });

		const illustrated = await difference(path('physical'), path('illustrated'));
		const painterly = await difference(path('physical'), path('painterly'));
		const reset = await difference(path('physical'), path('reset'));
		expect(illustrated > 1, `illustrated visibly differs from physical (mean |Δ| ${illustrated.toFixed(2)})`);
		expect(painterly > 1, `painterly visibly differs from physical (mean |Δ| ${painterly.toFixed(2)})`);
		expect(Math.abs(illustrated - painterly) > 0.5, 'illustrated and painterly are different pictures');
		expect(reset < 0.25, `removing the style restores the physical frame (mean |Δ| ${reset.toFixed(2)})`);
		expect(illustratedReading.length > 40, 'the illustrated reading explains the presentation');
		expect(painterlyReading.length > 40, 'the painterly reading explains the presentation');

		// Live Preview: the detached visitor surface with the same session choice.
		await presentation.getByRole('button', { name: 'Painterly' }).click();
		await page.waitForTimeout(800);
		await page.getByRole('button', { name: 'Preview', exact: true }).click();
		await page.waitForTimeout(2500);
		await page.getByText('Explore freely', { exact: true }).click();
		await page.waitForTimeout(2500);
		// The Places list opens first; its one Place opens at View 1.
		await page.getByRole('button', { name: 'Doorway', exact: true }).click();
		await page.waitForTimeout(4000);
		const previewPath = join(output, `${backend}-preview-painterly.png`);
		await page.screenshot({ path: previewPath, clip: { x: 0, y: 0, width: 1400, height: 720 } });
		// Headless Chromium's capture does not present the continuously rendering
		// Preview canvas (`renderMode="always"`, `preserveDrawingBuffer: false`):
		// its centre is uniform white while the renderer's own framebuffer has the
		// scene. Record the diagnostic contrast; the Stage plate above is the
		// visual qualification. See x1-evidence.md for the root-cause evidence.
		const previewCentre = join(output, `${backend}-preview-centre.png`);
		await page.screenshot({ path: previewCentre, clip: { x: 300, y: 140, width: 800, height: 460 } });
		const previewContrast = await contrast(previewCentre);
		const previewCanvases = await page.locator('[data-canvas-host="preview"] canvas').count();
		expect(previewCanvases === 1, 'Live Preview mounts exactly one canvas');
		if (previewContrast <= 3) console.warn(`${backend}: Live Preview centre is blank in headless`);
		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 2).join(' | ')}`);

					reports[backend] = {
			backend: live,
			illustratedReading,
			painterlyReading,
			imports: styleStats?.imports ?? 0,
			importDomains: styleStats?.importDomains ?? 0,
			stageContrast: +worldContrast.toFixed(2),
			previewContrast: +previewContrast.toFixed(2),
			previewRendered: previewContrast > 3,
			previewCanvases,
			meanAbsoluteDifference: {
				illustrated: +illustrated.toFixed(3),
				painterly: +painterly.toFixed(3),
				reset: +reset.toFixed(3)
			},
			errors,
			failures: failures.filter((message) => message.startsWith(backend))
		};
		await writeFile(join(output, `${backend}-stage.json`), JSON.stringify(reports[backend], null, '\t'));
		console.log(backend, JSON.stringify(reports[backend].meanAbsoluteDifference), reports[backend].failures);
		await context.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);
