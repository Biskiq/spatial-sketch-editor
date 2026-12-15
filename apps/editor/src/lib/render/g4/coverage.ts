/**
 * G4 · path classes, term coverage masks and per-purpose world term masks.
 *
 * A product declares coverage per named term instead of making a blanket
 * claim. Missing, uncertain, withheld, capped and unsupported terms keep an
 * explicit status and reason. World terms carry a closed purpose mask so a G4
 * query or caustic suffix cannot leak into G2 secondary draws, captures,
 * shadows, measurements, editor marks or calibrated inspection.
 */
import {
	issue,
	isNonEmptyString,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export const G4_PATH_LETTERS = ['S', 'Q', 'U'] as const;
export type PathLetter = (typeof G4_PATH_LETTERS)[number];

export const PATH_LETTER_BITS = {
	S: 1 << 0,
	Q: 1 << 1,
	U: 1 << 2,
} as const;

export type PathMask = number;

export function pathMask(letters: Iterable<PathLetter>): PathMask {
	let mask = 0;
	for (const letter of letters) mask |= PATH_LETTER_BITS[letter];
	return mask;
}

export function pathMaskHas(mask: PathMask, letter: PathLetter): boolean {
	return (mask & PATH_LETTER_BITS[letter]) !== 0;
}

export function pathLetters(mask: PathMask): PathLetter[] {
	return G4_PATH_LETTERS.filter((letter) => pathMaskHas(mask, letter));
}

export function validatePathMask(mask: unknown, path = '$'): ValidationIssue[] {
	if (!Number.isInteger(mask) || (mask as number) < 0 || ((mask as number) & ~0b111) !== 0)
		return [issue(path, 'invalid-path-mask', 'Path mask must contain only S, Q and U bits.')];
	return [];
}

export const G4_COVERAGE_TERMS = [
	'direct',
	'emitted',
	'environment',
	'fog-inscatter',
	'ordinary-closure',
	'ordinary-specular',
	'incident-field',
	'local-q',
	'local-u',
	'propagated-q',
	'caustic-primary',
	'caustic-suffix',
	'settled-query',
] as const;

export type G4CoverageTerm = (typeof G4_COVERAGE_TERMS)[number];

export type TermStatus = 'covered' | 'provisional' | 'withheld' | 'capped' | 'unsupported';

export type TermCoverage = {
	readonly term: G4CoverageTerm;
	readonly status: TermStatus;
	readonly pathMask: PathMask;
	readonly reason?: string;
};

export type CoverageMask = {
	readonly coverageVersion: 1;
	/** Every known term is present; omitted terms are explicit `unsupported`, never implicit zero. */
	readonly terms: Readonly<Record<G4CoverageTerm, TermCoverage>>;
};

export type CoverageMaskInput = Partial<Record<G4CoverageTerm, Omit<TermCoverage, 'term'>>>;

/** Build a complete mask; unlisted terms are explicitly unsupported, not silently covered. */
export function createCoverageMask(input: CoverageMaskInput = {}): CoverageMask {
	const terms = {} as Record<G4CoverageTerm, TermCoverage>;
	for (const term of G4_COVERAGE_TERMS) {
		const declared = input[term];
		terms[term] = declared
			? {
					term,
					status: declared.status,
					pathMask: declared.pathMask,
					...(declared.reason !== undefined ? { reason: declared.reason } : {}),
				}
			: {
					term,
					status: 'unsupported',
					pathMask: 0,
					reason: 'not-reported',
				};
	}
	return { coverageVersion: 1, terms };
}

export function validateCoverageMask(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-coverage-mask', 'A coverage mask is required.'));
		return issues;
	}
	const mask = value as Record<string, unknown>;
	if (mask.coverageVersion !== 1)
		issues.push(
			issue(
				`${path}.coverageVersion`,
				'unsupported-coverage-version',
				'Unsupported coverage mask version.',
			),
		);
	const terms = mask.terms;
	if (typeof terms !== 'object' || terms === null) {
		issues.push(issue(`${path}.terms`, 'missing-coverage-terms', 'Coverage terms are required.'));
		return issues;
	}
	for (const term of G4_COVERAGE_TERMS) {
		const entry = (terms as Record<string, unknown>)[term];
		if (typeof entry !== 'object' || entry === null) {
			issues.push(
				issue(
					`${path}.terms.${term}`,
					'missing-coverage-term',
					`Coverage term ${term} is not reported.`,
				),
			);
			continue;
		}
		const row = entry as Record<string, unknown>;
		if (row.term !== term)
			issues.push(
				issue(
					`${path}.terms.${term}.term`,
					'term-key-mismatch',
					'Coverage term key and value disagree.',
				),
			);
		if (
			!['covered', 'provisional', 'withheld', 'capped', 'unsupported'].includes(String(row.status))
		)
			issues.push(
				issue(
					`${path}.terms.${term}.status`,
					'unknown-term-status',
					'Unknown coverage term status.',
				),
			);
		for (const problem of validatePathMask(row.pathMask, `${path}.terms.${term}.pathMask`))
			issues.push(problem);
		if (row.status !== 'covered' && !isNonEmptyString(row.reason))
			issues.push(
				issue(
					`${path}.terms.${term}.reason`,
					'missing-status-reason',
					'A non-covered term needs an explicit reason.',
				),
			);
	}
	return issues;
}

export function readCoverageMask(value: unknown, path = '$'): ValidationResult<CoverageMask> {
	return resultOf<CoverageMask>(validateCoverageMask(value, path), value);
}

export function coverageOf(mask: CoverageMask, term: G4CoverageTerm): TermCoverage {
	return mask.terms[term];
}

export function missingCoverageTerms(
	mask: CoverageMask,
	required: readonly G4CoverageTerm[],
): G4CoverageTerm[] {
	return required.filter((term) => mask.terms[term].status !== 'covered');
}

export const WORLD_TERMS = [
	'ordinary-direct',
	'ordinary-sky',
	'ordinary-diffuse',
	'ordinary-reflection',
	'ordinary-transmission',
	'g4-local-q',
	'g4-local-u',
	'g4-propagated-q',
	'g4-settled-query',
	'g4-reflection-playback',
	'g4-transmission-playback',
] as const;

export type WorldTerm = (typeof WORLD_TERMS)[number];

export const WORLD_TERM_BITS: Readonly<Record<WorldTerm, number>> = {
	'ordinary-direct': 1 << 0,
	'ordinary-sky': 1 << 1,
	'ordinary-diffuse': 1 << 2,
	'ordinary-reflection': 1 << 3,
	'ordinary-transmission': 1 << 4,
	'g4-local-q': 1 << 5,
	'g4-local-u': 1 << 6,
	'g4-propagated-q': 1 << 7,
	'g4-settled-query': 1 << 8,
	'g4-reflection-playback': 1 << 9,
	'g4-transmission-playback': 1 << 10,
};

export type WorldTermMask = number;

export const ALL_WORLD_TERMS_MASK = WORLD_TERMS.reduce(
	(mask, term) => mask | WORLD_TERM_BITS[term],
	0,
);

export const ORDINARY_WORLD_TERMS_MASK =
	WORLD_TERM_BITS['ordinary-direct'] |
	WORLD_TERM_BITS['ordinary-sky'] |
	WORLD_TERM_BITS['ordinary-diffuse'] |
	WORLD_TERM_BITS['ordinary-reflection'] |
	WORLD_TERM_BITS['ordinary-transmission'];

export const G4_WORLD_TERMS_MASK =
	WORLD_TERM_BITS['g4-local-q'] |
	WORLD_TERM_BITS['g4-local-u'] |
	WORLD_TERM_BITS['g4-propagated-q'] |
	WORLD_TERM_BITS['g4-settled-query'] |
	WORLD_TERM_BITS['g4-reflection-playback'] |
	WORLD_TERM_BITS['g4-transmission-playback'];

export function worldTermMask(terms: Iterable<WorldTerm>): WorldTermMask {
	let mask = 0;
	for (const term of terms) mask |= WORLD_TERM_BITS[term];
	return mask;
}

export function worldTermMaskHas(mask: WorldTermMask, term: WorldTerm): boolean {
	return (mask & WORLD_TERM_BITS[term]) !== 0;
}

export type RenderPurpose =
	| 'stage'
	| 'preview'
	| 'inspection'
	| 'capture'
	| 'shadow'
	| 'measurement'
	| 'editor-marks';

export const FORBIDDEN_G4_PURPOSES: readonly RenderPurpose[] = [
	'inspection',
	'capture',
	'shadow',
	'measurement',
	'editor-marks',
];

/**
 * Default world-term masks per purpose. G4 path terms reach the visible Stage
 * and detached Preview only; secondary/isolated purposes keep ordinary terms.
 */
export const PURPOSE_WORLD_TERM_MASKS: Readonly<Record<RenderPurpose, WorldTermMask>> = {
	stage: ORDINARY_WORLD_TERMS_MASK | G4_WORLD_TERMS_MASK,
	preview: ORDINARY_WORLD_TERMS_MASK | G4_WORLD_TERMS_MASK,
	inspection: ORDINARY_WORLD_TERMS_MASK,
	capture: ORDINARY_WORLD_TERMS_MASK,
	shadow: ORDINARY_WORLD_TERMS_MASK,
	measurement: ORDINARY_WORLD_TERMS_MASK,
	'editor-marks': 0,
};

export function defaultPurposeWorldMask(purpose: RenderPurpose): WorldTermMask {
	return PURPOSE_WORLD_TERM_MASKS[purpose];
}

export function validatePurposeWorldMask(
	purpose: RenderPurpose,
	mask: number,
	path = '$',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Number.isInteger(mask) || mask < 0 || (mask & ~ALL_WORLD_TERMS_MASK) !== 0) {
		issues.push(issue(path, 'invalid-world-term-mask', 'World term mask contains unknown bits.'));
		return issues;
	}
	const defaults = PURPOSE_WORLD_TERM_MASKS[purpose];
	if (defaults === undefined) {
		issues.push(issue(path, 'unknown-purpose', 'Unknown render purpose.'));
		return issues;
	}
	// A purpose reserves the ability to disable more terms; it cannot enable a
	// term its mask forbids. Stage/Preview retain the ordinary world and may
	// enable installed G4 terms; isolated purposes cannot enable G4 terms.
	const allowed = defaults | ORDINARY_WORLD_TERMS_MASK;
	if ((mask & ~allowed) !== 0)
		issues.push(
			issue(path, 'forbidden-purpose-term', `Purpose ${purpose} cannot enable this world term.`),
		);
	return issues;
}

export function purposeAllowsWorldTerm(purpose: RenderPurpose, term: WorldTerm): boolean {
	return (PURPOSE_WORLD_TERM_MASKS[purpose] & WORLD_TERM_BITS[term]) !== 0;
}

export const G4_PLAYBACK_WORLD_TERMS_MASK =
	WORLD_TERM_BITS['g4-reflection-playback'] | WORLD_TERM_BITS['g4-transmission-playback'];

export type SuffixOwner = 'explicit-estimator' | 'playback';

/**
 * Isolate reflected/transmitted world playback terms from explicit suffix
 * ownership. When the explicit estimator owns suffixes, playback terms are
 * masked out of the world mask; ordinary terms stay. When playback owns them,
 * the other G4 world terms are masked out so the same suffix cannot be added
 * twice through a retro-reflected world bank.
 */
export function isolatePlaybackWorldTerms(mask: WorldTermMask, owner: SuffixOwner): WorldTermMask {
	if (owner === 'explicit-estimator') return mask & ~G4_PLAYBACK_WORLD_TERMS_MASK;
	return (mask & ~G4_WORLD_TERMS_MASK) | (mask & G4_PLAYBACK_WORLD_TERMS_MASK);
}

export function validateSuffixIsolation(
	mask: number,
	owner: SuffixOwner,
	path = '$',
): ValidationIssue[] {
	if (!Number.isInteger(mask) || mask < 0 || (mask & ~ALL_WORLD_TERMS_MASK) !== 0)
		return [issue(path, 'invalid-world-term-mask', 'World term mask contains unknown bits.')];
	const isolated = isolatePlaybackWorldTerms(mask, owner);
	const issues: ValidationIssue[] = [];
	if (owner === 'explicit-estimator' && (mask & G4_PLAYBACK_WORLD_TERMS_MASK) !== 0)
		issues.push(
			issue(
				path,
				'playback-not-isolated',
				'Explicit suffix ownership must mask out G4 playback world terms.',
			),
		);
	if (owner === 'playback' && (mask & (G4_WORLD_TERMS_MASK & ~G4_PLAYBACK_WORLD_TERMS_MASK)) !== 0)
		issues.push(
			issue(
				path,
				'double-g4-suffix',
				'Playback ownership must mask out non-playback G4 world terms.',
			),
		);
	if (isolated !== mask)
		issues.push(
			issue(path, 'unexpected-isolation', 'Mask changes under declared suffix isolation.'),
		);
	return issues;
}
