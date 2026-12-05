/** ML11b chain base and height, kept out of the chain planner's long body. */
import { MAX_LAYOUT_DIMENSION_METERS } from '../geometry/limits';
import type { WallChainPlanOptions, WallChainRejection } from './chain-types';
import { resolveWallBirthHeightAtHorizon, WALL_AUTHORING_DEFAULT_HEIGHT } from './heights';

/** The chain's one base, or the refusal for an out-of-envelope value. */
export function resolveChainBase(
	baseOffset: number | undefined,
): number | { rejection: WallChainRejection } {
	const value = baseOffset ?? 0;
	if (!Number.isFinite(value) || Math.abs(value) > MAX_LAYOUT_DIMENSION_METERS) {
		return {
			rejection: {
				code: 'dimension_out_of_range',
				message: `A Wall base must be within ±${MAX_LAYOUT_DIMENSION_METERS} m`,
			},
		};
	}
	return value;
}

/**
 * G0: a pre-ML11b caller that names neither a base nor headroom keeps the
 * historical compound-chain default exactly. The horizon rule applies once
 * either field is supplied (Ink always supplies its working horizon).
 */
export function resolveChainHeight(
	options: WallChainPlanOptions,
	startJunctionId: string | null,
): number | { rejection: WallChainRejection } {
	const horizonAware = options.baseOffset !== undefined || options.maxHeight !== undefined;
	const height = horizonAware
		? resolveWallBirthHeightAtHorizon(
				options.baseline,
				startJunctionId,
				options.baseOffset ?? 0,
				options.height,
				options.maxHeight,
			)
		: (options.height ?? WALL_AUTHORING_DEFAULT_HEIGHT);
	if (!(height > 0)) {
		return {
			rejection: {
				code: 'dimension_out_of_range',
				message:
					options.maxHeight === undefined
						? 'A Wall must have a positive height'
						: 'There is no headroom for a Wall below the next Level; lower the height sheet',
			},
		};
	}
	return height;
}
