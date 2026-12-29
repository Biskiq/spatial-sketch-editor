/**
 * G4 · CP3C.2 conservative true-sphere pupil bounds (C2b).
 *
 * For a smooth dielectric sphere of radius R, an incoming ray in air with
 * impact parameter b has b/R = sin(i). Snell's law gives the internal chord
 * impact parameter p = b/n, and every reflection/refraction at the sphere
 * surface preserves p for a circle. Every admitted branch therefore lies in
 * the same b^2/R^2 <= 1 support, and no inverse magnification or unique-root
 * assumption is used: internal reflection orders can fold (rainbows), so their
 * deflection bounds are the whole circle and all branches remain in every
 * annulus that contains b^2/R^2.
 *
 * For rays launched inside the glass, an internal chord with
 * b^2/R^2 > 1/n^2 is beyond the critical angle and is trapped by total
 * internal reflection forever. `transmissionCriticalB2OverR2` and the TIR
 * branch record that support explicitly. The same conservative rule is kept
 * for n < 1 from outside (TIR beyond n^2) and for n = 1 (no refraction, all
 * b^2/R^2 in [0, 1] transmit).
 *
 * Rough true spheres can scatter inside the sphere but still remain within
 * the projected sphere support b^2/R^2 <= 1; the annuli are therefore a
 * conservative support bound for them too. This module only bounds support,
 * angles and branch probabilities; it never evaluates a BRDF or assumes a
 * particular fold/unfold branch.
 */

export type SpherePupilLaunch = 'outside' | 'inside';

/** One refractive-index sample for a wavelength node. */
export type SphereIndexNode = {
	readonly wavelengthNm: number;
	/** Positive finite refractive index of the sphere medium at this wavelength. */
	readonly index: number;
};

/** A uniform index, or per-wavelength nodes for a dispersive sphere. */
export type SphereIndexSpec = number | readonly SphereIndexNode[];

export type SpherePupilInput = {
	/** Positive finite sphere radius in metres. */
	readonly radiusM: number;
	readonly index: SphereIndexSpec;
	/** Equal-width b^2/R^2 annuli; default 8. */
	readonly annulusCount?: number;
	/** `outside` launches in air (production); `inside` launches in the glass. */
	readonly launch?: SpherePupilLaunch;
};

export type SpherePupilBranchName =
	| 'entry-reflection'
	| 'direct-transmission'
	| 'internal-reflection-1'
	| 'internal-reflection-2'
	| 'internal-reflection-3'
	| 'higher-orders'
	| 'tir-trapped';

export type SpherePupilBranch = {
	readonly name: SpherePupilBranchName;
	/**
	 * 0 = entry reflection, 1 = direct transmission, 2..4 = that many internal
	 * reflections before exit, -1 = conservative sum of all higher orders,
	 * -2 = total-internal-reflection trapped support.
	 */
	readonly order: number;
	/** Conservative probability interval for this branch over the annulus. */
	readonly probabilityRange: readonly [number, number];
	/** True when the upper probability is a bound on an infinite series. */
	readonly probabilityIsUpperBound: boolean;
	/**
	 * Conservative outgoing deflection interval in radians. Internal orders use
	 * the full circle [0, 2*pi] so folds and rainbows need no inversion.
	 */
	readonly deflectionRadRange: readonly [number, number];
	readonly note?: string;
};

export type SpherePupilAnnulus = {
	readonly index: number;
	/** Impact-parameter-squared over R^2, inclusive at both ends. */
	readonly b2OverR2Lower: number;
	readonly b2OverR2Upper: number;
	/** Absolute impact-parameter-squared bounds in square metres. */
	readonly b2LowerM2: number;
	readonly b2UpperM2: number;
	readonly launch: SpherePupilLaunch;
	/**
	 * Support state over the annulus interior. A `mixed` annulus contains both
	 * transmitting and TIR-trapped impact parameters.
	 */
	readonly support: 'transmits' | 'mixed' | 'tir-trapped';
	/** Impact-parameter-squared threshold 1/n^2 (inside) or n^2 (outside, n<1). */
	readonly criticalB2OverR2: number;
	/** Intersection of this annulus with the TIR region, if non-empty. */
	readonly tirOverlap: readonly [number, number] | null;
	/** Conservative Fresnel reflectance range over the annulus for the launch side. */
	readonly fresnelRange: readonly [number, number];
	/** Every physical branch whose support intersects this annulus. */
	readonly branches: readonly SpherePupilBranch[];
	/** No inverse magnification or unique-root assumption is used. */
	readonly inverseMagnificationUsed: false;
	readonly foldSafe: true;
};

export type SphereWavelengthPupil = {
	/** Null for a uniform index input. */
	readonly wavelengthNm: number | null;
	readonly index: number;
	readonly criticalB2OverR2: number;
	readonly annuli: readonly SpherePupilAnnulus[];
};

export type SpherePupilBounds = {
	readonly contract: 'g4-sphere-pupil-bounds/v1';
	readonly radiusM: number;
	readonly launch: SpherePupilLaunch;
	readonly annulusCount: number;
	readonly wavelengths: readonly SphereWavelengthPupil[];
	readonly note: string;
};

export type SpherePupilSample = {
	readonly wavelengthIndex: number;
	readonly annulusIndex: number;
	readonly b2OverR2: number;
	readonly bOverR: number;
	readonly tir: boolean;
	readonly withinAnnulus: boolean;
};

const TWO_PI = 2 * Math.PI;
const clamp = (value: number, lo: number, hi: number): number =>
	Math.min(hi, Math.max(lo, value));

function finitePositive(value: number, name: string): number {
	if (!(Number.isFinite(value) && value > 0)) {
		throw new Error(`${name} must be a positive finite number`);
	}
	return value;
}

/**
 * Unpolarised Fresnel reflectance with `transmittedOverIncident = n2/n1`.
 * `cosThetaI` is the positive cosine of the incidence angle.
 */
export function sphereFresnelReflectance(
	cosThetaI: number,
	transmittedOverIncident: number,
): number {
	const eta = finitePositive(transmittedOverIncident, 'transmittedOverIncident');
	const c = clamp(Math.abs(cosThetaI), 0, 1);
	if (Math.abs(eta - 1) <= 1e-12) return 0;
	const sin2T = (1 - c * c) / (eta * eta);
	if (sin2T >= 1) return 1;
	const cosT = Math.sqrt(Math.max(0, 1 - sin2T));
	const rs = (c - eta * cosT) / (c + eta * cosT);
	const rp = (eta * c - cosT) / (eta * c + cosT);
	return clamp(0.5 * (rs * rs + rp * rp), 0, 1);
}

/**
 * Largest impact-parameter-squared / R^2 that still transmits across the
 * sphere surface for this launch side and index.
 */
export function transmissionCriticalB2OverR2(
	index: number,
	launch: SpherePupilLaunch = 'outside',
): number {
	const n = finitePositive(index, 'index');
	if (launch === 'outside') return n >= 1 ? 1 : n * n;
	return n > 1 ? 1 / (n * n) : 1;
}

/** Deflection magnitude (radians) for one entry reflection at b^2/R^2. */
export function sphereEntryReflectionDeflection(b2OverR2: number): number {
	const b2 = clamp(b2OverR2, 0, 1);
	return Math.PI - 2 * Math.asin(Math.sqrt(b2));
}

/**
 * Deflection magnitude (radians) for direct two-interface transmission. Uses
 * the transmitted angle only when the ray actually crosses the surface; for
 * an outside launch with n < 1 beyond n^2 the ray is TIR and this returns the
 * grazing-limit deflection instead (callers should use the branch bounds).
 */
export function sphereTransmissionDeflection(
	b2OverR2: number,
	index: number,
	launch: SpherePupilLaunch = 'outside',
): number {
	const n = finitePositive(index, 'index');
	const b2 = clamp(b2OverR2, 0, 1);
	const sinI = Math.sqrt(b2);
	const i = Math.asin(sinI);
	if (launch === 'outside') {
		const sinT = sinI / n;
		if (sinT >= 1) return Math.abs(Math.PI / 2 - i);
		return 2 * Math.abs(i - Math.asin(sinT));
	}
	const sinT = sinI * n;
	if (sinT >= 1) return Math.abs(Math.PI / 2 - i);
	return Math.abs(Math.asin(sinT) - i);
}

function indexNodes(index: SphereIndexSpec): readonly (SphereIndexNode | { readonly wavelengthNm: null; readonly index: number })[] {
	if (typeof index === 'number') {
		return [{ wavelengthNm: null, index: finitePositive(index, 'index') }];
	}
	if (!Array.isArray(index) || index.length === 0) {
		throw new Error('index nodes must be a non-empty array');
	}
	const nodes = index.map((node) => {
		const wavelengthNm = finitePositive(node.wavelengthNm, 'wavelengthNm');
		return { wavelengthNm, index: finitePositive(node.index, 'index') };
	});
	nodes.sort((a, b) => a.wavelengthNm - b.wavelengthNm);
	for (let i = 1; i < nodes.length; i++) {
		if (nodes[i]!.wavelengthNm === nodes[i - 1]!.wavelengthNm) {
			throw new Error('duplicate sphere index wavelength node');
		}
	}
	return nodes;
}

function branchProbabilityRange(
	fLo: number,
	fHi: number,
	kind: 'entry-reflection' | 'direct-transmission-outside' | 'direct-transmission-inside' | 'reflection-orders-outside' | 'reflection-orders-inside',
	order: number,
): readonly [number, number] {
	const lo = Math.min(fLo, fHi);
	const hi = Math.max(fLo, fHi);
	if (kind === 'entry-reflection') return [lo, hi];
	if (kind === 'direct-transmission-outside') {
		return [Math.max(0, (1 - hi) ** 2), Math.max(0, (1 - lo) ** 2)];
	}
	if (kind === 'direct-transmission-inside') {
		return [Math.max(0, 1 - hi), Math.max(0, 1 - lo)];
	}
	const p = (f: number) =>
		kind === 'reflection-orders-outside'
			? (1 - f) ** 2 * f ** order
			: (1 - f) * f ** order;
	if (kind === 'reflection-orders-outside') {
		const star = order / (order + 2);
		const max = Math.max(p(lo), p(hi), star > lo && star < hi ? p(star) : 0);
		return [Math.min(p(lo), p(hi)), Math.max(0, max)];
	}
	const star = order / (order + 1);
	const max = Math.max(p(lo), p(hi), star > lo && star < hi ? p(star) : 0);
	return [Math.min(p(lo), p(hi)), Math.max(0, max)];
}

function higherOrderBound(fLo: number, fHi: number, kind: 'outside' | 'inside', order: number): number {
	const lo = Math.min(fLo, fHi);
	const hi = Math.max(fLo, fHi);
	const p = (f: number) => (kind === 'outside' ? (1 - f) * f ** order : f ** order);
	const star = kind === 'outside' ? order / (order + 1) : 1;
	const candidates = [p(lo), p(hi)];
	if (star > lo && star < hi) candidates.push(p(star));
	return Math.max(0, ...candidates);
}

function annulusBranches(
	lo: number,
	hi: number,
	index: number,
	launch: SpherePupilLaunch,
	critical: number,
): { readonly branches: readonly SpherePupilBranch[]; readonly fresnelRange: readonly [number, number] } {
	const cosLo = Math.sqrt(Math.max(0, 1 - lo));
	const cosHi = Math.sqrt(Math.max(0, 1 - hi));
	const ratio = launch === 'outside' ? index : 1 / index;
	const fLo = sphereFresnelReflectance(cosLo, ratio);
	const fHi = sphereFresnelReflectance(cosHi, ratio);
	const fresnelRange: readonly [number, number] = [Math.min(fLo, fHi), Math.max(fLo, fHi)];

	const branches: SpherePupilBranch[] = [];
	const transmittingHi = Math.min(hi, critical);
	const hasTransmitting = transmittingHi > lo || (lo === 0 && transmittingHi === 0);
	const allowedFHi = sphereFresnelReflectance(
		Math.sqrt(Math.max(0, 1 - Math.max(lo, Math.min(hi, critical)))),
		ratio,
	);
	const allowedFLo = fLo;
	const tirLo = Math.max(lo, critical);
	const hasTir = hi > critical;

	if (launch === 'outside') {
		const iLo = Math.asin(Math.sqrt(lo));
		const iHi = Math.asin(Math.sqrt(hi));
		branches.push({
			name: 'entry-reflection',
			order: 0,
			probabilityRange: branchProbabilityRange(fLo, fHi, 'entry-reflection', 0),
			probabilityIsUpperBound: false,
			deflectionRadRange: [Math.max(0, Math.PI - 2 * iHi), Math.PI - 2 * iLo],
		});
		if (hasTransmitting) {
			const dLo = sphereTransmissionDeflection(lo, index, launch);
			const dHi = sphereTransmissionDeflection(Math.max(lo, transmittingHi), index, launch);
			branches.push({
				name: 'direct-transmission',
				order: 1,
				probabilityRange: branchProbabilityRange(
					allowedFLo,
					allowedFHi,
					'direct-transmission-outside',
					0,
				),
				probabilityIsUpperBound: false,
				deflectionRadRange: [Math.min(dLo, dHi), Math.max(dLo, dHi)],
			});
			for (let order = 1; order <= 3; order++) {
				branches.push({
					name: `internal-reflection-${order}` as SpherePupilBranchName,
					order: order + 1,
					probabilityRange: branchProbabilityRange(
						allowedFLo,
						allowedFHi,
						'reflection-orders-outside',
						order,
					),
					probabilityIsUpperBound: false,
					deflectionRadRange: [0, TWO_PI],
					note: 'Full-circle deflection bound includes folds and rainbows; no inverse root is assumed.',
				});
			}
			branches.push({
				name: 'higher-orders',
				order: -1,
				probabilityRange: [0, higherOrderBound(allowedFLo, allowedFHi, 'outside', 4)],
				probabilityIsUpperBound: true,
				deflectionRadRange: [0, TWO_PI],
				note: 'Sum of every transmitted order with four or more internal reflections.',
			});
		}
		if (hasTir) {
			branches.push({
				name: 'tir-trapped',
				order: -2,
				probabilityRange: [tirLo >= critical && lo >= critical ? 1 : 0, 1],
				probabilityIsUpperBound: false,
				deflectionRadRange: [0, TWO_PI],
				note: 'Outside launch with n < 1 beyond b^2/R^2 = n^2 reflects at the entry surface.',
			});
		}
		return { branches, fresnelRange };
	}

	// Inside launch: b^2/R^2 > 1/n^2 is beyond the critical angle.
	if (hasTransmitting) {
		const dLo = sphereTransmissionDeflection(lo, index, launch);
		const dHi = sphereTransmissionDeflection(Math.max(lo, transmittingHi), index, launch);
		branches.push({
			name: 'direct-transmission',
			order: 1,
			probabilityRange: branchProbabilityRange(
				allowedFLo,
				allowedFHi,
				'direct-transmission-inside',
				0,
			),
			probabilityIsUpperBound: false,
			deflectionRadRange: [Math.min(dLo, dHi), Math.max(dLo, dHi)],
		});
		for (let order = 1; order <= 3; order++) {
			branches.push({
				name: `internal-reflection-${order}` as SpherePupilBranchName,
				order: order + 1,
				probabilityRange: branchProbabilityRange(
					allowedFLo,
					allowedFHi,
					'reflection-orders-inside',
					order,
				),
				probabilityIsUpperBound: false,
				deflectionRadRange: [0, TWO_PI],
				note: 'Full-circle deflection bound includes folds and rainbows; no inverse root is assumed.',
			});
		}
		branches.push({
			name: 'higher-orders',
			order: -1,
			probabilityRange: [0, higherOrderBound(allowedFLo, allowedFHi, 'inside', 4)],
			probabilityIsUpperBound: true,
			deflectionRadRange: [0, TWO_PI],
			note: 'Sum of every exit order with four or more internal reflections before escape.',
		});
	}
	if (hasTir) {
		branches.push({
			name: 'tir-trapped',
			order: -2,
			probabilityRange: [lo >= critical ? 1 : 0, 1],
			probabilityIsUpperBound: false,
			deflectionRadRange: [0, TWO_PI],
			note: 'Internal rays beyond b^2/R^2 = 1/n^2 are trapped by total internal reflection.',
		});
	}
	return { branches, fresnelRange };
}

/**
 * Build conservative per-wavelength impact-parameter-squared annuli. Every
 * annulus has closed bounds [k/N, (k+1)/N] and carries every branch, TIR and
 * fold-safe deflection range, so sampling any b^2 in an annulus never drops a
 * physical contribution.
 */
export function spherePupilBounds(input: SpherePupilInput): SpherePupilBounds {
	const radiusM = finitePositive(input.radiusM, 'radiusM');
	const launch = input.launch ?? 'outside';
	const annulusCount = input.annulusCount ?? 8;
	if (!Number.isInteger(annulusCount) || annulusCount < 1) {
		throw new Error('annulusCount must be a positive integer');
	}
	const nodes = indexNodes(input.index);
	const wavelengths: SphereWavelengthPupil[] = nodes.map((node) => {
		const critical = transmissionCriticalB2OverR2(node.index, launch);
		const annuli: SpherePupilAnnulus[] = [];
		for (let k = 0; k < annulusCount; k++) {
			const lo = k / annulusCount;
			const hi = (k + 1) / annulusCount;
			const { branches, fresnelRange } = annulusBranches(
				lo,
				hi,
				node.index,
				launch,
				critical,
			);
			const support: SpherePupilAnnulus['support'] =
				lo >= critical && critical < 1
					? 'tir-trapped'
					: hi <= critical || critical >= 1
						? 'transmits'
						: 'mixed';
			const tirOverlap: readonly [number, number] | null =
				hi > critical ? [Math.max(lo, critical), hi] : null;
			annuli.push({
				index: k,
				b2OverR2Lower: lo,
				b2OverR2Upper: hi,
				b2LowerM2: lo * radiusM * radiusM,
				b2UpperM2: hi * radiusM * radiusM,
				launch,
				support,
				criticalB2OverR2: critical,
				tirOverlap,
				fresnelRange,
				branches,
				inverseMagnificationUsed: false,
				foldSafe: true,
			});
		}
		return {
			wavelengthNm: node.wavelengthNm,
			index: node.index,
			criticalB2OverR2: critical,
			annuli,
		};
	});
	return {
		contract: 'g4-sphere-pupil-bounds/v1',
		radiusM,
		launch,
		annulusCount,
		wavelengths,
		note: 'Closed b^2/R^2 annuli cover all refraction, reflection, internal orders, TIR and folds; no inverse magnification or unique-root assumption is used.',
	};
}

function wavelengthRow(bounds: SpherePupilBounds, wavelengthIndex: number): SphereWavelengthPupil {
	const row = bounds.wavelengths[wavelengthIndex];
	if (!row) throw new Error(`wavelength index ${wavelengthIndex} out of range`);
	return row;
}

/** Annulus containing b^2/R^2, inclusive of shared endpoints (first match). */
export function findSpherePupilAnnulus(
	bounds: SpherePupilBounds,
	wavelengthIndex: number,
	b2OverR2: number,
): SpherePupilAnnulus | null {
	if (!(Number.isFinite(b2OverR2) && b2OverR2 >= 0 && b2OverR2 <= 1)) return null;
	const row = wavelengthRow(bounds, wavelengthIndex);
	const eps = 1e-12;
	return (
		row.annuli.find(
			(annulus) =>
				b2OverR2 >= annulus.b2OverR2Lower - eps && b2OverR2 <= annulus.b2OverR2Upper + eps,
		) ?? null
	);
}

/** Whether every annulus partition covers [0, 1] without gaps or overlap beyond endpoints. */
export function spherePupilAnnuliCoverPupil(
	bounds: SpherePupilBounds,
	wavelengthIndex: number,
): boolean {
	const row = wavelengthRow(bounds, wavelengthIndex);
	if (row.annuli.length !== bounds.annulusCount) return false;
	const eps = 1e-12;
	for (const [i, annulus] of row.annuli.entries()) {
		if (Math.abs(annulus.b2OverR2Lower - i / bounds.annulusCount) > eps) return false;
		if (Math.abs(annulus.b2OverR2Upper - (i + 1) / bounds.annulusCount) > eps) return false;
		if (annulus.b2OverR2Upper < annulus.b2OverR2Lower) return false;
	}
	return true;
}

/** Sample one pupil point inside a selected annulus. */
export function sampleSpherePupilAnnulus(
	bounds: SpherePupilBounds,
	wavelengthIndex: number,
	uAnnulus: number,
	uWithin: number,
	options: { readonly includeTir?: boolean } = {},
): SpherePupilSample | null {
	if (!Number.isFinite(uAnnulus) || !Number.isFinite(uWithin)) return null;
	const row = wavelengthRow(bounds, wavelengthIndex);
	const count = row.annuli.length;
	const index = Math.min(count - 1, Math.max(0, Math.floor(clamp(uAnnulus, 0, 1) * count)));
	const annulus = row.annuli[index]!;
	const b2 = annulus.b2OverR2Lower + clamp(uWithin, 0, 1) * (annulus.b2OverR2Upper - annulus.b2OverR2Lower);
	const tir = b2 > row.criticalB2OverR2;
	if (tir && !options.includeTir) return null;
	return {
		wavelengthIndex,
		annulusIndex: index,
		b2OverR2: b2,
		bOverR: Math.sqrt(Math.max(0, b2)),
		tir,
		withinAnnulus: b2 >= annulus.b2OverR2Lower && b2 <= annulus.b2OverR2Upper,
	};
}

/**
 * Sample uniformly in b^2/R^2 over the surviving (non-TIR) pupil support.
 * The returned sample always lies in one annulus and is never TIR-trapped.
 */
export function sampleSurvivingSpherePupil(
	bounds: SpherePupilBounds,
	wavelengthIndex: number,
	u: number,
): SpherePupilSample | null {
	if (!Number.isFinite(u)) return null;
	const row = wavelengthRow(bounds, wavelengthIndex);
	const survivingUpper = Math.min(1, row.criticalB2OverR2);
	if (!(survivingUpper > 0)) return null;
	const b2 = clamp(u, 0, 1) * survivingUpper;
	let annulusIndex = 0;
	for (const [i, annulus] of row.annuli.entries()) {
		if (b2 >= annulus.b2OverR2Lower && b2 <= annulus.b2OverR2Upper) {
			annulusIndex = i;
			if (b2 < annulus.b2OverR2Upper || i === row.annuli.length - 1) break;
		}
	}
	const annulus = row.annuli[annulusIndex]!;
	return {
		wavelengthIndex,
		annulusIndex,
		b2OverR2: b2,
		bOverR: Math.sqrt(Math.max(0, b2)),
		tir: false,
		withinAnnulus: b2 >= annulus.b2OverR2Lower && b2 <= annulus.b2OverR2Upper,
	};
}

/** Verify that a sample lies in its claimed annulus and has the right TIR flag. */
export function verifySpherePupilSample(
	bounds: SpherePupilBounds,
	wavelengthIndex: number,
	sample: SpherePupilSample,
): boolean {
	if (sample.wavelengthIndex !== wavelengthIndex) return false;
	const row = wavelengthRow(bounds, wavelengthIndex);
	const annulus = row.annuli[sample.annulusIndex];
	if (!annulus) return false;
	if (!Number.isFinite(sample.b2OverR2)) return false;
	const eps = 1e-12;
	const inBounds =
		sample.b2OverR2 >= annulus.b2OverR2Lower - eps &&
		sample.b2OverR2 <= annulus.b2OverR2Upper + eps &&
		sample.b2OverR2 >= -eps &&
		sample.b2OverR2 <= 1 + eps;
	const expectedTir = sample.b2OverR2 > row.criticalB2OverR2 + eps;
	return inBounds && sample.tir === expectedTir && sample.withinAnnulus === true;
}
