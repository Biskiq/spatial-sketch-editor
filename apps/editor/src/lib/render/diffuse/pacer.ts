/** Exchange entries handled between two pauses of an assembly; about a third of a millisecond. */
const ENTRIES_PER_PAUSE = 16_384;

/** Says when `ENTRIES_PER_PAUSE` entries have been handled since the last pause. */
export class Pacer {
	private entries = 0;
	did(entries: number): boolean {
		// One is added so that empty rows count too.
		this.entries += entries + 1;
		if (this.entries < ENTRIES_PER_PAUSE) return false;
		this.entries = 0;
		return true;
	}
}
