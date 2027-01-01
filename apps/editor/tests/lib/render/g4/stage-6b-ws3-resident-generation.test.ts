/**
 * G4 Stage 6b WS3 · resident generation, publication and shading memoization.
 *
 * Covers the worker-owned generation store, ID references, liveness and
 * release on supersession, obsolete-reference fail-closed behaviour, payload
 * transfer removal, publication memo hits and shading memo invalidation.
 */
import { describe, expect, it } from 'vitest';
import { Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { MAX_BOUNDED_PAGE_BYTES } from '$lib/render/optics/bounded-protocol';
import { encodePackedPayload, decodePayload } from '$lib/render/optics/payload';
import {
	CAUSTIC_GENERATION_CONTRACT,
	CAUSTIC_TRACE_REFERENCE_CONTRACT,
	buildCausticPublication,
	buildCausticTraceRuntime,
	estimateCausticPublicationBytes,
	type CausticPresentationIdentity,
	type CausticResidentPublication,
} from '$lib/render/g4/publication';
import { createCausticGenerationStore } from '$lib/render/g4/resident-generation';
import { createCausticPublicationBinding } from '$lib/render/g4/publication-binding';
import { createTransportShadingMemo, surfaceShading } from '$lib/render/transport/shading';
import { createTraceHost, type TracePass } from '$lib/render/transport/host';
import {
	buildCabinetWorld,
	cabinetCamera,
	cabinetClosureSource,
	loadStage3cWitness,
	traceViewOf,
	witnessBindingIdentity,
	witnessPublication,
	witnessStageRequest,
} from './stage-3c-fixtures';
import type { CausticOutcome } from '$lib/render/g4/caustic-producer';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { uniformSky } from '../diffuse/fixtures';
import { STAGE3C_EPOCH } from './stage-3c-fixtures';

const EPOCH = STAGE3C_EPOCH;
const STALE_EPOCH = { project: 'g4-3a', source: 1, assets: 0, acceptance: 1 } as const;
const sources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(2),
	lights: [],
	key: 'sky',
} as unknown as DiffuseSources;

function publishedOutcomeFromWitness(witness: Awaited<ReturnType<typeof loadStage3cWitness>>): Extract<CausticOutcome, { status: 'published' }> {
	return {
		status: 'published',
		epoch: STAGE3C_EPOCH,
		sourcesKey: 'sky',
		candidate: {
			readback: witness.readback,
			field: witness.field,
			mesh: witness.mesh,
			bindings: witness.bindings,
		},
		identity: witness.identity,
		reflectance: [...witness.reflectance].map(([id, entry]) => [
			id,
			{ rho: [entry.rho[0], entry.rho[1], entry.rho[2]] },
		]),
		casterKey: 'mirror',
		maxCasterRoughness: 0.04,
		report: { cellSizeM: 0.84 } as never,
	};
}

describe('Stage 6b WS3 · resident generation store and reference publication', () => {
	it('keeps the payload in the worker, publishes by descriptor, and preserves inline trace results', async () => {
		const witness = await loadStage3cWitness();
		const events: string[] = [];
		const store = createCausticGenerationStore((event) => events.push(`${event.event}:${event.reason ?? ''}`));
		const outcome = publishedOutcomeFromWitness(witness);
		const descriptor = store.install(outcome, STAGE3C_EPOCH);
		expect(descriptor.contract).toBe(CAUSTIC_GENERATION_CONTRACT);
		expect(descriptor.residentBytes).toBeGreaterThan(10_000);
		expect(descriptor.providerAvailable).toBe(true);
		expect(store.stats().resident).toBe(1);
		expect(store.stats().runtimeBuilds).toBe(1);

		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'cabinet-view',
			width: 48,
			height: 36,
		};
		const inline = witnessPublication(witness, { view: { key: 'cabinet-view', width: 48, height: 36 } });
		const resident = buildCausticPublication({ generation: descriptor }, identity);
		expect(resident.ok).toBe(true);
		if (!resident.ok) throw new Error(resident.reason);
		const publication = resident.publication as CausticResidentPublication;
		expect(publication.trace.contract).toBe(CAUSTIC_TRACE_REFERENCE_CONTRACT);
		expect(publication.trace.generationId).toBe(descriptor.generationId);
		// Main holds a reference; the buffers are the worker's and are charged once, there.
		expect(publication.estimatedBytes).toBe(estimateCausticPublicationBytes(publication.trace));
		expect(publication.estimatedBytes).toBeLessThan(descriptor.residentBytes / 10);
		expect(publication.qualified).toBe(inline.qualified);

		// The per-tile reference is plain, cloneable and carries no field or mesh bytes.
		const encodedReference = encodePackedPayload(publication.trace, MAX_BOUNDED_PAGE_BYTES);
		const referenceBytes = encodedReference.buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
		const referenceSchemaBytes = JSON.stringify(encodedReference.schema).length;
		const encodedInline = encodePackedPayload(inline.trace, MAX_BOUNDED_PAGE_BYTES);
		const inlineBytes = encodedInline.buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
		const inlineSchemaBytes = JSON.stringify(encodedInline.schema).length;
		expect(referenceBytes).toBe(0);
		expect(referenceSchemaBytes).toBeLessThan(inlineSchemaBytes / 10);
		expect(referenceBytes + referenceSchemaBytes).toBeLessThan((inlineBytes + inlineSchemaBytes) / 10);
		expect(estimateCausticPublicationBytes(descriptor)).toBeLessThan(descriptor.residentBytes);
		const cloned = decodePayload<typeof publication.trace>(encodedReference.schema, encodedReference.buffers);

		const resolved = store.resolve(cloned, STAGE3C_EPOCH);
		expect(resolved.ok).toBe(true);
		if (!resolved.ok) throw new Error(resolved.reason);
		expect(store.stats().resolverHits).toBe(1);
		const secondResolve = store.resolve(cloned, STAGE3C_EPOCH);
		expect(secondResolve.ok).toBe(true);
		expect(store.stats().runtimeBuilds).toBe(1);
		expect(store.stats().runtimeReuses).toBe(2);

		// The real TraceHost composes the resident reference to the same math as the inline payload.
		const cabinet = await buildCabinetWorld(witness);
		const view = traceViewOf(cabinetCamera('primary'), 'ws3-cabinet', 48, 36);
		const shading = cabinet.shading;
		const inlineHost = createTraceHost(cabinet.scene, cabinetClosureSource(shading));
		const residentHost = createTraceHost(cabinet.scene, cabinetClosureSource(shading), {
			resolveCausticReference: (reference, epoch) => store.resolve(reference, epoch),
		});
		const inlineResult = await inlineHost.run(
			1,
			STAGE3C_EPOCH,
			{ view, sources, shading, passes: [2], caustic: inline.trace },
			() => {},
		);
		const residentResult = await residentHost.run(
			2,
			STAGE3C_EPOCH,
			{ view, sources, shading, passes: [2], caustic: publication.trace },
			() => {},
		);
		expect(inlineResult.status).toBe('pass');
		expect(residentResult.status).toBe('pass');
		if (inlineResult.status !== 'pass' || residentResult.status !== 'pass') return;
		expect(residentResult.pass.g4).toBeDefined();
		expect(inlineResult.pass.g4).toBeDefined();
		if (!inlineResult.pass.g4 || !residentResult.pass.g4) return;
		expect(residentResult.pass.g4.labels).not.toContain('g4-generation-unavailable');
		expect(residentResult.pass.g4.qualifiedPixels).toBe(inlineResult.pass.g4.qualifiedPixels);
		expect(residentResult.pass.g4.maxAdditiveError).toBeLessThanOrEqual(1e-12);
		let maxDifference = 0;
		for (let i = 0; i < inlineResult.pass.g4.channels.combined.length; i++)
			maxDifference = Math.max(
				maxDifference,
				Math.abs(
					residentResult.pass.g4.channels.combined[i]! - inlineResult.pass.g4.channels.combined[i]!,
				),
			);
		expect(maxDifference).toBe(0);
		const beforeRadiance = residentResult.pass.radiance.slice();

		// Release invalidates both the store entry and every built runtime.
		expect(store.release(descriptor.generationId, 'test-release')).toBe(true);
		expect(store.stats().resident).toBe(0);
		expect(store.stats().residentBytes).toBe(0);
		expect(events).toContain('installed:');
		expect(events).toContain('released:test-release');
		expect((resolved.runtime.provider.isAvailable())).toBe(false);
		expect(resolved.runtime.provider.query({} as never)).toMatchObject({
			ok: false,
			reason: 'resident-released',
		});
		const late = store.resolve(cloned, STAGE3C_EPOCH);
		expect(late.ok).toBe(false);
		if (!late.ok) expect(late.reason).toBe('generation-not-resident');

		// An obsolete reference cannot publish light: the trace falls back bit-identically to no-G4.
		const baselineHost = createTraceHost(cabinet.scene, cabinetClosureSource(shading));
		const baseline = await baselineHost.run(
			3,
			STAGE3C_EPOCH,
			{ view, sources, shading, passes: [2] },
			() => {},
		);
		const obsolete = await residentHost.run(
			4,
			STAGE3C_EPOCH,
			{ view, sources, shading, passes: [2], caustic: publication.trace },
			() => {},
		);
		expect(baseline.status).toBe('pass');
		expect(obsolete.status).toBe('pass');
		if (baseline.status !== 'pass' || obsolete.status !== 'pass') return;
		expect(obsolete.pass.labels).toContain('g4-generation-unavailable');
		expect(obsolete.pass.g4).toBeDefined();
		expect(obsolete.pass.g4!.coverage.refusedPath).toBe(true);
		expect(obsolete.pass.g4!.qualifiedPixels).toBe(0);
		expect(obsolete.pass.radiance).toEqual(baseline.pass.radiance);
		expect(beforeRadiance.length).toBe(obsolete.pass.radiance.length);
	}, 60_000);

	it('counts primitive array elements once in the publication estimate', () => {
		// Base 256 + one 8-byte slot per element; the numbers inside the slots are
		// already paid for and must not be charged a second time.
		expect(estimateCausticPublicationBytes([1, 2, 3])).toBe(280);
	});

	it('rejects a stale reference from a previous worker store attempt on the same epoch', async () => {
		const witness = await loadStage3cWitness();
		const first = createCausticGenerationStore();
		const firstDescriptor = first.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'aba-view',
			width: 32,
			height: 24,
		};
		const pub = buildCausticPublication({ generation: firstDescriptor }, identity);
		if (!pub.ok) throw new Error(pub.reason);
		const staleReference = pub.publication.trace;
		if (staleReference.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT)
			throw new Error('expected reference');
		// Simulate worker crash/restart: a new store gets a new attempt token even
		// for the same epoch, identity and first serial.
		first.dispose();
		const restarted = createCausticGenerationStore();
		const fresh = restarted.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		expect(fresh.generationId).not.toBe(firstDescriptor.generationId);
		const resolved = restarted.resolve(staleReference, STAGE3C_EPOCH);
		expect(resolved.ok).toBe(false);
		if (!resolved.ok) expect(resolved.reason).toBe('generation-not-resident');
		restarted.dispose();
	}, 60_000);

	it('rejects stale epoch and identity references and releases on supersession and disposal', async () => {
		const witness = await loadStage3cWitness();
		const store = createCausticGenerationStore();
		const outcome = publishedOutcomeFromWitness(witness);
		const first = store.install(outcome, STAGE3C_EPOCH);
		const second = store.install(outcome, STAGE3C_EPOCH);
		expect(second.generationId).not.toBe(first.generationId);
		expect(store.generationIds()).toEqual([second.generationId]);
		expect(store.stats().resident).toBe(1);
		expect(store.stats().released).toBe(1);

		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'v',
			width: 32,
			height: 24,
		};
		const pubFirst = buildCausticPublication(
			{
				generation: first,
				isLive: () => ({ live: false, reason: 'resident-released' }),
			},
			identity,
		);
		expect(pubFirst.ok).toBe(false);
		if (!pubFirst.ok) {
			expect(pubFirst.reason).toBe('resident-released');
			expect(pubFirst.labels).toContain('resident-released');
		}

		const pub = buildCausticPublication({ generation: second }, identity);
		expect(pub.ok).toBe(true);
		if (!pub.ok) return;
		const reference = pub.publication.trace;
		if (reference.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT) throw new Error('expected reference');
		const staleEpoch = store.resolve(reference, STALE_EPOCH);
		expect(staleEpoch.ok).toBe(false);
		if (!staleEpoch.ok) expect(staleEpoch.reason).toBe('obsolete-generation-epoch');
		const wrongIdentity = store.resolve(
			{ ...reference, expected: { ...reference.expected, basisKey: 'other-basis' } },
			EPOCH,
		);
		expect(wrongIdentity.ok).toBe(false);
		if (!wrongIdentity.ok) expect(wrongIdentity.reason).toBe('generation-identity-mismatch');

		store.dispose();
		expect(store.stats().resident).toBe(0);
		expect(store.stats().residentBytes).toBe(0);
		const disposed = store.resolve(reference, EPOCH);
		expect(disposed.ok).toBe(false);
	}, 60_000);

	it.each(['before', 'after'])(
		'keeps the generation at hand, and no memory of the next, where that breaks %s it is resident',
		async (when) => {
			const capacity = createOpticalCapacity({ gpu: 2 ** 26, cpu: 2 ** 28 });
			const store = createCausticGenerationStore();
			const outcome = publishedOutcomeFromWitness(await loadStage3cWitness());
			const first = store.installAtomic(outcome, STAGE3C_EPOCH, { capacity });
			if (!first.ok) throw new Error('refused');
			const before = { used: capacity.stats().used.cpu, bytes: store.stats().residentBytes };
			const broken = { ...outcome, candidate: { ...outcome.candidate } };
			const fail = () => {
				throw new Error('late');
			};
			if (when === 'before') Object.defineProperty(broken, 'identity', { get: fail });
			else {
				const { uStore } = outcome.candidate;
				Object.defineProperty(broken.candidate, 'uStore', {
					get: () => (store.generationIds().length > 1 ? fail() : uStore),
				});
			}
			expect(() => store.installAtomic(broken, STAGE3C_EPOCH, { capacity })).toThrow('late');
			expect(store.generationIds()).toEqual([first.descriptor.generationId]);
			expect(store.stats().residentBytes).toBe(before.bytes);
			expect(capacity.stats().used.cpu).toBe(before.used);
			store.dispose();
			expect(capacity.stats().used.cpu).toBe(0);
		},
	);

	it('binding memoizes publication builds, fails closed on resident release and releases ledger bytes', async () => {
		const witness = await loadStage3cWitness();
		const capacity = createOpticalCapacity();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'memo-view',
			width: 32,
			height: 24,
		};
		let live = true;
		const request = {
			candidate: {
				generation: descriptor,
				isLive: () => (live ? { live: true } : { live: false, reason: 'resident-released' }),
			},
			identity: witnessBindingIdentity(witness),
		};
		let installs = 0;
		const binding = createCausticPublicationBinding({
			surface: 'stage',
			capacity,
			consumer: {
				install() {
					installs += 1;
				},
				clear() {},
				overlayBytes: () => 0,
			},
		});
		binding.setView({ key: 'memo-view', width: 32, height: 24 });
		for (let frame = 0; frame < 4; frame++) {
			const published = binding.publish(request);
			expect(published?.ok).toBe(true);
		}
		expect(installs).toBe(1);
		expect(binding.status().publicationBuilds).toBe(1);
		expect(binding.status().publicationReuses).toBe(3);
		expect(binding.status().residencyBytes.cpu).toBeLessThan(descriptor.residentBytes / 5);
		expect(capacity.stats().leases).toBe(1);

		// A dead resident generation cannot reuse the memoized valid publication,
		// and current() fails closed immediately before the next publish reconciliation.
		live = false;
		expect(binding.current()).toBeNull();
		const released = binding.publish(request);
		expect(released?.ok).toBe(false);
		if (released && !released.ok) expect(released.reason).toBe('resident-released');
		expect(binding.status().state).toBe('withheld');
		expect(binding.current()).toBeNull();
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(identity.surface).toBe('stage');
		binding.release();
		store.dispose();
	}, 60_000);

	it('aborts a multi-pass trace when the resolved generation releases after pass 1', async () => {
		const witness = await loadStage3cWitness();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'ws3-release-midpass',
			width: 48,
			height: 36,
		};
		const pub = buildCausticPublication({ generation: descriptor }, identity);
		if (!pub.ok) throw new Error(pub.reason);
		const cabinet = await buildCabinetWorld(witness);
		const view = traceViewOf(cabinetCamera('primary'), 'ws3-release-midpass', 48, 36);
		const shading = cabinet.shading;
		const host = createTraceHost(cabinet.scene, cabinetClosureSource(shading), {
			resolveCausticReference: (reference, epoch) => store.resolve(reference, epoch),
		});
		const published: TracePass[] = [];
		const result = await host.run(
			10,
			STAGE3C_EPOCH,
			{ view, sources, shading, passes: [1, 2], caustic: pub.publication.trace },
			(outcome) => {
				if (outcome.status !== 'pass') return;
				published.push(outcome.pass);
				if (published.length === 1) {
					expect(store.release(descriptor.generationId, 'mid-tile-release')).toBe(true);
				}
			},
		);
		// Pass 1 is valid; release before pass 2 aborts instead of mixing a post-release
		// fallback pass (q-unavailable:resident-released) into the final output.
		expect(result.status).toBe('cancelled');
		expect(published).toHaveLength(1);
		expect(published[0]!.final).toBe(false);
		expect(published[0]!.g4).toBeDefined();
		const pass1 = published[0]!.g4!;
		expect(pass1.labels.some((label) => label.includes('q-unavailable'))).toBe(false);
		let retainedSum = 0;
		for (const value of pass1.channels.retainedQ) retainedSum += value;
		expect(retainedSum).toBeGreaterThan(0);
		expect(store.stats().resident).toBe(0);
	}, 60_000);

	it('invalidates the publication memo on spectralFirst changes and clears it on publish(null)', async () => {
		const witness = await loadStage3cWitness();
		const capacity = createOpticalCapacity();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const baseIdentity = witnessBindingIdentity(witness);
		const request = (spectralFirst: boolean) => ({
			candidate: { generation: descriptor },
			identity: { ...baseIdentity, spectralFirst },
		});
		let installs = 0;
		const binding = createCausticPublicationBinding({
			surface: 'stage',
			capacity,
			consumer: {
				install() {
					installs += 1;
				},
				clear() {},
				overlayBytes: () => 0,
			},
		});
		binding.setView({ key: 'spectral-view', width: 32, height: 24 });
		const plain = binding.publish(request(false));
		expect(plain?.ok).toBe(true);
		if (plain?.ok) expect(plain.publication.spectralFirst).toBeUndefined();
		expect(binding.publish(request(false))?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(1);
		expect(binding.status().publicationReuses).toBe(1);

		const spectral = binding.publish(request(true));
		expect(spectral?.ok).toBe(true);
		if (spectral?.ok) expect(spectral.publication.spectralFirst).toBe(true);
		expect(binding.status().publicationBuilds).toBe(2);

		// identity.spectralFirst mutated in place must also invalidate the memo key.
		const mutableIdentity = { ...baseIdentity, spectralFirst: false };
		const mutableRequest = {
			candidate: { generation: descriptor },
			identity: mutableIdentity,
		};
		expect(binding.publish(mutableRequest)?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(3);
		mutableIdentity.spectralFirst = true;
		const mutated = binding.publish(mutableRequest);
		expect(mutated?.ok).toBe(true);
		if (mutated?.ok) expect(mutated.publication.spectralFirst).toBe(true);
		expect(binding.status().publicationBuilds).toBe(4);

		// publish(null) clears the memoized outcome as well as the layer and lease.
		expect(binding.publish(null)).toMatchObject({ ok: false, status: 'absent' });
		expect(binding.current()).toBeNull();
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(binding.publish(mutableRequest)?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(5);
		expect(installs).toBeGreaterThanOrEqual(2);
		binding.release();
		store.dispose();
	}, 60_000);

	it('reuses the publication memo without stringifying reflectance or responseByCell', async () => {
		const witness = await loadStage3cWitness();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const base = witnessBindingIdentity(witness);
		const cellKey = 'memo-cell-marker';
		const responseByCell: Record<string, number[]> = { [cellKey]: [0.2, 0.3, 0.4] };
		const mutableReflectance = new Map(
			[...base.reflectance].map(([id, entry]) => [
				id,
				{
					rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as [number, number, number],
					...(entry.labels ? { labels: [...entry.labels] } : {}),
				},
			] as const),
		);
		const identity = {
			...base,
			reflectance: mutableReflectance,
			responseByCell,
		};
		const [firstId, firstEntry] = mutableReflectance.entries().next().value!;
		mutableReflectance.set(firstId, { ...firstEntry, labels: ['memo-reflectance-marker'] });
		const request = { candidate: { generation: descriptor }, identity };
		let installs = 0;
		const binding = createCausticPublicationBinding({
			surface: 'stage',
			consumer: {
				install() {
					installs += 1;
				},
				clear() {},
				overlayBytes: () => 0,
			},
		});
		binding.setView({ key: 'digest-view', width: 32, height: 24 });
		expect(binding.publish(request)?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(1);

		// A memo hit must not call JSON.stringify on the reflectance or response table.
		const originalStringify = JSON.stringify;
		const calls: string[] = [];
		JSON.stringify = ((value: unknown, replacer?: unknown, space?: unknown) => {
			const text = originalStringify(value as never, replacer as never, space as never);
			calls.push(text);
			return text;
		}) as typeof JSON.stringify;
		try {
			expect(binding.publish(request)?.ok).toBe(true);
		} finally {
			JSON.stringify = originalStringify;
		}
		expect(binding.status().publicationBuilds).toBe(1);
		expect(binding.status().publicationReuses).toBe(1);
		expect(calls.length).toBeGreaterThan(0);
		for (const text of calls) {
			expect(text).not.toContain('memo-reflectance-marker');
			expect(text).not.toContain(cellKey);
		}

		// In-place mutations still invalidate the digest exactly.
		responseByCell[cellKey]![0] = 0.25;
		expect(binding.publish(request)?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(2);
		mutableReflectance.set(firstId, {
			...firstEntry,
			labels: ['memo-reflectance-marker', 'changed'],
		});
		expect(binding.publish(request)?.ok).toBe(true);
		expect(binding.status().publicationBuilds).toBe(3);
		expect(firstEntry.rho.length).toBe(3);
		binding.release();
		store.dispose();
	}, 60_000);

	it('invalidates the publication memo on resident descriptor and readback mutations', async () => {
		const witness = await loadStage3cWitness();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const identity = witnessBindingIdentity(witness);
		const mutable = structuredClone(descriptor);
		const request = { candidate: { generation: mutable }, identity };
		const binding = createCausticPublicationBinding({
			surface: 'stage',
			consumer: { install() {}, clear() {}, overlayBytes: () => 0 },
		});
		binding.setView({ key: 'descriptor-memo-view', width: 32, height: 24 });
		const baseline = binding.publish(request);
		expect(baseline?.ok).toBe(true);
		if (!baseline?.ok) return;
		const baselineVersion = baseline.publication.version;
		expect(binding.publish(request)?.ok).toBe(true);
		expect(binding.status()).toMatchObject({ publicationBuilds: 1, publicationReuses: 1 });

		// Mutating the same resident descriptor object must re-validate, not reuse stale success.
		(mutable as { providerAvailable: boolean }).providerAvailable = false;
		expect(binding.publish(request)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'q-provider-unavailable',
		});
		expect(binding.status().publicationBuilds).toBe(2);
		(mutable as { providerAvailable: boolean }).providerAvailable = true;

		(mutable.readback as { qualified: boolean }).qualified = false;
		expect(binding.publish(request)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'q-readback-unqualified',
		});
		expect(binding.status().publicationBuilds).toBe(3);
		(mutable.readback as { qualified: boolean }).qualified = true;

		const provenance = mutable.readback.provenance as unknown as { labels: string[] };
		provenance.labels.push('memo-provenance-marker');
		const changedProvenance = binding.publish(request);
		expect(changedProvenance?.ok).toBe(true);
		if (changedProvenance?.ok) expect(changedProvenance.publication.version).not.toBe(baselineVersion);
		expect(binding.status().publicationBuilds).toBe(4);

		const firstReflectance = (
			mutable.reflectance as unknown as [string, { rho: [number, number, number] }][]
		)[0]!;
		firstReflectance[1].rho[0] += 0.125;
		expect(binding.publish(request)).toMatchObject({
			ok: false,
			status: 'withheld',
			reason: 'reflectance-mismatch',
		});
		expect(binding.status().publicationBuilds).toBe(5);

		const changedEpoch = binding.publish({
			candidate: { generation: { ...descriptor, epochKey: 'world:1:0:0:9' } },
			identity,
		});
		expect(changedEpoch?.ok).toBe(true);
		if (changedEpoch?.ok) expect(changedEpoch.publication.version).not.toBe(baselineVersion);
		expect(binding.status().publicationBuilds).toBe(6);
		binding.release();
		store.dispose();
	}, 60_000);

	it('counts resolverHits on runtime-variant cache misses', async () => {
		const witness = await loadStage3cWitness();
		const store = createCausticGenerationStore();
		const descriptor = store.install(publishedOutcomeFromWitness(witness), STAGE3C_EPOCH);
		const identity: CausticPresentationIdentity = {
			...witnessBindingIdentity(witness),
			surface: 'stage',
			viewKey: 'variant-view',
			width: 32,
			height: 24,
		};
		const pub = buildCausticPublication({ generation: descriptor }, identity);
		if (!pub.ok) throw new Error(pub.reason);
		const reference = pub.publication.trace;
		if (reference.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT)
			throw new Error('expected reference');
		const cached = store.resolve(reference, STAGE3C_EPOCH);
		expect(cached.ok).toBe(true);
		expect(store.stats()).toMatchObject({
			resolverCalls: 1,
			resolverHits: 1,
			resolverRejections: 0,
			runtimeBuilds: 1,
			runtimeReuses: 1,
		});
		// spectralFirst builds a new runtime variant: still a resolver hit.
		const variant = store.resolve({ ...reference, spectralFirst: true }, STAGE3C_EPOCH);
		expect(variant.ok).toBe(true);
		if (!variant.ok) return;
		expect(variant.runtime.provider.isAvailable()).toBe(true);
		expect(store.stats()).toMatchObject({
			resolverCalls: 2,
			resolverHits: 2,
			resolverRejections: 0,
			runtimeBuilds: 2,
			runtimeReuses: 1,
		});
		const variantAgain = store.resolve({ ...reference, spectralFirst: true }, STAGE3C_EPOCH);
		expect(variantAgain.ok).toBe(true);
		const stats = store.stats();
		expect(stats).toMatchObject({
			resolverCalls: 3,
			resolverHits: 3,
			resolverRejections: 0,
			runtimeBuilds: 2,
			runtimeReuses: 2,
		});
		expect(stats.resolverCalls).toBe(stats.resolverHits + stats.resolverRejections);
		store.dispose();
	}, 60_000);
});

describe('Stage 6b WS3 · shared transport shading memo', () => {
	it('keys on material revision, D1 serial and reflectance and invalidates on edits', () => {
		const material = new MeshStandardMaterial({ metalness: 0.2, roughness: 0.4 });
		const mesh = new Mesh(new PlaneGeometry(1, 1), material);
		mesh.uuid = 'memo-mesh';
		const root = new Group();
		root.add(mesh);
		root.updateMatrixWorld(true);
		const settled = {
			serial: 1,
			reflectance: [[material.uuid, { rho: [0.5, 0.5, 0.5] as const, labels: [] }]],
			labels: [],
			sources: { sky: null, lights: [], key: 'sun' },
		};
		const entries = [{ mesh, source: [material], path: 'memo' }] as never;
		const memo = createTransportShadingMemo();
		const first = memo(entries, settled as never);
		// A hit must not serialize the material revision table with JSON.stringify.
		const originalStringify = JSON.stringify;
		const calls: string[] = [];
		JSON.stringify = ((value: unknown, replacer?: unknown, space?: unknown) => {
			const text = originalStringify(value as never, replacer as never, space as never);
			calls.push(text);
			return text;
		}) as typeof JSON.stringify;
		let second: ReturnType<typeof memo>;
		try {
			second = memo(entries, settled as never);
		} finally {
			JSON.stringify = originalStringify;
		}
		expect(second).toBe(first);
		expect(calls.length).toBe(0);
		expect(memo.stats().builds).toBe(1);
		expect(memo.stats().reuses).toBe(1);

		// Material edit changes the revision without a new D1 serial.
		material.roughness = 0.7;
		const edited = memo(entries, settled as never);
		expect(edited).not.toBe(first);
		expect(edited.table[0]![1].roughness).toBe(0.7);
		expect(memo.stats().builds).toBe(2);

		// D1 serial and reflectance changes also invalidate.
		const nextSerial = memo(entries, { ...settled, serial: 2 } as never);
		expect(nextSerial).not.toBe(edited);
		const nextReflectance = memo(entries, {
			...settled,
			reflectance: [[material.uuid, { rho: [0.2, 0.3, 0.4] as const, labels: [] }]],
		} as never);
		expect(nextReflectance.table[0]![1].rho).toEqual([0.2, 0.3, 0.4]);
		expect(memo.stats().builds).toBe(4);
		expect(surfaceShading(material, [0.2, 0.3, 0.4]).rho).toEqual([0.2, 0.3, 0.4]);
	}, 60_000);
});
