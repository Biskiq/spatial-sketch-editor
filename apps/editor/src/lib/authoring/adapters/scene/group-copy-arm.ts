/**
 * The one armed group copy, per project.
 *
 * D8p itself never opens a Library or Fixtures entry point. D8d and D8f arm a
 * copy here; the binding reads the same project's arm on every bind, so a
 * reading change resumes the tool instead of silently disarming it. This is
 * session state, never authored data: nothing here reaches the Scene, history
 * or Save.
 *
 * An arm also has an identity. The surface that armed it claims **that** arm and
 * no other, so a fixture D8d armed, or a group re-armed by another tile, can
 * never light up a tile that no longer owns the placement. Every change advances
 * the project's generation: a read still loading compares the generation it
 * started under, so choosing any competing placement source while it is in
 * flight leaves it unable to arm on completion.
 */
import type { GroupTemplate } from '@portfolio/project-model/scene-planning';

/** Where a group copy derives its origin from. */
export type GroupCopyOriginMode = 'support' | 'overhead' | 'wall';

/**
 * The measured mount facts of an armed fixture (T2 P8).
 *
 * This is the elected fixture's own qualification evidence, not authored Scene
 * truth, and it carries the two geometries separately so no contact tolerance
 * is ever read as a body allowance:
 *
 * - `footprint.outline` is the measured **contact** rectangle in the mount's
 *   in-plane axes: chainage × height on a Wall face, the approved X/−Z basis
 *   under a ceiling. `width` and `depth` are the body's own **plan** extent.
 * - `body` is the body's vertical extent relative to the mount datum (a
 *   ceiling fixture descends, a sconce reaches down).
 *
 * A saved group has no mount facts, so a group copy never asks the one mount
 * predicate.
 */
export type ArmedFixtureMount = {
	readonly id: string;
	readonly mount: 'wall' | 'ceiling';
	/** Measured contact rectangle in mount-frame (u, v): chainage × height on Wall, X/−Z overhead. */
	readonly contact: {
		readonly width: number;
		readonly depth: number;
		readonly outline: readonly (readonly [number, number])[];
	};
	/** Conservative body bounds relative to the mount datum, preserving asymmetric offsets. */
	readonly body: {
		readonly outline: readonly (readonly [number, number])[];
		readonly minY: number;
		readonly maxY: number;
	};
};

/** One group template armed for placement. */
export type ArmedGroupCopy = {
	/** The canonical template, re-read strictly when the session arms. */
	readonly template: GroupTemplate;
	/** The captured cluster name; G1's collision suffix is applied on placement. */
	readonly name: string;
	readonly origin: GroupCopyOriginMode;
	/** Present only for a qualified fixture; a saved group carries none. */
	readonly fixture?: ArmedFixtureMount;
};

let nextArmId = 1;
const armedByProject = new Map<string, ArmedGroupCopy>();
/** The identity of each project's current arm; absent when nothing is armed. */
const armIds = new Map<string, number>();
const generations = new Map<string, number>();

function advance(projectId: string): void {
	generations.set(projectId, (generations.get(projectId) ?? 0) + 1);
}

/**
 * The project's arm generation, as a read in flight must still see it.
 *
 * A caller captures this before an asynchronous read and compares it before
 * arming; any arm or clear in between means another source was chosen first.
 */
export function groupCopyArmGeneration(projectId: string): number {
	return generations.get(projectId) ?? 0;
}

/**
 * Arm one project's group copy; `null` clears it.
 *
 * Returns the identity of the arm just stored, which the arming surface keeps so
 * its readiness and its cancellation name this arm rather than any arm. The copy
 * itself is stored as given: the binding compares the stored arm with the one
 * its session holds by identity.
 */
export function armGroupCopy(projectId: string, copy: ArmedGroupCopy | null): number | null {
	advance(projectId);
	if (copy === null) {
		armedByProject.delete(projectId);
		armIds.delete(projectId);
		return null;
	}
	const armId = nextArmId;
	nextArmId += 1;
	armedByProject.set(projectId, copy);
	armIds.set(projectId, armId);
	return armId;
}

/** The project's armed group copy, or `null`. */
export function peekArmedGroupCopy(projectId: string): ArmedGroupCopy | null {
	return armedByProject.get(projectId) ?? null;
}

/** The identity of the project's armed group copy, or `null` when unarmed. */
export function peekArmedGroupCopyId(projectId: string): number | null {
	return armIds.get(projectId) ?? null;
}

/** Clear one project's armed group copy. */
export function clearArmedGroupCopy(projectId: string): void {
	advance(projectId);
	armedByProject.delete(projectId);
	armIds.delete(projectId);
}
