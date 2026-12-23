/**
 * G4 · Authority 3a: Spectral normalization-law correspondence and plan binding.
 */
import { encodeCanonicalTuple, issue, type ValidationIssue } from './contract';
import type {
	IncidentPayload,
	SpectralContributionPayload,
	SpectralLaneSample,
	SpectralNormalizationLaw,
} from './incident-quantity';
import type { SamplingPlanSpec, SpectralSamplingSpec } from './sampling-plan';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM } from '../transport/spectrum';
import {
	resolveUnitConversionFactor,
	type PowerUnitSymbol,
	type QualifiedUnitConversion,
	type SpectralModel,
} from './units';

const add = (issues: ValidationIssue[], path: string, code: string, message: string): void => {
	issues.push(issue(path, code, message));
};

function approxEqual(actual: number, expected: number): boolean {
	return Math.abs(actual - expected) <= 1e-12 * Math.max(1, Math.abs(expected), Math.abs(actual));
}

export function payloadPowerUnit(
	payload: IncidentPayload,
): PowerUnitSymbol | null {
	if (payload.kind === 'rgb-control') {
		if (!payload.power) return null;
		if (payload.power.basis === 'calibrated-W') return 'W';
		if (payload.power.basis === 'calibrated-lm') return 'lm';
		return 'relative';
	}
	if (payload.measureTag === 'radiometric-extensive') return 'W';
	if (payload.measureTag === 'photometric-extensive') return 'lm';
	return 'relative';
}

export function payloadMatchesSpectralModel(
	payload: IncidentPayload,
	spectral: SpectralModel,
): boolean {
	if (spectral.kind === 'rgb') return payload.kind === 'rgb-control';
	if (spectral.kind === 'monochromatic')
		return (
			payload.kind === 'spectral-contribution' &&
			payload.lanes.length === 1 &&
			payload.lanes[0]!.wavelengthNm === spectral.wavelengthNm
		);
	if (payload.kind === 'spectral-bundle')
		return spectral.minNm === LAMBDA_MIN_NM && spectral.maxNm === LAMBDA_MAX_NM;
	return (
		payload.kind === 'spectral-contribution' &&
		payload.lanes.every(
			(lane) => lane.wavelengthNm >= spectral.minNm && lane.wavelengthNm <= spectral.maxNm,
		)
	);
}

/** Verify structural and algebraic correspondence between normalizationLaw and lanes. */
export function validateLawLaneCorrespondence(
	law: SpectralNormalizationLaw,
	lanes: readonly SpectralLaneSample[],
	path: string,
	issues: ValidationIssue[],
): void {
	const seenLanes = new Set<string>();
	lanes.forEach((lane, idx) => {
		const key = encodeCanonicalTuple([lane.lane, lane.splitAncestry]);
		if (seenLanes.has(key))
			add(
				issues,
				`${path}.lanes[${idx}]`,
				'duplicate-spectral-lane',
				`Duplicate (lane=${lane.lane}, splitAncestry) contribution in sink payload.`,
			);
		seenLanes.add(key);
	});
	if (law.kind === 'full-domain-sampling') {
		if (lanes.length !== 1)
			add(
				issues,
				`${path}.lanes`,
				'normalization-lane-count-mismatch',
				'full-domain-sampling expects 1 lane.',
			);
		lanes.forEach((lane, idx) => {
			if (lane.stratumId !== undefined)
				add(
					issues,
					`${path}.lanes[${idx}].stratumId`,
					'unexpected-stratum-id',
					'full-domain-sampling forbids stratumId.',
				);
			const expected = lane.conditionalIntegrand / law.jointPdf;
			if (!Number.isFinite(expected) || !approxEqual(lane.extensiveWeight, expected))
				add(
					issues,
					`${path}.lanes[${idx}].extensiveWeight`,
					'incompatible-normalization-weight',
					`Expected ${expected}, got ${lane.extensiveWeight}.`,
				);
		});
		return;
	}
	if (law.kind === 'selected-stratum') {
		if (lanes.length !== 1)
			add(
				issues,
				`${path}.lanes`,
				'normalization-lane-count-mismatch',
				'selected-stratum expects 1 lane.',
			);
		lanes.forEach((lane, idx) => {
			if (lane.stratumId !== law.stratumId)
				add(
					issues,
					`${path}.lanes[${idx}].stratumId`,
					'stratum-membership-mismatch',
					`Expected stratum "${law.stratumId}".`,
				);
			const expected =
				lane.conditionalIntegrand / (law.stratumSelectionProbability * law.conditionalPdf);
			if (!Number.isFinite(expected) || !approxEqual(lane.extensiveWeight, expected))
				add(
					issues,
					`${path}.lanes[${idx}].extensiveWeight`,
					'incompatible-normalization-weight',
					`Expected ${expected}, got ${lane.extensiveWeight}.`,
				);
		});
		return;
	}
	if (law.kind === 'discrete-shared-quadrature') {
		if (lanes.length !== 1)
			add(
				issues,
				`${path}.lanes`,
				'normalization-lane-count-mismatch',
				'discrete-shared-quadrature expects 1 lane.',
			);
		lanes.forEach((lane, idx) => {
			if (lane.stratumId !== undefined)
				add(
					issues,
					`${path}.lanes[${idx}].stratumId`,
					'unexpected-stratum-id',
					'discrete-shared-quadrature forbids stratumId.',
				);
			const expected = (lane.conditionalIntegrand * law.nodeWeight) / law.selectionProbability;
			if (!Number.isFinite(expected) || !approxEqual(lane.extensiveWeight, expected))
				add(
					issues,
					`${path}.lanes[${idx}].extensiveWeight`,
					'incompatible-normalization-weight',
					`Expected ${expected}, got ${lane.extensiveWeight}.`,
				);
		});
		return;
	}
	const stratumById = new Map(law.strata.map((s) => [s.stratumId, s]));
	const counts = new Map<string, number>();
	let expectedTotal = 0;
	for (const s of law.strata) expectedTotal += s.sampleCount;
	if (lanes.length !== expectedTotal)
		add(
			issues,
			`${path}.lanes`,
			'incomplete-stratified-bundle',
			`Bundle declares ${expectedTotal} samples, got ${lanes.length}.`,
		);
	lanes.forEach((lane, idx) => {
		const stratum = lane.stratumId ? stratumById.get(lane.stratumId) : undefined;
		if (!stratum) {
			add(
				issues,
				`${path}.lanes[${idx}].stratumId`,
				'stratum-membership-mismatch',
				'Lane must belong to one declared stratum.',
			);
			return;
		}
		counts.set(stratum.stratumId, (counts.get(stratum.stratumId) ?? 0) + 1);
		const expected =
			lane.conditionalIntegrand / (stratum.sampleCount * stratum.selectionProbability);
		if (!Number.isFinite(expected) || !approxEqual(lane.extensiveWeight, expected))
			add(
				issues,
				`${path}.lanes[${idx}].extensiveWeight`,
				'incompatible-normalization-weight',
				`Expected ${expected}, got ${lane.extensiveWeight}.`,
			);
	});
	for (const s of law.strata) {
		const actual = counts.get(s.stratumId) ?? 0;
		if (actual !== s.sampleCount)
			add(
				issues,
				`${path}.lanes`,
				'incomplete-stratified-bundle',
				`Stratum "${s.stratumId}" expected ${s.sampleCount}, got ${actual}.`,
			);
	}
}

function checkStratifiedAgainstPlan(
	payload: SpectralContributionPayload,
	law: Extract<SpectralNormalizationLaw, { readonly kind: 'complete-stratified-bundle' }>,
	planSpec: Extract<SpectralSamplingSpec, { readonly kind: 'complete-stratified-bundle' }>,
	path: string,
	issues: ValidationIssue[],
): void {
	if (law.strata.length !== planSpec.strata.length)
		add(
			issues,
			`${path}.normalizationLaw.strata`,
			'incomplete-stratified-bundle',
			'Bundle strata count disagrees with plan.',
		);
	const planById = new Map(planSpec.strata.map((s) => [s.stratumId, s]));
	const actualLanesByStratum = new Map<string, number[]>();
	for (const s of law.strata) {
		const expected = planById.get(s.stratumId);
		if (!expected) {
			add(
				issues,
				`${path}.normalizationLaw.strata`,
				'undeclared-plan-stratum',
				`Undeclared stratum "${s.stratumId}".`,
			);
			continue;
		}
		if (s.sampleCount !== expected.sampleCount)
			add(
				issues,
				`${path}.normalizationLaw.strata`,
				'incomplete-stratified-bundle',
				`Stratum "${s.stratumId}" count mismatch.`,
			);
		if (!approxEqual(s.selectionProbability, expected.selectionProbability))
			add(
				issues,
				`${path}.normalizationLaw.strata`,
				'plan-stratum-probability-mismatch',
				`Stratum "${s.stratumId}" probability mismatch.`,
			);
	}
	payload.lanes.forEach((lane, idx) => {
		const expected = lane.stratumId ? planById.get(lane.stratumId) : undefined;
		if (!expected) return;
		if (lane.wavelengthNm < expected.minNm || lane.wavelengthNm > expected.maxNm)
			add(
				issues,
				`${path}.lanes[${idx}].wavelengthNm`,
				'wavelength-outside-stratum-range',
				'Wavelength outside stratum bounds.',
			);
		const arr = actualLanesByStratum.get(expected.stratumId) ?? [];
		arr.push(lane.lane);
		actualLanesByStratum.set(expected.stratumId, arr);
	});
	for (const expected of planSpec.strata) {
		const actualSorted = [...(actualLanesByStratum.get(expected.stratumId) ?? [])].sort(
			(a, b) => a - b,
		);
		const expectedSorted = [...expected.expectedLanes].sort((a, b) => a - b);
		if (encodeCanonicalTuple([actualSorted]) !== encodeCanonicalTuple([expectedSorted]))
			add(
				issues,
				`${path}.lanes`,
				'plan-lane-membership-mismatch',
				`Stratum "${expected.stratumId}" lane set disagrees with plan.`,
			);
	}
}

function checkDiscreteQuadratureAgainstPlan(
	payload: SpectralContributionPayload,
	law: Extract<SpectralNormalizationLaw, { readonly kind: 'discrete-shared-quadrature' }>,
	planSpec: Extract<SpectralSamplingSpec, { readonly kind: 'discrete-shared-quadrature' }>,
	path: string,
	issues: ValidationIssue[],
): void {
	const lane = payload.lanes[0]!;
	if (law.quadratureId !== planSpec.quadratureId)
		add(
			issues,
			`${path}.normalizationLaw.quadratureId`,
			'plan-quadrature-mismatch',
			'Quadrature id disagrees with plan.',
		);
	const node = planSpec.nodes.find((n) => n.nodeKey === lane.nodeKey);
	if (!node) {
		add(
			issues,
			`${path}.lanes[0].nodeKey`,
			'undeclared-quadrature-node',
			`Undeclared node "${String(lane.nodeKey)}".`,
		);
		return;
	}
	if (lane.wavelengthNm !== node.wavelengthNm)
		add(
			issues,
			`${path}.lanes[0].wavelengthNm`,
			'plan-quadrature-wavelength-mismatch',
			'Node wavelength disagrees with plan.',
		);
	if (!approxEqual(law.nodeWeight, node.nodeWeight))
		add(
			issues,
			`${path}.normalizationLaw.nodeWeight`,
			'incompatible-normalization-weight',
			'Node weight disagrees with plan.',
		);
	if (!approxEqual(law.selectionProbability, node.selectionProbability))
		add(
			issues,
			`${path}.normalizationLaw.selectionProbability`,
			'plan-quadrature-probability-mismatch',
			'Node probability disagrees with plan.',
		);
	if (node.expectedLane !== undefined && lane.lane !== node.expectedLane)
		add(
			issues,
			`${path}.lanes[0].lane`,
			'plan-lane-membership-mismatch',
			`Node "${node.nodeKey}" expects lane ${node.expectedLane}.`,
		);
}

/** Validate physical unit compatibility and plan spectralSampling membership. */
export function validatePayloadAgainstPlan(
	payload: IncidentPayload,
	spec: SamplingPlanSpec,
	unitConversion: QualifiedUnitConversion | undefined,
	path: string,
	issues: ValidationIssue[],
): void {
	const incomingUnit = payloadPowerUnit(payload);
	if (incomingUnit !== null) {
		const convRes = resolveUnitConversionFactor(
			incomingUnit,
			spec.units.powerUnit,
			{
				conversion: unitConversion,
				expectedSpectrumKey: spec.spectrumKey,
				photometricUnits: spec.units.kind === 'photometric' ? spec.units : undefined,
			},
			path,
		);
		if (!convRes.ok) issues.push(...convRes.issues);
	}
	if (!payloadMatchesSpectralModel(payload, spec.units.spectral)) {
		add(
			issues,
			path,
			'sink-spectral-model-mismatch',
			'Incident payload spectral mode disagrees with plan.',
		);
		return;
	}
	if (payload.kind === 'rgb-control') return;
	const planSpec = spec.spectralSampling;
	if (!planSpec) {
		add(
			issues,
			path,
			'missing-plan-spectral-sampling',
			'Plan lacks declared spectralSampling specification.',
		);
		return;
	}
	if (payload.kind === 'spectral-bundle') {
		if (planSpec.kind !== 'hero-wavelength-bundle' || planSpec.laneCount !== payload.laneCount)
			add(
				issues,
				`${path}.laneCount`,
				'plan-normalization-law-mismatch',
				`A ${payload.laneCount}-lane bundle disagrees with plan "${planSpec.kind}".`,
			);
		return;
	}
	const law = payload.normalizationLaw;
	if (law.kind !== planSpec.kind) {
		add(
			issues,
			`${path}.normalizationLaw.kind`,
			'plan-normalization-law-mismatch',
			`Law "${law.kind}" disagrees with plan "${planSpec.kind}".`,
		);
		return;
	}
	if (planSpec.kind === 'full-domain-sampling' && law.kind === 'full-domain-sampling') {
		const lane = payload.lanes[0]!;
		if (spec.units.spectral.kind === 'monochromatic' && !approxEqual(law.jointPdf, 1))
			add(
				issues,
				`${path}.normalizationLaw.jointPdf`,
				'incompatible-monochromatic-weighting',
				'Monochromatic full-domain-sampling requires jointPdf === 1.',
			);
		if (lane.lane !== planSpec.expectedLane)
			add(
				issues,
				`${path}.lanes[0].lane`,
				'plan-lane-membership-mismatch',
				`Expected lane ${planSpec.expectedLane}.`,
			);
		if (lane.wavelengthNm < planSpec.minNm || lane.wavelengthNm > planSpec.maxNm)
			add(
				issues,
				`${path}.lanes[0].wavelengthNm`,
				'wavelength-outside-plan-range',
				'Wavelength outside planned range.',
			);
		return;
	}
	if (planSpec.kind === 'selected-stratum' && law.kind === 'selected-stratum') {
		const lane = payload.lanes[0]!;
		const target = planSpec.strata.find((s) => s.stratumId === law.stratumId);
		if (!target) {
			add(
				issues,
				`${path}.normalizationLaw.stratumId`,
				'undeclared-plan-stratum',
				`Undeclared stratum "${law.stratumId}".`,
			);
			return;
		}
		if (!approxEqual(law.stratumSelectionProbability, target.selectionProbability))
			add(
				issues,
				`${path}.normalizationLaw.stratumSelectionProbability`,
				'plan-stratum-probability-mismatch',
				'Stratum probability mismatch.',
			);
		if (lane.lane !== planSpec.expectedLane)
			add(
				issues,
				`${path}.lanes[0].lane`,
				'plan-lane-membership-mismatch',
				`Expected lane ${planSpec.expectedLane}.`,
			);
		if (lane.wavelengthNm < target.minNm || lane.wavelengthNm > target.maxNm)
			add(
				issues,
				`${path}.lanes[0].wavelengthNm`,
				'wavelength-outside-stratum-range',
				'Wavelength outside stratum range.',
			);
		return;
	}
	if (planSpec.kind === 'complete-stratified-bundle' && law.kind === 'complete-stratified-bundle') {
		checkStratifiedAgainstPlan(payload, law, planSpec, path, issues);
		return;
	}
	if (planSpec.kind === 'discrete-shared-quadrature' && law.kind === 'discrete-shared-quadrature')
		checkDiscreteQuadratureAgainstPlan(payload, law, planSpec, path, issues);
}
