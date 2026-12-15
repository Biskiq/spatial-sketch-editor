import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * X1 · GPU qualification: physical, illustrated and painterly plates of the
 * same World on a real renderer, on both backends, plus motion, keyed edits,
 * footprint integrity, Artwork protection and cold-reopen determinism.
 *
 * A server must already be running:
 *   npx vite --port 5356 --strictPort
 * then:
 *   node tests/e2e/x1-qualification/run.mjs tests/e2e/x1-qualification/evidence
 */
const port = process.env.X1_PORT ?? '5355';
const output = process.argv[2];
if (!output) throw new Error('Provide a directory for the qualification evidence');
await mkdir(output, { recursive: true });
const url = (query) => `http://localhost:${port}/tests/e2e/x1-qualification/index.html${query}`;

const STEPS = [0, 1, 2, 3, 4];
// A normal-speed orbit-and-zoom path: 5°–8° and 0.4 m per frame at 60 Hz.
const MOTION = [
	{ orbit: 0, zoom: 4.2 },
	{ orbit: 0.6, zoom: 3.9 },
	{ orbit: 1.2, zoom: 3.6 },
	{ orbit: 1.8, zoom: 3.3 },
	{ orbit: 2.4, zoom: 3.0 },
	{ orbit: 3.0, zoom: 2.7 },
];
const failures = [];
const reports = {};
const browser = await chromium.launch({
	headless: true,
	args: ['--enable-unsafe-webgpu', '--enable-features=Metal', '--use-angle=metal'],
});
try {
	for (const backend of (process.env.X1_BACKENDS ?? 'webgpu,webgl2').split(',')) {
		const page = await browser.newPage({ viewport: { width: 1200, height: 760 }, deviceScaleFactor: 1 });
		const errors = [];
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text());
		});
		page.on('pageerror', (error) => errors.push(String(error)));
		if (backend === 'webgl2') await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
		const expect = (ok, message) => {
			if (!ok) failures.push(`${backend}: ${message}`);
		};
		const opened = async () => {
			await page.goto(url(backend === 'webgl2' ? '?forceWebgl=1' : ''));
			await page.waitForFunction(() => window.x1?.ready(), null, { timeout: 90_000 });
			expect((await page.evaluate(() => window.x1.backend())) === backend, 'the requested backend is live');
		};
		await opened();

		const shot = (name) => page.screenshot({ path: join(output, `${backend}-${name}.png`) });
		const stats = () => page.evaluate(() => window.x1.stats());
		const layouts = await page.evaluate(() => window.x1.layoutStats());
		expect(layouts.every((entry) => entry.marks > 0), 'both recipes lay marks');

		await page.evaluate(() => window.x1.set('physical'));
		await page.evaluate(() => window.x1.orbit(2));
		await shot('physical');
		const physical = await stats();
		expect(physical.marks === 0 && physical.segments === 0, 'the physical plate draws no style overlay');
		const physicalFrame = await page.evaluate(() => window.x1.artworkRegion());

		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const illustrated = await stats();
		await shot('illustrated');
		expect(illustrated.marks > 0, 'the illustrated plate draws marks');
		expect(illustrated.segments > 0, 'the illustrated plate draws keyed ink');
		const illustratedLayout = layouts.find((entry) => entry.kind === 'illustrated');
		expect(illustrated.marks === illustratedLayout.marks, 'the drawn mark count is the qualified layout');
		const footprint = await page.evaluate(() => window.x1.footprint());
		expect(footprint.leakPixels === 0, `no styled pixel falls outside a visible surface (${footprint.leakPixels})`);
		expect(footprint.physicalHash === footprint.resetHash, 'the physical frame is restored exactly after a style');
		expect(footprint.resetDeltaPixels === 0, 'removing the style returns every physical pixel');
		expect(footprint.artworkPhysical === footprint.artworkStyled, 'Artwork pixels survive the style');
		expect(footprint.artworkPhysical > 0, 'the Artwork proxy is visible in the qualified view');
		expect(footprint.maskWidth === 1200 && footprint.maskHeight === 760, 'the qualified frame has fixed dimensions');
		expect(footprint.sceneWidthMeters === 8000 && footprint.sceneHeightMeters === 3200, 'the room is architectural scale');
		const artworkPhysical = footprint.artworkPhysical;

		for (const step of STEPS) {
			await page.evaluate((value) => window.x1.orbit(value), step);
			await shot(`illustrated-orbit-${step}`);
		}

		await page.evaluate(() => window.x1.zoom(5.4));
		const far = await stats();
		await shot('illustrated-zoom-far');
		await page.evaluate(() => window.x1.zoom(2.3));
		const near = await stats();
		await shot('illustrated-zoom-near');
		expect(far.marks === illustrated.marks && near.marks === illustrated.marks, 'zoom uses a camera-only LOD path');
		expect((await page.evaluate(() => window.x1.footprint())).leakPixels === 0, 'zoomed footprints stay inside the surface');

		for (const [index, pose] of MOTION.entries()) {
			await page.evaluate((value) => {
				window.x1.zoom(value.zoom);
				window.x1.orbit(value.orbit);
			}, pose);
			await shot(`illustrated-motion-${index}`);
		}

		await page.evaluate(() => window.x1.set('painterly'));
		await page.evaluate(() => window.x1.orbit(2));
		const painterly = await stats();
		await shot('painterly');
		expect(painterly.marks > 0 && painterly.marks !== illustrated.marks, 'the painterly plate is a distinct layout');
		for (const step of STEPS) {
			await page.evaluate((value) => window.x1.orbit(value), step);
			await shot(`painterly-orbit-${step}`);
		}

		// Imported triangle islands: stable pin identity across a rigid move and
		// fresh marks after a re-exported or replaced pin.
		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const importBefore = await page.evaluate(() => window.x1.importMarks());
		expect(importBefore.count > 0, 'approved imported model islands draw marks');
		await page.evaluate(() => window.x1.moveImport(0.8));
		const importMoved = await page.evaluate(() => window.x1.importMarks());
		await shot('illustrated-import-moved');
		expect(
			JSON.stringify(importMoved.ids) === JSON.stringify(importBefore.ids),
			'rigid move preserves imported island mark identity',
		);
		expect(
			Math.abs(importMoved.centroidX - importBefore.centroidX - 0.8) < 1e-6,
			'imported marks translate with the model',
		);
		await page.evaluate(() => window.x1.replaceImport('sha256:x1-imported-replaced'));
		const importReplaced = await page.evaluate(() => window.x1.importMarks());
		await shot('illustrated-import-replaced');
		const beforeImportIds = new Set(importBefore.ids);
		expect(importReplaced.count > 0, 'replaced pin draws imported marks');
		expect(
			importReplaced.ids.every((id) => !beforeImportIds.has(id)),
			're-exported pin regenerates imported mark identity',
		);
		await page.evaluate(() => window.x1.moveImport(0));
		await page.evaluate(() => window.x1.replaceImport('sha256:x1-imported-fixture'));

		// Keyed edits through the authoring-shaped harness paths.
		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const beforeEdit = await page.evaluate(() => window.x1.artworkRegion());
		await page.evaluate(() => window.x1.moveOpening(0.35));
		const moved = await stats();
		const opening = await page.evaluate(() => window.x1.opening());
		await shot('opening-moved');
		expect(opening.inside === 0, `no mark vertex enters the moved opening (${opening.inside})`);
		expect(opening.total > 0, 'the opening check sees the mark geometry');
		expect(moved.marks !== illustrated.marks, 'the moved opening rebuilds the qualified layout');

		const beforeRelight = await page.evaluate(() => window.x1.artworkRegion());
		await page.evaluate(() => window.x1.relight());
		const relit = await page.evaluate(() => window.x1.artworkRegion());
		await shot('relit');
		expect(relit.hash !== beforeRelight.hash, 'relighting changes the styled frame');

		const beforeRecolour = await page.evaluate(() => window.x1.artworkRegion());
		await page.evaluate(() => window.x1.recolour());
		const recoloured = await page.evaluate(() => window.x1.artworkRegion());
		await shot('recoloured');
		expect(recoloured.hash !== beforeRecolour.hash, 'native-part recolouring changes the styled frame');
		expect(recoloured.pixels === artworkPhysical, 'Artwork survives edits and relighting');

		// Orthographic zoom and grazing-angle LOD: camera-only changes must keep
		// the qualified layouts and overlay geometry identical, while the fwidth
		// footprint prefilter keeps every styled pixel on its surface.
		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const lodBase = await page.evaluate(() => window.x1.layoutStats());
		await page.evaluate(() => window.x1.ortho(1.8));
		const lodWideLayouts = await page.evaluate(() => window.x1.layoutStats());
		const lodWide = await page.evaluate(() => window.x1.lod());
		await shot('illustrated-ortho-wide');
		await page.evaluate(() => window.x1.ortho(0.42));
		const lodCloseLayouts = await page.evaluate(() => window.x1.layoutStats());
		const lodClose = await page.evaluate(() => window.x1.lod());
		await shot('illustrated-ortho-close');
		await page.evaluate(() => window.x1.grazing(6));
		const lodGrazingLayouts = await page.evaluate(() => window.x1.layoutStats());
		const lodGrazing = await page.evaluate(() => window.x1.lod());
		await shot('illustrated-grazing');
		expect(
			JSON.stringify(lodWideLayouts) === JSON.stringify(lodBase) &&
				JSON.stringify(lodCloseLayouts) === JSON.stringify(lodBase) &&
				JSON.stringify(lodGrazingLayouts) === JSON.stringify(lodBase),
			'orthographic zoom and grazing projection use a camera-only LOD path',
		);
		const lodReports = { wide: lodWide, close: lodClose, grazing: lodGrazing };
		const lodMarkCount = lodBase.find((entry) => entry.kind === 'illustrated').marks;
		for (const [name, report] of Object.entries(lodReports)) {
			expect(report.styledPixels > 0, `${name} LOD plate draws styled pixels`);
			expect(report.leakPixels === 0, `${name} LOD plate leaks no styled pixel off surface (${report.leakPixels})`);
			expect(report.marks === lodMarkCount, `${name} LOD keeps the qualified mark count`);
			expect(report.segments > 0, `${name} LOD keeps keyed ink`);
		}
		await page.evaluate(() => window.x1.perspective());
		await page.evaluate(() => window.x1.orbit(2));

		// Cold reopen: the same World must lay the same marks from scratch.
		await opened();
		const reopenedLayouts = await page.evaluate(() => window.x1.layoutStats());
		expect(
			JSON.stringify(reopenedLayouts) === JSON.stringify(layouts),
			'cold reopen reproduces the qualified layouts exactly',
		);
		await page.evaluate(() => window.x1.set('illustrated'));
		await page.evaluate(() => window.x1.orbit(2));
		const reopened = await page.evaluate(() => window.x1.footprint());
		expect(reopened.styledHash === footprint.styledHash, 'cold reopen reproduces the styled frame');
		expect(reopened.physicalHash === footprint.physicalHash, 'cold reopen reproduces the physical frame');
		await shot('reopened-illustrated');

		const cost = await page.evaluate(() => window.x1.cost());
		expect(Object.values(cost).every((value) => Number.isFinite(value) && value > 0), 'frame cost is measured');
		expect(cost.illustrated < cost.physical * 4, 'the illustrated overlay stays within a bounded frame budget');
		expect(cost.painterly < cost.physical * 4, 'the painterly overlay stays within a bounded frame budget');
		expect(errors.length === 0, `no browser or shader errors: ${errors.slice(0, 3).join(' | ')}`);

		const report = {
			backend,
			plates: { physical, illustrated, painterly, far, near, moved },
			layouts,
			footprint,
			opening,
			imports: {
				marks: importBefore.count,
				movedIdsPreserved: JSON.stringify(importMoved.ids) === JSON.stringify(importBefore.ids),
				movedCentroidDelta: +(importMoved.centroidX - importBefore.centroidX).toFixed(6),
				replacedIdsFresh: importReplaced.ids.every((id) => !beforeImportIds.has(id)),
			},
			lod: lodReports,
			frames: {
				physical: physicalFrame.hash,
				beforeEdit: beforeEdit.hash,
				afterRelight: relit.hash,
				afterRecolour: recoloured.hash,
				reopened: reopened.styledHash,
			},
			cost,
			errors,
			failures: failures.filter((message) => message.startsWith(backend)),
		};
		reports[backend] = report;
		await writeFile(join(output, `${backend}.json`), JSON.stringify(report, null, 2));
		console.log(backend, JSON.stringify({ cost, layouts, footprint, opening, failures: report.failures }));
		await page.close();
	}
} finally {
	await browser.close();
}
assert.deepEqual(failures, []);
