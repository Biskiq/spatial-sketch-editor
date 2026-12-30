import { describe, expect, it } from 'vitest';
import { buildEastCohortScene, buildEastRig } from './c2-fixture';
import { drainSteps } from '$lib/render/optics/cooperative';
import { gatherSheetsSteps, gatheredSheetPathsForSource } from '$lib/render/g4/receiver-gather';
import {
	clipAffinePolygonBySupportPlanes,
	clipSegmentToSupportPlanes,
	planarPrefixId,
	pointInSheetSupport,
	raySheetSupportHit,
	sheetSupportPlanes,
} from '$lib/render/g4/planar-support';
import { poly2SignedArea } from '$lib/render/g4/planar-words';
import type { Vec3 } from '$lib/render/atmosphere/types';

describe('CP3C.2 shared planar aperture support and prefixes', () => {
	it('shares the same sheet support and source prefix between forward dispatch and reverse gather', async () => {
		const scene = await buildEastCohortScene({ paneRoughness: 0.04, blockRoughness: 0.03 });
		try {
			const rig = buildEastRig(scene.scene, 'rgb-control');
			const apertures = rig.dispatch.apertures!;
			const pane = apertures.byPath.get(scene.panePath)!;
			expect(pane.eligibility).toEqual({ eligible: true, roughness: 0.04 });
			expect(pane.corners).toHaveLength(4);
			const sheetEntries = rig.dispatch.entries.filter((entry) => entry.sheet?.path === scene.panePath);
			expect(sheetEntries.length).toBeGreaterThan(0);
			for (const entry of sheetEntries) {
				expect(entry.aperturePrefixId).toBe(planarPrefixId('sun', scene.panePath));
				expect(entry.wordPrefixId).toBe(planarPrefixId('sun', scene.panePath, entry.solid.occurrencePath));
				expect(apertures.prefixes.get(entry.aperturePrefixId)).toMatchObject({
					sourceId: 'sun',
					sheetPath: scene.panePath,
					solidPath: null,
					dependsOn: ['sun', scene.panePath],
				});
			}
			const gather = drainSteps(gatherSheetsSteps(scene.scene, [{ sourceId: 'sun' }]));
			expect(gather.byPath.has(scene.panePath)).toBe(true);
			const reverse = gather.supports!.get(scene.panePath)!;
			expect(reverse.corners).toEqual(pane.corners);
			expect(reverse.eligibility).toEqual(pane.eligibility);
			expect(gather.apertures!.byPath.get(scene.panePath)).toBe(reverse);
			const forwardPrefix = apertures.prefixes.get(planarPrefixId('sun', scene.panePath))!;
			const reversePrefix = gather.apertures!.prefixes.get(planarPrefixId('sun', scene.panePath))!;
			expect(reversePrefix).toEqual(forwardPrefix);
			expect(reversePrefix).toMatchObject({
				sourceId: 'sun',
				sheetPath: scene.panePath,
				solidPath: null,
				dependsOn: ['sun', scene.panePath],
			});
			// Reverse production dispatch consumes the shared prefix paths, not a private list.
			expect(gatheredSheetPathsForSource(gather, 'sun')).toContain(scene.panePath);
			expect(gatheredSheetPathsForSource(gather, 'sky')).toEqual([]);
		} finally {
			scene.dispose();
		}
	});

	it('keeps shared source-sheet prefixes for rough gather sheets outside planar eligibility', async () => {
		const scene = await buildEastCohortScene({ paneRoughness: 0.2 });
		try {
			const gather = drainSteps(gatherSheetsSteps(scene.scene, [{ sourceId: 'sun' }]));
			const support = gather.apertures!.byPath.get(scene.panePath)!;
			expect(support.eligibility.eligible).toBe(false);
			expect(gather.byPath.has(scene.panePath)).toBe(true);
			expect(gather.apertures!.prefixes.get(planarPrefixId('sun', scene.panePath))).toMatchObject({
				sourceId: 'sun',
				sheetPath: scene.panePath,
				stage: 'source-sheet',
			});
			expect(gatheredSheetPathsForSource(gather, 'sun')).toContain(scene.panePath);
		} finally {
			scene.dispose();
		}
	});

	it('clips launch polygons, segments and rays against the same frozen support', async () => {
		const scene = await buildEastCohortScene({ paneRoughness: 0.04 });
		try {
			const rig = buildEastRig(scene.scene, 'rgb-control');
			const support = rig.dispatch.apertures!.byPath.get(scene.panePath)!;
			const { sheet } = support;
			const planes = sheetSupportPlanes(sheet);
			const centre = sheet.centre;
			// Local (u, v) launch patch p(u,v) = centre + u*sheet.u + v*sheet.v.
			const clipped = clipAffinePolygonBySupportPlanes(
				[
					[-2, -2],
					[2, -2],
					[2, 2],
					[-2, 2],
				],
				planes,
				centre,
				sheet.u,
				sheet.v,
			);
			// Local launch-patch area is 2x2; the world area is that times |u x v|.
			expect(Math.abs(poly2SignedArea(clipped))).toBeCloseTo(4, 10);
			expect(Math.abs(poly2SignedArea(clipped)) * Math.hypot(sheet.u[1], sheet.u[2]) * Math.hypot(sheet.v[1], sheet.v[2])).toBeCloseTo(sheet.area, 10);
			// Sliver crossing the +u edge stays a small positive clipped piece.
			const sliver = clipAffinePolygonBySupportPlanes(
				[
					[0.98, 0],
					[1.02, 0],
					[1.02, 0.02],
					[0.98, 0.02],
				],
				planes,
				centre,
				sheet.u,
				sheet.v,
			);
			const sliverArea = Math.abs(poly2SignedArea(sliver));
			expect(sliverArea).toBeGreaterThan(0);
			expect(sliverArea).toBeLessThan(0.001 * sheet.area);
			// Segment through the centre enters and leaves at the support half edges.
			const a: Vec3 = [centre[0] + 2 * sheet.u[0], centre[1] + 2 * sheet.u[1], centre[2] + 2 * sheet.u[2]];
			const b: Vec3 = [centre[0] - 2 * sheet.u[0], centre[1] - 2 * sheet.u[1], centre[2] - 2 * sheet.u[2]];
			const span = clipSegmentToSupportPlanes(planes, a, b);
			expect(span).not.toBeNull();
			expect(span![0]).toBeCloseTo(0.25, 10);
			expect(span![1]).toBeCloseTo(0.75, 10);
			// Outside segment is empty.
			const c: Vec3 = [a[0] + 2 * sheet.u[0], a[1] + 2 * sheet.u[1], a[2] + 2 * sheet.u[2]];
			expect(clipSegmentToSupportPlanes(planes, a, c)).toBeNull();
			// Ray from the interior-side point to the centre hits; point behind is outside.
			const at: Vec3 = [
				centre[0] - 2 * sheet.normal[0] + 0.5 * sheet.u[0] - 0.25 * sheet.v[0],
				centre[1] - 2 * sheet.normal[1] + 0.5 * sheet.u[1] - 0.25 * sheet.v[1],
				centre[2] - 2 * sheet.normal[2] + 0.5 * sheet.u[2] - 0.25 * sheet.v[2],
			];
			const direction = [
				centre[0] - at[0],
				centre[1] - at[1],
				centre[2] - at[2],
			] as Vec3;
			const hit = raySheetSupportHit(support, at, direction);
			expect(hit).not.toBeNull();
			expect(hit!.t).toBeCloseTo(1, 10);
			expect(pointInSheetSupport(support, hit!.point)).toBe(true);
			expect(pointInSheetSupport(support, c)).toBe(false);
		} finally {
			scene.dispose();
		}
	});
});
