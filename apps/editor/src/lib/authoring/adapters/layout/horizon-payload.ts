/** One reader for the working-horizon fields both drawing payloads share. */
import { MAX_LAYOUT_DIMENSION_METERS } from '@portfolio/layout-core/geometry';

export type HorizonPayload = {
	readonly baseOffset?: number;
	readonly maxHeight?: number;
};

export function readHorizonPayload(
	payload: Record<string, unknown>,
	noun: 'Chain' | 'Circle',
): HorizonPayload | { readonly message: string } {
	const baseOffset = payload.baseOffset;
	if (
		baseOffset !== undefined &&
		(typeof baseOffset !== 'number' ||
			!Number.isFinite(baseOffset) ||
			Math.abs(baseOffset) > MAX_LAYOUT_DIMENSION_METERS)
	)
		return { message: `${noun} baseOffset must be a finite number within ±1000 m.` };
	const maxHeight = payload.maxHeight;
	if (
		maxHeight !== undefined &&
		(typeof maxHeight !== 'number' || !Number.isFinite(maxHeight) || maxHeight < 0)
	)
		return { message: `${noun} maxHeight must be a finite non-negative number.` };
	return {
		...(baseOffset === undefined ? {} : { baseOffset }),
		...(maxHeight === undefined ? {} : { maxHeight }),
	};
}
