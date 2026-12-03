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
 * X0 defect ML0 closes. Every lift goes through this module, so ML11b's Wall
 * `baseOffset` changes this reader and nothing else (C1).
 */

/**
 * The Floor facts a base needs: a compiled Floor table, or any record that names
 * one. Only identity and datum are read, so a hand-built snapshot is accepted too.
 */
export type SubjectBaseFloors = {
	readonly floors: readonly { readonly floorId: string; readonly elevation: number }[];
};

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

/**
 * Every compiled Floor's datum, keyed by `floorId`. The only such map in the family.
 *
 * A datum that is not finite is left out: it is not a height, it is a missing
 * height, and the scalar reader refuses it for the same reason.
 */
export function floorDatumMap(compiled: SubjectBaseFloors): Map<string, number> {
	const map = new Map<string, number>();
	for (const floor of compiled.floors) {
		if (Number.isFinite(floor.elevation)) map.set(floor.floorId, floor.elevation);
	}
	return map;
}

/** Lowest compiled datum, used to decide whether an exposed floor has a soffit. */
export function lowestFloorDatum(compiled: SubjectBaseFloors): number {
	let lowest = Infinity;
	for (const elevation of floorDatumMap(compiled).values()) lowest = Math.min(lowest, elevation);
	return lowest;
}

/** The physical ground datum, with the paper origin as the no-Level fallback. */
export function physicalGroundDatum(compiled: SubjectBaseFloors): number {
	const lowest = lowestFloorDatum(compiled);
	return Number.isFinite(lowest) ? lowest : 0;
}

/**
 * One compiled Floor's datum in world metres, or `null` when this geometry does
 * not carry that Floor or carries a non-finite datum for it.
 *
 * `null` is deliberate: a caller that has a subject and no datum has contradictory
 * facts, and a silent `0` would place a raised subject on the origin. Callers with
 * a documented origin fallback opt into it through `subjectBaseReader`.
 */
export function floorDatumOf(compiled: SubjectBaseFloors, floorId: string): number | null {
	for (const floor of compiled.floors) {
		if (floor.floorId === floorId) {
			return Number.isFinite(floor.elevation) ? floor.elevation : null;
		}
	}
	return null;
}

/**
 * The Level datum plus the subject's own offset — the one arithmetic, and the one
 * finite rule.
 *
 * Missing and non-finite are the same fact here: neither is a height, so neither
 * makes a base. `subjectBaseY` answers that with `null`; `subjectBaseReader`
 * answers it with the origin, which is also its answer for a Floor this geometry
 * does not carry. The two readers can never disagree about which subjects have a
 * base — only about how a base-less subject is reported.
 */
function liftedBase(datum: number | null, subject: SubjectBase): number | null {
	if (datum === null || !Number.isFinite(datum)) return null;
	const offset = subject.baseOffset;
	if (offset === undefined) return datum;
	return Number.isFinite(offset) ? datum + offset : null;
}

/**
 * The world elevation a subject's floor-local values are measured from.
 *
 * The Level datum, plus the Wall's `baseOffset` once ML11b lands. A Scene entity
 * reads the elevation of the qualified surface it rests on instead; that is a
 * Scene-side subject and never reaches this layout-core reader.
 */
export function subjectBaseY(compiled: SubjectBaseFloors, subject: SubjectBase): number | null {
	return liftedBase(floorDatumOf(compiled, subject.floorId), subject);
}

/**
 * A subject-base reader: the same lift, with the Floor table indexed once.
 *
 * A consumer that lifts thousands of spans or every Wall of a Section builds this
 * once instead of rescanning the Floor table per record. It takes the **record**,
 * not its `floorId`, so the ML11b Wall `baseOffset` reaches every such consumer
 * without editing one of them.
 *
 * This is also the one **total** policy for a compiled subject. The compiled
 * family always names the Floor it was compiled against, so the origin is reached
 * only by geometry the compiler did not emit — a hand-built snapshot or a
 * truncated compile — or by a datum or `baseOffset` that is not finite. A Section
 * body, a Plan candidate, the route advisory and the occlusion body keep their
 * historical origin there. A caller that must *distinguish* contradictory facts
 * reads `subjectBaseY` and handles `null`; the overhead query is the one such
 * reader (C4). Both forms agree on which subjects have a base; only the report
 * differs.
 */
export type SubjectBaseReader = (subject: SubjectBase) => number;

/** Build the indexed reader over one compiled Layout. */
export function subjectBaseReader(compiled: SubjectBaseFloors): SubjectBaseReader {
	const datums = floorDatumMap(compiled);
	return (subject) => liftedBase(datums.get(subject.floorId) ?? null, subject) ?? 0;
}
