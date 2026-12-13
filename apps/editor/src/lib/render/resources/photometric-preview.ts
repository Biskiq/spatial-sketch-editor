/**
 * G1 photometric Point preview: the pinned Type C table as a raster light color.
 *
 * A Point with a profile must draw `I(ω) = candela · h(ω)/peak` and keep the
 * raster shadow map as its visibility. Three's `AnalyticLightNode` multiplies
 * `light.colorNode` by the shadow node **after** the color is evaluated, so a
 * color node that carries the angular factor puts the factor upstream of shadow
 * evaluation: the shadow map scales the directional term as a whole. That is the
 * same order a Spot's cone takes, and it needs no second light or correction
 * bank.
 *
 * The table is sampled from a small half-float LUT in the light's own frame:
 * γ from the table axis (local −Z) and C about it. A Point covers the full
 * sphere, so the LUT is a 360×181 lookup with the horizontal seam wrapped. The
 * stored uniform is `candela` along the table peak; the LUT is normalized by
 * that peak, so the node's mean radiant intensity is the authored flux.
 *
 * The node composes with any color node a realization hook already set (E2's
 * fog transmittance, for example): `base × h/peak`, never a replacement. When no
 * profile is pinned the factor is 1 and the node is a no-op pass-through.
 */
import {
	ClampToEdgeWrapping,
	Color,
	DataTexture,
	DataUtils,
	HalfFloatType,
	LinearFilter,
	PointLight,
	RedFormat,
	RepeatWrapping,
	Vector3,
} from 'three';
import {
	acos,
	atan,
	clamp,
	dot,
	fract,
	mix,
	positionWorld,
	texture,
	uniform,
	vec2,
	vec3,
} from 'three/tsl';
import { tableIntensity } from '@portfolio/project-model/photometry';
import type { PhotometricProfileDescriptor } from './light-descriptor';

type TslNode = any;

/** The LUT's horizontal and vertical sample counts (C, γ). */
const LUT_WIDTH = 360;
const LUT_HEIGHT = 181;

const luts = new Map<string, DataTexture>();

/** A 1×1 white texture for the unprofiled pass-through. */
function emptyLut(): DataTexture {
	return new DataTexture(new Uint16Array([DataUtils.toHalfFloat(1)]), 1, 1, RedFormat);
}

/**
 * The profile's LUT in the table's own scale, normalized by `peak`. The cached
 * texture depends on the canonical table digest, the peak and the LUT size.
 */
function profileLut(profile: PhotometricProfileDescriptor): DataTexture {
	const { table, peak, digest } = profile;
	const key = `${digest}:${peak}:${table.vertical.length}:${table.horizontal.length}`;
	const cached = luts.get(key);
	if (cached !== undefined) return cached;
	const data = new Uint16Array(LUT_WIDTH * LUT_HEIGHT);
	const scale = peak > 0 ? 1 / peak : 0;
	for (let y = 0; y < LUT_HEIGHT; y++) {
		const gamma = (y * 180) / (LUT_HEIGHT - 1);
		for (let x = 0; x < LUT_WIDTH; x++) {
			const c = (x * 360) / LUT_WIDTH;
			data[y * LUT_WIDTH + x] = DataUtils.toHalfFloat(
				Math.max(0, tableIntensity(table, gamma, c)) * scale,
			);
		}
	}
	const lut = new DataTexture(data, LUT_WIDTH, LUT_HEIGHT, RedFormat, HalfFloatType);
	lut.wrapS = RepeatWrapping;
	lut.wrapT = ClampToEdgeWrapping;
	lut.minFilter = LinearFilter;
	lut.magFilter = LinearFilter;
	lut.generateMipmaps = false;
	lut.needsUpdate = true;
	luts.set(key, lut);
	return lut;
}

export type PhotometricPreview = {
	/** The `h/peak` factor node, to multiply with the realized light color. */
	readonly node: TslNode;
	/** Apply a profile, or disable the factor for an isotropic Point. */
	update(profile: PhotometricProfileDescriptor | undefined): void;
	dispose(): void;
};

/**
 * Build the direction factor for one realized Point. `light` is read at render
 * time, so a moved or turned holder updates the factor with no rebuild.
 */
export function createPhotometricPreview(light: PointLight): PhotometricPreview {
	const empty = emptyLut();
	const lut = texture(empty);
	const enabled = uniform(0);
	const position = uniform(new Vector3()).onRenderUpdate(function (this: {
		value: Vector3;
	}) {
		return light.getWorldPosition(this.value);
	});
	const axisX = uniform(new Vector3()).onRenderUpdate(function (this: { value: Vector3 }) {
		return this.value.fromArray(light.matrixWorld.elements, 0).normalize();
	});
	const axisY = uniform(new Vector3()).onRenderUpdate(function (this: { value: Vector3 }) {
		return this.value.fromArray(light.matrixWorld.elements, 4).normalize();
	});
	const axisZ = uniform(new Vector3()).onRenderUpdate(function (this: { value: Vector3 }) {
		return this.value.fromArray(light.matrixWorld.elements, 8).normalize();
	});
	// From the light to the shaded point: the direction the table describes.
	const toSurface: TslNode = positionWorld.sub(position);
	const direction: TslNode = toSurface.div(toSurface.length().max(1e-8));
	const local: TslNode = vec3(dot(direction, axisX), dot(direction, axisY), dot(direction, axisZ));
	// γ = 0 along local −Z; C = 0 toward local +X. `fract` maps both ±180° to
	// the same seam and keeps C = 270° at u = 0.75.
	const gamma = acos(clamp(local.z.negate(), -1, 1));
	const c = atan(local.y, local.x);
	const u = fract(c.div(2 * Math.PI));
	const v = gamma.div(Math.PI);
	const factor = mix(1, lut.sample(vec2(u, v)).r, enabled);
	return {
		node: factor,
		update(profile) {
			if (profile === undefined) {
				enabled.value = 0;
				return;
			}
			lut.value = profileLut(profile);
			enabled.value = 1;
		},
		dispose() {
			// The LUT is shared by every light with the same profile; the empty
			// texture is per node and has no GPU allocation until it is bound.
			enabled.value = 0;
		},
	};
}

/** A radiant color node for the no-hook case: `color × intensity` per render. */
export function radiantColorNode(light: PointLight): TslNode {
	return uniform(new Color()).onRenderUpdate(function (this: { value: Color }) {
		return this.value.copy(light.color).multiplyScalar(light.intensity);
	});
}
