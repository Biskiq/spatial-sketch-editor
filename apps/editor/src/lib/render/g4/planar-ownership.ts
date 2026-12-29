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
	  }
	/** The wavelengths of a bundle part at a solid: what follows is told once for each of them. */
	| { readonly kind: 'part' }
	/** The walk goes on from where the wavelengths parted, with one of them. */
	| { readonly kind: 'resume'; readonly branch: number };

type PlanarSurfaceEvent = Exclude<PlanarWalkDiagnosticEvent, { kind: 'part' | 'resume' }>;

/** The surfaces met so far on the branch being walked: siblings share only what came before they parted. */
export class PlanarBranchHistory {
	private events: PlanarSurfaceEvent[] = [];
	private common: readonly PlanarSurfaceEvent[] = [];

	observe(event: PlanarWalkDiagnosticEvent): void {
		if (event.kind === 'part') this.common = [...this.events];
		else if (event.kind === 'resume') this.events = [...this.common];
		else this.events.push(event);
	}

	current(): readonly PlanarSurfaceEvent[] {
		return this.events;
	}
}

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

/** What a branch has done so far. Never changed in place, so one kept at a parting stays as it was. */
type TrackedPath = {
	readonly sheetPath: string | null;
	readonly phase: 'start' | 'sheet' | 'entered' | 'left' | 'front-reflect' | 'residual';
	readonly enteredPath: string | null;
	readonly entryNormal: Vec3 | null;
	readonly exitNormal: Vec3 | null;
	readonly internalOrder: number;
	readonly deltaInternal: boolean;
};
const START: TrackedPath = Object.freeze({
	sheetPath: null,
	phase: 'start',
	enteredPath: null,
	entryNormal: null,
	exitNormal: null,
	internalOrder: 0,
	deltaInternal: true,
});

/**
 * Stateful per-root observer. Feed every diagnostic event in walk order; call
 * `classification()` immediately before/at an opaque hit to label that arrival.
 * Reset happens automatically after each opaque hit because the production guard
 * discards planar ownership at the first opaque surface.
 */
export class PlanarOwnershipTracker {
	private readonly words: ReadonlySet<string>;
	private path: TrackedPath = START;
	/** The path at the parting of the wavelengths, which each of them goes on from. */
	private parted: TrackedPath = START;

	constructor(ownedWords: readonly PlanarOwnedWord[]) {
		this.words = new Set(ownedWords.map((word) => wordKey(word.sheetPath, word.solidPath)));
	}

	private matches(sheetPath: string | null, solidPath: string): boolean {
		return this.words.has(wordKey(sheetPath, solidPath));
	}

	/** Forget per-path state for a new root. */
	reset(): void {
		this.path = this.parted = START;
	}

	/** Consume one observed physical event. */
	observe(event: PlanarWalkDiagnosticEvent): void {
		if (event.kind === 'part') this.parted = this.path;
		else if (event.kind === 'resume') this.path = this.parted;
		else this.path = this.after(event) ?? { ...this.path, phase: 'residual' };
	}

	/** The path after an event, or null once no planar word can own what follows. */
	private after(event: PlanarSurfaceEvent): TrackedPath | null {
		const { path } = this;
		// Opaque hits end the owned segment; the production guard resets to 4.
		if (event.kind === 'opaque') return null;
		if (event.kind === 'sheet')
			return path.phase === 'start' && event.outcome === 'transmit' && event.eligible
				? { ...path, sheetPath: event.path, phase: 'sheet' }
				: null;
		if (path.phase === 'start' || path.phase === 'sheet') {
			if (!this.matches(path.sheetPath, event.path) || event.side !== 'front') return null;
			const met = { ...path, enteredPath: event.path, entryNormal: event.normal };
			if (event.event === 'transmission' && event.insideAfter) return { ...met, phase: 'entered' };
			return event.event === 'reflection' && event.delta
				? { ...met, phase: 'front-reflect' }
				: null;
		}
		// Once exited or reflected at the front, any further dielectric hit before the receiving
		// opaque surface leaves the disjoint planar owner.
		if (path.phase !== 'entered' || event.path !== path.enteredPath) return null;
		if (event.event === 'reflection' && event.insideAfter)
			return {
				...path,
				internalOrder: path.internalOrder + 1,
				deltaInternal: path.deltaInternal && event.delta,
			};
		return event.event === 'transmission' && event.side === 'back' && !event.insideAfter
			? { ...path, phase: 'left', exitNormal: event.normal }
			: null;
	}

	/**
	 * Classify the arrival at the current opaque hit. Uses the physical state
	 * observed up to this arrival, including whether the receiver lies inside the
	 * matched solid (contact / under-dielectric). Does not mutate state.
	 */
	classification(insidePaths: readonly string[]): PlanarPointPartition {
		const { path } = this;
		if (path.phase === 'front-reflect' && path.enteredPath !== null) {
			const sheetPath = path.sheetPath;
			const solidPath = path.enteredPath;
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
		if (path.phase === 'entered' && path.enteredPath !== null) {
			if (!insidePaths.includes(path.enteredPath)) return RESIDUAL;
			const sheetPath = path.sheetPath;
			const order = path.internalOrder;
			const owned =
				this.matches(sheetPath, path.enteredPath) &&
				order <= 1 &&
				(order === 0 || path.deltaInternal);
			return Object.freeze({
				label: `${sheetPath ? 'sheet' : 'direct'}:contact:o${order}${path.deltaInternal ? '' : ':nondelta'}`,
				source: sheetPath ? 'sheet' : 'direct',
				mode: 'contact',
				exitFace: 'contact',
				internalOrder: order,
				deltaInternal: path.deltaInternal,
				sheetPath,
				solidPath: path.enteredPath,
				owned,
			});
		}
		if (path.phase === 'left' && path.enteredPath !== null && path.entryNormal && path.exitNormal) {
			const dot =
				path.entryNormal[0] * path.exitNormal[0] +
				path.entryNormal[1] * path.exitNormal[1] +
				path.entryNormal[2] * path.exitNormal[2];
			const exitFace = dot <= OPPOSITE_DOT ? ('opposite' as const) : ('side' as const);
			const sheetPath = path.sheetPath;
			const order = path.internalOrder;
			const owned =
				this.matches(sheetPath, path.enteredPath) &&
				order <= 1 &&
				(order === 0 || path.deltaInternal);
			return Object.freeze({
				label: `${sheetPath ? 'sheet' : 'direct'}:${exitFace}:o${order}${path.deltaInternal ? '' : ':nondelta'}`,
				source: sheetPath ? 'sheet' : 'direct',
				mode: 'exit',
				exitFace,
				internalOrder: order,
				deltaInternal: path.deltaInternal,
				sheetPath,
				solidPath: path.enteredPath,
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
