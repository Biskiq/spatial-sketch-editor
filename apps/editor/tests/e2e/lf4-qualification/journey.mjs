// LF4 saved-project Stage journey on the observed WebGPU and forced WebGL2.
//
// The project is authored through the real signed-in product route: create a
// project, switch its Sky to Place and instant, set a fixed local date/time,
// save, then reopen the saved source. On each backend the annual-band dial is
// dragged once for a preview, released for one accepted instant, and exercised
// again with Escape cancelling before any write. The accepted envelope is read
// back from the API after every commit.
//
// Usage: node journey.mjs http://localhost:5173 OUTPUT_DIR [PROJECT_ID]
// The stack must be the worktree's isolated local developer stack.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [editor, output, suppliedProjectId] = process.argv.slice(2);
assert(editor && output, 'Expected EDITOR_URL OUTPUT_DIR [PROJECT_ID]');
const origin = new URL(editor).origin;
assert.equal(new URL(origin).hostname, 'localhost', 'Use the isolated developer stack');
await mkdir(output, { recursive: true });

const DATE = '2025-06-21';
const TIME = '16:00';
const BACKENDS = ['webgpu', 'webgl2'];
const report = {
	capturedAt: new Date().toISOString(),
	editor: origin,
	projectId: suppliedProjectId ?? null,
	date: DATE,
	time: TIME,
	backends: {},
	failures: [],
};

function fail(backend, message, detail) {
	report.failures.push({ backend, message, detail: detail ?? null });
	console.error(`[FAIL ${backend}] ${message}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
}

function check(condition, backend, message, detail) {
	if (!condition) fail(backend, message, detail);
	return condition === true;
}

async function saveLabel(page) {
	const button = page.locator('[data-head-save] button').first();
	return (
		(await button.getAttribute('aria-label')) ??
		(await button.getAttribute('title')) ??
		(await button.innerText().catch(() => ''))
	).trim();
}

async function saveProject(page) {
	const label = await saveLabel(page);
	if (!/^Saved/.test(label)) await page.locator('[data-head-save] button').first().click();
	await page.getByRole('button', { name: 'Saved', exact: true }).waitFor({ timeout: 120_000 });
}

async function openContext(browser, backend) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	if (backend === 'webgl2') {
		await context.addInitScript(() => {
			Object.defineProperty(navigator, 'gpu', { configurable: true, get: () => undefined });
		});
	}
	const page = await context.newPage();
	page.setDefaultNavigationTimeout(180_000);
	page.setDefaultTimeout(120_000);
	const errors = [];
	page.on('pageerror', (error) => errors.push(String(error)));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text());
	});
	await page.goto(origin, { waitUntil: 'domcontentloaded' });
	await page.getByText('Signed in as google:e2e-local-developer').waitFor({ timeout: 120_000 });
	return { context, page, errors };
}

async function stageHost(page) {
	const host = page.locator('[data-canvas-host="stage"][data-phase="ready"]');
	await host.waitFor({ state: 'attached', timeout: 180_000 });
	return host;
}

async function openProject(page, projectId) {
	await page.goto(`${origin}/project/${encodeURIComponent(projectId)}/spatial`, {
		waitUntil: 'domcontentloaded',
	});
	return stageHost(page);
}

async function createProject(page) {
	await page.getByRole('button', { name: 'New project', exact: true }).click();
	await page.waitForURL(/\/project\/.*\/spatial/, { timeout: 120_000 });
	// The previous route can still own the Stage for a frame during the SPA
	// transition. Let the new project's workspace mount before touching it.
	await page.waitForTimeout(1_500);
	await stageHost(page);
	return decodeURIComponent(page.url().split('/project/')[1].split('/')[0]);
}

async function openGeoPanel(page) {
	const control = page.locator('[data-stage-environment-control]');
	if ((await control.getAttribute('aria-expanded')) !== 'true') await control.click();
	const dialog = page.getByRole('dialog', { name: 'Sky' });
	await dialog.waitFor({ state: 'visible' });
	const place = dialog.getByRole('button', { name: /Place and instant/ });
	if ((await place.count()) > 0) await place.click();
	try {
		await page.locator('[data-geographic-sky]').waitFor({ state: 'visible', timeout: 20_000 });
	} catch (error) {
		await page.screenshot({ path: join(output, 'open-geo-failure.png'), timeout: 5_000 }).catch(() => {});
		console.error('openGeoPanel body', (await page.locator('body').innerText().catch(() => '')).slice(0, 2500));
		throw error;
	}
	return page.locator('[data-geographic-sky]');
}

async function fieldChange(locator, value) {
	await locator.fill(value);
	await locator.evaluate((element) => element.dispatchEvent(new Event('change', { bubbles: true })));
}

async function readEnvelope(context, projectId) {
	const response = await context.request.get(
		`${origin}/api/projects/${encodeURIComponent(projectId)}`,
		{ headers: { Origin: origin } },
	);
	assert(response.ok(), `GET project ${projectId} failed: ${response.status()}`);
	const { document } = await response.json();
	assert(document, 'The saved project response has no document');
	return document;
}

function savedSky(envelope) {
	const sky = envelope?.units?.scene?.data?.environment?.sky ?? null;
	assert(sky, 'The saved project has no Sky');
	assert.equal(sky.kind, 'geographic', 'The saved project Sky is not geographic');
	return sky;
}

async function acceptedUtc(page) {
	return Number(await page.locator('[data-geographic-sky]').getAttribute('data-accepted-utc'));
}

async function dialPoint(page) {
	const dial = page.locator('[data-geographic-dial]');
	const svg = dial.locator('svg');
	await svg.scrollIntoViewIfNeeded();
	const box = await svg.boundingBox();
	assert(box, 'The annual dial SVG has no box');
	const sunX = Number(await dial.getAttribute('data-sun-x'));
	const sunY = Number(await dial.getAttribute('data-sun-y'));
	assert(Number.isFinite(sunX) && Number.isFinite(sunY), 'The annual dial has no current Sun');
	return {
		dial,
		box,
		x: box.x + (sunX / 220) * box.width,
		y: box.y + (sunY / 220) * box.height,
	};
}

async function dragPreview(page, commit) {
	const point = await dialPoint(page);
	const before = await acceptedUtc(page);
	await page.mouse.move(point.x, point.y);
	await page.mouse.down();
	await page.mouse.move(point.x + 28, point.y - 10, { steps: 6 });
	await page.waitForFunction(
		() => document.querySelector('[data-geographic-dial]')?.getAttribute('data-geographic-previewing') === 'true',
		null,
		{ timeout: 10_000 },
	);
	const previewing = await point.dial.getAttribute('data-geographic-previewing');
	const previewDate = await point.dial.getAttribute('data-geographic-date');
	const previewTime = await point.dial.getAttribute('data-geographic-time');
	const acceptedDuringPreview = await acceptedUtc(page);
	if (commit) {
		await page.mouse.up();
		await page.waitForFunction(
			(previous) =>
				Number(document.querySelector('[data-geographic-sky]')?.getAttribute('data-accepted-utc')) !== previous,
			before,
			{ timeout: 30_000 },
		);
		return { before, after: await acceptedUtc(page), previewing, previewDate, previewTime, acceptedDuringPreview };
	}
	await page.keyboard.press('Escape');
	await page.waitForFunction(
		() => document.querySelector('[data-geographic-dial]')?.getAttribute('data-geographic-previewing') === 'false',
		null,
		{ timeout: 10_000 },
	).catch(() => {});
	await page.mouse.up();
	await page.waitForTimeout(250);
	const afterCancel = await acceptedUtc(page);
	return { before, after: afterCancel, previewing, previewDate, previewTime, acceptedDuringPreview };
}

const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	let projectId = suppliedProjectId ?? null;
	for (const backend of BACKENDS) {
		const entry = { backend, projectId, errors: [] };
		report.backends[backend] = entry;
		const { context, page, errors } = await openContext(browser, backend);
		entry.errors = errors;
		try {
			if (projectId === null) {
				projectId = await createProject(page);
				report.projectId = projectId;
				entry.projectId = projectId;
			} else {
				await openProject(page, projectId);
			}
			const host = await stageHost(page);
			entry.observedBackend = await host.getAttribute('data-backend');
			check(
				entry.observedBackend === backend,
				backend,
				'The product Stage did not confirm the requested backend',
				{ observed: entry.observedBackend },
			);

			const geo = await openGeoPanel(page);
			const date = geo.locator('input[type="date"]');
			const time = geo.locator('input[type="time"]');
			await fieldChange(date, DATE);
			await page.waitForFunction(
				(expected) =>
					document.querySelector('[data-geographic-dial]')?.getAttribute('data-geographic-date') === expected,
				DATE,
				{ timeout: 30_000 },
			);
			await fieldChange(time, TIME);
			await page.waitForFunction(
				(expected) =>
					document.querySelector('[data-geographic-dial]')?.getAttribute('data-geographic-time') === expected,
				TIME,
				{ timeout: 30_000 },
			);
			await page.screenshot({ path: join(output, `${backend}-authored.png`) });
			const authored = await acceptedUtc(page);
			check(Number.isFinite(authored), backend, 'The geographic panel has no accepted UTC instant');

			await saveProject(page);
			const saved = savedSky(await readEnvelope(context, projectId));
			check(saved.site.latitude === 43.6532, backend, 'The saved site is not the authored geographic site');
			check(saved.instant.utcSeconds === authored, backend, 'Save did not persist the authored instant', {
				saved: saved.instant.utcSeconds,
				authored,
			});
			entry.authored = { utcSeconds: authored, date: DATE, time: TIME };

			// Reopen the accepted source and verify its saved instant before the dial
			// touches it. This is the saved-project half of the journey.
			await openProject(page, projectId);
			const reloaded = await openGeoPanel(page);
			await page.waitForFunction(
				(expected) =>
					Number(document.querySelector('[data-geographic-sky]')?.getAttribute('data-accepted-utc')) === expected,
				authored,
				{ timeout: 30_000 },
			);
			check(
				(await reloaded.locator('[data-geographic-dial]').getAttribute('data-annual-count')) !== '0',
				backend,
				'The saved date has no annual-band samples',
			);
			await page.screenshot({ path: join(output, `${backend}-saved-stage.png`) });

			const committed = await dragPreview(page, true);
			check(committed.previewing === 'true', backend, 'A dial press did not enter preview');
			check(
				committed.acceptedDuringPreview === committed.before,
				backend,
				'A dial preview changed the accepted instant before release',
				committed,
			);
			check(committed.after !== committed.before, backend, 'Dial release did not commit one instant', committed);
			await page.screenshot({ path: join(output, `${backend}-dial-committed.png`) });

			await saveProject(page);
			const afterDial = savedSky(await readEnvelope(context, projectId));
			check(
				afterDial.instant.utcSeconds === committed.after,
				backend,
				'The committed dial instant was not saved',
				{ saved: afterDial.instant.utcSeconds, committed: committed.after },
			);

			// Escape cancels a fresh preview and leaves the saved instant/panel intact.
			const cancelled = await dragPreview(page, false);
			check(cancelled.previewing === 'true', backend, 'The Escape witness did not enter preview');
			check(
				cancelled.after === cancelled.before,
				backend,
				'Escape did not restore the accepted instant',
				cancelled,
			);
			check(
				await page.locator('[data-geographic-sky]').isVisible(),
				backend,
				'Escape closed the geographic panel instead of only cancelling the preview',
			);
			check(
				/^Saved/.test(await saveLabel(page)),
				backend,
				'Escape left an uncommitted preview in the saved project',
			);
			await page.screenshot({ path: join(output, `${backend}-dial-escape.png`) });

			// A cold reload on this backend re-reads the saved source, not the session.
			await openProject(page, projectId);
			const cold = await openGeoPanel(page);
			await page.waitForFunction(
				(expected) =>
					Number(document.querySelector('[data-geographic-sky]')?.getAttribute('data-accepted-utc')) === expected,
				committed.after,
				{ timeout: 30_000 },
			);
			check(
				(await cold.locator('[data-geographic-dial]').getAttribute('data-geographic-date')) === DATE,
				backend,
				'The cold saved project did not reopen on the authored date',
			);
			await page.screenshot({ path: join(output, `${backend}-cold-saved.png`) });

			entry.dial = committed;
			entry.cancelled = cancelled;
			entry.savedUtc = afterDial.instant.utcSeconds;
			check(errors.length === 0, backend, 'The browser console reported an error', errors.slice(0, 5));
		} catch (error) {
			fail(backend, error instanceof Error ? error.message : String(error));
			entry.error = String(error);
		} finally {
			await context.close();
		}
	}
} finally {
	await browser.close();
}

await writeFile(join(output, 'lf4-journey.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({
	projectId: report.projectId,
	backends: Object.fromEntries(BACKENDS.map((backend) => [backend, {
		savedUtc: report.backends[backend]?.savedUtc ?? null,
		dial: report.backends[backend]?.dial ?? null,
		cancelled: report.backends[backend]?.cancelled ?? null,
		error: report.backends[backend]?.error ?? null,
	}])),
	failures: report.failures,
}, null, 2));
assert.equal(report.failures.length, 0, `LF4 saved-project journey failed: ${JSON.stringify(report.failures, null, 2)}`);
