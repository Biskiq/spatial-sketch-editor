import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';

/** Decode the canonical Layout surface key used in Finish issue targets. */
export function repairSurfaceRef(targetKey: string): LayoutSurfaceRef | null {
	if (!targetKey.startsWith('surface:')) return null;
	try {
		const parts: unknown = JSON.parse(targetKey.slice('surface:'.length));
		if (!Array.isArray(parts) || typeof parts[1] !== 'string' || !parts[1]) return null;
		if (
			parts[0] === 'wall-side' &&
			parts.length === 3 &&
			(parts[2] === 'left' || parts[2] === 'right')
		)
			return { kind: 'wall-side', wallId: parts[1], side: parts[2] };
		if (parts[0] === 'room-floor' && parts.length === 2)
			return { kind: 'room-floor', roomId: parts[1] };
		if (parts[0] === 'room-lid' && parts.length === 2)
			return { kind: 'room-lid', roomId: parts[1] };
		if (
			parts[0] === 'region-face' &&
			parts.length === 3 &&
			(parts[2] === 'top' || parts[2] === 'underside')
		)
			return { kind: 'region-face', regionId: parts[1], face: parts[2] };
	} catch {
		/* Invalid target keys are not drawable surfaces. */
	}
	return null;
}
