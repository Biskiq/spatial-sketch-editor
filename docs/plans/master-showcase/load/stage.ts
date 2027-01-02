// Focused local file, Plan pick, pan and typed commit. Run against an unmodified clean preview.
import { begin, finish } from './profile';
import assert from 'node:assert/strict';
import { chromium, type Page } from '@playwright/test';
import { newMeasuredSession } from '../../../../apps/editor/perf/lib/browser';
import { readLedger } from '../../../../apps/editor/perf/lib/ledger';
import {
	chooseCreateStarter,
	openSourceJson,
	setStageReading,
	fitStage,
	waitForStageSettled,
	selectWallById,
	acceptedResultCount,
	commitPrecisionLength,
	handlePoint,
} from '../../../../apps/editor/perf/lib/flow';
import { openTiming, typedLengthTiming } from '../../../../apps/editor/perf/lib/spot-measurement';
import {
	clickPick,
	installPanObserver,
	workSnapshot,
} from '../../../../apps/editor/perf/lib/spot-browser';
import {
	serializeProjectEnvelope,
	computeEnvelopeSourceContentId,
} from '@portfolio/project-model/units';
import { fixture, loads, shell } from './workload';
import { digest, head, report } from './meta';
import { loadavg } from 'node:os';

async function pan(page: Page) {
	const marker = () => handlePoint(page, 'Wall start');
	const from = await marker();
	const box = await page.locator('canvas').first().boundingBox();
	assert(box);
	const x = box.x + 282,
		y = box.y + box.height * 0.54;
	assert(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'CANVAS', [x, y]));
	await page.evaluate(installPanObserver);
	await page.mouse.move(x, y);
	await page.mouse.down();
	try {
		for (let i = 1; i <= 8; i++) await page.mouse.move(x + i * 8, y);
	} finally {
		await page.mouse.up();
	}
	await page.waitForTimeout(350);
	const to = await marker();
	const events = await page.evaluate(() => (window as any).__spotPan);
	const { renderFrames } = await readLedger(page);
	const frames = renderFrames.filter(
		(f) =>
			f.surface === 'stage' &&
			f.start >= events[0]?.received &&
			f.start <= events.at(-1)?.presented + 50,
	);
	return { from, to, events, frames };
}

const profiling = process.env.PROFILE === '1';
const layout = shell();
const out: unknown[] = [];
const browser = await chromium.launch({ channel: 'chrome' });
const rows = (process.env.ROWS ?? 'shell,pair,beds,form,repeat,repeat,form,beds,pair,shell').split(',');
let failures = 0;
try {
	for (const name of rows) {
		const envelope = await fixture(loads[name], layout);
		const canonicalJson = serializeProjectEnvelope(envelope);
		const session = await newMeasuredSession(browser, {
			viewport: { width: 1280, height: 800 },
			deviceScaleFactor: 1,
			network: 'N0',
		});
		const { page } = session;
		const errors = new Set<string>();
		page.on('pageerror', (e) => errors.add(e.message));
		page.on('console', (m) => {
			if (m.type() === 'error') errors.add(m.text().slice(0, 225));
		});
		page.setDefaultTimeout(15000);
		const commits: Array<
			ReturnType<typeof typedLengthTiming> & {
				length: number;
				next: number;
				longTasks: unknown;
				work: unknown;
			}
		> = [];
		const row = {
			name,
			browser: browser.version(),
			load: loadavg(),
			sha256: digest(canonicalJson),
			commits,
		};
		out.push(row);
		try {
			await page.goto('http://127.0.0.1:4626/project/' + envelope.id + '/spatial?create=1');
			await chooseCreateStarter(page, 'Begin empty');
			await setStageReading(page, 'Plan');
			await openSourceJson(
				page,
				{
					size: name,
					projectId: envelope.id,
					envelope,
					canonicalJson,
					facts: {
						walls: layout.walls.length,
						rooms: layout.rooms.length,
						openings: layout.openings.length,
					},
				},
				30000,
			);
			await setStageReading(page, 'Plan');
			await fitStage(page);
			await waitForStageSettled(page, 20000);
			const read = await readLedger(page);
			const version = read.records.find((m) => m.name === 'build:identity')?.detail?.version;
			assert.equal(version, head);
			const renderer = await page.evaluate(() => {
				const { renderer: r } = (window as any).__BISKIQ_PERF_RENDER_REFS__.stage;
				const info = r.backend.device?.adapterInfo;
				return {
					webgpu: r.backend.isWebGPUBackend,
					vendor: info?.vendor,
					architecture: info?.architecture,
					width: r.domElement.width,
					height: r.domElement.height,
					dpr: devicePixelRatio,
				};
			});
			assert(renderer.webgpu);
			const open = openTiming(read, 0);
			assert(open.presentedMs !== null);
			assert.equal(open.sourceContentId, await computeEnvelopeSourceContentId(envelope));
			const ticks = read.ticks.slice(-16);
			const intervals = ticks.slice(1).map((t, i) => t - ticks[i]);
			Object.assign(row, { intervals });
			const wall = layout.walls[0].id;
			const pick = await clickPick(page, wall);
			Object.assign(row, { version, renderer, open, wall, pick });
			assert(pick.resolved);
			await selectWallById(page, wall);
			const motion = await pan(page);
			Object.assign(row, { motion });
			assert(
				motion.events.length && Math.abs(motion.to.x - motion.from.x - 64) < 1,
				'pan did not move the wall',
			);
			// Pointer misses must be real Stage queries. Keep any coalescing or absent marks visible.
			await page.keyboard.press('Escape');
			const box = await page.locator('canvas').first().boundingBox();
			assert(box);
			const x = box.x + 282,
				y = box.y + box.height * 0.54;
			const misses = [];
			for (let i = 0; i < 4; i++) {
				const n = (await readLedger(page)).records.length;
				await page.mouse.click(x, y + i);
				await page.waitForTimeout(150);
				const marks = (await readLedger(page)).records.slice(n).filter((m) => m.name === 'stage:pick');
				assert.equal(marks.length, 1);
				assert.equal(marks[0].detail?.outcome, 'none');
				misses.push(marks.map((m) => m.detail));
			}
			Object.assign(row, { misses });
			const field = page.locator('label.field', { hasText: 'Length' }).locator('input').first();
			for (let i = 0; i < 3; i++) {
				await selectWallById(page, wall);
				const length = Number(await field.inputValue());
				const next = Number((length + 0.05).toFixed(3));
				const before = await acceptedResultCount(page);
				const previous = await workSnapshot(page);
				if (profiling) await begin(session.cdp);
				const start = await page.evaluate(() => performance.now());
				await commitPrecisionLength(page, next);
				await page.waitForFunction(
					(n) =>
						(window as any).__BISKIQ_PERF_RECORDS__.filter(
							(m: { name: string }) => m.name === 'accepted-result',
						).length > n,
					before,
					{ timeout: 4000 },
				);
				await page.waitForTimeout(500);
				const samples = profiling ? await finish(session.cdp) : undefined;
				const ledger = await readLedger(page);
				const timing = typedLengthTiming(ledger, start, wall);
				const current = await workSnapshot(page);
				assert(current && previous);
				const delta = Object.entries(current.counts).flatMap(([k, n]) => {
					const diff = n - (previous.counts[k] ?? 0);
					return diff ? [[k, diff]] : [];
				});
				const spans = Object.entries(current.spans).flatMap(([k, v]) => {
					const ms = v.totalMs - (previous.spans[k]?.totalMs ?? 0);
					return ms ? [[k, ms]] : [];
				});
				const work = { counts: Object.fromEntries(delta), spans: Object.fromEntries(spans) };
				commits.push({
					length,
					next,
					...timing,
					work,
					...(samples ? { samples } : {}),
					longTasks: ledger.longTasks.filter((t) => t.start >= start),
				});
				assert(
					timing.presentedMs !== null &&
						timing.sourceContentId !== open.sourceContentId &&
						timing.operationId,
				);
				assert.equal(Number(await field.inputValue()), next);
			}
			console.log(
				name,
				renderer,
				commits.map((c) => c.presentedMs),
			);
		} catch (e) {
			failures++;
			console.error(
				name,
				e,
				(await page.locator('body').innerText()).slice(-1100),
				(await readLedger(page)).records.slice(-5),
			);
			Object.assign(row, { tail: (await readLedger(page)).records.slice(-5) });
			Object.assign(row, { failure: String(e) });
		} finally {
			Object.assign(row, { errors: [...errors] });
			await session.close();
			report(process.env.OUT ?? (profiling ? '/tmp/house-profile.json' : '/tmp/house-stage.json'), out);
		}
	}
} finally {
	await browser.close();
}
assert.equal(failures, 0);
