import { describe, expect, it } from 'vitest';
import { Ws6CasterScreenTally } from '$lib/render/g4/ws6-terminal-checks';

type Vec3 = readonly [number, number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const absV = (a: Vec3): Vec3 => [Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])];

type Sheet = { readonly centre: Vec3; readonly normal: Vec3; readonly u: Vec3; readonly v: Vec3 };

/** Exact mirror of WGSL `cellCanCrossSheetCone` in `gpu-photons/wgsl/gather.ts`. */
function cellCanCrossSheetCone(
	cMin: Vec3,
	cMax: Vec3,
	nCell: Vec3,
	s: Sheet,
	d: Vec3,
	cosR: number,
	sinR: number,
): boolean {
	if (dot(d, nCell) <= -sinR) return false;
	const exit = dot(d, s.normal);
	const absExit = Math.abs(exit);
	if (absExit <= sinR + 1e-4) return true;
	const minExit = absExit - sinR;
	const maxExit = absExit + sinR;
	const c = scale(add(cMin, cMax), 0.5);
	const h = scale(sub(cMax, cMin), 0.5);
	const way = sub(s.centre, c);
	const signExit = exit > 0 ? 1 : -1;
	const wSigned = signExit * dot(way, s.normal);
	const wHalf = dot(absV(s.normal), h);
	const tMax = (wSigned + wHalf) / minExit;
	if (!(tMax > 0)) return false;
	const tMin = Math.max(0, (wSigned - wHalf) / maxExit);
	const tMid = 0.5 * (tMin + tMax);
	const tHalf = 0.5 * (tMax - tMin);
	const q0 = sub(scale(d, tMid), way);
	const chord = Math.sqrt(Math.max(0, 2 - 2 * cosR)) + 1e-4;
	const conePad = tMax * chord;
	const u2 = dot(s.u, s.u);
	const boundU = dot(absV(s.u), h) + tHalf * Math.abs(dot(d, s.u)) + conePad * Math.sqrt(u2);
	if (Math.abs(dot(q0, s.u)) > u2 * 1.001 + boundU) return false;
	const v2 = dot(s.v, s.v);
	const boundV = dot(absV(s.v), h) + tHalf * Math.abs(dot(d, s.v)) + conePad * Math.sqrt(v2);
	if (Math.abs(dot(q0, s.v)) > v2 * 1.001 + boundV) return false;
	return true;
}

function rayCrossesSheet(at: Vec3, d: Vec3, s: Sheet): boolean {
	const exit = dot(d, s.normal);
	if (Math.abs(exit) < 1e-12) return false;
	const way = sub(s.centre, at);
	const t = dot(way, s.normal) / exit;
	if (!(t > 0)) return false;
	const q = sub(scale(d, t), way);
	return Math.abs(dot(q, s.u)) <= dot(s.u, s.u) && Math.abs(dot(q, s.v)) <= dot(s.v, s.v);
}

describe('WGSL cellCanCrossSheetCone conservative grazing-incidence bound', () => {
	it('accepts the oblique solar grazing counterexample where tMax*sinR previously under-bounded', () => {
		// Reviewer counterexample:
		// Receiver: 2 cm square at origin, normal +Z
		// Smooth pane: 10 x 60 cm, centred at (5, 0, 1), normal +Z
		// Source direction: (0.979796, 0, 0.2), solar radius: 0.00465047 rad
		const r = 0.00465047;
		const cosR = Math.cos(r);
		const sinR = Math.sin(r) + 1e-4;
		const d: Vec3 = [0.9797958971132712, 0, 0.2];
		const sheet: Sheet = {
			centre: [5, 0, 1],
			normal: [0, 0, 1],
			u: [0.05, 0, 0],
			v: [0, 0.3, 0],
		};
		const cMin: Vec3 = [-0.01, -0.01, 0];
		const cMax: Vec3 = [0.01, 0.01, 0];
		const nCell: Vec3 = [0, 0, 1];

		// Verify a real ray in the solar cone crosses the sheet.
		const tilted: Vec3 = [Math.cos(Math.acos(0.2) + r * 0.9), 0, Math.sin(Math.acos(0.2) + r * 0.9)];
		const len = Math.hypot(tilted[0], tilted[1], tilted[2]);
		// Direct ray tilted slightly toward +x (smaller z -> larger t -> hits x = 5!)
		const theta = Math.atan2(0.2, 0.9797958971132712) - r * 0.95;
		const validRay: Vec3 = [Math.cos(theta), 0, Math.sin(theta)];
		expect(dot(validRay, d)).toBeGreaterThanOrEqual(cosR);
		expect(rayCrossesSheet([0, 0, 0], validRay, sheet)).toBe(true);
		void len;

		// Predicate MUST accept!
		expect(cellCanCrossSheetCone(cMin, cMax, nCell, sheet, d, cosR, sinR)).toBe(true);
	});

	it('never rejects any cell across oblique incidence sweep when a cone ray hits the sheet', () => {
		const r = 0.00465047;
		const cosR = Math.cos(r);
		const sinR = Math.sin(r) + 1e-4;
		const cMin: Vec3 = [-0.02, -0.02, 0];
		const cMax: Vec3 = [0.02, 0.02, 0];
		const nCell: Vec3 = [0, 0, 1];
		for (let i = 1; i <= 40; i++) {
			const ez = 0.01 * i; // 0.01 to 0.40 (extreme grazing to moderate oblique)
			const ex = Math.sqrt(1 - ez * ez);
			const d: Vec3 = [ex, 0, ez];
			// Place sheet where a tilted ray at the edge of the solar cone hits its edge
			const theta = Math.atan2(ez, ex) - r * 0.9;
			const ray: Vec3 = [Math.cos(theta), 0, Math.sin(theta)];
			if (ray[2] <= 0.002) continue;
			const hitX = ray[0] / ray[2];
			const sheet: Sheet = {
				centre: [hitX + 0.04, 0, 1],
				normal: [0, 0, 1],
				u: [0.05, 0, 0],
				v: [0, 0.2, 0],
			};
			if (rayCrossesSheet([0, 0, 0], ray, sheet)) {
				expect(cellCanCrossSheetCone(cMin, cMax, nCell, sheet, d, cosR, sinR)).toBe(true);
			}
		}
	});
});

describe('Ws6CasterScreenTally physical attribution (no byAim evidence manufacturing)', () => {
	it('fails unobserved caster B even when 8x128 positive roots aimed at B scored through caster A', () => {
		// Reviewer witness: 8 replicates of 128 equal positive roots, all hitting A and aimed at B.
		const tally = new Ws6CasterScreenTally(8);
		for (let r = 0; r < 8; r++) {
			for (let i = 0; i < 128; i++) {
				tally.add('caster-A', r, 1.0, 'caster-B');
			}
		}
		const screened = tally.screen('sun', ['caster-A', 'caster-B']);
		expect(screened[0]!.casterId).toBe('caster-A');
		expect(screened[0]!.sparse).toBe(false);
		expect(screened[1]!.casterId).toBe('caster-B');
		expect(screened[1]!.sparse).toBe(true);
		expect(screened[1]!.reasons).toContain('unobserved-caster');
	});

	it('preserves mandatory tail treatment on stochastic residuals when conditional integration is sampled (exact !== true)', () => {
		// Reviewer P1 witness: 1 positive residual root per replicate + dominant sampled planar integrated credit.
		const tally = new Ws6CasterScreenTally(8);
		for (let r = 0; r < 8; r++) {
			tally.add('glass-block', r, 1.0);
		}
		const sampledIntegrated = {
			met: new Map([['glass-block', Array(8).fill(1000)]]),
			aimed: new Map(),
			exact: false,
		};
		const [screened] = tally.screen('sun', ['glass-block'], sampledIntegrated, Array(8).fill(4096));
		expect(screened!.sparse).toBe(true);
		for (let r = 0; r < 8; r++) {
			expect(screened!.reasons).toContain(`replicate-${r}:fewer-than-32-positive-roots`);
			expect(screened!.reasons).toContain(`replicate-${r}:root-exceeds-1-percent`);
		}
	});
});
