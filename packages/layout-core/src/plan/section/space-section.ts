/**
 * `space-section.ts` — a Space's cut, floor and lid lines and open-side marks
 * (C.4).
 *
 * A Space is an enclosure reading, not material: its fill never occludes (N14)
 * and it contributes no faces. The fill, the floor line and the lid line are
 * `cut`; an open-side crossing is a `symbol` span.
 */
import type { CompiledRoom } from '../../geometry/types';
import {
	lineIntervalsInRing,
	segmentLineHit,
	SECTION_CONTACT_METERS,
	SECTION_STATION_EPSILON,
	type SectionFrame,
} from './frame';
import type {
	SectionFragment,
	SectionFragmentRole,
	SectionSourceGeometry,
	SectionVec2,
} from './types';

function fragmentOf(
	room: CompiledRoom,
	generationId: string,
	stream: 'cut' | 'symbol',
	role: SectionFragmentRole,
	geometry: SectionFragment['geometry'],
): SectionFragment {
	return {
		ref: {
			sourceId: room.roomId,
			sourceKind: 'room-floor',
			generationId,
			stream,
			subRef: null,
		},
		geometry,
		membership: 'included',
		role,
		depth: { near: SECTION_CONTACT_METERS, far: SECTION_CONTACT_METERS },
		revealed: false,
	};
}

export function spaceSectionGeometry(
	room: CompiledRoom,
	frame: SectionFrame,
	generationId: string,
): SectionSourceGeometry {
	const cut: SectionFragment[] = [];
	const symbol: SectionFragment[] = [];
	const floorV = frame.v(room.floorElevation);
	const ceilingV = frame.v(room.ceilingElevation);
	const height = room.ceilingElevation - room.floorElevation;
	for (const interval of lineIntervalsInRing(
		room.floorPolygon,
		frame.lineOrigin,
		frame.parameters.along,
	)) {
		const start = Math.max(interval.start, -frame.parameters.halfLength);
		const end = Math.min(interval.end, frame.parameters.halfLength);
		if (!(end - start > SECTION_STATION_EPSILON)) continue;
		const fill: SectionVec2[] = [
			[start, floorV],
			[end, floorV],
			[end, ceilingV],
			[start, ceilingV],
		];
		if (height > 1e-6) {
			cut.push(
				fragmentOf(room, generationId, 'cut', 'space', {
					kind: 'polygon',
					polygon: fill,
				}),
			);
		}
		cut.push(
			fragmentOf(room, generationId, 'cut', 'floor', {
				kind: 'span',
				start: [start, floorV],
				end: [end, floorV],
			}),
		);
		if (room.overhead === 'closed') {
			cut.push(
				fragmentOf(room, generationId, 'cut', 'lid', {
					kind: 'span',
					start: [start, ceilingV],
					end: [end, ceilingV],
				}),
			);
		}
		for (const edge of room.openSides ?? []) {
			const hit = segmentLineHit(edge.start, edge.end, frame.lineOrigin, frame.parameters.along);
			if (hit === null) continue;
			if (hit.u < start - SECTION_STATION_EPSILON || hit.u > end + SECTION_STATION_EPSILON)
				continue;
			symbol.push(
				fragmentOf(room, generationId, 'symbol', 'open-side', {
					kind: 'span',
					start: [hit.u, floorV],
					end: [hit.u, ceilingV],
				}),
			);
		}
	}
	return {
		sourceId: room.roomId,
		sourceKind: 'room-floor',
		cut,
		symbol,
		faces: [],
	};
}

/** The Space's plan body for membership: its own floor polygon. */
export function spaceBody(room: CompiledRoom) {
	return room.floorPolygon.length >= 3 ? [[...room.floorPolygon]] : [];
}
