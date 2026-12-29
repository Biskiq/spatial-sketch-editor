// Development witness. Compare transfer at the helper boundary, before scene eligibility or WGSL.
import { strict as assert } from 'node:assert';
import { scatterForwardSheet } from '../../../../apps/editor/src/lib/render/g4/forward-scattering';
import { isPlanarSheetEligible, smoothSheetTransfer } from '../../../../apps/editor/src/lib/render/g4/planar-words';
import {
	dielectricFresnel,
	sheetAt,
} from '../../../../apps/editor/src/lib/render/optical/sheet-optics';
import type { OpticalHit } from '../../../../apps/editor/src/lib/render/optics/types';

const white = [1, 1, 1] as const;
function near(a: number, b: number) {
	assert(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);
}

// With r=0 the sampler returns the discrete probability separately. Use RGB to
// isolate sheet transfer from spectral conversion. Force T and recover its mass.
function zeroRoughness(c: number, filtered: boolean) {
	const hit = {
		normal: [0, 0, 1],
		mediumInterface: {
			kind: 'thin-sheet',
			roughness: 0,
			transmission: filtered ? [12 / 13, 12 / 13, 12 / 13] : [0.5, 0.5, 0.5],
			sheetColour: filtered ? white : undefined,
		},
	} as OpticalHit;
	const sample = scatterForwardSheet(hit, [Math.sqrt(1 - c * c), 0, -c], null, 1 - 1e-10);
	assert(sample.outcome === 'transmit');
	const point = sample.probability * sample.weight[0];
	near(point, filtered ? sheetAt(c).transmitted : 0.5);
	const planar = smoothSheetTransfer(c, 0, filtered ? white : null, null).transmitWeight[0];
	return { point, planar };
}

for (const c of [1, 0.5, 0.01, 0.001]) {
	const f = dielectricFresnel(c);
	let inside = 1 - f;
	let back = f;
	let through = 0;
	// Enumerate all admitted exit orders independently of the closed form.
	for (let i = 1; i < 128; i++) {
		if (i % 2) through += inside * (1 - f);
		else back += inside * (1 - f);
		inside *= f;
	}
	near(through + back + inside, 1);
	for (const r of [0.03, 0.04, 0.045]) {
		const sheet = smoothSheetTransfer(c, r, white, null);
		assert(sheet.smooth);
		near(sheet.transmitWeight[0], through);
		near(sheet.reflectProb, back);
	}
	assert(!smoothSheetTransfer(c, 0.05, white, null).smooth);
	console.log({ c, TT: (1 - f) ** 2, through, back, inside, filteredZero: zeroRoughness(c, true) });
}
const syntheticConstant = {
	kind: 'thin-sheet' as const,
	roughness: 0,
	transmission: [0.5, 0.5, 0.5] as [number, number, number],
} as OpticalHit['mediumInterface'];
console.log('Synthetic constant transmission, r=0', {
	...zeroRoughness(1, false),
	eligibleForPlanarWord: isPlanarSheetEligible(syntheticConstant),
	policy: 'refused by production planar eligibility; point/general sheet law keeps 0.5',
});
