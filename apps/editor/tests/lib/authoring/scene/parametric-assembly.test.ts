import { describe, expect, it } from 'vitest';
import type { ObjectDefinition } from '@portfolio/project-model/scene-planning';
import type { RuntimeScene, SceneFormEntity } from '@portfolio/project-model/scene';
import { sceneDrawSubjects } from '../../../../src/lib/render/scene-draw-subjects';
import { buildPlanSceneFootprintProjection } from '../../../../src/lib/authoring/scene/plan-scene-footprint';

function boxForm(width: number, height: number, depth: number): SceneFormEntity['form'] {
	const hw = width / 2;
	const hd = depth / 2;
	return {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: height,
			holes: [],
			outline: [
				{ key: 1, u: -hw, v: -hd, smooth: false },
				{ key: 2, u: hw, v: -hd, smooth: false },
				{ key: 3, u: hw, v: hd, smooth: false },
				{ key: 4, u: -hw, v: hd, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: 5,
	};
}

describe('parametric assembly render and Plan footprint parity', () => {
	const definition: ObjectDefinition = {
		components: [
			{
				id: 'frame-1',
				name: 'Frame',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				leaf: {
					kind: 'form',
					form: boxForm(1.0, 0.04, 0.4),
					materialId: 'wood-walnut',
					castShadow: true,
					receiveShadow: true,
				},
			},
		],
		parameters: [
			{ id: 'p-w', name: 'Width', type: 'length', value: 1.6, min: 0.4, max: 4 },
			{ id: 'p-n', name: 'Count', type: 'integer', value: 3, min: 1, max: 12 },
		],
		bindings: [
			{
				id: 'b-w',
				target: { scope: 'component', componentId: 'frame-1', family: 'form', port: 'size-x' },
				expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-w', coefficient: 1 }] },
			},
			{
				id: 'b-n',
				target: { scope: 'repeat', repeatId: 'rep-1', port: 'count' },
				expression: { kind: 'integer-parameter', parameterId: 'p-n' },
			},
		],
		repeats: [
			{
				id: 'rep-1',
				name: 'Slat',
				template: {
					rotation: [0, 0, 0],
					leaf: {
						kind: 'form',
						form: boxForm(0.05, 0.2, 0.05),
						materialId: 'wood-walnut',
						castShadow: true,
						receiveShadow: true,
					},
				},
				origin: [-0.2, 0.04, 0],
				axis: 'x',
				spacing: 0.2,
				members: [
					{ id: 'slat-0', suppressed: false },
					{ id: 'slat-1', suppressed: true },
					{ id: 'slat-2', suppressed: false },
				],
			},
		],
	};

	const scene: RuntimeScene = {
		textures: [],
		materials: [],
		objects: [],
		entities: [
			{
				kind: 'assembly',
				id: 'screen-1',
				name: 'Screen',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				definitionId: 'def-1',
				definitionRevision: 'rev-1',
			},
		],
		objectDefinitions: new Map([['screen-1', definition]]),
	};

	it('expands active repeat members and excludes suppressed members in both sceneDrawSubjects and Plan footprints', () => {
		const subjects = sceneDrawSubjects(scene);
		expect(subjects.map((s) => s.component?.id)).toEqual(['frame-1', 'slat-0', 'slat-2']);
		const frame = subjects[0]!.entity as SceneFormEntity;
		expect(frame.form.scale[0]).toBeCloseTo(1.6, 6);
		expect((subjects[2]!.entity as SceneFormEntity).position[0]).toBeCloseTo(0.2, 6);

		const plan = buildPlanSceneFootprintProjection(scene);
		expect(plan.footprints.map((f) => f.componentId)).toEqual(['frame-1', 'slat-0', 'slat-2']);
	});
});
