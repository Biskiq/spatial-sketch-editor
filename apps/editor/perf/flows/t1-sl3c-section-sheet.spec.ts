/**
 * A-S1 — the rendered proof of the Section sheet's world-depth Paper ink.
 *
 * Run it without a product preview (the page is blank; the fixture is injected):
 *
 *   cd apps/editor
 *   npx vite build --config perf/fixture.vite.config.ts
 *   PERF_BASE_URL=http://127.0.0.1:4173 npx playwright test \
 *     --config perf/playwright.config.ts --project=chromium \
 *     perf/flows/t1-sl3c-section-sheet.spec.ts
 *
 * It asserts the three properties the plan's step 1 names, from real pixels:
 * ink over vellum, the slab behind the sheet fully occluded by the vellum, and
 * a nearer body outside the crop still in front of it.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const bundle = fileURLToPath(new URL('../fixtures/dist/section-sheet-fixture.js', import.meta.url));

const rgb = (pixel: readonly number[]): readonly [number, number, number] => [
	pixel[0] ?? 0,
	pixel[1] ?? 0,
	pixel[2] ?? 0,
];

const distance = (
	a: readonly [number, number, number],
	b: readonly [number, number, number],
): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('A-S1: ink over vellum, vellum hides the slab, a nearer body stays in front', async ({
	page,
}) => {
	test.skip(!existsSync(bundle), 'build the fixture first: npx vite build --config perf/fixture.vite.config.ts');
	await page.goto('about:blank');
	await page.addScriptTag({ path: bundle });
	const result = await page.evaluate(async () => window.SectionSheetFixture.capture());

	expect(result.size).toEqual({ width: 800, height: 600 });

	const ink = rgb(result.inkNeighborhood);
	const vellum = rgb(result.pixels.vellum);
	const behind = rgb(result.pixels.behind);
	const nearer = rgb(result.pixels.nearer);
	const vellumInk: readonly [number, number, number] = [229, 232, 225];
	const behindInk: readonly [number, number, number] = [255, 45, 45];
	const nearerInk: readonly [number, number, number] = [28, 84, 255];

	// The vellum is the sheet's own opaque surface.
	expect(distance(vellum, vellumInk)).toBeLessThan(12);
	// Ink is drawn over it: a one-CSS-pixel line, read in a small neighbourhood,
	// is dark and is not the vellum's colour.
	expect(ink[0] + ink[1] + ink[2]).toBeLessThan(520);
	expect(distance(ink, vellum)).toBeGreaterThan(90);
	// The red slab is behind the vellum: its projected centre reads vellum, not red.
	expect(distance(behind, behindInk)).toBeGreaterThan(120);
	expect(distance(behind, vellum)).toBeLessThan(20);
	// The blue body is nearer than the sheet: it still occludes it.
	expect(distance(nearer, nearerInk)).toBeLessThan(20);
});
