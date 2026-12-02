/**
 * `layout-document-stats.ts` — the counters one document compile reports.
 *
 * A document compile's counters are the per-Level counters plus the Level split:
 * how many Levels the document holds and how many were whole-reused. They live
 * outside `level-compile.ts` so its session and merge remain one focused unit;
 * `sumDocumentStats` stays with the compiled-Level record it reads.
 */
import type { LayoutCompileStats } from './reuse';

/** A document compile's counters: the per-Level counters, plus the Level split. */
export type LayoutDocumentCompileStats = LayoutCompileStats & {
	readonly levels: number;
	/** Levels whose whole result was reused without entering their session. */
	readonly levelsReused: number;
};

export type MutableDocumentStats = {
	-readonly [K in keyof LayoutDocumentCompileStats]: LayoutDocumentCompileStats[K];
};

export function emptyDocumentStats(): LayoutDocumentCompileStats {
	return {
		wallsEvaluated: 0,
		wallsReused: 0,
		openingsEvaluated: 0,
		openingsReused: 0,
		junctionsEvaluated: 0,
		junctionsReused: 0,
		roomsEvaluated: 0,
		roomsReused: 0,
		regionsEvaluated: 0,
		regionsReused: 0,
		objectsEvaluated: 0,
		objectsReused: 0,
		signatureVisits: 0,
		cold: true,
		entities: 0,
		levels: 0,
		levelsReused: 0,
	};
}

export function mutableDocumentStats(): MutableDocumentStats {
	return { ...emptyDocumentStats() };
}
