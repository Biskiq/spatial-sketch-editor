/**
 * T2 P7 — the linked Glow referent in the project Scene.
 *
 * The project-only `fixtureGlow` key is admitted by exactly one reader: the
 * private Camera-free project projection, after the owning Scene unit's own
 * version check. These witnesses pin the four facts everything else depends on:
 *
 * 1. a valid link is accepted and survives canonical bytes;
 * 2. a dangling, non-Point or cross-group referent is a structural refusal;
 * 3. standalone world-local Scene 1 keeps its exact grammar and refuses the key;
 * 4. the previous Scene and Resources versions are refused, including an
 *    otherwise current-shaped payload.
 */
import { describe, expect, it } from 'vitest';
import { validateCameraFreeScenePayload, validateResourcePayload } from '../src/units';
import { validateSceneDocument } from '../src/scene-codec/validate';
import { clearInvalidFixtureGlow, withoutFixtureGlow } from '../src/scene-planning/fixture-links';
import type { SceneDocument, SceneEntity } from '../src/scene';

function model(
	id: string,
	fixtureGlow?: { emitterId: string },
	assetId = 'fixture-hanging-industrial',
): Record<string, unknown> {
	return {
		kind: 'model',
		id,
		name: id,
		assetId,
		fallback: 'generic',
		position: [0, 1, 0],
		rotation: [0, 0, 0],
		scale: 1,
		...(fixtureGlow === undefined ? {} : { fixtureGlow }),
	};
}

function point(id: string): Record<string, unknown> {
	return {
		kind: 'light',
		light: 'point',
		id,
		name: id,
		color: '#ffd9a0',
		intensity: 12,
		castShadow: false,
		position: [0, 1.2, 0],
		rotation: [0, 0, 0],
	};
}

function spot(id: string): Record<string, unknown> {
	return {
		kind: 'light',
		light: 'spot',
		id,
		name: id,
		color: '#ffffff',
		intensity: 6,
		castShadow: false,
		angle: 0.6,
		position: [0, 2, 0],
		rotation: [0, 0, 0],
	};
}

function payload(
	entities: readonly Record<string, unknown>[],
	clusters?: readonly { id: string; name: string; memberIds: readonly string[] }[],
): Record<string, unknown> {
	return {
		formatVersion: 16,
		textures: [],
		materials: [],
		entities,
		...(clusters === undefined ? {} : { clusters }),
	};
}

const GROUP = [
	{ id: 'cluster-a', name: 'Fixture A', memberIds: ['model-a', 'point-a'] },
	{ id: 'cluster-b', name: 'Fixture B', memberIds: ['model-b', 'point-b'] },
];

describe('project Scene — linked Glow referent', () => {
	it('accepts a same-group Point and keeps the exact referent', () => {
		const result = validateCameraFreeScenePayload(
			payload([model('model-a', { emitterId: 'point-a' }), point('point-a'), model('model-b'), point('point-b')], GROUP),
		);
		expect(result.success).toBe(true);
		if (!result.success) return;
		const receiver = result.value.entities.find((entity) => entity.id === 'model-a');
		expect(receiver?.kind === 'model' ? receiver.fixtureGlow : undefined).toEqual({
			emitterId: 'point-a',
		});
	});

	it('refuses a dangling referent', () => {
		const result = validateCameraFreeScenePayload(
			payload([model('model-a', { emitterId: 'absent' }), point('point-a')], [GROUP[0]!]),
		);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('unknown_fixture_emitter');
	});

	it('refuses a referent that is not a Point light', () => {
		const result = validateCameraFreeScenePayload(
			payload([model('model-a', { emitterId: 'spot-a' }), spot('spot-a')], [
				{ id: 'cluster-a', name: 'Fixture A', memberIds: ['model-a', 'spot-a'] },
			]),
		);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('fixture_glow_not_point');
	});

	it('refuses a referent outside the receiver’s group', () => {
		const result = validateCameraFreeScenePayload(
			payload(
				[model('model-a', { emitterId: 'point-b' }), point('point-a'), model('model-b'), point('point-b')],
				GROUP,
			),
		);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('fixture_glow_cross_group');
	});

	it('refuses an ungrouped link: a Glow referent is a same-group association', () => {
		const result = validateCameraFreeScenePayload(
			payload([model('model-a', { emitterId: 'point-a' }), point('point-a')]),
		);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('fixture_glow_cross_group');
	});

	it('refuses a receiver that is not an admitted pinned fixture', () => {
		const result = validateCameraFreeScenePayload(
			payload(
				[model('model-a', { emitterId: 'point-a' }, 'paris-salon-chair'), point('point-a')],
				[GROUP[0]!],
			),
		);
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain(
			'fixture_glow_receiver_unqualified',
		);
	});

	it('refuses a second field on the referent', () => {
		const result = validateCameraFreeScenePayload(
			payload(
				[model('model-a', { emitterId: 'point-a', colour: '#ffffff' } as never), point('point-a')],
				[GROUP[0]!],
			),
		);
		expect(result.success).toBe(false);
	});

	it('refuses any stray key beside the admitted referent', () => {
		const receiver = { ...model('model-a', { emitterId: 'point-a' }), fixtureGlowIntensity: 1 };
		const result = validateCameraFreeScenePayload(payload([receiver, point('point-a')], [GROUP[0]!]));
		expect(result.success).toBe(false);
	});

	it('keeps standalone world-local Scene 1 free of the project-only key', () => {
		const document = {
			formatVersion: 1,
			textures: [],
			materials: [],
			entities: [model('model-a', { emitterId: 'point-a' }), point('point-a')],
			navigationNodes: [],
			connections: [],
		};
		const standalone = validateSceneDocument(document);
		expect(standalone.success).toBe(false);
		if (standalone.success) return;
		expect(standalone.issues.map((issue) => issue.code)).toContain('unknown_property');
	});

	it('refuses the previous Scene version even in the current shape', () => {
		const result = validateCameraFreeScenePayload({
			...payload([model('model-a', { emitterId: 'point-a' }), point('point-a')], [GROUP[0]!]),
			formatVersion: 15,
		});
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('unsupported_format_version');
	});

	it('refuses the previous Resources version', () => {
		const result = validateResourcePayload({ formatVersion: 3, resources: [] });
		expect(result.success).toBe(false);
		if (result.success) return;
		expect(result.issues.map((issue) => issue.code)).toContain('unsupported_format_version');
	});
});

describe('fixture link clearing', () => {
	const entities: SceneEntity[] = [
		model('model-a', { emitterId: 'point-a' }) as unknown as SceneEntity,
		point('point-a') as unknown as SceneEntity,
		model('model-b') as unknown as SceneEntity,
		point('point-b') as unknown as SceneEntity,
	];
	const groups = [
		{ id: 'cluster-a', name: 'Fixture A', memberIds: ['model-a', 'point-a'] },
		{ id: 'cluster-b', name: 'Fixture B', memberIds: ['model-b', 'point-b'] },
	];
	const document = { formatVersion: 1, textures: [], materials: [], navigationNodes: [], connections: [], entities, clusters: groups } as unknown as SceneDocument;

	it('keeps a same-group Point link', () => {
		expect(clearInvalidFixtureGlow(document).clearedEntityIds).toEqual([]);
	});

	it('clears a link whose emitter is no longer present', () => {
		const cleared = clearInvalidFixtureGlow({
			...document,
			entities: entities.filter((entity) => entity.id !== 'point-a'),
		});
		expect(cleared.clearedEntityIds).toEqual(['model-a']);
		const receiver = cleared.entities.find((entity) => entity.id === 'model-a');
		expect(receiver?.kind === 'model' ? receiver.fixtureGlow : 'missing').toBeUndefined();
	});

	it('clears a link that ungrouping made cross-group', () => {
		const cleared = clearInvalidFixtureGlow({ ...document, clusters: [groups[0]!] });
		expect(cleared.clearedEntityIds).toEqual([]);
		const ungrouped = clearInvalidFixtureGlow({ ...document, clusters: [] });
		expect(ungrouped.clearedEntityIds).toEqual(['model-a']);
	});

	it('drops the link from a detached duplicate', () => {
		const copy = withoutFixtureGlow(entities[0]!);
		expect(copy.kind === 'model' ? copy.fixtureGlow : 'not-model').toBeUndefined();
		expect(entities[0]!.kind === 'model' ? entities[0]!.fixtureGlow : 'not-model').toEqual({
			emitterId: 'point-a',
		});
	});
});
