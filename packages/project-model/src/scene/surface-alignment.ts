/**
 * Scene-owned assignment-local Align.
 *
 * `SceneSurfaceFinish.alignment` is the one authored field that moves a shared
 * Finish's sampling on exactly one certified surface. It is absent for identity,
 * bounded, canonical, and only admitted on a Wall side, Room floor or Region top
 * (the same certified metre charts the Align entry uses). Geometry facts stay
 * Layout-owned: this module validates authored numbers, never a chart.
 */
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import type { ShapeReader } from '../strict-shape';
import {
	isIdentityMetricAlignment,
	METRIC_ALIGNMENT_OFFSET_LIMIT_METERS,
	METRIC_ALIGNMENT_SCALE_MAX,
	METRIC_ALIGNMENT_SCALE_MIN,
	normalizeAlignmentMeter,
	wrapAlignmentAngle,
	type MetricAlignment,
} from '../materials/alignment';

export type SceneSurfaceAlignment = MetricAlignment;

export const SURFACE_ALIGNMENT_SCALE_MIN = METRIC_ALIGNMENT_SCALE_MIN;
export const SURFACE_ALIGNMENT_SCALE_MAX = METRIC_ALIGNMENT_SCALE_MAX;
export const SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS = METRIC_ALIGNMENT_OFFSET_LIMIT_METERS;

/** The surfaces an authored alignment is admitted on. */
export function surfaceAdmitsAlignment(surface: LayoutSurfaceRef): boolean {
	if (surface.kind === 'wall-side' || surface.kind === 'room-floor') return true;
	return surface.kind === 'region-face' && surface.face === 'top';
}

export type SurfaceAlignmentRead =
	| { readonly kind: 'absent' }
	| { readonly kind: 'ok'; readonly value: SceneSurfaceAlignment }
	| { readonly kind: 'invalid' };

function readNumber(reader: ShapeReader, raw: unknown, path: string): number | null {
	return reader.number(raw, path);
}

/**
 * Read one canonical alignment. Identity is refused: the field's absent form is
 * the only identity, exactly as an empty assignment list is omitted.
 */
export function readSurfaceAlignment(
	reader: ShapeReader,
	raw: unknown,
	path: string,
): SurfaceAlignmentRead {
	if (raw === undefined) return { kind: 'absent' };
	const record = reader.object(raw, path, ['scale', 'angle', 'offsetMeters']);
	if (record === null) return { kind: 'invalid' };
	const scale = readNumber(reader, record.scale, `${path}.scale`);
	const angle = readNumber(reader, record.angle, `${path}.angle`);
	const offset = record.offsetMeters;
	if (scale === null || angle === null) return { kind: 'invalid' };
	if (
		!Array.isArray(offset) ||
		offset.length !== 2 ||
		offset.some((value) => typeof value !== 'number' || !Number.isFinite(value))
	) {
		reader.problem(
			`${path}.offsetMeters`,
			'surface_alignment_invalid',
			`${path}.offsetMeters must be two finite metre values`,
		);
		return { kind: 'invalid' };
	}
	const offsetMeters = offset as [number, number];
	if (scale < SURFACE_ALIGNMENT_SCALE_MIN || scale > SURFACE_ALIGNMENT_SCALE_MAX) {
		reader.problem(
			`${path}.scale`,
			'surface_alignment_out_of_range',
			`${path}.scale must be within [${SURFACE_ALIGNMENT_SCALE_MIN}, ${SURFACE_ALIGNMENT_SCALE_MAX}]`,
		);
		return { kind: 'invalid' };
	}
	if (angle < 0 || angle >= Math.PI * 2) {
		reader.problem(
			`${path}.angle`,
			'surface_alignment_out_of_range',
			`${path}.angle must be normalized into [0, 2π)`,
		);
		return { kind: 'invalid' };
	}
	if (
		Math.abs(offsetMeters[0]) > SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS ||
		Math.abs(offsetMeters[1]) > SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS
	) {
		reader.problem(
			`${path}.offsetMeters`,
			'surface_alignment_out_of_range',
			`${path}.offsetMeters must stay within ±${SURFACE_ALIGNMENT_OFFSET_LIMIT_METERS} m`,
		);
		return { kind: 'invalid' };
	}
	const value: SceneSurfaceAlignment = {
		scale,
		angle: wrapAlignmentAngle(angle),
		offsetMeters: [
			normalizeAlignmentMeter(offsetMeters[0]),
			normalizeAlignmentMeter(offsetMeters[1]),
		],
	};
	if (
		angle !== value.angle ||
		offsetMeters[0] !== value.offsetMeters[0] ||
		offsetMeters[1] !== value.offsetMeters[1]
	) {
		reader.problem(
			path,
			'surface_alignment_not_normal',
			`${path} must be stored in its canonical form`,
		);
		return { kind: 'invalid' };
	}
	if (isIdentityMetricAlignment(value)) {
		reader.problem(
			path,
			'surface_alignment_not_normal',
			`${path} must be omitted when it is identity`,
		);
		return { kind: 'invalid' };
	}
	return { kind: 'ok', value };
}

/**
 * The authored alignment, normalized for a planner from a caller payload. The
 * planner refuses out-of-range values before this is called; normalization only
 * pins −0 and the angle interval for equality.
 */
export function normalizeSceneSurfaceAlignment(input: {
	readonly scale: number;
	readonly angle: number;
	readonly offsetMeters: readonly [number, number];
}): SceneSurfaceAlignment {
	return {
		scale: input.scale,
		angle: wrapAlignmentAngle(input.angle),
		offsetMeters: [
			normalizeAlignmentMeter(input.offsetMeters[0]),
			normalizeAlignmentMeter(input.offsetMeters[1]),
		],
	};
}

export function surfaceAlignmentIsIdentity(alignment: SceneSurfaceAlignment): boolean {
	return isIdentityMetricAlignment(alignment);
}
