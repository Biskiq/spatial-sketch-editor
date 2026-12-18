/**
 * G4 Stage 3b · explicit U receiver public entry points.
 */
import { isRegisteredUReceiverStore } from './u-receiver-validation';
import type { DiffuseResponseFamily } from './response-types';
import type { UReceiverStore } from './u-receiver-types';

export { queryUReceiver } from './u-receiver-eval';
export {
	createUReceiverQuery,
	createUReceiverStore,
	isRegisteredUReceiverStore,
	readUReceiverQuery,
	readUReceiverStore,
	validateUReceiverIdentity,
	validateUReceiverQuery,
	validateUReceiverStore,
} from './u-receiver-validation';
export {
	supportMatchesPoint,
	validateUSupport,
	validateUSupportPolygon,
	validateUReceiverPoint,
} from './u-receiver-geometry';
export {
	uReceiverEventIsPositive,
	validateUReceiverCoverageAgreement,
	validateUReceiverEvent,
} from './u-receiver-event-validation';
export {
	U_RECEIVER_QUERY_CONTRACT,
	U_RECEIVER_STORE_CONTRACT,
	type UReceiverContributionTag,
	type UReceiverCoverageState,
	type UReceiverIdentity,
	type UReceiverIncidentEvent,
	type UReceiverPoint,
	type UReceiverQuery,
	type UReceiverQueryContribution,
	type UReceiverQueryFailure,
	type UReceiverQueryResult,
	type UReceiverQuerySuccess,
	type UReceiverSide,
	type UReceiverStore,
	type UReceiverStoreEntry,
	type UReceiverStoreIdentity,
	type UReceiverSupport,
} from './u-receiver-types';

/** Exact source ids with incident events for one leaf and family, in first-seen order. */
export function listUReceiverSources(
	store: UReceiverStore,
	leafId: string,
	family?: DiffuseResponseFamily,
): readonly string[] {
	if (!isRegisteredUReceiverStore(store)) return [];
	const entry = store.entries.find((candidate) => candidate.leafId === leafId);
	if (!entry) return [];
	const seen = new Set<string>();
	for (const event of entry.events) {
		if (family !== undefined && event.family !== family) continue;
		seen.add(event.sourceId);
	}
	return [...seen];
}

/** Entry lookup by leaf id for an admitted store; `null` when absent. */
export function uReceiverEntryForLeaf(
	store: UReceiverStore,
	leafId: string,
): UReceiverStore['entries'][number] | null {
	if (!isRegisteredUReceiverStore(store)) return null;
	return store.entries.find((candidate) => candidate.leafId === leafId) ?? null;
}
