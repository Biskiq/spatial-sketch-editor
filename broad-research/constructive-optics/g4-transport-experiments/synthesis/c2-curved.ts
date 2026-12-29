// CP3C.2 curved-transport evidence: conservative true-sphere pupil bounds and
// the exact rough-sheet bounce-tail residual at the 128-event cap.
// Run from apps/editor:
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-curved.ts
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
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
} from '../../../../apps/editor/src/lib/render/g4/sphere-pupil-bounds';
import {
	ROUGH_SHEET_MAX_TAIL,
	isCappedRoughSheet,
	roughSheetTail,
} from '../../../../apps/editor/src/lib/render/g4/rough-sheet-tail';
import { dielectricFresnel, SHEET_IOR } from '../../../../apps/editor/src/lib/render/optical/sheet-optics';
import { smoothSheetTransfer } from '../../../../apps/editor/src/lib/render/g4/planar-sheet';

const WAVELENGTHS = [405, 455, 505, 555, 605, 655, 705, 755];
const nodes = WAVELENGTHS.map((wavelengthNm) => {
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

const sphereRows: Record<string, unknown>[] = [];
for (const launch of ['outside', 'inside'] as const) {
	const bounds = spherePupilBounds({
		radiusM: 0.1,
		index: nodes,
		annulusCount: 8,
		launch,
	});
	const random = lcg(launch === 'outside' ? 8101 : 8201);
	let samples = 0;
	let verified = 0;
	for (const [wavelengthIndex, row] of bounds.wavelengths.entries()) {
		assert.equal(row.wavelengthNm, nodes[wavelengthIndex]!.wavelengthNm);
		assert.ok(spherePupilAnnuliCoverPupil(bounds, wavelengthIndex), 'annuli do not cover [0, 1]');
		for (const annulus of row.annuli) {
			const names = annulus.branches.map((branch) => branch.name);
			if (launch === 'outside') assert.ok(names.includes('entry-reflection'));
			assert.ok(names.includes('direct-transmission') || annulus.support === 'tir-trapped');
			assert.ok(names.includes('higher-orders') || annulus.support === 'tir-trapped');
			if (annulus.support !== 'transmits' && launch === 'inside') {
				assert.ok(names.includes('tir-trapped'), 'TIR branch missing');
			}
			for (const branch of annulus.branches) {
				assert.ok(branch.probabilityRange[0] >= 0 && branch.probabilityRange[1] <= 1);
				assert.ok(branch.probabilityRange[0] <= branch.probabilityRange[1]);
				assert.ok(branch.deflectionRadRange[0] >= 0);
				assert.ok(branch.deflectionRadRange[1] <= 2 * Math.PI + 1e-12);
				if (branch.name.startsWith('internal-reflection')) {
					assert.deepEqual(branch.deflectionRadRange, [0, 2 * Math.PI]);
				}
			}
		}
		for (let i = 0; i < 512; i++) {
			const sample = sampleSurvivingSpherePupil(bounds, wavelengthIndex, random());
			assert.ok(sample, 'no surviving sample');
			assert.equal(sample.tir, false);
			assert.ok(verifySpherePupilSample(bounds, wavelengthIndex, sample), 'sample failed verification');
			assert.ok(findSpherePupilAnnulus(bounds, wavelengthIndex, sample.b2OverR2));
			samples += 1;
			verified += 1;
			const all = sampleSpherePupilAnnulus(bounds, wavelengthIndex, random(), random(), {
				includeTir: true,
			});
			assert.ok(all && verifySpherePupilSample(bounds, wavelengthIndex, all));
		}
		sphereRows.push({
			launch,
			wavelengthNm: row.wavelengthNm,
			index: row.index,
			criticalB2OverR2: row.criticalB2OverR2,
			annulusCount: row.annuli.length,
			annuli: row.annuli.map((annulus) => ({
				bounds: [annulus.b2OverR2Lower, annulus.b2OverR2Upper],
				support: annulus.support,
				tirOverlap: annulus.tirOverlap,
				fresnelRange: annulus.fresnelRange,
				branches: annulus.branches.map((branch) => ({
					name: branch.name,
					probabilityRange: branch.probabilityRange,
					upperBound: branch.probabilityIsUpperBound,
					deflectionRadRange: branch.deflectionRadRange,
				})),
			})),
		});
	}
	assert.equal(verified, samples);
	console.log(
		`${launch}: ${bounds.wavelengths.length} wavelengths, ${samples} surviving samples verified`,
	);
}

// Boundary and analytic checks.
assert.equal(sphereFresnelReflectance(1, 1.5), (0.5 / 2.5) ** 2);
assert.equal(sphereFresnelReflectance(0, 1.5), 1);
assert.equal(sphereEntryReflectionDeflection(0), Math.PI);
assert.equal(sphereEntryReflectionDeflection(1), 0);
assert.equal(sphereTransmissionDeflection(0, 1.5), 0);
assert.equal(transmissionCriticalB2OverR2(1.5, 'inside'), 1 / 2.25);
assert.equal(transmissionCriticalB2OverR2(1.5, 'outside'), 1);
assert.equal(spherePupilBounds({ radiusM: 1, index: 1, annulusCount: 2 }).wavelengths[0]!.criticalB2OverR2, 1);

const tailRows: Record<string, unknown>[] = [];
for (const roughness of [0, 0.03, 0.04, 0.045]) {
	for (const cosine of [1, 0.5, 0.01, 0.001]) {
		const tail = roughSheetTail(cosine, roughness);
		const closed = smoothSheetTransfer(cosine, roughness, null, null);
		const f = dielectricFresnel(cosine, 1, SHEET_IOR);
		assert.equal(tail.applicable, true);
		assert.equal(tail.transmitProb, closed.transmitProb);
		assert.equal(tail.reflectProb, closed.reflectProb);
		assert.equal(tail.closedMass, closed.transmitProb + closed.reflectProb);
		if (roughness === 0) {
			assert.equal(tail.zeroTail, true);
			assert.equal(tail.lostMass, 0);
			assert.equal(tail.residualBound, 0);
			assert.ok(Math.abs(tail.closedMass - 1) <= 1e-12);
		} else {
			assert.equal(isCappedRoughSheet(roughness), true);
			assert.ok(Math.abs(tail.closedMass + tail.lostMass - 1) <= 1e-12);
			assert.ok(Math.abs(tail.lostTransmission - ((1 - f) / (1 + f)) * f ** 128) <= 1e-15);
			assert.ok(Math.abs(tail.lostReflection - ((1 - f) / (1 + f)) * f ** 127) <= 1e-15);
			assert.ok(Math.abs(tail.lostMass - (1 - f) * f ** 127) <= 1e-12);
			assert.ok(tail.residualBound >= tail.lostMass);
			assert.equal(tail.zeroTail, false);
		}
		tailRows.push({
			roughness,
			cosTheta: cosine,
			fresnel: tail.fresnel,
			closedMass: tail.closedMass,
			lostMass: tail.lostMass,
			lostTransmission: tail.lostTransmission,
			lostReflection: tail.lostReflection,
			residualBound: tail.residualBound,
			zeroTail: tail.zeroTail,
		});
	}
}
assert.equal(roughSheetTail(0.5, 0.05).applicable, false);
assert.equal(roughSheetTail(0.5, 0.05).residualBound, 1);
assert.ok(roughSheetTail(0.001, 0.04).lostMass > 1e-4);
assert.ok(ROUGH_SHEET_MAX_TAIL > 0.002 && ROUGH_SHEET_MAX_TAIL < 0.003);
assert.ok(tailRows.every((row) => (row.lostMass as number) <= ROUGH_SHEET_MAX_TAIL + 1e-12));

const result = {
	contract: 'g4-cp3c2-curved-transport-evidence/v1',
	commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
	sphere: {
		radiusM: 0.1,
		annulusCount: 8,
		launch: ['outside', 'inside'],
		wavelengths: WAVELENGTHS,
		rows: sphereRows,
		checks: [
			'closed b^2/R^2 annuli cover [0, 1] with no gaps',
			'all refraction, reflection, internal orders, higher orders, TIR and fold-safe full-circle bounds are carried',
			'512 samples per wavelength and launch remain inside a verified annulus',
			'outside n >= 1 has no TIR; inside transmission is bounded by 1/n^2',
		],
	},
	roughTail: {
		tailOrders: 128,
		maxTailBound: ROUGH_SHEET_MAX_TAIL,
		rows: tailRows,
		checks: [
			'roughness 0 closes to 1 with zero lost mass',
			'0 < roughness <= 0.045 closes with lost mass (1 - F) F^127 split by branch',
			'above 0.045 the capped smooth-delta tail is not applicable and the conservative bound is 1',
		],
	},
};
writeFileSync(
	new URL('./c2-curved-result.json', import.meta.url),
	`${JSON.stringify(result, null, 2)}\n`,
);
console.log(
	JSON.stringify(
		{
			sphereRows: sphereRows.length,
			tailRows: tailRows.length,
			maxTailBound: ROUGH_SHEET_MAX_TAIL,
			grazing04: roughSheetTail(0.001, 0.04),
			normal04: roughSheetTail(1, 0.04),
			insideCritical: {
				min: Math.min(...nodes.map((node) => 1 / (node.index * node.index))),
				max: Math.max(...nodes.map((node) => 1 / (node.index * node.index))),
			},
		},
		null,
		2,
	),
);
