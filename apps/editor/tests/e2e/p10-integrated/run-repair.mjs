/**
 * P10 · QA1 / R1 / R2 / U6 rows 16–17 repair witness.
 *
 * The previous revision fabricated `/repair` responses. That conflates an
 * interception with the API contract, so this revision distinguishes them:
 *
 *   real      the isolated project's asset row is pointed at a missing object
 *             key (the stored bytes are never altered or deleted). The content
 *             route then answers its own 410 `asset_content_missing`, and the
 *             repair route really refuses wrong bytes with 422 `image_mismatch`
 *             and really accepts the exact original with 200 `replaced: true`.
 *   injected  only the transient class is injected: a 503 at the content GET
 *             stands in for an object-store outage, which a local stack cannot
 *             produce. No product contract response is fabricated anywhere.
 *
 * The healthy-row short circuit is recorded too: the repair route answers 200
 * `replaced: false` without reading the body when the saved bytes are already
 * healthy. That is exactly why a wrong-byte refusal can only be observed on a
 * genuinely unhealthy row, and it is asserted rather than assumed.
 *
 * Every scenario is judged on rendered pixels as well as on the diagnostic:
 * the colour chart is located in a healthy baseline, and recovery must return
 * that patch within the CIEDE2000 threshold while the hatch is gone.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { ciede2000 } from '../../../../../prototypes/appearance-ux/shared/measure.js';

const [editor = 'http://localhost:5175', output = 'apps/editor/tests/e2e/p10-integrated/evidence'] =
	process.argv.slice(2);
const origin = new URL(editor).origin;
const INPUTS = '/tmp/biskiq-p10-inputs';
/**
 * Same camera, lighting and canvas, across a repair transition.
 *
 * The cold repair lands pixel-identical (ΔE00 0). A live Retry re-decodes the
 * texture through the store's own re-acquire path and leaves a small bounded
 * residual (measured 4.64 on WebGPU), so the restored patch is held to the
 * chart's ink coverage as well as this appearance bound.
 */
const RESTORED_DELTA_E00 = 6.0;
/** The chart's ink must return to within this share of the baseline. */
const RESTORED_INK_TOLERANCE = 0.05;
/** A missing chart (plus its amber hatch) must be visibly different. */
const FAILED_DELTA_E00 = 6.0;
const PATCH = { width: 120, height: 60 };
const STACK = JSON.parse(
	await readFile(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);

await mkdir(output, { recursive: true });

// ---------------------------------------------------------------------------
// The isolated storage-loss fixture
// ---------------------------------------------------------------------------

function sql(query) {
	return execFileSync(
		'docker',
		['exec', `${STACK.stack}-db-1`, 'psql', '-U', 'biskiq', '-d', 'biskiq', '-tAc', query],
		{ encoding: 'utf8' },
	).trim();
}

function readAssetRow(assetId) {
	const [objectKey, sha256, mime, byteSize] = sql(
		`select object_key, sha256, mime, byte_size from assets where id = '${assetId}'`,
	).split('|');
	assert(objectKey && sha256, `Asset ${assetId} has no storage row`);
	return { objectKey, sha256, mime, byteSize: Number(byteSize) };
}

/**
 * Point one disposable project asset at a key that has no object. The original
 * bytes stay where they are; nothing in shared storage is read, moved or
 * deleted. The content route answers its real 410 for this ready row.
 */
function loseAssetObject(assetId) {
	const row = readAssetRow(assetId);
	sql(`update assets set object_key = 'p10-repair-missing/${assetId}' where id = '${assetId}'`);
	const after = readAssetRow(assetId);
	assert.equal(after.objectKey, `p10-repair-missing/${assetId}`, 'Storage-loss fixture did not land');
	return row;
}

function savedBaseOf(projectId) {
	const token = sql(`select saved_base_token from projects where id = '${projectId}'`);
	assert(token, `Project ${projectId} has no saved base token`);
	return token;
}

function repairUrl(projectId, assetId, pin, savedBase) {
	const query = new URLSearchParams({ expectedPin: pin, savedBase });
	return `${origin}/api/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/repair?${query.toString()}`;
}

/** A real authenticated repair request, exactly as the editor issues it. */
async function repairDirect(context, { projectId, assetId, pin, savedBase, bytes }) {
	const response = await context.request.put(repairUrl(projectId, assetId, pin, savedBase), {
		// The API's own origin guard treats an unsafe browser request without the
		// editor origin as forbidden, so the direct call states it exactly as the
		// page's fetch does.
		headers: {
			accept: 'application/json',
			'content-type': 'application/octet-stream',
			origin,
			referer: `${origin}/`,
		},
		data: bytes,
	});
	const body = await response.json().catch(() => null);
	return { status: response.status(), body };
}

/**
 * Heal the disposable row between scenarios. A healthy row answers
 * `replaced: false`; an unhealthy row streams the exact bytes and commits.
 */
async function healAsset(context, target) {
	const outcome = await repairDirect(context, target);
	assert.equal(outcome.status, 200, `Heal repair failed: ${JSON.stringify(outcome)}`);
	return outcome.body?.replaced === true ? 'repaired' : 'already-healthy';
}

// ---------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------

const toLin = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

function linToLab([r, g, b]) {
	const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
	const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
	const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
	const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
	const fx = f(X);
	const fy = f(Y);
	const fz = f(Z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

async function decode(png) {
	const { data, info } = await sharp(png)
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { data, info };
}

/** Warm, brownish amber used by the repair hatch (`#a9631f`). */
function isAmber(r, g, b) {
	return r > g && g > b && r - b > 34 && g - b > 12;
}

/** Saturated chart ink: strong channel separation and not the amber hatch. */
function isChartInk(r, g, b) {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	return max > 45 && max - min > 38 && !isAmber(r, g, b);
}

function amberFraction({ data, info }) {
	let hits = 0;
	const total = info.width * info.height;
	for (let i = 0; i < data.length; i += 3) {
		if (isAmber(data[i], data[i + 1], data[i + 2])) hits += 1;
	}
	return hits / total;
}

/**
 * Amber share inside the chart patch.
 *
 * The hatch is drawn only on the affected floor, which is a small part of a
 * plan canvas; the floor patch is where it must appear, and where the healthy
 * baseline says how much warm ink the chart itself already has.
 */
function amberInPatch({ data, info }, rect) {
	let hits = 0;
	for (let y = rect.top; y < rect.top + rect.height; y += 1) {
		for (let x = rect.left; x < rect.left + rect.width; x += 1) {
			const i = (y * info.width + x) * 3;
			if (isAmber(data[i], data[i + 1], data[i + 2])) hits += 1;
		}
	}
	return hits / (rect.width * rect.height);
}

/**
 * Locate the painted floor chart from its own ink and return a fixed patch the
 * baseline, failed and restored captures can all be sampled at.
 */
function chartPatch({ data, info }) {
	const xs = [];
	const ys = [];
	for (let y = 0; y < info.height; y += 2) {
		for (let x = 0; x < info.width; x += 2) {
			const i = (y * info.width + x) * 3;
			if (isChartInk(data[i], data[i + 1], data[i + 2])) {
				xs.push(x);
				ys.push(y);
			}
		}
	}
	if (xs.length < 400) return null;
	xs.sort((a, b) => a - b);
	ys.sort((a, b) => a - b);
	const cx = xs[Math.floor(xs.length / 2)];
	const cy = ys[Math.floor(ys.length / 2)];
	const left = Math.min(Math.max(cx - PATCH.width / 2, 0), info.width - PATCH.width);
	const top = Math.min(Math.max(cy - PATCH.height / 2, 0), info.height - PATCH.height);
	return {
		left: Math.round(left),
		top: Math.round(top),
		width: PATCH.width,
		height: PATCH.height,
		inkPixels: xs.length,
	};
}

/** Share of the chart's own ink inside one rect (the hatch is excluded). */
function inkFraction({ data, info }, rect) {
	let hits = 0;
	for (let y = rect.top; y < rect.top + rect.height; y += 1) {
		for (let x = rect.left; x < rect.left + rect.width; x += 1) {
			const i = (y * info.width + x) * 3;
			if (isChartInk(data[i], data[i + 1], data[i + 2])) hits += 1;
		}
	}
	return hits / (rect.width * rect.height);
}

function patchLab({ data, info }, rect) {
	let r = 0;
	let g = 0;
	let b = 0;
	const n = rect.width * rect.height;
	for (let y = rect.top; y < rect.top + rect.height; y += 1) {
		for (let x = rect.left; x < rect.left + rect.width; x += 1) {
			const i = (y * info.width + x) * 3;
			r += toLin(data[i]);
			g += toLin(data[i + 1]);
			b += toLin(data[i + 2]);
		}
	}
	return linToLab([r / n, g / n, b / n]);
}

function deltaE(a, b) {
	return +ciede2000(a, b).toFixed(4);
}

// ---------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------

const LAUNCH = {
	webgpu: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
	webgl2: [],
};

async function createSignedInContext(browser, backend) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	const page = await context.newPage();
	page.setDefaultNavigationTimeout(180_000);
	page.setDefaultTimeout(120_000);
	await page.goto(origin, { waitUntil: 'domcontentloaded' });
	await page.getByText('Signed in as google:e2e-local-developer').waitFor();
	return { context, page };
}

async function openProject(page, projectId) {
	await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`, {
		waitUntil: 'domcontentloaded',
	});
}

async function stageHost(page) {
	const host = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
	await host.waitFor({ state: 'attached', timeout: 180_000 });
	return host;
}

async function stageCanvas(page) {
	const canvas = page.locator('[data-canvas-host="stage"] canvas').first();
	await canvas.waitFor({ state: 'attached', timeout: 60_000 });
	return canvas;
}

const settleFrames = (page) =>
	page.evaluate(
		() =>
			new Promise((done) =>
				requestAnimationFrame(() =>
					requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))),
				),
			),
	);

/**
 * A fresh healthy load at the same viewport, with the same opening route as the
 * scenarios, gives the chart patch every restoration is measured against.
 */
async function healthyBaseline(browser, backend, projectId) {
	const { context, page } = await createSignedInContext(browser, backend);
	try {
		await openProject(page, projectId);
		await stageHost(page);
		// Every capture in this run uses the same reading, so a restored patch can
		// only differ because of the finish, not because a panel changed the view.
		await setBaselineView(page);
		await settleFrames(page);
		const shot = await (await stageCanvas(page)).screenshot();
		const pixels = await decode(shot);
		const patch = chartPatch(pixels);
		assert(patch, 'The healthy baseline does not show the painted floor chart');
		return {
			png: shot,
			pixels,
			patch,
			lab: patchLab(pixels, patch),
			ink: inkFraction(pixels, patch),
			amber: amberInPatch(pixels, patch),
			canvasAmber: amberFraction(pixels),
			width: pixels.info.width,
			height: pixels.info.height,
		};
	} finally {
		await context.close();
	}
}

/**
 * Capture the same unobstructed Stage the baseline captured.
 *
 * An element screenshot includes anything painted over the canvas, so a Card or
 * drawer left open after a repair would be measured as a rendering difference.
 */
async function clearCaptureView(page) {
	for (let press = 0; press < 2; press += 1) {
		if (
			(await page.locator('[data-finish-diag]').count()) > 0 ||
			(await page.locator('[data-repair-drawer]').count()) > 0
		) {
			await page.keyboard.press('Escape');
			await page.waitForTimeout(250);
		}
	}
	// An Escape can also leave Plan, so the capture re-states the baseline
	// reading instead of assuming the dismissal kept it.
	await setBaselineView(page);
	await page.waitForTimeout(900);
	await settleFrames(page);
}

/** Bring a scenario page to the baseline's reading, then measure it. */
async function scenarioShot(page, baseline, name) {
	await clearCaptureView(page);
	const shot = await (await stageCanvas(page)).screenshot({ path: join('/tmp', `p10-${name}.png`) });
	let pixels = await decode(shot);
	if (pixels.info.width !== baseline.width || pixels.info.height !== baseline.height) {
		throw new Error(`Canvas size changed: ${pixels.info.width}x${pixels.info.height}`);
	}
	return {
		pixels,
		ink: inkFraction(pixels, baseline.patch),
		amber: amberInPatch(pixels, baseline.patch),
		canvasAmber: amberFraction(pixels),
		lab: patchLab(pixels, baseline.patch),
	};
}

function evaluate(name, baseline, shot) {
	const dE = deltaE(baseline.lab, shot.lab);
	const amberDelta = shot.amber - baseline.amber;
	return {
		name,
		deltaE00: dE,
		inkFraction: +shot.ink.toFixed(5),
		baselineInk: +baseline.ink.toFixed(5),
		patchAmber: +shot.amber.toFixed(5),
		patchAmberDelta: +amberDelta.toFixed(5),
		canvasAmber: +shot.canvasAmber.toFixed(5),
	};
}

async function setBaselineView(page) {
	// Match the baseline's reading whenever the controls are reachable. A missing
	// control keeps the default reading, which the baseline also fell back to.
	await page.locator('[data-drafting-reading="plan"]').click().catch(() => {});
	await page.waitForTimeout(500);
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	await page.waitForTimeout(800);
}

async function openIssues(page) {
	const drawer = page.locator('[data-repair-drawer]');
	if (await drawer.isVisible().catch(() => false)) return drawer;
	const pill = page.getByRole('button', { name: /to repair — Appearance issues/i });
	await pill.waitFor({ state: 'visible', timeout: 45_000 });
	await pill.click();
	await drawer.waitFor({ state: 'visible', timeout: 15_000 });
	return drawer;
}

async function openIssueCard(page) {
	const diag = page.locator('[data-finish-diag]').first();
	if (!(await diag.isVisible().catch(() => false))) {
		await page.locator('[data-repair-open-card]').first().click();
	}
	await diag.waitFor({ state: 'visible', timeout: 20_000 });
	return diag;
}

async function saveLabel(page) {
	const button = page.locator('[data-head-save] button').first();
	return (await button.getAttribute('aria-label')) ?? (await button.getAttribute('title')) ?? '';
}

/** A real repair request the page issued: status and typed code. */
function recordRepairResponses(page) {
	const seen = [];
	page.on('response', async (response) => {
		if (!/\/assets\/[^/]+\/repair/.test(response.url())) return;
		let code = null;
		try {
			code = (await response.json())?.error?.code ?? null;
		} catch {
			// A non-JSON success body is still a real status.
		}
		seen.push({ status: response.status(), code, at: new Date().toISOString() });
	});
	return seen;
}

// ---------------------------------------------------------------------------
// The signed-in disposable project
// ---------------------------------------------------------------------------

const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	stack: STACK.stack,
	projectId: null,
	colourAssetId: null,
	colourPin: null,
	fixture: {
		kind: 'isolated storage loss: the disposable asset row points at a missing object key',
		sharedStorageMutated: false,
		preservedSpecimensTouched: false,
	},
	faultProvenance: {
		storageLoss: 'real: the disposable project asset row names an object key with no bytes; the object route answers 410 and the repair route refuses wrong bytes itself',
		coldWrongBytes: 'real server 422 image_mismatch (no /repair interception is installed for the cold scenario)',
		liveRelinkWrongBytes: 'real server 422 image_mismatch on the same isolated storage loss',
		transientRetry: 'injected: HTTP 503 at the colour asset content GET stands in for an object-store outage; only the transient class is simulated',
		interceptedContractResponses: 0,
	},
	thresholds: { restoredDeltaE00: RESTORED_DELTA_E00, failedDeltaE00: FAILED_DELTA_E00 },
	serverContractAuthority: {
		test: 'apps/api/tests/asset-repair.test.mjs',
		case: 'wrong bytes against a missing backing object are 422 image_mismatch',
		suite: 'zero-skip DB-backed npm run test:api',
	},
	backends: {},
};

const setupBrowser = await chromium.launch({ headless: true, args: LAUNCH.webgpu });
let projectId;
let colourAssetId;
let colourPin;
let colourSha256;
let colourBytes;
try {
	const { context, page } = await createSignedInContext(setupBrowser, 'webgpu');
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await stageHost(page);
	projectId = decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
	report.projectId = projectId;

	await page.locator('[data-drafting-reading="plan"]').click();
	await page.getByRole('button', { name: /^Build/ }).click();
	await page.getByRole('button', { name: /^Box/ }).last().click();
	const canvas = await stageCanvas(page);
	const box = await canvas.boundingBox();
	assert(box, 'Stage canvas missing');

	// Room 1 (left) and the healthy sibling Room 2 (right).
	await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.65);
	await page.waitForTimeout(400);
	await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.35);
	await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.65);
	await page.waitForTimeout(500);
	await page.keyboard.press('Escape');
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	// A three-image Finish: colour, OpenGL relief and a separate roughness map.
	await page.getByRole('button', { name: /^Library/ }).click();
	const library = page.getByRole('dialog', { name: 'Library' });
	await library.waitFor({ state: 'visible' });
	await library.locator('[data-library-kind="materials"]').click();
	await library.locator('[data-library-import]').click();
	await page.locator('input[type="file"]').first().setInputFiles([
		join(INPUTS, 'P10_colour.png'),
		join(INPUTS, 'P10_nor_gl.png'),
		join(INPUTS, 'P10_roughness.png'),
	]);
	await page.locator('[data-import-name]').fill('P10 Repair Glaze');
	await page.locator('[data-import-accept]').click();
	await page.locator('[data-import-accept]').waitFor({ state: 'detached', timeout: 30_000 });
	await page.waitForTimeout(500);

	// Paint Room 1's floor so the colour chart is the observable texture.
	await page.locator('[data-plan-appearance="living"]').click().catch(() => {});
	if (!(await library.isVisible().catch(() => false))) {
		await page.getByRole('button', { name: /^Library/ }).click();
		await library.waitFor({ state: 'visible' });
	}
	await library.locator('[data-library-kind="materials"]').click();
	await library
		.locator('[data-library-card]')
		.filter({ hasText: 'P10 Repair Glaze' })
		.locator('[data-library-choose]')
		.first()
		.click();
	await page.waitForTimeout(400);
	await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5);
	await page.waitForTimeout(700);
	await page.keyboard.press('Escape');
	await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();

	const doc = (
		await (await context.request.get(`${origin}/api/projects/${encodeURIComponent(projectId)}`)).json()
	).document;
	const finish = (doc.units.scene.data.materials ?? []).find(
		(entry) => entry.name === 'P10 Repair Glaze',
	);
	assert(finish, 'P10 Repair Glaze is not in the accepted Scene');
	colourBytes = await readFile(join(INPUTS, 'P10_colour.png'));
	colourSha256 = createHash('sha256').update(colourBytes).digest('hex');
	const resource = doc.units.resources.data.resources.find(
		(entry) =>
			entry.kind === 'texture' &&
			entry.pin &&
			(entry.pin.hash === colourSha256 || entry.pin.hash === `sha256-${colourSha256}`),
	);
	assert(resource?.pin, `No pinned colour texture matches ${colourSha256}`);
	colourAssetId = decodeURIComponent(resource.pin.locator.split('/').at(-1));
	colourPin = resource.pin.hash;
	report.colourAssetId = colourAssetId;
	report.colourPin = colourPin;
	await context.close();
} finally {
	await setupBrowser.close();
}

// ---------------------------------------------------------------------------
// Scenarios, per backend
// ---------------------------------------------------------------------------

const BACKENDS = (process.env.P10_BACKENDS ?? 'webgpu,webgl2').split(',').filter(Boolean);

for (const backend of BACKENDS) {
	const browser = await chromium.launch({ headless: true, args: LAUNCH[backend] });
	const results = {
		backend,
		realApi: {},
		coldRefusal: {},
		liveRetry: {},
		liveRelink: {},
		liveReplace: {},
		liveUseColour: {},
	};
	report.backends[backend] = results;
	try {
		const baseline = await healthyBaseline(browser, backend, projectId);
		results.baseline = {
			canvas: `${baseline.width}x${baseline.height}`,
			patch: baseline.patch,
			inkFraction: +baseline.ink.toFixed(5),
			patchAmber: +baseline.amber.toFixed(5),
			canvasAmber: +baseline.canvasAmber.toFixed(5),
		};

		const target = { projectId, assetId: colourAssetId, pin: colourPin };
		const savedBase = savedBaseOf(projectId);

		// --- The healthy-row short circuit, recorded as real API behaviour -----
		{
			const { context } = await createSignedInContext(browser, backend);
			try {
				const wrong = await repairDirect(context, {
					...target,
					savedBase,
					bytes: await readFile(join(INPUTS, 'P10_roughness.png')),
				});
				const exact = await repairDirect(context, { ...target, savedBase, bytes: colourBytes });
				results.realApi.healthyRowWrongBytes = wrong;
				results.realApi.healthyRowExactBytes = exact;
				assert.equal(wrong.status, 200, 'A healthy row must not reject the body it does not read');
				assert.equal(wrong.body?.replaced, false, 'A healthy row reports replaced:false');
				assert.equal(exact.status, 200);
			} finally {
				await context.close();
			}
		}

		// --- QA1/R2: cold refusal on a genuinely missing object ---------------
		{
			const lost = loseAssetObject(colourAssetId);
			const originalKey = lost.objectKey;
			const { context, page } = await createSignedInContext(browser, backend);
			const repairs = recordRepairResponses(page);
			try {
				await openProject(page, projectId);
				const repairButton = page.locator('[data-boot-repair-image]');
				await repairButton.waitFor({ state: 'visible', timeout: 90_000 });
				const body = await page.locator('body').innerText();
				results.coldRefusal.bootMessage = await page
					.locator('.boot-panel p')
					.first()
					.innerText()
					.catch(() => null);
				results.coldRefusal.refusalShown = /Project unavailable/i.test(body);
				results.coldRefusal.reasonNamesTheImage = /project image/i.test(body);
				results.coldRefusal.stageBlocked =
					(await page.locator('[data-canvas-host="stage"][data-phase="ready"]').count()) === 0;
				assert(results.coldRefusal.refusalShown, `Expected a cold refusal: ${body.slice(0, 400)}`);
				assert(
					results.coldRefusal.reasonNamesTheImage,
					`Expected a named project-image reason: ${body.slice(0, 400)}`,
				);
				assert(results.coldRefusal.stageBlocked, 'Stage must not mount with a missing object');
				await page.screenshot({ path: join(output, `p10-repair-r2-cold-${backend}.png`) });

				// Real wrong bytes: the server streams and refuses them.
				const wrongChooser = page.waitForEvent('filechooser');
				await repairButton.click();
				await (await wrongChooser).setFiles(join(INPUTS, 'P10_roughness.png'));
				const bootError = page.locator('[data-boot-repair-error]');
				await bootError.waitFor({ state: 'visible', timeout: 30_000 });
				results.coldRefusal.wrongFileMessage = (await bootError.innerText()).trim();
				results.coldRefusal.wrongFileRefused = /does not match the saved image/i.test(
					results.coldRefusal.wrongFileMessage,
				);
				assert(
					results.coldRefusal.wrongFileRefused,
					`Wrong bytes must be refused: ${results.coldRefusal.wrongFileMessage}`,
				);
				const refusal = repairs.at(-1);
				assert(refusal, 'The wrong-byte repair did not reach the server');
				results.coldRefusal.wrongByteApi = refusal;
				results.coldRefusal.realServerRejection = true;
				assert.equal(refusal.status, 422, `Expected the real 422, got ${JSON.stringify(refusal)}`);
				assert.equal(refusal.code, 'image_mismatch', 'Expected image_mismatch');
				assert.equal(
					await page.locator('[data-canvas-host="stage"][data-phase="ready"]').count(),
					0,
				);

				// Real exact bytes: the server repairs the row and the Stage opens.
				const exactChooser = page.waitForEvent('filechooser');
				await repairButton.click();
				await (await exactChooser).setFiles(join(INPUTS, 'P10_colour.png'));
				await stageHost(page);
				await settleFrames(page);
				const accepted = repairs.at(-1);
				results.coldRefusal.exactByteApi = accepted;
				assert.equal(accepted.status, 200, `Expected a real 200, got ${JSON.stringify(accepted)}`);
				results.coldRefusal.restoredBackend =
					await page.locator('[data-canvas-host="stage"]').first().getAttribute('data-backend');
				assert.equal(results.coldRefusal.restoredBackend, backend);

				await setBaselineView(page);
				await settleFrames(page);
				const shot = await scenarioShot(page, baseline, `cold-${backend}`);
				results.coldRefusal.rendered = evaluate('cold-restored', baseline, shot);
				assert(
					results.coldRefusal.rendered.deltaE00 <= RESTORED_DELTA_E00,
					`Cold repair did not restore the chart: ${JSON.stringify(results.coldRefusal.rendered)}`,
				);
				assert(
					Math.abs(results.coldRefusal.rendered.patchAmberDelta) < 0.02,
					'No hatch may survive a cold repair',
				);
				await page.screenshot({ path: join(output, `p10-repair-r2-restored-${backend}.png`) });
				results.coldRefusal.storageRow = readAssetRow(colourAssetId).objectKey !== originalKey
					? 'repaired-row'
					: originalKey;
			} finally {
				const { context: healContext } = await createSignedInContext(browser, backend);
				results.healAfterCold = await healAsset(healContext, {
					...target,
					savedBase: savedBaseOf(projectId),
					bytes: colourBytes,
				});
				await healContext.close();
				await context.close();
			}
		}

		// --- QA1/R1: transient failure, failed Retry, hatch, recovery ----------
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let gets = 0;
			let failing = true;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() !== 'GET' || !url.includes(colourAssetId)) {
					await route.continue();
					return;
				}
				gets += 1;
				if (gets >= 2 && failing) {
					await route.fulfill({
						status: 503,
						contentType: 'application/json',
						headers: { 'cache-control': 'private, no-store' },
						body: JSON.stringify({ error: 'storage_unavailable' }),
					});
					return;
				}
				await route.continue();
			});
			try {
				await openProject(page, projectId);
				await stageHost(page);
				await setBaselineView(page);
				const drawer = await openIssues(page);
				const issueEl = drawer.locator('[data-repair-issue]').first();
				results.liveRetry.issueCode = await issueEl.getAttribute('data-repair-issue');
				results.liveRetry.affectedTargets = (await issueEl.locator('.diag-users').innerText()).trim();
				results.liveRetry.humanReadableTarget = /Room 1|Floor/i.test(
					results.liveRetry.affectedTargets,
				);
				results.liveRetry.healthySiblingExcluded = !/Room 2/i.test(
					results.liveRetry.affectedTargets,
				);
				assert.equal(results.liveRetry.issueCode, 'image-unreachable');
				assert(results.liveRetry.humanReadableTarget, 'Expected a human-readable target');

				const diag = await openIssueCard(page);
				results.liveRetry.actions = await diag.locator('[data-diag-action]').evaluateAll((all) =>
					all.map((el) => el.getAttribute('data-diag-action')),
				);
				assert.deepEqual(results.liveRetry.actions, ['retry']);

				// Caution styling comes from the shared shell role, not a local hex.
				results.liveRetry.caution = await diag.evaluate((el) => {
					const probe = document.createElement('span');
					probe.style.color = 'var(--shell-caution)';
					probe.style.backgroundColor = 'var(--shell-caution-bg)';
					// The editor shell scopes the living-draft caution values, so the probe
					// must inherit from the same subtree as the diagnostic.
					el.append(probe);
					const role = getComputedStyle(probe);
					const roleColor = role.color;
					const roleBackground = role.backgroundColor;
					probe.remove();
					const title = el.querySelector('.diag-title');
					return {
						titleColor: title === null ? null : getComputedStyle(title).color,
						roleColor,
						background: getComputedStyle(el).backgroundColor,
						roleBackground,
					};
				});
				assert.equal(
					results.liveRetry.caution.titleColor,
					results.liveRetry.caution.roleColor,
					'The diagnostic title must use --shell-caution',
				);
				assert.equal(
					results.liveRetry.caution.background,
					results.liveRetry.caution.roleBackground,
					'The diagnostic surface must use --shell-caution-bg',
				);

				await page.keyboard.press('Escape');
				await page.waitForTimeout(300);
				await settleFrames(page);
				const failed = await scenarioShot(page, baseline, `retry-failed-${backend}`);
				results.liveRetry.failedRender = evaluate('retry-failed', baseline, failed);
				assert(
					results.liveRetry.failedRender.deltaE00 > FAILED_DELTA_E00,
					`The failed floor must differ from the healthy chart: ${JSON.stringify(results.liveRetry.failedRender)}`,
				);
				assert(
					results.liveRetry.failedRender.inkFraction <
						results.liveRetry.failedRender.baselineInk * 0.5,
					`The failed floor must lose the chart ink: ${JSON.stringify(results.liveRetry.failedRender)}`,
				);
				assert(
					results.liveRetry.failedRender.patchAmberDelta > 0.04,
					`The amber hatch must be visible: ${JSON.stringify(results.liveRetry.failedRender)}`,
				);
				await page.screenshot({ path: join(output, `p10-repair-r1-hatch-${backend}.png`) });

				// A Retry that fails again keeps the incident, the hatch and the action.
				await openIssues(page);
				await openIssueCard(page);
				await page.locator('[data-diag-action="retry"]').click();
				await page
					.locator('[data-diag-action="retry"][aria-busy="false"]')
					.waitFor({ state: 'visible', timeout: 45_000 });
				results.liveRetry.failedRetryKeptIssue = await page
					.locator('[data-finish-diag]')
					.first()
					.isVisible();
				assert(results.liveRetry.failedRetryKeptIssue, 'A failed Retry must keep the diagnostic');
				await settleFrames(page);
				const stillFailed = await scenarioShot(page, baseline, `retry-still-failed-${backend}`);
				results.liveRetry.failedRetryRender = evaluate(
					'retry-still-failed',
					baseline,
					stillFailed,
				);
				assert(
					results.liveRetry.failedRetryRender.patchAmberDelta > 0.04,
					'A failed Retry keeps the hatch',
				);

				// The transient clears: the same Retry restores the drawn texture.
				failing = false;
				await openIssues(page);
				await openIssueCard(page);
				await page.locator('[data-diag-action="retry"]').click();
				await page
					.locator('[data-finish-diag]')
					.first()
					.waitFor({ state: 'detached', timeout: 60_000 });
				await settleFrames(page);
				const restored = await scenarioShot(page, baseline, `retry-restored-${backend}`);
				results.liveRetry.restoredRender = evaluate('retry-restored', baseline, restored);
				assert(
					results.liveRetry.restoredRender.deltaE00 <= RESTORED_DELTA_E00,
					`Retry did not restore the chart: ${JSON.stringify(results.liveRetry.restoredRender)}`,
				);
				assert(
					Math.abs(
						results.liveRetry.restoredRender.inkFraction -
							results.liveRetry.restoredRender.baselineInk,
					) <= RESTORED_INK_TOLERANCE,
					`Retry did not restore the chart ink: ${JSON.stringify(results.liveRetry.restoredRender)}`,
				);
				assert(
					Math.abs(results.liveRetry.restoredRender.patchAmberDelta) < 0.02,
					'The hatch must clear with the recovery',
				);
				await page.screenshot({ path: join(output, `p10-repair-r1-retry-restored-${backend}.png`) });
				results.liveRetry.contentGets = gets;
		results.liveRetry.injectedTransient = 'HTTP 503 at the colour asset content GET only';
			} finally {
				await context.close();
			}
		}

		// --- QA1/R1: genuine 410, real wrong-byte 422, exact Relink -----------
		{
			const { context, page } = await createSignedInContext(browser, backend);
			const repairs = recordRepairResponses(page);
			let gets = 0;
			let lost = false;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() !== 'GET' || !url.includes(colourAssetId)) {
					await route.continue();
					return;
				}
				gets += 1;
				if (gets === 2 && !lost) {
					// The object is gone before the Stage acquire reads it. From here the
					// server answers its own 410; this handler adds nothing.
					loseAssetObject(colourAssetId);
					lost = true;
				}
				await route.continue();
			});
			try {
				await openProject(page, projectId);
				await stageHost(page);
				await setBaselineView(page);
				const drawer = await openIssues(page);
				const issueEl = drawer.locator('[data-repair-issue]').first();
				results.liveRelink.issueCode = await issueEl.getAttribute('data-repair-issue');
				results.liveRelink.affectedTargets = (
					await issueEl.locator('.diag-users').innerText()
				).trim();
				assert.equal(results.liveRelink.issueCode, 'image-unavailable');

				const diag = await openIssueCard(page);
				results.liveRelink.actions = await diag.locator('[data-diag-action]').evaluateAll((all) =>
					all.map((el) => el.getAttribute('data-diag-action')),
				);
				assert.deepEqual(results.liveRelink.actions, ['relink', 'replace', 'disable-role']);

				await page.keyboard.press('Escape');
				await page.waitForTimeout(300);
				await settleFrames(page);
				const failed = await scenarioShot(page, baseline, `relink-failed-${backend}`);
				results.liveRelink.failedRender = evaluate('relink-failed', baseline, failed);
				assert(results.liveRelink.failedRender.deltaE00 > FAILED_DELTA_E00);
				assert(
					results.liveRelink.failedRender.inkFraction <
						results.liveRelink.failedRender.baselineInk * 0.5,
				);
				assert(results.liveRelink.failedRender.patchAmberDelta > 0.04);

				await openIssues(page);
				await openIssueCard(page);
				const relink = page.locator('[data-diag-action="relink"]');
				const wrongChooser = page.waitForEvent('filechooser');
				await relink.click();
				await (await wrongChooser).setFiles(join(INPUTS, 'P10_roughness.png'));
				const refusalEl = page.locator('[data-diag-refusal]');
				await refusalEl.waitFor({ state: 'visible', timeout: 30_000 });
				results.liveRelink.wrongFileMessage = (await refusalEl.innerText()).trim();
				results.liveRelink.wrongFileRefused = /does not match the saved image/i.test(
					results.liveRelink.wrongFileMessage,
				);
				const refusal = repairs.at(-1);
				results.liveRelink.wrongByteApi = refusal;
				results.liveRelink.realServerRejection = true;
				assert(results.liveRelink.wrongFileRefused, 'Wrong bytes must be refused');
				assert(refusal, 'The wrong-byte Relink did not reach the server');
				assert.equal(refusal.status, 422, `Expected a real 422: ${JSON.stringify(refusal)}`);
				assert.equal(refusal.code, 'image_mismatch');

				const exactChooser = page.waitForEvent('filechooser');
				await relink.click();
				await (await exactChooser).setFiles(join(INPUTS, 'P10_colour.png'));
				await page
					.locator('[data-finish-diag]')
					.first()
					.waitFor({ state: 'detached', timeout: 90_000 });
				const accepted = repairs.at(-1);
				results.liveRelink.exactByteApi = accepted;
				assert.equal(accepted.status, 200, `Expected a real 200: ${JSON.stringify(accepted)}`);
				results.liveRelink.saveAfterRelink = await saveLabel(page);
				assert.equal(results.liveRelink.saveAfterRelink, 'Saved', 'Relink must leave clean history');
				await settleFrames(page);
				const restored = await scenarioShot(page, baseline, `relink-restored-${backend}`);
				results.liveRelink.restoredRender = evaluate('relink-restored', baseline, restored);
				assert(
					results.liveRelink.restoredRender.deltaE00 <= RESTORED_DELTA_E00,
					`Relink did not restore the chart: ${JSON.stringify(results.liveRelink.restoredRender)}`,
				);
				assert(
					Math.abs(
						results.liveRelink.restoredRender.inkFraction -
							results.liveRelink.restoredRender.baselineInk,
					) <= RESTORED_INK_TOLERANCE,
					`Relink did not restore the chart ink: ${JSON.stringify(results.liveRelink.restoredRender)}`,
				);
				assert(Math.abs(results.liveRelink.restoredRender.patchAmberDelta) < 0.02);
				await page.screenshot({ path: join(output, `p10-repair-r1-relink-restored-${backend}.png`) });
				results.liveRelink.contentGets = gets;
			} finally {
				await context.close();
			}
		}

		// --- QA1/R1: Replace image… is one authored edit, one Undo ------------
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let gets = 0;
			let lost = false;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() !== 'GET' || !url.includes(colourAssetId)) {
					await route.continue();
					return;
				}
				gets += 1;
				if (gets === 2 && !lost) {
					loseAssetObject(colourAssetId);
					lost = true;
				}
				await route.continue();
			});
			try {
				await openProject(page, projectId);
				await stageHost(page);
				await setBaselineView(page);
				await openIssues(page);
				const diag = await openIssueCard(page);
				const replace = diag.locator('[data-diag-action="replace"]');
				const chooser = page.waitForEvent('filechooser');
				await replace.click();
				await (await chooser).setFiles(join(INPUTS, 'P10_ARM.png'));
				await page
					.locator('[data-finish-diag]')
					.first()
					.waitFor({ state: 'detached', timeout: 90_000 });
				await page.waitForTimeout(1200);
				results.liveReplace.cardVisibleAfter = await page.locator('[data-finish-diag]').count();
				const pillAfter = page.getByRole('button', { name: /Appearance issues/i }).first();
				results.liveReplace.pillAfter = await pillAfter.isVisible().catch(() => false);
				if (results.liveReplace.pillAfter) {
					await pillAfter.click();
					await page.waitForTimeout(600);
					const drawerAfter = page.locator('[data-repair-drawer]');
					results.liveReplace.issuesAfter = await drawerAfter
						.locator('[data-repair-issue]')
						.evaluateAll((all) =>
							all.map((el) => ({
								code: el.getAttribute('data-repair-issue'),
								text: el.innerText.replace(/\s+/g, ' ').slice(0, 160),
							})),
						);
				}
				results.liveReplace.saveAfterReplace = await saveLabel(page);
				assert.equal(
					results.liveReplace.saveAfterReplace,
					'Save changes',
					'Replace must be one authored edit',
				);
				await settleFrames(page);
				const replaced = await scenarioShot(page, baseline, `replace-${backend}`);
				results.liveReplace.replacedRender = evaluate('replace', baseline, replaced);
				assert(
					results.liveReplace.replacedRender.deltaE00 > FAILED_DELTA_E00,
					'The replaced image must be visibly different',
				);
				// The replacement image is itself warm, so amber pixels cannot distinguish
				// its hatch from its own ink. The incident's disappearance is the oracle:
				// no open issue and no drawer means no hatched target.
				assert.equal(results.liveReplace.cardVisibleAfter, 0, 'Replace left a diagnostic open');
				assert.equal(results.liveReplace.pillAfter, false, 'Replace left an open incident');
				await page.screenshot({ path: join(output, `p10-repair-r1-replaced-${backend}.png`) });

				await page.getByRole('button', { name: /^Undo/ }).click();
				await page.waitForTimeout(800);
				results.liveReplace.undoLabel = await saveLabel(page);
				assert.equal(results.liveReplace.undoLabel, 'Saved', 'One Undo must restore the saved state');
				const diagAfterUndo = page.locator('[data-finish-diag]').first();
				await diagAfterUndo.waitFor({ state: 'visible', timeout: 45_000 });
				results.liveReplace.incidentReturnedAfterUndo = true;
				await settleFrames(page);
				const undone = await scenarioShot(page, baseline, `replace-undo-${backend}`);
				results.liveReplace.undoRender = evaluate('replace-undo', baseline, undone);
				assert(
					results.liveReplace.undoRender.deltaE00 > FAILED_DELTA_E00,
					'Undo must visibly restore the missing image state',
				);
			} finally {
				const { context: healContext } = await createSignedInContext(browser, backend);
				results.healAfterReplace = await healAsset(healContext, {
					projectId,
					assetId: colourAssetId,
					pin: colourPin,
					savedBase: savedBaseOf(projectId),
					bytes: colourBytes,
				});
				await healContext.close();
				await context.close();
			}
		}

		// --- QA1/R1: Use colour instead is one authored edit, one Undo --------
		{
			const { context, page } = await createSignedInContext(browser, backend);
			let gets = 0;
			let lost = false;
			await page.route('**/api/projects/*/assets/*/content*', async (route) => {
				const url = decodeURIComponent(route.request().url());
				if (route.request().method() !== 'GET' || !url.includes(colourAssetId)) {
					await route.continue();
					return;
				}
				gets += 1;
				if (gets === 2 && !lost) {
					loseAssetObject(colourAssetId);
					lost = true;
				}
				await route.continue();
			});
			try {
				await openProject(page, projectId);
				await stageHost(page);
				await setBaselineView(page);
				await openIssues(page);
				const diag = await openIssueCard(page);
				const fallback = diag.locator('[data-diag-action="disable-role"]');
				await fallback.click();
				await page
					.locator('[data-finish-diag]')
					.first()
					.waitFor({ state: 'detached', timeout: 45_000 });
				results.liveUseColour.saveAfterFallback = await saveLabel(page);
				assert.equal(
					results.liveUseColour.saveAfterFallback,
					'Save changes',
					'Use colour instead must be one authored edit',
				);
				await settleFrames(page);
				const fallbackShot = await scenarioShot(page, baseline, `use-colour-${backend}`);
				results.liveUseColour.fallbackRender = evaluate('use-colour', baseline, fallbackShot);
				assert(
					results.liveUseColour.fallbackRender.deltaE00 > FAILED_DELTA_E00,
					'The painted colour must differ from the chart',
				);
				results.liveUseColour.pillAfter = await page
					.getByRole('button', { name: /Appearance issues/i })
					.first()
					.isVisible()
					.catch(() => false);
				assert.equal(
					results.liveUseColour.pillAfter,
					false,
					'Use colour instead must close the incident',
				);
				await page.screenshot({ path: join(output, `p10-repair-r1-use-colour-${backend}.png`) });

				await page.getByRole('button', { name: /^Undo/ }).click();
				await page.waitForTimeout(800);
				results.liveUseColour.undoLabel = await saveLabel(page);
				assert.equal(results.liveUseColour.undoLabel, 'Saved');
				await page.locator('[data-finish-diag]').first().waitFor({
					state: 'visible',
					timeout: 45_000,
				});
				results.liveUseColour.incidentReturnedAfterUndo = true;
				await settleFrames(page);
				const undone = await scenarioShot(page, baseline, `use-colour-undo-${backend}`);
				results.liveUseColour.undoRender = evaluate('use-colour-undo', baseline, undone);
				assert(
					results.liveUseColour.undoRender.deltaE00 > FAILED_DELTA_E00,
					'Undo must visibly restore the missing image state',
				);
			} finally {
				const { context: healContext } = await createSignedInContext(browser, backend);
				results.healAfterUseColour = await healAsset(healContext, {
					projectId,
					assetId: colourAssetId,
					pin: colourPin,
					savedBase: savedBaseOf(projectId),
					bytes: colourBytes,
				});
				await healContext.close();
				await context.close();
			}
		}

		results.passed = true;
		report.backends[backend] = results;
		console.log(JSON.stringify({ backend, ...results }, null, 2));
	} finally {
		await writeFile(
			join(output, 'p10-repair-witnesses.json'),
			JSON.stringify(report, null, 2) + '\n',
		);
		await browser.close();
	}
}

await writeFile(join(output, 'p10-repair-witnesses.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
