/** G4 Stage 3b · local Q radiance from the Stage 3a readback and field. */
import { describe, expect, it } from 'vitest';
import {
	createCausticQProvider,
	createV1UReceiverHitResolver,
	findCausticQBindingForHit,
	queryCausticQAtHit,
} from '$lib/render/g4/q-receiver';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { IDENTITY, makeRgbField } from './stage-3a-fixtures';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { makeFabricatedHit, makeQProviderFixture } from './stage-3b-fixtures';

const PI = Math.PI;

function providerFor(fixture: ReturnType<typeof makeQProviderFixture>, options: Record<string, unknown> = {}) {
	return createCausticQProvider({
		readback: fixture.readback,
		field: fixture.field,
		mesh: fixture.fixture.mesh,
		bindings: [fixture.fixture.binding],
		reflectance: fixture.reflectance,
		expected: fixture.expected,
		...options,
	});
}

describe('G4 Stage 3b local Q provider', () => {
	it('evaluates H_Q = (rho_cell * E_field + bounce_patch) / pi at the actual hitting point', () => {
		const fixture = makeQProviderFixture();
		const provider = providerFor(fixture);
		expect(provider.isAvailable()).toBe(true);
		const hitA = makeFabricatedHit([0.5, 0, 0.5], '/floor');
		const resultA = provider.query(hitA);
		expect(resultA.ok).toBe(true);
		if (!resultA.ok) return;
		const expectedA = [
			(0.5 * 1 + 0.2) / PI,
			(0.5 * 2 + 0.3) / PI,
			(0.5 * 3 + 0.4) / PI,
		];
		resultA.radiance.forEach((value, index) => {
			expect(value).toBeCloseTo(expectedA[index]!, 15);
		});
		resultA.localExitance.forEach((value, index) => {
			expect(value).toBeCloseTo(0.5 * [1, 2, 3][index]!, 15);
		});
		expect(resultA.bounceExitance).toEqual([0.2, 0.3, 0.4]);
		expect(resultA.cellId).toBe('cell-a');
		expect(resultA.patchKey).toBe('p-single');
		expect(resultA.chartKey).toBe(fixture.fixture.binding.chartKey);
		expect(resultA.labels).toEqual(
			expect.arrayContaining(['local-q-exact', 'patch-constant-bounce', 'stage-3a-caustic-bounce']),
		);

		const hitB = makeFabricatedHit([2.5, 0, 0.5], '/floor');
		const resultB = provider.query(hitB);
		expect(resultB.ok).toBe(true);
		if (!resultB.ok) return;
		expect(resultB.cellId).toBe('cell-b');
		expect(resultB.radiance).toEqual(resultB.radiance.map((_, index) => (0.5 * [3, 6, 9][index]! + [0.2, 0.3, 0.4][index]!) / PI));
	});

	it('uses per-cell local response and heterogeneous reflectance without double multiplying', () => {
		const fixture = makeQProviderFixture({
			fieldValues: { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] },
			bounce: [0.05, 0.06, 0.07],
		});
		const response = {
			'cell-a': [0.1, 0.2, 0.3] as const,
			'cell-b': [0.9, 0.8, 0.7] as const,
		};
		const provider = providerFor(fixture, { responseByCell: response });
		const providerB = providerFor(
			makeQProviderFixture({
				fieldValues: { 'cell-a': [1, 2, 3], 'cell-b': [3, 6, 9] },
				bounce: [0.05, 0.06, 0.07],
				responseByCell: response,
			}),
			{ responseByCell: response },
		);
		const hitA = provider.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'));
		const hitB = providerB.query(makeFabricatedHit([2.5, 0, 0.5], '/floor'));
		expect(hitA.ok && hitB.ok).toBe(true);
		if (!hitA.ok || !hitB.ok) return;
		for (let channel = 0; channel < 3; channel++) {
			expect(hitA.radiance[channel]).toBeCloseTo(
				(response['cell-a'][channel]! * [1, 2, 3][channel]! + [0.05, 0.06, 0.07][channel]!) / PI,
				15,
			);
			expect(hitB.radiance[channel]).toBeCloseTo(
				(response['cell-b'][channel]! * [3, 6, 9][channel]! + [0.05, 0.06, 0.07][channel]!) / PI,
				15,
			);
		}
		const missing = providerFor(fixture, { responseByCell: { 'cell-a': [0.1, 0.2, 0.3] } });
		const missingB = missing.query(makeFabricatedHit([2.5, 0, 0.5], '/floor'));
		expect(missingB).toMatchObject({ ok: false, status: 'withheld', reason: 'invalid-cell-response' });
	});

	it('withholds stale identities, provisional/withheld/off readbacks and missing coverage', () => {
		const base = makeQProviderFixture();
		const hit = makeFabricatedHit([0.5, 0, 0.5], '/floor');
		for (const [field, reason] of [
			['snapshotKey', 'snapshot-key-mismatch'],
			['partitionGeneration', 'partition-generation-mismatch'],
			['coverageRevision', 'coverage-revision-mismatch'],
			['contactRevision', 'contact-revision-mismatch'],
			['basisKey', 'basis-key-mismatch'],
		] as const) {
			const fixture = makeQProviderFixture({
				expected: { ...IDENTITY, [field]: 'stale' },
				basisKey: IDENTITY.basisKey,
			});
			const result = providerFor(fixture).query(hit);
			expect(result).toMatchObject({ ok: false, status: 'withheld', reason });
		}
		const off = makeQProviderFixture({ causticStatus: 'off' });
		expect(providerFor(off).query(hit)).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'q-readback-off',
		});
		expect(providerFor(off).isAvailable()).toBe(false);
		const withheld = makeQProviderFixture({
			causticStatus: 'withheld',
			withholdReason: 'sealed-lossless',
		});
		expect(providerFor(withheld).query(hit)).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'q-readback-withheld',
		});
		const provisional = makeQProviderFixture({ causticStatus: 'provisional' });
		expect(providerFor(provisional).query(hit)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'provisional-field-not-permitted',
		});
		expect(providerFor(provisional, { allowProvisional: true }).query(hit)).toMatchObject({
			ok: true,
		});
		const optIn = providerFor(provisional, { allowProvisional: true }).query(hit);
		if (optIn.ok) expect(optIn.labels).toContain('caustic-provisional-diagnostic');
		const unqualified = makeQProviderFixture({ qualified: false });
		expect(providerFor(unqualified).query(hit)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'q-readback-unqualified',
		});
		const fieldProvisional = makeQProviderFixture({ fieldStatus: 'provisional' });
		expect(providerFor(fieldProvisional, { allowProvisional: true }).query(hit)).toMatchObject({
			ok: true,
		});
		expect(providerFor(fieldProvisional).query(hit)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'provisional-field-not-permitted',
		});
		const basisMismatch = makeQProviderFixture({ basisKey: 'other-basis' });
		expect(providerFor(basisMismatch).query(hit)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'basis-key-mismatch',
		});
		const released = providerFor(base, {
			isLive: () => ({ live: false, reason: 'store-released' }),
		});
		expect(released.query(hit)).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'store-released',
		});
		expect(released.isAvailable()).toBe(false);
	});

	it('fails closed for uncovered hits, partial field/patch/reflectance and zero readback', () => {
		const fixture = makeQProviderFixture();
		const provider = providerFor(fixture);
		expect(provider.query(makeFabricatedHit([10, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'q-point-uncovered',
		});
		expect(provider.query(makeFabricatedHit([0.5, 0, 0.5], '/other'))).toMatchObject({
			ok: false,
			reason: 'q-point-uncovered',
		});
		expect(
			provider.query(makeFabricatedHit([0.5, 0, 0.5], '/floor', { materialId: 'other-mat' })),
		).toMatchObject({ ok: false, reason: 'q-point-uncovered' });
		expect(provider.query(makeFabricatedHit([0.5, 0, 0.5], '/floor', { side: 'back' }))).toMatchObject({
			ok: false,
			reason: 'q-point-uncovered',
		});
		const noPatches = providerFor(fixture, {
			readback: { ...fixture.readback, caustic: { ...fixture.readback.caustic, patches: null } },
		});
		expect(noPatches.isAvailable()).toBe(false);
		expect(noPatches.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'q-patch-return-unavailable',
		});
		const emptyIdentity = providerFor(fixture, {
			expected: { ...IDENTITY, basisKey: '' },
		});
		expect(emptyIdentity.isAvailable()).toBe(false);
		expect(emptyIdentity.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'invalid',
			reason: 'invalid-expected-identity',
		});
		const missingField = providerFor(fixture, {
			field: {
				...fixture.field,
				cells: {
					...fixture.field.cells,
					'cell-a': { ...fixture.field.cells['cell-a']!, combinedValues: [NaN, 1, 2] },
				},
			},
		});
		expect(missingField.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'unavailable',
			reason: 'q-field-cell-missing',
		});
		const noReflectance = providerFor(fixture, { reflectance: new Map() });
		expect(noReflectance.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'missing-cell-reflectance',
		});
		const black = makeQProviderFixture({
			fieldValues: { 'cell-a': [0, 0, 0], 'cell-b': [0, 0, 0] },
			bounce: [0, 0, 0],
			rho: [0, 0, 0],
		});
		const blackRead = providerFor(black).query(makeFabricatedHit([0.5, 0, 0.5], '/floor'));
		expect(blackRead).toMatchObject({ ok: true, radiance: [0, 0, 0] });
		if (blackRead.ok) expect(blackRead.labels).toContain('sampled-zero');
		const negativeBounce = makeQProviderFixture({ bounce: [-0.1, 0.2, 0.3] });
		expect(providerFor(negativeBounce).query(makeFabricatedHit([0.5, 0, 0.5], '/floor'))).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'invalid-caustic-bounce',
		});
		const nearZeroBounce = (bounce: readonly [number, number, number], extent = 1, bound = 0.01) => {
			const fixture = makeQProviderFixture({ bounce });
			const readback = {
				...fixture.readback,
				provenance: {
					...fixture.readback.provenance,
					d1Certificate: {
						kind: 'd1-physical' as const,
						residual: 0,
						bound,
						contraction: 0.5,
						status: 'converged',
						quality: 'qualified',
					},
				},
				ordinary: {
					...fixture.readback.ordinary,
					patches: {
						...fixture.readback.ordinary.patches,
						exitance: Float64Array.from([extent, extent, extent]),
					},
				},
				combined: {
					...fixture.readback.combined,
					patches: {
						...fixture.readback.combined.patches,
						exitance: Float64Array.from([extent, extent, extent]),
					},
				},
			};
			return providerFor(fixture, { readback }).query(makeFabricatedHit([0.5, 0, 0.5], '/floor'));
		};
		// A small negative readback cancellation within the certified bound is
		// admitted and clamped to zero; a larger physical negative is still refused.
		const bounded = nearZeroBounce([-0.015, 0, 0]);
		expect(bounded.ok).toBe(true);
		if (bounded.ok) expect(bounded.bounceExitance).toEqual([0, 0, 0]);
		expect(nearZeroBounce([-0.025, 0, 0])).toMatchObject({
			ok: false,
			reason: 'invalid-caustic-bounce',
		});
		// Scaling follows the cancelling exitance magnitude, not a fixed floor.
		expect(nearZeroBounce([-500, 0, 0], 1e12, 0)).toMatchObject({ ok: true });
		expect(nearZeroBounce([-2000, 0, 0], 1e12, 0)).toMatchObject({
			ok: false,
			reason: 'invalid-caustic-bounce',
		});
	});

	it('maps V1 hits to the shared receiver leaf chart and patch key without a second solver', () => {
		const fixture = makeQProviderFixture();
		const resolver = createV1UReceiverHitResolver({
			mesh: fixture.fixture.mesh,
			bindings: [fixture.fixture.binding],
		});
		const hit = makeFabricatedHit([0.5, 0, 0.5], '/floor');
		expect(findCausticQBindingForHit([fixture.fixture.binding], hit)?.point).toEqual([0.5, 0.5]);
		expect(resolver.patchKeyFor(hit)).toBe('p-single');
		const point = resolver.resolve(hit);
		expect(point).toMatchObject({
			kind: 's1-chart',
			leafId: 'cell-a',
			side: 'front',
			point: [0.5, 0.5],
		});
		const direct = queryCausticQAtHit(
			{
				readback: fixture.readback,
				field: fixture.field,
				mesh: fixture.fixture.mesh,
				bindings: [fixture.fixture.binding],
				reflectance: fixture.reflectance,
				expected: fixture.expected,
			},
			hit,
		);
		expect(direct.ok).toBe(true);
		const edgeMeshResult = createReceiverMesh({
			partitionGeneration: 'part-edge',
			coverageRevision: 'cov-edge',
			contactRevision: 'contact-edge',
			cells: [
				{
					leaf: makeReceiverLeaf({
						leafId: 'cell-a',
						bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
						chartId: 'chart-1',
						occurrencePath: '/floor',
						domainKey: 'v1-domain:/floor',
						component: 'comp-1',
					}),
					chartAreaScaleM2: 1,
				},
			],
		});
		if (!edgeMeshResult.ok) throw new Error(edgeMeshResult.reason);
		const edgeProvider = providerFor(fixture, {
			mesh: edgeMeshResult.mesh,
			field: makeRgbField(edgeMeshResult.mesh, { 'cell-a': [1, 2, 3] }),
		});
		const edgeHit = edgeProvider.query(makeFabricatedHit([1, 0, 0.5], '/floor'));
		expect(edgeHit).toMatchObject({ ok: true, cellId: 'cell-a' });
	});

	it('requires world-domain readback and rejects malformed structures without throwing', () => {
		const fixture = makeQProviderFixture();
		const hit = makeFabricatedHit([0.5, 0, 0.5], '/floor');
		const labReadback = { ...fixture.readback, domain: 'lab' as const };
		const lab = providerFor(fixture, { readback: labReadback });
		expect(lab.isAvailable()).toBe(false);
		expect(lab.query(hit)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'q-readback-domain-mismatch',
		});
		const malformedReadback = providerFor(fixture, { readback: {} });
		expect(malformedReadback.isAvailable()).toBe(false);
		expect(malformedReadback.query(hit)).toMatchObject({
			ok: false,
			status: 'invalid',
			reason: 'invalid-q-provider-config',
		});
		const malformedField = providerFor(fixture, { field: {} });
		expect(malformedField.query(hit)).toMatchObject({
			ok: false,
			status: 'invalid',
			reason: 'invalid-q-provider-config',
		});
		const malformedMesh = providerFor(fixture, { mesh: {} });
		expect(malformedMesh.query(hit)).toMatchObject({
			ok: false,
			status: 'invalid',
			reason: 'invalid-q-provider-config',
		});
	});

	it('marks provisional readback opt-in unqualified', () => {
		const fixture = makeQProviderFixture({ causticStatus: 'provisional' });
		const provider = providerFor(fixture, { allowProvisional: true });
		const result = provider.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'));
		expect(result).toMatchObject({ ok: true, qualified: false });
		if (result.ok) expect(result.labels).toContain('caustic-provisional-diagnostic');
	});

	it('matches real V1 optical material identities by their drawable UUID', () => {
		const fixture = makeQProviderFixture();
		const opticalMaterialId = JSON.stringify([
			fixture.fixture.binding.material,
			0,
			false,
			0,
			1,
			false,
			null,
		]);
		const binding = { ...fixture.fixture.binding, material: opticalMaterialId };
		const provider = createCausticQProvider({
			readback: fixture.readback,
			field: fixture.field,
			mesh: fixture.fixture.mesh,
			bindings: [binding],
			reflectance: new Map([[opticalMaterialId, { rho: [0.5, 0.5, 0.5] as const }]]),
			expected: fixture.expected,
		});
		const result = provider.query(makeFabricatedHit([0.5, 0, 0.5], '/floor'));
		expect(result).toMatchObject({ ok: true });
		if (result.ok) expect(result.patchKey).toBe('p-single');
	});
});
