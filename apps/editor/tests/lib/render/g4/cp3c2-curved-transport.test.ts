import { describe, expect, it } from 'vitest';
import { smoothSheetTransfer } from '$lib/render/g4/planar-sheet';
import {
	ROUGH_SHEET_MAX_TAIL,
	isCappedRoughSheet,
	roughSheetCloses,
	roughSheetTail,
	roughSheetTailBound,
} from '$lib/render/g4/rough-sheet-tail';
import {
	findSpherePupilAnnulus,
	sampleSpherePupilAnnulus,
	sampleSurvivingSpherePupil,
	sphereEntryReflectionDeflection,
	sphereFresnelReflectance,
	spherePupilAnnuliCoverPupil,
	spherePupilBounds,
	sphereTransmissionDeflection,
	transmissionCriticalB2OverR2,
	verifySpherePupilSample,
} from '$lib/render/g4/sphere-pupil-bounds';
import { dielectricFresnel, SHEET_IOR } from '$lib/render/optical/sheet-optics';

const sphereNodes = [405, 455, 505, 555, 605, 655, 705, 755].map((wavelengthNm) => {
	const um = wavelengthNm / 1000;
	return { wavelengthNm, index: 1.49 + 0.005 / (um * um) };
});

const lcg = (seed: number) => {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};
};

describe('CP3C.2 conservative sphere pupil bounds', () => {
	it('partitions every wavelength support into closed annuli carrying all branches and folds', () => {
		const bounds = spherePupilBounds({
			radiusM: 0.1,
			index: sphereNodes,
			annulusCount: 8,
			launch: 'outside',
		});
		expect(bounds.contract).toBe('g4-sphere-pupil-bounds/v1');
		expect(bounds.wavelengths).toHaveLength(sphereNodes.length);
		expect(bounds.wavelengths.map((row) => row.wavelengthNm)).toEqual(
			sphereNodes.map((node) => node.wavelengthNm),
		);
		for (const [wavelengthIndex, row] of bounds.wavelengths.entries()) {
			expect(row.index).toBe(sphereNodes[wavelengthIndex]!.index);
			expect(row.criticalB2OverR2).toBe(1);
			expect(spherePupilAnnuliCoverPupil(bounds, wavelengthIndex)).toBe(true);
			expect(row.annuli).toHaveLength(8);
			expect(row.annuli[0]!.b2OverR2Lower).toBe(0);
			expect(row.annuli[7]!.b2OverR2Upper).toBe(1);
			for (const annulus of row.annuli) {
				expect(annulus.b2UpperM2).toBeCloseTo(annulus.b2OverR2Upper * 0.01, 15);
				expect(annulus.b2LowerM2).toBeCloseTo(annulus.b2OverR2Lower * 0.01, 15);
				expect(annulus.support).toBe('transmits');
				expect(annulus.tirOverlap).toBeNull();
				expect(annulus.inverseMagnificationUsed).toBe(false);
				expect(annulus.foldSafe).toBe(true);
				expect(annulus.fresnelRange[0]).toBeLessThanOrEqual(annulus.fresnelRange[1]);
				expect(annulus.fresnelRange[0]).toBeGreaterThanOrEqual(0);
				expect(annulus.fresnelRange[1]).toBeLessThanOrEqual(1);
				const names = annulus.branches.map((branch) => branch.name);
				expect(names).toEqual(
					expect.arrayContaining([
						'entry-reflection',
						'direct-transmission',
						'internal-reflection-1',
						'internal-reflection-2',
						'internal-reflection-3',
						'higher-orders',
					]),
				);
				expect(names).not.toContain('tir-trapped');
				for (const branch of annulus.branches) {
					const [pLo, pHi] = branch.probabilityRange;
					expect(Number.isFinite(pLo) && Number.isFinite(pHi)).toBe(true);
					expect(pLo).toBeGreaterThanOrEqual(0);
					expect(pHi).toBeLessThanOrEqual(1);
					expect(pLo).toBeLessThanOrEqual(pHi);
					const [dLo, dHi] = branch.deflectionRadRange;
					expect(dLo).toBeGreaterThanOrEqual(0);
					expect(dHi).toBeLessThanOrEqual(2 * Math.PI + 1e-15);
					expect(dLo).toBeLessThanOrEqual(dHi);
					if (branch.name.startsWith('internal-reflection') || branch.name === 'higher-orders') {
						expect(branch.deflectionRadRange).toEqual([0, 2 * Math.PI]);
					}
				}
				expect(annulus.branches.find((branch) => branch.name === 'higher-orders')!.probabilityIsUpperBound).toBe(true);
			}
		}
	});

	it('handles the center, grazing, matched index and dispersive critical bounds', () => {
		const bounds = spherePupilBounds({
			radiusM: 0.25,
			index: 1.5,
			annulusCount: 4,
			launch: 'outside',
		});
		expect(bounds.wavelengths).toHaveLength(1);
		expect(bounds.wavelengths[0]!.wavelengthNm).toBeNull();
		expect(findSpherePupilAnnulus(bounds, 0, 0)).toMatchObject({ index: 0, b2OverR2Lower: 0 });
		expect(findSpherePupilAnnulus(bounds, 0, 1)).toMatchObject({ index: 3, b2OverR2Upper: 1 });
		expect(findSpherePupilAnnulus(bounds, 0, 1.0001)).toBeNull();
		expect(findSpherePupilAnnulus(bounds, 0, -0.01)).toBeNull();
		const center = sampleSpherePupilAnnulus(bounds, 0, 0, 0)!;
		const grazing = sampleSpherePupilAnnulus(bounds, 0, 1, 1)!;
		expect(center).toMatchObject({ b2OverR2: 0, bOverR: 0, tir: false, withinAnnulus: true });
		expect(grazing).toMatchObject({ b2OverR2: 1, bOverR: 1, tir: false, withinAnnulus: true });
		expect(verifySpherePupilSample(bounds, 0, center)).toBe(true);
		expect(verifySpherePupilSample(bounds, 0, grazing)).toBe(true);
		expect(verifySpherePupilSample(bounds, 0, { ...grazing, annulusIndex: 0 })).toBe(false);

		// n = 1: no reflection, full transmission, no TIR, no angular deflection.
		const matched = spherePupilBounds({ radiusM: 1, index: 1, annulusCount: 2 });
		expect(matched.wavelengths[0]!.criticalB2OverR2).toBe(1);
		const matchedAnnulus = matched.wavelengths[0]!.annuli[1]!;
		expect(matchedAnnulus.branches.find((branch) => branch.name === 'entry-reflection')!.probabilityRange).toEqual([0, 0]);
		expect(matchedAnnulus.branches.find((branch) => branch.name === 'direct-transmission')!.probabilityRange).toEqual([1, 1]);
		expect(matchedAnnulus.branches.some((branch) => branch.name === 'tir-trapped')).toBe(false);
		expect(sphereTransmissionDeflection(0.5, 1)).toBeCloseTo(0, 15);
		expect(sphereEntryReflectionDeflection(0)).toBe(Math.PI);
		expect(sphereEntryReflectionDeflection(1)).toBe(0);

		// Dispersive inside launch: each wavelength has its own 1/n^2 critical value.
		const inside = spherePupilBounds({
			radiusM: 0.1,
			index: sphereNodes,
			annulusCount: 8,
			launch: 'inside',
		});
		for (const row of inside.wavelengths) {
			expect(row.criticalB2OverR2).toBeCloseTo(1 / (row.index * row.index), 15);
		}
		expect(inside.wavelengths[0]!.criticalB2OverR2).toBeLessThan(inside.wavelengths[7]!.criticalB2OverR2);
	});

	it('marks inside TIR beyond 1/n^2 and outside TIR for n below one', () => {
		const inside = spherePupilBounds({
			radiusM: 0.1,
			index: 1.5,
			annulusCount: 4,
			launch: 'inside',
		});
		const row = inside.wavelengths[0]!;
		const critical = 1 / 2.25;
		expect(row.criticalB2OverR2).toBeCloseTo(critical, 15);
		expect(row.annuli[0]!.support).toBe('transmits');
		expect(row.annuli[1]!.support).toBe('mixed');
		expect(row.annuli[1]!.tirOverlap).toEqual([critical, 0.5]);
		expect(row.annuli[2]!.support).toBe('tir-trapped');
		expect(row.annuli[3]!.support).toBe('tir-trapped');
		expect(row.annuli[0]!.branches.some((branch) => branch.name === 'tir-trapped')).toBe(false);
		expect(row.annuli[1]!.branches.some((branch) => branch.name === 'tir-trapped')).toBe(true);
		const trapped = row.annuli[3]!.branches.find((branch) => branch.name === 'tir-trapped')!;
		expect(trapped.probabilityRange).toEqual([1, 1]);
		expect(row.annuli[3]!.branches.find((branch) => branch.name === 'direct-transmission')).toBeUndefined();
		expect(sampleSpherePupilAnnulus(inside, 0, 0.875, 0.5)).toBeNull();
		const tirSample = sampleSpherePupilAnnulus(inside, 0, 0.875, 0.5, { includeTir: true })!;
		expect(tirSample.tir).toBe(true);
		expect(verifySpherePupilSample(inside, 0, tirSample)).toBe(true);

		const outsideLow = spherePupilBounds({ radiusM: 1, index: 0.5, annulusCount: 4 });
		const lowRow = outsideLow.wavelengths[0]!;
		expect(lowRow.criticalB2OverR2).toBe(0.25);
		expect(lowRow.annuli[1]!.support).toBe('tir-trapped');
		expect(lowRow.annuli[2]!.support).toBe('tir-trapped');
		expect(lowRow.annuli[1]!.branches.some((branch) => branch.name === 'tir-trapped')).toBe(true);
		expect(transmissionCriticalB2OverR2(0.5, 'outside')).toBe(0.25);
		expect(transmissionCriticalB2OverR2(0.5, 'inside')).toBe(1);
	});

	it('samples only surviving pupil points and verifies every sample lies in its annulus', () => {
		for (const launch of ['outside', 'inside'] as const) {
			const bounds = spherePupilBounds({
				radiusM: 0.1,
				index: sphereNodes,
				annulusCount: 16,
				launch,
			});
			const random = lcg(launch === 'outside' ? 11 : 29);
			for (const [wavelengthIndex, row] of bounds.wavelengths.entries()) {
				const survivingUpper = Math.min(1, row.criticalB2OverR2);
				for (let i = 0; i < 512; i++) {
					const sample = sampleSurvivingSpherePupil(bounds, wavelengthIndex, random())!;
					expect(sample).not.toBeNull();
					expect(sample.tir).toBe(false);
					expect(sample.withinAnnulus).toBe(true);
					expect(sample.b2OverR2).toBeLessThanOrEqual(survivingUpper + 1e-12);
					expect(verifySpherePupilSample(bounds, wavelengthIndex, sample)).toBe(true);
					expect(findSpherePupilAnnulus(bounds, wavelengthIndex, sample.b2OverR2)).not.toBeNull();
					const annulusSample = sampleSpherePupilAnnulus(
						bounds,
						wavelengthIndex,
						random(),
						random(),
						{ includeTir: true },
					)!;
					expect(verifySpherePupilSample(bounds, wavelengthIndex, annulusSample)).toBe(true);
				}
			}
		}
	});

	it('keeps branch probabilities conservative and deflection bounds fold-safe', () => {
		const bounds = spherePupilBounds({ radiusM: 1, index: 1.5, annulusCount: 8 });
		const random = lcg(41);
		for (let i = 0; i < 256; i++) {
			const b2 = random();
			const annulus = findSpherePupilAnnulus(bounds, 0, b2)!;
			const cos = Math.sqrt(Math.max(0, 1 - b2));
			const f = sphereFresnelReflectance(cos, 1.5);
			const entry = annulus.branches.find((branch) => branch.name === 'entry-reflection')!;
			expect(f).toBeGreaterThanOrEqual(entry.probabilityRange[0] - 1e-12);
			expect(f).toBeLessThanOrEqual(entry.probabilityRange[1] + 1e-12);
			const direct = annulus.branches.find((branch) => branch.name === 'direct-transmission')!;
			const pDirect = (1 - f) ** 2;
			expect(pDirect).toBeGreaterThanOrEqual(direct.probabilityRange[0] - 1e-12);
			expect(pDirect).toBeLessThanOrEqual(direct.probabilityRange[1] + 1e-12);
			const pOne = (1 - f) ** 2 * f;
			const internal = annulus.branches.find((branch) => branch.name === 'internal-reflection-1')!;
			expect(pOne).toBeGreaterThanOrEqual(internal.probabilityRange[0] - 1e-12);
			expect(pOne).toBeLessThanOrEqual(internal.probabilityRange[1] + 1e-12);
			const higher = annulus.branches.find((branch) => branch.name === 'higher-orders')!;
			expect((1 - f) * f ** 4).toBeLessThanOrEqual(higher.probabilityRange[1] + 1e-12);
			// Entry reflection + every transmitted order closes to 1.
			expect(f + (1 - f) ** 2 / (1 - f)).toBeCloseTo(1, 12);
		}
		expect(sphereFresnelReflectance(1, 1.5)).toBeCloseTo((0.5 / 2.5) ** 2, 15);
		expect(sphereFresnelReflectance(0, 1.5)).toBe(1);
		expect(sphereEntryReflectionDeflection(0)).toBeGreaterThan(
			sphereEntryReflectionDeflection(0.5),
		);
		expect(sphereEntryReflectionDeflection(0.5)).toBeGreaterThan(
			sphereEntryReflectionDeflection(1),
		);
		expect(sphereTransmissionDeflection(0, 1.5)).toBe(0);
		expect(sphereTransmissionDeflection(0.5, 1.5)).toBeGreaterThan(0);
		expect(sphereTransmissionDeflection(0.5, 1.5)).toBeGreaterThan(
			sphereTransmissionDeflection(0.25, 1.5),
		);
	});
});

describe('CP3C.2 rough-sheet bounce-tail residuals', () => {
	it('has zero tail at roughness zero and matches the uncapped law', () => {
		for (const cosine of [1, 0.5, 0.01, 0.001]) {
			const tail = roughSheetTail(cosine, 0);
			expect(tail.applicable).toBe(true);
			expect(tail.zeroTail).toBe(true);
			expect(tail.lostMass).toBe(0);
			expect(tail.lostTransmission).toBe(0);
			expect(tail.lostReflection).toBe(0);
			expect(tail.closedMass).toBeCloseTo(1, 12);
			expect(tail.residualBound).toBe(0);
			expect(tail.fresnel).toBeCloseTo(dielectricFresnel(cosine, 1, SHEET_IOR), 15);
			const closed = smoothSheetTransfer(cosine, 0, null, null);
			expect(tail.transmitProb).toBe(closed.transmitProb);
			expect(tail.reflectProb).toBe(closed.reflectProb);
			expect(roughSheetCloses(cosine, 0)).toBe(true);
		}
	});

	it('accounts for the exact 128-event lost mass at rough smooth-delta panes', () => {
		for (const roughness of [0.03, 0.04, 0.045]) {
			expect(isCappedRoughSheet(roughness)).toBe(true);
			for (const cosine of [1, 0.5, 0.01, 0.001]) {
				const tail = roughSheetTail(cosine, roughness);
				const closed = smoothSheetTransfer(cosine, roughness, null, null);
				const f = dielectricFresnel(cosine, 1, SHEET_IOR);
				const uncappedTransmit = (1 - f) / (1 + f);
				expect(tail.applicable).toBe(true);
				expect(tail.fresnel).toBeCloseTo(f, 15);
				expect(tail.transmitProb).toBe(closed.transmitProb);
				expect(tail.reflectProb).toBe(closed.reflectProb);
				expect(tail.closedMass).toBeCloseTo(closed.transmitProb + closed.reflectProb, 15);
				expect(tail.lostTransmission).toBeCloseTo(uncappedTransmit * f ** 128, 15);
				expect(tail.lostReflection).toBeCloseTo(uncappedTransmit * f ** 127, 15);
				expect(tail.lostTransmission + tail.lostReflection).toBeCloseTo((1 - f) * f ** 127, 15);
				expect(tail.lostMass).toBeGreaterThanOrEqual(0);
				expect(tail.residualBound).toBeGreaterThanOrEqual(tail.lostMass);
				expect(tail.closedMass + tail.lostMass).toBeCloseTo(1, 12);
				expect(tail.zeroTail).toBe(false);
				expect(roughSheetCloses(cosine, roughness)).toBe(true);
				expect(roughSheetTailBound(cosine, roughness)).toBe(tail.residualBound);
				expect(tail.lostMass).toBeLessThanOrEqual(ROUGH_SHEET_MAX_TAIL + 1e-12);
			}
		}
		// Grazing incidence retains a measurable tail; normal incidence is much smaller.
		expect(roughSheetTail(0.001, 0.04).lostMass).toBeGreaterThan(1e-4);
		expect(roughSheetTail(0.001, 0.04).lostMass).toBeLessThan(ROUGH_SHEET_MAX_TAIL);
		expect(roughSheetTail(0.001, 0.04).lostMass).toBeGreaterThan(
			roughSheetTail(1, 0.04).lostMass,
		);
		expect(ROUGH_SHEET_MAX_TAIL).toBeGreaterThan(0.002);
		expect(ROUGH_SHEET_MAX_TAIL).toBeLessThan(0.003);
	});

	it('refuses the tail bound outside the smooth-delta rough regime', () => {
		expect(isCappedRoughSheet(0)).toBe(false);
		expect(isCappedRoughSheet(0.05)).toBe(false);
		expect(isCappedRoughSheet(-0.01)).toBe(false);
		const above = roughSheetTail(0.5, 0.05);
		expect(above.applicable).toBe(false);
		expect(above.zeroTail).toBe(false);
		expect(above.residualBound).toBe(1);
		expect(roughSheetCloses(0.5, 0.05)).toBe(false);
		const grazingZero = roughSheetTail(0, 0);
		expect(grazingZero.applicable).toBe(false);
		expect(grazingZero.zeroTail).toBe(true);
		expect(grazingZero.residualBound).toBe(0);
		expect(smoothSheetTransfer(0.5, 0.045, null, null).smooth).toBe(true);
		expect(smoothSheetTransfer(0.5, 0.05, null, null).smooth).toBe(false);
	});
});
