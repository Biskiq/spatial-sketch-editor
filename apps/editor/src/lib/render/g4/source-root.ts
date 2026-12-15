/**
 * G4 · root transactions and sink observations.
 *
 * A root transaction carries the proposal randomness, selected emission,
 * complete descendant histories with their medium stacks and the first-arrival
 * sink observations (including misses). Counting belongs to a committed root,
 * not to a descendant.
 */
import type { Rgb, Vec3 } from '../atmosphere/types';
import { validateSurfaceAddress, type SurfaceAddress } from './address';
import {
	G4_IDENTITY_VERSION,
	assertValid,
	freezeContract,
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isRgb,
	isUnitVec3,
	resultOf,
	type G4IdentityVersion,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

export type PrefixFlags = {
	readonly hasSpecular: boolean;
	readonly hasDiffuse: boolean;
	/** Light is inside a thin-sheet gap; a Q vertex cannot use the bottom side as an ordinary continuation. */
	readonly exchangeGap: boolean;
};

export type MediumStackEntry = {
	readonly occurrencePath: string;
	readonly mediumKey: string;
};

export type DescendantEvent =
	| 'launch'
	| 'specular'
	| 'diffuse'
	| 'transmission'
	| 'sheet'
	| 'escape'
	| 'terminated';

export type RootDescendant = {
	readonly historyId: string;
	readonly lane: number;
	readonly splitAncestry: readonly number[];
	readonly bounce: number;
	readonly event: DescendantEvent;
	readonly measure: 'mass' | 'density';
	readonly mediumStack: readonly MediumStackEntry[];
	readonly throughput: Rgb;
	readonly prefixFlags: PrefixFlags;
	readonly diagnostics?: Readonly<Record<string, number | string | boolean>>;
};

export type SinkEvent = {
	readonly kind: 'incident' | 'miss' | 'escape' | 'absorbed' | 'truncated' | 'uncertain';
	readonly historyId: string;
	readonly address?: SurfaceAddress;
	readonly incomingDirection?: Vec3;
	readonly spectral:
		| { readonly kind: 'rgb' }
		| { readonly kind: 'monochromatic'; readonly wavelengthNm: number };
	readonly scoreWeight: number;
	readonly moment?: string;
};

/** One committed root: complete descendant histories plus sink observations. */
export type RootTransaction = {
	readonly identityVersion: G4IdentityVersion;
	readonly sourceId: string;
	readonly replicateId: string;
	readonly ordinal: number;
	readonly proposalId: string;
	readonly snapshotKey: string;
	readonly sequenceId: string;
	readonly complete: true;
	readonly descendants: readonly RootDescendant[];
	readonly sink: readonly SinkEvent[];
};

function validateFlags(flags: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof flags !== 'object' || flags === null) {
		issues.push(issue(path, 'missing-prefix-flags', 'Prefix flags are required.'));
		return;
	}
	const f = flags as Record<string, unknown>;
	for (const key of ['hasSpecular', 'hasDiffuse', 'exchangeGap'] as const)
		if (typeof f[key] !== 'boolean')
			issues.push(issue(`${path}.${key}`, 'invalid-prefix-flag', 'Prefix flags must be boolean.'));
}

function validateDescendant(value: unknown, path: string, issues: ValidationIssue[]) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-descendant', 'A descendant must be an object.'));
		return;
	}
	const d = value as Record<string, unknown>;
	if (!isNonEmptyString(d.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	if (!isNonNegativeInteger(d.lane))
		issues.push(issue(`${path}.lane`, 'invalid-lane', 'Lane must be a nonnegative integer.'));
	if (
		!Array.isArray(d.splitAncestry) ||
		!d.splitAncestry.every((entry) => isNonNegativeInteger(entry))
	)
		issues.push(
			issue(
				`${path}.splitAncestry`,
				'invalid-split-ancestry',
				'Split ancestry must be nonnegative child indices.',
			),
		);
	if (!isNonNegativeInteger(d.bounce))
		issues.push(
			issue(`${path}.bounce`, 'invalid-bounce', 'Bounce index must be a nonnegative integer.'),
		);
	if (
		!['launch', 'specular', 'diffuse', 'transmission', 'sheet', 'escape', 'terminated'].includes(
			String(d.event),
		)
	)
		issues.push(issue(`${path}.event`, 'unknown-descendant-event', 'Unknown descendant event.'));
	if (d.measure !== 'mass' && d.measure !== 'density')
		issues.push(issue(`${path}.measure`, 'invalid-measure', 'Measure must be mass or density.'));
	if (!isRgb(d.throughput) || (d.throughput as readonly number[]).some((entry) => entry < 0))
		issues.push(
			issue(
				`${path}.throughput`,
				'invalid-throughput',
				'Pre-response throughput must be finite and nonnegative.',
			),
		);
	validateFlags(d.prefixFlags, `${path}.prefixFlags`, issues);
	if (d.mediumStack !== undefined) {
		if (!Array.isArray(d.mediumStack))
			issues.push(
				issue(`${path}.mediumStack`, 'invalid-medium-stack', 'Medium stack must be a list.'),
			);
		else {
			const seen = new Set<string>();
			d.mediumStack.forEach((entry, index) => {
				const m = entry as Record<string, unknown>;
				const base = `${path}.mediumStack[${index}]`;
				if (typeof m !== 'object' || m === null) {
					issues.push(issue(base, 'invalid-medium-entry', 'Medium stack entry must be an object.'));
					return;
				}
				if (!isNonEmptyString(m.occurrencePath))
					issues.push(
						issue(
							`${base}.occurrencePath`,
							'invalid-occurrence-path',
							'Medium occurrence path is required.',
						),
					);
				else if (seen.has(m.occurrencePath))
					issues.push(
						issue(
							`${base}.occurrencePath`,
							'repeated-medium-occurrence',
							'Closed solid occurrence stack entries must be unique.',
						),
					);
				else seen.add(m.occurrencePath);
				if (!isNonEmptyString(m.mediumKey))
					issues.push(issue(`${base}.mediumKey`, 'invalid-medium-key', 'Medium key is required.'));
			});
		}
	}
	if (
		d.diagnostics !== undefined &&
		(typeof d.diagnostics !== 'object' || d.diagnostics === null || Array.isArray(d.diagnostics))
	)
		issues.push(
			issue(`${path}.diagnostics`, 'invalid-diagnostics', 'Diagnostics must be a plain object.'),
		);
}

function validateSinkEvent(
	value: unknown,
	path: string,
	historyIds: ReadonlySet<string>,
	issues: ValidationIssue[],
) {
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'invalid-sink-event', 'A sink event must be an object.'));
		return;
	}
	const s = value as Record<string, unknown>;
	if (
		!['incident', 'miss', 'escape', 'absorbed', 'truncated', 'uncertain'].includes(String(s.kind))
	)
		issues.push(issue(`${path}.kind`, 'unknown-sink-kind', 'Unknown sink event kind.'));
	if (!isNonEmptyString(s.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'Sink history id is required.'));
	else if (historyIds.size && !historyIds.has(s.historyId))
		issues.push(
			issue(
				`${path}.historyId`,
				'unknown-history-id',
				'Sink history must reference a descendant in this transaction.',
			),
		);
	if (!isNonNegativeFinite(s.scoreWeight))
		issues.push(
			issue(
				`${path}.scoreWeight`,
				'invalid-score-weight',
				'Sink score weight must be finite and nonnegative.',
			),
		);
	const spectral = s.spectral as Record<string, unknown> | undefined;
	if (typeof spectral !== 'object' || spectral === null) {
		issues.push(
			issue(`${path}.spectral`, 'missing-sink-spectral', 'Sink spectral model is required.'),
		);
	} else if (spectral.kind === 'rgb') {
		// spectral-neutral RGB sink
	} else if (spectral.kind === 'monochromatic') {
		if (
			!isFiniteNumber(spectral.wavelengthNm) ||
			spectral.wavelengthNm < 380 ||
			spectral.wavelengthNm > 780
		)
			issues.push(
				issue(
					`${path}.spectral.wavelengthNm`,
					'invalid-wavelength',
					'Wavelength must lie inside 380–780 nm.',
				),
			);
	} else {
		issues.push(
			issue(
				`${path}.spectral.kind`,
				'unknown-sink-spectral',
				'Sink spectral kind must be rgb or monochromatic.',
			),
		);
	}
	if (s.kind === 'incident') {
		if (typeof s.address !== 'object' || s.address === null)
			issues.push(
				issue(
					`${path}.address`,
					'missing-incident-address',
					'An incident observation needs a surface address.',
				),
			);
		else
			for (const problem of validateSurfaceAddress(s.address, `${path}.address`))
				issues.push(problem);
		if (!isUnitVec3(s.incomingDirection))
			issues.push(
				issue(
					`${path}.incomingDirection`,
					'invalid-incoming-direction',
					'Incident observation needs a unit incoming direction.',
				),
			);
	} else {
		if (s.address !== undefined)
			issues.push(
				issue(
					`${path}.address`,
					'unexpected-address',
					'Only incident observations carry a surface address.',
				),
			);
		if (s.incomingDirection !== undefined)
			issues.push(
				issue(
					`${path}.incomingDirection`,
					'unexpected-incoming-direction',
					'Only incident observations carry an incoming direction.',
				),
			);
		if (s.kind !== 'uncertain' && !isFiniteNumber(s.scoreWeight))
			issues.push(
				issue(`${path}.scoreWeight`, 'invalid-score-weight', 'Sink score weight must be finite.'),
			);
	}
}

export function validateRootTransaction(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (typeof value !== 'object' || value === null) {
		issues.push(issue(path, 'missing-root-transaction', 'A root transaction is required.'));
		return issues;
	}
	const t = value as Record<string, unknown>;
	if (t.identityVersion !== G4_IDENTITY_VERSION)
		issues.push(
			issue(
				`${path}.identityVersion`,
				'unsupported-identity-version',
				'Unsupported identity version.',
			),
		);
	for (const key of ['sourceId', 'replicateId', 'proposalId', 'snapshotKey', 'sequenceId'] as const)
		if (!isNonEmptyString(t[key]))
			issues.push(
				issue(`${path}.${key}`, 'invalid-root-identity', `${key} must be a nonempty string.`),
			);
	if (!isNonNegativeInteger(t.ordinal))
		issues.push(
			issue(
				`${path}.ordinal`,
				'invalid-root-ordinal',
				'Root ordinal must be a nonnegative integer.',
			),
		);
	if (t.complete !== true)
		issues.push(
			issue(
				`${path}.complete`,
				'incomplete-root-transaction',
				'Only complete root transactions can be committed.',
			),
		);
	const historyIds = new Set<string>();
	if (!Array.isArray(t.descendants) || t.descendants.length === 0) {
		issues.push(
			issue(
				`${path}.descendants`,
				'missing-descendants',
				'A root transaction needs at least its launch descendant.',
			),
		);
	} else {
		t.descendants.forEach((entry, index) => {
			validateDescendant(entry, `${path}.descendants[${index}]`, issues);
			const id = (entry as Record<string, unknown> | undefined)?.historyId;
			if (typeof id === 'string') {
				if (historyIds.has(id))
					issues.push(
						issue(
							`${path}.descendants[${index}].historyId`,
							'duplicate-history-id',
							'History ids must be unique in a root.',
						),
					);
				historyIds.add(id);
			}
		});
		const keys = new Set<string>();
		t.descendants.forEach((entry, index) => {
			const d = entry as Record<string, unknown>;
			if (typeof d.lane === 'number' && Array.isArray(d.splitAncestry)) {
				const key = `${d.lane}:${d.splitAncestry.join('.')}`;
				if (keys.has(key))
					issues.push(
						issue(
							`${path}.descendants[${index}]`,
							'duplicate-branch',
							'Lane and split ancestry must be unique within a root.',
						),
					);
				keys.add(key);
			}
		});
	}
	if (!Array.isArray(t.sink)) {
		issues.push(issue(`${path}.sink`, 'missing-sink', 'Sink observations must be a list.'));
	} else {
		t.sink.forEach((entry, index) => {
			validateSinkEvent(entry, `${path}.sink[${index}]`, historyIds, issues);
		});
	}
	return issues;
}

export function readRootTransaction(value: unknown, path = '$'): ValidationResult<RootTransaction> {
	return resultOf<RootTransaction>(validateRootTransaction(value, path), value);
}

export function createRootTransaction(value: RootTransaction): RootTransaction {
	return freezeContract(assertValid('RootTransaction', readRootTransaction(value)));
}
