/**
 * G1 energy control: a source's flux is emitted once.
 *
 * A shaped fixture's visible face (the Area's luminous rectangle, a linked
 * Glow) is decorative and emits nothing; the sampled emitter owns the flux. A
 * punctual "proxy" placed on a rectangle's face is the same fixture's light a
 * second time. It is admitted, because the author may have meant it, but it is
 * detected here and the product carries `duplicate-proxy-energy`, so a doubled
 * fixture is never reported as physical.
 */
import { emitterNormal, type RectEmitter, type Vec3 } from './sampling';

/** How far off a face a proxy may sit and still be that face's light, metres. */
export const PROXY_PLANE_TOLERANCE = 0.05;
/** How far outside a face's edges a proxy may sit, as a fraction of each half-axis. */
export const PROXY_EDGE_MARGIN = 0.1;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** True when a punctual source at `position` sits on the rectangle's face. */
export function onEmitterFace(rect: RectEmitter, position: Vec3): boolean {
	const d = sub(position, rect.center);
	if (Math.abs(dot(d, emitterNormal(rect))) > PROXY_PLANE_TOLERANCE) return false;
	const limit = 1 + PROXY_EDGE_MARGIN;
	const along = (axis: Vec3) => Math.abs(dot(d, axis)) / dot(axis, axis);
	return along(rect.u) <= limit && along(rect.v) <= limit;
}

/** Keys of punctual sources that duplicate a rectangle's flux. */
export function duplicatedProxies(
	rects: readonly { readonly key: string; readonly emitter: RectEmitter }[],
	points: readonly { readonly key: string; readonly position: Vec3 }[],
): { readonly proxy: string; readonly emitter: string }[] {
	const found: { proxy: string; emitter: string }[] = [];
	for (const point of points)
		for (const rect of rects)
			if (onEmitterFace(rect.emitter, point.position))
				found.push({ proxy: point.key, emitter: rect.key });
	return found;
}
