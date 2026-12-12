/**
 * G1 photometric profile: a bounded IES LM-63 Type C table and its exact
 * solid-angle integral.
 *
 * **Frame.** The photometric axis is the light's local −Z (the direction a Spot
 * aims and a rectangle emits): vertical angle γ = 0° is that nadir and γ = 180°
 * is local +Z. Horizontal angle C = 0° lies toward local +X and C = 90° toward
 * local +Y, so an authored rotation steers the whole distribution.
 *
 * **Symmetry** is declared by the horizontal angles exactly as LM-63 Type C
 * declares it: a single plane C = 0° is rotationally symmetric, a last angle of
 * 90° is quadrant symmetric, 180° bilateral about the C0–C180 plane and 360°
 * carries the full distribution (C = 360° must repeat C = 0°). Other starts or
 * ends (for example the 90°–270° bilateral form) are refused rather than
 * extrapolated. Vertical angles start at 0° or 90° and end at 90° or 180°;
 * outside them the luminaire emits nothing, as LM-63 specifies.
 *
 * **Interpolation** is linear in C and linear in γ (bilinear on the table),
 * and the integral ∫ I dω is evaluated exactly for that interpolant: linear in
 * C integrates by the trapezoid rule, and each γ interval integrates
 * (a + bγ) sin γ in closed form. No quadrature tolerance enters normalization.
 *
 * **Intensity.** `exact` keeps absolute candela (table × multiplier).
 * `flux` renormalizes to the authored luminous flux:
 * I(ω) = Φ h(ω) / ∫ h dω. Only an explicit flux edit renormalizes.
 */

export const PHOTOMETRIC_FORMAT = 'lm63-type-c' as const;
/** Bounded table: at most this many vertical and horizontal angles and values. */
export const MAX_VERTICAL_ANGLES = 181;
export const MAX_HORIZONTAL_ANGLES = 361;
export const MAX_CANDELA_VALUES = 32_768;
export const MAX_LICENSE_LENGTH = 512;

export type PhotometricTable = {
	readonly format: typeof PHOTOMETRIC_FORMAT;
	/** γ in degrees, strictly increasing; 0 is the photometric axis (local −Z). */
	readonly vertical: readonly number[];
	/** C in degrees, strictly increasing from 0; the last angle declares symmetry. */
	readonly horizontal: readonly number[];
	/** Raw candela per horizontal plane: `candela[h][v]`. */
	readonly candela: readonly (readonly number[])[];
	/** The LM-63 candela multiplier (already including ballast factors). */
	readonly multiplier: number;
	/** The data licence; a table without one is refused. */
	readonly license: string;
};

export type PhotometricSymmetry = 'rotational' | 'quadrant' | 'bilateral' | 'none';

export type PhotometricIssueCode =
	| 'unsupported_photometric_format'
	| 'invalid_photometric_angles'
	| 'unsupported_photometric_symmetry'
	| 'invalid_photometric_values'
	| 'inconsistent_photometric_closure'
	| 'photometric_table_too_large'
	| 'missing_photometric_license'
	| 'zero_photometric_flux';

export type PhotometricIssue = { readonly code: PhotometricIssueCode; readonly message: string };

const DEG = Math.PI / 180;

function increasing(values: readonly number[]): boolean {
	for (let i = 0; i < values.length; i++) {
		if (!Number.isFinite(values[i]!)) return false;
		if (i > 0 && !(values[i]! > values[i - 1]!)) return false;
	}
	return true;
}

/** The symmetry the horizontal angles declare, or null for an unsupported layout. */
export function photometricSymmetry(horizontal: readonly number[]): PhotometricSymmetry | null {
	if (horizontal.length === 0 || horizontal[0] !== 0) return null;
	const last = horizontal[horizontal.length - 1]!;
	if (horizontal.length === 1) return 'rotational';
	if (last === 90) return 'quadrant';
	if (last === 180) return 'bilateral';
	if (last === 360) return 'none';
	return null;
}

/** Every reason `table` is not an admissible bounded Type C profile; empty when admitted. */
export function validatePhotometricTable(table: PhotometricTable): PhotometricIssue[] {
	const issues: PhotometricIssue[] = [];
	const add = (code: PhotometricIssueCode, message: string) => issues.push({ code, message });
	if (table.format !== PHOTOMETRIC_FORMAT) {
		add('unsupported_photometric_format', 'Only IES LM-63 Type C photometry is admitted');
		return issues;
	}
	if (typeof table.license !== 'string' || table.license.trim() === '') {
		add('missing_photometric_license', 'A photometric table must state its data licence');
	} else if (table.license.length > MAX_LICENSE_LENGTH) {
		add(
			'photometric_table_too_large',
			`The licence is longer than ${MAX_LICENSE_LENGTH} characters`,
		);
	}
	const { vertical, horizontal, candela } = table;
	if (
		!Array.isArray(vertical) ||
		!Array.isArray(horizontal) ||
		vertical.length > MAX_VERTICAL_ANGLES ||
		horizontal.length > MAX_HORIZONTAL_ANGLES ||
		vertical.length * horizontal.length > MAX_CANDELA_VALUES
	) {
		add('photometric_table_too_large', 'The photometric table exceeds the admitted bounds');
		return issues;
	}
	if (vertical.length < 2 || !increasing(vertical)) {
		add(
			'invalid_photometric_angles',
			'Vertical angles must be at least two and strictly increasing',
		);
	} else {
		const first = vertical[0]!;
		const last = vertical[vertical.length - 1]!;
		if ((first !== 0 && first !== 90) || (last !== 90 && last !== 180) || last <= first) {
			add(
				'unsupported_photometric_symmetry',
				'Vertical angles must start at 0° or 90° and end at 90° or 180°',
			);
		}
	}
	if (!increasing(horizontal)) {
		add('invalid_photometric_angles', 'Horizontal angles must be strictly increasing');
	} else if (photometricSymmetry(horizontal) === null) {
		add(
			'unsupported_photometric_symmetry',
			'Horizontal angles must start at 0° and end at 0°, 90°, 180° or 360°',
		);
	}
	if (!Number.isFinite(table.multiplier) || table.multiplier <= 0) {
		add('invalid_photometric_values', 'The candela multiplier must be finite and positive');
	}
	if (
		!Array.isArray(candela) ||
		candela.length !== horizontal.length ||
		candela.some(
			(plane) =>
				!Array.isArray(plane) ||
				plane.length !== vertical.length ||
				plane.some((value) => !Number.isFinite(value) || value < 0),
		)
	) {
		add(
			'invalid_photometric_values',
			'Candela must be one finite, non-negative value per vertical angle in every horizontal plane',
		);
		return issues;
	}
	if (horizontal[horizontal.length - 1] === 360 && horizontal.length > 1) {
		const first = candela[0]!;
		const closing = candela[candela.length - 1]!;
		const scale = Math.max(1e-12, ...first.map(Math.abs));
		if (first.some((value: number, i: number) => Math.abs(value - closing[i]!) > 1e-9 * scale)) {
			add('inconsistent_photometric_closure', 'The C = 360° plane must repeat the C = 0° plane');
		}
	}
	if (issues.length === 0 && integrateTable(table) <= 0) {
		add('zero_photometric_flux', 'The table emits no flux');
	}
	return issues;
}

/** Map an arbitrary C (degrees) into the table's declared horizontal domain. */
function foldHorizontal(c: number, symmetry: PhotometricSymmetry): number {
	let x = ((c % 360) + 360) % 360;
	switch (symmetry) {
		case 'rotational':
			return 0;
		case 'none':
			return x;
		case 'bilateral':
			return x > 180 ? 360 - x : x;
		case 'quadrant':
			if (x > 180) x = 360 - x;
			return x > 90 ? 180 - x : x;
	}
}

function bracket(angles: readonly number[], x: number): { i: number; t: number } {
	const last = angles.length - 1;
	if (x <= angles[0]!) return { i: 0, t: 0 };
	if (x >= angles[last]!) return { i: Math.max(0, last - 1), t: last === 0 ? 0 : 1 };
	let lo = 0;
	let hi = last;
	while (hi - lo > 1) {
		const mid = (lo + hi) >> 1;
		if (angles[mid]! <= x) lo = mid;
		else hi = mid;
	}
	return { i: lo, t: (x - angles[lo]!) / (angles[lo + 1]! - angles[lo]!) };
}

/**
 * Raw table intensity (before multiplier) at vertical γ and horizontal C, in
 * degrees: bilinear on the declared domain, zero outside the vertical range.
 */
export function tableIntensity(table: PhotometricTable, gamma: number, c: number): number {
	const { vertical, horizontal, candela } = table;
	if (gamma < vertical[0]! || gamma > vertical[vertical.length - 1]!) return 0;
	const symmetry = photometricSymmetry(horizontal) ?? 'rotational';
	const v = bracket(vertical, gamma);
	const line = (plane: readonly number[]) =>
		vertical.length === 1 ? plane[0]! : plane[v.i]! + (plane[v.i + 1]! - plane[v.i]!) * v.t;
	if (horizontal.length === 1) return line(candela[0]!);
	const h = bracket(horizontal, foldHorizontal(c, symmetry));
	const a = line(candela[h.i]!);
	const b = line(candela[h.i + 1]!);
	return a + (b - a) * h.t;
}

/** ∫ (f0 + (f1 − f0)(γ − g0)/(g1 − g0)) sin γ dγ over [g0, g1] (radians), exactly. */
function linearSinIntegral(g0: number, g1: number, f0: number, f1: number): number {
	const slope = (f1 - f0) / (g1 - g0);
	// ∫ (a + bγ) sin γ dγ = −(a + bγ) cos γ + b sin γ, with a + bγ = f at the ends.
	return -f1 * Math.cos(g1) + f0 * Math.cos(g0) + slope * (Math.sin(g1) - Math.sin(g0));
}

/**
 * ∫ h dω over the sphere for the raw table (before multiplier), steradian-weighted
 * candela; exact for the bilinear interpolant.
 */
export function integrateTable(table: PhotometricTable): number {
	const { vertical, horizontal, candela } = table;
	const symmetry = photometricSymmetry(horizontal);
	if (symmetry === null) return Number.NaN;
	const gammaIntegral = (plane: readonly number[]) => {
		let sum = 0;
		for (let i = 0; i + 1 < vertical.length; i++) {
			sum += linearSinIntegral(
				vertical[i]! * DEG,
				vertical[i + 1]! * DEG,
				plane[i]!,
				plane[i + 1]!,
			);
		}
		return sum;
	};
	if (symmetry === 'rotational') return 2 * Math.PI * gammaIntegral(candela[0]!);
	const replicas = symmetry === 'quadrant' ? 4 : symmetry === 'bilateral' ? 2 : 1;
	let sum = 0;
	for (let h = 0; h + 1 < horizontal.length; h++) {
		const width = (horizontal[h + 1]! - horizontal[h]!) * DEG;
		sum += (width / 2) * (gammaIntegral(candela[h]!) + gammaIntegral(candela[h + 1]!));
	}
	return replicas * sum;
}

/** Absolute luminous flux of the table in exact mode, lm. */
export function tableFlux(table: PhotometricTable): number {
	return table.multiplier * integrateTable(table);
}

/** The scale from raw table values to candela for a normalization. */
export function candelaScale(
	table: PhotometricTable,
	normalization: { readonly mode: 'exact' } | { readonly mode: 'flux'; readonly lumens: number },
): number {
	if (normalization.mode === 'exact') return table.multiplier;
	const integral = integrateTable(table);
	return integral > 0 ? normalization.lumens / integral : 0;
}

/** The table's raw peak and its (γ, C) in degrees, first in table order on ties. */
export function tablePeak(table: PhotometricTable): {
	readonly value: number;
	readonly gamma: number;
	readonly c: number;
} {
	let best = { value: -1, gamma: 0, c: 0 };
	table.candela.forEach((plane, h) => {
		plane.forEach((value, v) => {
			if (value > best.value) best = { value, gamma: table.vertical[v]!, c: table.horizontal[h]! };
		});
	});
	return best;
}

/**
 * Photometric angles of a local direction (any length): γ from local −Z, C from
 * local +X toward +Y, both in degrees.
 */
export function photometricAngles(local: readonly [number, number, number]): {
	readonly gamma: number;
	readonly c: number;
} {
	const [x, y, z] = local;
	const gamma = Math.atan2(Math.hypot(x, y), -z) / DEG;
	const c = x === 0 && y === 0 ? 0 : (((Math.atan2(y, x) / DEG) % 360) + 360) % 360;
	return { gamma, c };
}
