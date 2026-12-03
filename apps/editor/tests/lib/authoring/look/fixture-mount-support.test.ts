/**
 * T2 P8 — ceiling mount evidence from the real compiled surface stage.
 *
 * The witness is built from the same compiled Layout the Stage renders. The
 * cases cover a flat soffit, a canopy over the soffit edge, a gabled patch, a
 * body that reaches a lower floor, and the Stage pointer seam. The one shared
 * predicate, not this evidence builder, decides admission.
 */
import { describe, expect, it } from 'vitest';
import {
	compileWallFirstLayoutGeometry,
	type CompiledLayoutGeometry,
} from '@portfolio/layout-core/geometry';
import {
	createEmptyWallFirstLayoutDocument,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import { planCreateRegion } from '@portfolio/layout-core/room';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { curatedFixtureVerification } from '$lib/content/fixture-verifications';
import {
	ceilingFixtureMountWitness,
	fixtureMountEvidenceAtPointer,
} from '$lib/authoring/look/fixture-mount-support';
import type { ArmedFixtureMount } from '$lib/authoring/adapters/scene/group-copy-arm';
import type {
	GroupCopyPointer,
} from '$lib/authoring/adapters/scene/group-copy-contract';
import type { StageAdapterContext } from '$lib/authoring/stage/stage-adapter-host';

function supportedLayout(elevation = 0): LayoutDocumentWallFirst {
	const empty = createEmptyWallFirstLayoutDocument();
	const planned = planWallChain({
		baseline: { ...empty, levels: [{ ...empty.levels[0]!, elevation }] },
		points: [
			[0, 0],
			[7, 0],
			[7, 6],
			[0, 6],
		],
		close: true,
		capture: freshCapture(),
		levelId: empty.levels[0]!.id,
	});
	if (planned.kind !== 'success') throw new Error('the support enclosure was refused');
	return planned.document;
}

function withOverhead(): LayoutDocumentWallFirst {
	const planned = planCreateRegion({
		baseline: supportedLayout(),
		capture: freshCapture(),
		intent: {
			role: 'overhead',
			footprint: [
				[2.5, 2.5],
				[3.5, 2.5],
				[3.5, 3.5],
				[2.5, 3.5],
			],
			elevation: 2.2,
			thickness: 0.2,
		},
	});
	if (planned.kind !== 'success') throw new Error('the overhead fixture was refused');
	return planned.document;
}

function withRotatedOverhead(): LayoutDocumentWallFirst {
	const planned = planCreateRegion({
		baseline: supportedLayout(),
		capture: freshCapture(),
		intent: {
			role: 'overhead',
			footprint: [
				[2.6, 3],
				[3, 2.6],
				[3.4, 3],
				[3, 3.4],
			],
			elevation: 2.2,
			thickness: 0.2,
		},
	});
	if (planned.kind !== 'success') throw new Error('the rotated overhead was refused: ');
	return planned.document;
}

function withRaisedFloor(): LayoutDocumentWallFirst {
	const planned = planCreateRegion({
		baseline: withOverhead(),
		capture: freshCapture(),
		intent: {
			role: 'floor',
			footprint: [
				[2.5, 2.5],
				[3.5, 2.5],
				[3.5, 3.5],
				[2.5, 3.5],
			],
			elevation: 1,
			thickness: 0.1,
		},
	});
	if (planned.kind !== 'success') throw new Error('the raised floor was refused');
	return planned.document;
}

function gabledLayout(): LayoutDocumentWallFirst {
	const flat = withOverhead();
	return {
		...flat,
		regions: flat.regions.map((region) =>
			region.role === 'overhead'
				? { ...region, form: { kind: 'gable', rise: 0.2, azimuth: 0, ridgeOffset: 0 } }
				: region,
		),
	};
}

function ceilingFacts(): ArmedFixtureMount {
	const verification = curatedFixtureVerification('fixture-hanging-industrial');
	if (verification === undefined) throw new Error('the shipped ceiling fixture has no verification');
	return {
		id: verification.assetId,
		mount: 'ceiling',
		footprint: {
			width: verification.footprint.width,
			depth: verification.footprint.depth,
			outline: verification.footprint.outline,
		},
		body: { minY: verification.contactMinY, maxY: verification.contactMaxY },
	};
}

function snapshot(layout: LayoutDocumentWallFirst): {
	readonly geometry: CompiledLayoutGeometry;
	readonly sourceContentId: string;
	readonly revisionId: string;
} {
	return {
		geometry: compileWallFirstLayoutGeometry(layout).geometry,
		sourceContentId: 'source-p8',
		revisionId: 'revision-p8',
	};
}

function ceilingEvidence(layout: LayoutDocumentWallFirst, point: readonly [number, number, number]) {
	return ceilingFixtureMountWitness({ facts: ceilingFacts(), snapshot: snapshot(layout), point });
}

describe('ceiling fixture mount evidence', () => {
	it('certifies the canopy on a flat soffit and reads its own frame', () => {
		const evidence = ceilingEvidence(withOverhead(), [3, 2.1, 3]);
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		expect(evidence.witness.basis).toBe('overhead');
		expect(evidence.witness.frame.origin).toEqual([3, 2.2, 3]);
		expect(evidence.witness.facets.length).toBeGreaterThan(0);
		// The body descends 1.355 m from the canopy and clears the room floor.
		expect(evidence.witness.body.minY).toBeCloseTo(2.2 - 1.3553501134738326, 9);
		expect(evidence.witness.body.footprint[0]![0]).toBeCloseTo(3 - 0.2748381542580497, 9);
	});

	it('turns the fixture body with a rotated overhead host', () => {
		const evidence = ceilingEvidence(withRotatedOverhead(), [3, 2.1, 3]);
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		const frame = evidence.witness.frame;
		expect(Math.abs(frame.tangent[0])).toBeGreaterThan(0.2);
		expect(Math.abs(frame.tangent[2])).toBeGreaterThan(0.2);
		const outline = evidence.witness.footprint.outline;
		expect(evidence.witness.body.footprint[0]![0]).toBeCloseTo(
			frame.origin[0] + frame.tangent[0] * outline[0]![0] + frame.up[0] * outline[0]![1],
			9,
		);
		expect(evidence.witness.body.footprint[0]![1]).toBeCloseTo(
			frame.origin[2] + frame.tangent[2] * outline[0]![0] + frame.up[2] * outline[0]![1],
			9,
		);
	});

	it('refuses a canopy that reaches past the soffit edge', () => {
		const evidence = ceilingEvidence(withOverhead(), [3.4, 2.1, 3]);
		expect(evidence).toMatchObject({ kind: 'refused', code: 'host-does-not-cover' });
	});

	it('refuses an upright canopy on a gabled patch', () => {
		const evidence = ceilingEvidence(gabledLayout(), [3, 2.1, 3]);
		expect(evidence).toMatchObject({ kind: 'refused', code: 'host-does-not-cover' });
		if (evidence.kind === 'refused') {
			expect(evidence.message).toMatch(/sloped|gabled|does not cover/i);
		}
	});

	it('refuses a body that reaches a lower floor even though the canopy is supported', () => {
		// The raised floor at 1.0 m is directly under the fixture. Only a world
		// footprint, not a local one near the origin, finds it.
		const evidence = ceilingEvidence(withRaisedFloor(), [3, 2.1, 3]);
		expect(evidence).toMatchObject({ kind: 'refused', code: 'body-does-not-clear' });
	});

	it('repeats coverage and clearance on the raised-datum witness', () => {
		const layout = supportedLayout(3.5);
		const evidence = ceilingEvidence(layout, [3, 6.4, 3]);
		if (evidence.kind !== 'witness') throw new Error(JSON.stringify(evidence));
		expect(evidence.witness.frame.origin).toEqual([3, 6.5, 3]);
		expect(evidence.witness.body.minY).toBeCloseTo(5.144649886526167, 9);
	});

	it('builds the same witness at the Stage pointer and refuses the wall pointer path', () => {
		const layout = withOverhead();
		const geometry = snapshot(layout).geometry;
		const context = {
			evaluation: { rect: { left: 0, top: 0 } },
			snapshot: {
				sourceContentId: 'source-p8',
				acceptedRevision: { projectId: 'project-p8', revisionId: 'revision-p8' },
				domain: { geometry, datumMeters: 0, scene: { entities: [] } },
			},
			ray: () => ({ origin: [3, 2.1, 3], direction: [0, 1, 0] }),
			pickScene: () => ({ entityId: null, normal: [0, -1, 0], worldPoint: [3, 2.2, 3] }),
		} as unknown as StageAdapterContext;
		const pointer: GroupCopyPointer = { point: [3, 2.1, 3], wallNormal: null, support: null };
		expect(
			fixtureMountEvidenceAtPointer({ fixture: ceilingFacts(), pointer, context }).kind,
		).toBe('witness');
		expect(
			fixtureMountEvidenceAtPointer({
				fixture: { ...ceilingFacts(), mount: 'wall' },
				pointer,
				context,
			}),
		).toMatchObject({ kind: 'refused', code: 'unsupported-surface' });
	});
});
