/**
 * G4 · root transaction schema and field-level validation.
 *
 * Structural descendant/sink definitions and their field checks live here so
 * root ancestry, closure and admission logic stay in `source-root.ts`.
 */
import type { Rgb, Vec3 } from '../atmosphere/types';
import { validateSurfaceAddress, type SurfaceAddress } from './address';
import {
	issue,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isNonNegativeInteger,
	isRecord,
	isRgb,
	isUnitVec3,
	type G4IdentityVersion,
	type ValidationIssue,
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

export type DescendantStatus = 'continuing' | 'terminal' | 'cancelled';

export type DescendantOutcome =
	| 'incident'
	| 'miss'
	| 'escape'
	| 'absorbed'
	| 'truncated'
	| 'uncertain'
	| 'cancelled';

export type RootDescendant = {
	readonly historyId: string;
	/** Null only for the single launch descendant. */
	readonly parentHistoryId: string | null;
	readonly lane: number;
	/** Child-index path from the launch descendant; launch is empty. */
	readonly splitAncestry: readonly number[];
	/** Exact direct child count; every expected split branch must be recorded. */
	readonly expectedChildCount: number;
	readonly bounce: number;
	readonly event: DescendantEvent;
	readonly measure: 'mass' | 'density';
	readonly mediumStack: readonly MediumStackEntry[];
	readonly throughput: Rgb;
	readonly prefixFlags: PrefixFlags;
	readonly status: DescendantStatus;
	/** Null while continuing; terminal outcomes match a sink; cancelled matches cancellation. */
	readonly outcome: DescendantOutcome | null;
	readonly diagnostics?: Readonly<Record<string, number | string | boolean>>;
};

export type SinkEventKind =
	| 'incident'
	| 'miss'
	| 'escape'
	| 'absorbed'
	| 'truncated'
	| 'uncertain'
	| 'cancelled';

export type SinkEvent = {
	/** Unique arrival/event identity in this root; duplicate scoring is rejected. */
	readonly eventId: string;
	readonly kind: SinkEventKind;
	readonly historyId: string;
	readonly address?: SurfaceAddress;
	readonly incomingDirection?: Vec3;
	readonly spectral:
		| { readonly kind: 'rgb' }
		| { readonly kind: 'monochromatic'; readonly wavelengthNm: number };
	readonly scoreWeight: number;
	readonly moment?: string;
};

export type RootTransactionStatus = 'complete' | 'incomplete' | 'cancelled';

/** One root: branch-proven descendants plus sink observations. */
export type RootTransaction = {
	readonly identityVersion: G4IdentityVersion;
	readonly sourceId: string;
	readonly replicateId: string;
	/** Declared randomization/design identity joined to the source stratum and replay manifest. */
	readonly designEpoch: string;
	readonly randomizationId: string;
	readonly ordinal: number;
	readonly proposalId: string;
	readonly snapshotKey: string;
	readonly sequenceId: string;
	readonly status: RootTransactionStatus;
	/** Must equal `status === 'complete'`. */
	readonly complete: boolean;
	readonly descendants: readonly RootDescendant[];
	readonly sink: readonly SinkEvent[];
};

const DESCENDANT_EVENTS: readonly DescendantEvent[] = [
	'launch',
	'specular',
	'diffuse',
	'transmission',
	'sheet',
	'escape',
	'terminated',
];

const SINK_KINDS: readonly SinkEventKind[] = [
	'incident',
	'miss',
	'escape',
	'absorbed',
	'truncated',
	'uncertain',
	'cancelled',
];

const TERMINAL_OUTCOMES: readonly DescendantOutcome[] = [
	'incident',
	'miss',
	'escape',
	'absorbed',
	'truncated',
	'uncertain',
];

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

function validateMediumStack(stack: unknown, path: string, issues: ValidationIssue[]) {
	if (stack === undefined) {
		issues.push(issue(path, 'missing-medium-stack', 'Current medium stack is required.'));
		return;
	}
	if (!Array.isArray(stack)) {
		issues.push(issue(path, 'invalid-medium-stack', 'Medium stack must be a list.'));
		return;
	}
	const seen = new Set<string>();
	for (let index = 0; index < stack.length; index++) {
		const entry = stack[index];
		const base = `${path}[${index}]`;
		if (!isRecord(entry)) {
			issues.push(issue(base, 'invalid-medium-entry', 'Medium stack entry must be an object.'));
			continue;
		}
		const m = entry;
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
	}
}

export function validateDescendant(value: unknown, path: string, issues: ValidationIssue[]) {
	if (!isRecord(value)) {
		issues.push(issue(path, 'invalid-descendant', 'A descendant must be an object.'));
		return;
	}
	const d = value;
	if (!isNonEmptyString(d.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'History id is required.'));
	if (d.parentHistoryId !== null && !isNonEmptyString(d.parentHistoryId))
		issues.push(
			issue(
				`${path}.parentHistoryId`,
				'invalid-parent-history',
				'Parent history is null or an id.',
			),
		);
	if (!isNonNegativeInteger(d.lane))
		issues.push(issue(`${path}.lane`, 'invalid-lane', 'Lane must be a nonnegative integer.'));
	if (
		!Array.isArray(d.splitAncestry) ||
		!Array.from(d.splitAncestry).every((entry) => isNonNegativeInteger(entry))
	)
		issues.push(
			issue(
				`${path}.splitAncestry`,
				'invalid-split-ancestry',
				'Split ancestry must be nonnegative child indices.',
			),
		);
	if (!isNonNegativeInteger(d.expectedChildCount))
		issues.push(
			issue(
				`${path}.expectedChildCount`,
				'invalid-expected-child-count',
				'Expected child count must be a nonnegative integer.',
			),
		);
	if (!isNonNegativeInteger(d.bounce))
		issues.push(
			issue(`${path}.bounce`, 'invalid-bounce', 'Bounce index must be a nonnegative integer.'),
		);
	if (!DESCENDANT_EVENTS.includes(d.event as DescendantEvent))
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
	validateMediumStack(d.mediumStack, `${path}.mediumStack`, issues);
	const status = d.status;
	if (status !== 'continuing' && status !== 'terminal' && status !== 'cancelled')
		issues.push(issue(`${path}.status`, 'invalid-descendant-status', 'Unknown descendant status.'));
	if (status === 'continuing') {
		if (d.outcome !== null)
			issues.push(
				issue(
					`${path}.outcome`,
					'continuing-with-outcome',
					'Continuing descendant has no outcome.',
				),
			);
	} else if (status === 'terminal') {
		if (!TERMINAL_OUTCOMES.includes(d.outcome as DescendantOutcome))
			issues.push(
				issue(`${path}.outcome`, 'invalid-terminal-outcome', 'Terminal outcome is required.'),
			);
	} else if (status === 'cancelled') {
		if (d.outcome !== 'cancelled')
			issues.push(
				issue(
					`${path}.outcome`,
					'invalid-cancelled-outcome',
					'Cancelled outcome must be cancelled.',
				),
			);
	}
	if (
		(status === 'terminal' || status === 'cancelled') &&
		isNonNegativeInteger(d.expectedChildCount) &&
		d.expectedChildCount !== 0
	)
		issues.push(
			issue(
				`${path}.expectedChildCount`,
				'closed-child-expectation',
				'Terminal or cancelled history cannot expect children.',
			),
		);
	if (d.diagnostics !== undefined && !isRecord(d.diagnostics))
		issues.push(
			issue(`${path}.diagnostics`, 'invalid-diagnostics', 'Diagnostics must be a plain object.'),
		);
}

export function validateSinkEvent(
	value: unknown,
	path: string,
	historyIds: ReadonlySet<string>,
	seenEventIds: Set<string>,
	issues: ValidationIssue[],
) {
	if (!isRecord(value)) {
		issues.push(issue(path, 'invalid-sink-event', 'A sink event must be an object.'));
		return;
	}
	const s = value;
	if (!isNonEmptyString(s.eventId))
		issues.push(issue(`${path}.eventId`, 'invalid-event-id', 'Sink event id is required.'));
	else if (seenEventIds.has(s.eventId))
		issues.push(
			issue(`${path}.eventId`, 'duplicate-event-id', 'Sink event ids must be unique in a root.'),
		);
	else seenEventIds.add(s.eventId);
	if (!SINK_KINDS.includes(s.kind as SinkEventKind))
		issues.push(issue(`${path}.kind`, 'unknown-sink-kind', 'Unknown sink event kind.'));
	if (!isNonEmptyString(s.historyId))
		issues.push(issue(`${path}.historyId`, 'invalid-history-id', 'Sink history id is required.'));
	else if (historyIds.size && !historyIds.has(s.historyId))
		issues.push(
			issue(`${path}.historyId`, 'unknown-history-id', 'Sink history must reference a descendant.'),
		);
	if (!isNonNegativeFinite(s.scoreWeight))
		issues.push(
			issue(
				`${path}.scoreWeight`,
				'invalid-score-weight',
				'Sink score weight must be finite and nonnegative.',
			),
		);
	if (s.moment !== undefined && !isNonEmptyString(s.moment))
		issues.push(
			issue(`${path}.moment`, 'invalid-moment', 'Sink moment must be a nonempty string.'),
		);
	const spectral = s.spectral;
	if (!isRecord(spectral))
		issues.push(
			issue(`${path}.spectral`, 'missing-sink-spectral', 'Sink spectral model is required.'),
		);
	else if (spectral.kind === 'rgb') {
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
		if (!isRecord(s.address))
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
		if (!isNonNegativeFinite(s.scoreWeight))
			issues.push(
				issue(
					`${path}.scoreWeight`,
					'invalid-score-weight',
					'Sink score weight must be finite and nonnegative.',
				),
			);
	}
}
