/**
 * G4 · CP3C.2 exact physical ownership partition for planar words.
 *
 * Reference classifier for frozen planar ownership, used by probes and tests,
 * mirroring the production guard in `forward-walk-handlers.ts`. It classifies
 * actual observed physical events (sheet scatter, dielectric scatter with
 * side/event/delta, opaque intersection with the enclosing medium stack), never
 * query tags or labels.
 */
import type { Vec3 } from '../atmosphere/types';

/** One frozen planar word: `sheetPath === null` is a direct source -> solid word. */
export type PlanarOwnedWord = {
	readonly sheetPath: string | null;
	readonly solidPath: string;
};

/**
 * Raw physical events emitted by the forward walker when a diagnostic observer
 * is attached. They carry only facts of the walked geometry and scattering law.
 */
export type PlanarWalkDiagnosticEvent =
	| {
			readonly kind: 'sheet';
			readonly path: string;
			readonly outcome: 'transmit' | 'reflect' | 'absorbed';
			/** True when the production planar sheet eligibility admits this sheet. */
			readonly eligible: boolean;
	  }
	| {
			readonly kind: 'dielectric';
			readonly path: string;
			readonly side: 'front' | 'back';
			readonly event: 'reflection' | 'transmission';
			readonly delta: boolean;
			/** True when the path is inside this solid after the event. */
			readonly insideAfter: boolean;
			readonly normal: Vec3;
	  }
	| {
			readonly kind: 'opaque';
			readonly path: string;
			/** Enclosing dielectric occurrences immediately before this opaque hit. */
			readonly insidePaths: readonly string[];
			readonly deposited: boolean;
	  };

/** Physical partition label of one point arrival. */
export type PlanarPointPartition = {
	/** Compact stable label, e.g. `sheet:opposite:o0` or `residual`. */
	readonly label: string;
	readonly source: 'sheet' | 'direct' | 'residual';
	readonly mode: 'front-reflection' | 'contact' | 'exit' | 'residual';
	readonly exitFace: 'opposite' | 'side' | 'contact' | null;
	/** Internal reflections inside the matched solid (0, 1, or 2+). */
	readonly internalOrder: number;
	/** Whether every internal reflection had delta measure (required at order 1). */
	readonly deltaInternal: boolean;
	readonly sheetPath: string | null;
	readonly solidPath: string | null;
	/** Exact proposed owner: true when the frozen planar word owns this arrival. */
	readonly owned: boolean;
};

const RESIDUAL: PlanarPointPartition = Object.freeze({
	label: 'residual',
	source: 'residual',
	mode: 'residual',
	exitFace: null,
	internalOrder: 0,
	deltaInternal: true,
	sheetPath: null,
	solidPath: null,
	owned: false,
});

const wordKey = (sheetPath: string | null, solidPath: string): string =>
	`${sheetPath ?? ''}\0${solidPath}`;

const OPPOSITE_DOT = -1 + 1e-6;

/**
 * Stateful per-root observer. Feed every diagnostic event in walk order; call
 * `classification()` immediately before/at an opaque hit to label that arrival.
 * Reset happens automatically after each opaque hit because the production guard
 * discards planar ownership at the first opaque surface.
 */
export class PlanarOwnershipTracker {
	private readonly words: ReadonlySet<string>;
	private sheetPath: string | null = null;
	private phase: 'start' | 'sheet' | 'entered' | 'left' | 'front-reflect' | 'residual' = 'start';
	private enteredPath: string | null = null;
	private entryNormal: Vec3 | null = null;
	private exitNormal: Vec3 | null = null;
	private internalOrder = 0;
	private deltaInternal = true;

	constructor(ownedWords: readonly PlanarOwnedWord[]) {
		this.words = new Set(ownedWords.map((word) => wordKey(word.sheetPath, word.solidPath)));
	}

	private matches(sheetPath: string | null, solidPath: string): boolean {
		return this.words.has(wordKey(sheetPath, solidPath));
	}

	/** Forget per-path state for a new root. */
	reset(): void {
		this.sheetPath = null;
		this.phase = 'start';
		this.enteredPath = null;
		this.entryNormal = null;
		this.exitNormal = null;
		this.internalOrder = 0;
		this.deltaInternal = true;
	}

	/** Consume one observed physical event. */
	observe(event: PlanarWalkDiagnosticEvent): void {
		if (event.kind === 'sheet') {
			if (this.phase !== 'start') {
				this.phase = 'residual';
				return;
			}
			if (event.outcome === 'transmit' && event.eligible) {
				this.sheetPath = event.path;
				this.phase = 'sheet';
			} else {
				this.phase = 'residual';
			}
			return;
		}
		if (event.kind === 'dielectric') {
			this.observeDielectric(event);
			return;
		}
		// Opaque hits end the owned segment; the production guard resets to 4.
		this.phase = 'residual';
	}

	private observeDielectric(
		event: Extract<PlanarWalkDiagnosticEvent, { kind: 'dielectric' }>,
	): void {
		if (this.phase === 'start' || this.phase === 'sheet') {
			const sheetPath = this.phase === 'sheet' ? this.sheetPath : null;
			if (!this.matches(sheetPath, event.path)) {
				this.phase = 'residual';
				return;
			}
			if (event.side === 'front' && event.event === 'transmission' && event.insideAfter) {
				this.phase = 'entered';
				this.enteredPath = event.path;
				this.entryNormal = event.normal;
				this.exitNormal = null;
				this.internalOrder = 0;
				this.deltaInternal = true;
				return;
			}
			if (event.side === 'front' && event.event === 'reflection' && event.delta) {
				this.phase = 'front-reflect';
				this.enteredPath = event.path;
				this.entryNormal = event.normal;
				return;
			}
			this.phase = 'residual';
			return;
		}
		if (this.phase === 'entered') {
			if (event.path !== this.enteredPath) {
				this.phase = 'residual';
				return;
			}
			if (event.event === 'reflection' && event.insideAfter) {
				this.internalOrder += 1;
				if (!event.delta) this.deltaInternal = false;
				return;
			}
			if (
				event.event === 'transmission' &&
				event.side === 'back' &&
				!event.insideAfter
			) {
				this.phase = 'left';
				this.exitNormal = event.normal;
				return;
			}
			this.phase = 'residual';
			return;
		}
		// Once exited or reflected at the front, any further dielectric hit before
		// the receiving opaque surface leaves the disjoint planar owner.
		this.phase = 'residual';
	}

	/**
	 * Classify the arrival at the current opaque hit. Uses the physical state
	 * observed up to this arrival, including whether the receiver lies inside the
	 * matched solid (contact / under-dielectric). Does not mutate state.
	 */
	classification(insidePaths: readonly string[]): PlanarPointPartition {
		if (this.phase === 'front-reflect' && this.enteredPath !== null) {
			const sheetPath = this.sheetPath;
			const solidPath = this.enteredPath;
			return Object.freeze({
				label: `${sheetPath ? 'sheet' : 'direct'}:front-reflection:o0`,
				source: sheetPath ? 'sheet' : 'direct',
				mode: 'front-reflection',
				exitFace: null,
				internalOrder: 0,
				deltaInternal: true,
				sheetPath,
				solidPath,
				owned: true,
			});
		}
		if (this.phase === 'entered' && this.enteredPath !== null) {
			if (!insidePaths.includes(this.enteredPath)) return RESIDUAL;
			const sheetPath = this.sheetPath;
			const order = this.internalOrder;
			const owned =
				this.matches(sheetPath, this.enteredPath) &&
				order <= 1 &&
				(order === 0 || this.deltaInternal);
			return Object.freeze({
				label: `${sheetPath ? 'sheet' : 'direct'}:contact:o${order}${this.deltaInternal ? '' : ':nondelta'}`,
				source: sheetPath ? 'sheet' : 'direct',
				mode: 'contact',
				exitFace: 'contact',
				internalOrder: order,
				deltaInternal: this.deltaInternal,
				sheetPath,
				solidPath: this.enteredPath,
				owned,
			});
		}
		if (this.phase === 'left' && this.enteredPath !== null && this.entryNormal && this.exitNormal) {
			const dot =
				this.entryNormal[0] * this.exitNormal[0] +
				this.entryNormal[1] * this.exitNormal[1] +
				this.entryNormal[2] * this.exitNormal[2];
			const exitFace = dot <= OPPOSITE_DOT ? ('opposite' as const) : ('side' as const);
			const sheetPath = this.sheetPath;
			const order = this.internalOrder;
			const owned =
				this.matches(sheetPath, this.enteredPath) &&
				order <= 1 &&
				(order === 0 || this.deltaInternal);
			return Object.freeze({
				label: `${sheetPath ? 'sheet' : 'direct'}:${exitFace}:o${order}${this.deltaInternal ? '' : ':nondelta'}`,
				source: sheetPath ? 'sheet' : 'direct',
				mode: 'exit',
				exitFace,
				internalOrder: order,
				deltaInternal: this.deltaInternal,
				sheetPath,
				solidPath: this.enteredPath,
				owned,
			});
		}
		return RESIDUAL;
	}
}

/** Pure helper: label one opaque arrival from its preceding events. */
export function classifyPlanarPointArrival(
	events: readonly PlanarWalkDiagnosticEvent[],
	ownedWords: readonly PlanarOwnedWord[],
): PlanarPointPartition {
	const tracker = new PlanarOwnershipTracker(ownedWords);
	const last = events.at(-1);
	const arrivals = last?.kind === 'opaque' ? events.slice(0, -1) : events;
	for (const event of arrivals) tracker.observe(event);
	const inside = last?.kind === 'opaque' ? last.insidePaths : [];
	return tracker.classification(inside);
}
