import { describe, expect, it } from 'vitest';
import {
	FORM_LIBRARY_PAYLOAD_FORMAT_VERSION,
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	canonicalFormLibraryPayload,
	canonicalObjectDefinitionLibraryPayload,
	readFormLibraryPayload,
	readObjectDefinitionLibraryPayload,
} from '../src/library';
import { evaluateSceneForm } from '../src/form';
import {
	SCENE_UNIT_FORMAT_VERSION,
	validateCameraFreeScenePayload,
} from '../src/units';
import {
	planCreateForm,
	planSetFormRevolve,
	type SceneOperationContext,
} from '../src/scene-planning';
import type { SceneFormEntity, SceneFormSource } from '../src/scene';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import { freshCapture } from '../../layout-core/tests/__fixtures__/layout-id-capture';

const STUDY_SOCLE_SOURCE: SceneFormSource = {
	generator: {
		kind: 'revolve',
		axis: 'y',
		seam: 0,
		outline: [
			{ key: 1, u: 0, v: 0, smooth: false },
			{ key: 2, u: 0.24, v: 0, smooth: false },
			{ key: 3, u: 0.24, v: 0.06, smooth: false },
			{ key: 4, u: 0.17, v: 0.11, smooth: true },
			{ key: 5, u: 0.21, v: 0.18, smooth: true },
			{ key: 6, u: 0.15, v: 0.24, smooth: false },
			{ key: 7, u: 0, v: 0.24, smooth: false },
		],
	},
	scale: [1, 1, 1],
	nextKey: 8,
};

function makeContext(entities: SceneFormEntity[] = []): SceneOperationContext {
	const baseline = createEmptyWallFirstLayoutDocument();
	const planned = planWallChain({
		baseline,
		points: [
			[-10, -10],
			[10, -10],
			[10, 10],
			[-10, 10],
		],
		close: true,
		capture: freshCapture(),
		levelId: baseline.levels[0]!.id,
	});
	if (planned.kind !== 'success') throw new Error('Layout fixture failed');
	return {
		layout: planned.document,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities,
		},
		sourceContentId: 'sha256-test',
	};
}

describe('studio.revolve project-model integration', () => {
	it('round-trips a revolved form through Scene validation and refuses old Scene versions', () => {
		const entity: SceneFormEntity = {
			kind: 'form',
			id: 'socle-1',
			name: 'Study socle',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			form: STUDY_SOCLE_SOURCE,
			materialId: 'plaster-painted',
			castShadow: true,
			receiveShadow: true,
		};
		const valid = validateCameraFreeScenePayload({
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [],
			entities: [entity],
		});
		expect(valid.success).toBe(true);

		const oldVersion = validateCameraFreeScenePayload({
			formatVersion: 19,
			textures: [],
			materials: [],
			entities: [entity],
		});
		expect(oldVersion.success).toBe(false);
		if (!oldVersion.success) {
			expect(oldVersion.issues.map((i) => i.code)).toContain('unsupported_format_version');
		}
	});

	it('round-trips a revolved form and assembly part through My Objects library payloads', () => {
		const formItem = canonicalFormLibraryPayload({
			formatVersion: FORM_LIBRARY_PAYLOAD_FORMAT_VERSION,
			kind: 'form',
			name: 'Turned socle',
			form: STUDY_SOCLE_SOURCE,
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true,
		});
		const readForm = readFormLibraryPayload(JSON.parse(JSON.stringify(formItem)));
		expect(readForm.success).toBe(true);
		if (readForm.success) expect(readForm.payload).toEqual(formItem);

		const defItem = canonicalObjectDefinitionLibraryPayload({
			formatVersion: OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
			kind: 'object-definition',
			name: 'Plinth with socle',
			components: [
				{
					id: 'part-socle',
					name: 'Socle',
					position: [0, 0, 0],
					rotation: [0, 0, 0],
					leaf: {
						kind: 'form',
						form: STUDY_SOCLE_SOURCE,
						materialId: 'wood-walnut',
						castShadow: true,
						receiveShadow: true,
					},
				},
			],
		});
		const readDef = readObjectDefinitionLibraryPayload(JSON.parse(JSON.stringify(defItem)));
		expect(readDef.success).toBe(true);
	});

	it('creates and revises a revolved form via planCreateForm and planSetFormRevolve', () => {
		const created = planCreateForm({
			context: makeContext(),
			entityId: 'finial-1',
			generatorKind: 'revolve',
			plane: 'plan',
			axis: 'y',
			seam: 0,
			outline: STUDY_SOCLE_SOURCE.generator.outline.map(({ u, v, smooth }) => ({ u, v, smooth })),
			extent: 1,
			position: [1, 0, -1],
			yaw: 0,
			materialId: 'plaster-painted',
			name: 'Finial',
		});
		expect(created.kind).toBe('candidate');
		if (created.kind !== 'candidate') return;
		const createdEntity = created.scene.entities[0] as SceneFormEntity;
		expect(createdEntity.form.generator.kind).toBe('revolve');

		const revised = planSetFormRevolve({
			context: makeContext([createdEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: Math.PI / 4,
			outline: createdEntity.form.generator.outline.map((a) =>
				a.key === 2 ? { ...a, u: 0.36 } : a,
			),
			scale: [1.25, 1, 1.25],
		});
		expect(revised.kind).toBe('candidate');
		if (revised.kind !== 'candidate') return;
		const revisedEntity = revised.scene.entities[0] as SceneFormEntity;
		const mesh = evaluateSceneForm(revisedEntity.form);
		expect(mesh.bounds.max[0]).toBeCloseTo(0.36 * 1.25, 6);

		// Negative radius refuses before Apply.
		const bad = planSetFormRevolve({
			context: makeContext([createdEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: 0,
			outline: createdEntity.form.generator.outline.map((a) =>
				a.key === 2 ? { ...a, u: -0.1 } : a,
			),
		});
		expect(bad.kind).toBe('rejected');

		// Surviving keys must keep ring order.
		const reordered = planSetFormRevolve({
			context: makeContext([createdEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: 0,
			outline: [
				createdEntity.form.generator.outline[0]!,
				createdEntity.form.generator.outline[2]!,
				createdEntity.form.generator.outline[1]!,
				...createdEntity.form.generator.outline.slice(3),
			],
		});
		expect(reordered.kind).toBe('rejected');

		// Delete anchor key 3 (nextKey becomes 8), then try to reuse retired key 3 -> refused.
		const without3 = planSetFormRevolve({
			context: makeContext([createdEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: 0,
			outline: createdEntity.form.generator.outline.filter((a) => a.key !== 3),
		});
		expect(without3.kind).toBe('candidate');
		if (without3.kind !== 'candidate') return;
		const retiredEntity = without3.scene.entities[0] as SceneFormEntity;
		expect(retiredEntity.form.nextKey).toBe(8);

		const reuseRetired = planSetFormRevolve({
			context: makeContext([retiredEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: 0,
			outline: [
				retiredEntity.form.generator.outline[0]!,
				{ key: 3, u: 0.2, v: 0.08, smooth: false },
				...retiredEntity.form.generator.outline.slice(1),
			],
		});
		expect(reuseRetired.kind).toBe('rejected');

		// Fresh key >= nextKey is admitted and advances nextKey.
		const freshAllocated = planSetFormRevolve({
			context: makeContext([retiredEntity]),
			entityId: 'finial-1',
			axis: 'y',
			seam: 0,
			outline: [
				retiredEntity.form.generator.outline[0]!,
				retiredEntity.form.generator.outline[1]!,
				{ key: 8, u: 0.26, v: 0.03, smooth: false },
				...retiredEntity.form.generator.outline.slice(2),
			],
		});
		expect(freshAllocated.kind).toBe('candidate');
		if (freshAllocated.kind === 'candidate') {
			expect((freshAllocated.scene.entities[0] as SceneFormEntity).form.nextKey).toBe(9);
		}
	});
});
