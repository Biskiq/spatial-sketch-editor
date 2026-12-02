/**
 * T2 P6 — local shadow projection.
 *
 * A Point or Spot shadow camera is finite and derived from the authored Reach,
 * never from a per-frame guess:
 *
 * - a finite Reach in [0.0001, 1e6] m projects that far, Unlimited projects 500 m;
 * - the near plane is `min(0.5 m, far / 16)` and only an exact admitted
 *   fixture-and-emitter association may use `min(0.02 m, far / 16)`;
 * - an out-of-domain Reach or Spot half-angle refuses the shadow draw only: the
 *   authored light, its Reach and its beam are unchanged, and re-entering the
 *   domain restores the same requested shadow.
 */
import { describe, expect, it } from 'vitest';
import type { RuntimeScene, SceneEntity, SceneLightEntity, SceneModelEntity } from '@portfolio/project-model/scene';
import {
	LOCAL_SHADOW_REACH_MAX,
	LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE,
	LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE,
	LOCAL_SHADOW_UNLIMITED_FAR,
	localShadowProjection,
} from '$lib/light/projection';
import { describeSceneLights, resolveSceneLight } from '$lib/render/scene-light-description';
import { fixtureRigAssociations } from '$lib/render/fixture-rigs';

function point(overrides: Partial<SceneLightEntity> = {}): SceneLightEntity {
	return {
		kind: 'light',
		id: 'light',
		name: 'Light',
		light: 'point',
		position: [0, 2, 0],
		rotation: [0, 0, 0],
		color: '#ffd6a5',
		intensity: Math.PI,
		range: 6,
		castShadow: true,
		...overrides,
	} as SceneLightEntity;
}

function spot(overrides: Partial<SceneLightEntity> = {}): SceneLightEntity {
	return {
		kind: 'light',
		id: 'spot',
		name: 'Spot',
		light: 'spot',
		position: [0, 2, 0],
		rotation: [-Math.PI / 2, 0, 0],
		color: '#ffd6a5',
		intensity: 4 * Math.PI,
		range: 6,
		angle: (33.9 * Math.PI) / 180,
		penumbra: 0.4,
		castShadow: true,
		...overrides,
	} as SceneLightEntity;
}

function scene(entities: readonly SceneEntity[]): RuntimeScene {
	return {
		textures: [],
		materials: [],
		entities: [...entities],
		objects: [],
	} as unknown as RuntimeScene;
}

describe('P6 — derived projection distances', () => {
	it('projects a finite Reach exactly and derives the ordinary near plane', () => {
		expect(localShadowProjection({ kind: 'point', distance: 0.01 })).toEqual({
			kind: 'projected',
			near: 0.01 / 16,
			far: 0.01,
		});
		expect(localShadowProjection({ kind: 'point', distance: 0.5 })).toEqual({
			kind: 'projected',
			near: 0.03125,
			far: 0.5,
		});
		// 6 / 16 = 0.375, below the ordinary 0.5 m cap.
		expect(localShadowProjection({ kind: 'point', distance: 6 })).toEqual({
			kind: 'projected',
			near: 0.375,
			far: 6,
		});
		// A far Reach saturates the near cap.
		expect(localShadowProjection({ kind: 'point', distance: 40 })).toEqual({
			kind: 'projected',
			near: 0.5,
			far: 40,
		});
	});

	it('projects Unlimited to 500 m, never to a stale finite Reach', () => {
		expect(localShadowProjection({ kind: 'point', distance: 0 })).toEqual({
			kind: 'projected',
			near: 0.5,
			far: LOCAL_SHADOW_UNLIMITED_FAR,
		});
	});

	it('uses the 0.02 m near rule only for an exact admitted fixture association', () => {
		expect(localShadowProjection({ kind: 'point', distance: 6 }, { qualifiedFixture: true })).toEqual({
			kind: 'projected',
			near: 0.02,
			far: 6,
		});
		// `far / 16` still wins at a very short Reach.
		expect(localShadowProjection({ kind: 'point', distance: 0.1 }, { qualifiedFixture: true })).toEqual({
			kind: 'projected',
			near: 0.1 / 16,
			far: 0.1,
		});
		expect(localShadowProjection({ kind: 'point', distance: 0 })).toMatchObject({ near: 0.5 });
	});

	it('accepts the exact domain boundaries and refuses outside them', () => {
		expect(localShadowProjection({ kind: 'point', distance: 0.0001 }).kind).toBe('projected');
		expect(localShadowProjection({ kind: 'point', distance: LOCAL_SHADOW_REACH_MAX }).kind).toBe(
			'projected',
		);
		for (const distance of [0.00009, LOCAL_SHADOW_REACH_MAX + 1, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(localShadowProjection({ kind: 'point', distance })).toEqual({
				kind: 'refused',
				reason: 'reach-out-of-range',
			});
		}
	});

	it('refuses a Spot half-angle outside [0.01°, 89°] and accepts both edges', () => {
		for (const angle of [LOCAL_SHADOW_SPOT_MIN_HALF_ANGLE, LOCAL_SHADOW_SPOT_MAX_HALF_ANGLE]) {
			expect(localShadowProjection({ kind: 'spot', distance: 6, angle }).kind).toBe('projected');
		}
		for (const angle of [0, (0.005 * Math.PI) / 180, (89.5 * Math.PI) / 180, Number.NaN]) {
			expect(localShadowProjection({ kind: 'spot', distance: 6, angle })).toEqual({
				kind: 'refused',
				reason: 'spot-half-angle-out-of-range',
			});
		}
	});
});

describe('P6 — the descriptor keeps authored light when projection is refused', () => {
	it('derives near and far beside the authored descriptor', () => {
		expect(resolveSceneLight(point())).toEqual({
			kind: 'point',
			color: '#ffd6a5',
			intensity: Math.PI,
			distance: 6,
			decay: 2,
			castShadow: true,
			shadowNear: 0.375,
			shadowFar: 6,
		});
		const open = resolveSceneLight(point({ range: undefined }));
		expect(open).toMatchObject({ distance: 0, shadowNear: 0.5, shadowFar: 500 });
	});

	it('refuses only the shadow draw and preserves position, Reach, colour, intensity and beam', () => {
		const extreme = point({ range: 2_000_000, intensity: 1.25 });
		const resolved = resolveSceneLight(extreme);
		expect(resolved).toMatchObject({
			kind: 'point',
			color: '#ffd6a5',
			intensity: 1.25,
			distance: 2_000_000,
			castShadow: false,
			shadowRefused: 'reach-out-of-range',
		});
		expect(resolved).not.toHaveProperty('shadowNear');
		expect(resolved).not.toHaveProperty('shadowFar');

		const narrow = spot({ angle: (0.001 * Math.PI) / 180 });
		expect(resolveSceneLight(narrow)).toMatchObject({
			kind: 'spot',
			angle: (0.001 * Math.PI) / 180,
			distance: 6,
			castShadow: false,
			shadowRefused: 'spot-half-angle-out-of-range',
		});
	});

	it('restores the requested shadow when the authored value re-enters the domain', () => {
		const refused = resolveSceneLight(point({ range: 2_000_000 }));
		expect(refused).toMatchObject({ castShadow: false, shadowRefused: 'reach-out-of-range' });
		expect(resolveSceneLight(point({ range: 6 }))).toMatchObject({ castShadow: true, shadowFar: 6 });
	});

	it('separates a finite descriptor from an Unlimited one in the content key', () => {
		const finite = describeSceneLights(scene([point({ range: 6 })])).items[0]!;
		const open = describeSceneLights(scene([point({ range: undefined })])).items[0]!;
		expect(finite.key).not.toBe(open.key);
		expect(finite.light).toMatchObject({ shadowFar: 6 });
		expect(open.light).toMatchObject({ shadowFar: 500 });
	});
});

describe('P6 — the exact fixture-and-emitter association', () => {
	const ANCHOR: readonly [number, number, number] = [0, -1.07433720549196, 0];

	function fixtureModel(overrides: Partial<SceneModelEntity> = {}): SceneModelEntity {
		return {
			kind: 'model',
			id: 'fixture-body',
			name: 'Hanging Industrial Lamp',
			assetId: 'fixture-hanging-industrial',
			fallback: 'lamp',
			position: [1, 2.5, -1],
			rotation: [0, Math.PI / 2, 0],
			...overrides,
		};
	}

	/** The world position the group-copy operation writes for the emitter member. */
	function emitterPosition(model: SceneModelEntity): [number, number, number] {
		const scale = model.scale ?? 1;
		const [x, y, z] = model.rotation;
		const cx = Math.cos(x);
		const sx = Math.sin(x);
		const cy = Math.cos(y);
		const sy = Math.sin(y);
		const cz = Math.cos(z);
		const sz = Math.sin(z);
		const m00 = cy * cz;
		const m01 = -cy * sz;
		const m02 = sy;
		const m10 = cx * sz + sx * sy * cz;
		const m11 = cx * cz - sx * sy * sz;
		const m12 = -sx * cy;
		const m20 = sx * sz - cx * sy * cz;
		const m21 = sx * cz + cx * sy * sz;
		const m22 = cx * cy;
		const vx = ANCHOR[0] * scale;
		const vy = ANCHOR[1] * scale;
		const vz = ANCHOR[2] * scale;
		return [
			model.position[0] + m00 * vx + m01 * vy + m02 * vz,
			model.position[1] + m10 * vx + m11 * vy + m12 * vz,
			model.position[2] + m20 * vx + m21 * vy + m22 * vz,
		];
	}

	it('gives a Point at the recorded anchor the qualified near plane', () => {
		const model = fixtureModel();
		const emitter = point({ id: 'emitter', position: emitterPosition(model) });
		const item = describeSceneLights(scene([model, emitter])).items[0]!;
		expect(item.light).toMatchObject({ kind: 'point', shadowNear: 0.02, shadowFar: 6 });
	});

	it('does not associate a merely nearby light, another kind, or an unrelated model', () => {
		const model = fixtureModel();
		const position = emitterPosition(model);
		const nearby = point({ id: 'emitter', position: [position[0] + 0.001, position[1], position[2]] });
		expect(describeSceneLights(scene([model, nearby])).items[0]!.light).toMatchObject({
			shadowNear: 0.375,
		});

		const spotEmitter = spot({ id: 'emitter', position });
		expect(describeSceneLights(scene([model, spotEmitter])).items[0]!.light).toMatchObject({
			shadowNear: 0.375,
		});

		const other = fixtureModel({ assetId: 'paris-table-lamp' });
		const unmatched = point({ id: 'emitter', position });
		expect(describeSceneLights(scene([other, unmatched])).items[0]!.light).toMatchObject({
			shadowNear: 0.375,
		});
	});

	it('admits the shade as a caster only while its emitter projects a shadow', () => {
		const model = fixtureModel();
		const position = emitterPosition(model);
		const projected = fixtureRigAssociations(scene([model, point({ id: 'emitter', position })]));
		expect([...projected.casters]).toEqual(['fixture-body']);

		// A requested shadow outside the finite domain draws nothing: the body
		// must not cast in some other light's map instead.
		const refused = fixtureRigAssociations(
			scene([model, point({ id: 'emitter', position, range: 2_000_000 })]),
		);
		expect([...refused.emitters]).toEqual(['emitter']);
		expect([...refused.casters]).toEqual([]);

		// Shadow off is the shipped default and keeps every pixel.
		const quiet = fixtureRigAssociations(
			scene([model, point({ id: 'emitter', position, castShadow: false })]),
		);
		expect([...quiet.casters]).toEqual([]);
	});

	it('associates every coincident qualified model with one emitter, per rig', () => {
		const first = fixtureModel({ id: 'fixture-body-a' });
		const second = fixtureModel({ id: 'fixture-body-b' });
		const emitter = point({ id: 'shared-emitter', position: emitterPosition(first) });
		const rigs = fixtureRigAssociations(scene([first, second, emitter]));
		expect([...rigs.emitters]).toEqual(['shared-emitter']);
		expect([...rigs.casters]).toEqual(['fixture-body-a', 'fixture-body-b']);
	});

	it('is exact under an authored scale and rotation', () => {
		const model = fixtureModel({ scale: 1.5, rotation: [0.2, 0.7, -0.3] });
		const emitter = point({ id: 'emitter', position: emitterPosition(model) });
		expect(describeSceneLights(scene([model, emitter])).items[0]!.light).toMatchObject({
			shadowNear: 0.02,
		});
	});
});
