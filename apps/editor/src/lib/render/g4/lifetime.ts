/**
 * G4 · lifetime and invalidation matrix.
 *
 * Each change class maps to the artifacts it may invalidate and the artifacts
 * it must preserve. This is the executable form of the architecture's §7
 * change classes; a planner returns the invalidated keys and whether a retrace
 * is needed. Ordinary G3 caches are never dropped by a G4-only change.
 */
import {
	issue,
	isNonEmptyString,
	resultOf,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type ChangeClass =
	| 'camera-or-exposure'
	| 'gain-only'
	| 'final-response-only'
	| 'source-shape'
	| 'source-spectrum'
	| 'source-position'
	| 'source-direction'
	| 'source-profile'
	| 'geometry'
	| 'roughness'
	| 'ior'
	| 'beer-absorption'
	| 'coverage'
	| 'participant-transform'
	| 'pinned-content'
	| 'lobe-composition'
	| 'weather-fog'
	| 'refinement'
	| 'storage-pressure'
	| 'gesture'
	| 'escape'
	| 'save'
	| 'undo'
	| 'asset-import'
	| 'new-project';

export type ArtifactKind =
	| 'g4-response'
	| 'g4-field'
	| 'g4-u'
	| 'g4-operator'
	| 'g4-replay'
	| 'g4-publication'
	| 'ordinary-render'
	| 'ordinary-shadow'
	| 'ordinary-cache'
	| 'pending-publication';

export const CHANGE_CLASSES: readonly ChangeClass[] = [
	'camera-or-exposure',
	'gain-only',
	'final-response-only',
	'source-shape',
	'source-spectrum',
	'source-position',
	'source-direction',
	'source-profile',
	'geometry',
	'roughness',
	'ior',
	'beer-absorption',
	'coverage',
	'participant-transform',
	'pinned-content',
	'lobe-composition',
	'weather-fog',
	'refinement',
	'storage-pressure',
	'gesture',
	'escape',
	'save',
	'undo',
	'asset-import',
	'new-project',
];

/** A plan says which artifacts are invalidated and which must be preserved. */
export type LifetimeRow = {
	readonly change: ChangeClass;
	readonly invalidates: readonly ArtifactKind[];
	readonly preserves: readonly ArtifactKind[];
	readonly retrace: 'none' | 'proposal-only' | 'partial' | 'full';
	readonly note: string;
};

export type InvalidationPlan = {
	readonly change: ChangeClass;
	readonly invalidated: readonly ArtifactKind[];
	readonly preserved: readonly ArtifactKind[];
	readonly retrace: 'none' | 'proposal-only' | 'partial' | 'full';
	readonly wholeWorldRestart: boolean;
	readonly note: string;
};

const ALL_G4: readonly ArtifactKind[] = [
	'g4-response',
	'g4-field',
	'g4-u',
	'g4-operator',
	'g4-replay',
	'g4-publication',
];
const ORDINARY: readonly ArtifactKind[] = ['ordinary-render', 'ordinary-shadow', 'ordinary-cache'];

function unique<T>(list: readonly T[]): T[] {
	return [...new Set(list)];
}

export const G4_LIFETIME_MATRIX: readonly LifetimeRow[] = [
	{
		change: 'camera-or-exposure',
		invalidates: ['g4-publication'],
		preserves: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'Projection, exposure and grading only; no field, transport, operator or ordinary world cache changes.',
	},
	{
		change: 'gain-only',
		invalidates: ['g4-publication'],
		preserves: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'Existing positive channels recombine with g/baseGain. A never-positive or newly added source needs a fresh stratum, not a gain-only edit.',
	},
	{
		change: 'final-response-only',
		invalidates: ['g4-response', 'g4-publication'],
		preserves: ['g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'A response span change may recombine the existing field when the span matrix permits; U replay is kept only for qualified representations. Withheld or out-of-span changes preserve nothing claimed and must request explicit evidence.',
	},
	{
		change: 'source-shape',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Source geometry/shape changes the proposal measure and emitted distribution; ordinary world is unchanged.',
	},
	{
		change: 'source-spectrum',
		invalidates: ['g4-response', 'g4-field', 'g4-operator', 'g4-replay', 'g4-publication'],
		preserves: ['g4-u', ...ORDINARY],
		retrace: 'full',
		note: 'Spectral model or source spectrum changes projection/operator basis. A surviving U store is revalidated against its spectral generation.',
	},
	{
		change: 'source-position',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Source movement invalidates proposal strata and all dependent G4 products.',
	},
	{
		change: 'source-direction',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Source orientation/profile changes emitted rays; no G4 product may be reused.',
	},
	{
		change: 'source-profile',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Emission profile/IES/gobo geometry is part of the source stratum identity.',
	},
	{
		change: 'geometry',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Opaque geometry changes visibility, exchange overlap and receiver leaf support.',
	},
	{
		change: 'roughness',
		invalidates: ['g4-response', 'g4-u', 'g4-publication'],
		preserves: ['g4-field', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'partial',
		note: 'Roughness changes local/coupled response and specular paths; incident field exchange remains valid until coverage changes.',
	},
	{
		change: 'ior',
		invalidates: ['g4-response', 'g4-u', 'g4-publication'],
		preserves: ['g4-field', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'partial',
		note: 'IOR changes specular and coupled-dielectric transport; classical interface caches remain owned by V1/G3.',
	},
	{
		change: 'beer-absorption',
		invalidates: ['g4-response', 'g4-field', 'g4-u', 'g4-publication'],
		preserves: ['g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'partial',
		note: 'Solid-medium absorption changes attenuating transport; exchange operator lease cannot cross this change unless its signature is revalidated.',
	},
	{
		change: 'coverage',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Coverage/support edits change visibility and valid leaf domains; missing coverage is not sampled zero.',
	},
	{
		change: 'participant-transform',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'A moved occurrence changes surface addresses, frames, exchange overlaps and source worlds.',
	},
	{
		change: 'pinned-content',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'A pin digest mismatch changes the accepted snapshot key; content hits cannot bypass it.',
	},
	{
		change: 'lobe-composition',
		invalidates: ['g4-response', 'g4-u', 'g4-publication'],
		preserves: ['g4-field', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'partial',
		note: 'Mixed-receiver classification and sheen/closure decomposition change local evaluation; field moments remain valid if their basis does not change.',
	},
	{
		change: 'weather-fog',
		invalidates: ['g4-field', 'g4-u', 'g4-replay', 'g4-publication'],
		preserves: ['g4-response', 'g4-operator', ...ORDINARY],
		retrace: 'partial',
		note: 'Weather/fog changes participating media and sky/environment transport but not ordinary material caches.',
	},
	{
		change: 'refinement',
		invalidates: ['g4-publication'],
		preserves: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'Bandwidth/reconstruction refinement preserves raw pages and operator factors; only the reconstructed display/publication generation advances.',
	},
	{
		change: 'storage-pressure',
		invalidates: ['g4-replay', 'g4-publication'],
		preserves: ['g4-field', ...ORDINARY],
		retrace: 'partial',
		note: 'Evicting retained logs or pages requires replay-aware rebuild; operator and response caches remain unless their lease expires.',
	},
	{
		change: 'gesture',
		invalidates: ['g4-publication'],
		preserves: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'Interactive camera/gesture state does not invalidate settled G4 evidence; progressive publication may continue.',
	},
	{
		change: 'escape',
		invalidates: ['g4-publication'],
		preserves: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', ...ORDINARY],
		retrace: 'none',
		note: 'Escape cancels current progressive/provisional work; settled components and ordinary caches remain.',
	},
	{
		change: 'save',
		invalidates: [],
		preserves: [...ALL_G4, ...ORDINARY],
		retrace: 'none',
		note: 'Save persists accepted authored/source state only; derived G4 products are never written into the project.',
	},
	{
		change: 'undo',
		invalidates: ['g4-response', 'g4-field', 'g4-u', 'g4-operator', 'g4-replay', 'g4-publication'],
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Undo to a previous accepted state requires exact snapshot/content equality for reuse; a content-key collision does not qualify.',
	},
	{
		change: 'asset-import',
		invalidates: ALL_G4,
		preserves: ORDINARY,
		retrace: 'full',
		note: 'Imported asset bytes/materials change content digests and participant descriptors.',
	},
	{
		change: 'new-project',
		invalidates: ALL_G4,
		preserves: [],
		retrace: 'full',
		note: 'New project resets session identity and all project-scoped caches; no previously derived G4 state survives.',
	},
];

export function validateLifetimeRow(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-lifetime-row', 'A lifetime row must be an object.'));
		return issues;
	}
	const row = value as Record<string, unknown>;
	if (!CHANGE_CLASSES.includes(row.change as ChangeClass))
		issues.push(issue(`${path}.change`, 'unknown-change-class', 'Unknown G4 change class.'));
	for (const key of ['invalidates', 'preserves'] as const) {
		if (
			!Array.isArray(row[key]) ||
			!(row[key] as unknown[]).every((entry) => typeof entry === 'string')
		)
			issues.push(
				issue(
					`${path}.${key}`,
					'invalid-artifact-list',
					`${key} must be a list of artifact kinds.`,
				),
			);
		else if (new Set(row[key] as string[]).size !== (row[key] as string[]).length)
			issues.push(
				issue(`${path}.${key}`, 'duplicate-artifact-kind', `${key} must not contain duplicates.`),
			);
	}
	if (!['none', 'proposal-only', 'partial', 'full'].includes(String(row.retrace)))
		issues.push(issue(`${path}.retrace`, 'invalid-retrace-kind', 'Unknown retrace requirement.'));
	if (!isNonEmptyString(row.note))
		issues.push(issue(`${path}.note`, 'invalid-lifetime-note', 'A lifetime note is required.'));
	return issues;
}

export function readLifetimeRow(value: unknown, path = '$'): ValidationResult<LifetimeRow> {
	return resultOf<LifetimeRow>(validateLifetimeRow(value, path), value);
}

export function lifetimeRow(change: ChangeClass): LifetimeRow {
	const row = G4_LIFETIME_MATRIX.find((entry) => entry.change === change);
	if (!row) throw new Error(`Unknown G4 change class: ${change}`);
	return row;
}

/** Plan an invalidation: invalidated artifacts are removed; preserved artifacts are never rewritten. */
export function planInvalidation(change: ChangeClass): InvalidationPlan {
	const row = lifetimeRow(change);
	const invalidated = unique(row.invalidates);
	const preserves = unique(row.preserves);
	const overlap = invalidated.filter((kind) => preserves.includes(kind));
	if (overlap.length)
		throw new Error(
			`Invalid lifetime row ${change}: artifact both invalidated and preserved: ${overlap.join(', ')}`,
		);
	return {
		change,
		invalidated,
		preserved: preserves,
		retrace: row.retrace,
		wholeWorldRestart: change === 'new-project' || change === 'pinned-content' || change === 'undo',
		note: row.note,
	};
}

/** True only when ordinary G3 caches must survive the change (all non-project-reset rows). */
export function preservesOrdinaryCaches(change: ChangeClass): boolean {
	if (change === 'new-project') return false;
	return lifetimeRow(change).preserves.some((kind) => kind.startsWith('ordinary-'));
}

export function validateLifetimeMatrix(): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const seen = new Set<string>();
	for (const row of G4_LIFETIME_MATRIX) {
		for (const problem of validateLifetimeRow(row)) issues.push(problem);
		if (seen.has(row.change))
			issues.push(
				issue('$.matrix', 'duplicate-change-class', `Duplicate change class ${row.change}.`),
			);
		seen.add(row.change);
		const invalid = new Set(row.invalidates);
		const overlap = row.preserves.filter((kind) => invalid.has(kind));
		if (overlap.length)
			issues.push(
				issue(
					'$.matrix',
					'invalid-preserve-overlap',
					`${row.change} both invalidates and preserves ${overlap.join(', ')}.`,
				),
			);
	}
	for (const change of CHANGE_CLASSES)
		if (!seen.has(change))
			issues.push(issue('$.matrix', 'missing-change-class', `Missing lifetime row for ${change}.`));
	return issues;
}
