/**
 * The one live Slice reading.
 *
 * Temporary **session** state, not a document: one reading at a time, replaced when
 * the creator arms Slice again or draws a second segment, ended by Put back, Escape,
 * a replaced project, a route teardown, the lens leaving World and Preview covering
 * the Stage. It survives tool changes, selection, Plan ↔ 3D, Lift and Undo/Redo —
 * because none of those are the reading's owner. Preview is not one of them: it is
 * the visitor's as-built world, so it ends the reading (and its Face standpoint)
 * rather than carrying either through.
 *
 * It is never serialized, creates no history entry and is never read by visitor or
 * release code: the module lives under `authoring/`, which the visitor boundary tests
 * already exclude, and it exports no writer other than the store.
 *
 * **SL2** adds the drawn arm. `drawn` replaces any live reading, exactly as a new
 * Level does; endpoint/line/depth edits update that reading in place.
 */
import type { LevelDepth, SliceDrawnSide, SliceReading, SliceVec2 } from './slice-cut';

class SliceReadingStore {
	#reading = $state<SliceReading | null>(null);
	/** The drawn cut's Section reading; session state, never authored. */
	#section = $state(false);

	get section(): boolean {
		return this.#section;
	}

	/** Section mounts only on a drawn cut; a reading that ends puts it away. */
	setSection(on: boolean): void {
		if (on && this.#reading?.kind !== 'drawn') return;
		this.#section = on;
	}

	get reading(): SliceReading | null {
		return this.#reading;
	}

	isActive(): boolean {
		return this.#reading !== null;
	}

	/**
	 * Replace any live reading: there is one Slice at a time. A drawn reading
	 * replaces another drawn reading and keeps the Section on it (B.6); a Level
	 * reading has no Section.
	 */
	set(reading: SliceReading): void {
		this.#reading = reading;
		if (reading.kind !== 'drawn') this.#section = false;
	}

	/** Arm Level: no reading becomes To the floor; an existing one is replaced. */
	level(depth: LevelDepth = { kind: 'to-floor' }): void {
		this.#reading = { kind: 'level', depth };
		this.#section = false;
	}

	/**
	 * `Reveal interior` (§6.5): the same Level reading, anchored at the Plan cut
	 * so the storey above lifts away exactly where Plan would cut it. Put back is
	 * unchanged.
	 */
	revealInterior(): void {
		this.#reading = { kind: 'level', depth: { kind: 'to-floor' }, anchor: 'plan-cut' };
		this.#section = false;
	}

	/** Place or replace the one drawn reading; a replaced drawn cut keeps Section (B.6). */
	drawn(input: {
		readonly start: SliceVec2;
		readonly end: SliceVec2;
		readonly hidden: SliceDrawnSide;
		readonly depthMeters: number;
	}): void {
		this.#reading = { kind: 'drawn', ...input };
	}

	/** Narrow or widen the live Level reading's depth. A no-op when not Level. */
	setDepth(depth: LevelDepth): void {
		const reading = this.#reading;
		if (reading === null || reading.kind !== 'level') return;
		this.#reading = { ...reading, depth };
	}

	/** Reverse which side of the one drawn segment is removed. A no-op otherwise. */
	flipDrawn(): void {
		const reading = this.#reading;
		if (reading === null || reading.kind !== 'drawn') return;
		this.#reading = {
			...reading,
			hidden: reading.hidden === 'left' ? 'right' : 'left',
		};
	}

	/** Move the drawn depth ray. A no-op when not drawn. */
	setDrawnDepth(depthMeters: number): void {
		const reading = this.#reading;
		if (reading === null || reading.kind !== 'drawn' || !Number.isFinite(depthMeters)) return;
		this.#reading = { ...reading, depthMeters };
	}

	/** Move/resize the one drawn segment without changing its side or depth. */
	setDrawnSegment(input: { readonly start: SliceVec2; readonly end: SliceVec2 }): void {
		const reading = this.#reading;
		if (reading === null || reading.kind !== 'drawn') return;
		if (![input.start[0], input.start[1], input.end[0], input.end[1]].every(Number.isFinite))
			return;
		this.#reading = { ...reading, start: input.start, end: input.end };
	}

	/** Put back: end the reading. Named for the control the creator presses. */
	putBack(): void {
		this.#reading = null;
		this.#section = false;
	}

	/** End the reading without a control: a replaced project, or a teardown. */
	clear(): void {
		this.#reading = null;
		this.#section = false;
	}
}

export const sliceReading = new SliceReadingStore();
