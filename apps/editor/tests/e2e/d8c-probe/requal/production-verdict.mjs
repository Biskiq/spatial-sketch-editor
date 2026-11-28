/**
 * D8c.2 production verdict — pure assessment, no IO.
 *
 * The Stage Q plan is fixed: two production fixtures, both Worlds, both
 * backends, four views, the admitted ±1 stop, On and Off. This module hard-codes
 * that expected matrix and refuses to pass unless every capture, every
 * reference comparison and both generated audits are present and finite.
 *
 * A missing field is not a zero. The previous summary defaulted absent
 * measurements and audits to zero, so an empty Stage Q directory could pass
 * every criterion vacuously. Here every verdict-bearing value must be present:
 * - a surface measurement is either a finite number or `null` (region not in
 *   this view); both sides of a comparison must agree on presence;
 * - the mount and emitter audits are generated from the realised scene, so
 *   absent audits are a failed gate, not an assumed-zero error;
 * - a non-finite number is a failed gate even when it would sort below a limit.
 *
 * The pixel-difference fraction remains informational. It is recorded for
 * inspection but is not a pass line; see the probe report for its decomposition.
 */

/**
 * @typedef {{
 *   id: string,
 *   key?: string,
 *   backend: string,
 *   status?: string,
 *   stable?: boolean,
 *   params?: Record<string, any>,
 *   mountAudit?: any,
 *   emitterAudit?: any,
 *   white?: any,
 *   delta?: any,
 *   fixture?: any,
 *   fixtureOff?: any
 * }} Row
 */
/**
 * @typedef {{
 *   id: string,
 *   reference: string,
 *   backend: string,
 *   world: string,
 *   view: string,
 *   state: string,
 *   stop: string,
 *   white: any,
 *   delta: any,
 *   fixture: any,
 *   offFixture: any,
 *   pixels: { fraction: number, maxDelta: number } | null,
 *   mount: { datumMinusSurface: number | null, contactDepth: number | null },
 *   emitter: { error: number | null, bodyLocal: any, expectedLocal: any },
 *   complete: boolean
 * }} Pair
 */
/**
 * @typedef {(input: { id: string, refId: string, backend: string, referenceTag: string }) => { fraction: number, maxDelta: number }} PixelDiff
 */

/** @type {readonly string[]} */
export const SURFACES = ['wall', 'ceiling', 'receiver', 'floor'];

export const CRITERIA = Object.freeze({
	whiteShareDelta: 0.001,
	receiverDeltaL: 0.01,
	fixtureLDelta: 0.01,
	mountDatum: 0.000001,
	contactDepth: 0.001,
	emitterError: 0.001
});

/** The fixed Stage Q matrix. Stops are the ID spelling, not floats. */
export const EXPECTED_GROUPS = Object.freeze([
	Object.freeze({
		tag: 'hanging-production',
		candidate: 'hanging-production',
		referenceTag: 'C-hanging-base',
		referenceCandidate: 'hanging-industrial',
		referenceVariant: 'stripped',
		worlds: Object.freeze(['salon', 'gallery']),
		views: Object.freeze(['close', 'room', 'range', 'under']),
		stops: Object.freeze(['0.5', '1', '2']),
		backends: Object.freeze(['webgpu', 'webgl2'])
	}),
	Object.freeze({
		tag: 'lantern-production',
		candidate: 'lantern-production',
		referenceTag: 'P-graph',
		referenceCandidate: 'lantern',
		referenceVariant: 'graph',
		worlds: Object.freeze(['salon', 'gallery']),
		views: Object.freeze(['close', 'room', 'range', 'under']),
		stops: Object.freeze(['0.25', '0.5', '1']),
		backends: Object.freeze(['webgpu', 'webgl2'])
	})
]);

const expectedCaptureKeys = [];
const expectedPairKeys = [];
for (const group of EXPECTED_GROUPS) {
	for (const world of group.worlds) {
		for (const view of group.views) {
			for (const backend of group.backends) {
				expectedCaptureKeys.push(`Q-${group.tag}-off-${world}-${view}@${backend}`);
				for (const stop of group.stops) {
					const pairKey = `Q-${group.tag}-x${stop}-${world}-${view}@${backend}`;
					expectedCaptureKeys.push(pairKey);
					expectedPairKeys.push(pairKey);
				}
			}
		}
	}
}

export const EXPECTED_CAPTURES = expectedCaptureKeys.length;
export const EXPECTED_PAIRS = expectedPairKeys.length;
const EXPECTED_CAPTURE_SET = new Set(expectedCaptureKeys);
const EXPECTED_PAIR_SET = new Set(expectedPairKeys);

/** @param {string} id @param {string} backend */
const keyOf = (id, backend) => `${id}@${backend}`;
/** @param {unknown} value @returns {value is number} */
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
/** @param {unknown} value @returns {boolean} */
const isAbsentOrFinite = (value) => value === null || isFiniteNumber(value);
/** @param {unknown} value @param {string} key @returns {boolean} */
const hasOwn = (value, key) =>
	value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);
/** @param {number[]} values @returns {number | null} */
const maxOrNull = (values) => (values.length === 0 ? null : Math.max(...values));
/** @param {Array<number | null | undefined>} values @returns {number | null} */
const finiteMax = (values) => maxOrNull(values.filter(isFiniteNumber));
/** @param {unknown} value @returns {number | null} */
const absOrNull = (value) => (isFiniteNumber(value) ? Math.abs(value) : null);
/** @param {number | null} value @returns {number | null} */
const round6 = (value) => (value === null ? null : +value.toFixed(6));

/**
 * @param {Row[]} rows
 * @param {string} label
 * @param {string[]} duplicates
 * @param {string[]} reasons
 * @returns {Map<string, Row>}
 */
function indexRows(rows, label, duplicates, reasons) {
	const byKey = new Map();
	for (const row of rows) {
		if (row === null || typeof row !== 'object' || typeof row.id !== 'string') {
			reasons.push(`${label} has a row without an id`);
			continue;
		}
		const key = typeof row.key === 'string' ? row.key : keyOf(row.id, row.backend);
		if (byKey.has(key)) {
			duplicates.push(key);
			reasons.push(`duplicate ${label} row ${key}`);
			continue;
		}
		byKey.set(key, row);
	}
	return byKey;
}

/**
 * @param {Row | undefined} record
 * @param {Record<string, any>} expected
 * @param {string} label
 * @param {string} key
 * @param {string[]} reasons
 */
function checkParams(record, expected, label, key, reasons) {
	const params = record?.params;
	if (params === null || typeof params !== 'object') {
		reasons.push(`${label} ${key} has no scenario parameters`);
		return;
	}
	for (const field of ['candidate', 'world', 'view', 'state']) {
		if (params[field] !== expected[field]) {
			reasons.push(
				`${label} ${key} has ${field} ${JSON.stringify(params[field])}, expected ${JSON.stringify(expected[field])}`
			);
		}
	}
	if (expected.variant !== undefined && params.variant !== expected.variant) {
		reasons.push(
			`${label} ${key} has variant ${JSON.stringify(params.variant)}, expected ${JSON.stringify(expected.variant)}`
		);
	}
}

/**
 * @param {Row} record
 * @param {Row} reference
 * @param {string} surface
 * @param {'white' | 'delta'} kind
 * @param {string} key
 * @param {string[]} reasons
 * @param {string[]} nonFinite
 * @returns {{ value: number | null, reference: number | null, delta: number | null, present: boolean }}
 */
function surfaceMeasurement(record, reference, surface, kind, key, reasons, nonFinite) {
	const own = record?.[kind];
	const ref = reference?.[kind];
	if (!hasOwn(own, surface)) {
		reasons.push(`missing measurement ${key}.${kind}.${surface}`);
		return { value: null, reference: null, delta: null, present: false };
	}
	if (!hasOwn(ref, surface)) {
		reasons.push(`missing reference measurement ${key}.${kind}.${surface}`);
		return { value: null, reference: null, delta: null, present: false };
	}
	const value = own[surface];
	const referenceValue = ref[surface];
	if (!isAbsentOrFinite(value)) {
		nonFinite.push(`${key}.${kind}.${surface}`);
		reasons.push(`non-finite measurement ${key}.${kind}.${surface}`);
		return { value: null, reference: null, delta: null, present: false };
	}
	if (!isAbsentOrFinite(referenceValue)) {
		nonFinite.push(`${key}.${kind}.${surface}`);
		reasons.push(`non-finite reference measurement ${key}.${kind}.${surface}`);
		return { value: null, reference: null, delta: null, present: false };
	}
	if ((value === null) !== (referenceValue === null)) {
		reasons.push(`surface presence differs at ${key}.${kind}.${surface}`);
		return { value, reference: referenceValue, delta: null, present: false };
	}
	return {
		value,
		reference: referenceValue,
		delta: value === null ? null : Math.abs(value - referenceValue),
		present: true
	};
}

/**
 * @param {any} audit
 * @param {string} field
 * @param {string} label
 * @param {string} key
 * @param {string[]} reasons
 * @param {string[]} missingAudits
 * @param {string[]} nonFinite
 * @returns {number | null}
 */
function auditValue(audit, field, label, key, reasons, missingAudits, nonFinite) {
	if (audit === null || typeof audit !== 'object') {
		missingAudits.push(`${key}.${label}.${field}`);
		reasons.push(`missing audit ${key}.${label}`);
		return null;
	}
	if (!hasOwn(audit, field)) {
		missingAudits.push(`${key}.${label}.${field}`);
		reasons.push(`missing audit value ${key}.${label}.${field}`);
		return null;
	}
	if (!isFiniteNumber(audit[field])) {
		nonFinite.push(`${key}.${label}.${field}`);
		reasons.push(`non-finite audit value ${key}.${label}.${field}`);
		return null;
	}
	return audit[field];
}

/**
 * @param {{
 *   runs: Row[],
 *   measurements: Row[],
 *   references: Map<string, Row[]>,
 *   pixelDiffFor: PixelDiff
 * }} input
 * @returns {{ summary: any, pairs: Pair[] }}
 */
export function assessProduction({ runs, measurements, references, pixelDiffFor }) {
	if (!Array.isArray(runs)) throw new TypeError('runs must be an array');
	if (!Array.isArray(measurements)) throw new TypeError('measurements must be an array');
	if (!(references instanceof Map)) throw new TypeError('references must be a Map');
	if (typeof pixelDiffFor !== 'function') throw new TypeError('pixelDiffFor must be a function');

	/** @type {string[]} */
	const reasons = [];
	/** @type {string[]} */
	const missingCaptures = [];
	/** @type {string[]} */
	const missingMeasurements = [];
	/** @type {string[]} */
	const duplicateCaptures = [];
	/** @type {string[]} */
	const missingComparisons = [];
	/** @type {string[]} */
	const missingAudits = [];
	/** @type {string[]} */
	const nonFinite = [];
	/** @type {string[]} */
	const pixelErrors = [];
	/** @type {Pair[]} */
	const pairs = [];
	/** @type {Pair[]} */
	const measured = [];

	const runByKey = indexRows(runs, 'run', duplicateCaptures, reasons);
	const measurementByKey = indexRows(measurements, 'measurement', duplicateCaptures, reasons);
	/** @type {Map<string, Map<string, Row>>} */
	const referenceByTag = new Map();
	for (const group of EXPECTED_GROUPS) {
		const rows = references.get(group.referenceTag);
		if (!Array.isArray(rows)) {
			reasons.push(`missing reference set ${group.referenceTag}`);
			referenceByTag.set(group.referenceTag, new Map());
			continue;
		}
		referenceByTag.set(
			group.referenceTag,
			indexRows(rows, `${group.referenceTag} reference`, duplicateCaptures, reasons)
		);
	}

	const unexpectedCaptures = [...runByKey.keys()].filter((key) => !EXPECTED_CAPTURE_SET.has(key));
	const unexpectedMeasurements = [...measurementByKey.keys()].filter(
		(key) => !EXPECTED_CAPTURE_SET.has(key)
	);

	let presentCaptures = 0;
	for (const group of EXPECTED_GROUPS) {
		for (const world of group.worlds) {
			for (const view of group.views) {
				for (const backend of group.backends) {
					const offId = `Q-${group.tag}-off-${world}-${view}`;
					const offKey = keyOf(offId, backend);
					const offRun = runByKey.get(offKey);
					if (offRun === undefined) {
						missingCaptures.push(offKey);
						reasons.push(`missing capture ${offKey}`);
					} else {
						presentCaptures += 1;
						if (offRun.status !== 'ready') reasons.push(`capture ${offKey} is ${offRun.status}`);
						if (offRun.stable !== true) reasons.push(`capture ${offKey} is unstable`);
						checkParams(
							offRun,
							{
								candidate: group.candidate,
								world,
								view,
								state: 'off'
							},
							'capture',
							offKey,
							reasons
						);
					}

					for (const stop of group.stops) {
						const id = `Q-${group.tag}-x${stop}-${world}-${view}`;
						const key = keyOf(id, backend);
						const run = runByKey.get(key);
						const record = measurementByKey.get(key);
						if (run === undefined) {
							missingCaptures.push(key);
							reasons.push(`missing capture ${key}`);
						}
						if (record === undefined) {
							missingMeasurements.push(key);
							reasons.push(`missing measurement ${key}`);
						}
						if (run !== undefined && record !== undefined) presentCaptures += 1;
						if (run === undefined || record === undefined) {
							const refId = `${group.referenceTag}-x${stop}-${world}-${view}`;
							const missingKey = `${id} <- ${keyOf(refId, backend)}`;
							missingComparisons.push(missingKey);
							reasons.push(`missing comparison ${missingKey}`);
							continue;
						}

						const before = reasons.length;
						const runReady = run.status === 'ready' && run.stable === true;
						if (run.status !== 'ready') reasons.push(`capture ${key} is ${run.status}`);
						if (run.stable !== true) reasons.push(`capture ${key} is unstable`);
						checkParams(
							record,
							{
								candidate: group.candidate,
								world,
								view,
								state: 'on'
							},
							'capture',
							key,
							reasons
						);

						const refId = `${group.referenceTag}-x${stop}-${world}-${view}`;
						const refKey = keyOf(refId, backend);
						const ref = referenceByTag.get(group.referenceTag)?.get(refKey);
						if (ref === undefined) {
							const missingKey = `${id} <- ${refKey}`;
							missingComparisons.push(missingKey);
							reasons.push(`missing comparison ${missingKey}`);
							pairs.push({
								id,
								reference: refId,
								backend,
								world,
								view,
								state: 'on',
								stop,
								white: { maxDelta: null },
								delta: { maxDelta: null, receiver: { delta: null } },
								fixture: { delta: null },
								offFixture: { q: null, reference: null },
								pixels: null,
								mount: { datumMinusSurface: null, contactDepth: null },
								emitter: { error: null, bodyLocal: null, expectedLocal: null },
								complete: false
							});
							continue;
						}
						checkParams(
							ref,
							{
								candidate: group.referenceCandidate,
								variant: group.referenceVariant,
								world,
								view,
								state: 'on'
							},
							'reference',
							refKey,
							reasons
						);

						/** @type {Record<string, any>} */
						const white = {};
						/** @type {Record<string, any>} */
						const delta = {};
						let surfacesComplete = true;
						for (const surface of SURFACES) {
							const whiteValue = surfaceMeasurement(
								record,
								ref,
								surface,
								'white',
								key,
								reasons,
								nonFinite
							);
							const deltaValue = surfaceMeasurement(
								record,
								ref,
								surface,
								'delta',
								key,
								reasons,
								nonFinite
							);
							white[surface] = {
								q: whiteValue.value,
								reference: whiteValue.reference,
								delta: whiteValue.delta
							};
							delta[surface] = {
								q: deltaValue.value,
								reference: deltaValue.reference,
								delta: deltaValue.delta
							};
							if (!whiteValue.present || !deltaValue.present) surfacesComplete = false;
						}
						const whiteDelta = finiteMax(SURFACES.map((surface) => white[surface].delta));
						white.maxDelta = whiteDelta;
						delta.maxDelta = finiteMax(SURFACES.map((surface) => delta[surface].delta));

						const fixtureQ = record.fixture?.L;
						const fixtureRef = ref.fixture?.L;
						const fixtureOffQ = record.fixtureOff?.L;
						const fixtureOffRef = ref.fixtureOff?.L;
						let fixtureComplete = true;
						if (!isFiniteNumber(fixtureQ)) {
							nonFinite.push(`${key}.fixture.L`);
							reasons.push(`non-finite measurement ${key}.fixture.L`);
							fixtureComplete = false;
						}
						if (!isFiniteNumber(fixtureRef)) {
							nonFinite.push(`${refKey}.fixture.L`);
							reasons.push(`non-finite reference measurement ${refKey}.fixture.L`);
							fixtureComplete = false;
						}
						if (!isFiniteNumber(fixtureOffQ)) {
							nonFinite.push(`${key}.fixtureOff.L`);
							reasons.push(`non-finite measurement ${key}.fixtureOff.L`);
							fixtureComplete = false;
						}
						if (!isFiniteNumber(fixtureOffRef)) {
							nonFinite.push(`${refKey}.fixtureOff.L`);
							reasons.push(`non-finite reference measurement ${refKey}.fixtureOff.L`);
							fixtureComplete = false;
						}

						const mountMissingBefore = missingAudits.length;
						const mount = {
							datumMinusSurface: auditValue(
								run.mountAudit,
								'datumMinusSurface',
								'mountAudit',
								key,
								reasons,
								missingAudits,
								nonFinite
							),
							contactDepth: auditValue(
								run.mountAudit,
								'contactDepth',
								'mountAudit',
								key,
								reasons,
								missingAudits,
								nonFinite
							)
						};
						const emitter = {
							error: auditValue(
								run.emitterAudit,
								'error',
								'emitterAudit',
								key,
								reasons,
								missingAudits,
								nonFinite
							),
							bodyLocal: run.emitterAudit?.bodyLocal ?? null,
							expectedLocal: run.emitterAudit?.expectedLocal ?? null
						};
						const auditsComplete =
							missingAudits.length === mountMissingBefore &&
							Number.isFinite(mount.datumMinusSurface) &&
							Number.isFinite(mount.contactDepth) &&
							Number.isFinite(emitter.error);

						let pixels = null;
						let pixelsComplete = false;
						try {
							const result = pixelDiffFor({ id, refId, backend, referenceTag: group.referenceTag });
							if (
								result !== null &&
								typeof result === 'object' &&
								isFiniteNumber(result.fraction) &&
								result.fraction >= 0 &&
								result.fraction <= 1 &&
								Number.isInteger(result.maxDelta) &&
								result.maxDelta >= 0 &&
								result.maxDelta <= 255
							) {
								pixels = { fraction: result.fraction, maxDelta: result.maxDelta };
								pixelsComplete = true;
							} else {
								pixelErrors.push(`${id} <- ${refKey}`);
								reasons.push(`invalid pixel comparison ${id} <- ${refKey}`);
							}
						} catch (error) {
							pixelErrors.push(`${id} <- ${refKey}: ${String(error)}`);
							reasons.push(`pixel comparison failed ${id} <- ${refKey}: ${String(error)}`);
						}

						const complete =
							runReady &&
							surfacesComplete &&
							fixtureComplete &&
							auditsComplete &&
							pixelsComplete &&
							reasons.length === before;
						const pair = {
							id,
							reference: refId,
							backend,
							world,
							view,
							state: 'on',
							stop,
							white,
							delta,
							fixture: {
								q: fixtureQ,
								reference: fixtureRef,
								delta:
									isFiniteNumber(fixtureQ) && isFiniteNumber(fixtureRef)
										? Math.abs(fixtureQ - fixtureRef)
										: null
							},
							offFixture: { q: fixtureOffQ, reference: fixtureOffRef },
							pixels,
							mount,
							emitter,
							complete
						};
						pairs.push(pair);
						if (complete) measured.push(pair);
					}
				}
			}
		}
	}

	// Historical key name: receiverDeltaL is the worst absolute delta across all
	// four surfaces, as in the original Stage Q summary.
	const rawMaxima = {
		whiteShareDelta: finiteMax(measured.map((pair) => pair.white.maxDelta)),
		receiverDeltaL: finiteMax(measured.map((pair) => pair.delta.maxDelta)),
		fixtureLDelta: finiteMax(measured.map((pair) => pair.fixture.delta)),
		pixelFraction: finiteMax(measured.map((pair) => pair.pixels?.fraction ?? null))
	};
	// The summary keeps the original six-decimal presentation; the gate compares
	// the unrounded values below.
	const maxima = {
		whiteShareDelta: round6(rawMaxima.whiteShareDelta),
		receiverDeltaL: round6(rawMaxima.receiverDeltaL),
		fixtureLDelta: round6(rawMaxima.fixtureLDelta),
		pixelFraction: round6(rawMaxima.pixelFraction)
	};
	const mountMaxima = {
		maxDatumMinusSurface: finiteMax(measured.map((pair) => absOrNull(pair.mount.datumMinusSurface))),
		maxContactDepth: finiteMax(measured.map((pair) => absOrNull(pair.mount.contactDepth)))
	};
	const emitterMaxima = {
		maxError: finiteMax(measured.map((pair) => absOrNull(pair.emitter.error)))
	};

	if (presentCaptures !== EXPECTED_CAPTURES) {
		reasons.push(
			`capture coverage ${presentCaptures}/${EXPECTED_CAPTURES}; expected the fixed Stage Q matrix`
		);
	}
	if (measured.length !== EXPECTED_PAIRS) {
		reasons.push(
			`comparison coverage ${measured.length}/${EXPECTED_PAIRS}; expected every On capture paired with its qualified reference`
		);
	}

	/** @type {Array<[string, number | null, number]>} */
	const criteriaChecks = [
		['whiteShareDelta', rawMaxima.whiteShareDelta, CRITERIA.whiteShareDelta],
		['receiverDeltaL', rawMaxima.receiverDeltaL, CRITERIA.receiverDeltaL],
		['fixtureLDelta', rawMaxima.fixtureLDelta, CRITERIA.fixtureLDelta],
		['maxDatumMinusSurface', mountMaxima.maxDatumMinusSurface, CRITERIA.mountDatum],
		['maxContactDepth', mountMaxima.maxContactDepth, CRITERIA.contactDepth],
		['maxError', emitterMaxima.maxError, CRITERIA.emitterError]
	];
	const overCriteria = [];
	for (const [name, value, limit] of criteriaChecks) {
		if (value === null) {
			reasons.push(`no finite ${name} measurement to compare with ${limit}`);
			continue;
		}
		if (value > limit) {
			overCriteria.push({ name, value, limit });
			reasons.push(`${name} ${value} exceeds ${limit}`);
		}
	}

	const failures = runs.filter((row) => row.status !== 'ready').map((row) => row.key ?? keyOf(row.id, row.backend));
	const unstable = runs
		.filter((row) => row.status === 'ready' && row.stable !== true)
		.map((row) => row.key ?? keyOf(row.id, row.backend));

	if (failures.length > 0) {
		reasons.push(`${failures.length} capture(s) were not ready: ${failures.join(', ')}`);
	}
	if (unstable.length > 0) {
		reasons.push(`${unstable.length} capture(s) were unstable: ${unstable.join(', ')}`);
	}

	const missing = [...missingComparisons];
	/** @param {Pair} pair */
	const compact = (pair) => ({
		id: pair.id,
		reference: pair.reference,
		backend: pair.backend,
		world: pair.world,
		view: pair.view,
		state: pair.state,
		stop: pair.stop,
		whiteShareDelta: pair.white.maxDelta,
		receiverDeltaL: pair.delta.maxDelta,
		fixtureLDelta: pair.fixture.delta,
		pixelFraction: pair.pixels?.fraction ?? null,
		mount: pair.mount,
		emitterError: pair.emitter.error
	});
	/** @param {Pair[]} groupPairs */
	const groupMaxima = (groupPairs) => {
		const raw = {
			whiteShareDelta: finiteMax(groupPairs.map((pair) => pair.white.maxDelta)),
			receiverDeltaL: finiteMax(groupPairs.map((pair) => pair.delta.maxDelta)),
			fixtureLDelta: finiteMax(groupPairs.map((pair) => pair.fixture.delta)),
			pixelFraction: finiteMax(groupPairs.map((pair) => pair.pixels?.fraction ?? null)),
			emitterError: finiteMax(groupPairs.map((pair) => absOrNull(pair.emitter.error)))
		};
		return {
			whiteShareDelta: round6(raw.whiteShareDelta),
			receiverDeltaL: round6(raw.receiverDeltaL),
			fixtureLDelta: round6(raw.fixtureLDelta),
			pixelFraction: round6(raw.pixelFraction),
			emitterError: round6(raw.emitterError)
		};
	};

	const byFixture = EXPECTED_GROUPS.map((group) => {
		const groupPairs = measured.filter((pair) => pair.id.startsWith(`Q-${group.tag}-`));
		const expectedPairs =
			group.worlds.length * group.views.length * group.stops.length * group.backends.length;
		return {
			fixture: group.tag,
			pairs: groupPairs.length,
			expectedPairs,
			complete: groupPairs.length === expectedPairs,
			worlds: [...new Set(groupPairs.map((pair) => pair.world))],
			views: [...new Set(groupPairs.map((pair) => pair.view))],
			backends: [...new Set(groupPairs.map((pair) => pair.backend))],
			stops: [...new Set(groupPairs.map((pair) => pair.stop))],
			maxima: groupMaxima(groupPairs)
		};
	});

	const counts = {
		captures: runs.length,
		expectedCaptures: EXPECTED_CAPTURES,
		presentCaptures,
		ready: runs.filter((row) => row.status === 'ready').length,
		stable: runs.filter((row) => row.status === 'ready' && row.stable === true).length,
		pairs: measured.length,
		expectedPairs: EXPECTED_PAIRS
	};

	const summary = {
		formatVersion: 2,
		stage: 'D8c.2 production derivatives',
		counts,
		coverage: {
			expectedCaptures: EXPECTED_CAPTURES,
			presentCaptures,
			missingCaptures,
			missingMeasurements,
			duplicateCaptures,
			expectedPairs: EXPECTED_PAIRS,
			presentPairs: measured.length,
			missingComparisons,
			unexpectedCaptures,
			unexpectedMeasurements
		},
		failures,
		unstable,
		missing,
		audits: { missing: missingAudits },
		nonFinite,
		pixelErrors,
		maxima,
		mount: mountMaxima,
		emitter: emitterMaxima,
		criteria: CRITERIA,
		overCriteria,
		pixelDifference: {
			informational: true,
			note: 'Per-pixel differences are reported for inspection, not used as a pass line. See the probe report for the worst-pair decomposition; the light, mount and emitter metrics are the verdict.'
		},
		byFixture,
		worst: {
			white: [...measured].sort((a, b) => (b.white.maxDelta ?? 0) - (a.white.maxDelta ?? 0)).slice(0, 6).map(compact),
			receiver: [...measured]
				.sort((a, b) => (b.delta.maxDelta ?? 0) - (a.delta.maxDelta ?? 0))
				.slice(0, 6)
				.map(compact),
			pixels: [...measured]
				.sort((a, b) => (b.pixels?.fraction ?? 0) - (a.pixels?.fraction ?? 0))
				.slice(0, 6)
				.map(compact)
		},
		reasons,
		passed: reasons.length === 0
	};

	return { summary, pairs };
}
