/**
 * G4 Stage 5b · canonical prototype-row attribution.
 *
 * D4 reuses internal exchange rows across repeated occurrences. Internal-row
 * variance and refinement triggers therefore belong to the canonical prototype
 * row, never to the occurrence count; exterior casts stay independent per
 * occurrence and joint totals are measured across rows.
 */
import { meanConfidenceInterval95 } from './sampling-inference';

export type CanonicalRowMeasurement = {
	readonly canonicalRowId: string;
	readonly occurrencePaths: readonly string[];
	/** Independent prototype/table replicate estimates for the canonical row. */
	readonly prototypeReplicates: readonly number[];
	/** Independent exterior replicate estimates per occurrence path. */
	readonly exteriorReplicateMeansByOccurrence?: Readonly<Record<string, readonly number[]>>;
};

export type CanonicalRowSummary = {
	readonly canonicalRowId: string;
	readonly occurrenceCount: number;
	readonly prototypeMean: number;
	readonly prototypeVarianceOfMean: number;
	readonly prototypeHalfWidth95: number;
	readonly prototypeReplicates: number;
	readonly refinementTrigger: boolean;
	readonly exteriorOccurrenceCount: number;
	readonly exteriorIndependentSeries: number;
};

export type CanonicalAttributionSummary = {
	readonly contract: 'g4-canonical-internal-attribution/v1';
	readonly rows: readonly CanonicalRowSummary[];
	readonly triggerRowIds: readonly string[];
	readonly globalExteriorMean: number;
	readonly globalExteriorVarianceOfMean: number;
	readonly globalExteriorHalfWidth95: number;
	/**
	 * Raw sample covariance across aligned replicates between aggregate prototype
	 * totals (each canonical row summed once per replicate) and aggregate exterior
	 * totals (every occurrence series summed per replicate, so occurrence-weighted).
	 */
	readonly prototypeExternalCovariance: number;
	/** Raw covariance divided by the aligned replicate count R (mean-level covariance). */
	readonly prototypeExternalCovarianceOfMean: number;
};

/**
 * Attribute internal-row variance and refinement triggers to the canonical
 * prototype row, never to the occurrence count. Exterior casts stay independent
 * per occurrence and their joint totals are still measured across rows.
 */
export function attributeCanonicalInternalVariance(input: {
	readonly measurements: readonly CanonicalRowMeasurement[];
	readonly relativeTrigger?: number;
	readonly absoluteTrigger?: number;
}): CanonicalAttributionSummary {
	const relativeTrigger = input.relativeTrigger ?? 0.15;
	const absoluteTrigger = input.absoluteTrigger ?? 0.02;
	const rows: CanonicalRowSummary[] = [];
	const triggerRowIds: string[] = [];
	let allExternalSameReplicates = true;
	let externalReplicateCount = -1;
	let allPrototypeSameReplicates = true;
	let prototypeReplicateCount = -1;
	const externalTotals: number[] = [];
	const prototypeSeries: number[][] = [];
	for (const measurement of input.measurements) {
		if (measurement.prototypeReplicates.length < 2)
			throw new Error(`Canonical row ${measurement.canonicalRowId} needs independent replicates.`);
		if (prototypeReplicateCount < 0)
			prototypeReplicateCount = measurement.prototypeReplicates.length;
		else if (measurement.prototypeReplicates.length !== prototypeReplicateCount)
			allPrototypeSameReplicates = false;
		prototypeSeries.push([...measurement.prototypeReplicates]);
		const inference = meanConfidenceInterval95(measurement.prototypeReplicates);
		const trigger =
			inference.halfWidth > Math.max(absoluteTrigger, relativeTrigger * Math.abs(inference.mean));
		const exterior = measurement.exteriorReplicateMeansByOccurrence ?? {};
		const exteriorPaths = Object.keys(exterior);
		if (exteriorPaths.length > 0) {
			for (const path of exteriorPaths) {
				const values = exterior[path]!;
				if (externalReplicateCount < 0) externalReplicateCount = values.length;
				else if (values.length !== externalReplicateCount) allExternalSameReplicates = false;
			}
		}
		const summary: CanonicalRowSummary = {
			canonicalRowId: measurement.canonicalRowId,
			occurrenceCount: measurement.occurrencePaths.length,
			prototypeMean: inference.mean,
			prototypeVarianceOfMean: inference.sampleVariance / inference.count,
			prototypeHalfWidth95: inference.halfWidth,
			prototypeReplicates: measurement.prototypeReplicates.length,
			refinementTrigger: trigger,
			exteriorOccurrenceCount: exteriorPaths.length,
			exteriorIndependentSeries: exteriorPaths.reduce(
				(sum, path) => sum + exterior[path]!.length,
				0,
			),
		};
		rows.push(summary);
		if (trigger) triggerRowIds.push(measurement.canonicalRowId);
		if (allExternalSameReplicates && exteriorPaths.length > 0) {
			for (let r = 0; r < externalReplicateCount; r++) {
				let sum = 0;
				for (const path of exteriorPaths) {
					const values = exterior[path]!;
					if (r < values.length) sum += values[r]!;
				}
				externalTotals[r] = (externalTotals[r] ?? 0) + sum;
			}
		}
	}
	if (!allExternalSameReplicates) externalTotals.length = 0;
	const globalExternal =
		externalTotals.length >= 2 ? meanConfidenceInterval95(externalTotals) : null;
	let covariance = 0;
	let covarianceReplicateCount = 0;
	if (
		allPrototypeSameReplicates &&
		allExternalSameReplicates &&
		prototypeReplicateCount >= 2 &&
		prototypeReplicateCount === externalTotals.length &&
		prototypeSeries.length > 0
	) {
		const prototypeTotals = Array.from({ length: prototypeReplicateCount }, (_, r) =>
			prototypeSeries.reduce((sum, values) => sum + values[r]!, 0),
		);
		covarianceReplicateCount = prototypeTotals.length;
		const meanPrototype =
			prototypeTotals.reduce((sum, value) => sum + value, 0) / prototypeTotals.length;
		const meanExternal =
			externalTotals.reduce((sum, value) => sum + value, 0) / externalTotals.length;
		for (let r = 0; r < prototypeTotals.length; r++) {
			covariance +=
				((prototypeTotals[r]! - meanPrototype) * (externalTotals[r]! - meanExternal)) /
				Math.max(1, prototypeTotals.length - 1);
		}
	}
	return {
		contract: 'g4-canonical-internal-attribution/v1',
		rows,
		triggerRowIds,
		globalExteriorMean: globalExternal?.mean ?? 0,
		globalExteriorVarianceOfMean: globalExternal
			? globalExternal.sampleVariance / globalExternal.count
			: 0,
		globalExteriorHalfWidth95: globalExternal?.halfWidth ?? 0,
		prototypeExternalCovariance: covariance,
		prototypeExternalCovarianceOfMean:
			covarianceReplicateCount > 0 ? covariance / covarianceReplicateCount : 0,
	};
}
