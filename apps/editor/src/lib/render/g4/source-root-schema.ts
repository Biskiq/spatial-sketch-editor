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
import { validatePrefixFlags, type PrefixEvent, type PrefixFlags } from './prefix';

export type { PrefixFlags } from './prefix';

export type MediumStackEntry = {
	readonly occurrencePath: string;
	readonly mediumKey: string;
};

export type DescendantEvent = PrefixEvent;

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

export type SinkNormalizationStage = 'per-root-mass' | 'per-root-density' | 'per-area-density';

export type CoupledSpectralNode = {
	readonly wavelengthNm: number;
	/** Conditional incident weight at this wavelength node (before dual projection). */
	readonly conditionalWeight: number;
	/** Whether the wavelength PDF / quadrature weight Δλ/p(λ) has already been applied once. */
	readonly spectralPdfApplied: boolean;
};

export type SinkSpectral =
	| {
			readonly kind: 'rgb';
			/** Projected RGB diagnostics are never admissible inputs to a coupled spectral query. */
			readonly projectedDiagnostic?: boolean;
	  }
	| {
			readonly kind: 'monochromatic';
			readonly wavelengthNm: number;
			readonly conditionalWeight?: number;
			readonly spectralPdfApplied?: boolean;
			readonly normalizationStage?: SinkNormalizationStage;
	  }
	| {
			readonly kind: 'coupled-spectral';
			readonly nodes: readonly CoupledSpectralNode[];
			readonly normalizationStage: SinkNormalizationStage;
			/** Dual projection w(λ) must enter once after wavelength-dependent response, never before. */
			readonly dualApplied: false;
			/** Area normalization (1/A_C) enters once at per-area-density, never twice. */
			readonly areaNormalized: boolean;
	  };

export type SinkEvent = {
	/** Unique arrival/event identity in this root; duplicate scoring is rejected. */
	readonly eventId: string;
	readonly kind: SinkEventKind;
	readonly historyId: string;
	readonly address?: SurfaceAddress;
	readonly incomingDirection?: Vec3;
	readonly spectral: SinkSpectral;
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
	'sheet-reflection',
	'sheet-transmission',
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

const NORMALIZATION_STAGES: readonly SinkNormalizationStage[] = [
	'per-root-mass',
	'per-root-density',
	'per-area-density',
];

function validateSinkSpectral(spectral: unknown, path: string, issues: ValidationIssue[]) {
	if (!isRecord(spectral)) {
		issues.push(issue(path, 'missing-sink-spectral', 'Sink spectral model is required.'));
		return;
	}
	if (spectral.kind === 'rgb') {
		if (
			spectral.projectedDiagnostic !== undefined &&
			typeof spectral.projectedDiagnostic !== 'boolean'
		)
			issues.push(
				issue(
					`${path}.projectedDiagnostic`,
					'invalid-projected-diagnostic',
					'projectedDiagnostic must be boolean.',
				),
			);
		return;
	}
	if (spectral.kind === 'monochromatic') {
		if (
			!isFiniteNumber(spectral.wavelengthNm) ||
			spectral.wavelengthNm < 380 ||
			spectral.wavelengthNm > 780
		)
			issues.push(
				issue(
					`${path}.wavelengthNm`,
					'invalid-wavelength',
					'Wavelength must lie inside 380–780 nm.',
				),
			);
		if (
			spectral.conditionalWeight !== undefined &&
			!isNonNegativeFinite(spectral.conditionalWeight)
		)
			issues.push(
				issue(
					`${path}.conditionalWeight`,
					'invalid-conditional-weight',
					'Conditional weight must be finite and nonnegative.',
				),
			);
		if (
			spectral.spectralPdfApplied !== undefined &&
			typeof spectral.spectralPdfApplied !== 'boolean'
		)
			issues.push(
				issue(
					`${path}.spectralPdfApplied`,
					'invalid-spectral-pdf-flag',
					'spectralPdfApplied must be boolean.',
				),
			);
		if (
			spectral.normalizationStage !== undefined &&
			!NORMALIZATION_STAGES.includes(spectral.normalizationStage as SinkNormalizationStage)
		)
			issues.push(
				issue(
					`${path}.normalizationStage`,
					'invalid-normalization-stage',
					'Unknown sink normalization stage.',
				),
			);
		return;
	}
	if (spectral.kind === 'coupled-spectral') {
		if (!Array.isArray(spectral.nodes) || spectral.nodes.length === 0) {
			issues.push(
				issue(
					`${path}.nodes`,
					'missing-coupled-nodes',
					'Coupled spectral sink requires at least one wavelength node.',
				),
			);
		} else {
			let previous = Number.NEGATIVE_INFINITY;
			spectral.nodes.forEach((rawNode, index) => {
				const nodePath = `${path}.nodes[${index}]`;
				if (!isRecord(rawNode)) {
					issues.push(issue(nodePath, 'invalid-coupled-node', 'Spectral node must be an object.'));
					return;
				}
				if (
					!isFiniteNumber(rawNode.wavelengthNm) ||
					rawNode.wavelengthNm < 380 ||
					rawNode.wavelengthNm > 780
				)
					issues.push(
						issue(
							`${nodePath}.wavelengthNm`,
							'invalid-wavelength',
							'Wavelength must lie inside 380–780 nm.',
						),
					);
				else if (!(rawNode.wavelengthNm > previous))
					issues.push(
						issue(
							`${nodePath}.wavelengthNm`,
							'non-increasing-wavelength',
							'Coupled spectral nodes must be strictly increasing in wavelength.',
						),
					);
				else previous = rawNode.wavelengthNm;
				if (!isNonNegativeFinite(rawNode.conditionalWeight))
					issues.push(
						issue(
							`${nodePath}.conditionalWeight`,
							'invalid-conditional-weight',
							'Conditional weight must be finite and nonnegative.',
						),
					);
				if (typeof rawNode.spectralPdfApplied !== 'boolean')
					issues.push(
						issue(
							`${nodePath}.spectralPdfApplied`,
							'invalid-spectral-pdf-flag',
							'spectralPdfApplied must be boolean.',
						),
					);
			});
		}
		if (!NORMALIZATION_STAGES.includes(spectral.normalizationStage as SinkNormalizationStage))
			issues.push(
				issue(
					`${path}.normalizationStage`,
					'invalid-normalization-stage',
					'Coupled spectral sink requires a valid normalization stage.',
				),
			);
		if (spectral.dualApplied !== false)
			issues.push(
				issue(
					`${path}.dualApplied`,
					'coupled-dual-already-applied',
					'Dual projection must not be applied before a coupled wavelength-dependent suffix.',
				),
			);
		if (typeof spectral.areaNormalized !== 'boolean')
			issues.push(
				issue(
					`${path}.areaNormalized`,
					'invalid-area-normalized',
					'areaNormalized must be boolean.',
				),
			);
		else if (
			NORMALIZATION_STAGES.includes(spectral.normalizationStage as SinkNormalizationStage) &&
			spectral.areaNormalized !== (spectral.normalizationStage === 'per-area-density')
		)
			issues.push(
				issue(
					`${path}.areaNormalized`,
					'area-normalization-stage-mismatch',
					'areaNormalized must be true iff normalizationStage is per-area-density.',
				),
			);
		return;
	}
	issues.push(
		issue(
			`${path}.kind`,
			'unknown-sink-spectral',
			'Sink spectral kind must be rgb, monochromatic or coupled-spectral.',
		),
	);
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
	validatePrefixFlags(d.prefixFlags, `${path}.prefixFlags`, issues);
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
	validateSinkSpectral(s.spectral, `${path}.spectral`, issues);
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
