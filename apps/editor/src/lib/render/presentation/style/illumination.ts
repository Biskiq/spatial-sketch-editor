/**
 * X1 · scene-relative linear illumination for the tonal response.
 *
 * A style's tone must follow the **actual light field**, not a screen-space
 * guess. This module reads the accepted Scene's lights and evaluates an
 * artistic, scene-linear estimate at a surface point:
 *
 * - **direct**: shorthand for the keyed Spot family, with its cone and its
 *   inverse-square falloff;
 * - **first diffuse**: the Point family, separately retained;
 * - **higher diffuse**: the Area family plus a small neutral sky term.
 *
 * The three groups are kept apart and passed to `bounce.ts`, so an authored
 * emphasis changes each contribution exactly once. The returned luminance is
 * relative, not a calibrated photometric measurement: it exists to place a mark
 * in the scene's tonal hierarchy. Nothing here may feed a physical solve or an
 * optical product; the module imports no optical owner.
 *
 * A mark that faces away from every source is dark; a mark under the key is
 * bright. The same geometry under the same lights always gives the same value,
 * so a cold reopen rebuilds an identical tone.
 */
import {
	fluxLumens,
	isSceneLightEntity,
	type RuntimeScene,
	type SceneLightEntity,
} from '@portfolio/project-model/scene';
import { artisticEmphasis, type QualifiedContributions } from './bounce';
import type { StyleBounceEmphasis } from './recipe';

type Vec3 = readonly [number, number, number];
type LinearRgb = [number, number, number];

export type StyleLightSample = {
	/** Relative scene-linear luminance after the artistic grouping. */
	readonly luminance: number;
	/** Normalized light chroma, so a warm key warms the pigment. */
	readonly tint: Vec3;
};

export type StyleLighting = {
	/** Stable identity of the light state a layout was built under. */
	readonly key: string;
	readonly lights: number;
	sample(position: Vec3, normal: Vec3): StyleLightSample;
};

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const normalize = (v: Vec3): Vec3 | null => {
	const length = Math.hypot(v[0], v[1], v[2]);
	return length > 1e-12 ? [v[0] / length, v[1] / length, v[2] / length] : null;
};

/** sRGB channel to linear light. */
function linearChannel(value: number): number {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearColor(hex: string): LinearRgb {
	const clean = hex.replace('#', '');
	const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
	const value = Number.parseInt(full, 16);
	if (!Number.isFinite(value)) return [1, 1, 1];
	return [
		linearChannel(((value >> 16) & 255) / 255),
		linearChannel(((value >> 8) & 255) / 255),
		linearChannel((value & 255) / 255),
	];
}

/** The local −Z emission direction of a Spot or Area, from its Euler rotation. */
function emissionDirection(rotation: Vec3): Vec3 {
	const [x, y, z] = rotation;
	const cx = Math.cos(x);
	const sx = Math.sin(x);
	const cy = Math.cos(y);
	const sy = Math.sin(y);
	const cz = Math.cos(z);
	const sz = Math.sin(z);
	// R = Rz·Ry·Rx applied to (0, 0, −1).
	const ix = -sy;
	const iy = sx * cy;
	const iz = -cx * cy;
	return [
		ix * cz - iy * sz,
		ix * sz + iy * cz,
		iz,
	];
}

function inverseSquare(distance: number, range: number | undefined): number {
	const d2 = Math.max(1e-4, distance * distance);
	if (range === undefined || !(range > 0)) return 1 / d2;
	const window = Math.min(1, Math.max(0, 1 - (distance / range) ** 4));
	return (1 / d2) * window * window;
}

function spotFactor(light: Extract<SceneLightEntity, { light: 'spot' }>, toSurface: Vec3, distance: number): number {
	const direction = emissionDirection(light.rotation as unknown as Vec3);
	const cos = dot(direction, [
		-toSurface[0] / Math.max(1e-9, distance),
		-toSurface[1] / Math.max(1e-9, distance),
		-toSurface[2] / Math.max(1e-9, distance),
	]);
	const angle = Number.isFinite(light.angle) ? Math.min(Math.PI / 2, Math.max(0, light.angle)) : Math.PI / 3;
	const cosOuter = Math.cos(angle);
	const penumbra = Math.min(1, Math.max(0, light.penumbra ?? 0.25));
	if (cos <= cosOuter) return 0;
	if (penumbra <= 0) return 1;
	const inner = Math.cos(angle * (1 - penumbra));
	return inner <= cosOuter ? 1 : Math.min(1, (cos - cosOuter) / (inner - cosOuter));
}

function contributionOf(
	light: SceneLightEntity,
	position: Vec3,
	normal: Vec3,
): { group: 'direct' | 'first' | 'higher'; rgb: LinearRgb } | null {
	if (light.kind !== 'light') return null;
	const color = linearColor(light.color);
	const toSurface: Vec3 = [
		position[0] - light.position[0],
		position[1] - light.position[1],
		position[2] - light.position[2],
	];
	const distance = Math.hypot(toSurface[0], toSurface[1], toSurface[2]);
	if (!(distance > 1e-4)) return null;
	const facing = Math.max(0, -dot(normal, [
		toSurface[0] / distance,
		toSurface[1] / distance,
		toSurface[2] / distance,
	]));
	if (facing <= 0) return null;
	let scalar = 0;
	let group: 'direct' | 'first' | 'higher' = 'direct';
	if (light.light === 'spot') {
		const intensity = Number.isFinite(light.intensity) ? Math.max(0, light.intensity) : 0;
		scalar = intensity * inverseSquare(distance, light.range) * spotFactor(light, toSurface, distance);
		group = 'direct';
	  } else if (light.light === 'point') {
		const intensity = Number.isFinite(light.intensity) ? Math.max(0, light.intensity) : 0;
		scalar = intensity * inverseSquare(distance, 'range' in light ? light.range : undefined);
		group = 'first';
	} else {
		// A Lambert rectangle, approximated by its luminance over its own area.
		const area = Math.max(0, light.width) * Math.max(0, light.height);
		const luminance = area > 0 ? fluxLumens(light.flux) / (Math.PI * area) : 0;
		scalar = luminance * area * inverseSquare(distance, undefined);
		group = 'higher';
	}
	scalar *= facing;
	if (!(scalar > 0) || !Number.isFinite(scalar)) return null;
	return { group, rgb: [color[0] * scalar, color[1] * scalar, color[2] * scalar] };
}

function lightKey(lights: readonly SceneLightEntity[], bounce: StyleBounceEmphasis | undefined): string {
	const parts: string[] = [bounce === undefined ? 'physical' : `artistic:${bounce.firstDiffuse.toFixed(3)}:${bounce.higherDiffuse.toFixed(3)}`];
	for (const light of lights) {
		const anyLight = light as SceneLightEntity & { width?: number; height?: number };
		parts.push(
			[
				light.id,
				light.light,
				light.color,
				light.light === 'area'
					? fluxLumens(light.flux).toFixed(4)
					: (light.intensity ?? 0).toFixed(4),
				('range' in light ? (light.range ?? 0) : 0).toFixed(3),
				light.light === 'spot' ? light.angle.toFixed(4) : '',
				light.light === 'spot' ? (light.penumbra ?? 0).toFixed(3) : '',
				(anyLight.width ?? 0).toFixed(3),
				(anyLight.height ?? 0).toFixed(3),
				light.position.join(','),
				light.rotation.join(','),
			].join('|'),
		);
	}
	return parts.join(';');
}

/**
 * Build the lighting sample for a Scene. Returns null when the Scene carries no
 * usable light, so the caller can keep the neutral physical pigment path.
 */
export function createStyleLighting(
	scene: RuntimeScene | null,
	bounce?: StyleBounceEmphasis,
): StyleLighting | null {
	const lights = (scene?.entities ?? []).filter(isSceneLightEntity);
	if (lights.length === 0) return null;
	const key = lightKey(lights, bounce);
	return {
		key,
		lights: lights.length,
				sample(position, normal) {
			let direct: LinearRgb = [0, 0, 0];
			let first: LinearRgb = [0, 0, 0];
			let higher: LinearRgb = [0.045, 0.045, 0.05];
			let tint: LinearRgb = [0, 0, 0];
			for (const light of lights) {
				const contribution = contributionOf(light, position, normal);
				if (contribution === null) continue;
				if (contribution.group === 'direct') direct = add(direct, contribution.rgb);
				else if (contribution.group === 'first') first = add(first, contribution.rgb);
				else higher = add(higher, contribution.rgb);
				tint = add(tint, contribution.rgb);
			}
			const contributions: QualifiedContributions = {
				direct,
				firstDiffuse: first,
				higherDiffuse: higher,
				named: {},
			};
			const grouped =
				bounce === undefined
					? sumPhysical(contributions)
					: artisticEmphasis(contributions, bounce)?.rgb ?? sumPhysical(contributions);
			const luminance = 0.2126 * grouped[0] + 0.7152 * grouped[1] + 0.0722 * grouped[2];
			const tintLength = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2];
			const normalizedTint: Vec3 =
				tintLength > 1e-9
					? [tint[0] / tintLength, tint[1] / tintLength, tint[2] / tintLength]
					: [1, 1, 1];
			return {
				luminance: Number.isFinite(luminance) ? Math.max(0, luminance) : 0,
				tint: normalizedTint,
			};
		},
	};
}

function add(a: LinearRgb, b: LinearRgb): LinearRgb {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sumPhysical(contributions: QualifiedContributions): LinearRgb {
	return add(
		add(contributions.direct as LinearRgb, contributions.firstDiffuse as LinearRgb),
		contributions.higherDiffuse as LinearRgb,
	);
}
