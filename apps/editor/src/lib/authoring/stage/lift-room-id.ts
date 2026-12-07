import type { StageSelectionEntry } from './semantic-selection';

/** The Room (or Region) a selection or hover entry names in Layout, else null. */
export function liftRoomIdOf(entry: StageSelectionEntry | null | undefined): string | null {
	if (entry === null || entry === undefined || entry.reference.domain !== 'layout') return null;
	const subject = entry.reference.subject;
	return subject.kind === 'room' || subject.kind === 'region' ? subject.id : null;
}
