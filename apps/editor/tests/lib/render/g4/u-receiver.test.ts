/** G4 Stage 3b · explicit U receiver support, identity, evidence and exact evaluation. */
import { describe, expect, it } from 'vitest';
import { G4ContractError } from '$lib/render/g4/contract';
import { evaluateExactResponse, responseDescriptorKey } from '$lib/render/g4/response-eval';
import {
	createUReceiverStore,
	listUReceiverSources,
	queryUReceiver,
	supportMatchesPoint,
	validateUSupport,
	validateUReceiverEvent,
	validateUReceiverStore,
	validateUSupportPolygon,
	validateUReceiverPoint,
} from '$lib/render/g4/u-receiver';
import {
	RGB_EVENTS,
	SPECTRAL_EVENTS,
	U_IDENTITY,
	U_OUTGOING,
	U_POINT,
	U_SUPPORT,
	makeDescriptor,
	makeUStore,
	makeUStoreEntry,
	uQuery,
} from './stage-3b-fixtures';

const issueCodes = (issues: readonly { code: string }[]) => issues.map((entry) => entry.code);

function rawStore(overrides: Record<string, unknown> = {}) {
	return {
		contract: 'g4-u-receiver-store/v1',
		identity: U_IDENTITY,
		entries: [makeUStoreEntry()],
		...overrides,
	};
}

function expectStoreIssue(overrides: Record<string, unknown>, code: string) {
	const issues = validateUReceiverStore(rawStore(overrides));
	expect(issueCodes(issues)).toContain(code);
}

describe('G4 Stage 3b U support geometry and store contracts', () => {
	it('rejects duplicate, zero-area, backtracking and self-intersecting support polygons', () => {
		expect(issueCodes(validateUSupportPolygon([[0, 0], [1, 0], [0, 0], [0, 1]], '$.p'))).toContain(
			'duplicate-support-vertex',
		);
		expect(issueCodes(validateUSupportPolygon([[0, 0], [1e-6, 0], [0, 1e-6]], '$.p'))).toContain(
			'degenerate-support-polygon',
		);
		expect(
			issueCodes(validateUSupportPolygon([[0, 0], [1, 0], [0.5, 0], [0.5, 1]], '$.p')),
		).toContain('support-polygon-backtracking');
		expect(
			issueCodes(validateUSupportPolygon([[0, 0], [1, 1], [1, 0], [0, 1]], '$.p')),
		).toContain('self-intersecting-support-polygon');
		expect(validateUSupportPolygon(U_SUPPORT.polygon, '$.p')).toEqual([]);
	});

	it('keeps barycentric polygons inside the triangle and checks all binding fields', () => {
		const outside = validateUSupport(
			{
				kind: 'triangle-barycentric',
				occurrencePath: '/floor',
				activeRange: 0,
				group: -1,
				triangle: 2,
				side: 'front',
				polygon: [
					[0.1, 0.1],
					[0.8, 0.1],
					[0.1, -0.01],
				],
			},
			'$.s',
		);
		expect(issueCodes(outside)).toContain('barycentric-outside-triangle');
		const support = {
			kind: 'triangle-barycentric' as const,
			occurrencePath: '/floor',
			activeRange: 0,
			group: -1,
			triangle: 2,
			side: 'front' as const,
			polygon: [
				[0.1, 0.1],
				[0.8, 0.1],
				[0.1, 0.8],
			] as [number, number][],
		};
		const point = {
			kind: 'triangle-barycentric' as const,
			occurrencePath: '/floor',
			activeRange: 0,
			group: -1,
			triangle: 2,
			side: 'front' as const,
			barycentric: [0.3, 0.3, 0.4] as [number, number, number],
			leafId: 'leaf-1',
		};
		expect(supportMatchesPoint(support, point)).toBe(true);
		expect(supportMatchesPoint(support, { ...point, occurrencePath: '/other' })).toBe(false);
		expect(supportMatchesPoint(support, { ...point, activeRange: 1 })).toBe(false);
		expect(supportMatchesPoint(support, { ...point, group: 0 })).toBe(false);
		expect(supportMatchesPoint(support, { ...point, triangle: 1 })).toBe(false);
		expect(supportMatchesPoint(support, { ...point, side: 'back' })).toBe(false);
		expect(supportMatchesPoint(support, { ...point, barycentric: [0.8, 0.8, -0.6] })).toBe(false);
		expect(validateUReceiverPoint({ ...point, barycentric: [0.5, 0.5, 0.5] }, '$.pt')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'barycentric-not-normalized' }),
			]),
		);
		expect(validateUReceiverPoint({ ...point, barycentric: [0.8, 0.8, -0.6] }, '$.pt')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: 'barycentric-outside-triangle' }),
			]),
		);
		expect(supportMatchesPoint(U_SUPPORT, U_POINT)).toBe(true);
		expect(supportMatchesPoint(U_SUPPORT, { ...U_POINT, point: [0.95, 0.5] })).toBe(false);
		expect(supportMatchesPoint(U_SUPPORT, { ...U_POINT, chartKey: 'other' })).toBe(false);
		expect(
			supportMatchesPoint(
				{ ...U_SUPPORT, chartId: 'chart-id-1' } as typeof U_SUPPORT,
				{ ...U_POINT, chartId: 'chart-id-2' },
			),
		).toBe(false);
		expect(
			supportMatchesPoint(
				{ ...U_SUPPORT, chartId: 'chart-id-1' } as typeof U_SUPPORT,
				{ ...U_POINT, chartId: undefined },
			),
		).toBe(false);
	});

	it('validates identity, response class, generations, side/family evidence and coverage agreement', () => {
		expect(validateUReceiverStore(makeUStore())).toEqual([]);
		expectStoreIssue({ contract: 'g4-u-receiver-store/v0' }, 'unsupported-u-store-contract');
		expectStoreIssue({ identity: { ...U_IDENTITY, snapshotKey: '' } }, 'invalid-snapshotKey');
		expectStoreIssue(
			{ entries: [makeUStoreEntry(), makeUStoreEntry()] },
			'duplicate-leaf-id',
		);
		expectStoreIssue(
			{ entries: [makeUStoreEntry({ response: makeDescriptor({ family: 'lambert-uncoupled', cls: 'Q' }) })] },
			'response-not-u',
		);
		expectStoreIssue(
			{ entries: [makeUStoreEntry({ side: 'back' })] },
			'response-side-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						response: makeDescriptor({ family: 'lambert-uncoupled', materialGeneration: 'stale' }),
					}),
				],
			},
			'response-material-generation-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						response: makeDescriptor({ family: 'lambert-uncoupled', frameGeneration: 'stale' }),
					}),
				],
			},
			'response-frame-generation-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						events: [{ ...RGB_EVENTS[0]!, side: 'back' }],
					}),
				],
			},
			'event-side-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						events: [
							{
								...RGB_EVENTS[0]!,
								eventId: 'ev-coupled',
								family: 'coupled-dielectric-diffuse',
							},
						],
					}),
				],
			},
			'family-evidence-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						events: [{ ...RGB_EVENTS[0]!, direction: [0, 0, -1] as [number, number, number] }],
					}),
				],
			},
			'below-horizon-direction',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						events: [{ ...RGB_EVENTS[0]!, linearRgb: [-1, 0, 0] as [number, number, number] } as never],
					}),
				],
			},
			'invalid-linear-rgb',
		);
		expectStoreIssue(
			{
				entries: [makeUStoreEntry({ coverage: 'supported', events: [] })],
			},
			'coverage-evidence-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						coverage: 'sampled-zero',
						events: RGB_EVENTS.filter((event) => event.sourceId === 'source-a'),
					}),
				],
			},
			'coverage-evidence-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						coverage: 'unavailable',
						events: RGB_EVENTS.filter((event) => event.sourceId === 'source-a'),
					}),
				],
			},
			'coverage-evidence-mismatch',
		);
		expectStoreIssue(
			{
				entries: [
					makeUStoreEntry({
						support: { ...U_SUPPORT, kind: 'other' } as never,
					}),
				],
			},
			'unknown-support-kind',
		);
		const baryEntry = makeUStoreEntry({
			side: 'front',
			support: {
				kind: 'triangle-barycentric',
				occurrencePath: '/floor',
				activeRange: 0,
				group: 0,
				triangle: 0,
				side: 'back',
				polygon: [
					[0.1, 0.1],
					[0.8, 0.1],
					[0.1, 0.8],
				],
			},
		});
		expectStoreIssue({ entries: [baryEntry] }, 'support-side-mismatch');
		const duplicateEvent = makeUStoreEntry({
			events: [
				{ ...RGB_EVENTS[0]!, eventId: 'dup' },
				{ ...RGB_EVENTS[0]!, eventId: 'dup', sourceId: 'source-b' },
			],
		});
		expectStoreIssue({ entries: [duplicateEvent] }, 'duplicate-event-id');
		expect(
			issueCodes(
				validateUReceiverEvent(
					{ ...RGB_EVENTS[0]!, kind: 'spectral', wavelengthNm: 900, measure: 1 },
					'$.ev',
				),
			),
		).toContain('wavelength-out-of-range');
	});

	it('registers and freezes stores and refuses unregistered copies', () => {
		const store = makeUStore();
		expect(Object.isFrozen(store)).toBe(true);
		expect(() => createUReceiverStore(rawStore({ contract: 'bad' }) as never)).toThrow(G4ContractError);
		const raw = rawStore();
		const result = queryUReceiver(raw, uQuery());
		expect(result).toMatchObject({ ok: false, status: 'invalid', reason: 'unregistered-u-store' });
		expect(listUReceiverSources(raw as never, 'leaf-1')).toEqual([]);
		expect(listUReceiverSources(store, 'leaf-1')).toEqual(['source-a', 'source-b']);
	});
});

describe('G4 Stage 3b U query identity, evidence ordering and exact per-source response', () => {
	it('rejects invalid filters and validates query shape', () => {
		const store = makeUStore();
		expect(queryUReceiver(store, uQuery({ sourceIds: [] }))).toMatchObject({
			ok: false,
			status: 'invalid',
			reason: 'invalid-u-query',
		});
		const missing = queryUReceiver(store, uQuery({ sourceIds: [] }));
		if (!missing.ok) expect(missing.message).toContain('empty-source-filter');
		expect(queryUReceiver(store, uQuery({ sourceIds: ['source-a', 'source-a'] }))).toMatchObject({
			ok: false,
			status: 'invalid',
		});
		expect(queryUReceiver(store, uQuery({ contract: 'v0' }))).toMatchObject({
			ok: false,
			status: 'invalid',
		});
		expect(queryUReceiver(store, uQuery({ outgoingDirection: [0, 0, -1] }))).toMatchObject({
			ok: false,
			status: 'invalid',
		});
		expect(queryUReceiver(store, uQuery({ family: 'charlie-sheen-layered' }))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'evidence-unavailable',
		});
	});

	it('fails closed on every stale identity generation and support mismatch', () => {
		const store = makeUStore();
		const fields = [
			['snapshotKey', 'snapshot-key-mismatch'],
			['partitionGeneration', 'partition-generation-mismatch'],
			['fieldGeneration', 'field-generation-mismatch'],
			['responseGeneration', 'response-generation-mismatch'],
			['materialGeneration', 'material-generation-mismatch'],
			['frameGeneration', 'frame-generation-mismatch'],
		] as const;
		for (const [field, reason] of fields) {
			const expected = { ...U_IDENTITY, leafId: 'leaf-1', [field]: 'stale' };
			const result = queryUReceiver(store, uQuery({ expected }));
			expect(result).toMatchObject({ ok: false, status: 'withheld', reason });
		}
		expect(
			queryUReceiver(store, uQuery({ expected: { ...U_IDENTITY, leafId: 'other' } })),
		).toMatchObject({ ok: false, status: 'invalid' });
		expect(
			queryUReceiver(
				store,
				uQuery({
					point: { ...U_POINT, leafId: 'other' },
					expected: { ...U_IDENTITY, leafId: 'other' },
				}),
			),
		).toMatchObject({ ok: false, status: 'unavailable', reason: 'leaf-missing' });
		expect(queryUReceiver(store, uQuery({ point: { ...U_POINT, point: [0.95, 0.5] } }))).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'support-mismatch',
		});
		expect(queryUReceiver(store, uQuery({ point: { ...U_POINT, side: 'back' } }))).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'support-mismatch',
		});
	});

	it('checks missing evidence before store-wide sampled-zero', () => {
		const unavailableStore = makeUStore({
			entries: [makeUStoreEntry({ coverage: 'unavailable', events: [] })],
		});
		expect(queryUReceiver(unavailableStore, uQuery())).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'coverage-unavailable',
		});
		const sampledZeroEmpty = makeUStore({
			entries: [makeUStoreEntry({ coverage: 'sampled-zero', events: [] })],
		});
		expect(queryUReceiver(sampledZeroEmpty, uQuery({ sourceIds: ['source-a'] }))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'evidence-unavailable',
		});
		const store = makeUStore();
		expect(queryUReceiver(store, uQuery({ sourceIds: ['source-a', 'missing'] }))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'evidence-unavailable',
		});
		const zeroEvents = makeUStoreEntry({
			events: [
				{
					eventId: 'ev-zero',
					sourceId: 'source-zero',
					family: 'lambert-uncoupled',
					side: 'front',
					direction: [0, 0, 1],
					power: 0,
					kind: 'rgb',
					linearRgb: [0, 0, 0],
				},
				RGB_EVENTS[0]!,
			],
		});
		const zeroStore = makeUStore({ entries: [zeroEvents] });
		const onlyZero = queryUReceiver(zeroStore, uQuery({ sourceIds: ['source-zero'] }));
		expect(onlyZero).toMatchObject({
			ok: true,
			status: 'sampled-zero',
			sampledZero: true,
			rgb: [0, 0, 0],
		});
		if (onlyZero.ok) {
			expect(onlyZero.labels).toContain('sampled-zero');
			expect(onlyZero.contributions[0]!.tag.sampledZero).toBe(true);
		}
		const mixed = queryUReceiver(zeroStore, uQuery({ sourceIds: ['source-a', 'source-zero'] }));
		expect(mixed).toMatchObject({ ok: true, status: 'measured', sampledZero: false });
		if (mixed.ok) {
			expect(mixed.contributions.map((entry) => [entry.sourceId, entry.tag.sampledZero])).toEqual([
				['source-a', false],
				['source-zero', true],
			]);
		}
	});

	it('evaluates each requested source with its own exact Stage 4a kernel call and tag', () => {
		const descriptor = makeDescriptor({ family: 'lambert-uncoupled' });
		const store = makeUStore({ entries: [makeUStoreEntry({ response: descriptor })] });
		const result = queryUReceiver(store, uQuery());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.contributions.map((entry) => entry.sourceId)).toEqual(['source-a', 'source-b']);
		const key = responseDescriptorKey(descriptor);
		for (const contribution of result.contributions) {
			const sourceEvents = RGB_EVENTS.filter(
				(event) => event.sourceId === contribution.sourceId,
			);
			const exact = evaluateExactResponse(descriptor, sourceEvents, U_OUTGOING);
			expect(contribution.rgb).toEqual([exact.rgb[0], exact.rgb[1], exact.rgb[2]]);
			expect(contribution.incidentPower).toBeCloseTo(exact.incidentPower, 15);
			expect(contribution.tag).toMatchObject({
				kind: 'u-receiver-contribution',
				leafId: 'leaf-1',
				sourceId: contribution.sourceId,
				family: 'lambert-uncoupled',
				responseClass: 'U',
				descriptorKey: key,
				side: 'front',
				coverage: 'supported',
				eventIds: sourceEvents.map((event) => event.eventId),
				sampledZero: false,
			});
		}
		const sum = result.contributions.reduce(
			(acc, entry) => [
				acc[0] + entry.rgb[0],
				acc[1] + entry.rgb[1],
				acc[2] + entry.rgb[2],
			],
			[0, 0, 0],
		);
		expect(result.rgb).toEqual(sum);
		const one = queryUReceiver(store, uQuery({ sourceIds: ['source-a'] }));
		expect(one.ok).toBe(true);
		if (one.ok) {
			expect(one.contributions).toHaveLength(1);
			expect(one.contributions[0]!.tag.eventIds).toEqual(['ev-a']);
		}
	});

	it('evaluates spectral incident events through the exact spectral reference', () => {
		const descriptor = makeDescriptor({
			family: 'lambert-uncoupled',
			spectral: {
				kind: 'coupled-spectral',
				observer: 'cie-1931-2deg',
				basisVersion: 1,
				minNm: 380,
				maxNm: 780,
				quadrature: 'shared-nodes',
				modelVersion: 1,
			} as never,
		});
		const store = makeUStore({
			entries: [
				makeUStoreEntry({
					response: descriptor,
					events: SPECTRAL_EVENTS,
				}),
			],
		});
		const result = queryUReceiver(store, uQuery({ sourceIds: ['source-spec'] }));
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const expected = evaluateExactResponse(descriptor, SPECTRAL_EVENTS, U_OUTGOING);
		expect(result.contributions[0]!.rgb).toEqual([
			expected.rgb[0],
			expected.rgb[1],
			expected.rgb[2],
		]);
		expect(result.contributions[0]!.tag.eventIds).toEqual(['ev-spec']);
	});
});
