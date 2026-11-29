/**
 * Human names for Finish users.
 *
 * The Wall Card, the Room Card and the Appearance issues drawer name the same
 * Finish users. This is that one naming: the Index display label of the
 * subject (an authored name, else `Wall n` / `Room n`) followed by the part —
 * a Wall side facing a Room is named for it (Inside/Outside on a perimeter
 * Wall, the Room's name on a dividing Wall) and a free Wall's sides are Left
 * and Right.
 */
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import { indexLabels } from '../stage/stage-adapter-host';
import { repairSurfaceRef } from './appearance-issues.svelte';

type LayoutUnitData = ProjectEnvelope['units']['layout']['data'];

export type LayoutDisplayLabels = {
	readonly walls: ReadonlyMap<string, { readonly label: string }>;
	readonly rooms: ReadonlyMap<string, { readonly label: string }>;
};

export function layoutDisplayLabels(layout: LayoutUnitData): LayoutDisplayLabels {
	return {
		walls: indexLabels(
			layout.walls.map((wall) => ({ identity: wall.id, kind: 'Wall', name: wall.name ?? null })),
		),
		rooms: indexLabels(
			layout.rooms.map((room) => ({ identity: room.id, kind: 'Room', name: room.name ?? null })),
		),
	};
}

/** Each side of one Wall named by the Rooms it faces. */
export function wallSideNames(
	layout: LayoutUnitData,
	labels: LayoutDisplayLabels,
	wallId: string,
): {
	readonly order: readonly ('left' | 'right')[];
	readonly nameOf: (side: 'left' | 'right') => string;
} {
	const facing = new Map<'left' | 'right', string>();
	for (const room of layout.rooms) {
		for (const boundary of room.boundary) {
			if (boundary.wallId !== wallId) continue;
			const side = boundary.direction === 'forward' ? 'left' : 'right';
			if (!facing.has(side)) facing.set(side, labels.rooms.get(room.id)?.label ?? 'Room');
		}
	}
	const nameOf = (side: 'left' | 'right'): string => {
		if (facing.size === 0) return side === 'left' ? 'Left side' : 'Right side';
		if (facing.size === 2) return `Faces ${facing.get(side)}`;
		return facing.has(side) ? 'Inside' : 'Outside';
	};
	const order: ('left' | 'right')[] =
		facing.size === 1 && facing.has('right') ? ['right', 'left'] : ['left', 'right'];
	return { order, nameOf };
}

/**
 * The readable place of one issue target key (`entity:<id>` or
 * `surface:<surfaceKey>`): `Wall 1 · Inside`, `Room 2 · Floor`, an object's
 * name. Unknown keys read as a neutral noun, never as the serialized key.
 */
export function finishTargetPlace(envelope: ProjectEnvelope, targetKey: string): string {
	if (targetKey.startsWith('entity:')) {
		const id = targetKey.slice('entity:'.length);
		const entity = envelope.units.scene.data.entities.find((candidate) => candidate.id === id);
		return entity?.name || 'Object';
	}
	const surface = repairSurfaceRef(targetKey);
	if (surface === null) return 'Surface';
	const layout = envelope.units.layout.data;
	const labels = layoutDisplayLabels(layout);
	switch (surface.kind) {
		case 'wall-side': {
			const wall = labels.walls.get(surface.wallId)?.label ?? 'Wall';
			return `${wall} · ${wallSideNames(layout, labels, surface.wallId).nameOf(surface.side)}`;
		}
		case 'room-floor':
			return `${labels.rooms.get(surface.roomId)?.label ?? 'Room'} · Floor`;
		case 'room-lid':
			return `${labels.rooms.get(surface.roomId)?.label ?? 'Room'} · Ceiling`;
		case 'region-face':
			return `Region · ${surface.face === 'top' ? 'Top' : 'Underside'}`;
	}
}
