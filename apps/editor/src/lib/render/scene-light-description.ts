/**
 * Authored Scene lights, resolved: Scene in, frozen light items out.
 *
 * The light half of the resolved look. Each authored Point or Spot becomes one
 * item — its placement and a `LightDescriptor` in the approved light units — and nothing
 * here builds a Three object. The Canvas light store realizes the descriptors;
 * the light representation places them.
 *
 * Memoised by the accepted `RuntimeScene` identity, as the Scene render
 * description is: an edit that does not touch Scene (a Camera move, a Layout
 * accept, an Experience edit) hands back the same description object, and the
 * representation touches no light. Inside a changed Scene, an item's `key` and
 * `placementKey` let the representation tell a changed light from a moved one
 * from an unchanged one.
 *
 * Point, Spot and the G1 Area rectangle exist: the authored Directional kind is
 * retired (Scene format 7) and the Sky owns the only Sun (`resolveSkySun`). A
 * Point may carry a pinned Type C profile; its candela stays the peak value.
 */
import {
	areaLuminance,
	isSceneLightEntity,
	type RuntimeScene,
	type SceneLightEntity,
	type SceneLightProfile,
} from '@portfolio/project-model/scene';
import { integrateTable, tablePeak } from '@portfolio/project-model/photometry';
import { localShadowProjection } from '$lib/light/projection';
import {
	lightKey,
	PHYSICAL_LIGHT_DECAY,
	type AreaLightDescriptor,
	type PhotometricProfileDescriptor,
	type PointLightDescriptor,
	type SpotLightDescriptor,
} from './resources/light-descriptor';
import type { SceneTransform } from './resources/scene-render-item';
import { fixtureRigAssociations } from './fixture-rigs';
import { panelRadiance } from './materials/glow-emission';
import { artisticAreaAngularScale } from './presentation/miniature';

export type SceneLightDescriptor = PointLightDescriptor | SpotLightDescriptor | AreaLightDescriptor;

export type SceneLightItem = {
	/** The authored entity id. */
	readonly id: string;
	/** The light's content key: an unchanged key is an unchanged light. */
	readonly key: string;
	readonly light: SceneLightDescriptor;
	/**
	 * The entity's placement: the light sits at its origin and a Spot or Area
	 * aims down its −Z. An Area's size is its authored width and height, so its
	 * holder is never scaled.
	 */
	readonly transform: SceneTransform;
	readonly placementKey: string;
};

export type SceneLightDescription = {
	readonly items: readonly SceneLightItem[];
};

export const EMPTY_SCENE_LIGHT_DESCRIPTION: SceneLightDescription = Object.freeze({
	items: Object.freeze([]),
});

const profiles = new WeakMap<SceneLightProfile, PhotometricProfileDescriptor>();

/** FNV-1a over the table's canonical numbers: a stable identity for the key. */
function digestOf(profile: SceneLightProfile): string {
	const { table } = profile;
	let hash = 0x811c9dc5;
	const text = JSON.stringify([table.vertical, table.horizontal, table.candela, table.multiplier]);
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return `${hash.toString(16)}:${text.length}`;
}

function profileOf(profile: SceneLightProfile): PhotometricProfileDescriptor {
	const cached = profiles.get(profile);
	if (cached !== undefined) return cached;
	const resolved = Object.freeze({
		table: profile.table,
		peak: tablePeak(profile.table).value,
		integral: integrateTable(profile.table),
		digest: digestOf(profile),
	});
	profiles.set(profile, resolved);
	return resolved;
}

/** The descriptor an authored Area resolves to. */
export function resolveAreaLight(
	entity: Extract<SceneLightEntity, { light: 'area' }>,
): AreaLightDescriptor {
	const luminance = areaLuminance(entity.flux, entity.width, entity.height);
	return {
		kind: 'area',
		color: entity.color,
		width: entity.width,
		height: entity.height,
		luminance,
		castShadow: entity.castShadow,
		// The visible face shows the panel's own radiance (nits), the same value the
		// LTC source emits — not the artistic linked-Glow reading of a receiver.
		panel: panelRadiance(entity.color, luminance),
	};
}

/** The descriptor an authored light resolves to. */
export function resolveSceneLight(
	entity: Extract<SceneLightEntity, { light: 'point' }>,
	options?: { readonly qualifiedFixture?: boolean },
): PointLightDescriptor;
export function resolveSceneLight(
	entity: SceneLightEntity,
	options?: { readonly qualifiedFixture?: boolean },
): SceneLightDescriptor;
export function resolveSceneLight(
	entity: SceneLightEntity,
	options: { readonly qualifiedFixture?: boolean } = {},
): SceneLightDescriptor {
	if (entity.light === 'area') return resolveAreaLight(entity);
	const light: PointLightDescriptor | SpotLightDescriptor =
		entity.light === 'point'
			? {
					kind: 'point',
					color: entity.color,
					intensity: entity.intensity,
					distance: entity.range ?? 0,
					decay: PHYSICAL_LIGHT_DECAY,
					castShadow: entity.castShadow,
					...(entity.profile === undefined ? {} : { profile: profileOf(entity.profile) }),
				}
			: {
					kind: 'spot',
					color: entity.color,
					intensity: entity.intensity,
					distance: entity.range ?? 0,
					decay: PHYSICAL_LIGHT_DECAY,
					angle: entity.angle,
					penumbra: entity.penumbra ?? 0,
					castShadow: entity.castShadow,
				};
	if (!entity.castShadow) return light;
	const projection = localShadowProjection(light, {
		qualifiedFixture: options.qualifiedFixture,
	});
	if (projection.kind === 'projected') {
		return { ...light, shadowNear: projection.near, shadowFar: projection.far };
	}
	// A finite projection is a camera limit, never an edit: the authored colour,
	// intensity, Reach and beam are untouched, so direct light is unchanged. Only
	// the shadow draw is disabled, with the reason the Light Card shows.
	return { ...light, castShadow: false, shadowRefused: projection.reason };
}

function itemOf(
	entity: SceneLightEntity,
	qualifiedFixture: boolean,
	areaScale: number,
): SceneLightItem {
	const resolved = resolveSceneLight(entity, { qualifiedFixture });
	const light =
		resolved.kind === 'area' && areaScale !== 1 ? artisticAreaLight(resolved, areaScale) : resolved;
	const scale = entity.light === 'area' ? 1 : (entity.scale ?? 1);
	const transform: SceneTransform = {
		position: [entity.position[0], entity.position[1], entity.position[2]],
		rotation: [entity.rotation[0], entity.rotation[1], entity.rotation[2]],
		scale: [scale, scale, scale],
	};
	return Object.freeze({
		id: entity.id,
		key: lightKey(light),
		light: Object.freeze(light),
		transform: Object.freeze(transform),
		placementKey: `${transform.position.join(',')}|${transform.rotation.join(',')}|${scale}`,
	});
}

/** Artistic G1 angular-size departure: same flux, scaled rectangle and 1/s² luminance. */
function artisticAreaLight(descriptor: AreaLightDescriptor, scale: number): AreaLightDescriptor {
	const physical = {
		width: descriptor.width,
		height: descriptor.height,
		luminance: descriptor.luminance,
	};
	const luminance = descriptor.luminance / (scale * scale);
	return {
		...descriptor,
		width: descriptor.width * scale,
		height: descriptor.height * scale,
		luminance,
		panel: panelRadiance(descriptor.color, luminance),
		artistic: { kind: 'artistic', scale, physical },
	};
}

const described = new WeakMap<RuntimeScene, SceneLightDescription>();

/** The light items of `scene`, one conversion per Scene identity. */
export function describeSceneLights(scene: RuntimeScene): SceneLightDescription {
	const cached = described.get(scene);
	if (cached !== undefined) return cached;
	const rigs = fixtureRigAssociations(scene);
	const areaScale =
		scene.environment?.treatment === undefined
			? artisticAreaAngularScale(scene.environment?.presentation)
			: 1;
	const items = scene.entities
		.filter(isSceneLightEntity)
		.map((entity) => itemOf(entity, rigs.emitters.has(entity.id), areaScale));
	const description: SceneLightDescription = Object.freeze({ items: Object.freeze(items) });
	described.set(scene, description);
	return description;
}
