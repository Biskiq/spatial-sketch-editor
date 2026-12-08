/**
 * The geographic Sky's visible bodies.
 *
 * The disc-free field is the background; these two sprites add the Sun and Moon
 * discs over it. They are ordinary scene objects with depth testing, so a wall
 * occludes them, and they sit on the default render layer so LF3's capture
 * camera (masked to the capture layer) excludes both. Direct BRDF shading
 * therefore owns the sharp body lobe exactly once.
 *
 * The Moon texture is regenerated from the effective phase angle and the
 * sprite is rotated so its bright limb follows the projected effective Sun.
 * Radiance comes from the same `ResolvedCelestialBody` the photometry uses.
 * The 0.35°-ish discs are drawn at a fixed far distance inside the Stage camera
 * far plane; angular size is preserved by scaling with distance.
 */

import {
	CanvasTexture,
	Color,
	Group,
	LinearFilter,
	NoColorSpace,
	Sprite,
	SpriteMaterial,
	type Camera,
	Vector3,
} from 'three';
import type { GeographicBodyReading, GeographicEnvironmentLook } from './geographic-environment';

export const SKY_BODY_DISTANCE = 900;
const MOON_TEXTURE_SIZE = 128;
const SUN_TEXTURE_SIZE = 128;

function sunTexture(): CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = SUN_TEXTURE_SIZE;
	canvas.height = SUN_TEXTURE_SIZE;
	const context = canvas.getContext('2d')!;
	const image = context.createImageData(SUN_TEXTURE_SIZE, SUN_TEXTURE_SIZE);
	const center = SUN_TEXTURE_SIZE / 2;
	for (let y = 0; y < SUN_TEXTURE_SIZE; y += 1) {
		for (let x = 0; x < SUN_TEXTURE_SIZE; x += 1) {
			const dx = (x + 0.5 - center) / center;
			const dy = (y + 0.5 - center) / center;
			const radius = Math.hypot(dx, dy);
			const alpha = Math.min(1, Math.max(0, (1 - radius) * center * 0.75));
			const offset = (y * SUN_TEXTURE_SIZE + x) * 4;
			image.data[offset] = 255;
			image.data[offset + 1] = 255;
			image.data[offset + 2] = 255;
			image.data[offset + 3] = Math.round(alpha * 255);
		}
	}
	context.putImageData(image, 0, 0);
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = NoColorSpace;
	texture.magFilter = LinearFilter;
	texture.minFilter = LinearFilter;
	texture.generateMipmaps = false;
	return texture;
}

function moonTexture(phaseAngleDegrees: number): CanvasTexture {
	const canvas = document.createElement('canvas');
	canvas.width = MOON_TEXTURE_SIZE;
	canvas.height = MOON_TEXTURE_SIZE;
	const context = canvas.getContext('2d')!;
	const image = context.createImageData(MOON_TEXTURE_SIZE, MOON_TEXTURE_SIZE);
	const center = MOON_TEXTURE_SIZE / 2;
	const alpha = (phaseAngleDegrees * Math.PI) / 180;
	const sin = Math.sin(alpha);
	const cos = Math.cos(alpha);
	// The texture's bright limb points along +X; the sprite's screen rotation
	// aligns it with the projected effective Sun.
	for (let y = 0; y < MOON_TEXTURE_SIZE; y += 1) {
		for (let x = 0; x < MOON_TEXTURE_SIZE; x += 1) {
			const dx = (x + 0.5 - center) / center;
			const dy = (y + 0.5 - center) / center;
			const radiusSquared = dx * dx + dy * dy;
			const offset = (y * MOON_TEXTURE_SIZE + x) * 4;
			if (radiusSquared >= 1) continue;
			const normalZ = Math.sqrt(Math.max(0, 1 - radiusSquared));
			// Illumination of a visible surface normal by the effective Sun in the
			// same plane: x·sin α + n_z·cos α. The terminator is the zero crossing.
			const lit = dx * sin + normalZ * cos;
			const edge = Math.min(1, Math.max(0, (1 - Math.sqrt(radiusSquared)) * center * 0.75));
			const cover = Math.min(1, Math.max(0, lit * center * 0.75));
			const value = Math.round(Math.min(edge, cover) * 255);
			image.data[offset] = 255;
			image.data[offset + 1] = 255;
			image.data[offset + 2] = 255;
			image.data[offset + 3] = value;
		}
	}
	context.putImageData(image, 0, 0);
	const texture = new CanvasTexture(canvas);
	texture.colorSpace = NoColorSpace;
	texture.magFilter = LinearFilter;
	texture.minFilter = LinearFilter;
	texture.generateMipmaps = false;
	return texture;
}

function sprite(texture: CanvasTexture): Sprite {
	const material = new SpriteMaterial({
		map: texture,
		transparent: true,
		depthTest: true,
		depthWrite: false,
		toneMapped: true,
		fog: false,
	});
	const object = new Sprite(material);
	object.renderOrder = 1;
	return object;
}

function linear(triple: readonly [number, number, number]): Color {
	return new Color(triple[0], triple[1], triple[2]);
}

function scaleFor(radiusDegrees: number): number {
	return 2 * SKY_BODY_DISTANCE * Math.tan((radiusDegrees * Math.PI) / 180);
}

function place(object: Sprite, body: GeographicBodyReading, radiusDegrees: number): void {
	const direction = body.apparentDirection;
	object.position.set(
		direction[0] * SKY_BODY_DISTANCE,
		direction[1] * SKY_BODY_DISTANCE,
		direction[2] * SKY_BODY_DISTANCE,
	);
	const scale = scaleFor(radiusDegrees);
	object.scale.set(scale, scale, 1);
	object.visible =
		body.resolved.apparentVisibleDiscFraction > 0 &&
		body.apparentAltitudeDegrees > -radiusDegrees * 0.5;
}

export type SkyBodies = {
	readonly object: Group;
	update(look: GeographicEnvironmentLook): void;
	/** Keep the bodies at apparent infinity and orient the lunar limb on screen. */
	updateView(camera: Camera): void;
	dispose(): void;
};

export function createSkyBodies(): SkyBodies {
	const group = new Group();
	group.name = 'GeographicSkyBodies';
	const sunMap = sunTexture();
	let moonMap = moonTexture(180);
	let moonPhase = 180;
	const sun = sprite(sunMap);
	const moon = sprite(moonMap);
	const right = new Vector3();
	const up = new Vector3();
	let brightLimb: readonly [number, number, number] | null = null;
	group.add(sun, moon);

	return {
		object: group,
		update(look) {
			sun.material.color.copy(
				linear(
					look.sun.resolved.observedDiscRadiance.map((value) => value * look.gain) as [
						number,
						number,
						number,
					],
				),
			);
			moon.material.color.copy(
				linear(
					look.moon.resolved.litDiscRadiance.map((value) => value * look.gain) as [
						number,
						number,
						number,
					],
				),
			);
			place(sun, look.sun, look.sun.resolved.angularRadiusDegrees);
			place(moon, look.moon, look.moon.resolved.angularRadiusDegrees);
			brightLimb = look.moon.resolved.brightLimbDirection;
			if (Math.abs(look.moon.phaseAngleDegrees - moonPhase) > 0.01) {
				const next = moonTexture(look.moon.phaseAngleDegrees);
				moon.material.map = next;
				moon.material.needsUpdate = true;
				moonMap.dispose();
				moonMap = next;
				moonPhase = look.moon.phaseAngleDegrees;
			}
		},
		updateView(camera) {
			group.position.copy(camera.position);
			if (brightLimb === null) {
				moon.material.rotation = 0;
				return;
			}
			right.setFromMatrixColumn(camera.matrixWorld, 0);
			up.setFromMatrixColumn(camera.matrixWorld, 1);
			const x = brightLimb[0] * right.x + brightLimb[1] * right.y + brightLimb[2] * right.z;
			const y = brightLimb[0] * up.x + brightLimb[1] * up.y + brightLimb[2] * up.z;
			moon.material.rotation = Math.atan2(y, x);
		},
		dispose() {
			group.remove(sun, moon);
			sunMap.dispose();
			moonMap.dispose();
			sun.material.dispose();
			moon.material.dispose();
		},
	};
}
