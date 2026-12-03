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
];

export function curatedFixtureVerification(
	assetId: string,
): CuratedFixtureVerification | undefined {
	return CURATED_FIXTURE_VERIFICATIONS.find((record) => record.assetId === assetId);
}
