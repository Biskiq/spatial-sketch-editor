/**
 * D8c.2 qualified fixture verification facts.
 *
 * These values are generated from the shipped production GLBs by
 * `assets-source/pipeline/build-fixtures.mjs` and recorded in
 * `assets-source/models/fixtures-production.json`; `fixture-catalogue.test.ts`
 * keeps this inventory, that record and the actual bytes in agreement.
 */

/**
 * A qualified curated fixture's recorded admission facts.
 *
 * The production GLB pivot is the mount datum, so `mountDatum` is the asset
 * frame origin. `emitterAnchor` is the accepted D8c.1 probe anchor transformed
 * by `-mountSource`; it is the template light's frame-local position. A point
 * fixture has no beam axis. `emitter` repeats the calibrated Scene light the
 * template carries; shadow is off, as E9 requires.
 */
export type CuratedFixtureVerification = {
	assetId: string;
	mount: 'ceiling' | 'wall';
	verificationId: string;
	/** The production asset frame's mount datum; always the origin after ingestion. */
	mountDatum: readonly [number, number, number];
	contactMinY: number;
	/** The body's measured top above the mount datum (0 for a hanging fixture). */
	contactMaxY: number;
	/** Measured contact rectangle in mount-frame (u, v) within ±10 mm of the datum. */
	contact: {
		readonly width: number;
		readonly depth: number;
		readonly outline: readonly (readonly [number, number])[];
	};
	/** Conservative body plan footprint in local X/Z around the mount datum. */
	footprint: {
		readonly width: number;
		readonly depth: number;
		readonly outline: readonly (readonly [number, number])[];
	};
	emitterAnchor: readonly [number, number, number];
	beamAxis: readonly [number, number, number] | null;
	emitter: {
		readonly light: 'point' | 'spot';
		readonly color: string;
		readonly intensity: number;
		readonly range: number;
		readonly castShadow: false;
		readonly angle?: number;
		readonly penumbra?: number;
	};
};

/** The two D8c.2 fixture admissions, append-only by asset id. */
export const CURATED_FIXTURE_VERIFICATIONS: readonly CuratedFixtureVerification[] = [
	{
		assetId: 'fixture-hanging-industrial',
		mount: 'ceiling',
		verificationId: 'd8c2-hanging-industrial-production-v1',
		mountDatum: [0, 0, 0],
		contactMinY: -1.3553501134738326,
		contactMaxY: 0,
		contact: {
			width: 0.006452669383889825,
			depth: 0.005294497956012164,
			outline: [
				[-0.003226272788097531, -0.0026474007906458746],
				[0.003226396595792294, -0.0026474007906458746],
				[0.003226396595792294, 0.0026470971653662894],
				[-0.003226272788097531, 0.0026470971653662894],
			],
		},
		footprint: {
			width: 0.5496764323237942,
			depth: 0.5496764323237942,
			outline: [
				[-0.2748381542580497, -0.27483836797453687],
				[0.27483827806574446, -0.27483836797453687],
				[0.27483827806574446, 0.2748380643492573],
				[-0.2748381542580497, 0.2748380643492573],
			],
		},
		emitterAnchor: [0, -1.07433720549196, 0],
		beamAxis: null,
		emitter: {
			light: 'point',
			color: '#ffd6a5',
			intensity: Math.PI,
			range: 6,
			castShadow: false,
		},
	},
	{
		assetId: 'fixture-lantern-chandelier-01',
		mount: 'ceiling',
		verificationId: 'd8c2-lantern-chandelier-01-production-v1',
		mountDatum: [0, 0, 0],
		contactMinY: -0.8775878466629905,
		contactMaxY: 0,
		contact: {
			width: 0.13830572344638456,
			depth: 0.13659163237346267,
			outline: [
				[-0.07114726389780153, -0.07844418316755848],
				[0.06715845954858303, -0.07844418316755848],
				[0.06715845954858303, 0.0581474492059042],
				[-0.07114726389780153, 0.0581474492059042],
			],
		},
		footprint: {
			width: 0.5792020866095106,
			depth: 0.574595466851033,
			outline: [
				[-0.2865603029526565, -0.2957855746794506],
				[0.29264178365685406, -0.2957855746794506],
				[0.29264178365685406, 0.2788098921715824],
				[-0.2865603029526565, 0.2788098921715824],
			],
		},
		emitterAnchor: [-0.000171796309850642, -0.5283292379478954, -0.009521324392462536],
		beamAxis: null,
		emitter: {
			light: 'point',
			color: '#ffd6a5',
			intensity: Math.PI / 2,
			range: 6,
			castShadow: false,
		},
	},
	{
		assetId: 'fixture-modern-ceiling-lamp-01',
		mount: 'ceiling',
		verificationId: 'p8-modern-ceiling-lamp-01-production-v1',
		mountDatum: [0, 0, 0],
		contactMinY: -0.9515514969825745,
		contactMaxY: 0,
		contact: {
			width: 0.119412206048535,
			depth: 0.11952836578204525,
			outline: [
				[-0.05780312199772209, -0.05886511487613581],
				[0.061609084050812904, -0.05886511487613581],
				[0.061609084050812904, 0.06066325090590943],
				[-0.05780312199772209, 0.06066325090590943],
			],
		},
		footprint: {
			width: 0.4316786096574593,
			depth: 0.4316786096574593,
			outline: [
				[-0.21451712246973548, -0.21372055961198524],
				[0.21716148718772382, -0.21372055961198524],
				[0.21716148718772382, 0.21795805004547406],
				[-0.21451712246973548, 0.21795805004547406],
			],
		},
		emitterAnchor: [0, -0.7526436614990235, 0.002],
		beamAxis: null,
		emitter: {
			light: 'point',
			color: '#ffd6a5',
			intensity: Math.PI,
			range: 6,
			castShadow: false,
		},
	},
];

export function curatedFixtureVerification(
	assetId: string,
): CuratedFixtureVerification | undefined {
	return CURATED_FIXTURE_VERIFICATIONS.find((record) => record.assetId === assetId);
}
