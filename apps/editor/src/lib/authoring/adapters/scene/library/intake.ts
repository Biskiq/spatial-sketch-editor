/**
 * One pending My Objects insertion, handed to the Place instrument.
 *
 * Two journeys arrive at a project with a saved copy to insert: *Open editable
 * copy* (a new project, placed at the datum) and *Place copy in World* (an existing
 * project, armed for the creator to click a position). Both go through the same
 * Place session and the same `place-form-copy` planner as the My Objects section;
 * this module only carries the request from the route (which reads the address) to
 * the instrument (which owns the session). It is session state, never serialized,
 * and is taken exactly once, so a reload or a second visit never inserts twice.
 */
/** The library kinds that can seed or insert into a project. */
export type LibraryCopyKind = 'form' | 'object-definition';

export type FormCopyIntake = {
	readonly kind: 'form';
	readonly itemId: string;
	/** `arm` waits for the creator's click; `datum` places at X/Z 0 with yaw 0. */
	readonly mode: 'arm' | 'datum';
	/**
	 * The exact entity id a cross-project transfer copy must occupy, so its
	 * accepted insertion can be told from any other new entity. Omitted for
	 * Open editable copy, which mints its own id.
	 */
	readonly entityId?: string;
};

/**
 * One saved assembly to insert at the datum of a project.
 *
 * Unlike a form copy, an assembly insertion has no pointer arm: it captures a
 * fresh root, definition and part identities and installs them through the one
 * `place-object-definition-copy` result at X/Z 0, yaw 0.
 */
export type ObjectDefinitionCopyIntake = {
	readonly kind: 'object-definition';
	readonly itemId: string;
	readonly mode: 'datum';
};

export type LibraryCopyIntake = FormCopyIntake | ObjectDefinitionCopyIntake;

const pending = new Map<string, LibraryCopyIntake>();

export function requestFormCopyIntake(
	projectId: string,
	intake: Omit<FormCopyIntake, 'kind'>,
): void {
	pending.set(projectId, { kind: 'form', ...intake });
}

export function requestObjectDefinitionCopyIntake(
	projectId: string,
	intake: Omit<ObjectDefinitionCopyIntake, 'kind'>,
): void {
	pending.set(projectId, { kind: 'object-definition', ...intake });
}

export function peekFormCopyIntake(projectId: string): LibraryCopyIntake | null {
	return pending.get(projectId) ?? null;
}

/** Take the pending request; a second take answers `null`. */
export function takeFormCopyIntake(projectId: string): LibraryCopyIntake | null {
	const intake = pending.get(projectId) ?? null;
	pending.delete(projectId);
	return intake;
}
