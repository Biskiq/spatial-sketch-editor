import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { readHorizonPayload } from './horizon-payload';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Circle payload: exact centre and rim points plus optional Wall dimensions. */
export type CircleRoomCreatePayload = {
	readonly center: LayoutVec2;
	readonly rim: LayoutVec2;
	readonly thickness: number | null;
	readonly height: number | null;
	/** The working horizon: the closed Wall's class base. */
	readonly baseOffset?: number;
	/** Headroom below the next Level, replayed only when `height` is null. */
	readonly maxHeight?: number;
};

export function readCircleRoomPayload(
	payload: unknown,
): CircleRoomCreatePayload | { readonly message: string } {
	if (!isRecord(payload)) return { message: 'The Circle payload must be an object.' };
	const expected = ['center', 'rim', 'thickness', 'height', 'baseOffset', 'maxHeight'];
	const unknown = Object.keys(payload).filter((key) => !expected.includes(key));
	if (unknown.length > 0)
		return { message: `The Circle payload cannot carry ${unknown.join(', ')}.` };
	for (const key of ['center', 'rim', 'thickness', 'height'] as const) {
		if (!(key in payload)) return { message: `The Circle payload is missing "${key}".` };
	}
	const point = (value: unknown): LayoutVec2 | null => {
		if (!Array.isArray(value) || value.length !== 2) return null;
		const [x, z] = value as unknown[];
		return typeof x === 'number' &&
			typeof z === 'number' &&
			Number.isFinite(x) &&
			Number.isFinite(z)
			? [x, z]
			: null;
	};
	const center = point(payload.center);
	const rim = point(payload.rim);
	if (center === null || rim === null)
		return { message: 'A Circle needs finite centre and rim [x, z] points.' };
	const optional = (value: unknown): number | null | undefined => {
		if (value === null) return null;
		if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
		return undefined;
	};
	const thickness = optional(payload.thickness);
	const height = optional(payload.height);
	if (thickness === undefined)
		return { message: 'Circle thickness must be null or a finite positive number.' };
	if (height === undefined)
		return { message: 'Circle height must be null or a finite positive number.' };
	const horizon = readHorizonPayload(payload, 'Circle');
	if ('message' in horizon) return horizon;
	return {
		center,
		rim,
		thickness,
		height,
		...(horizon.baseOffset === undefined ? {} : { baseOffset: horizon.baseOffset }),
		...(horizon.maxHeight === undefined ? {} : { maxHeight: horizon.maxHeight }),
	};
}
