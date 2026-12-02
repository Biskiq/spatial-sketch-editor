import type { CompiledRegion } from '../types';
import { LAYOUT_GEOMETRY_EPSILON as EPSILON } from '../openings';
import { orientXZ } from '../robust-orientation';
import { pointOnSegmentAt, stationOnSegment } from './material';
import type { CarrierEdge } from './types';

type Window = { from: number; to: number; bottom: number; top: number };

/** Opposite, collinear edge faces conceal one another only over their common band. */
function contactWindow(edge: CarrierEdge, other: CarrierEdge): Window | null {
	const bottom = Math.max(edge.bottom, other.bottom);
	const top = Math.min(edge.top, other.top);
	if (top - bottom <= EPSILON) return null;
	if (
		orientXZ(edge.from, edge.to, other.from) !== 0 ||
		orientXZ(edge.from, edge.to, other.to) !== 0
	)
		return null;
	const start = stationOnSegment(edge.from, edge.to, other.from);
	const end = stationOnSegment(edge.from, edge.to, other.to);
	const from = Math.max(0, end);
	const to = Math.min(1, start);
	return to > from ? { from, to, bottom, top } : null;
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
	return edges.flatMap((edge) => {
		let remaining = [{ from: 0, to: 1, bottom: edge.bottom, top: edge.top }];
		let contacted = false;
		for (const other of otherEdges) {
			const contact = contactWindow(edge, other);
			if (!contact) continue;
			contacted = true;
			remaining = remaining.flatMap((part) => subtractWindow(part, contact));
		}
		if (!contacted) return [edge];
		return remaining.map(({ from, to, bottom, top }) => ({
			from: pointOnSegmentAt(edge.from, edge.to, from),
			to: pointOnSegmentAt(edge.from, edge.to, to),
			bottom,
			top,
			provenance: edge.provenance,
		}));
	});
}
