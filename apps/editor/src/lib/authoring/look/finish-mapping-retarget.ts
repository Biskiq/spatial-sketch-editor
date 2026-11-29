import type { Mapping } from '@portfolio/project-model/materials';

/**
 * One mapping moved to another kind, keeping its authored transforms: a UV
 * mapping keeps repeat, rotation and offset when only its set changes, and a
 * metric mapping keeps its rotation and offset when it becomes a UV mapping.
 */
export function retargetMapping(
	current: Mapping,
	kind: 'uv0' | 'uv1' | 'surface',
	realTile: readonly [number, number],
): Mapping {
	if (kind === 'surface') {
		if (current.kind === 'surface') return current;
		if (current.kind === 'target') return { kind: 'surface', metric: current.metric };
		return {
			kind: 'surface',
			metric: {
				tileMeters: [realTile[0], realTile[1]],
				rotation: current.rotation,
				offset: [current.offset[0], current.offset[1]],
			},
		};
	}
	const set: 0 | 1 = kind === 'uv1' ? 1 : 0;
	if (current.kind === 'uv') return { ...current, set };
	return {
		kind: 'uv',
		set,
		repeat: [1, 1],
		rotation: current.metric.rotation,
		offset: [current.metric.offset[0], current.metric.offset[1]],
	};
}
