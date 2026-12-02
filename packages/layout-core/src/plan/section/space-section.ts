/**
 * `space-section.ts` — a Space's cut, floor and lid lines and open-side marks
 * (C.4).
 *
 * A Space is an enclosure reading, not material: its fill never occludes (N14)
 * and it contributes no faces. The fill, the floor line and the lid line are
 * `cut`; an open-side crossing is a `symbol` span.
 */
import type { LayoutVec2 } from '../../geometry/coordinates';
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
	const line = (rings: readonly LayoutVec2[][], role: 'floor' | 'lid', v: number) => {
		const intervals = rings
			.flatMap((ring) => lineIntervalsInRing(ring, frame.lineOrigin, frame.parameters.along))
			.sort((a, b) => a.start - b.start || a.end - b.end);
		let pending: { start: number; end: number } | undefined;
		const emit = () => {
			if (pending && pending.end > pending.start + SECTION_STATION_EPSILON)
				cut.push(
					fragmentOf(room, generationId, 'cut', role, {
						kind: 'span',
						start: [pending.start, v],
						end: [pending.end, v],
					}),
				);
		};
		for (const interval of intervals) {
			const start = Math.max(interval.start, -frame.parameters.halfLength);
			const end = Math.min(interval.end, frame.parameters.halfLength);
			if (end <= start + SECTION_STATION_EPSILON) continue;
			if (pending && start <= pending.end + SECTION_STATION_EPSILON)
				pending.end = Math.max(end, pending.end);
			else {
				emit();
				pending = { start, end };
			}
		}
		emit();
	};
	line(room.floorRings ?? [room.floorPolygon], 'floor', floorV);
	if (room.overhead === 'closed') line(room.lidRings ?? [room.ceilingPolygon], 'lid', ceilingV);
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
