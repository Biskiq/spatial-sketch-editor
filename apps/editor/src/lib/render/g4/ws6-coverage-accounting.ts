/**
 * G4 · CP3C.2 D5 production coverage and unseen-stratum accounting.
 *
 * Pure accounting over the producer's actual inputs, refusals, fallbacks and
 * displayed result. It never changes transport or a gate verdict: it records
 * which known gap fired, why, and whether the published draw carried it.
 */
import type {
	Ws6CasterScreen,
	Ws6TerminalEvidence,
	Ws6TerminalTargets,
} from './ws6-terminal-checks';
import {
	reconcileWs6Strata,
	type Ws6StratumStatus,
	type Ws6UnseenStratum,
} from './ws6-terminal-reconciliation';

export type Ws6CoverageDisposition = 'dispatched' | 'refused' | 'fallback' | 'withheld';
export type Ws6CoverageDraw = 'drawn' | 'withheld' | 'no-draw';

export type Ws6CoverageGap = {
	readonly id: string;
	readonly input: string;
	readonly disposition: Ws6CoverageDisposition;
	/** Governing production rule or refusing point. */
	readonly rule: string;
	readonly reason: string | null;
	/** What the actual production outcome did with this input. */
	readonly drawnResult: Ws6CoverageDraw;
};

export type Ws6ConsumerPublication = {
	readonly admitted: boolean;
	readonly outcome: 'published' | 'withheld' | 'absent' | 'invalid';
	readonly reason: string | null;
	readonly labels: readonly string[];
};

export type Ws6CoverageReport = {
	readonly contract: 'g4-ws6-coverage-report/v1';
	/** True only when the producer published light that the consumer publication path admitted. */
	readonly drawn: boolean;
	readonly outcome: 'published' | 'withheld' | 'absent';
	readonly outcomeReason: string | null;
	/** Consumer publication admission observed for the published candidate, if any. */
	readonly publication: Ws6ConsumerPublication | null;
	readonly gaps: readonly Ws6CoverageGap[];
};

export type Ws6BoundedCoverageInput = {
	readonly id: string;
	readonly input: string;
	readonly disposition: Ws6CoverageDisposition;
	readonly rule: string;
	readonly reason: string | null;
};

export type Ws6CoverageInput = {
	readonly outcome: 'published' | 'withheld' | 'absent';
	readonly outcomeReason?: string | null;
	/** Producer published a candidate. */
	readonly published: boolean;
	/** The candidate's D1 readback is qualified (`readbackQualified`). */
	readonly readbackQualified: boolean;
	readonly d1Labels: readonly string[];
	readonly labels: readonly string[];
	readonly untransported: readonly string[];
	readonly casterAdmission: readonly {
		readonly caster: string;
		readonly kind: string;
		readonly admitted: boolean;
		readonly reason: string | null;
	}[];
	readonly transmissionFallback: string | null;
	readonly fogCount: number;
	readonly weatherBodies: number;
	/** Per-source receiver-gather queries the optical query could not resolve. */
	readonly gathered: readonly { readonly sourceId: string; readonly unresolved: number }[];
	readonly planar: readonly { readonly sourceId: string; readonly fallbackOverlaps: number }[];
	/** Conservative residual or support bounds carried by coverage (rough tails, pupil bounds). */
	readonly bounded?: readonly Ws6BoundedCoverageInput[];
	readonly allocationSources: readonly {
		readonly sourceId: string;
		readonly sparse: boolean;
		readonly unresolvedFlags: readonly string[];
	}[];
	readonly dispersiveReplay: {
		readonly required: boolean;
		readonly admitted: boolean;
		readonly reason: string | null;
	};
};

/** Whether the app can draw the focused light from this outcome. */
export function ws6CoverageDraw(
	input: Pick<
		Ws6CoverageInput,
		'outcome' | 'published' | 'readbackQualified' | 'd1Labels' | 'fogCount' | 'weatherBodies'
	>,
): Ws6CoverageDraw {
	if (!input.published || input.outcome !== 'published') return 'no-draw';
	if (!input.readbackQualified) return 'withheld';
	const atmosphereUnqualified = input.d1Labels.some(
		(label) =>
			(input.fogCount > 0 && (label.includes('fog') || label.includes('medium'))) ||
			(input.weatherBodies > 0 && (label.includes('cloud') || label.includes('weather'))),
	);
	return atmosphereUnqualified ? 'withheld' : 'drawn';
}

/**
 * Trace every known coverage gap that is actually present in the production
 * inputs, refusals and fallbacks to the result that was drawn.
 */
export function buildWs6CoverageReport(input: Ws6CoverageInput): Ws6CoverageReport {
	const drawnResult = ws6CoverageDraw(input);
	const gaps: Ws6CoverageGap[] = [];
	const push = (gap: Ws6CoverageGap) => gaps.push(gap);
	const d1UnqualifiedLabels = input.d1Labels.filter(
		(label) => !['metallic', 'emissive', 'mean-reflectance'].includes(label),
	);
	const atmosphereLabel = (kind: 'fog' | 'cloud'): string | null =>
		input.d1Labels.find((label) =>
			kind === 'fog'
				? label.includes('fog') || label.includes('medium')
				: label.includes('cloud') || label.includes('weather'),
		) ?? null;
	const unqualifiedReason = (): string => d1UnqualifiedLabels[0] ?? 'd1-unqualified';
	if (input.fogCount > 0) {
		const fogLabel = atmosphereLabel('fog');
		// Atmosphere stays withheld while its D1 physics is unqualified, even if
		// some other readback happens to mark itself qualified.
		const withheld = !input.readbackQualified || !input.published || fogLabel !== null;
		push({
			id: 'atmosphere-fog',
			input: `fog:${input.fogCount}`,
			disposition: withheld ? 'withheld' : 'dispatched',
			rule: 'caustic-readback readbackQualified (fog/medium D1 physics)',
			reason: fogLabel ?? (input.readbackQualified ? 'sky-field-origin-independent' : unqualifiedReason()),
			drawnResult,
		});
	}
	if (input.weatherBodies > 0) {
		const cloudLabel = atmosphereLabel('cloud');
		const withheld = !input.readbackQualified || !input.published || cloudLabel !== null;
		push({
			id: 'atmosphere-cloud',
			input: `weather-bodies:${input.weatherBodies}`,
			disposition: withheld ? 'withheld' : 'dispatched',
			rule: 'caustic-readback readbackQualified (cloud/weather D1 physics)',
			reason: cloudLabel ?? (input.readbackQualified ? 'sky-field-origin-independent' : unqualifiedReason()),
			drawnResult,
		});
	}
	for (const sourceId of input.untransported) {
		push({
			id: `untransported-source:${sourceId}`,
			input: `source:${sourceId}`,
			disposition: 'refused',
			rule: 'causticSourceCandidates (untransported source kind)',
			reason: `untransported-${sourceId}`,
			drawnResult,
		});
	}
	for (const label of input.labels) {
		if (!label.startsWith('source-withheld:')) continue;
		const reason = label.slice('source-withheld:'.length);
		push({
			id: `source-withheld:${reason}`,
			input: label,
			disposition: 'refused',
			rule: 'admitForwardSources',
			reason,
			drawnResult,
		});
	}
	for (const label of input.labels) {
		if (!label.startsWith('receiver-family-withheld:')) continue;
		push({
			id: label,
			input: label.slice('receiver-family-withheld:'.length),
			disposition: 'withheld',
			rule: 'reportProductionReceiverFamilies',
			reason: label,
			drawnResult,
		});
	}
	for (const entry of input.casterAdmission) {
		if (entry.admitted) continue;
		push({
			id: `caster-refused:${entry.kind}:${entry.caster}`,
			input: `caster:${entry.caster}`,
			disposition: 'refused',
			rule: `caster-admission (${entry.kind})`,
			reason: entry.reason ?? 'caster-refused',
			drawnResult,
		});
	}
	if (input.transmissionFallback !== null) {
		push({
			id: 'presentation-transmission-fallback',
			input: 'dielectric casters without a settled G4 result',
			disposition: 'fallback',
			rule: 'WS1c presentation-only raster transmission',
			reason: input.transmissionFallback,
			drawnResult,
		});
	}
	for (const entry of input.gathered) {
		if (entry.unresolved <= 0) continue;
		push({
			id: `gather-unresolved:${entry.sourceId}`,
			input: `source:${entry.sourceId}`,
			disposition: 'withheld',
			rule: 'receiver gather uncertain queries are not counted in drawn light',
			reason: `unresolvedWork=${entry.unresolved}`,
			drawnResult,
		});
	}
	for (const entry of input.bounded ?? []) {
		push({
			id: entry.id,
			input: entry.input,
			disposition: entry.disposition,
			rule: entry.rule,
			reason: entry.reason,
			drawnResult,
		});
	}
	for (const entry of input.planar) {
		if (entry.fallbackOverlaps <= 0) continue;
		push({
			id: `planar-fallback:${entry.sourceId}`,
			input: `source:${entry.sourceId}`,
			disposition: 'fallback',
			rule: 'planar cohort residual falls back to the general route',
			reason: `fallbackOverlaps=${entry.fallbackOverlaps}`,
			drawnResult,
		});
	}
	if (input.dispersiveReplay.required) {
		const admitted = input.dispersiveReplay.admitted;
		push({
			id: 'dispersive-eye-replay',
			input: 'dispersive admitted dielectric caster',
			disposition: admitted ? 'dispatched' : 'withheld',
			rule: 'validated dispersive eye-suffix replay admission',
			reason: admitted ? null : (input.dispersiveReplay.reason ?? 'dispersive-eye-suffix-replay-required'),
			drawnResult,
		});
	}
	for (const source of input.allocationSources) {
		if (source.sparse) {
			push({
				id: `sparse-source:${source.sourceId}`,
				input: `source:${source.sourceId}`,
				disposition: 'withheld',
				rule: 'WS6 validation-pilot sparse caster screen',
				reason: 'sparse-caster-support',
				drawnResult,
			});
		}
		for (const flag of source.unresolvedFlags) {
			if (!flag.startsWith('sparse-objective:') && !flag.startsWith('zero-denominator:'))
				continue;
			push({
				id: `unresolved-objective:${source.sourceId}:${flag}`,
				input: `source:${source.sourceId}`,
				disposition: 'withheld',
				rule: 'WS6 validation-pilot unresolved objective flag',
				reason: flag,
				drawnResult,
			});
		}
	}
	if (!input.readbackQualified && d1UnqualifiedLabels.length > 0 && input.fogCount === 0 && input.weatherBodies === 0) {
		for (const label of d1UnqualifiedLabels) {
			push({
				id: `d1-unqualified:${label}`,
				input: `d1-label:${label}`,
				disposition: 'withheld',
				rule: 'caustic-readback readbackQualified',
				reason: label,
				drawnResult,
			});
		}
	}
	return {
		contract: 'g4-ws6-coverage-report/v1',
		drawn: drawnResult === 'drawn',
		outcome: input.outcome,
		outcomeReason: input.outcomeReason ?? null,
		publication: null,
		gaps,
	};
}

/**
 * Fold a consumer publication refusal into the producer coverage report. A
 * producer-side `drawn` result is only final when the publication binding
 * admitted the candidate; a later refusal turns every drawn result into
 * `withheld` and records the refusing point and labels.
 */
export function applyWs6ConsumerPublication(
	report: Ws6CoverageReport,
	publication: Ws6ConsumerPublication,
): Ws6CoverageReport {
	if (publication.admitted) return { ...report, publication };
	const reason = publication.reason ?? publication.outcome;
	const gaps = report.gaps.map((gap) =>
		gap.drawnResult === 'drawn' ? { ...gap, drawnResult: 'withheld' as const } : gap,
	);
	gaps.push({
		id: `consumer-publication:${reason}`,
		input: `publication:${publication.outcome}`,
		disposition: 'withheld',
		rule: 'caustic publication binding admission',
		reason,
		drawnResult: report.drawn ? 'withheld' : (report.gaps[0]?.drawnResult ?? 'no-draw'),
	});
	return {
		...report,
		drawn: false,
		outcomeReason: reason,
		publication,
		gaps,
	};
}

export type Ws6ProductionStrataReport = {
	readonly contract: 'g4-ws6-production-strata/v1';
	readonly strata: readonly Ws6StratumStatus[];
	readonly limited: readonly string[];
	readonly required: number;
	readonly observed: number;
	readonly bounded: number;
};

const stratumId = (sourceId: string, casterId: string): string => `${sourceId}\u0000${casterId}`;

const screenProved = (screen: Ws6CasterScreen | undefined): boolean =>
	screen !== undefined && (screen.blocked === true || !screen.sparse);

/**
 * Objectives whose required caster support was actually observed (or proved
 * blocked). Zero/zero objectives outside this set stay `limited`.
 */
export function ws6ProductionSupportObserved(
	targets: Ws6TerminalTargets,
	evidence: Ws6TerminalEvidence,
): Set<string> {
	const sourceObserved = new Map<string, boolean>();
	for (const [index, sourceId] of targets.sourceIds.entries()) {
		const screensForSource = evidence.casters.filter((screen) => screen.sourceId === sourceId);
		const required = targets.requiredCasters[index] ?? [];
		const requiredObserved = required.every((casterId) => {
			const matches = screensForSource.filter((screen) => screen.casterId === casterId);
			return matches.length === 0 ? false : matches.some(screenProved);
		});
		const gatheredObserved = screensForSource
			.filter((screen) => screen.gathered === true)
			.every(screenProved);
		sourceObserved.set(sourceId, requiredObserved && gatheredObserved);
	}
	const observed = new Set<string>();
	for (const objective of targets.objectives) {
		if (targets.sourceIds.every((sourceId) => sourceObserved.get(sourceId) === true))
			observed.add(objective.objectiveId);
	}
	return observed;
}

/**
 * Account for every required production stratum: each required caster/sheet
 * screen and every unresolved pilot flag. A stratum with no finite bound stays
 * `limited`; observation or a proved blocked bound settles it.
 */
export function buildWs6ProductionStrata(input: {
	readonly targets: Ws6TerminalTargets;
	readonly evidence: Pick<Ws6TerminalEvidence, 'casters'>;
	readonly allocation?: {
		readonly sources: readonly {
			readonly sourceId: string;
			readonly sparse: boolean;
			readonly unresolvedFlags: readonly string[];
		}[];
	} | null;
}): Ws6ProductionStrataReport {
	const rows = new Map<string, Ws6UnseenStratum>();
	const screensBySource = new Map<string, Ws6CasterScreen[]>();
	for (const screen of input.evidence.casters) {
		const list = screensBySource.get(screen.sourceId) ?? [];
		list.push(screen);
		screensBySource.set(screen.sourceId, list);
	}
	for (const [index, sourceId] of input.targets.sourceIds.entries()) {
		const screens = screensBySource.get(sourceId) ?? [];
		const required = new Set(input.targets.requiredCasters[index] ?? []);
		for (const screen of screens) if (screen.gathered) required.add(screen.casterId);
		for (const casterId of required) {
			const id = stratumId(sourceId, casterId);
			const matches = screens.filter((screen) => screen.casterId === casterId);
			const observed = matches.some(screenProved);
			const blocked = matches.some((screen) => screen.blocked === true);
			rows.set(id, {
				stratumId: id,
				required: true,
				observed,
				...(blocked ? { supportBound: 0 } : {}),
			});
		}
		for (const screen of screens) {
			const id = stratumId(sourceId, screen.casterId);
			if (rows.has(id)) continue;
			rows.set(id, {
				stratumId: id,
				required: screen.gathered === true,
				observed: screenProved(screen),
				...(screen.blocked ? { supportBound: 0 } : {}),
			});
		}
	}
	for (const source of input.allocation?.sources ?? []) {
		const flags = new Set<string>();
		if (source.sparse) flags.add('sparse-caster-support');
		for (const flag of source.unresolvedFlags)
			if (flag.startsWith('sparse-objective:') || flag.startsWith('zero-denominator:'))
				flags.add(flag);
		for (const flag of flags) {
			const id = stratumId(source.sourceId, flag);
			rows.set(id, { stratumId: id, required: true, observed: false });
		}
	}
	const reconciled = reconcileWs6Strata([...rows.values()]);
	const strata = reconciled.strata;
	return {
		contract: 'g4-ws6-production-strata/v1',
		strata,
		limited: reconciled.limited,
		required: strata.filter((row) => row.status !== 'optional-unobserved').length,
		observed: strata.filter((row) => row.status === 'observed').length,
		bounded: strata.filter((row) => row.status === 'bounded').length,
	};
}

