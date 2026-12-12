import { describe, expect, it } from 'vitest';
import {
	candelaScale,
	integrateTable,
	parseLm63,
	photometricAngles,
	tableFlux,
	tableIntensity,
	tablePeak,
	validatePhotometricTable,
	type PhotometricTable,
} from '../src/photometry';

const range = (from: number, to: number, step: number) =>
	Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

const table = (
	vertical: number[],
	horizontal: number[],
	f: (gamma: number, c: number) => number,
	extra: Partial<PhotometricTable> = {},
): PhotometricTable => ({
	format: 'lm63-type-c',
	vertical,
	horizontal,
	candela: horizontal.map((c) => vertical.map((g) => f(g, c))),
	multiplier: 1,
	license: 'CC0-1.0',
	...extra,
});

/** Independent midpoint quadrature of I(ω) dω over the sphere, through `tableIntensity`. */
function sphereQuadrature(t: PhotometricTable, n: number): number {
	let sum = 0;
	const dg = Math.PI / n;
	const dc = (2 * Math.PI) / (2 * n);
	for (let i = 0; i < n; i++) {
		const g = (i + 0.5) * dg;
		for (let j = 0; j < 2 * n; j++) {
			const c = (j + 0.5) * dc;
			sum += tableIntensity(t, (g * 180) / Math.PI, (c * 180) / Math.PI) * Math.sin(g) * dg * dc;
		}
	}
	return sum;
}

describe('Type C photometric integral', () => {
	it('integrates an isotropic table to exactly 4π', () => {
		const t = table([0, 90, 180], [0], () => 1);
		expect(integrateTable(t)).toBeCloseTo(4 * Math.PI, 14);
		expect(validatePhotometricTable(t)).toEqual([]);
	});

	it('integrates a downward Lambertian (I = cos γ) to π within its linear-interpolation error', () => {
		const t = table(range(0, 90, 1), [0], (g) => Math.cos((g * Math.PI) / 180));
		// Exact for the interpolant; the chord under-reads cos γ by h²/12 on average
		// (h = 1° = 0.01745 rad → 2.54e-5), which is exactly the measured deficit.
		const deficit = (Math.PI - integrateTable(t)) / Math.PI;
		expect(deficit).toBeGreaterThan(0);
		expect(Math.abs(deficit - (Math.PI / 180) ** 2 / 12) / deficit).toBeLessThan(0.01);
		// And the closed form agrees with independent quadrature of the interpolant itself.
		expect(Math.abs(integrateTable(t) - sphereQuadrature(t, 1440)) / Math.PI).toBeLessThan(1e-6);
	});

	it('gives the same distribution and integral in every declared symmetry layout', () => {
		const f = (g: number, c: number) =>
			(1 + 0.5 * Math.cos((2 * c * Math.PI) / 180)) * (1 + Math.sin((g * Math.PI) / 180));
		const vertical = range(0, 180, 5);
		const quadrant = table(vertical, range(0, 90, 5), f);
		const bilateral = table(vertical, range(0, 180, 5), f);
		const full = table(vertical, range(0, 360, 5), f);
		const reference = integrateTable(full);
		expect(integrateTable(quadrant)).toBeCloseTo(reference, 10);
		expect(integrateTable(bilateral)).toBeCloseTo(reference, 10);
		for (const [g, c] of [
			[12, 37],
			[120, 200],
			[90, 271],
			[33, 359],
		] as const) {
			const expected = tableIntensity(full, g, c);
			expect(tableIntensity(quadrant, g, c)).toBeCloseTo(expected, 12);
			expect(tableIntensity(bilateral, g, c)).toBeCloseTo(expected, 12);
		}
		// Independent quadrature of the full table.
		expect(Math.abs(sphereQuadrature(full, 360) - reference) / reference).toBeLessThan(1e-4);
	});

	it('emits nothing outside a downward-only vertical range', () => {
		const t = table(range(0, 90, 10), [0], () => 10);
		expect(tableIntensity(t, 120, 0)).toBe(0);
		expect(integrateTable(t)).toBeCloseTo(20 * Math.PI, 12);
	});

	it('preserves absolute candela in exact mode and renormalizes only for flux', () => {
		const t = { ...table(range(0, 180, 10), [0], (g) => 100 + g), multiplier: 2.5 };
		expect(candelaScale(t, { mode: 'exact' })).toBe(2.5);
		expect(tableFlux(t)).toBeCloseTo(2.5 * integrateTable(t), 12);
		const scale = candelaScale(t, { mode: 'flux', lumens: 800 });
		expect(scale * integrateTable(t)).toBeCloseTo(800, 9);
	});

	it('locates the input table peak and maps local directions to (γ, C)', () => {
		const t = table(range(0, 90, 5), range(0, 360, 15), (g, c) =>
			g === 30 && c === 45 ? 900 : 100,
		);
		expect(tablePeak(t)).toEqual({ value: 900, gamma: 30, c: 45 });
		// local −Z is the axis; C=0 toward +X, C=90 toward +Y.
		expect(photometricAngles([0, 0, -1])).toEqual({ gamma: 0, c: 0 });
		const peak = photometricAngles([
			Math.sin(Math.PI / 6) * Math.cos(Math.PI / 4),
			Math.sin(Math.PI / 6) * Math.sin(Math.PI / 4),
			-Math.cos(Math.PI / 6),
		]);
		expect(peak.gamma).toBeCloseTo(30, 10);
		expect(peak.c).toBeCloseTo(45, 10);
		expect(tableIntensity(t, peak.gamma, peak.c)).toBeCloseTo(900, 6);
	});
});

describe('Type C admission', () => {
	const ok = table([0, 90, 180], [0, 90], () => 1);
	it.each([
		['missing licence', { license: ' ' }, 'missing_photometric_license'],
		['non-monotone vertical', { vertical: [0, 90, 80] }, 'invalid_photometric_angles'],
		['90°–270° bilateral', { horizontal: [90, 270] }, 'unsupported_photometric_symmetry'],
		['vertical from 10°', { vertical: [10, 90, 180] }, 'unsupported_photometric_symmetry'],
		['negative candela', { candela: [[1, -1, 1], [1, 1, 1]] }, 'invalid_photometric_values'],
		['ragged plane', { candela: [[1, 1], [1, 1, 1]] }, 'invalid_photometric_values'],
		['zero multiplier', { multiplier: 0 }, 'invalid_photometric_values'],
		['dark table', { candela: [[0, 0, 0], [0, 0, 0]] }, 'zero_photometric_flux'],
	] as const)('refuses %s', (_, patch, code) => {
		const issues = validatePhotometricTable({ ...ok, ...patch } as PhotometricTable);
		expect(issues.map((issue) => issue.code)).toContain(code);
	});

	it('refuses an unclosed 360° table', () => {
		const t = table([0, 90], [0, 180, 360], (_, c) => (c === 360 ? 2 : 1));
		expect(validatePhotometricTable(t).map((i) => i.code)).toContain(
			'inconsistent_photometric_closure',
		);
	});

	it('refuses tables beyond the admitted bounds', () => {
		const t = table(range(0, 180, 0.5), range(0, 360, 1), () => 1);
		expect(validatePhotometricTable(t).map((i) => i.code)).toContain('photometric_table_too_large');
	});
});

const LM63 = (tilt = 'NONE', type = 1, extra = '') => `IESNA:LM-63-2002
[TEST] G1 fixture
[MANUFAC] none
[_LICENSE] CC0-1.0
${extra}TILT=${tilt}
1 1000 2 3 2 ${type} 2 0.1 0.1 0
0.9 1.0 40
0 45 90
0 90
500 400 100
500 300 50
`;

describe('LM-63 import', () => {
	it('parses Type C with TILT=NONE and folds ballast into the multiplier', () => {
		const result = parseLm63(LM63());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.table.vertical).toEqual([0, 45, 90]);
		expect(result.table.horizontal).toEqual([0, 90]);
		expect(result.table.candela).toEqual([
			[500, 400, 100],
			[500, 300, 50],
		]);
		expect(result.table.multiplier).toBeCloseTo(1.8, 12);
		expect(result.table.license).toBe('CC0-1.0');
	});

	it('takes the licence from the importing call over a keyword', () => {
		const result = parseLm63(LM63(), { license: 'Supplier EULA 2026' });
		expect(result.ok && result.table.license).toBe('Supplier EULA 2026');
	});

	it.each([
		['TILT=INCLUDE', LM63('INCLUDE'), 'unsupported_lm63_tilt'],
		['a tilt file', LM63('lamp.tlt'), 'unsupported_lm63_tilt'],
		['Type B', LM63('NONE', 2), 'unsupported_photometric_type'],
		['a missing licence', LM63().replace('[_LICENSE] CC0-1.0\n', ''), 'missing_photometric_license'],
		['a truncated body', LM63().replace('500 300 50\n', '500 300\n'), 'malformed_lm63'],
		['no TILT line', LM63().replace(/TILT=NONE\n/, ''), 'malformed_lm63'],
	] as const)('refuses %s', (_, text, code) => {
		const result = parseLm63(text);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.issues.map((issue) => issue.code)).toContain(code);
	});
});
