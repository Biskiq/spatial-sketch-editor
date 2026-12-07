/**
 * T5.P01.S01 — native forms on the Plan projection.
 *
 * A form's ring is the evaluated, source-scaled footprint, so the Plan
 * projection must transform it by yaw and translation only. Applying the
 * entity scale again would draw a form larger than its own evaluation, and the
 * Plan hit path would then select space the body does not occupy.
 */
import { describe, expect, it } from 'vitest';
import type { SceneDocument, SceneFormEntity } from '@portfolio/project-model/scene';
import { buildPlanSceneFootprintProjection } from '$lib/authoring/scene/plan-scene-footprint';
import { resolvePlanSceneHit } from '$lib/authoring/scene/plan-scene-hit';

function squareForm(overrides: Partial<SceneFormEntity> = {}): SceneFormEntity {
	return {
		kind: 'form',
		id: 'entity-form-1',
		name: 'Drawn table',
		position: [2, 0, 3],
		rotation: [0, 0, 0],
		form: {
			generator: {
				kind: 'extrude',
				plane: 'plan',
				outline: [
					{ key: 1, u: 0, v: 0, smooth: false },
					{ key: 2, u: 1, v: 0, smooth: false },
					{ key: 3, u: 1, v: 1, smooth: false },
					{ key: 4, u: 0, v: 1, smooth: false }
				],
				extent: 0.75,
				holes: []
				},
			scale: [1, 1, 1],
			nextKey: 5
		},
		materialId: 'paper-aged',
		castShadow: true,
		receiveShadow: true,
		...overrides
	};
}

function piercedForm(overrides: Partial<SceneFormEntity> = {}): SceneFormEntity {
	const base = squareForm(overrides);
	if (base.form.generator.kind !== 'extrude') throw new Error('Expected extrude');
	return {
		...base,
		form: {
			...base.form,
			generator: {
				...base.form.generator,
				holes: [
					{
						key: 5,
						outline: [
							{ key: 6, u: 0.25, v: 0.25, smooth: false },
							{ key: 7, u: 0.75, v: 0.25, smooth: false },
							{ key: 8, u: 0.75, v: 0.75, smooth: false },
							{ key: 9, u: 0.25, v: 0.75, smooth: false }
						]
					}
				]
			},
			nextKey: 10
		}
	};
}

function projectionOf(entities: SceneFormEntity[]) {
	return buildPlanSceneFootprintProjection({ entities } as Pick<SceneDocument, 'entities'>);
}

describe('Plan projection of native forms', () => {
	it('projects the evaluated ring at the entity translation', () => {
		const projection = projectionOf([squareForm()]);
		expect(projection.footprints).toHaveLength(1);
		const footprint = projection.footprints[0]!;
		expect(footprint.kind).toBe('form');
		expect(footprint.entityId).toBe('entity-form-1');
		expect(footprint.points.map(([x, z]) => [Number(x.toFixed(6)), Number(z.toFixed(6))])).toEqual([
			[2, 3],
			[3, 3],
			[3, 4],
			[2, 4]
		]);
	});

	it('applies yaw without re-applying the source scale', () => {
		const projection = projectionOf([
			squareForm({
				rotation: [0, Math.PI / 2, 0],
				form: { ...squareForm().form, scale: [2, 1, 1] }
			})
		]);
		const points = projection.footprints[0]!.points.map(
			([x, z]) => [Number(x.toFixed(6)), Number(z.toFixed(6))] as [number, number]
		);
		// The mesh is already 2 m wide in local x; yaw +90° maps that span onto
		// world z (3 → 1). A second application of scale would span 4 m instead.
		expect(points).toEqual([
			[2, 3],
			[2, 1],
			[3, 1],
			[3, 3]
		]);
		const zs = points.map(([, z]) => z);
		expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2, 6);
	});

	it('carries the plan hole ring and excludes its interior from hitting', () => {
		const projection = projectionOf([piercedForm()]);
		const footprint = projection.footprints[0]!;
		expect(footprint.holes).toHaveLength(1);
		expect(footprint.holes?.[0]?.map(([x, z]) => [Number(x.toFixed(6)), Number(z.toFixed(6))])).toEqual([
			[2.25, 3.25],
			[2.75, 3.25],
			[2.75, 3.75],
			[2.25, 3.75]
		]);
		// The centre of the opening is empty material, not a hole-filled proxy.
		expect(resolvePlanSceneHit(projection.footprints, [2.5, 3.5])).toBeNull();
		expect(resolvePlanSceneHit(projection.footprints, [2.1, 3.5])?.reason).toBe('containment');
		// The hole edge remains a halo target, so the opening can be selected.
		expect(resolvePlanSceneHit(projection.footprints, [2.26, 3.5], 0.02)?.reason).toBe('edge-halo');
	});

	it('moves the plan hole through yaw with the body', () => {
		const projection = projectionOf([piercedForm({ rotation: [0, Math.PI / 2, 0] })]);
		const footprint = projection.footprints[0]!;
		expect(footprint.holes).toHaveLength(1);
		const centre = [2.5, 2.5];
		expect(resolvePlanSceneHit(projection.footprints, centre as [number, number])).toBeNull();
		expect(resolvePlanSceneHit(projection.footprints, [2.1, 2.5])?.reason).toBe('containment');
	});

	it('projects a tilted pierced form from its triangles, not its upright hole rings', () => {
		// A panel stood on edge: the upright hole ring still projects inside the
		// body's plan shadow, but it is not an opening in that shadow. Subtracting
		// the untransformed ring would make the centre of the standing body
		// unpickable.
		const projection = projectionOf([piercedForm({ rotation: [Math.PI / 2, 0, 0] })]);
		const footprint = projection.footprints[0]!;
		expect(footprint.polygons?.length).toBeGreaterThan(0);
		expect(footprint.holes).toBeUndefined();
		expect(resolvePlanSceneHit(projection.footprints, [2.5, 3.5])?.reason).toBe('containment');
		expect(resolvePlanSceneHit(projection.footprints, [1.5, 3.5])).toBeNull();
	});

	it('keeps an elevation extrusion solid in Plan: a hole through the face is not a plan hole', () => {
		const elevation = piercedForm();
		if (elevation.form.generator.kind !== 'extrude') throw new Error('Expected extrude');
		const projection = projectionOf([
			{
				...elevation,
				form: {
					...elevation.form,
					generator: { ...elevation.form.generator, plane: 'elevation' }
				}
			}
		]);
		const footprint = projection.footprints[0]!;
		expect(footprint.holes).toBeUndefined();
		expect(resolvePlanSceneHit(projection.footprints, [2.5, 3.5])?.reason).toBe('containment');
	});

	it('hits the drawn body, not a scaled-up rectangle', () => {
		const projection = projectionOf([squareForm()]);
		const inside = resolvePlanSceneHit(projection.footprints, [2.5, 3.5]);
		expect(inside?.entityId).toBe('entity-form-1');
		const outside = resolvePlanSceneHit(projection.footprints, [3.5, 3.5]);
		expect(outside).toBeNull();
	});

	it('projects a horizontal revolved cone truthfully and misses its empty bounding corner', () => {
		const cone: SceneFormEntity = {
			kind: 'form',
			id: 'entity-revolve-cone',
			name: 'Horizontal cone',
			position: [0, 0.5, 0],
			rotation: [0, 0, 0],
			form: {
				generator: {
					kind: 'revolve',
					axis: 'x',
					seam: 0,
					outline: [
						{ key: 1, u: 0, v: 0, smooth: false },
						{ key: 2, u: 0.5, v: 0, smooth: false },
						{ key: 3, u: 0, v: 1, smooth: false }
					]
				},
				scale: [1, 1, 1],
				nextKey: 4
			},
			materialId: 'paper-aged',
			castShadow: true,
			receiveShadow: true
		};
		const projection = projectionOf([cone]);
		expect(projection.footprints).toHaveLength(1);
		expect(projection.footprints[0]!.points).toHaveLength(3);
		// Inside the cone body near the base: hits.
		expect(resolvePlanSceneHit(projection.footprints, [0.2, 0.1])?.entityId).toBe(
			'entity-revolve-cone'
		);
		// Empty corner of the bounding rectangle near the cone tip: misses.
		expect(resolvePlanSceneHit(projection.footprints, [0.85, 0.4])).toBeNull();
	});
});
