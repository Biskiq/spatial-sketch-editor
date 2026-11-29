/**
 * The subject base: the one place a compiled floor-local value becomes world.
 *
 * Compiled Layout records mix two vertical conventions, and neither is optional:
 *
 * - **Floor-local** values are measured from the subject's own Level datum:
 *   `CompiledPhysicalWall.height`, `solidSpans[].bottomY/topY`,
 *   `sections[].bottomY/topY`, `CompiledOpening.sillHeight/height/offset`,
 *   `CompiledJunctionLeg.bottomY/topY` and `CompiledLegJoin.bands`, and a Region's
 *   authored `elevation`.
 * - **World** values already include that datum: `bounds3`, a Room's
 *   `floorElevation`/`ceilingElevation`, a Region's `datumY`/`bottomY`/`topY`,
 *   and every query record's `elevation`.
 *
 * A consumer that adds a datum to an already-world value, or forgets to add one
 * to a floor-local value, is wrong only on a raised datum — which is exactly the
 * X0 defect ML0 closes. Every lift goes through `subjectBaseY`, so ML11b's Wall
 * `baseOffset` changes this reader and nothing else (C1).
 */

import type { CompiledLayoutGeometry } from './types';

/**
 * A compiled record whose vertical values are floor-local.
 *
 * `baseOffset` is a Wall's authored base above its Level datum. Format 15 adds it
 * in ML11b; until then every subject has offset 0 and only this reader changes.
 */
export type SubjectBase = {
	readonly floorId: string;
	readonly baseOffset?: number;
};

/** Every compiled Floor's datum, keyed by `floorId`. The only such map in the family. */
export function floorDatumMap(
	compiled: Pick<CompiledLayoutGeometry, 'floors'>,
): Map<string, number> {
	const map = new Map<string, number>();
	for (const floor of compiled.floors) map.set(floor.floorId, floor.elevation);
	return map;
}

/**
 * One compiled Floor's datum in world metres, or `null` when this geometry does
 * not carry that Floor.
 *
 * `null` is deliberate: a caller that has a subject and no datum has contradictory
 * facts, and a silent `0` would place a raised subject on the origin. Callers with
 * a documented origin fallback (a legacy Section body) opt into it explicitly.
 */
export function floorDatumOf(
	compiled: Pick<CompiledLayoutGeometry, 'floors'>,
	floorId: string,
): number | null {
	for (const floor of compiled.floors) {
		if (floor.floorId === floorId) {
			return Number.isFinite(floor.elevation) ? floor.elevation : null;
		}
	}
	return null;
}

/**
 * The world elevation a subject's floor-local values are measured from.
 *
 * The Level datum, plus the Wall's `baseOffset` once ML11b lands. A Scene entity
 * reads the elevation of the qualified surface it rests on instead; that is a
 * Scene-side subject and never reaches this layout-core reader.
 */
export function subjectBaseY(
	compiled: Pick<CompiledLayoutGeometry, 'floors'>,
	subject: SubjectBase,
): number | null {
	const datum = floorDatumOf(compiled, subject.floorId);
	if (datum === null) return null;
	const offset = subject.baseOffset;
	if (offset === undefined) return datum;
	return Number.isFinite(offset) ? datum + offset : null;
}
