import type { CompiledRegion } from '../types';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { pointOnSegmentAt, stationOnSegment } from './material';
import type { CarrierEdge } from './types';

type Window = { from: number; to: number; bottom: number; top: number };

function withinLine(
	a: readonly [number, number],
	b: readonly [number, number],
	len: number,
	p: readonly [number, number],
): boolean {
	return Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) <= EPSILON * len;
}

/** Opposite, collinear edge faces conceal one another only over their common band. */
function contactWindow(edge: CarrierEdge, other: CarrierEdge): Window | null {
	const bottom = Math.max(edge.bottom, other.bottom);
	const top = Math.min(edge.top, other.top);
	if (top - bottom <= EPSILON) return null;
	const dx = edge.to[0] - edge.from[0];
	const dz = edge.to[1] - edge.from[1];
	const len = Math.hypot(dx, dz);
	const odx = other.to[0] - other.from[0];
	const odz = other.to[1] - other.from[1];
	const olen = Math.hypot(odx, odz);
	if (len <= EPSILON || olen <= EPSILON || dx * odx + dz * odz >= 0) return null;
	const collinear =
		len >= olen
			? withinLine(edge.from, edge.to, len, other.from) &&
				withinLine(edge.from, edge.to, len, other.to)
			: withinLine(other.from, other.to, olen, edge.from) &&
				withinLine(other.from, other.to, olen, edge.to);
	if (!collinear) return null;
	const start = stationOnSegment(edge.from, edge.to, other.from);
	const end = stationOnSegment(edge.from, edge.to, other.to);
	const rawFrom = Math.max(0, end);
	const rawTo = Math.min(1, start);
	const from = rawFrom * len <= EPSILON ? 0 : rawFrom;
	const to = (1 - rawTo) * len <= EPSILON ? 1 : rawTo;
	return (to - from) * len > EPSILON ? { from, to, bottom, top } : null;
}

function subtractWindow(edge: Window, contact: Window): Window[] {
	const from = Math.max(edge.from, contact.from);
	const to = Math.min(edge.to, contact.to);
	const bottom = Math.max(edge.bottom, contact.bottom);
	const top = Math.min(edge.top, contact.top);
	if (to <= from || top <= bottom) return [edge];
	const rest: Window[] = [];
	if (from > edge.from) rest.push({ ...edge, to: from });
	if (to < edge.to) rest.push({ ...edge, from: to });
	if (bottom > edge.bottom + EPSILON) rest.push({ from, to, bottom: edge.bottom, top: bottom });
	if (top < edge.top - EPSILON) rest.push({ from, to, bottom: top, top: edge.top });
	return rest;
}

export function exposedCarrierEdges(
	region: CompiledRegion,
	edges: readonly CarrierEdge[],
	otherEdges: readonly CarrierEdge[],
): readonly CarrierEdge[] {
	if (region.form && region.form.kind !== 'flat') return edges;
	let exposed: CarrierEdge[] | undefined;
	for (const [index, edge] of edges.entries()) {
		let remaining: Window[] | undefined;
		for (const other of otherEdges) {
			const contact = contactWindow(edge, other);
			if (!contact) continue;
			remaining ??= [{ from: 0, to: 1, bottom: edge.bottom, top: edge.top }];
			remaining = remaining.flatMap((part) => subtractWindow(part, contact));
		}
		if (!remaining) {
			exposed?.push(edge);
			continue;
		}
		exposed ??= edges.slice(0, index);
		for (const { from, to, bottom, top } of remaining) {
			exposed.push({
				from: pointOnSegmentAt(edge.from, edge.to, from),
				to: pointOnSegmentAt(edge.from, edge.to, to),
				bottom,
				top,
				provenance: edge.provenance,
			});
		}
	}
	// The stage uses identity to tell unchanged edges from real lateral contact.
	return exposed ?? edges;
}
