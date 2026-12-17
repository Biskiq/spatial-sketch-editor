/**
 * X2 · production Stage and detached Preview qualification.
 *
 *   node tests/e2e/x2-qualification/stage.mjs <seeds.json> <output-dir>
 *
 * Needs the local stack (`npm run dev:local`) and LF1 Study seeds. It drives the
 * real `/project/<id>/spatial` Stage and detached Preview on both backends:
 * architectural, miniature (with committed controls) and illustrated treatments
 * in one saved World, model move and relight, Undo/Redo, Save and cold reopen,
 * and exact presentation records in the saved source.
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

function presentationOf(doc) {
	const scene = doc?.units?.scene?.data;
	return { scene, environment: scene?.environment ?? null, presentation: scene?.environment?.presentation ?? null };
}

function entityOf(doc, id) {
	return presentationOf(doc).scene?.entities?.find((entity) => entity.id === id) ?? null;
}

const failures = [];
const reports = {};
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});

const STAGE_CLIP = { x: 262, y: 100, width: 790, height: 640 };
const PREVIEW_CLIP = { x: 0, y: 64, width: 1340, height: 650 };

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
		const attachErrors = (page) => {
			page.on('console', (message) => {
				if (message.type() === 'error') errors.push(message.text().slice(0, 500));
			});
			page.on('pageerror', (error) => errors.push(String(error).slice(0, 500)));
		};
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};
		const report = { backend, states: {}, undoRedo: {}, moveRelight: {}, idle: {}, errors, failures: [] };

		const signIn = async () => {
			const first = await context.newPage();
			await first.goto(`${seed.editor}/`, { waitUntil: 'domcontentloaded' });
			const login = await context.request.post(`${seed.editor}/api/auth/login`, {
				data: { username: seed.username, password: seed.password },
				headers: { Origin: seed.editor },
			});
			assert.equal(login.status(), 200, `${backend}: sign in as the seeded owner`);
			await first.close();
		};
		await signIn();

		let page;
		let presentationGroup;
		let lensSection;
		const bindPageLocators = () => {
			presentationGroup = page.getByRole('group', { name: 'Presentation' });
			lensSection = page.locator('section[aria-label="Miniature lens"]');
		};
		const openProject = async ({ freshPage = true } = {}) => {
			if (freshPage) {
				if (page) await page.close();
				page = await context.newPage();
				attachErrors(page);
			}
			await page.goto(`${seed.editor}/project/${encodeURIComponent(seed.projectId)}/spatial`, {
				waitUntil: 'domcontentloaded',
			});
			await page.waitForSelector('[data-canvas-host][data-phase="ready"]', { timeout: 120_000 });
			await page.waitForTimeout(1800);
			bindPageLocators();
		};
		await openProject();

		const liveBackend = async () => page.locator('[data-canvas-host]').getAttribute('data-backend');
		expect((await liveBackend()) === backend, `the Stage runs on ${backend} (saw ${await liveBackend()})`);

		const presenter = (surface) =>
			page.evaluate(
				(name) => window.__biskiqPresenterStatsBySurface?.[name]?.stats?.() ?? null,
				surface,
			);
		const frameSnapshot = async (surface) => {
			const stats = await presenter(surface);
			return stats === null
				? null
				: {
						lensFrames: stats.lensFrames,
						dofFrames: stats.dofFrames,
						mixedFrames: stats.mixedFrames
					};
		};
		const measureIdle = async (surface, windowMs = 1000) => {
			// Let any final camera or material frame settle, then require zero lens,
			// DoF and mixed frames across a quiet window with no input.
			let settled = false;
			const settleDeadline = Date.now() + 5000;
			let before = await frameSnapshot(surface);
			while (Date.now() < settleDeadline) {
				await page.waitForTimeout(250);
				const after = await frameSnapshot(surface);
				if (
					before !== null &&
					after !== null &&
					after.lensFrames === before.lensFrames &&
					after.dofFrames === before.dofFrames &&
					after.mixedFrames === before.mixedFrames
				) {
					settled = true;
					break;
				}
				before = after;
			}
			const start = await frameSnapshot(surface);
			await page.waitForTimeout(windowMs);
			const end = await frameSnapshot(surface);
			return {
				settled,
				windowMs,
				lensFrames: (end?.lensFrames ?? 0) - (start?.lensFrames ?? 0),
				dofFrames: (end?.dofFrames ?? 0) - (start?.dofFrames ?? 0),
				mixedFrames: (end?.mixedFrames ?? 0) - (start?.mixedFrames ?? 0),
				lensFramesAtStart: start?.lensFrames ?? null,
				lensFramesAtEnd: end?.lensFrames ?? null
			};
		};
		const styleStats = (surface) =>
			page.evaluate((name) => window.__biskiqStyleStatsBySurface?.[name] ?? null, surface);
		const waitPresenter = async (surface, predicate, arg, message = surface) => {
			try {
				await page.waitForFunction(
					({ name, source, value }) => {
						const stats = window.__biskiqPresenterStatsBySurface?.[name]?.stats?.() ?? null;
						if (stats === null) return false;
						// Predicates are small serializable expressions, never eval of page input.
						switch (source) {
							case 'identity-reason':
								return stats.lensResolution?.status === 'identity' && stats.lensResolution?.reason === value;
							case 'qualified':
								return (
									stats.lensResolution?.status === 'qualified' &&
									stats.lensFrames > 0 &&
									stats.dofFrames > 0
								);
							case 'lens-value': {
								const [field, expected] = value;
								const lens = stats.lensResolution;
								return lens?.status === 'qualified' && Math.abs(lens[field] - expected) < 1e-6;
							}
							case 'no-lens-path':
								return typeof stats.path === 'string' && !stats.path.includes('lens');
							default:
								return false;
						}
					},
					{ name: surface, source: predicate, value: arg },
					{ timeout: 30_000 },
				);
			} catch {
				const stats = await presenter(surface);
				failures.push(`${backend}: wait ${message} timed out (stats ${JSON.stringify(stats && { path: stats.path, lens: stats.lensResolution })} )`);
				throw new Error(`${backend}: wait ${message} failed`);
			}
			await page.waitForTimeout(700);
			return presenter(surface);
		};
		const waitStyle = async (surface, kind) => {
			await page.waitForFunction(
				({ name, expected }) => {
					const stats = window.__biskiqStyleStatsBySurface?.[name];
					return (
						stats?.presentation === expected &&
						stats?.accepted === expected &&
						stats?.hasAcceptedRecord === true &&
						stats?.illumination != null
					);
				},
				{ name: surface, expected: kind },
				{ timeout: 120_000 },
			);
			await page.waitForTimeout(800);
			return styleStats(surface);
		};
		const ensureLooks = async () => {
			for (let attempt = 0; attempt < 4; attempt += 1) {
				if ((await presentationGroup.count()) === 1) return;
				const env = page.getByRole('button', { name: /^Environment/ }).first();
				if ((await env.count()) > 0) {
					await env.click({ timeout: 5000 }).catch(() => {});
					await page.waitForTimeout(500);
				}
				const looksTab = page.getByRole('tab', { name: 'Looks', exact: true });
				if ((await looksTab.count()) > 0) await looksTab.first().click({ timeout: 5000 }).catch(() => {});
				await page.waitForTimeout(600);
			}
			expect((await presentationGroup.count()) === 1, 'the presentation control is present');
		};
		const clickPresentation = async (name) => {
			const button = presentationGroup.getByRole('button', { name, exact: true });
			for (let attempt = 0; attempt < 3; attempt += 1) {
				await ensureLooks();
				await button.scrollIntoViewIfNeeded();
				await button.click({ timeout: 10_000 });
				await page.waitForTimeout(600);
				if ((await button.getAttribute('aria-pressed')) === 'true') return;
			}
			expect(false, `presentation button ${name} becomes pressed`);
		};
		const setRange = async (labelText, value) => {
			const label = lensSection.locator('label').filter({ hasText: labelText }).first();
			await label.locator('input[type="range"]').evaluate((element, next) => {
				element.value = String(next);
				element.dispatchEvent(new Event('input', { bubbles: true }));
				element.dispatchEvent(new Event('change', { bubbles: true }));
			}, value);
			await page.waitForTimeout(450);
		};
		const authorMiniature = async () => {
			await setRange('Look scale', 0.05);
			await waitPresenter('stage', 'lens-value', ['lookScale', 0.05], 'stage look scale 0.05');
			await setRange('Aperture', 2);
			await waitPresenter('stage', 'lens-value', ['aperture', 2], 'stage aperture 2');
			const focus = lensSection.locator('input[type="number"]');
			await focus.fill('6');
			await focus.press('Tab');
			await waitPresenter('stage', 'lens-value', ['focusMeters', 6], 'stage focus 6 m');
			await focus.fill('');
			await focus.press('Tab');
			await page.waitForTimeout(1200);
			await waitPresenter('stage', 'qualified', null, 'stage auto focus');
			expect((await focus.inputValue()) === '', 'stage focus returns to the evaluated Camera target');
			await setRange('Highlight halo', 0.65);
			await waitPresenter('stage', 'lens-value', ['halo', 0.65], 'stage halo 0.65');
			const sourceCheck = lensSection.locator('label.check input[type="checkbox"]');
			await sourceCheck.check();
			await page.waitForTimeout(500);
			await setRange('Area source scale', 1.8);
			await page.waitForTimeout(500);
			const sourceText = await lensSection.innerText();
			expect(sourceText.includes('1.80×'), 'area source scale 1.80× is shown');
		};
		const shot = async (name, clip) => {
			const path = join(output, `${backend}-${name}.png`);
			await page.screenshot({ path, clip });
			return path;
		};
		const stageShot = async (name) => {
			await page.waitForTimeout(500);
			return shot(`stage-${name}`, STAGE_CLIP);
		};
		const readDoc = async () => {
			const response = await context.request.get(`${seed.editor}/api/projects/${seed.projectId}`);
			if (!response.ok()) throw new Error(`${backend}: read project ${response.status()}`);
			const body = await response.json();
			return body.document ?? body.project ?? body;
		};
		const save = async () => {
			await page.waitForSelector('[data-head-save]', { timeout: 30_000 });
			const unsaved = (await page.locator('[data-head-save]').first().getAttribute('data-unsaved')) !== null;
			if (unsaved) await page.locator('[data-head-save-button]').first().click();
			await page.locator('[data-head-save][data-save-status="saved"]').first().waitFor({ state: 'attached', timeout: 90_000 });
			await page.waitForTimeout(1200);
		};
		const enterPreview = async () => {
			await page.getByRole('button', { name: 'Preview', exact: true }).click();
			await page.waitForSelector('[data-canvas-host="preview"][data-phase="ready"]', { timeout: 120_000 });
				await page.waitForTimeout(700);
			const explore = page.getByText('Explore freely', { exact: true });
			if ((await explore.count()) > 0) {
				await explore.first().click();
				await page.waitForTimeout(500);
			}
			const doorway = page.getByRole('button', { name: /^(1 · )?Doorway$/ });
			if ((await doorway.count()) > 0) {
				await doorway.first().click();
				await page.waitForTimeout(1100);
			}
			await page.waitForTimeout(700);
		};
		const exitPreview = async () => {
			const exit = page.getByRole('button', { name: /Exit preview/ });
			if ((await exit.count()) > 0) await exit.first().click();
			else await page.keyboard.press('Escape');
			await page.waitForTimeout(900);
		};
		const previewShot = async (name) => {
			await page.waitForTimeout(500);
			return shot(`preview-${name}`, PREVIEW_CLIP);
		};
		const undoState = () =>
			page.evaluate(() => {
				const enabled = (selector) => document.querySelector(selector)?.getAttribute('aria-disabled') === 'false';
				return { canUndo: enabled('[data-head-undo]'), canRedo: enabled('[data-head-redo]') };
			});
		const dragGizmo = async (from, to) => {
			await page.mouse.move(...from);
			await page.mouse.down();
			await page.mouse.move(from[0] + (to[0] - from[0]) / 2, from[1] + (to[1] - from[1]) / 2, { steps: 8 });
			await page.mouse.move(...to, { steps: 8 });
			await page.mouse.up();
			await page.waitForTimeout(1000);
		};

		// --- Stage: physical, architectural, miniature, illustrated ----------
		await ensureLooks();
		await clickPresentation('Physical');
		const physicalStats = await waitPresenter('stage', 'identity-reason', 'physical', 'stage physical');
		const stagePhysicalPath = await stageShot('physical');
		const stagePhysical = await readDoc();
		const initialSculpture = entityOf(stagePhysical, seed.ids.sculpture);
		const initialSky = presentationOf(stagePhysical).environment?.sky ?? null;
		expect((await contrast(stagePhysicalPath)) > 3, 'Stage draws the World');
		expect(physicalStats.path === 'calibrated', `physical Stage path is calibrated (${physicalStats.path})`);

		await clickPresentation('Architectural');
		const archStats = await waitPresenter('stage', 'identity-reason', 'zero-aperture', 'stage architectural');
		await page.waitForTimeout(500);
		const stageArchPath = await stageShot('architectural');
		const archPhysicalDiff = await difference(stagePhysicalPath, stageArchPath);
		expect(archStats.path === 'calibrated', 'architectural Stage path is plain calibrated');
		expect(archPhysicalDiff < 0.5, `architectural Stage equals physical (mean |Δ| ${archPhysicalDiff.toFixed(2)})`);
		expect(
			(await presentationGroup.getByRole('button', { name: 'Architectural', exact: true }).getAttribute('aria-pressed')) === 'true',
			'Architectural is the pressed presentation',
		);

		await clickPresentation('Miniature');
		const miniPresetStats = await waitPresenter('stage', 'qualified', null, 'stage miniature preset');
		const miniPreset = miniPresetStats.lensResolution;
		expect(miniPreset.lookScale === 0.125 && miniPreset.aperture === 2.8 && miniPreset.halo === 0.35, 'Miniature starts at authored preset values');
		const stageMiniPresetPath = await stageShot('miniature-preset');
		const miniPhysicalDiff = await difference(stagePhysicalPath, stageMiniPresetPath);
		expect(miniPhysicalDiff > 0.1, `Stage miniature visibly differs from physical (mean |Δ| ${miniPhysicalDiff.toFixed(2)})`);

		// Undo/Redo of the accepted presentation records.
		await page.locator('[data-head-undo]').click();
		await waitPresenter('stage', 'identity-reason', 'zero-aperture', 'stage undo to architectural');
		const stageUndoPath = await stageShot('undo-architectural');
		const undoDiff = await difference(stageArchPath, stageUndoPath);
		const undoPressed = await presentationGroup.getByRole('button', { name: 'Architectural', exact: true }).getAttribute('aria-pressed');
		await page.locator('[data-head-redo]').click();
		await waitPresenter('stage', 'qualified', null, 'stage redo to miniature');
		await waitPresenter('stage', 'lens-value', ['lookScale', 0.125], 'stage redo miniature preset');
		const stageRedoPath = await stageShot('redo-miniature');
		const redoDiff = await difference(stageMiniPresetPath, stageRedoPath);
		expect(undoPressed === 'true', 'Undo selects the previous Architectural presentation');
		expect(undoDiff < 1, `Undo restores the Architectural frame (mean |Δ| ${undoDiff.toFixed(2)})`);
		expect(redoDiff < 1, `Redo restores the miniature frame (mean |Δ| ${redoDiff.toFixed(2)})`);
		report.undoRedo = {
			undoDiff: +undoDiff.toFixed(3),
			redoDiff: +redoDiff.toFixed(3),
			undoPressedArchitectural: undoPressed === 'true',
		};

		await authorMiniature();
		const miniEditedStats = await waitPresenter('stage', 'qualified', null, 'stage miniature edited');
		const stageMiniIdle = await measureIdle('stage');
		expect(stageMiniIdle.settled, 'Stage miniature idle settles');
		expect(
			stageMiniIdle.lensFrames === 0 && stageMiniIdle.dofFrames === 0 && stageMiniIdle.mixedFrames === 0,
			`Stage miniature idle renders no lens work (lens ${stageMiniIdle.lensFrames}, dof ${stageMiniIdle.dofFrames}, mixed ${stageMiniIdle.mixedFrames})`
		);
		report.idle.stageMiniature = stageMiniIdle;
		await page.waitForTimeout(500);
		const stageMiniEditedPath = await stageShot('miniature-edited');
		const miniEditedLens = miniEditedStats.lensResolution;
		expect(miniEditedLens.lookScale === 0.05 && miniEditedLens.aperture === 2 && Number.isFinite(miniEditedLens.focusMeters) && miniEditedLens.focusMeters > 0 && miniEditedLens.halo === 0.65, 'committed miniature controls resolve in the presentation lens');
		expect(miniEditedStats.path === 'calibrated-lens-mixed', `Stage miniature uses the protected ink lens path (${miniEditedStats.path})`);
		expect(miniEditedStats.lastFrameDraws === 5, 'Stage miniature lens mixed frame draws five passes');
		expect(Number.isFinite(miniEditedStats.attachmentBytes) && miniEditedStats.attachmentBytes > 0, 'Stage lens attachment bytes are measured');
		const miniPresetEditedDiff = await difference(stageMiniPresetPath, stageMiniEditedPath);
		const miniEditedPhysicalDiff = await difference(stagePhysicalPath, stageMiniEditedPath);
		expect(miniPresetEditedDiff > 0.15, `committed miniature controls change the Stage frame (mean |Δ| ${miniPresetEditedDiff.toFixed(2)})`);
		expect(miniEditedPhysicalDiff > 0.1, `edited miniature differs from physical (mean |Δ| ${miniEditedPhysicalDiff.toFixed(2)})`);

		await clickPresentation('Illustrated');
		await page.waitForTimeout(500);
		const illustratedStyle = await waitStyle('stage', 'illustrated');
		const illustratedStats = await waitPresenter('stage', 'identity-reason', 'physical', 'stage illustrated lens identity');
		await page.waitForTimeout(500);
		const stageIllustratedPath = await stageShot('illustrated');
		expect(!illustratedStats.path.includes('lens'), 'illustrated Stage uses no lens path');
		const illustratedPhysicalDiff = await difference(stagePhysicalPath, stageIllustratedPath);
		const illustratedMiniDiff = await difference(stageMiniEditedPath, stageIllustratedPath);
		expect(illustratedPhysicalDiff > 0.5, `Stage illustrated visibly differs from physical (mean |Δ| ${illustratedPhysicalDiff.toFixed(2)})`);
		expect(illustratedMiniDiff > 0.5, `Stage illustrated differs from miniature (mean |Δ| ${illustratedMiniDiff.toFixed(2)})`);
		expect(illustratedStyle?.presentation === 'illustrated', 'Illustrated overlay is active on Stage');

		// --- Move a model and relight in the same saved World -----------------
		await clickPresentation('Architectural');
		await waitPresenter('stage', 'identity-reason', 'zero-aperture', 'stage architectural for move');
		// Select the Sculpture group in the left index, then drag it on Stage.
		const sculptureRow = page.getByRole('button', { name: /^Group Sculpture\./ }).first();
		expect((await sculptureRow.count()) === 1, 'the Sculpture group row is in the index');
		if ((await sculptureRow.count()) > 0) await sculptureRow.click();
		await page.waitForTimeout(700);
		const beforeDragUndo = await undoState();
		await dragGizmo([707, 516], [790, 570]);
		await page.waitForTimeout(1200);
		const afterDragUndo = await undoState();
		const stageAfterMovePath = await stageShot('after-move');
		const moveChanged = await difference(stageArchPath, stageAfterMovePath);
		expect(afterDragUndo.canUndo === true, 'the model drag enters accepted history');
		expect(moveChanged > 0.05, `moving a model changes the Stage frame (mean |Δ| ${moveChanged.toFixed(2)})`);
		report.moveRelight.move = {
			beforeCanUndo: beforeDragUndo.canUndo,
			afterCanUndo: afterDragUndo.canUndo,
			frameDiff: +moveChanged.toFixed(3),
		};

		// Relight through the real Sky control.
		await ensureLooks();
		await page.getByRole('tab', { name: 'Sky', exact: true }).click();
		await page.waitForTimeout(600);
		const timeDial = page.getByRole('slider', { name: 'Time of day' });
		await timeDial.focus();
		await page.keyboard.press('Shift+ArrowRight');
		await page.waitForTimeout(1500);
		const stageRelitPath = await stageShot('relit');
		const relightChanged = await difference(stageAfterMovePath, stageRelitPath);
		expect(relightChanged > 0.05, `relighting changes the Stage frame (mean |Δ| ${relightChanged.toFixed(2)})`);
		await ensureLooks();
		report.moveRelight.relight = { frameDiff: +relightChanged.toFixed(3) };

		// --- Saved architectural state, Stage + Preview, cold reopen ---------
		const verifyPreview = async (label, stateKind) => {
			await enterPreview();
			expect((await page.locator('[data-canvas-host="preview"]').getAttribute('data-backend')) === backend, `${label}: Preview runs on ${backend}`);
			let previewStats;
			if (stateKind === 'architectural') {
				previewStats = await waitPresenter('preview', 'identity-reason', 'zero-aperture', `${label} preview architectural`);
				expect(previewStats.path === 'calibrated', `Preview architectural path is calibrated (${previewStats.path})`);
			} else if (stateKind === 'miniature') {
				previewStats = await waitPresenter('preview', 'qualified', null, `${label} preview miniature`);
				await waitPresenter('preview', 'lens-value', ['lookScale', 0.05], `${label} preview look scale`);
				await waitPresenter('preview', 'lens-value', ['aperture', 2], `${label} preview aperture`);
				await waitPresenter('preview', 'lens-value', ['halo', 0.65], `${label} preview halo`);
				const previewIdle = await measureIdle('preview');
				expect(previewIdle.settled, `${label} preview idle settles`);
				expect(
					previewIdle.lensFrames === 0 && previewIdle.dofFrames === 0 && previewIdle.mixedFrames === 0,
					`${label} preview idle renders no lens work (lens ${previewIdle.lensFrames}, dof ${previewIdle.dofFrames}, mixed ${previewIdle.mixedFrames})`
				);
				report.idle.preview ??= {};
				report.idle.preview[label] = previewIdle;
				previewStats = await presenter('preview');
				expect(previewStats.path === 'calibrated-lens-plain', `Preview miniature path is lens plain (${previewStats.path})`);
				expect(previewStats.lastFrameDraws === 4, `Preview miniature lens plain draws four passes (${previewStats.lastFrameDraws})`);
			} else {
				const style = await waitStyle('preview', 'illustrated');
				previewStats = await waitPresenter('preview', 'identity-reason', 'physical', `${label} preview illustrated`);
				expect(!previewStats.path.includes('lens'), 'Preview illustrated uses no lens path');
				expect(style?.presentation === 'illustrated', 'Preview illustrated overlay is active');
			}
			const frame = await previewShot(label);
			const stats = await presenter('preview');
			await exitPreview();
			return { frame, stats, presenter: previewStats };
		};

		const checkStateRecord = (doc, stateKind, label) => {
			const presentation = presentationOf(doc).presentation;
			if (stateKind === 'architectural') {
				expect(presentation?.kind === 'miniature', `${label}: saved architectural record is miniature kind`);
				expect(presentation?.lookScale === 1 && (presentation?.aperture ?? 0) === 0 && presentation?.halo === 0, `${label}: saved architectural values`);
				expect(presentation?.focusMeters === undefined && presentation?.sourceAngularScale === undefined, `${label}: architectural leaves focus and source default`);
			} else if (stateKind === 'miniature') {
				expect(presentation?.kind === 'miniature', `${label}: saved miniature record kind`);
				expect(presentation?.lookScale === 0.05 && presentation?.aperture === 2 && presentation?.halo === 0.65, `${label}: saved miniature values`);
				expect(presentation?.focusMeters === undefined, `${label}: saved miniature uses evaluated Camera focus`);
				expect(presentation?.sourceAngularScale?.kind === 'artistic' && presentation?.sourceAngularScale?.scale === 1.8, `${label}: saved artistic source scale`);
			} else {
				expect(presentation?.kind === 'illustrated', `${label}: saved illustrated record kind`);
			}
			return presentation;
		};

		const coldReopen = async () => {
			await openProject({ freshPage: true });
			expect((await liveBackend()) === backend, `cold reopen Stage runs on ${backend}`);
			await page.waitForTimeout(1500);
		};

		// State A · architectural with moved model and relit sky.
		await save();
		let doc = await readDoc();
		const archRecord = checkStateRecord(doc, 'architectural', 'stage architectural');
		const movedSculpture = entityOf(doc, seed.ids.sculpture);
		const sculptureDelta = movedSculpture && initialSculpture
			? Math.hypot(...movedSculpture.position.map((value, index) => value - initialSculpture.position[index]))
			: 0;
		expect(sculptureDelta > 0.02, `saved source contains the moved model (Δ ${sculptureDelta.toFixed(3)} m)`);
		const archSky = presentationOf(doc).environment?.sky ?? null;
		expect(JSON.stringify(archSky) !== JSON.stringify(initialSky), 'saved source contains the relit sky');
		await enterPreview();
		const archPreviewStats = await waitPresenter('preview', 'identity-reason', 'zero-aperture', 'architectural preview');
		const archPreviewFrame = await previewShot('saved-architectural');
		await exitPreview();
		const archStageFrame = await stageShot('saved-architectural');
		await ensureLooks();
		const archPressed = await presentationGroup.getByRole('button', { name: 'Architectural', exact: true }).getAttribute('aria-pressed');
		expect(archPressed === 'true', 'architectural is accepted before reopen');

		await coldReopen();
		await ensureLooks();
		expect((await presentationGroup.getByRole('button', { name: 'Architectural', exact: true }).getAttribute('aria-pressed')) === 'true', 'cold reopen selects Architectural');
		const reopenedArchStats = await waitPresenter('stage', 'identity-reason', 'zero-aperture', 'reopened architectural stage');
		const reopenedArchStage = await stageShot('reopened-architectural');
		const reopenedArchPreview = await verifyPreview('reopened-architectural', 'architectural');
		checkStateRecord(await readDoc(), 'architectural', 'reopened architectural');
		const archStageReopenDiff = await difference(archStageFrame, reopenedArchStage);
		const archPreviewReopenDiff = await difference(archPreviewFrame, reopenedArchPreview.frame);
		expect(archStageReopenDiff < 1.5, `cold reopen reproduces the architectural Stage frame (mean |Δ| ${archStageReopenDiff.toFixed(2)})`);
		expect(archPreviewReopenDiff < 1.5, `cold reopen reproduces the architectural Preview frame (mean |Δ| ${archPreviewReopenDiff.toFixed(2)})`);
		expect((await readDoc()) && true, 'reopened architectural document readable');
		report.states.architectural = {
			record: archRecord,
			previewPath: archPreviewStats.path,
			stageReopenDiff: +archStageReopenDiff.toFixed(3),
			previewReopenDiff: +archPreviewReopenDiff.toFixed(3),
			reopenedPath: reopenedArchStats.path,
			sculptureDeltaMeters: +sculptureDelta.toFixed(4),
			skyChanged: JSON.stringify(archSky) !== JSON.stringify(initialSky),
		};

		// State B · authored miniature with committed controls.
		await clickPresentation('Miniature');
		await waitPresenter('stage', 'qualified', null, 'saved miniature preview');
		await authorMiniature();
		const miniSavedStats = await waitPresenter('stage', 'qualified', null, 'saved miniature stage');
		await page.waitForTimeout(700);
		const miniStageFrame = await stageShot('saved-miniature');
		await save();
		doc = await readDoc();
		const miniRecord = checkStateRecord(doc, 'miniature', 'stage miniature');
		const miniPreview = await verifyPreview('saved-miniature', 'miniature');
		await coldReopen();
		await ensureLooks();
		expect((await presentationGroup.getByRole('button', { name: 'Miniature', exact: true }).getAttribute('aria-pressed')) === 'true', 'cold reopen selects Miniature');
		const reopenedMiniStats = await waitPresenter('stage', 'qualified', null, 'reopened miniature stage');
		await waitPresenter('stage', 'lens-value', ['lookScale', 0.05], 'reopened miniature look scale');
		await waitPresenter('stage', 'lens-value', ['aperture', 2], 'reopened miniature aperture');
		await waitPresenter('stage', 'lens-value', ['halo', 0.65], 'reopened miniature halo');
		const miniControlsText = await lensSection.innerText();
		expect(miniControlsText.includes('0.050') && miniControlsText.includes('2.0') && miniControlsText.includes('0.65'), 'cold reopen restores the miniature controls');
		expect((await lensSection.locator('input[type="number"]').inputValue()) === '', 'cold reopen restores the Camera-target focus default');
		expect((await lensSection.locator('label.check input[type="checkbox"]').isChecked()) === true, 'cold reopen restores the artistic source toggle');
		expect(miniControlsText.includes('1.80×'), 'cold reopen restores the artistic source scale');
		const reopenedMiniIdle = await measureIdle('stage');
		expect(reopenedMiniIdle.settled, 'reopened miniature Stage idle settles');
		expect(
			reopenedMiniIdle.lensFrames === 0 && reopenedMiniIdle.dofFrames === 0 && reopenedMiniIdle.mixedFrames === 0,
			`reopened miniature Stage idle renders no lens work (lens ${reopenedMiniIdle.lensFrames}, dof ${reopenedMiniIdle.dofFrames}, mixed ${reopenedMiniIdle.mixedFrames})`
		);
		report.idle.reopenedStageMiniature = reopenedMiniIdle;
		const reopenedMiniStage = await stageShot('reopened-miniature');
		const reopenedMiniPreview = await verifyPreview('reopened-miniature', 'miniature');
		checkStateRecord(await readDoc(), 'miniature', 'reopened miniature');
		const miniStageReopenDiff = await difference(miniStageFrame, reopenedMiniStage);
		const miniPreviewReopenDiff = await difference(miniPreview.frame, reopenedMiniPreview.frame);
		expect(miniStageReopenDiff < 1.5, `cold reopen reproduces the miniature Stage frame (mean |Δ| ${miniStageReopenDiff.toFixed(2)})`);
		expect(miniPreviewReopenDiff < 1.5, `cold reopen reproduces the miniature Preview frame (mean |Δ| ${miniPreviewReopenDiff.toFixed(2)})`);
		report.states.miniature = {
			record: miniRecord,
			previewPath: miniPreview.presenter.path,
			stagePath: miniSavedStats.path,
			stageDraws: miniSavedStats.lastFrameDraws,
			previewDraws: miniPreview.presenter.lastFrameDraws,
			attachmentBytes: miniSavedStats.attachmentBytes,
			previewAttachmentBytes: miniPreview.presenter.attachmentBytes,
			stageReopenDiff: +miniStageReopenDiff.toFixed(3),
			previewReopenDiff: +miniPreviewReopenDiff.toFixed(3),
			reopenedPath: reopenedMiniStats.path,
		};

		// State C · illustrated treatment.
		await clickPresentation('Illustrated');
		await page.waitForTimeout(500);
		const illustratedSavedStyle = await waitStyle('stage', 'illustrated');
		const illustratedSavedStats = await waitPresenter('stage', 'identity-reason', 'physical', 'saved illustrated lens identity');
		await page.waitForTimeout(700);
		const illustratedStageFrame = await stageShot('saved-illustrated');
		await save();
		doc = await readDoc();
		const illustratedRecord = checkStateRecord(doc, 'illustrated', 'stage illustrated');
		const illustratedPreview = await verifyPreview('saved-illustrated', 'illustrated');
		await coldReopen();
		await ensureLooks();
		expect((await presentationGroup.getByRole('button', { name: 'Illustrated', exact: true }).getAttribute('aria-pressed')) === 'true', 'cold reopen selects Illustrated');
		const reopenedIllustratedStyle = await waitStyle('stage', 'illustrated');
		const reopenedIllustratedStats = await waitPresenter('stage', 'identity-reason', 'physical', 'reopened illustrated lens identity');
		await page.waitForTimeout(700);
		const reopenedIllustratedStage = await stageShot('reopened-illustrated');
		const reopenedIllustratedPreview = await verifyPreview('reopened-illustrated', 'illustrated');
		checkStateRecord(await readDoc(), 'illustrated', 'reopened illustrated');
		const illustratedStageReopenDiff = await difference(illustratedStageFrame, reopenedIllustratedStage);
		const illustratedPreviewReopenDiff = await difference(illustratedPreview.frame, reopenedIllustratedPreview.frame);
		expect(illustratedStageReopenDiff < 1.5, `cold reopen reproduces the illustrated Stage frame (mean |Δ| ${illustratedStageReopenDiff.toFixed(2)})`);
		expect(illustratedPreviewReopenDiff < 1.5, `cold reopen reproduces the illustrated Preview frame (mean |Δ| ${illustratedPreviewReopenDiff.toFixed(2)})`);
		expect(illustratedSavedStyle?.presentation === 'illustrated' && reopenedIllustratedStyle?.presentation === 'illustrated', 'illustrated overlay remains accepted after reopen');
		report.states.illustrated = {
			record: illustratedRecord,
			stagePath: illustratedSavedStats.path,
			previewPath: illustratedPreview.presenter.path,
			stageReopenDiff: +illustratedStageReopenDiff.toFixed(3),
			previewReopenDiff: +illustratedPreviewReopenDiff.toFixed(3),
			reopenedPath: reopenedIllustratedStats.path,
		};

		report.meanAbsoluteDifference = {
			architecturalVersusPhysical: +archPhysicalDiff.toFixed(3),
			miniaturePresetVersusPhysical: +miniPhysicalDiff.toFixed(3),
			miniatureEditedVersusPhysical: +miniEditedPhysicalDiff.toFixed(3),
			miniaturePresetVersusEdited: +miniPresetEditedDiff.toFixed(3),
			illustratedVersusPhysical: +illustratedPhysicalDiff.toFixed(3),
			illustratedVersusMiniature: +illustratedMiniDiff.toFixed(3),
		};
		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 3).join(' | ')}`);
		report.errors = errors;
		report.failures = failures.filter((message) => message.startsWith(`${backend}:`));
		reports[backend] = report;
		await writeFile(join(output, `${backend}-stage.json`), JSON.stringify(report, null, 2));
		console.log(backend, JSON.stringify({ undoRedo: report.undoRedo, moveRelight: report.moveRelight, idle: report.idle, states: report.states, mad: report.meanAbsoluteDifference, failures: report.failures, errors }));
		await page.close();
		await context.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);
