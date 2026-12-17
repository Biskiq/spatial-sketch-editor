/**
 * Resolved light descriptors: what a light is, never how it is built.
 *
 * Every world light goes through the resolved look: a pure function produces a
 * descriptor and one Canvas-scoped store realizes it. A
 * descriptor is plain, frozen, portable data — no Three object, no import — so
 * it can be compared, keyed and tested without a renderer, exactly like a
 * material descriptor (`material-descriptor.ts`).
 *
 * The kinds are the T2 kinds and the G1 shaped fixtures: an authored **Point**
 * (optionally with a pinned Type C profile), **Spot** and **Area** rectangle,
 * and the Sky's one **Sun**. Authored Directional is retired (Scene
 * format 7); the Sun is not an authored kind and is never reachable from
 * a Scene entity.
 *
 * Units are the approved T2 pipeline units (Gate A), stated rather than implied: Point and Spot
 * intensity is candela with physical inverse-square `decay` 2 (Three's physical
 * mode, the only mode r187 has), `distance` 0 is unbounded, a cone is radians;
 * the Sun's intensity is lux. The store applies exactly these values.
 *
 * Shadows. A Point or Spot carries its authored shadow request and the **derived**
 * projection distances its shadow camera needs (P6). The map size, bias and
 * layer rules stay Three's per-kind defaults. The Sun carries its complete shadow
 * configuration — map size, biases, blur radius and the orthographic camera
 * frustum fitted to the World — because the Sky decides all of it.
 *
 * A local shadow camera must be finite: a projection whose Reach or Spot
 * half-angle is outside the supported domain is **refused**, never clamped. The
 * authored light, its Reach and its beam stay exactly as stored, and only the
 * shadow draw is disabled with a reason the Light Card can show. Re-entering the
 * domain restores the same requested shadow.
 */

export type LightVec3 = readonly [number, number, number];

/** Physical inverse-square falloff, the only decay T2 uses. */
export const PHYSICAL_LIGHT_DECAY = 2;

/** Why a requested local shadow has no finite projection; see `$lib/light/projection`. */
export type LocalShadowRefusal = 'reach-out-of-range' | 'spot-half-angle-out-of-range';

/**
 * A pinned IES LM-63 Type C table as plain data: structurally the project
 * model's `PhotometricTable`, spelled here so the descriptor imports nothing.
 */
export type PhotometricTableData = {
	readonly format: 'lm63-type-c';
	readonly vertical: readonly number[];
	readonly horizontal: readonly number[];
	readonly candela: readonly (readonly number[])[];
	readonly multiplier: number;
	readonly license: string;
};

/**
 * A Point's pinned Type C profile (G1). `intensity` stays the authored candela
 * along the table peak; I(ω) = intensity · h(ω) / peak. `flux` is the emitted
 * lumens that implies, and `digest` identifies the table in the key.
 */
export type PhotometricProfileDescriptor = {
	readonly table: PhotometricTableData;
	/** The table's own peak value, in its own candela scale. */
	readonly peak: number;
	/** ∫h dω over the sphere, in the table's scale × sr. */
	readonly integral: number;
	readonly digest: string;
};

export type PointLightDescriptor = {
	readonly kind: 'point';
	/** sRGB CSS colour. */
	readonly color: string;
	/** Candela (along the profile peak when profiled). */
	readonly intensity: number;
	/** G1 pinned profile; absent for an isotropic Point. */
	readonly profile?: PhotometricProfileDescriptor;
	/** Metres; 0 is unbounded. */
	readonly distance: number;
	readonly decay: number;
	/** The effective draw flag: false when a requested projection was refused. */
	readonly castShadow: boolean;
	/** Derived shadow camera near, when a shadow is projected. */
	readonly shadowNear?: number;
	/** Derived shadow camera far, when a shadow is projected. */
	readonly shadowFar?: number;
	/** Why a requested shadow is not drawn; the authored light is unchanged. */
	readonly shadowRefused?: LocalShadowRefusal;
};

/**
 * A Spot aims down the local −Z axis of whatever holds it, so an authored
 * rotation steers it; the target is part of the realized light, not data.
 */
export type SpotLightDescriptor = {
	readonly kind: 'spot';
	readonly color: string;
	readonly intensity: number;
	readonly distance: number;
	readonly decay: number;
	/** Half-angle, radians. */
	readonly angle: number;
	readonly penumbra: number;
	/** The effective draw flag: false when a requested projection was refused. */
	readonly castShadow: boolean;
	/** Derived shadow camera near, when a shadow is projected. */
	readonly shadowNear?: number;
	/** Derived shadow camera far, when a shadow is projected. */
	readonly shadowFar?: number;
	/** Why a requested shadow is not drawn; the authored light is unchanged. */
	readonly shadowRefused?: LocalShadowRefusal;
};

/**
 * A G1 one-sided rectangular emitter, centred on its holder and emitting down
 * local −Z (Three's RectAreaLight). `luminance` is Lᵥ = Φᵥ / (π · width ·
 * height), which is Three's RectAreaLight `intensity`. Raster RectAreaLight
 * draws unshadowed direct light; the authored shadow request is carried for the
 * settled transport (the G1 estimator), never silently dropped.
 */
export type AreaLightDescriptor = {
	readonly kind: 'area';
	readonly color: string;
	/** Metres along local X. */
	readonly width: number;
	/** Metres along local Y. */
	readonly height: number;
	/** cd/m² (nits). */
	readonly luminance: number;
	/** Authored shadow request, honoured by settled transport. */
	readonly castShadow: boolean;
	/**
	 * The visible luminous face's scene-linear radiance in nits, Lᵥ × colour: the
	 * same radiance this light emits. The face emits nothing itself; it is the
	 * source's own visible appearance under the World's display shoulder.
	 */
	readonly panel: LightVec3;
	/**
	 * X2 artistic source angular-size departure. Width and height above are the
	 * artistic apparent dimensions; luminance above is rescaled by 1/scale² so
	 * total flux is unchanged. Physical calibration and settled transport read
	 * `physical`, never the artistic raster values.
	 */
	readonly artistic?: {
		readonly kind: 'artistic';
		readonly scale: number;
		readonly physical: {
			readonly width: number;
			readonly height: number;
			readonly luminance: number;
		};
	};
};

export type SunShadowDescriptor = {
	/** Square shadow-map size in texels. */
	readonly mapSize: number;
	readonly bias: number;
	readonly normalBias: number;
	readonly radius: number;
	/** The orthographic shadow camera's frustum, in the light's view space. */
	readonly camera: {
		readonly left: number;
		readonly right: number;
		readonly top: number;
		readonly bottom: number;
		readonly near: number;
		readonly far: number;
	};
};

/** The Sky's shared Sun/Moon light; position and target are world space. */
export type SunLightDescriptor = {
	readonly kind: 'sun';
	readonly castShadow: boolean;
	readonly color: string;
	/** Lux. */
	readonly intensity: number;
	readonly position: LightVec3;
	readonly target: LightVec3;
	readonly shadow: SunShadowDescriptor;
};

/**
 * The geographic Sky's Moon: a second directional body, not an authored light.
 * It carries the same world placement and fitted shadow configuration as the
 * Sun so the LightStore remains the one realizer of celestial sources.
 */
export type MoonLightDescriptor = Omit<SunLightDescriptor, 'kind'> & { readonly kind: 'moon' };

export type LightDescriptor =
	| PointLightDescriptor
	| SpotLightDescriptor
	| AreaLightDescriptor
	| SunLightDescriptor
	| MoonLightDescriptor;
export type LightKind = LightDescriptor['kind'];

function vec(value: LightVec3): string {
	return `${value[0]},${value[1]},${value[2]}`;
}

/**
 * The canonical key of a descriptor: equal keys are the same realized light.
 * Fields are written in a fixed order so a key never depends on how a
 * descriptor object was spelled.
 */
/**
 * Physical identity of a descriptor: equal keys mean the same physical source.
 * For an X2 artistic area departure this reads the retained physical width,
 * height and luminance, so artistic size changes leave settled transport and
 * calibration keys untouched.
 */
export function physicalLightKey(descriptor: LightDescriptor): string {
	if (descriptor.kind === 'area') {
		const physical = descriptor.artistic?.physical ?? descriptor;
		return `area|${descriptor.color}|${physical.width}|${physical.height}|${physical.luminance}|${descriptor.castShadow}`;
	}
	return lightKey(descriptor);
}

export function lightKey(descriptor: LightDescriptor): string {
	switch (descriptor.kind) {
		case 'point':
			return `point|${descriptor.color}|${descriptor.intensity}|${descriptor.distance}|${descriptor.decay}|${descriptor.castShadow}|${descriptor.shadowNear ?? '-'}|${descriptor.shadowFar ?? '-'}|${descriptor.shadowRefused ?? '-'}|${descriptor.profile?.digest ?? '-'}`;
		case 'area':
			return `area|${descriptor.color}|${descriptor.width}|${descriptor.height}|${descriptor.luminance}|${descriptor.castShadow}|${vec(descriptor.panel)}${descriptor.artistic === undefined ? '' : `|artistic:${descriptor.artistic.scale}`}`;
		case 'spot':
			return `spot|${descriptor.color}|${descriptor.intensity}|${descriptor.distance}|${descriptor.decay}|${descriptor.angle}|${descriptor.penumbra}|${descriptor.castShadow}|${descriptor.shadowNear ?? '-'}|${descriptor.shadowFar ?? '-'}|${descriptor.shadowRefused ?? '-'}`;
		case 'sun':
		case 'moon': {
			const { shadow } = descriptor;
			const prefix = descriptor.kind;
			const camera = shadow.camera;
			return [
				prefix,
				descriptor.color,
				descriptor.intensity,
				descriptor.castShadow,
				vec(descriptor.position),
				vec(descriptor.target),
				shadow.mapSize,
				shadow.bias,
				shadow.normalBias,
				shadow.radius,
				camera.left,
				camera.right,
				camera.top,
				camera.bottom,
				camera.near,
				camera.far,
			].join('|');
		}
	}
}
