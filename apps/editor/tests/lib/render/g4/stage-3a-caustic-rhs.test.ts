/**
 * G4 Stage 3a · Q-only caustic RHS restriction witnesses.
 *
 * Covers product-before-average on unequal cells inside one D1 patch,
 * factor-of-N/gain rescaling without retrace, and fail-closed admission
 * (provisional, collapsed bound, stale identity, unit mismatch, non-finite /
 * negative irradiance, corrupt/NaN pages, over-ceiling pre-allocation and
 * external release).
 */
import { describe, expect, it } from 'vitest';
import { G4_SPECTRAL_VERSION } from '$lib/render/g4/contract';
import {
	buildCausticQOnlyRhs,
	buildCausticQOnlyRhsFromPackedPages,
	causticRhsToDiffuseRequest,
	rescaleReconstructedFieldGains,
} from '$lib/render/g4/caustic-rhs';
import {
	createCausticPageStaging,
	createCausticRhsResident,
} from '$lib/render/g4/caustic-resident';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { acceptedSnapshotKey, createAcceptedSnapshot } from '$lib/render/g4/snapshot';
import type { SourceUnits } from '$lib/render/g4/units';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { radiometricRgbUnits, HALL_TRIAL_CEILINGS, makeSnapshot } from './g4-fixtures';
import {
	corruptPageByte,
	IDENTITY,
	makePackedPages,
	makeRgbField,
	makeSyntheticCausticFixture,
	tamperPagePayload,
} from './stage-3a-fixtures';

function inputFor(
	fixture: ReturnType<typeof makeSyntheticCausticFixture>,
	valuesByCell: Readonly<Record<string, readonly number[]>>,
	options: Parameters<typeof makeRgbField>[2] & {
		readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
		readonly allowProvisional?: boolean;
		readonly diagnosticOptIn?: boolean;
		readonly certifiedBounds?: {
			readonly maxCollapsedFraction?: number;
			readonly maxInheritedCountFraction?: number;
		};
		readonly expectedChannelUnits?: readonly string[];
		readonly sourceUnits?: SourceUnits;
		readonly expectedSourceUnits?: SourceUnits;
		readonly identity?: typeof IDENTITY;
		readonly expected?: typeof IDENTITY;
		readonly bindings?: ReturnType<typeof makeSyntheticCausticFixture>['binding'][];
		readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	} = {},
) {
	return {
		mesh: fixture.mesh,
		field: makeRgbField(fixture.mesh, valuesByCell, options),
		set: fixture.set,
		bindings: options.bindings ?? [fixture.binding],
		reflectance: fixture.reflectance,
		identity: options.identity ?? fixture.identity,
		expected: options.expected ?? fixture.expected,
		...(options.responseByCell ? { responseByCell: options.responseByCell } : {}),
		...(options.allowProvisional !== undefined ? { allowProvisional: options.allowProvisional } : {}),
		...(options.diagnosticOptIn !== undefined ? { diagnosticOptIn: options.diagnosticOptIn } : {}),
		...(options.certifiedBounds ? { certifiedBounds: options.certifiedBounds } : {}),
		...(options.expectedChannelUnits ? { expectedChannelUnits: options.expectedChannelUnits } : {}),
		...(options.sourceUnits ? { sourceUnits: options.sourceUnits } : {}),
		...(options.expectedSourceUnits ? { expectedSourceUnits: options.expectedSourceUnits } : {}),
		...(options.isLive ? { isLive: options.isLive } : {}),
	};
}

const VALUES = {
	'cell-a': [1, 2, 3],
	'cell-b': [3, 6, 9],
} as const;

describe('G4 Stage 3a Q-only caustic RHS restriction', () => {
	it('multiplies f·ρ per cell before footprint averaging (not mean(f)·mean(ρ))', () => {
		const fixture = makeSyntheticCausticFixture();
		const result = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell: {
					'cell-a': [0.1, 0.2, 0.3],
					'cell-b': [0.9, 0.8, 0.7],
				},
			}),
		);
		expect(result.ok, result.ok ? '' : `${result.reason}: ${result.message}`).toBe(true);
		if (!result.ok) return;
		expect(result.status).toBe('qualified');
		expect(result.patchKeys).toEqual(['p-single']);
		// A_jC = 1 and 3, A_j = 4.
		expect(result.rhs[0]).toBeCloseTo((1 * 1 * 0.1 + 3 * 3 * 0.9) / 4, 12); // 2.05
		expect(result.rhs[1]).toBeCloseTo((1 * 2 * 0.2 + 3 * 6 * 0.8) / 4, 12); // 3.7
		expect(result.rhs[2]).toBeCloseTo((1 * 3 * 0.3 + 3 * 9 * 0.7) / 4, 12); // 4.95
		// Naive mean(f)·mean(ρ) is measurably different: 1.75, 3.25, 4.5.
		expect(result.naiveProduct[0]).toBeCloseTo(1.75, 12);
		expect(result.naiveProduct[1]).toBeCloseTo(3.25, 12);
		expect(result.naiveProduct[2]).toBeCloseTo(4.5, 12);
		expect(result.restrictionDifference[0]).toBeCloseTo(0.3, 12);
		expect(result.restrictionDifference[1]).toBeCloseTo(0.45, 12);
		expect(result.restrictionDifference[2]).toBeCloseTo(0.45, 12);
		expect(Math.abs(result.restrictionDifference[0]!)).toBeGreaterThan(0.1);
		// Incident irradiance is the unreflected area-weighted mean.
		expect(result.incident[0]).toBeCloseTo((1 * 1 + 3 * 3) / 4, 12);
		expect(result.incident[1]).toBeCloseTo((1 * 2 + 3 * 6) / 4, 12);
		expect(result.incident[2]).toBeCloseTo((1 * 3 + 3 * 9) / 4, 12);
		expect(result.provenance.totalFluxRelativeError).not.toBeNull();
		for (const error of result.provenance.totalFluxRelativeError ?? [])
			expect(error).toBeLessThan(1e-12);
	});

	it('refuses provisional fields by default and never labels diagnostic opt-in qualified', () => {
		const fixture = makeSyntheticCausticFixture();
		const refused = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, { status: 'provisional', responseByCell: { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] } }),
		);
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe('provisional-field-not-permitted');
		const diagnostic = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				status: 'provisional',
				allowProvisional: true,
				diagnosticOptIn: true,
				responseByCell: { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] },
			}),
		);
		expect(diagnostic.ok).toBe(true);
		if (!diagnostic.ok) return;
		expect(diagnostic.status).toBe('provisional');
		expect(diagnostic.status).not.toBe('qualified');
		expect(diagnostic.provenance.diagnosticOptIn).toBe(true);
		const request = causticRhsToDiffuseRequest(diagnostic);
		expect(request.status).toBe('provisional');
		expect(request.allowProvisional).toBe(true);
	});

	it('withholds collapsed/inherited history without a certified bound (replay-required)', () => {
		const fixture = makeSyntheticCausticFixture();
		const collapsed = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				collapsedHistoryFraction: 0.25,
				responseByCell: { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] },
			}),
		);
		expect(collapsed.ok).toBe(false);
		if (!collapsed.ok) expect(collapsed.reason).toBe('replay-required');
		const inherited = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				maxInheritedCountFraction: 0.5,
				responseByCell: { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] },
			}),
		);
		expect(inherited.ok).toBe(false);
		if (!inherited.ok) expect(inherited.reason).toBe('replay-required');
		const bounded = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				collapsedHistoryFraction: 0.25,
				certifiedBounds: { maxCollapsedFraction: 0.3 },
				responseByCell: { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] },
			}),
		);
		expect(bounded.ok).toBe(true);
		if (bounded.ok) expect(bounded.provenance.labels).toContain('collapsed-history-bounded');
	});

	it('withholds every stale identity field', () => {
		const fixture = makeSyntheticCausticFixture();
		const responseByCell = { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] };
		const mutations: [keyof typeof IDENTITY, string][] = [
			['snapshotKey', 'snapshot-key-mismatch'],
			['partitionGeneration', 'partition-generation-mismatch'],
			['coverageRevision', 'coverage-revision-mismatch'],
			['contactRevision', 'contact-revision-mismatch'],
			['basisKey', 'basis-key-mismatch'],
		];
		for (const [field, reason] of mutations) {
			const stale = { ...IDENTITY, [field]: `${IDENTITY[field]}-stale` };
			const result = buildCausticQOnlyRhs(
				inputFor(fixture, VALUES, { identity: stale, expected: IDENTITY, responseByCell }),
			);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.reason).toBe(reason);
		}
	});

	it('withholds incompatible channel or source units', () => {
		const fixture = makeSyntheticCausticFixture();
		const responseByCell = { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] };
		const channelMismatch = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell,
				channelUnits: ['W', 'W', 'W'],
				expectedChannelUnits: ['rgb', 'rgb', 'rgb'],
			}),
		);
		expect(channelMismatch.ok).toBe(false);
		if (!channelMismatch.ok) expect(channelMismatch.reason).toBe('unit-mismatch');
		const photometric: SourceUnits = {
			kind: 'photometric',
			powerUnit: 'lm',
			observer: 'cie-1931-2deg',
			efficacyLmPerW: 683,
			spectrumScale: 1,
			powerConversion: 1,
			spectral: { kind: 'rgb', space: 'linear-rec709', modelVersion: G4_SPECTRAL_VERSION },
		};
		const sourceMismatch = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell,
				sourceUnits: photometric,
				expectedSourceUnits: radiometricRgbUnits(),
			}),
		);
		expect(sourceMismatch.ok).toBe(false);
		if (!sourceMismatch.ok) expect(sourceMismatch.reason).toBe('unit-mismatch');
	});

	it('withholds non-finite or negative nonnegative-channel irradiance', () => {
		const fixture = makeSyntheticCausticFixture();
		const responseByCell = { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] };
		const nan = buildCausticQOnlyRhs(
			inputFor(fixture, { 'cell-a': [1, Number.NaN, 3], 'cell-b': [3, 6, 9] }, { responseByCell }),
		);
		expect(nan.ok).toBe(false);
		if (!nan.ok) expect(nan.reason).toBe('non-finite-caustic-field');
		const negative = buildCausticQOnlyRhs(
			inputFor(fixture, { 'cell-a': [1, -2, 3], 'cell-b': [3, 6, 9] }, { responseByCell }),
		);
		expect(negative.ok).toBe(false);
		if (!negative.ok) expect(negative.reason).toBe('negative-caustic-irradiance');
		const negativeResponse = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell: { 'cell-a': [0.2, -0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] },
			}),
		);
		expect(negativeResponse.ok).toBe(false);
		if (!negativeResponse.ok) expect(negativeResponse.reason).toBe('invalid-cell-response');
	});

	it('decodes packed pages and withholds corrupt, NaN-injected or field-key-mismatched pages', () => {
		const fixture = makeSyntheticCausticFixture();
		const field = makeRgbField(fixture.mesh, VALUES);
		const pages = makePackedPages(field, { fieldKey: 'field-3a' });
		const common = {
			mesh: fixture.mesh,
			set: fixture.set,
			bindings: [fixture.binding],
			reflectance: fixture.reflectance,
			responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
			identity: fixture.identity,
			expected: fixture.expected,
			expectedFieldKey: 'field-3a',
			fieldStatus: 'measured' as const,
			collapsedHistoryFraction: 0,
			maxInheritedCountFraction: 0,
		};
		const decoded = buildCausticQOnlyRhsFromPackedPages({
			...common,
			pages: pages.map((page) => page.bytes),
		});
		expect(decoded.ok, decoded.ok ? '' : `${decoded.reason}: ${decoded.message}`).toBe(true);
		if (decoded.ok) expect(decoded.rhs[0]).toBeCloseTo(2.05, 5);
		const corrupt = buildCausticQOnlyRhsFromPackedPages({
			...common,
			pages: [corruptPageByte(pages[0]!)],
		});
		expect(corrupt.ok).toBe(false);
		if (!corrupt.ok) expect(corrupt.reason).toContain('corrupt-page');
		const nan = buildCausticQOnlyRhsFromPackedPages({
			...common,
			pages: [tamperPagePayload(pages[0]!, 0, 0, Number.NaN)],
		});
		expect(nan.ok).toBe(false);
		if (!nan.ok) expect(nan.reason).toMatch(/corrupt-page|non-finite-caustic-field/);
		const wrongKey = buildCausticQOnlyRhsFromPackedPages({
			...common,
			expectedFieldKey: 'other-field',
			pages: pages.map((page) => page.bytes),
		});
		expect(wrongKey.ok).toBe(false);
		if (!wrongKey.ok) expect(wrongKey.reason).toBe('field-key-mismatch');
	});

	it('withholds provisional or collapsed/inherited packed-page provenance unless opted in or bounded', () => {
		const fixture = makeSyntheticCausticFixture();
		const field = makeRgbField(fixture.mesh, VALUES);
		const pages = makePackedPages(field, { fieldKey: 'field-3a' }).map((page) => page.bytes);
		const common = {
			mesh: fixture.mesh,
			set: fixture.set,
			bindings: [fixture.binding],
			reflectance: fixture.reflectance,
			responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
			identity: fixture.identity,
			expected: fixture.expected,
			expectedFieldKey: 'field-3a',
			pages,
			fieldStatus: 'measured' as const,
			collapsedHistoryFraction: 0,
			maxInheritedCountFraction: 0,
		};
		const provisional = buildCausticQOnlyRhsFromPackedPages({
			...common,
			fieldStatus: 'provisional',
		});
		expect(provisional.ok).toBe(false);
		if (!provisional.ok) expect(provisional.reason).toBe('provisional-field-not-permitted');
		const optedIn = buildCausticQOnlyRhsFromPackedPages({
			...common,
			fieldStatus: 'provisional',
			allowProvisional: true,
			diagnosticOptIn: true,
		});
		expect(optedIn.ok).toBe(true);
		if (optedIn.ok) {
			expect(optedIn.status).toBe('provisional');
			expect(optedIn.provenance.fieldStatus).toBe('provisional');
			expect(optedIn.provenance.diagnosticOptIn).toBe(true);
		}
		const collapsed = buildCausticQOnlyRhsFromPackedPages({
			...common,
			collapsedHistoryFraction: 0.25,
		});
		expect(collapsed.ok).toBe(false);
		if (!collapsed.ok) expect(collapsed.reason).toBe('replay-required');
		const collapsedBounded = buildCausticQOnlyRhsFromPackedPages({
			...common,
			collapsedHistoryFraction: 0.25,
			certifiedBounds: { maxCollapsedFraction: 0.25 },
		});
		expect(collapsedBounded.ok).toBe(true);
		if (collapsedBounded.ok) {
			expect(collapsedBounded.provenance.collapsedHistoryFraction).toBe(0.25);
			expect(collapsedBounded.provenance.labels).toContain('collapsed-history-bounded');
		}
		const inherited = buildCausticQOnlyRhsFromPackedPages({
			...common,
			maxInheritedCountFraction: 0.5,
		});
		expect(inherited.ok).toBe(false);
		if (!inherited.ok) expect(inherited.reason).toBe('replay-required');
		const inheritedBounded = buildCausticQOnlyRhsFromPackedPages({
			...common,
			maxInheritedCountFraction: 0.5,
			certifiedBounds: { maxInheritedCountFraction: 0.5 },
		});
		expect(inheritedBounded.ok).toBe(true);
		if (inheritedBounded.ok) {
			expect(inheritedBounded.provenance.maxInheritedCountFraction).toBe(0.5);
			expect(inheritedBounded.provenance.labels).toContain('inherited-history-bounded');
		}
	});

	it('rescales per-source gains linearly without retrace including hidden and reactivated sources', () => {
		const fixture = makeSyntheticCausticFixture();
		const field = makeRgbField(fixture.mesh, VALUES, {
			baseGains: { A: 3 },
			perSourceValues: {
				'cell-a': { A: [1, 2, 3] },
				'cell-b': { A: [3, 6, 9] },
			},
		});
		const responseByCell = { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] };
		const base = buildCausticQOnlyRhs(inputFor(fixture, VALUES, { responseByCell }));
		expect(base.ok).toBe(true);
		if (!base.ok) return;
		const doubledField = rescaleReconstructedFieldGains({ field, gains: { A: 6 } });
		expect(doubledField.ok).toBe(true);
		if (!doubledField.ok) return;
		const doubled = buildCausticQOnlyRhs({
			mesh: fixture.mesh,
			field: doubledField.field,
			set: fixture.set,
			bindings: [fixture.binding],
			reflectance: fixture.reflectance,
			responseByCell,
			identity: fixture.identity,
			expected: fixture.expected,
		});
		expect(doubled.ok).toBe(true);
		if (!doubled.ok) return;
		for (let i = 0; i < 3; i++) expect(doubled.rhs[i]!).toBeCloseTo(base.rhs[i]! * 2, 10);
		const hiddenField = rescaleReconstructedFieldGains({ field, gains: { A: 0 } });
		expect(hiddenField.ok).toBe(true);
		if (!hiddenField.ok) return;
		expect(hiddenField.field.cells['cell-a']!.combinedValues).toEqual([0, 0, 0]);
		const hidden = buildCausticQOnlyRhs({
			mesh: fixture.mesh,
			field: hiddenField.field,
			set: fixture.set,
			bindings: [fixture.binding],
			reflectance: fixture.reflectance,
			responseByCell,
			identity: fixture.identity,
			expected: fixture.expected,
		});
		expect(hidden.ok).toBe(true);
		if (hidden.ok) expect([...hidden.rhs].every((value) => value === 0)).toBe(true);
		const reactivatedField = rescaleReconstructedFieldGains({ field, gains: { A: 3 } });
		expect(reactivatedField.ok).toBe(true);
		if (!reactivatedField.ok) return;
		expect(reactivatedField.field.cells['cell-a']!.combinedValues).toEqual([1, 2, 3]);
	});

	it('re-restricts albedo edits from the same packed pages without retracing roots', () => {
		const fixture = makeSyntheticCausticFixture();
		const field = makeRgbField(fixture.mesh, VALUES);
		const pages = makePackedPages(field, { fieldKey: 'field-albedo' }).map((page) => page.bytes);
		const base = {
			mesh: fixture.mesh,
			set: fixture.set,
			bindings: [fixture.binding],
			reflectance: fixture.reflectance,
			identity: fixture.identity,
			expected: fixture.expected,
			expectedFieldKey: 'field-albedo',
			pages,
			fieldStatus: 'measured' as const,
			collapsedHistoryFraction: 0,
			maxInheritedCountFraction: 0,
		};
		const low = buildCausticQOnlyRhsFromPackedPages({
			...base,
			responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.2, 0.2, 0.2] },
		});
		const high = buildCausticQOnlyRhsFromPackedPages({
			...base,
			responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
		});
		expect(low.ok && high.ok).toBe(true);
		if (!low.ok || !high.ok) return;
		// Incident field is unchanged; only f·ρ changes.
		for (let i = 0; i < 3; i++) expect(high.incident[i]!).toBeCloseTo(low.incident[i]!, 12);
		expect(high.rhs[0]! / low.rhs[0]!).toBeCloseTo(2.05 / ((1 * 0.1 + 3 * 3 * 0.2) / 4), 5);
		// No pages were mutated by either restriction pass.
		const reread = buildCausticQOnlyRhsFromPackedPages({ ...base });
		expect(reread.ok).toBe(true);
		if (reread.ok) expect(reread.incident[0]).toBeCloseTo(2.5, 5);
	});

	it('refuses over-ceiling resident allocation before allocating buffers', () => {
		const fixture = makeSyntheticCausticFixture();
		const result = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const capacity = createOpticalCapacity();
		capacity.setLimits({ cpu: 64, gpu: 0 });
		const ownership = createOwnershipLedger(makeSnapshot(), HALL_TRIAL_CEILINGS);
		const admitted = createCausticRhsResident({
			capacity,
			ownership,
			snapshot: makeSnapshot(),
			result,
		});
		expect(admitted.ok).toBe(false);
		if (!admitted.ok) expect(admitted.reason).toBe('allocation-refused');
		expect(capacity.stats().used.cpu).toBe(0);
		expect(capacity.stats().reservations).toBe(0);
		expect(ownership.getStatus().residentHoldingCount).toBe(0);
	});

	it('external releaseResident and snapshot advance synchronously clear buffers and fail closed', () => {
		const fixture = makeSyntheticCausticFixture();
		const result = buildCausticQOnlyRhs(
			inputFor(fixture, VALUES, {
				responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
			}),
		);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		const capacity = createOpticalCapacity();
		const snapshot = makeSnapshot();
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const admitted = createCausticRhsResident({
			capacity,
			ownership,
			snapshot,
			result,
		});
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const resident = admitted.resident;
		const read = resident.getRhs();
		expect(read.ok).toBe(true);
		if (!read.ok) return;
		const rhsRef = read.rhs;
		expect(rhsRef[0]).toBeGreaterThan(0);
		expect(capacity.stats().used.cpu).toBe(resident.reservedBytes);
		expect(ownership.getStatus().residentHoldingCount).toBe(1);
		const released = ownership.releaseResident(resident.handle);
		expect(released.ok).toBe(true);
		expect([...rhsRef].every((value) => value === 0)).toBe(true);
		const after = resident.getRhs();
		expect(after.ok).toBe(false);
		if (!after.ok) expect(after.reason).toBe('store-released');
		expect(resident.getStatus().typedArrayBytes).toBe(0);
		expect(resident.getStatus().ledgerBytes).toBe(0);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });

		const admitted2 = createCausticRhsResident({
			capacity,
			ownership,
			snapshot,
			result,
		});
		expect(admitted2.ok).toBe(true);
		if (!admitted2.ok) return;
		const nextSnapshot = createAcceptedSnapshot({
			...snapshot,
			acceptedRevision: { projectId: 'proj-1', revisionId: 'rev-2' },
		});
		ownership.advanceSnapshot(nextSnapshot);
		// Snapshot advance releases eagerly, before any lazy read or status call.
		expect(admitted2.resident.getStatus().typedArrayBytes).toBe(0);
		expect(admitted2.resident.getStatus().ledgerBytes).toBe(0);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		const stale = admitted2.resident.getRhs();
		expect(stale.ok).toBe(false);
		if (!stale.ok) expect(stale.reason).toBe('snapshot-released');
		expect(admitted2.resident.getStatus().typedArrayBytes).toBe(0);
	});

	it('stages packed pages with pre-allocation admission and clears on external release', () => {
		const fixture = makeSyntheticCausticFixture();
		const field = makeRgbField(fixture.mesh, VALUES);
		const pages = makePackedPages(field, { fieldKey: 'field-3a' });
		const capacity = createOpticalCapacity();
		const snapshot = makeSnapshot();
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const admitted = createCausticPageStaging({
			capacity,
			ownership,
			snapshot,
			pages: pages.map((page) => page.bytes),
		});
		expect(admitted.ok).toBe(true);
		if (!admitted.ok) return;
		const staging = admitted.staging;
		const pageRead = staging.getPages();
		expect(pageRead.ok).toBe(true);
		const decoded = staging.decode();
		expect(decoded.ok).toBe(true);
		if (decoded.ok) expect(decoded.fieldKey).toBe('field-3a');
		expect(capacity.stats().used.cpu).toBe(staging.reservedBytes);
		ownership.releaseResident(staging.handle);
		expect(staging.getPages().ok).toBe(false);
		expect(staging.getStatus().typedArrayBytes).toBe(0);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		const tiny = createOpticalCapacity();
		tiny.setLimits({ cpu: 8, gpu: 0 });
		const refused = createCausticPageStaging({
			capacity: tiny,
			ownership: createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS),
			snapshot,
			pages: pages.map((page) => page.bytes),
		});
		expect(refused.ok).toBe(false);
		expect(tiny.stats().used.cpu).toBe(0);
	});
});
