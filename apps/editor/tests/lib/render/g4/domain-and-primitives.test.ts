import {
	encodeCanonicalElement,
	encodeCanonicalStringElement,
	encodeCanonicalTuple,
	freezeContract,
	joinCanonicalTuple,
	G4_IDENTITY_VERSION,
	safeMul,
	safeSum,
} from '$lib/render/g4/contract';
import {
	createAcceptedDomain,
	IMPLICIT_MATERIAL_GROUP,
	resolveHalfOpenScoreTie,
	type DomainPartition,
} from '$lib/render/g4/domain';
import {
	copyBytes,
	createBytePayload,
	readBytePayload,
	sameBytePayload,
	transferBytePayload,
	validateBytePayload,
} from '$lib/render/g4/payload';
import {
	acceptedSnapshotKey,
	evaluateFoundationReuse,
	sameSnapshotContentDigests,
	sameSnapshotCurrency,
} from '$lib/render/g4/snapshot';
import {
	applyGain,
	basisHasPowerChannel,
	G4_SPECTRAL_MAX_NM,
	G4_SPECTRAL_MIN_NM,
	readBasisLayout,
	resolveGain,
	validateSourceUnits,
} from '$lib/render/g4/units';
import { describe, expect, it } from 'vitest';
import {
	makeSnapshot,
	makeSurfaceAddress,
	MIRROR_X_MAT4,
	rgbOnlyBasis,
	rgbPlusPowerBasis,
} from './g4-fixtures';

describe('G4 primitives: canonical codec, hardened freeze and byte ownership', () => {
	it('encodes tuples without delimiter, null or type collisions', () => {
		expect(encodeCanonicalTuple(['a|b', 'c'])).not.toBe(encodeCanonicalTuple(['a', 'b|c']));
		expect(encodeCanonicalTuple([null])).not.toBe(encodeCanonicalTuple(['null']));
		expect(encodeCanonicalTuple([1])).not.toBe(encodeCanonicalTuple(['1']));
		expect(encodeCanonicalTuple(['a', ['b']])).not.toBe(encodeCanonicalTuple([['a'], 'b']));
		expect(encodeCanonicalTuple([-0])).toBe(encodeCanonicalTuple([0]));
		expect(encodeCanonicalTuple([{ b: 1, a: 2 }])).toBe(encodeCanonicalTuple([{ a: 2, b: 1 }]));
	});

	it('joins pre-encoded elements byte-identically to the tuple codec', () => {
		const longKey = JSON.stringify({ recipe: 'x"\\'.repeat(4000), n: [1, -0, null] });
		const tuples: unknown[][] = [
			[],
			['g4', longKey, 'p', [[1, 'a', null, { b: -0, a: [true] }]], []],
			[null, undefined, Number.NaN, 'null', [['nested']], { z: 1, y: { x: 'q' } }],
		];
		for (const tuple of tuples) {
			const elements = tuple.map((value) =>
				typeof value === 'string' ? encodeCanonicalStringElement(value) : encodeCanonicalElement(value),
			);
			expect(joinCanonicalTuple(elements)).toBe(encodeCanonicalTuple(tuple));
		}
		// The memo returns the same bytes on reuse and past its eviction limit.
		const first = encodeCanonicalStringElement(longKey);
		for (let i = 0; i < 40; i++) encodeCanonicalStringElement(`k${i}`);
		expect(encodeCanonicalStringElement(longKey)).toBe(first);
		expect(encodeCanonicalStringElement(longKey)).toBe(encodeCanonicalElement(longKey));
	});

	it('clones owned plain data and rejects borrowed views, collections and getters', () => {
		const original = { nested: { values: [1, 2, 3] } };
		const frozen = freezeContract(original);
		original.nested.values.push(999);
		expect(frozen.nested.values).toEqual([1, 2, 3]);
		expect(Object.isFrozen(frozen.nested.values)).toBe(true);

		expect(() => freezeContract({ buf: new Float32Array([1, 2]) })).toThrow();
		expect(() => freezeContract({ ab: new ArrayBuffer(8) })).toThrow();
		expect(() => freezeContract({ map: new Map([['a', 1]]) })).toThrow();
		expect(() => freezeContract({ set: new Set(['a']) })).toThrow();
		const withGetter = {};
		Object.defineProperty(withGetter, 'sneaky', { enumerable: true, get: () => Math.random() });
		expect(() => freezeContract(withGetter)).toThrow();
	});

	it('isolates OwnedBytePayload from input/output mutation and rejects forged wrappers', () => {
		const input = new Float32Array([1.25, 2.5]);
		const payload = createBytePayload('f32', input);
		input[0] = 999;

		const out1 = copyBytes(payload);
		expect(Array.from(new Float32Array(out1.buffer))).toEqual([1.25, 2.5]);
		out1[0] ^= 0xff;
		const out2 = copyBytes(payload);
		expect(Array.from(new Float32Array(out2.buffer))).toEqual([1.25, 2.5]);

		const transferred = transferBytePayload(payload);
		expect(sameBytePayload(payload, payload)).toBe(true);
		expect(sameBytePayload(payload, transferred)).toBe(false);
		expect(validateBytePayload(new Float32Array([1])).map((i) => i.code)).toContain(
			'borrowed-byte-payload',
		);
		const forged = Object.freeze({ ...payload });
		expect(readBytePayload(forged).ok).toBe(false);
	});

	it('checks safe arithmetic overflow and negative operands', () => {
		expect(safeMul(4, 5)).toEqual({ ok: true, value: 20 });
		expect(safeMul(Number.MAX_SAFE_INTEGER, 2)).toEqual({ ok: false, reason: 'unsafe-integer' });
		expect(safeMul(-1, 5)).toEqual({ ok: false, reason: 'negative-operand' });
		expect(safeSum([Number.MAX_SAFE_INTEGER, 1])).toEqual({ ok: false, reason: 'unsafe-integer' });
	});
});

describe('G4 units and linear basis layout', () => {
	it('pins 380-780nm bounds, keeps RGB+power as 4 channels and never infers watts', () => {
		expect([G4_SPECTRAL_MIN_NM, G4_SPECTRAL_MAX_NM]).toEqual([380, 780]);
		const rgbPower = rgbPlusPowerBasis();
		expect(rgbPower.dimension).toBe(4);
		expect(basisHasPowerChannel(rgbPower)).toBe(true);
		expect(basisHasPowerChannel(rgbOnlyBasis())).toBe(false);
		expect(
			readBasisLayout({
				layoutVersion: 1,
				dimension: 1,
				channels: [{ id: 'p', kind: 'power', signed: true, unit: 'W' }],
			}).ok,
		).toBe(false);
		expect(
			validateSourceUnits({
				kind: 'radiometric',
				powerUnit: 'W',
				spectrumScale: 1,
				powerConversion: 1,
				spectral: { kind: 'monochromatic', wavelengthNm: 800, modelVersion: 1 },
			}).map((i) => i.code),
		).toContain('wavelength-out-of-range');
	});

	it('recombines gains against frozen base gain cleanly', () => {
		expect(resolveGain(0, 3)).toEqual({ ok: true, value: { state: 'hidden', factor: 0 } });
		expect(applyGain(300, 2, 3)).toEqual({ ok: true, value: 200 });
		expect(applyGain(100, -1, 1).ok).toBe(false);
		expect(applyGain(100, 1, 0).ok).toBe(false);
	});
});

describe('G4 Authority 1: AcceptedDomain, half-open support, ABA and edit reuse', () => {
	it('resolves two distinct domains, half-open ties, group -1 vs 0 and triangle isolation', () => {
		const snapshot = makeSnapshot({
			participants: [
				{
					path: '/floor',
					meshRevision: 'mesh-v1',
					matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
					parity: 1,
					coverageDigest: 'cov-v1',
					descriptorKey: 'desc-floor',
				},
				{
					path: '/mirror-mesh',
					meshRevision: 'mesh-v2',
					matrix: [...MIRROR_X_MAT4],
					parity: -1,
					coverageDigest: 'cov-v1',
					descriptorKey: 'desc-mirror',
				},
			],
		});
		const partition: DomainPartition = {
			identityVersion: G4_IDENTITY_VERSION,
			partitionGeneration: 'part-2dom',
			snapshotKey: acceptedSnapshotKey(snapshot),
			coverageRevision: 'cov-rev-1',
			contactRevision: 'contact-rev-1',
			leaves: [
				{
					leafId: 'left',
					domainKey: 'dom-1',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 0, uMax: 0.5, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
				{
					leafId: 'right',
					domainKey: 'dom-1',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 0.5, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
				{
					leafId: 'uncertain-leaf',
					domainKey: 'dom-1',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 0.5,
					supportErrorM2: 0.5,
					coverageStatus: 'uncertain',
				},
				{
					leafId: 'bary-implicit',
					domainKey: 'dom-2',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: {
						kind: 'triangle-barycentric',
						activeRange: 0,
						group: IMPLICIT_MATERIAL_GROUP,
						triangle: 4,
					},
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 0.5,
					coveredAreaM2: 0.5,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
				{
					leafId: 'bary-group0',
					domainKey: 'dom-2',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 'triangle-barycentric', activeRange: 0, group: 0, triangle: 4 },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 0.5,
					coveredAreaM2: 0.5,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
			],
		};
		const domain = createAcceptedDomain(snapshot, partition);

		// Multi-domain requires explicit domainKey.
		const ambiguous = domain.resolvePoint(makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.5, v: 0.5 } }));
		expect(ambiguous.ok).toBe(false);
		if (!ambiguous.ok) expect(ambiguous.reason).toBe('ambiguous-domain');

		// Exact half-open boundary u = 0.5 belongs strictly to 'right', never 'left'.
		const atBoundary = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.5, v: 0.5 } }),
			'dom-1',
		);
		expect(atBoundary.ok).toBe(true);
		if (atBoundary.ok) expect(atBoundary.support.leafId).toBe('right');

		// Uncertain support refuses density division.
		const uncertain = domain.resolvePoint(
			makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 1.2, v: 0.5 } }),
			'dom-1',
		);
		expect(uncertain.ok).toBe(false);
		if (!uncertain.ok) expect(uncertain.reason).toBe('ineligible-support');

		// Implicit group -1 is strictly distinct from explicit group 0, and triangle 5 cannot match triangle 4.
		const implicitRes = domain.resolvePoint(
			makeSurfaceAddress({
				group: IMPLICIT_MATERIAL_GROUP,
				triangle: 4,
				chart: { kind: 'triangle-barycentric', barycentric: [0.25, 0.25, 0.5] },
			}),
			'dom-2',
		);
		const group0Res = domain.resolvePoint(
			makeSurfaceAddress({
				group: 0,
				triangle: 4,
				chart: { kind: 'triangle-barycentric', barycentric: [0.25, 0.25, 0.5] },
			}),
			'dom-2',
		);
		const wrongTriangle = domain.resolvePoint(
			makeSurfaceAddress({
				group: 0,
				triangle: 5,
				chart: { kind: 'triangle-barycentric', barycentric: [0.25, 0.25, 0.5] },
			}),
			'dom-2',
		);
		expect(implicitRes.ok && implicitRes.support.leafId).toBe('bary-implicit');
		expect(group0Res.ok && group0Res.support.leafId).toBe('bary-group0');
		expect(wrongTriangle.ok).toBe(false);

		// Different side or component never crosses a physical break even with coincident chart coords.
		const backSide = domain.resolvePoint(
			makeSurfaceAddress({
				side: 'back',
				chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 },
			}),
			'dom-1',
		);
		expect(backSide.ok).toBe(false);

		// Same-chart continuity across triangles in s1-chart succeeds.
		const nextTriSameChart = domain.resolvePoint(
			makeSurfaceAddress({
				triangle: 99,
				chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 },
			}),
			'dom-1',
		);
		expect(nextTriSameChart.ok && nextTriSameChart.support.leafId).toBe('left');

		// 1D half-open tie rule independent of input order.
		const tie = resolveHalfOpenScoreTie(
			[
				{ leafId: 'b', domainKey: 'd', start: 0.5, end: 1.0 },
				{ leafId: 'a', domainKey: 'd', start: 0.0, end: 0.5 },
			],
			0.5,
			'd',
		);
		expect(tie.ok && tie.value?.leafId).toBe('b');
	});

	it('never confers install currency from equal content digests after ABA and withholds absent proofs', () => {
		const s1 = makeSnapshot({ epoch: { project: 'proj-1', source: 1, assets: 1, acceptance: 1 } });
		const sAba = makeSnapshot({ epoch: { project: 'proj-1', source: 1, assets: 1, acceptance: 3 } });
		expect(sameSnapshotContentDigests(s1, sAba)).toBe(true);
		expect(sameSnapshotCurrency(s1, sAba)).toBe(false);

		const camDecisions = evaluateFoundationReuse('camera-or-exposure');
		expect(camDecisions.find((d) => d.artifact === 'incident-measure')?.outcome).toBe('reusable');
		expect(camDecisions.find((d) => d.artifact === 'view-dependent-state')?.outcome).toBe(
			'invalidated',
		);

		// Absent proof defaults to withholding and invalidates misses.
		const optNoProof = evaluateFoundationReuse('optical-dependency-edit');
		const measureNoProof = optNoProof.find((d) => d.artifact === 'incident-measure')!;
		expect(measureNoProof.outcome).toBe('withheld');
		expect(measureNoProof.invalidatesMisses).toBe(true);

		// Verified edit-scoped proof enables reuse ONLY for the matching edit and dependency keys.
		const proof = {
			change: 'optical-dependency-edit' as const,
			artifact: 'incident-measure' as const,
			editId: 'edit-42',
			priorDependencyKey: 'dep-1',
			currentDependencyKey: 'dep-2',
			artifactKey: 'measure-gen-1',
			verified: true as const,
		};
		const optWithProof = evaluateFoundationReuse('optical-dependency-edit', {
			editId: 'edit-42',
			priorDependencyKey: 'dep-1',
			currentDependencyKey: 'dep-2',
			artifactKeys: { 'incident-measure': 'measure-gen-1' },
			proofs: [proof],
		});
		expect(optWithProof.find((d) => d.artifact === 'incident-measure')?.outcome).toBe('reusable');

		// Proof from another edit cannot be replayed.
		const wrongEdit = evaluateFoundationReuse('optical-dependency-edit', {
			editId: 'edit-99',
			priorDependencyKey: 'dep-1',
			currentDependencyKey: 'dep-2',
			artifactKeys: { 'incident-measure': 'measure-gen-1' },
			proofs: [proof],
		});
		expect(wrongEdit.find((d) => d.artifact === 'incident-measure')?.outcome).toBe('withheld');

		// ABA always requires fresh authority.
		const aba = evaluateFoundationReuse('undo-or-aba');
		expect(aba.every((d) => d.outcome === 'invalidated' && d.requiresFreshAuthority)).toBe(true);
	});
});
