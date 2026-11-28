/**
 * SL3b N8 — V3c's `regionSectionOf` line equals the Section's Region cut.
 *
 * The editor's roof-local section chooses a plan line through the ridge (gable)
 * or high eave (shed); evaluating `layout.section@1` at the same line must put
 * the same joint plan points and underside heights on the cut. This is the one
 * place the editor's authored-form reading and the compiled Section meet.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { LAYOUT_SLICE_CONTACT_METERS } from '@portfolio/layout-core/room';
import {
	planCreateRegion,
	planSetRegionForm,
} from '@portfolio/layout-core/room';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { evaluateLayoutSection } from '@portfolio/layout-core/world';

import { regionSectionOf } from '$lib/authoring/adapters/layout/region-section';
import { captureFor } from '../../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const CAPTURE = captureFor('sl3b-n8-differential');

function gableDocument(): { document: LayoutDocumentWallFirst; regionId: string } {
	const chain = planWallChain({
		baseline: createEmptyWallFirstLayoutDocument(),
		points: [
			[0, 0],
			[8, 0],
			[8, 8],
			[0, 8],
		],
		close: true,
		capture: CAPTURE,
		levelId: 'floor',
		height: 3,
	});
	if (chain.kind !== 'success') throw new Error(JSON.stringify(chain.rejection));
	const created = planCreateRegion({
		baseline: chain.document,
		capture: CAPTURE,
		intent: {
			role: 'overhead',
			thickness: 0.2,
			elevation: 3,
			footprint: [
				[0.5, 0.5],
				[7.5, 0.5],
				[7.5, 7.5],
				[0.5, 7.5],
			],
		},
	});
	if (created.kind !== 'success') throw new Error(JSON.stringify(created.rejection));
	const formed = planSetRegionForm(created.document, created.regionId, {
		kind: 'gable',
		rise: 1.5,
		azimuth: 0,
	});
	if (formed.kind !== 'success') throw new Error(JSON.stringify(formed.rejection));
	return { document: formed.document, regionId: created.regionId };
}

describe('N8 — V3c roof section vs the Section Region cut', () => {
	it('matches the low eave, ridge and high eave point and underside height', () => {
		const { document, regionId } = gableDocument();
		const region = document.regions?.find((entry) => entry.id === regionId);
		if (region === undefined) throw new Error('region missing from the planned document');
		const roofSection = regionSectionOf(region, 0);
		if (roofSection === null) throw new Error('V3c refused the gable section');
		const joints = [roofSection.low, roofSection.ridge, roofSection.high].filter(
			(joint): joint is NonNullable<typeof joint> => joint !== null,
		);
		expect(joints.length).toBeGreaterThanOrEqual(3);

		const anchor: LayoutVec2 = [
			(roofSection.low.point[0] + roofSection.high.point[0]) / 2,
			(roofSection.low.point[1] + roofSection.high.point[1]) / 2,
		];
		const direction = roofSection.direction;
		const normal: LayoutVec2 = [-direction[1], direction[0]];
		// origin = anchor + ε·normal makes L_ε exactly V3c's line through q.
		const origin: LayoutVec2 = [
			anchor[0] + normal[0] * LAYOUT_SLICE_CONTACT_METERS,
			anchor[1] + normal[1] * LAYOUT_SLICE_CONTACT_METERS,
		];
		const compiled = compileWallFirstLayoutGeometry(document).geometry;
		const result = evaluateLayoutSection(
			compiled,
			{
				origin,
				along: direction,
				normal,
				halfLength: 6,
				depthMeters: 20,
				datumMeters: 0,
				sourceKindFilter: null,
				reveal: [],
			},
			{ generationId: 'n8' },
		);
		if (result.kind !== 'evaluated') throw new Error(JSON.stringify(result));
		const cut = result.section.streams.cut.filter(
			(fragment) => fragment.ref.sourceId === regionId && fragment.geometry.kind === 'polygon',
		);
		expect(cut.length).toBeGreaterThan(0);
		const vertices: Array<{ u: number; v: number }> = [];
		for (const fragment of cut) {
			if (fragment.geometry.kind !== 'polygon') continue;
			for (const [u, v] of fragment.geometry.polygon) vertices.push({ u, v });
		}
		const tangent: LayoutVec2 = [direction[0], direction[1]];
		for (const joint of joints) {
			const relative: LayoutVec2 = [joint.point[0] - anchor[0], joint.point[1] - anchor[1]];
			const u = relative[0] * tangent[0] + relative[1] * tangent[1];
			const atLine: LayoutVec2 = [
				origin[0] + direction[0] * u - normal[0] * LAYOUT_SLICE_CONTACT_METERS,
				origin[1] + direction[1] * u - normal[1] * LAYOUT_SLICE_CONTACT_METERS,
			];
			expect(atLine[0]).toBeCloseTo(joint.point[0], 9);
			expect(atLine[1]).toBeCloseTo(joint.point[1], 9);
			const match = vertices.find((vertex) => Math.abs(vertex.u - u) <= 1e-7);
			expect(match, `${joint.id} at u=${u}`).toBeDefined();
			expect(match!.v).toBeCloseTo(joint.height, 9);
		}
	});
});
