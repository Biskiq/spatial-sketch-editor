/**
 * G4 Stage 3b · explicit U store and query contract validation.
 */
import {
	assertValid,
	freezeContract,
	issue,
	isNonEmptyString,
	isPlainObject,
	isUnitVec3,
	type ValidationIssue,
	type ValidationResult,
	resultOf,
} from './contract';
import { validateResponseDescriptor } from './response';
import {
	isKnownUReceiverFamily,
	validateUReceiverCoverageAgreement,
	validateUReceiverEvent,
	validateUReceiverEventSide,
	validateUReceiverSide,
} from './u-receiver-event-validation';
import { validateUSupport, validateUReceiverPoint } from './u-receiver-geometry';
import { isHere } from './packed-views';
import { keepCheckedRows, validateUReceiverTable, type UReceiverTable } from './u-receiver-table';
import {
	U_RECEIVER_QUERY_CONTRACT,
	U_RECEIVER_STORE_CONTRACT,
	type UReceiverIdentity,
	type UReceiverIncidentEvent,
	type UReceiverQuery,
	type UReceiverStore,
	type UReceiverStoreIdentity,
} from './u-receiver-types';

const IDENTITY_FIELDS = [
	'snapshotKey',
	'partitionGeneration',
	'fieldGeneration',
	'responseGeneration',
	'materialGeneration',
	'frameGeneration',
] as const;

const REGISTERED_STORES = new WeakSet<object>();
// O(1) leaf lookup for admitted U stores. Eye-path diffuse vertices query the
// same leaf many times per trace; scanning all store entries per lookup made
// G3-with-G4 eye transport scale with the full receiver mesh.
const STORE_ENTRY_INDEX = new WeakMap<
	object,
	ReadonlyMap<string, UReceiverStore['entries'][number]>
>();

export function validateUReceiverIdentity(
	value: unknown,
	path = '$',
	requireLeaf = false,
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-u-identity', 'A U receiver identity is required.'));
		return issues;
	}
	for (const field of IDENTITY_FIELDS) {
		if (!isNonEmptyString(value[field]))
			issues.push(issue(`${path}.${field}`, `invalid-${field}`, `${field} must be nonempty.`));
	}
	if (requireLeaf) {
		if (!isNonEmptyString(value.leafId))
			issues.push(issue(`${path}.leafId`, 'invalid-leaf-id', 'Leaf id must be nonempty.'));
	} else if (value.leafId !== undefined) {
		issues.push(
			issue(`${path}.leafId`, 'unexpected-leaf-id', 'Store identity carries no leaf id.'),
		);
	}
	return issues;
}

/** One response descriptor an explicit U leaf may answer with. */
function validateUResponse(
	response: unknown,
	side: unknown,
	identity: Partial<UReceiverStoreIdentity>,
	path: string,
): ValidationIssue[] {
	const issues = validateResponseDescriptor(response, path);
	if (issues.length > 0 || !isPlainObject(response)) return issues;
	const add = (at: string, code: string, message: string) =>
		issues.push(issue(`${path}${at}`, code, message));
	if (response.class !== 'U')
		add('.class', 'response-not-u', 'Explicit U store requires a U-class response descriptor.');
	if (response.incidentEligible !== true)
		add(
			'.incidentEligible',
			'response-withheld',
			'Explicit U store requires incident-eligible response terms.',
		);
	const terms = Array.isArray(response.terms) ? response.terms : [];
	terms.forEach((term, index) => {
		if (isPlainObject(term) && (term.incidentEligible !== true || term.propagation === 'withheld'))
			add(
				`.terms[${index}]`,
				'response-term-withheld',
				'Explicit U store cannot resolve a withheld response term.',
			);
	});
	if (response.side !== side)
		add('.side', 'response-side-mismatch', 'Response descriptor side must match its support side.');
	if (response.materialGeneration !== identity.materialGeneration)
		add(
			'.materialGeneration',
			'response-material-generation-mismatch',
			'Response material generation must match the store identity.',
		);
	if (isPlainObject(response.frame) && response.frame.frameGeneration !== identity.frameGeneration)
		add(
			'.frame.frameGeneration',
			'response-frame-generation-mismatch',
			'Response frame generation must match the store identity.',
		);
	return issues;
}

export function validateUReceiverStore(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-u-store', 'A U receiver store is required.'));
		return issues;
	}
	if (value.contract !== U_RECEIVER_STORE_CONTRACT)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-store-contract', 'Unsupported U store contract.'),
		);
	issues.push(...validateUReceiverIdentity(value.identity, `${path}.identity`));
	const identity = isPlainObject(value.identity)
		? (value.identity as Partial<UReceiverStoreIdentity>)
		: {};
	if (!Array.isArray(value.entries)) {
		issues.push(issue(`${path}.entries`, 'missing-store-entries', 'Store entries are required.'));
		return issues;
	}
	if (value.table !== undefined) {
		issues.push(...validateUReceiverTable(value.table, `${path}.table`));
		const table = value.table as Partial<UReceiverTable>;
		if (Array.isArray(table.responses))
			table.responses.forEach((response, index) => {
				issues.push(
					...validateUResponse(
						response,
						response?.side,
						identity,
						`${path}.table.responses[${index}]`,
					),
				);
			});
	}
	if (value.entries.length === 0 && value.table === undefined)
		issues.push(
			issue(`${path}.entries`, 'missing-store-entries', 'A U store needs at least one entry.'),
		);
	const leafIds = new Set<string>();
	const eventIds = new Set<string>();
	value.entries.forEach((entry, index) => {
		const entryPath = `${path}.entries[${index}]`;
		if (!isPlainObject(entry)) {
			issues.push(issue(entryPath, 'invalid-u-entry', 'Entry must be an object.'));
			return;
		}
		if (!isNonEmptyString(entry.leafId))
			issues.push(
				issue(`${entryPath}.leafId`, 'invalid-leaf-id', 'Entry leaf id must be nonempty.'),
			);
		else if (leafIds.has(entry.leafId))
			issues.push(
				issue(`${entryPath}.leafId`, 'duplicate-leaf-id', 'Entry leaf ids must be unique.'),
			);
		else leafIds.add(entry.leafId);
		issues.push(...validateUReceiverSide(entry.side, `${entryPath}.side`));
		issues.push(...validateUSupport(entry.support, `${entryPath}.support`));
		if (
			isPlainObject(entry.support) &&
			entry.support.kind === 'triangle-barycentric' &&
			entry.side !== undefined &&
			entry.support.side !== entry.side
		)
			issues.push(
				issue(
					`${entryPath}.support.side`,
					'support-side-mismatch',
					'Barycentric support side must match its entry side.',
				),
			);
		const responseIssues = validateUResponse(
			entry.response,
			entry.side,
			identity,
			`${entryPath}.response`,
		);
		issues.push(...responseIssues);
		const response = isPlainObject(entry.response) ? entry.response : null;
		const events = Array.isArray(entry.events)
			? entry.events
			: (issues.push(
					issue(`${entryPath}.events`, 'missing-u-events', 'Entry events must be an array.'),
				),
				[]);
		const typedEvents: UReceiverIncidentEvent[] = [];
		let eventsValid = true;
		events.forEach((event, eventIndex) => {
			const eventPath = `${entryPath}.events[${eventIndex}]`;
			const eventIssues = validateUReceiverEvent(
				event,
				eventPath,
				response && responseIssues.length === 0
					? (entry.response as Parameters<typeof validateUReceiverEvent>[2])
					: undefined,
			);
			if (eventIssues.length > 0) eventsValid = false;
			issues.push(...eventIssues);
			if (isPlainObject(event) && isNonEmptyString(event.eventId)) {
				if (eventIds.has(event.eventId))
					issues.push(
						issue(
							`${eventPath}.eventId`,
							'duplicate-event-id',
							'Event ids must be unique across the U store.',
						),
					);
				else eventIds.add(event.eventId);
			}
			if (eventsValid) {
				const typed = event as Parameters<typeof validateUReceiverEventSide>[0];
				issues.push(
					...validateUReceiverEventSide(typed, entry.side as 'front' | 'back', eventPath),
				);
				typedEvents.push(typed);
			}
		});
		if (eventsValid) {
			issues.push(
				...validateUReceiverCoverageAgreement(entry.coverage, typedEvents, `${entryPath}.coverage`),
			);
		}
	});
	return issues;
}

export function readUReceiverStore(value: unknown, path = '$'): ValidationResult<UReceiverStore> {
	return resultOf<UReceiverStore>(validateUReceiverStore(value, path), value);
}

export function createUReceiverStore(input: UReceiverStore): UReceiverStore {
	if (isRegisteredUReceiverStore(input)) return input;
	const { table, ...plain } = assertValid('UReceiverStore', readUReceiverStore(input));
	// Typed rows cannot be frozen; their owner hands them over and never writes them again.
	const frozen: UReceiverStore = table
		? Object.freeze({
				...freezeContract(plain),
				table: isHere(table) ? Object.freeze({ ...table }) : table,
			})
		: freezeContract(plain);
	if (table) keepCheckedRows(table);
	REGISTERED_STORES.add(frozen);
	const index = new Map<string, UReceiverStore['entries'][number]>();
	for (const entry of frozen.entries) index.set(entry.leafId, entry);
	STORE_ENTRY_INDEX.set(frozen, index);
	return frozen;
}

export function isRegisteredUReceiverStore(value: unknown): value is UReceiverStore {
	return typeof value === 'object' && value !== null && REGISTERED_STORES.has(value as object);
}

/** O(1) admitted-store entry lookup by leaf id; `null` when absent. */
export function findUReceiverStoreEntry(
	store: UReceiverStore,
	leafId: string,
): UReceiverStore['entries'][number] | null {
	if (!isRegisteredUReceiverStore(store)) return null;
	let index = STORE_ENTRY_INDEX.get(store);
	if (!index) {
		const built = new Map<string, UReceiverStore['entries'][number]>();
		for (const entry of store.entries) built.set(entry.leafId, entry);
		index = built;
		STORE_ENTRY_INDEX.set(store, index);
	}
	return index.get(leafId) ?? null;
}

export function validateUReceiverQuery(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		issues.push(issue(path, 'missing-u-query', 'A U receiver query is required.'));
		return issues;
	}
	if (value.contract !== U_RECEIVER_QUERY_CONTRACT)
		issues.push(
			issue(`${path}.contract`, 'unsupported-u-query-contract', 'Unsupported U query contract.'),
		);
	issues.push(...validateUReceiverPoint(value.point, `${path}.point`));
	issues.push(...validateUReceiverIdentity(value.expected, `${path}.expected`, true));
	if (
		isPlainObject(value.point) &&
		isPlainObject(value.expected) &&
		isNonEmptyString(value.point.leafId) &&
		isNonEmptyString(value.expected.leafId) &&
		value.point.leafId !== value.expected.leafId
	)
		issues.push(
			issue(
				`${path}.expected.leafId`,
				'leaf-mismatch',
				'Expected leaf id must match the query point leaf id.',
			),
		);
	if (!isKnownUReceiverFamily(value.family))
		issues.push(
			issue(`${path}.family`, 'unknown-response-family', 'Unknown declared response family.'),
		);
	if (!Array.isArray(value.sourceIds)) {
		issues.push(
			issue(`${path}.sourceIds`, 'invalid-source-filter', 'Source filter must be an array.'),
		);
	} else if (value.sourceIds.length === 0) {
		issues.push(
			issue(`${path}.sourceIds`, 'empty-source-filter', 'Source filter must not be empty.'),
		);
	} else {
		const seen = new Set<string>();
		value.sourceIds.forEach((sourceId, index) => {
			if (!isNonEmptyString(sourceId))
				issues.push(
					issue(`${path}.sourceIds[${index}]`, 'invalid-source-id', 'Source ids must be nonempty.'),
				);
			else if (seen.has(sourceId))
				issues.push(
					issue(
						`${path}.sourceIds[${index}]`,
						'duplicate-source-id',
						'Source filter ids must be unique.',
					),
				);
			else seen.add(sourceId);
		});
	}
	if (!isUnitVec3(value.outgoingDirection)) {
		issues.push(
			issue(
				`${path}.outgoingDirection`,
				'invalid-direction',
				'Outgoing direction must be a finite unit vector.',
			),
		);
	} else if (value.outgoingDirection[2] <= 0) {
		issues.push(
			issue(
				`${path}.outgoingDirection`,
				'below-horizon-direction',
				'Outgoing direction must lie above the local horizon.',
			),
		);
	}
	return issues;
}

export function readUReceiverQuery(value: unknown, path = '$'): ValidationResult<UReceiverQuery> {
	return resultOf<UReceiverQuery>(validateUReceiverQuery(value, path), value);
}

export function createUReceiverQuery(input: UReceiverQuery): UReceiverQuery {
	const checked = assertValid('UReceiverQuery', readUReceiverQuery(input));
	return freezeContract(checked);
}

export function validateUReceiverIdentityMatch(
	identity: UReceiverStoreIdentity,
	expected: UReceiverIdentity,
	entryLeafId: string,
): string | null {
	if (identity.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (identity.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (identity.fieldGeneration !== expected.fieldGeneration) return 'field-generation-mismatch';
	if (identity.responseGeneration !== expected.responseGeneration)
		return 'response-generation-mismatch';
	if (identity.materialGeneration !== expected.materialGeneration)
		return 'material-generation-mismatch';
	if (identity.frameGeneration !== expected.frameGeneration) return 'frame-generation-mismatch';
	if (entryLeafId !== expected.leafId) return 'leaf-mismatch';
	return null;
}
