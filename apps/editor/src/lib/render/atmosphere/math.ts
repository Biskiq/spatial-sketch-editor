/** Small, allocation-light vector and photometric helpers for the LF4 atmosphere. */

import type { Rgb, Vec3 } from './types';

export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function length(v: Vec3): number {
	return Math.hypot(v[0], v[1], v[2]);
}

export function normalize(v: Vec3): Vec3 {
	const l = length(v);
	if (!(l > 0) || !Number.isFinite(l)) {
		throw new Error('direction must be a finite non-zero vector');
	}
	return [v[0] / l, v[1] / l, v[2] / l];
}

/** Rec.709 luminance of a linear-sRGB triple. */
export function rec709Luminance(color: Rgb): number {
	return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

export function normalizeLuminance(color: Rgb): Rgb {
	const y = rec709Luminance(color);
	if (!(y > 0) || !Number.isFinite(y)) throw new Error('RGB triple has no positive luminance');
	return [color[0] / y, color[1] / y, color[2] / y];
}

export function expRgb(opticalDepth: Rgb): Rgb {
	return [Math.exp(-opticalDepth[0]), Math.exp(-opticalDepth[1]), Math.exp(-opticalDepth[2])];
}

export function scaleRgb(color: Rgb, factor: number): Rgb {
	return [color[0] * factor, color[1] * factor, color[2] * factor];
}

export function addRgb(a: Rgb, b: Rgb): Rgb {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function assertNonNegativeFinite(value: number, name: string): void {
	if (!Number.isFinite(value) || value < 0) {
		throw new RangeError(`${name} must be a finite non-negative number`);
	}
}

export function assertPositiveInteger(value: number, name: string): void {
	if (!Number.isInteger(value) || value < 1) {
		throw new RangeError(`${name} must be a positive integer`);
	}
}
