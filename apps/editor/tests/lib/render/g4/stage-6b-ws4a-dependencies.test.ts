/**
 * G4 Stage 6b WS4a · dependency proofs for retained products and receiver
 * geometry, and lifecycle transition classification.
 */
import { describe, expect, it } from 'vitest';
import {
	bindCausticOutcomeDependencies,
	bindCausticProductDependencies,
	bindReceiverGeometryDependencies,
	causticTransportKey,
	causticTransportScope,
	classifyLifecycleTransition,
	proveCausticProductReuse,
	proveReceiverGeometryReuse,
	receiverGeometryKey,
	type CausticTransportDependencies,
	type ReceiverGeometryDependencies,
} from '$lib/render/g4/lifecycle-dependencies';

function caustic(overrides: Partial<CausticTransportDependencies> = {}): CausticTransportDependencies {
	return {
		epoch: 'p:0:0:1',
		capture: 'capture-a',
		route: 'd1-coupled',
		sources: 'sun',
		shading: 'shading-a',
		...overrides,
	};
}

function geometry(overrides: Partial<ReceiverGeometryDependencies> = {}): ReceiverGeometryDependencies {
	return {
		epoch: 'p:0:0:1',
		sceneDigest: 'digest-a',
		patchSizeM: 0.5,
		cellSizeM: 0.25,
		maxLeaves: 256,
		...overrides,
	};
}

describe('caustic physical product dependency proofs', () => {
	it('keeps the stored revision shape [scope, sources, shading] with the route in scope', () => {
		const deps = caustic();
		expect(causticTransportScope(deps)).toBe(
			JSON.stringify(['p:0:0:1', 'capture-a', 'd1-coupled']),
		);
		const parsed = JSON.parse(causticTransportKey(deps)) as unknown[];
		expect(parsed).toHaveLength(3);
		expect(JSON.parse(parsed[0] as string)).toEqual(['p:0:0:1', 'capture-a', 'd1-coupled']);
		expect(parsed[1]).toBe('sun');
		expect(parsed[2]).toBe('shading-a');
	});

	it('binds a retained refused outcome to the same physical dependency key', () => {
		const deps = caustic();
		const bound = bindCausticOutcomeDependencies(deps);
		expect(bound).toMatchObject({
			contract: 'g4-lifecycle-dependencies/v1',
			artifact: 'caustic-product',
			outcome: 'reusable',
			reason: 'refusal-bound-to-dependencies',
			matched: ['epoch', 'capture', 'route', 'sources', 'shading'],
			changed: [],
		});
		const proof = proveCausticProductReuse({ key: bound.key, dependencies: deps }, deps);
		expect(proof.outcome).toBe('reusable');
	});

	it('proves reuse when every physical dependency is unchanged', () => {
		const deps = caustic();
		const bound = bindCausticProductDependencies(deps);
		expect(bound.outcome).toBe('reusable');
		expect(bound.changed).toEqual([]);
		const proof = proveCausticProductReuse({ key: bound.key, dependencies: deps }, deps);
		expect(proof.outcome).toBe('reusable');
		expect(proof.changed).toEqual([]);
		expect(proof.proof).toMatchObject({
			artifact: 'caustic-product',
			verified: true,
			matched: ['epoch', 'capture', 'route', 'sources', 'shading'],
			reason: 'unchanged-physical-dependencies',
		});
	});

	it('invalidates and names each changed physical dependency', () => {
		const base = caustic();
		const prior = { key: causticTransportKey(base), dependencies: base };
		const cases: [keyof CausticTransportDependencies, CausticTransportDependencies][] = [
			['epoch', caustic({ epoch: 'p:0:0:2' })],
			['capture', caustic({ capture: 'capture-b' })],
			['route', caustic({ route: 'studio-no-d1' })],
			['sources', caustic({ sources: 'sun@5' })],
			['shading', caustic({ shading: 'shading-b' })],
		];
		for (const [field, next] of cases) {
			const result = proveCausticProductReuse(prior, next);
			expect(result.outcome, field).toBe('invalidate');
			expect(result.changed, field).toEqual([field]);
			expect(result.proof.matched).not.toContain(field);
			expect(result.proof.reason).toBe(`changed:${field}`);
		}
	});

	it('invalidates a missing, malformed or unverifiable prior proof', () => {
		const deps = caustic();
		const missing = proveCausticProductReuse(null, deps);
		expect(missing.outcome).toBe('invalidate');
		expect(missing.proof.reason).toBe('no-retained-product');

		const malformed = proveCausticProductReuse(
			{ key: 'x', dependencies: deps },
			caustic({ sources: '' }),
		);
		expect(malformed.outcome).toBe('invalidate');
		expect(malformed.proof.reason).toBe('malformed-dependency');

		const mismatch = proveCausticProductReuse(
			{ key: causticTransportKey(caustic({ sources: 'other' })), dependencies: deps },
			deps,
		);
		expect(mismatch.outcome).toBe('invalidate');
		expect(mismatch.proof.reason).toBe('unverified-prior-proof');
	});

	it('invalidates a key-only prior proof when dependencies are missing', () => {
		const deps = caustic();
		const result = proveCausticProductReuse({ key: causticTransportKey(deps) }, deps);
		expect(result.outcome).toBe('invalidate');
		expect(result.proof).toMatchObject({
			outcome: 'invalidate',
			reason: 'unverified-prior-proof',
			verified: false,
			matched: [],
		});
		expect(result.changed).toEqual(['epoch', 'capture', 'route', 'sources', 'shading']);
	});

	it('fails closed when caustic bind helpers receive malformed dependencies', () => {
		const invalid = { ...caustic(), sources: '' };
		for (const [bind, reason] of [
			[bindCausticProductDependencies, 'published-bound-to-dependencies'],
			[bindCausticOutcomeDependencies, 'refusal-bound-to-dependencies'],
		] as const) {
			const proof = bind(invalid);
			expect(proof).toMatchObject({
				artifact: 'caustic-product',
				outcome: 'invalidate',
				reason: 'malformed-dependency',
				verified: false,
				matched: [],
			});
			expect(proof.changed).toEqual(['epoch', 'capture', 'route', 'sources', 'shading']);
			expect(proof.reason).not.toBe(reason);
		}
		expect(
			bindCausticProductDependencies(caustic({ route: 'invalid' as never })).reason,
		).toBe('malformed-dependency');
		expect(
			bindCausticOutcomeDependencies(null as unknown as CausticTransportDependencies).reason,
		).toBe('malformed-dependency');
	});
});

describe('receiver geometry dependency proofs', () => {
	it('proves reuse for the same epoch, scene digest and build budget', () => {
		const deps = geometry();
		const bound = bindReceiverGeometryDependencies(deps);
		expect(bound.outcome).toBe('reusable');
		const proof = proveReceiverGeometryReuse({ key: bound.key, dependencies: deps }, deps);
		expect(proof.outcome).toBe('reusable');
		expect(proof.proof.matched).toEqual([
			'epoch',
			'sceneDigest',
			'patchSizeM',
			'cellSizeM',
			'maxLeaves',
		]);
	});

	it('invalidates on epoch, scene-digest and budget changes', () => {
		const base = geometry();
		const prior = { key: receiverGeometryKey(base), dependencies: base };
		const cases: [keyof ReceiverGeometryDependencies, ReceiverGeometryDependencies][] = [
			['epoch', geometry({ epoch: 'p:0:0:2' })],
			['sceneDigest', geometry({ sceneDigest: 'digest-b' })],
			['patchSizeM', geometry({ patchSizeM: 0.25 })],
			['cellSizeM', geometry({ cellSizeM: 0.5 })],
			['maxLeaves', geometry({ maxLeaves: 128 })],
		];
		for (const [field, next] of cases) {
			const result = proveReceiverGeometryReuse(prior, next);
			expect(result.outcome, field).toBe('invalidate');
			expect(result.changed, field).toEqual([field]);
		}
	});

	it('rejects an unverified prior geometry proof', () => {
		const deps = geometry();
		const result = proveReceiverGeometryReuse(
			{ key: 'forged', dependencies: deps },
			deps,
		);
		expect(result.outcome).toBe('invalidate');
		expect(result.proof.reason).toBe('unverified-prior-proof');
	});

	it('invalidates a key-only prior geometry proof when dependencies are missing', () => {
		const deps = geometry();
		const result = proveReceiverGeometryReuse({ key: receiverGeometryKey(deps) }, deps);
		expect(result.outcome).toBe('invalidate');
		expect(result.proof).toMatchObject({
			artifact: 'receiver-geometry',
			outcome: 'invalidate',
			reason: 'unverified-prior-proof',
			verified: false,
			matched: [],
		});
		expect(result.changed).toEqual([
			'epoch',
			'sceneDigest',
			'patchSizeM',
			'cellSizeM',
			'maxLeaves',
		]);
	});

	it('fails closed when the geometry bind helper receives malformed dependencies', () => {
		for (const invalid of [
			{ ...geometry(), cellSizeM: 0 },
			{ ...geometry(), maxLeaves: 0 },
			{ ...geometry(), sceneDigest: '' },
			null as unknown as ReceiverGeometryDependencies,
		]) {
			const proof = bindReceiverGeometryDependencies(invalid);
			expect(proof).toMatchObject({
				artifact: 'receiver-geometry',
				outcome: 'invalidate',
				reason: 'malformed-dependency',
				verified: false,
				matched: [],
			});
			expect(proof.changed).toEqual([
				'epoch',
				'sceneDigest',
				'patchSizeM',
				'cellSizeM',
				'maxLeaves',
			]);
		}
	});
});

describe('lifecycle transition classification', () => {
	it('retains the physical product while presentation is withheld across a D1 transition', () => {
		const decision = classifyLifecycleTransition({
			captureAvailable: true,
			epochCurrent: true,
			priorKey: 'key-a',
			currentKey: null,
		});
		expect(decision.product).toBe('retain');
		expect(decision.presentation).toBe('withhold');
	});

	it('reuses and revalidates presentation for a same-key camera rest with a new serial', () => {
		const decision = classifyLifecycleTransition({
			captureAvailable: true,
			epochCurrent: true,
			priorKey: 'key-a',
			currentKey: 'key-a',
		});
		expect(decision.product).toBe('reuse');
		expect(decision.presentation).toBe('revalidate');
	});

	it('invalidates on capture loss, epoch change and physical dependency change', () => {
		expect(
			classifyLifecycleTransition({
				captureAvailable: false,
				epochCurrent: true,
				priorKey: 'key-a',
				currentKey: 'key-b',
			}),
		).toMatchObject({ product: 'invalidate', presentation: 'withhold', reason: 'capture-unavailable' });
		expect(
			classifyLifecycleTransition({
				captureAvailable: true,
				epochCurrent: false,
				priorKey: 'key-a',
				currentKey: 'key-a',
			}),
		).toMatchObject({ product: 'invalidate', presentation: 'withhold', reason: 'epoch-not-current' });
		expect(
			classifyLifecycleTransition({
				captureAvailable: true,
				epochCurrent: true,
				priorKey: 'key-a',
				currentKey: 'key-b',
			}),
		).toMatchObject({
			product: 'invalidate',
			presentation: 'withhold',
			reason: 'physical-dependencies-changed',
		});
	});
});
