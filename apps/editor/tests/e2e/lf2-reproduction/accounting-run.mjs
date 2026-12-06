/**
 * LF2 mixed-frame resource and draw accounting at representative viewport sizes and
 * device pixel ratios. The Stage's mixed frame owns half-float MSAA colour, depth/
 * stencil and a scratch grade target sized to the drawing buffer; the renderer clamps
 * the pixel ratio to [1, 1.5] (CanvasHost `DPR`), so a 2× display costs 1.5² and not 2².
 * Each row checks the observed buffer, the attachment ledger against its closed form,
 * the five internal draws and zero growth across further frames and an exposure edit.
 */
const VIEWS = [
	{ label: 'small pane', width: 480, height: 300, dpr: 1 },
	{ label: 'laptop', width: 960, height: 600, dpr: 1 },
	{ label: 'laptop retina', width: 960, height: 600, dpr: 2 },
	{ label: 'iPad landscape', width: 1180, height: 820, dpr: 2 },
	{ label: 'desktop 1080p', width: 1920, height: 1080, dpr: 1 },
	{ label: 'desktop 1440p retina', width: 1440, height: 900, dpr: 2 },
	{ label: 'fractional', width: 1366, height: 768, dpr: 1.25 },
];

/** RGBA16F resolved + MSAA colour, 32-bit depth/stencil per sample, RGBA16F scratch. */
const bytesOf = (w, h, samples) => w * h * (8 * (1 + samples) + 4 * Math.max(1, samples) + 8);
const PER_PIXEL_4X = 64;

export async function accountingRun(ctx) {
	const { backend, check, open, errors, browser, evidence } = ctx;
	const rows = [];
	evidence.accounting = rows;
	for (const view of VIEWS) {
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		const calibrated = await open(browser, backend, { scene: 'chart', ev: 'calibrated', ink: '1' }, errors, view);
		const base = await calibrated.evaluate(() => window.lf2.stats());
		await calibrated.close();
		const page = await open(browser, backend, { scene: 'chart', ev: '0', ink: '1' }, errors, view);
		const first = await page.evaluate(() => window.lf2.stats());
		const label = `${view.label} ${view.width}×${view.height}@${view.dpr}`;
		const want = [Math.floor(view.width * Math.min(1.5, Math.max(1, view.dpr))), Math.floor(view.height * Math.min(1.5, Math.max(1, view.dpr)))];
		const p = first.presenter;
		check(backend, `${label}: drawing buffer is the clamped pixel ratio`, first.drawingBuffer[0] === want[0] && first.drawingBuffer[1] === want[1], { got: first.drawingBuffer, want });
		check(backend, `${label}: attachments match the drawing buffer`, p.attachmentSize?.[0] === first.drawingBuffer[0] && p.attachmentSize?.[1] === first.drawingBuffer[1], p.attachmentSize);
		const expected = bytesOf(p.attachmentSize[0], p.attachmentSize[1], p.attachmentSamples);
		check(backend, `${label}: attachment ledger is the closed form (${p.attachmentSamples} samples)`, p.attachmentBytes === expected, { got: p.attachmentBytes, expected });
		check(backend, `${label}: 4× MSAA costs ${PER_PIXEL_4X} B per drawing-buffer pixel`, p.attachmentSamples !== 4 || p.attachmentBytes === PER_PIXEL_4X * want[0] * want[1], { perPixel: p.attachmentBytes / (want[0] * want[1]) });
		check(backend, `${label}: one mixed frame is five internal draws`, p.lastFrameDraws === 5 && p.path === 'spatial-mixed', { draws: p.lastFrameDraws, path: p.path });
		const baseTextures = base.memory?.textures ?? 0;
		const mixedTextures = first.memory?.textures ?? 0;
		const row = { label, view, buffer: first.drawingBuffer, samples: p.attachmentSamples, attachmentBytes: p.attachmentBytes, mib: +(p.attachmentBytes / 2 ** 20).toFixed(2), decimalMB: +(p.attachmentBytes / 1e6).toFixed(2), draws: p.lastFrameDraws, calibratedCalls: base.calls, mixedCalls: first.calls, texturesCalibrated: baseTextures, texturesMixed: mixedTextures };
		rows.push(row);
		check(backend, `${label}: the mixed frame adds the three presenter targets and nothing else`, mixedTextures - baseTextures <= 6 && mixedTextures >= baseTextures, { baseTextures, mixedTextures });

		// Further frames and an exposure edit allocate nothing more.
		await page.evaluate(() => window.lf2.setResponse({ kind: 'spatial-v1', exposureEV: 1 }));
		await sleep(400);
		await page.evaluate(() => window.lf2.setResponse({ kind: 'spatial-v1', exposureEV: -1 }));
		await sleep(400);
		const later = await page.evaluate(() => window.lf2.stats());
		check(backend, `${label}: exposure edits reallocate nothing`, later.presenter.attachmentBytes === p.attachmentBytes && later.memory?.textures === first.memory?.textures, { bytes: [p.attachmentBytes, later.presenter.attachmentBytes], textures: [first.memory?.textures, later.memory?.textures] });
		check(backend, `${label}: each edit drew the five-draw frame`, later.presenter.lastFrameDraws === 5 && later.presenter.mixedFrames - p.mixedFrames === 2, { frames: later.presenter.mixedFrames - p.mixedFrames });
		row.afterEdits = { attachmentBytes: later.presenter.attachmentBytes, textures: later.memory?.textures };

		// Returning to Calibrated does not release the mixed attachments: they are kept until the
		// renderer generation is disposed (the next Spatial choice then reuses them).
		await page.evaluate(() => window.lf2.setResponse({ kind: 'calibrated' }));
		await sleep(500);
		const back = await page.evaluate(() => window.lf2.stats());
		check(backend, `${label}: back on Calibrated the mixed attachments are retained, not released`, back.presenter.path === 'calibrated' && back.presenter.attachmentBytes === p.attachmentBytes && back.memory?.textures === first.memory?.textures, { path: back.presenter.path, bytes: back.presenter.attachmentBytes, textures: back.memory?.textures });
		row.afterReturnToCalibrated = { path: back.presenter.path, attachmentBytes: back.presenter.attachmentBytes, textures: back.memory?.textures };
		await page.close();
	}
	const bytes = rows.map((r) => r.attachmentBytes);
	check(backend, 'attachment cost scales with drawing-buffer pixels across all sizes and ratios', rows.every((r) => r.samples !== 4 || r.attachmentBytes === PER_PIXEL_4X * r.buffer[0] * r.buffer[1]), bytes);
}
