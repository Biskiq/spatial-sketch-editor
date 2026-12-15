/**
 * G4 · minimum explicit U receiver support decision and evaluation.
 *
 * A query is admitted only when its surface binding, leaf, snapshot,
 * field/response/material/frame generations match and its surface chart point
 * lies inside the store's covered support polygon. Sampled zero is a distinct
 * supported outcome, never an unsupported fallback. Each source is evaluated
 * by its own kernel invocation and emitted as an attributable contribution for
 * gain recombination; no multi-source aggregate is produced.
 * Incident scores already include projected flux; no extra cosine applies.
 */
import { surfaceAddressKey } from './address';
import { dot3, issue, type ValidationIssue } from './contract';
import type { MomentRequirement } from './response';
import { validateNonnegativeResponseScalars, validateResponseOutputPolicy } from './response';
import { validateUReceiverQuery, validateUReceiverStore } from './u-receiver-validation';
import {
	type UChartPoint,
	type UReceiverContribution,
	type UReceiverDecision,
	type UReceiverQuery,
	type UReceiverResult,
	type UReceiverStore,
	type UReceiverSupport,
	type UReceiverSupportRegion,
	type UReceiverUnsupportedReason,
	type UResponseKernel,
	type UResponseOutput,
} from './u-receiver-types';

export {
	createUReceiverQuery,
	readUReceiverQuery,
	readUReceiverStore,
	validateUReceiverQuery,
	validateUReceiverStore,
} from './u-receiver-validation';

function fallback(
	reason: UReceiverUnsupportedReason,
	missingFunctional: readonly MomentRequirement[],
): UReceiverDecision {
	return {
		status: 'explicit-fallback',
		reason,
		missingFunctional: [...missingFunctional],
		traverse: 'full-explicit-suffix',
	};
}

function sameBinding(query: UReceiverQuery, store: UReceiverStore): boolean {
	const a = query.address;
	const b = store.address;
	return (
		a.occurrencePath === b.occurrencePath &&
		a.meshRevision === b.meshRevision &&
		a.side === b.side &&
		a.component === b.component &&
		a.coverageRevision === b.coverageRevision &&
		a.parity === b.parity
	);
}

function sameGenerations(query: UReceiverQuery, store: UReceiverStore): boolean {
	return (
		query.snapshotKey === store.snapshotKey &&
		query.snapshotKey === store.support.snapshotKey &&
		query.fieldGeneration === store.support.fieldGeneration &&
		query.responseGeneration === store.support.responseGeneration &&
		query.materialGeneration === store.materialGeneration &&
		query.materialGeneration === store.support.materialGeneration &&
		query.frameGeneration === store.frameGeneration &&
		query.frameGeneration === store.support.frameGeneration
	);
}

function chartPoint(query: UReceiverQuery): UChartPoint | null {
	const chart = query.address.chart;
	if (chart.kind === 's1-chart') return { s: chart.u, t: chart.v };
	if (chart.kind === 'triangle-barycentric')
		return { s: chart.barycentric[0], t: chart.barycentric[1] };
	return null;
}

function pointOnSegment(a: UChartPoint, b: UChartPoint, p: UChartPoint, tol = 1e-9): boolean {
	const cross = (p.s - a.s) * (b.t - a.t) - (p.t - a.t) * (b.s - a.s);
	if (Math.abs(cross) > tol) return false;
	return (
		p.s >= Math.min(a.s, b.s) - tol &&
		p.s <= Math.max(a.s, b.s) + tol &&
		p.t >= Math.min(a.t, b.t) - tol &&
		p.t <= Math.max(a.t, b.t) + tol
	);
}

function pointInPolygon(vertices: readonly UChartPoint[], point: UChartPoint): boolean {
	for (let i = 0; i < vertices.length; i++) {
		if (pointOnSegment(vertices[i]!, vertices[(i + 1) % vertices.length]!, point)) return true;
	}
	let inside = false;
	for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
		const a = vertices[i]!;
		const b = vertices[j]!;
		const crosses = a.t > point.t !== b.t > point.t;
		if (crosses && point.s < ((b.s - a.s) * (point.t - a.t)) / (b.t - a.t) + a.s) inside = !inside;
	}
	return inside;
}

function supportContains(query: UReceiverQuery, support: UReceiverSupport): boolean {
	const point = chartPoint(query);
	if (!point) return false;
	const region: UReceiverSupportRegion = support.region;
	const chart = query.address.chart;
	if (region.kind === 's1-chart-polygon') {
		if (chart.kind !== 's1-chart' || chart.chartId !== region.chartId) return false;
	} else if (chart.kind !== 'triangle-barycentric') {
		return false;
	}
	return pointInPolygon(region.vertices, point);
}

export function uReceiverSupport(
	storeInput: UReceiverStore,
	queryInput: UReceiverQuery,
): UReceiverDecision {
	const storeIssues = validateUReceiverStore(storeInput);
	const queryIssues = validateUReceiverQuery(queryInput);
	if (storeIssues.length || queryIssues.length)
		return {
			status: 'withheld',
			reason: 'invalid-u-receiver-contract',
			issues: [...storeIssues, ...queryIssues],
		};
	const store = storeInput;
	const query = queryInput;
	if (
		!sameBinding(query, store) ||
		!sameGenerations(query, store) ||
		JSON.stringify(query.spectral) !== JSON.stringify(store.spectral) ||
		JSON.stringify(query.units) !== JSON.stringify(store.units)
	)
		return fallback('identity-mismatch', query.requiredMoments);
	if (
		query.leafId !== store.leafId ||
		store.support.leafId !== store.leafId ||
		!supportContains(query, store.support)
	)
		return fallback('support-mismatch', query.requiredMoments);
	if (!store.families.includes(query.family))
		return fallback('family-not-provided', query.requiredMoments);
	if (dot3(query.outgoingDirection, query.address.shadingNormal) <= 0)
		return fallback('hemisphere-mismatch', query.requiredMoments);
	const localU = store.coverage.terms['local-u'];
	if (localU.status === 'unsupported' || localU.status === 'withheld' || localU.status === 'capped')
		return fallback('coverage-unavailable', query.requiredMoments);
	if (
		store.support.coverage === 'missing-coverage' ||
		store.support.coverage === 'uncertain' ||
		store.support.coverage === 'withheld'
	)
		return fallback('coverage-unavailable', query.requiredMoments);
	const missing = query.requiredMoments.filter(
		(moment) => !store.availableMoments.includes(moment),
	);
	if (missing.length) return fallback('missing-functional', missing);
	if (
		query.family === 'charlie-sheen-layered' &&
		(!store.jointSheenQualified || !store.availableMoments.includes('charlie-joint-events'))
	)
		return fallback('joint-kernel-required', ['charlie-joint-events']);
	if (
		query.family === 'coupled-dielectric-diffuse' &&
		!store.availableMoments.includes('coupled-dielectric-incident-factor')
	)
		return fallback('missing-functional', ['coupled-dielectric-incident-factor']);
	if (store.events === null || query.requiredMoments.includes('replay'))
		return fallback('replay-required', query.requiredMoments);
	const valueKind = localU.status === 'provisional' ? 'provisional' : 'physical-measurement';
	if (store.support.coverage === 'sampled-zero')
		return { status: 'sampled-zero', zeroKind: 'sampled-zero', valueKind };
	const filtered = store.events.filter(
		(event) =>
			event.eventFamily === query.family &&
			(query.sourceFilter === null || query.sourceFilter.includes(event.sourceId)),
	);
	return { status: 'evaluate', events: filtered, valueKind };
}

function validateUOutput(output: unknown, query: UReceiverQuery): ValidationIssue[] {
	const issues = validateResponseOutputPolicy(output, '$');
	if (issues.length) return issues;
	validateNonnegativeResponseScalars(output, '$', issues, {
		code: 'negative-u-output',
		message: 'U radiance output must be finite and nonnegative.',
	});
	const value = output as UResponseOutput;
	if (value.kind === 'rgb') {
		if (query.spectral.kind !== 'rgb')
			issues.push(
				issue('$.kind', 'u-output-spectral-mismatch', 'RGB output requires an RGB query.'),
			);
	} else if (value.kind === 'monochromatic') {
		if (
			query.spectral.kind !== 'monochromatic' ||
			value.wavelengthNm !== query.spectral.wavelengthNm
		)
			issues.push(
				issue(
					'$.wavelengthNm',
					'u-output-spectral-mismatch',
					'Monochromatic output must match the query wavelength.',
				),
			);
	} else if (value.kind === 'coupled-spectral') {
		if (query.spectral.kind !== 'coupled-spectral')
			issues.push(
				issue(
					'$.kind',
					'u-output-spectral-mismatch',
					'Coupled spectral output requires a coupled spectral query.',
				),
			);
		let previous = Number.NEGATIVE_INFINITY;
		value.nodes.forEach((node, index) => {
			if (node.wavelengthNm < 380 || node.wavelengthNm > 780)
				issues.push(
					issue(
						`$.nodes[${index}].wavelengthNm`,
						'u-output-wavelength-range',
						'Spectral node is outside 380–780 nm.',
					),
				);
			if (!(node.wavelengthNm > previous))
				issues.push(
					issue(
						`$.nodes[${index}].wavelengthNm`,
						'u-output-node-order',
						'Spectral nodes must be strictly increasing.',
					),
				);
			previous = node.wavelengthNm;
		});
	}
	return issues;
}

function fallbackKernel(query: UReceiverQuery): UReceiverResult {
	return {
		status: 'explicit-fallback',
		reason: 'kernel-unavailable',
		missingFunctional: query.requiredMoments,
		traverse: 'full-explicit-suffix',
	};
}

export function evaluateUReceiver(
	storeInput: UReceiverStore,
	queryInput: UReceiverQuery,
	kernel: UResponseKernel,
): UReceiverResult {
	const support = uReceiverSupport(storeInput, queryInput);
	if (support.status === 'withheld')
		return { status: 'withheld', reason: support.reason, issues: support.issues };
	if (support.status === 'explicit-fallback') return { ...support };
	const addressKey = surfaceAddressKey(queryInput.address);
	const envelope = {
		addressKey,
		leafId: storeInput.leafId,
		coverage: storeInput.coverage,
		replayManifestKey: storeInput.replayManifestKey,
	};
	if (support.status === 'sampled-zero')
		return {
			status: 'sampled-zero',
			zeroKind: 'sampled-zero',
			valueKind: support.valueKind,
			contributions: [],
			...envelope,
		};
	const sourceIds = [...new Set(support.events.map((event) => event.sourceId))];
	const contributions: UReceiverContribution[] = [];
	for (const sourceId of sourceIds) {
		const events = support.events.filter((event) => event.sourceId === sourceId);
		let output: UResponseOutput | null;
		try {
			output = kernel(sourceId, events, queryInput);
		} catch {
			return fallbackKernel(queryInput);
		}
		if (output === null) return fallbackKernel(queryInput);
		const issues = validateUOutput(output, queryInput);
		if (issues.length) return { status: 'withheld', reason: 'invalid-u-output', issues };
		contributions.push({
			sourceId,
			output,
			tag: { owner: 'g4-u', family: queryInput.family, sourceId, valueKind: support.valueKind },
		});
	}
	return { status: 'radiance', valueKind: support.valueKind, contributions, ...envelope };
}

/** Convenience for diagnostics only; production output remains structured per source. */
export function describeUOutput(output: UResponseOutput): string {
	if (output.kind === 'rgb') return output.value.join(', ');
	if (output.kind === 'monochromatic') return `${output.value} @ ${output.wavelengthNm} nm`;
	return output.nodes.map((node) => `${node.value} @ ${node.wavelengthNm} nm`).join(', ');
}
