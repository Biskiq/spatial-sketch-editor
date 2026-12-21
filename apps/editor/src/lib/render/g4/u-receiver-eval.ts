/**
 * G4 Stage 3b · explicit U query evaluation.
 *
 * Family and source evidence checks precede any store-wide `sampled-zero`
 * outcome. Each requested source gets its own exact Stage 4a kernel call and
 * its own contribution record; the store never emits an inseparable
 * multi-source aggregate. Missing evidence, empty event lists and unsampled
 * sources fail closed as `evidence-unavailable`.
 */
import { freezeContract } from './contract';
import { evaluateExactResponse, responseDescriptorKey } from './response-eval';
import {
	findUReceiverStoreEntry,
	isRegisteredUReceiverStore,
	readUReceiverQuery,
	validateUReceiverIdentityMatch,
} from './u-receiver-validation';
import { supportMatchesPoint } from './u-receiver-geometry';
import type {
	UReceiverContributionTag,
	UReceiverIncidentEvent,
	UReceiverQuery,
	UReceiverQueryContribution,
	UReceiverQueryFailure,
	UReceiverQueryResult,
} from './u-receiver-types';

function fail(
	status: UReceiverQueryFailure['status'],
	reason: string,
	message: string,
): UReceiverQueryFailure {
	return freezeContract({ ok: false as const, status, reason, message });
}

function messageOf(issues: readonly { path: string; code: string; message: string }[]): string {
	return issues.map((entry) => `${entry.path} ${entry.code}`).join('; ');
}

function exactEventsFor(
	events: readonly UReceiverIncidentEvent[],
	sourceId: string,
	family: string,
	side: string,
): readonly UReceiverIncidentEvent[] {
	return events.filter(
		(event) => event.sourceId === sourceId && event.family === family && event.side === side,
	);
}

export function queryUReceiver(store: unknown, queryInput: unknown): UReceiverQueryResult {
	if (!isRegisteredUReceiverStore(store))
		return fail(
			'invalid',
			'unregistered-u-store',
			'U receiver store must be admitted by createUReceiverStore.',
		);
	const checkedQuery = readUReceiverQuery(queryInput);
	if (!checkedQuery.ok) return fail('invalid', 'invalid-u-query', messageOf(checkedQuery.issues));
	const query = checkedQuery.value as UReceiverQuery;
	const entry = findUReceiverStoreEntry(store, query.expected.leafId);
	if (!entry)
		return fail(
			'unavailable',
			'leaf-missing',
			`No U receiver entry covers leaf ${query.expected.leafId}.`,
		);
	const identityMismatch = validateUReceiverIdentityMatch(
		store.identity,
		query.expected,
		entry.leafId,
	);
	if (identityMismatch)
		return fail(
			'withheld',
			identityMismatch,
			`U receiver identity does not match (${identityMismatch}).`,
		);
	if (entry.coverage === 'unavailable')
		return fail(
			'withheld',
			'coverage-unavailable',
			'U receiver coverage is unavailable and fails closed.',
		);
	if (query.point.side !== entry.side || !supportMatchesPoint(entry.support, query.point))
		return fail(
			'withheld',
			'support-mismatch',
			'Query point does not lie inside the covered support polygon in the matching chart.',
		);
	if (
		entry.response.family !== query.family ||
		!entry.response.incidentEligible ||
		entry.response.class !== 'U'
	)
		return fail(
			'unavailable',
			'evidence-unavailable',
			'No exact incident evidence exists for the declared response family.',
		);

	const descriptorKey = responseDescriptorKey(entry.response);
	const sourceEvents: { sourceId: string; events: readonly UReceiverIncidentEvent[] }[] = [];
	for (const sourceId of query.sourceIds) {
		const events = exactEventsFor(entry.events, sourceId, query.family, query.point.side);
		if (events.length === 0)
			return fail(
				'unavailable',
				'evidence-unavailable',
				`No exact incident events exist for requested source ${sourceId}.`,
			);
		sourceEvents.push({ sourceId, events });
	}

	const contributions: UReceiverQueryContribution[] = [];
	let totalRgb: [number, number, number] = [0, 0, 0];
	let totalPower = 0;
	for (const source of sourceEvents) {
		const responseEvents = source.events.map((event) => {
			if (event.kind === 'rgb') {
				return {
					kind: 'rgb' as const,
					direction: [event.direction[0], event.direction[1], event.direction[2]] as const,
					linearRgb: [event.linearRgb[0], event.linearRgb[1], event.linearRgb[2]] as const,
					power: event.power,
					eventId: event.eventId,
				};
			}
			return {
				kind: 'spectral' as const,
				direction: [event.direction[0], event.direction[1], event.direction[2]] as const,
				wavelengthNm: event.wavelengthNm,
				measure: event.measure,
				power: event.power,
				eventId: event.eventId,
			};
		});
		let result: ReturnType<typeof evaluateExactResponse>;
		try {
			result = evaluateExactResponse(entry.response, responseEvents, query.outgoingDirection);
		} catch (error) {
			return fail(
				'withheld',
				'exact-response-failed',
				error instanceof Error ? error.message : 'Exact response evaluation failed.',
			);
		}
		if (!result.rgb.every(Number.isFinite) || !Number.isFinite(result.incidentPower))
			return fail(
				'withheld',
				'non-finite-u-response',
				'Exact response produced a non-finite result.',
			);
		const sampledZero =
			result.rgb[0] === 0 &&
			result.rgb[1] === 0 &&
			result.rgb[2] === 0 &&
			result.incidentPower === 0;
		const tag: UReceiverContributionTag = freezeContract({
			kind: 'u-receiver-contribution' as const,
			leafId: entry.leafId,
			sourceId: source.sourceId,
			family: entry.response.family,
			responseClass: entry.response.class,
			query: entry.response.query,
			descriptorKey,
			side: entry.side,
			coverage: entry.coverage,
			eventIds: source.events.map((event) => event.eventId),
			sampledZero,
		});
		const contribution: UReceiverQueryContribution = freezeContract({
			sourceId: source.sourceId,
			rgb: [result.rgb[0], result.rgb[1], result.rgb[2]] as [number, number, number],
			incidentPower: result.incidentPower,
			tag,
		});
		contributions.push(contribution);
		totalRgb = [
			totalRgb[0] + result.rgb[0],
			totalRgb[1] + result.rgb[1],
			totalRgb[2] + result.rgb[2],
		];
		totalPower += result.incidentPower;
	}
	if (!totalRgb.every(Number.isFinite) || !Number.isFinite(totalPower))
		return fail('withheld', 'non-finite-u-response', 'Summed U response is non-finite.');
	const sampledZero = contributions.every((entry) => entry.tag.sampledZero);
	const signed = contributions.some((entry) => entry.rgb.some((value) => value < 0));
	const baseLabels = sampledZero ? ['sampled-zero', 'exact-u-events'] : ['exact-u-events'];
	return freezeContract({
		ok: true as const,
		status: sampledZero ? ('sampled-zero' as const) : ('measured' as const),
		sampledZero,
		rgb: totalRgb,
		incidentPower: totalPower,
		contributions,
		leafId: entry.leafId,
		point: query.point,
		family: entry.response.family,
		coverage: entry.coverage,
		labels: signed ? [...baseLabels, 'signed-negative-lobe-preserved'] : baseLabels,
	});
}
