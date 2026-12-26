/**
 * G4 Stage 3a · World/Lab readback attribution for the single D1 solve.
 *
 * The combined solve produces (I − K)⁻¹ (b_ordinary + b_caustic_Q). A matched
 * ordinary D1 baseline is required: ordinary terms come from that baseline,
 * caustic total = combined − ordinary, caustic bounce = total − first response.
 * Unmatched baselines fail closed; withheld caustic leaves the ordinary field
 * intact and reports its explicit reason.
 */
import type {
	DiffuseCausticIdentity,
	DiffuseCausticReadback,
	DiffuseCausticStatus,
	DiffuseResult,
} from '../diffuse/engine-types';

const MATCH_REL_TOL = 1e-12;
const MATCH_ABS_TOL = 1e-12;
const WITHHELD_REL_TOL = 1e-9;
const WITHHELD_ABS_TOL = 1e-12;

/**
 * Material labels that do not fail the G4 diffuse readback. All stay in D1
 * quality and the readback provenance.
 *
 * Exact: `metallic` is a partially metallic diffuse reflectance that
 * reflectance.ts derives exactly; `emissive` is emission, which belongs to G1
 * and is not a D1 source.
 *
 * Declared approximation: `mean-reflectance` reflects with the surface's
 * measured area-mean albedo, so its total flux is right under even light and its
 * pattern is averaged.
 *
 * A surface D1 has no reflectance for (`textured-reflectance`,
 * `procedural-reflectance`, `unqualified-lobe`, `unlit`) still withholds: its
 * bounce is missing, not averaged.
 */
const DIFFUSE_TRANSPORT_NEUTRAL_LABELS = new Set(['metallic', 'emissive', 'mean-reflectance']);

/**
 * True when the combined D1 field is qualified/valid for diffuse transport:
 * converged, with no D1 transport or material label other than the
 * admitted ones above.
 */
export function readbackQualified(result: DiffuseResult): boolean {
	if (result.quality === 'qualified') return true;
	if (result.quality !== 'provisional' || result.status !== 'converged') return false;
	return result.labels.every((label) => DIFFUSE_TRANSPORT_NEUTRAL_LABELS.has(label));
}

export type CausticReadbackDomain = 'world' | 'lab';

export type D1PhysicalCertificateReadback = {
	readonly kind: 'd1-physical';
	readonly residual: number;
	readonly bound: number;
	readonly contraction: number;
	readonly status: string;
	readonly quality: string;
};

/** WS4a explicit studio/no-D1 route: no D1 solve exists to certify. */
export type ExplicitNoD1CertificateReadback = {
	readonly kind: 'explicit-no-d1';
	readonly route: 'studio-no-d1';
	readonly fieldStatus: string;
	readonly reason: 'no-d1-route';
};

export type CausticPatchTerms = {
	readonly keys: readonly string[];
	readonly area: Float64Array;
	readonly rho: Float64Array;
	readonly h0: Float64Array;
};

export type CausticOrdinaryPatchTerms = CausticPatchTerms & {
	/** Ordinary first response diag(ρ) H0. */
	readonly firstResponse: Float64Array;
	/** Ordinary D1 bounce = ordinary exitance − first response. */
	readonly bounce: Float64Array;
	/** Ordinary D1 exitance B_ordinary. */
	readonly exitance: Float64Array;
};

export type CausticInjectedPatchTerms = {
	readonly incident: Float64Array;
	readonly firstResponse: Float64Array;
	/** Total caustic-induced exitance = combined − ordinary. */
	readonly total: Float64Array;
	/** Caustic-driven diffuse bounce = total − firstResponse. */
	readonly bounce: Float64Array;
};

export type CausticReceiverTerms = {
	readonly direct: Float64Array;
	readonly sky: Float64Array;
	readonly bounceOne: Float64Array;
	readonly remaining: Float64Array;
	readonly total: Float64Array;
};

export type CausticInjectedReceiverTerms = {
	readonly firstResponse: Float64Array | null;
	readonly total: Float64Array | null;
	readonly bounce: Float64Array | null;
};

export type CausticReadbackProvenance = {
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	readonly coverageRevision: string;
	readonly contactRevision: string;
	readonly basisKey: string;
	/** Physical execution route; absent means the D1-coupled route. */
	readonly route?: 'd1-coupled' | 'studio-no-d1';
	readonly causticStatus: DiffuseCausticStatus;
	readonly withholdReason: string | null;
	readonly areaUncertaintyM2: number;
	readonly fieldStatus: unknown;
	readonly labels: readonly string[];
	readonly diagnosticOptIn: boolean;
	readonly d1Certificate: D1PhysicalCertificateReadback | ExplicitNoD1CertificateReadback;
	readonly domain: CausticReadbackDomain;
	readonly units?: Readonly<Record<string, unknown>>;
};

export type CausticWorldLabReadback = {
	readonly domain: CausticReadbackDomain;
	/** True when the combined D1 field is qualified/valid for diffuse transport. */
	readonly qualified: boolean;
	readonly causticStatus: DiffuseCausticStatus;
	readonly withholdReason: string | null;
	readonly provenance: CausticReadbackProvenance;
	readonly ordinary: {
		readonly patches: CausticOrdinaryPatchTerms;
		readonly receivers: CausticReceiverTerms;
	};
	readonly caustic: {
		readonly patches: CausticInjectedPatchTerms | null;
		readonly receivers: CausticInjectedReceiverTerms;
	};
	readonly combined: {
		readonly patches: {
			readonly exitance: Float64Array;
			readonly bounce: Float64Array;
		};
		readonly receivers: CausticReceiverTerms;
	};
};

export type CausticReadbackOutcome =
	| { readonly ok: true; readonly readback: CausticWorldLabReadback }
	| { readonly ok: false; readonly reason: string; readonly message: string };

function closeEnough(
	a: ArrayLike<number>,
	b: ArrayLike<number>,
	rel: number,
	abs: number,
): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const lhs = a[i]!;
		const rhs = b[i]!;
		if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return false;
		if (Math.abs(lhs - rhs) > Math.max(abs, rel * Math.max(1, Math.abs(lhs), Math.abs(rhs))))
			return false;
	}
	return true;
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

function receiverTotal(receivers: DiffuseResult['receivers']): Float64Array {
	const m = receivers.direct.length;
	const total = new Float64Array(m);
	for (let i = 0; i < m; i++)
		total[i] =
			receivers.direct[i]! + receivers.sky[i]! + receivers.bounceOne[i]! + receivers.remaining[i]!;
	return total;
}

function copyReceiverTerms(receivers: DiffuseResult['receivers']): CausticReceiverTerms {
	return {
		direct: Float64Array.from(receivers.direct),
		sky: Float64Array.from(receivers.sky),
		bounceOne: Float64Array.from(receivers.bounceOne),
		remaining: Float64Array.from(receivers.remaining),
		total: receiverTotal(receivers),
	};
}

function identityMismatch(
	identity: DiffuseCausticIdentity,
	expected: DiffuseCausticIdentity,
): string | null {
	if (identity.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (identity.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (identity.coverageRevision !== expected.coverageRevision) return 'coverage-revision-mismatch';
	if (identity.contactRevision !== expected.contactRevision) return 'contact-revision-mismatch';
	if (identity.basisKey !== expected.basisKey) return 'basis-key-mismatch';
	return null;
}

function readbackLabels(result: DiffuseResult): string[] {
	const labels: string[] = [];
	const causticLabels = result.caustic?.provenance.labels;
	if (Array.isArray(causticLabels))
		for (const label of causticLabels)
			if (typeof label === 'string' && !labels.includes(label)) labels.push(label);
	for (const label of result.labels) if (!labels.includes(label)) labels.push(label);
	return labels;
}

function certificateOf(result: DiffuseResult): D1PhysicalCertificateReadback {
	return {
		kind: 'd1-physical',
		residual: result.solve.residual,
		bound: result.solve.bound,
		contraction: result.solve.q,
		status: result.solve.status,
		quality: result.quality,
	};
}

function ordinaryBaselineError(ordinary: DiffuseResult, combined: DiffuseResult): string | null {
	if (ordinary.quality === 'invalid') return 'ordinary-baseline-invalid';
	if (
		ordinary.caustic &&
		(ordinary.caustic.status === 'qualified' || ordinary.caustic.status === 'provisional')
	)
		return 'ordinary-baseline-not-caustic-off';
	if (!sameKeys(ordinary.patches.keys, combined.patches.keys))
		return 'unmatched-ordinary-baseline-patch-keys';
	if (!closeEnough(ordinary.patches.rho, combined.patches.rho, MATCH_REL_TOL, MATCH_ABS_TOL))
		return 'unmatched-ordinary-baseline-reflectance';
	if (!closeEnough(ordinary.patches.h0, combined.patches.h0, MATCH_REL_TOL, MATCH_ABS_TOL))
		return 'unmatched-ordinary-baseline-ordinary-rhs';
	if (
		!closeEnough(ordinary.receivers.direct, combined.receivers.direct, MATCH_REL_TOL, MATCH_ABS_TOL)
	)
		return 'unmatched-ordinary-baseline-receivers';
	if (!closeEnough(ordinary.receivers.sky, combined.receivers.sky, MATCH_REL_TOL, MATCH_ABS_TOL))
		return 'unmatched-ordinary-baseline-receivers';
	return null;
}

function emptyCausticReadback(
	domain: CausticReadbackDomain,
	ordinary: DiffuseResult,
	combined: DiffuseResult,
	causticStatus: DiffuseCausticStatus,
	withholdReason: string | null,
	identity: DiffuseCausticIdentity,
	units?: Readonly<Record<string, unknown>>,
): CausticReadbackOutcome {
	const baselineError = ordinaryBaselineError(ordinary, combined);
	if (baselineError)
		return {
			ok: false,
			reason: baselineError,
			message: 'Ordinary D1 baseline does not match the combined solve.',
		};
	const against = combined.caustic?.expected;
	if (against) {
		const mismatch = identityMismatch(against, identity);
		if (mismatch)
			return {
				ok: false,
				reason: mismatch,
				message: 'Caustic readback identity no longer matches the requested snapshot/partition.',
			};
	}
	if (!closeEnough(combined.patches.b, ordinary.patches.b, WITHHELD_REL_TOL, WITHHELD_ABS_TOL))
		return {
			ok: false,
			reason: 'withheld-result-diverged',
			message: 'Withheld caustic solve changed the ordinary D1 field.',
		};
	const n = ordinary.patches.keys.length;
	const firstOrd = new Float64Array(3 * n);
	const bounceOrd = new Float64Array(3 * n);
	const exitOrd = new Float64Array(3 * n);
	for (let i = 0; i < 3 * n; i++) {
		firstOrd[i] = ordinary.patches.rho[i]! * ordinary.patches.h0[i]!;
		exitOrd[i] = ordinary.patches.b[i]!;
		bounceOrd[i] = exitOrd[i]! - firstOrd[i]!;
	}
	const combinedReceivers = copyReceiverTerms(combined.receivers);
	const certificate = certificateOf(combined);
	const provenance: CausticReadbackProvenance = {
		snapshotKey: identity.snapshotKey,
		partitionGeneration: identity.partitionGeneration,
		coverageRevision: identity.coverageRevision,
		contactRevision: identity.contactRevision,
		basisKey: identity.basisKey,
		route: 'd1-coupled',
		causticStatus,
		withholdReason,
		areaUncertaintyM2: 0,
		fieldStatus: combined.caustic?.provenance.fieldStatus ?? null,
		labels: readbackLabels(combined),
		diagnosticOptIn: combined.caustic?.diagnosticOptIn ?? false,
		d1Certificate: certificate,
		domain,
		...(units ? { units } : {}),
	};
	return {
		ok: true,
		readback: {
			domain,
			qualified: readbackQualified(combined),
			causticStatus,
			withholdReason,
			provenance,
			ordinary: {
				patches: {
					keys: [...ordinary.patches.keys],
					area: Float64Array.from(ordinary.patches.area),
					rho: Float64Array.from(ordinary.patches.rho),
					h0: Float64Array.from(ordinary.patches.h0),
					firstResponse: firstOrd,
					bounce: bounceOrd,
					exitance: exitOrd,
				},
				receivers: copyReceiverTerms(ordinary.receivers),
			},
			caustic: {
				patches: null,
				receivers: { firstResponse: null, total: null, bounce: null },
			},
			combined: {
				patches: {
					exitance: Float64Array.from(ordinary.patches.b),
					bounce: bounceOrd,
				},
				receivers: combinedReceivers,
			},
		},
	};
}

export function buildCausticReadback(options: {
	readonly domain: CausticReadbackDomain;
	readonly ordinary: DiffuseResult;
	readonly combined: DiffuseResult;
	readonly identity: DiffuseCausticIdentity;
	readonly units?: Readonly<Record<string, unknown>>;
}): CausticReadbackOutcome {
	const { ordinary, combined, identity } = options;
	const baselineError = ordinaryBaselineError(ordinary, combined);
	if (baselineError)
		return {
			ok: false,
			reason: baselineError,
			message: 'Ordinary D1 baseline does not match the combined solve.',
		};
	const causticReadback: DiffuseCausticReadback | undefined = combined.caustic;
	const status = causticReadback?.status ?? 'off';
	if (
		status === 'withheld' ||
		status === 'off' ||
		!causticReadback ||
		!causticReadback.firstResponse ||
		causticReadback.firstResponse.length === 0
	)
		return emptyCausticReadback(
			options.domain,
			ordinary,
			combined,
			status,
			causticReadback?.reason ?? 'caustic-off',
			identity,
			options.units,
		);
	const mismatch = identityMismatch(causticReadback.expected, identity);
	if (mismatch)
		return {
			ok: false,
			reason: mismatch,
			message: 'Caustic readback identity no longer matches the requested snapshot/partition.',
		};
	const n = ordinary.patches.keys.length;
	if (!sameKeys(causticReadback.patchKeys, combined.patches.keys))
		return {
			ok: false,
			reason: 'unmatched-caustic-patch-keys',
			message: 'Caustic RHS patch keys do not match the D1 solve patches.',
		};
	const firstResponse = causticReadback.firstResponse;
	if (firstResponse.length !== 3 * n)
		return {
			ok: false,
			reason: 'invalid-caustic-readback',
			message: 'Caustic first response dimension disagrees with D1 patches.',
		};
	const incident = causticReadback.incident
		? Float64Array.from(causticReadback.incident)
		: new Float64Array(3 * n);
	if (incident.length !== 3 * n)
		return {
			ok: false,
			reason: 'invalid-caustic-readback',
			message: 'Caustic incident dimension disagrees with D1 patches.',
		};
	const m = ordinary.receivers.direct.length;
	const receiverFirst = causticReadback.receiverFirstResponse
		? Float64Array.from(causticReadback.receiverFirstResponse)
		: new Float64Array(m);
	if (receiverFirst.length !== m)
		return {
			ok: false,
			reason: 'invalid-caustic-readback',
			message: 'Caustic receiver first response dimension disagrees with receivers.',
		};
	const firstOrd = new Float64Array(3 * n);
	const bounceOrd = new Float64Array(3 * n);
	const exitOrd = new Float64Array(3 * n);
	const causticTotal = new Float64Array(3 * n);
	const causticBounce = new Float64Array(3 * n);
	for (let i = 0; i < 3 * n; i++) {
		firstOrd[i] = ordinary.patches.rho[i]! * ordinary.patches.h0[i]!;
		exitOrd[i] = ordinary.patches.b[i]!;
		bounceOrd[i] = exitOrd[i]! - firstOrd[i]!;
		causticTotal[i] = combined.patches.b[i]! - ordinary.patches.b[i]!;
		causticBounce[i] = causticTotal[i]! - firstResponse[i]!;
	}
	const ordinaryTotalReceivers = receiverTotal(ordinary.receivers);
	const combinedTotalReceivers = receiverTotal(combined.receivers);
	const causticReceiverTotal = new Float64Array(m);
	const causticReceiverBounce = new Float64Array(m);
	for (let i = 0; i < m; i++) {
		causticReceiverTotal[i] = combinedTotalReceivers[i]! - ordinaryTotalReceivers[i]!;
		causticReceiverBounce[i] = causticReceiverTotal[i]! - receiverFirst[i]!;
	}
	const ordinaryReceivers = copyReceiverTerms(ordinary.receivers);
	const combinedReceivers = copyReceiverTerms(combined.receivers);
	const combinedBouncePatch = new Float64Array(3 * n);
	for (let i = 0; i < 3 * n; i++)
		combinedBouncePatch[i] = combined.patches.b[i]! - firstOrd[i]! - firstResponse[i]!;
	const certificate = certificateOf(combined);
	const provenance: CausticReadbackProvenance = {
		snapshotKey: identity.snapshotKey,
		partitionGeneration: identity.partitionGeneration,
		coverageRevision: identity.coverageRevision,
		contactRevision: identity.contactRevision,
		basisKey: identity.basisKey,
		route: 'd1-coupled',
		causticStatus: status,
		withholdReason: null,
		areaUncertaintyM2:
			typeof causticReadback.provenance.areaUncertaintyM2 === 'number'
				? causticReadback.provenance.areaUncertaintyM2
				: 0,
		fieldStatus: causticReadback.provenance.fieldStatus ?? null,
		labels: readbackLabels(combined),
		diagnosticOptIn: causticReadback.diagnosticOptIn,
		d1Certificate: certificate,
		domain: options.domain,
		...(options.units ? { units: options.units } : {}),
	};
	return {
		ok: true,
		readback: {
			domain: options.domain,
			qualified: readbackQualified(combined),
			causticStatus: status,
			withholdReason: null,
			provenance,
			ordinary: {
				patches: {
					keys: [...ordinary.patches.keys],
					area: Float64Array.from(ordinary.patches.area),
					rho: Float64Array.from(ordinary.patches.rho),
					h0: Float64Array.from(ordinary.patches.h0),
					firstResponse: firstOrd,
					bounce: bounceOrd,
					exitance: exitOrd,
				},
				receivers: ordinaryReceivers,
			},
			caustic: {
				patches: {
					incident,
					firstResponse: Float64Array.from(firstResponse),
					total: causticTotal,
					bounce: causticBounce,
				},
				receivers: {
					firstResponse: receiverFirst,
					total: causticReceiverTotal,
					bounce: causticReceiverBounce,
				},
			},
			combined: {
				patches: {
					exitance: Float64Array.from(combined.patches.b),
					bounce: combinedBouncePatch,
				},
				receivers: combinedReceivers,
			},
		},
	};
}

export function buildCausticWorldReadback(options: {
	readonly ordinary: DiffuseResult;
	readonly combined: DiffuseResult;
	readonly identity: DiffuseCausticIdentity;
	readonly units?: Readonly<Record<string, unknown>>;
}): CausticReadbackOutcome {
	return buildCausticReadback({ ...options, domain: 'world' });
}

export function buildCausticLabReadback(options: {
	readonly ordinary: DiffuseResult;
	readonly combined: DiffuseResult;
	readonly identity: DiffuseCausticIdentity;
	readonly units?: Readonly<Record<string, unknown>>;
}): CausticReadbackOutcome {
	return buildCausticReadback({ ...options, domain: 'lab' });
}
