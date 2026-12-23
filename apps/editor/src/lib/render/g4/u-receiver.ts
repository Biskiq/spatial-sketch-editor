/**
 * G4 Stage 3b · explicit U receiver public entry points.
 */
import {
	createUReceiverStore,
	findUReceiverStoreEntry,
	isRegisteredUReceiverStore,
} from './u-receiver-validation';
import { findUReceiverTableLeaf, relightUReceiverTable } from './u-receiver-table';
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

/** The same traced light under gains relative to `store`, as a store of its own generation. */
export function relightUReceiverStore(
	store: UReceiverStore,
	gains: Readonly<Record<string, number>>,
): UReceiverStore {
	if (!store.table || store.table.sourceIds.every((id) => gains[id] === 1)) return store;
	const table = relightUReceiverTable(store.table, gains);
	return createUReceiverStore({
		...store,
		identity: {
			...store.identity,
			fieldGeneration: `${store.identity.fieldGeneration}*${table.gains.join(',')}`,
		},
		table,
	});
}

/** Exact source ids with incident events for one leaf and family, in first-seen order. */
export function listUReceiverSources(
	store: UReceiverStore,
	leafId: string,
	family?: DiffuseResponseFamily,
): readonly string[] {
	if (!isRegisteredUReceiverStore(store)) return [];
	const entry = findUReceiverStoreEntry(store, leafId);
	if (!entry) {
		const leaf = store.table ? findUReceiverTableLeaf(store.table, leafId) : null;
		return leaf && (family === undefined || leaf.family === family) ? store.table!.sourceIds : [];
	}
	const seen = new Set<string>();
	for (const event of entry.events) {
		if (family !== undefined && event.family !== family) continue;
		seen.add(event.sourceId);
	}
	return [...seen];
}

/** Explicit-event entry of a leaf in an admitted store; `null` when absent. */
export function uReceiverEntryForLeaf(
	store: UReceiverStore,
	leafId: string,
): UReceiverStore['entries'][number] | null {
	if (!isRegisteredUReceiverStore(store)) return null;
	return findUReceiverStoreEntry(store, leafId);
}
