/**
 * LF2 lit qualification: real Lambert surfaces under a white π directional light and
 * real P9 Artwork bodies, measured on the Stage (mixed), the Stage without ink, the
 * detached Preview and the world snapshot, at one fixed camera. Thresholds are the
 * plan's and are not relaxed here: Spatial neutral-chart mid-tone mean and worst
 * ΔE00 ≤ 2, no patch clipped in more than 1% of pixels, a monotone neutral ramp,
 * and Stage / snapshot / Preview interior ΔE00 ≤ 2.
 */
import { calibrated8, deltaE00, spatial8, srgbDecode } from './reference.mjs';

const lin = (rgb) => rgb.map((v) => srgbDecode(v / 255));
const MID = (id) => id !== 'near-black' && id !== 'near-white';
const BRIGHT = [235, 235, 235];
const DARK = [24, 24, 28];
const HALF_ALPHA = 128 / 255;

/** Over-blend in linear light: what a transparent Lambert image over an opaque backing resolves to. */
const over = (src, alpha, backing) => lin(src).map((c, i) => alpha * c + (1 - alpha) * lin(backing)[i]);

export async function litRun(ctx) {
	const { backend, check, open, frame, mean, px, errors, browser, evidence } = ctx;
	const record = {};
	evidence.lit = record;

	const read = async (params, label) => {
		const wood = process.env.LF2_WITH_WOOD === '1' ? { wood: '1' } : {};
		const page = await open(browser, backend, { scene: 'lit', ...params, ...wood }, errors);
		const f = await frame(page, `${backend}-lit-${label}`);
		const regions = await page.evaluate(() => window.lf2Lit);
		return { page, f, regions };
	};

	const interiors = (regions) => [
		...regions.patches.map((p) => ({ name: p.id, rect: p.rect, srgb: p.srgb })),
		...regions.print.map((p, i) => ({ name: `print-${i}`, rect: p.rect, srgb: p.srgb })),
		{ name: 'frame-face', rect: regions.frameFace },
		{ name: 'mat-border', rect: regions.matBorder },
		{ name: 'cut-bright-red', rect: regions.cutBright.redInterior, srgb: [178, 42, 38] },
		{ name: 'cut-bright-blue', rect: regions.cutBright.blueInterior, srgb: [40, 72, 158] },
		{ name: 'cut-bright-backing', rect: regions.cutBright.backing, srgb: BRIGHT },
		{ name: 'cut-dark-red', rect: regions.cutDark.redInterior, srgb: [178, 42, 38] },
		{ name: 'cut-dark-blue', rect: regions.cutDark.blueInterior, srgb: [40, 72, 158] },
		{ name: 'cut-dark-backing', rect: regions.cutDark.backing, srgb: DARK },
		{ name: 'half-bright', rect: regions.halfBright.interior, linear: over([40, 72, 158], HALF_ALPHA, BRIGHT) },
		{ name: 'half-bright-backing', rect: regions.halfBright.backing, srgb: BRIGHT },
		{ name: 'half-dark', rect: regions.halfDark.interior, linear: over([40, 72, 158], HALF_ALPHA, DARK) },
		{ name: 'half-dark-backing', rect: regions.halfDark.backing, srgb: DARK },
	];
	const expectedLinear = (i) => i.linear ?? (i.srgb ? lin(i.srgb) : null);

	/** Per-pixel ΔE00 of a Spatial frame against the scalar reference of the Calibrated frame's own linear pixels. */
	const perPixel = (spatial, calibrated, rect) => {
		let max = 0;
		let sum = 0;
		let n = 0;
		let distinct = new Set();
		for (let y = rect.y; y < rect.y + rect.h; y += 1) {
			for (let x = rect.x; x < rect.x + rect.w; x += 1) {
				const c = px(calibrated, x, y);
				const s = px(spatial, x, y);
				const d = deltaE00(s.slice(0, 3), spatial8(lin(c.slice(0, 3)), 0));
				max = Math.max(max, d);
				sum += d;
				n += 1;
				distinct.add(`${s[0]},${s[1]},${s[2]}`);
			}
		}
		return { max: +max.toFixed(3), mean: +(sum / n).toFixed(4), distinctColours: distinct.size };
	};

	// Calibrated Gate A: the accepted baseline must be preserved.
	const calibrated = await read({ ev: 'calibrated', ink: '1' }, 'calibrated');
	if (process.env.LF2_WITH_WOOD === '1') {
		// Positive control: the C1 coexistence panel is actually rendered and lit.
		const rect = calibrated.regions.wood;
		const m = rect === null ? null : mean(calibrated.f, rect);
		record.wood = m;
		check(backend, 'lit calibrated: C1 solid-wood coexistence panel rendered', m !== null && m.rgb.some((c) => c > 20), m);
	}
	{
		const dE = calibrated.regions.patches.map((p) => deltaE00(mean(calibrated.f, p.rect).rgb, p.srgb));
		check(backend, `lit calibrated: Gate A 18-patch chart preserved (mean ${(dE.reduce((a, b) => a + b, 0) / dE.length).toFixed(3)}, worst ${Math.max(...dE).toFixed(3)})`, Math.max(...dE) <= 2, dE.map((d) => +d.toFixed(3)));
		const blends = interiors(calibrated.regions).filter((i) => expectedLinear(i) !== null && (i.linear || i.name.startsWith('print') || i.name.startsWith('cut') || i.name.startsWith('half')));
		const bad = blends.map((i) => ({ name: i.name, dE: deltaE00(mean(calibrated.f, i.rect).rgb, calibrated8(expectedLinear(i))) })).filter((r) => r.dE > 2);
		check(backend, 'lit calibrated: Artwork pigments, print, cuts and half-alpha equal the closed-form expectation', bad.length === 0, bad);
	}
	await calibrated.page.close();

	// Spatial on the Stage (mixed path, editor ink bound).
	const stage = await read({ ev: '0', ink: '1' }, 'stage');
	const stats = await stage.page.evaluate(() => window.lf2.stats());
	check(backend, 'lit stage took the mixed path', stats.presenter?.path === 'spatial-mixed', stats.presenter?.path);
	const patchMeans = stage.regions.patches.map((p) => ({ id: p.id, srgb: p.srgb, ...mean(stage.f, p.rect) }));
	const dE = patchMeans.map((p) => deltaE00(p.rgb, p.srgb));
	const midDE = patchMeans.map((p, i) => ({ id: p.id, dE: dE[i] })).filter((p) => MID(p.id)).map((p) => p.dE);
	const midMean = midDE.reduce((a, b) => a + b, 0) / midDE.length;
	record.neutralChart = { midMean: +midMean.toFixed(4), midWorst: +Math.max(...midDE).toFixed(4), worstAll: +Math.max(...dE).toFixed(4), clipped: patchMeans.map((p) => p.clipped) };
	check(backend, `lit spatial: mid-tone mean ΔE00 ≤ 2 (${midMean.toFixed(3)})`, midMean <= 2);
	check(backend, `lit spatial: worst mid-tone patch ΔE00 ≤ 2 (${Math.max(...midDE).toFixed(3)}; all 18: ${Math.max(...dE).toFixed(3)})`, Math.max(...midDE) <= 2 && Math.max(...dE) <= 2, dE.map((d) => +d.toFixed(3)));
	check(backend, 'lit spatial: no patch clipped in more than 1% of pixels', patchMeans.every((p) => p.clipped <= 0.01), patchMeans.map((p) => +p.clipped.toFixed(4)));
	const neutral = patchMeans.filter((p) => p.srgb[0] === p.srgb[1] && p.srgb[1] === p.srgb[2]).sort((a, b) => a.srgb[0] - b.srgb[0]);
	check(backend, 'lit spatial: neutral ramp is monotone', neutral.every((p, i) => i === 0 || p.rgb[0] >= neutral[i - 1].rgb[0]), neutral.map((p) => p.rgb[0]));

	// Artwork pigments, near-white print, cuts and half-alpha against the scalar reference.
	const art = interiors(stage.regions).filter((i) => expectedLinear(i) !== null && !patchMeans.some((p) => p.id === i.name));
	const artDE = art.map((i) => ({ name: i.name, dE: +deltaE00(mean(stage.f, i.rect).rgb, spatial8(expectedLinear(i), 0)).toFixed(3) }));
	record.artwork = artDE;
	check(backend, `lit spatial: Artwork pigments, near-white print, cuts and half-alpha within ΔE00 2 of the scalar reference (worst ${Math.max(...artDE.map((a) => a.dE))})`, artDE.every((a) => a.dE <= 2), artDE.filter((a) => a.dE > 2));
	const nearWhite = stage.regions.print[7];
	check(backend, 'lit spatial: the near-white print block is shouldered, not clipped', mean(stage.f, nearWhite.rect).clipped === 0, mean(stage.f, nearWhite.rect));

	// Edges: per-pixel against the Calibrated frame's own linear pixels.
	const calFrame = await read({ ev: 'calibrated', ink: '1' }, 'calibrated-edges');
	await calFrame.page.close();
	const edges = {
		'cut-bright': stage.regions.cutBright.edge,
		'cut-dark': stage.regions.cutDark.edge,
		'half-bright': stage.regions.halfBright.interior,
		'half-dark': stage.regions.halfDark.interior,
		...Object.fromEntries(stage.regions.artworks.map((a) => [`artwork:${a.name}`, a.rect])),
	};
	record.edges = {};
	for (const [name, rect] of Object.entries(edges)) {
		const r = perPixel(stage.f, calFrame.f, rect);
		record.edges[name] = r;
		check(backend, `lit spatial: ${name} per-pixel ΔE00 ≤ 2 against the Calibrated pixels (max ${r.max}, ${r.distinctColours} colours)`, r.max <= 2);
	}
	check(backend, 'lit spatial: the alpha-cut edges actually contain a transition', record.edges['cut-bright'].distinctColours >= 3 && record.edges['cut-dark'].distinctColours >= 3, [record.edges['cut-bright'].distinctColours, record.edges['cut-dark'].distinctColours]);
	await stage.page.close();

	// Stage without ink, and the detached Preview, at the same camera.
	const plain = await read({ ev: '0', ink: '0' }, 'plain');
	const plainStats = await plain.page.evaluate(() => window.lf2.stats());
	check(backend, 'lit plain stage took the built-in output path', plainStats.presenter?.path === 'spatial-plain', plainStats.presenter?.path);
	await plain.page.close();
	const preview = await read({ ev: '0', ink: '0', surface: 'preview' }, 'preview');
	await preview.page.close();

	// World snapshot of the same content at the same camera, through the real function.
	const snapPage = await open(browser, backend, { scene: 'lit', ev: '0', ink: '1' }, errors);
	const snap = await snapPage.evaluate(() => window.lf2.snapshot(0));
	await snapPage.close();
	check(backend, 'lit snapshot rendered and is display-encoded', snap !== null && snap.encoding === 'srgb8', snap?.encoding);
	const scale = snap.width / 960;
	const snapMean = (r) => {
		const sum = [0, 0, 0];
		let n = 0;
		for (let y = Math.round(r.y * scale); y < Math.round((r.y + r.h) * scale); y += 1) {
			for (let x = Math.round(r.x * scale); x < Math.round((r.x + r.w) * scale); x += 1) {
				const i = (y * snap.width + x) * 4;
				for (let c = 0; c < 3; c += 1) sum[c] += snap.pixels[i + c];
				n += 1;
			}
		}
		return sum.map((v) => Math.round(v / n));
	};

	const names = interiors(stage.regions);
	const pairs = [['stage vs plain', (r) => mean(stage.f, r).rgb, (r) => mean(plain.f, r).rgb], ['stage vs preview', (r) => mean(stage.f, r).rgb, (r) => mean(preview.f, r).rgb], ['stage vs snapshot', (r) => mean(stage.f, r).rgb, snapMean]];
	record.surfaces = {};
	for (const [label, a, b] of pairs) {
		const rows = names.map((i) => ({ name: i.name, dE: +deltaE00(a(i.rect), b(i.rect)).toFixed(3) }));
		const worst = Math.max(...rows.map((r) => r.dE));
		record.surfaces[label] = { worst, over: rows.filter((r) => r.dE > 2) };
		check(backend, `lit ${label}: ${rows.length} interior regions (patches, print, frame, mat, cuts, half-alpha) ΔE00 ≤ 2 (worst ${worst})`, worst <= 2, rows.filter((r) => r.dE > 2));
	}
}
