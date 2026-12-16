/**
 * X1 · production Stage and detached Preview qualification.
 *
 *   node tests/e2e/x1-qualification/stage.mjs <seeds.json> <output-dir>
 *
 * Needs the local stack (`npm run dev:local`) and the LF1 Study seeds. It drives
 * the real `/project/<id>/spatial` route and the detached visitor Preview:
 * Physical, Illustrated and Painterly; imported surface marks; camera motion;
 * accepted Scene 26 Undo/Redo; Save and cold reopen; and relighting. Preview
 * plates are captured through the DEV-only offscreen readback of the live
 * Preview renderer (`__biskiqCanvasCapture`): the live scene, live camera and
 * production presentation are drawn through Three's own output pass into a
 * target and read back, without changing Preview's production render mode or
 * `preserveDrawingBuffer`.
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
		const openProject = async () => {
			await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectId)}/spatial`, {
				waitUntil: 'domcontentloaded'
			});
			await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
			await page.waitForTimeout(2500);
			await page.mouse.move(700, 420);
			await page.mouse.down();
			await page.mouse.move(742, 438, { steps: 5 });
			await page.mouse.up();
			await page.waitForTimeout(1800);
		};
		await openProject();
		const live = await page.locator('[data-canvas-host]').getAttribute('data-backend');
		expect(live === backend, `the Stage runs on ${backend} (saw ${live})`);

		const presentation = page.getByRole('group', { name: 'Presentation' });
		const ensureLooks = async () => {
			if ((await presentation.count()) === 0) {
				const looksTab = page.getByRole('tab', { name: 'Looks', exact: true });
				if (await looksTab.count()) await looksTab.first().click();
				else {
					await page.getByRole('button', { name: /^Environment/ }).first().click();
					await page.waitForTimeout(600);
					if (await looksTab.count()) await looksTab.first().click();
					else await page.getByRole('button', { name: 'Looks', exact: true }).last().click();
				}
				await page.waitForTimeout(600);
			}
			expect((await presentation.count()) === 1, 'the World presentation control is present');
		};
		await ensureLooks();

		const styleStats = () =>
			page.evaluate(() => window.__biskiqStyleStatsBySurface?.stage ?? null);
		const illuminationState = () =>
			page.evaluate(() => window.__biskiqIlluminationControl?.state?.() ?? null);
		const waitStageStyle = async (kind) => {
			await page.waitForFunction(
				(expected) => {
					const stats = window.__biskiqStyleStatsBySurface?.stage;
					return (
						stats?.presentation === expected &&
						stats?.accepted === expected &&
						stats?.hasAcceptedRecord === true &&
						stats?.illumination != null &&
						stats?.imports > 0 &&
						stats?.importDomains > 0
					);
				},
				kind,
				{ timeout: 120_000 }
			);
			await page.waitForTimeout(700);
			return styleStats();
		};
		const waitStagePhysical = async () => {
			await page.waitForFunction(() => (window.__biskiqStyleStatsBySurface?.stage ?? null) == null, null, {
				timeout: 20_000
			});
			await page.waitForTimeout(700);
		};
		const readReading = () => page.locator('[data-style-reading]').innerText();

		const path = (name) => join(output, `${backend}-stage-${name}.png`);
		const view = { x: 290, y: 120, width: 720, height: 620 };
		const shotStage = async (name) => {
			await page.screenshot({ path: path(name), clip: view });
			return path(name);
		};

		// --- Stage: Physical, Illustrated, Painterly, reset -------------------
		await shotStage('physical');
		const worldContrast = await contrast(path('physical'));
		expect(worldContrast > 3, `the Stage draws the World (luma σ ${worldContrast.toFixed(1)})`);

		await presentation.getByRole('button', { name: 'Illustrated' }).click();
		const illustratedStats = await waitStageStyle('illustrated');
		await shotStage('illustrated');
		const illustratedReading = await readReading();
		const opticalIllustrated = await illuminationState();

		await presentation.getByRole('button', { name: 'Painterly' }).click();
		const painterlyStats = await waitStageStyle('painterly');
		await shotStage('painterly');
		const painterlyReading = await readReading();
		const opticalPainterly = await illuminationState();

		const fieldOf = (state) => state?.skylight ?? state?.probe ?? null;
		const fieldIllustrated = fieldOf(opticalIllustrated);
		const fieldPainterly = fieldOf(opticalPainterly);
		expect(fieldIllustrated !== null, 'Illustrated reads a published illumination field');
		expect(fieldPainterly !== null, 'Painterly reads a published illumination field');
		expect(
			fieldIllustrated?.key === fieldPainterly?.key,
			'presentation change keeps the optical field identity'
		);
		expect(
			Number.isInteger(fieldIllustrated?.generation) &&
				fieldIllustrated?.generation === fieldPainterly?.generation,
			'presentation change keeps the published field generation'
		);
		expect(
			opticalIllustrated?.probes === opticalPainterly?.probes &&
				opticalIllustrated?.productions === opticalPainterly?.productions,
			'presentation switch does not re-solve optical transport'
		);
		expect(
			illustratedStats?.illumination?.key === painterlyStats?.illumination?.key,
			'both presentations consume the same optical field key'
		);
		expect(
			illustratedStats?.illumination?.generation === painterlyStats?.illumination?.generation,
			'both presentations consume the same field publication'
		);
		expect(
			fieldPainterly?.qualified === false &&
				painterlyStats?.illumination?.artisticEmphasis === false,
			'provisional Study field withholds artistic bounce emphasis'
		);

		await presentation.getByRole('button', { name: 'Physical' }).click();
		await waitStagePhysical();
		await shotStage('reset');

		const illustrated = await difference(path('physical'), path('illustrated'));
		const painterly = await difference(path('physical'), path('painterly'));
		const reset = await difference(path('physical'), path('reset'));
		expect(illustrated > 1, `illustrated visibly differs from physical (mean |Δ| ${illustrated.toFixed(2)})`);
		expect(painterly > 1, `painterly visibly differs from physical (mean |Δ| ${painterly.toFixed(2)})`);
		expect(Math.abs(illustrated - painterly) > 0.5, 'illustrated and painterly are different pictures');
		expect(reset < 0.25, `removing the style restores the physical frame (mean |Δ| ${reset.toFixed(2)})`);
		expect(illustratedReading.length > 40, 'the illustrated reading explains the presentation');
		expect(painterlyReading.length > 40, 'the painterly reading explains the presentation');

		// --- Stage: accepted Scene 26 Undo / Redo ----------------------------
		await page.locator('[data-head-undo]').click();
		await waitStageStyle('painterly');
		await shotStage('undo-painterly');
		const undoDiff = await difference(path('painterly'), path('undo-painterly'));
		expect(undoDiff < 1, `Undo restores the accepted Painterly frame (mean |Δ| ${undoDiff.toFixed(2)})`);
		await page.locator('[data-head-redo]').click();
		await waitStagePhysical();
		await shotStage('redo-physical');
		const redoDiff = await difference(path('physical'), path('redo-physical'));
		expect(redoDiff < 0.25, `Redo restores the accepted Physical frame (mean |Δ| ${redoDiff.toFixed(2)})`);

		// --- Detached Preview: Physical, Illustrated, Painterly --------------
		const previewCanvases = await page.locator('[data-canvas-host="preview"] canvas').count();
		expect(previewCanvases <= 1, 'Live Preview mounts at most one canvas');
		const enterPreview = async () => {
			await page.getByRole('button', { name: 'Preview', exact: true }).click();
			await page.waitForSelector('[data-canvas-host="preview"][data-phase="ready"]', { timeout: 120_000 });
			await page.waitForTimeout(1200);
			const explore = page.getByText('Explore freely', { exact: true });
			if (await explore.count()) {
				await explore.first().click();
				await page.waitForTimeout(900);
			}
			const doorway = page.getByRole('button', { name: 'Doorway', exact: true });
			if (await doorway.count()) {
				await doorway.first().click();
				await page.waitForTimeout(1200);
			}
			await page.waitForTimeout(1200);
		};
		const exitPreview = async () => {
			const exit = page.getByRole('button', { name: /Exit preview/ });
			if (await exit.count()) await exit.first().click();
			else await page.keyboard.press('Escape');
			await page.waitForTimeout(900);
		};
		const capturePreview = async (name) => {
			await page.waitForFunction(() => typeof window.__biskiqCanvasCapture === 'function', null, {
				timeout: 30_000
			});
			await page.waitForTimeout(500);
			const result = await page.evaluate(async () => {
				for (let attempt = 0; attempt < 10; attempt += 1) {
					const shot = await window.__biskiqCanvasCapture('preview');
					if (shot !== null && shot !== undefined) return shot;
					await new Promise((resolve) => setTimeout(resolve, 150));
				}
				return null;
			});
			if (result === null) throw new Error(`${backend}: preview capture ${name} returned null`);
			const file = join(output, `${backend}-preview-${name}.png`);
			await writeFile(file, Buffer.from(result.dataUrl.slice(result.dataUrl.indexOf(',') + 1), 'base64'));
			return { file, result };
		};
		const waitPreviewStyle = async (kind) => {
			await page.waitForFunction(
				(expected) => {
					const stats = window.__biskiqStyleStatsBySurface?.preview;
					return (
						stats?.presentation === expected &&
						stats?.accepted === expected &&
						stats?.hasAcceptedRecord === true &&
						stats?.illumination != null &&
						stats?.imports > 0 &&
						stats?.importDomains > 0
					);
				},
				kind,
				{ timeout: 120_000 }
			);
			await page.waitForTimeout(700);
		};
		const waitPreviewPhysical = async () => {
			await page.waitForFunction(() => (window.__biskiqStyleStatsBySurface?.preview ?? null) == null, null, {
				timeout: 20_000
			});
			await page.waitForTimeout(700);
		};

		await enterPreview();
		await waitPreviewPhysical();
		const previewPhysical = await capturePreview('physical');
		const previewPhysicalContrast = await contrast(previewPhysical.file);
		expect(previewPhysicalContrast > 3, `Preview Physical draws the World (luma σ ${previewPhysicalContrast.toFixed(1)})`);
		expect(previewPhysical.result.style === null, 'Preview Physical mounts no presentation marks');
		await exitPreview();

		await ensureLooks();
		await presentation.getByRole('button', { name: 'Illustrated' }).click();
		await waitStageStyle('illustrated');
		await enterPreview();
		await waitPreviewStyle('illustrated');
		const previewIllustrated = await capturePreview('illustrated');
		const previewIllustratedStats = previewIllustrated.result.style;
		expect(previewIllustratedStats?.marks > 0, 'Preview Illustrated draws marks');
		expect(previewIllustratedStats?.imports > 0, 'Preview Illustrated consumes the pinned imported model');
		expect(previewIllustratedStats?.importDomains > 0, 'Preview Illustrated builds imported islands');
		expect(previewIllustratedStats?.illumination?.source === 'd1-presentation-probe', 'Preview Illustrated consumes the optical probe');
		expect(Boolean(previewIllustratedStats?.illumination?.key), 'Preview Illustrated consumes a keyed optical field');
		expect(Number.isInteger(previewIllustratedStats?.illumination?.generation), 'Preview Illustrated consumes a field generation');
		expect(previewIllustratedStats?.illumination?.key === fieldIllustrated?.key, 'Preview Illustrated consumes the same optical field identity as Stage');
		const previewIllustratedDiff = await difference(previewPhysical.file, previewIllustrated.file);
		expect(previewIllustratedDiff > 0.3, `Preview Illustrated differs from Physical (mean |Δ| ${previewIllustratedDiff.toFixed(2)})`);
		await exitPreview();

		await ensureLooks();
		await presentation.getByRole('button', { name: 'Painterly' }).click();
		await waitStageStyle('painterly');
		await enterPreview();
		await waitPreviewStyle('painterly');
		const previewPainterly = await capturePreview('painterly');
		const previewPainterlyStats = previewPainterly.result.style;
		expect(previewPainterlyStats?.marks > 0, 'Preview Painterly draws marks');
		expect(previewPainterlyStats?.imports > 0, 'Preview Painterly consumes the pinned imported model');
		expect(previewPainterlyStats?.importDomains > 0, 'Preview Painterly builds imported islands');
		expect(previewPainterlyStats?.illumination?.source === 'd1-presentation-probe', 'Preview Painterly consumes the optical probe');
		expect(Boolean(previewPainterlyStats?.illumination?.key), 'Preview Painterly consumes a keyed optical field');
		expect(Number.isInteger(previewPainterlyStats?.illumination?.generation), 'Preview Painterly consumes a field generation');
		expect(previewPainterlyStats?.illumination?.key === fieldPainterly?.key, 'Preview Painterly consumes the same optical field identity as Stage');
		expect(
			previewPainterlyStats?.illumination?.key === previewIllustratedStats?.illumination?.key,
			'Preview presentation switch keeps the optical field identity'
		);
		expect(
			previewPainterlyStats?.illumination?.generation === previewIllustratedStats?.illumination?.generation,
			'Preview presentation switch keeps the published field generation'
		);
		expect(
			previewPainterlyStats?.illumination?.qualified === false &&
				previewPainterlyStats?.illumination?.artisticEmphasis === false,
			'Preview provisional field withholds artistic bounce emphasis'
		);
		const previewPainterlyDiff = await difference(previewPhysical.file, previewPainterly.file);
		const previewIllustratedPainterlyDiff = await difference(previewIllustrated.file, previewPainterly.file);
		expect(previewPainterlyDiff > 1, `Preview Painterly differs from Physical (mean |Δ| ${previewPainterlyDiff.toFixed(2)})`);
		expect(
			previewIllustratedPainterlyDiff > 0.5,
			`Preview Illustrated and Painterly are different pictures (mean |Δ| ${previewIllustratedPainterlyDiff.toFixed(2)})`
		);

		// Camera motion in Preview: no mark/optical rebuild, different picture.
		await page.mouse.move(700, 420);
		await page.mouse.down();
		await page.mouse.move(810, 445, { steps: 12 });
		await page.mouse.up();
		await page.waitForTimeout(1200);
		const previewMoved = await capturePreview('painterly-moved');
		const movedCamera = previewMoved.result.camera;
		const stillCamera = previewPainterly.result.camera;
		const cameraDelta = Math.hypot(
			movedCamera.position[0] - stillCamera.position[0],
			movedCamera.position[1] - stillCamera.position[1],
			movedCamera.position[2] - stillCamera.position[2],
			movedCamera.direction[0] - stillCamera.direction[0],
			movedCamera.direction[1] - stillCamera.direction[1],
			movedCamera.direction[2] - stillCamera.direction[2]
		);
		const movedDiff = await difference(previewPainterly.file, previewMoved.file);
		expect(cameraDelta > 0.05, `Preview camera motion changes the live camera (Δ ${cameraDelta.toFixed(3)})`);
		expect(movedDiff > 0.2, `Preview camera motion changes the frame (mean |Δ| ${movedDiff.toFixed(2)})`);
		expect(
			previewMoved.result.style?.marks === previewPainterlyStats?.marks &&
				previewMoved.result.style?.layoutIdentity === previewPainterlyStats?.layoutIdentity,
			'Preview camera motion triggers no mark rebuild'
		);
		expect(
			previewMoved.result.style?.illumination?.key === previewPainterlyStats?.illumination?.key &&
				previewMoved.result.style?.illumination?.generation === previewPainterlyStats?.illumination?.generation,
			'Preview camera motion triggers no optical re-solve'
		);
		await exitPreview();

		// Restore Physical in Preview and verify exact restoration.
		await ensureLooks();
		await presentation.getByRole('button', { name: 'Physical' }).click();
		await waitStagePhysical();
		await enterPreview();
		await waitPreviewPhysical();
		const previewReset = await capturePreview('physical-reset');
		const previewResetContrast = await contrast(previewReset.file);
		expect(previewResetContrast > 3, `Preview restored Physical draws the World (luma σ ${previewResetContrast.toFixed(1)})`);
		expect(previewReset.result.style === null, 'Preview restored Physical mounts no marks');
		const previewResetDiff = await difference(previewPhysical.file, previewReset.file);
		expect(previewResetDiff < 0.6, `Preview restores the Physical frame (mean |Δ| ${previewResetDiff.toFixed(2)})`);
		await exitPreview();

		// --- Save accepted Painterly, cold reopen Stage and Preview -----------
		await ensureLooks();
		await presentation.getByRole('button', { name: 'Painterly' }).click();
		await waitStageStyle('painterly');
		const preSaveStats = await styleStats();
		const preSavePath = await shotStage('presave-painterly');
		const saveHost = page.locator('[data-head-save]').first();
		const unsaved = (await saveHost.getAttribute('data-unsaved')) !== null;
		if (unsaved) await page.locator('[data-head-save-button]').first().click();
		await page.locator('[data-head-save][data-save-status="saved"]').first().waitFor({ state: 'attached', timeout: 90_000 });
		await page.waitForTimeout(1200);

		await openProject();
		await ensureLooks();
		const pressedPainterly = await presentation.getByRole('button', { name: 'Painterly' }).getAttribute('aria-pressed');
		expect(pressedPainterly === 'true', 'cold reopen selects the accepted Painterly presentation');
		const reopenedStats = await waitStageStyle('painterly');
		const reopenPath = await shotStage('reopened-painterly');
		const reopenDiff = await difference(preSavePath, reopenPath);
		expect(reopenDiff < 1, `cold reopen reproduces the accepted Painterly Stage frame (mean |Δ| ${reopenDiff.toFixed(2)})`);
		expect(
			reopenedStats?.illumination?.key === preSaveStats?.illumination?.key,
			'cold reopen recomputes the same optical field identity'
		);

		await enterPreview();
		await waitPreviewStyle('painterly');
		const previewReopened = await capturePreview('painterly-reopened');
		const previewReopenStats = previewReopened.result.style;
		expect(previewReopenStats?.accepted === 'painterly', 'cold reopened Preview consumes the accepted Painterly record');
		expect(previewReopenStats?.imports > 0 && previewReopenStats?.marks > 0, 'Preview reopened Painterly keeps imported marks');
		expect(previewReopenStats?.illumination?.source === 'd1-presentation-probe', 'Preview reopened Painterly consumes the optical probe');
		const previewReopenDiff = await difference(previewPainterly.file, previewReopened.file);
		expect(previewReopenDiff < 1, `cold reopened Preview reproduces the Painterly frame (mean |Δ| ${previewReopenDiff.toFixed(2)})`);
		await exitPreview();

		// --- Relight through the real Sky control, then re-enter Preview ------
		await ensureLooks();
		await waitStageStyle('painterly');
		const beforeRelightStats = await styleStats();
		const beforeRelightKey = beforeRelightStats.illumination.key;
		await page.getByRole('tab', { name: 'Sky', exact: true }).click();
		await page.waitForTimeout(500);
		const timeDial = page.getByRole('slider', { name: 'Time of day' });
		await timeDial.focus();
		await page.keyboard.press('Shift+ArrowRight');
					await page.waitForFunction(
				(previousKey) => {
					const field = window.__biskiqStyleStatsBySurface?.stage?.illumination;
					return typeof field?.key === 'string' && field.key !== previousKey;
				},
				beforeRelightKey,
				{ timeout: 120_000 }
			);
			await page.waitForTimeout(1200);
			const relitStats = await styleStats();
			expect(relitStats?.presentation === 'painterly', 'relight keeps the accepted Painterly presentation');
			expect(relitStats?.imports > 0 && relitStats?.marks > 0, 'relight preserves imported marks');
			expect(
				relitStats?.illumination != null && relitStats.illumination.key !== beforeRelightKey,
				'relight produces a new optical field identity'
			);
		expect(
			relitStats?.illumination?.generation > beforeRelightStats?.illumination?.generation,
			'relight publishes a new field generation'
		);
		expect(
			relitStats?.illumination?.qualified === false &&
				relitStats?.illumination?.artisticEmphasis === false,
			'relit provisional field still withholds artistic bounce emphasis'
		);

		await enterPreview();
		await waitPreviewStyle('painterly');
		await page.waitForFunction(
			(expected) => window.__biskiqStyleStatsBySurface?.preview?.illumination?.key === expected,
			relitStats.illumination.key,
			{ timeout: 120_000 }
		);
		const previewRelit = await capturePreview('painterly-relit');
		const relitPreviewStats = previewRelit.result.style;
		expect(relitPreviewStats?.illumination?.key === relitStats?.illumination?.key, 'Preview consumes the relit optical field');
		expect(
			relitPreviewStats?.illumination?.qualified === false &&
				relitPreviewStats?.illumination?.artisticEmphasis === false,
			'Preview relit provisional field withholds artistic bounce emphasis'
		);
		expect(relitPreviewStats?.imports > 0 && relitPreviewStats?.marks > 0, 'relit Preview preserves imported marks');
		const relitDiff = await difference(previewReopened.file, previewRelit.file);
		expect(relitDiff > 0.3, `relighting changes the Preview Painterly frame (mean |Δ| ${relitDiff.toFixed(2)})`);
		expect(relitPreviewStats?.illumination?.key !== previewReopenStats?.illumination?.key, 'Preview relight changes the optical key');
		await exitPreview();

		// --- Restore Physical after relight ----------------------------------
		await ensureLooks();
		await presentation.getByRole('button', { name: 'Physical' }).click();
		await waitStagePhysical();
		await enterPreview();
		await waitPreviewPhysical();
		const previewFinal = await capturePreview('physical-final');
		const previewFinalContrast = await contrast(previewFinal.file);
		expect(previewFinalContrast > 3, `Preview final Physical draws the World (luma σ ${previewFinalContrast.toFixed(1)})`);
		expect(previewFinal.result.style === null, 'Preview final Physical mounts no marks');

		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 2).join(' | ')}`);

		reports[backend] = {
			backend: live,
			illustratedReading,
			painterlyReading,
			imports: illustratedStats?.imports ?? 0,
			importDomains: illustratedStats?.importDomains ?? 0,
			stageContrast: +worldContrast.toFixed(2),
			opticalField: {
				key: fieldIllustrated?.key ?? null,
				generation: fieldIllustrated?.generation ?? null,
				source: fieldIllustrated?.source ?? null,
				qualified: fieldIllustrated?.qualified ?? false,
				artisticEmphasis: {
					illustrated: illustratedStats?.illumination?.artisticEmphasis ?? false,
					painterly: painterlyStats?.illumination?.artisticEmphasis ?? false,
					previewPainterly: previewPainterlyStats?.illumination?.artisticEmphasis ?? false
				},
				identityAcrossPresentations: fieldIllustrated?.key === fieldPainterly?.key,
				generationAcrossPresentations:
					fieldIllustrated?.generation === fieldPainterly?.generation &&
					illustratedStats?.illumination?.generation === painterlyStats?.illumination?.generation,
				noReSolveOnPresentationSwitch:
					opticalIllustrated?.probes === opticalPainterly?.probes &&
					opticalIllustrated?.productions === opticalPainterly?.productions
			},
			undoRedo: { undoDiff: +undoDiff.toFixed(3), redoDiff: +redoDiff.toFixed(3) },
			saveReopen: {
				pressedPainterly,
				stageDiff: +reopenDiff.toFixed(3),
				previewDiff: +previewReopenDiff.toFixed(3),
				opticalKeyReproduced: reopenedStats?.illumination?.key === preSaveStats?.illumination?.key,
				opticalGeneration: reopenedStats?.illumination?.generation ?? null
			},
			meanAbsoluteDifference: {
				illustrated: +illustrated.toFixed(3),
				painterly: +painterly.toFixed(3),
				reset: +reset.toFixed(3)
			},
			preview: {
				physicalContrast: +previewPhysicalContrast.toFixed(2),
				physicalResetContrast: +previewResetContrast.toFixed(2),
				finalPhysicalContrast: +previewFinalContrast.toFixed(2),
				resetDiff: +previewResetDiff.toFixed(3),
				illustrated: {
					stats: previewIllustratedStats,
					diffFromPhysical: +previewIllustratedDiff.toFixed(3)
				},
				painterly: {
					stats: previewPainterlyStats,
					diffFromPhysical: +previewPainterlyDiff.toFixed(3),
					diffFromIllustrated: +previewIllustratedPainterlyDiff.toFixed(3)
				},
				cameraMotion: {
					cameraDelta: +cameraDelta.toFixed(3),
					diff: +movedDiff.toFixed(3),
					layoutStable: previewMoved.result.style?.layoutIdentity === previewPainterlyStats?.layoutIdentity,
					opticalKeyStable: previewMoved.result.style?.illumination?.key === previewPainterlyStats?.illumination?.key,
					opticalGenerationStable:
						previewMoved.result.style?.illumination?.generation === previewPainterlyStats?.illumination?.generation
				},
				relight: {
					beforeKey: beforeRelightKey,
					afterKey: relitStats.illumination.key,
					previewKey: relitPreviewStats?.illumination?.key ?? null,
					diff: +relitDiff.toFixed(3)
				}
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
