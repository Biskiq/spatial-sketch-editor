// One isolated TT or TTTT word. The real interface law, synthetic parallel geometry.
// Compare conditioning on position and on the transmission branches separately.
import {
	sampleDielectric,
	sampleVisibleNormal,
	isSmoothDielectric,
	fresnelDielectricSided,
} from '../../../../packages/project-model/src/materials/dielectric';
import { ggxAlpha } from '../../../../packages/project-model/src/materials/craft-microfacet';
import { strict as assert } from 'node:assert';
type Dir = [number, number, number];
const pitch = 1 / 16,
	half = 0.19;
const arms = [
	['point', 131072],
	['inside', 2048],
	['split', 128],
	['split', 2048],
	['split', 8192],
] as const;
function run(glass: boolean, changed: boolean, method: string, n: number, seed: number) {
	let count = 0;
	function draw() {
		let v = (seed += 0x6d2b79f5) | 0;
		v = Math.imul(v ^ (v >>> 15), v | 1);
		v ^= v + Math.imul(v ^ (v >>> 7), v | 61);
		return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
	}
	const index = 1.49 + 0.008 / 0.55 ** 2;
	const interfaces = [1.5, 1 / 1.5, ...(glass ? [index, 1 / index] : [])].map((eta, i) => ({
		eta,
		roughness: i < 2 ? 0.04 : changed ? 0.05 : 0.03,
	}));
	const grid = new Float64Array(64);
	launch: for (let k = 0; k < n; k++) {
		const c = 1 - draw() * (1 - Math.cos(0.00465)),
			a = draw() * 2 * Math.PI,
			s = Math.sqrt(1 - c * c);
		let v: Dir = [s * Math.cos(a), s * Math.sin(a), c];
		let power = c / n,
			x = 0,
			y = 0,
			lo = -half,
			hi = half,
			bottom = -half,
			top = half;
		for (const [i, f] of interfaces.entries()) {
			const u = draw(),
				w = draw(),
				choice = draw();
			if (method === 'split') {
				const m = isSmoothDielectric(f)
					? [0, 0, 1]
					: sampleVisibleNormal(v, ggxAlpha(f.roughness, 0), u, w);
				power *= 1 - fresnelDielectricSided(v[0] * m[0] + v[1] * m[1] + v[2] * m[2], f.eta);
			}
			const h = sampleDielectric(f, v, method === 'split' ? 1 : choice, u, w, 'importance');
			if (!h || h.event !== 'transmission') continue launch;
			power *= (h.f * Math.abs(h.wi[2])) / h.pdf;
			v = [-h.wi[0], -h.wi[1], -h.wi[2]];
			const travel = (i === 0 ? 0 : i === 1 ? (glass ? 1 : 1.5) : i === 2 ? 0.22 : 0.28) / v[2];
			x -= travel * v[0];
			y -= travel * v[1];
			if (i === 2) power *= Math.exp(-0.32 * travel);
			if (glass && (i === 1 || i === 2)) {
				lo = Math.max(lo, -0.16 - x);
				hi = Math.min(hi, 0.16 - x);
				bottom = Math.max(bottom, -0.16 - y);
				top = Math.min(top, 0.16 - y);
			}
		}
		const px = half * (2 * draw() - 1),
			py = half * (2 * draw() - 1);
		if (method === 'point') {
			if (px < lo || px >= hi || py < bottom || py >= top) continue;
			const i = Math.floor((px + x) / pitch + 4),
				j = Math.floor((py + y) / pitch + 4);
			if (i >= 0 && j >= 0 && i < 8 && j < 8) grid[8 * j + i] += power;
		} else {
			let area = 0;
			for (let j = 0; j < 8; j++) {
				const dy = Math.min(top, (j - 3) * pitch - y) - Math.max(bottom, (j - 4) * pitch - y);
				if (dy <= 0) continue;
				for (let i = 0; i < 8; i++) {
					const dx = Math.min(hi, (i - 3) * pitch - x) - Math.max(lo, (i - 4) * pitch - x);
					if (dx <= 0) continue;
					count++;
					area += dx * dy;
					grid[8 * j + i] += (power * dx * dy) / (4 * half ** 2);
				}
			}
			const width = Math.max(0, Math.min(hi, 0.25 - x) - Math.max(lo, -0.25 - x));
			const height = Math.max(0, Math.min(top, 0.25 - y) - Math.max(bottom, -0.25 - y));
			assert(Math.abs(area - width * height) < 1e-12);
		}
	}
	return { grid, count };
}
for (const variant of ['pane', 'block', 'rough']) {
	const data = arms.map(() => [] as { grid: Float64Array; count: number; ms: number }[]);
	for (let k = -1; k < 32; k++)
		for (const i of k % 2 ? [4, 3, 2, 1, 0] : [0, 1, 2, 3, 4]) {
			const [m, n] = arms[i];
			const start = performance.now();
			const { grid, count } = run(
				variant !== 'pane',
				variant === 'rough',
				m,
				n,
				31001 + 1987 * k + 175901 * i,
			);
			const ms = performance.now() - start;
			if (k >= 0) data[i].push({ grid, count, ms });
		}
	const mean = (x: number[]) => x.reduce((a, b) => a + b) / x.length;
	const sd = (x: number[]) =>
		Math.sqrt((mean(x.map((z) => (z - mean(x)) ** 2)) * x.length) / (x.length - 1));
	for (const [i, rows] of data.entries()) {
		const [method, n] = arms[i];
		const cells = Array.from({ length: 64 }, (_, c) => rows.map((r) => r.grid[c]));
		const norm = (x: number[]) => Math.hypot(...x);
		const f = rows.map((r) => r.grid.reduce((a, b) => a + b));
		const center = cells[36];
		console.log(
			variant,
			method,
			n,
			...[
				rows.map((r) => r.ms).sort((a, b) => a - b)[15],
				mean(rows.map((r) => r.count)) / n,
				mean(f),
				sd(f) / mean(f),
				mean(center),
				sd(center) / mean(center),
				norm(cells.map(sd)) / norm(cells.map(mean)),
			].map((v) => v.toPrecision(6)),
		);
	}
}
