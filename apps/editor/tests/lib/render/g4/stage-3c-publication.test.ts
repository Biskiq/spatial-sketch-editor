/**
 * G4 Stage 3c · physical publication, strict valid→invalid binding, U identity,
 * grading independence, single-ledger residency and structured-clone payloads.
 */
import { describe, expect, it } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import {
	buildCausticPublication,
	buildCausticTraceRuntime,
	type CausticAnyPublication,
	type CausticPresentationIdentity,
	type CausticPublicationCandidate,
} from '$lib/render/g4/publication';
import {
	createCausticPublicationBinding,
	type CausticStageRequest,
} from '$lib/render/g4/publication-binding';
import { isRegisteredUReceiverStore } from '$lib/render/g4/u-receiver';
import {
	IDENTITY,
	U_IDENTITY,
	makeQProviderFixture,
	makeUStore,
} from './stage-3b-fixtures';

function candidateOf(
	fixture: ReturnType<typeof makeQProviderFixture>,
	extra: Partial<CausticPublicationCandidate> = {},
): CausticPublicationCandidate {
	return {
		readback: fixture.readback,
		field: fixture.field,
		mesh: fixture.fixture.mesh,
		bindings: [fixture.fixture.binding],
		uStore: null,
		...extra,
	};
}

function identityOf(
	fixture: ReturnType<typeof makeQProviderFixture>,
	overrides: Partial<CausticPresentationIdentity> = {},
): CausticPresentationIdentity {
	const reflectance = new Map<
		string,
		{ readonly rho: [number, number, number]; readonly labels?: readonly string[] }
	>();
	for (const [id, entry] of fixture.reflectance) {
		reflectance.set(id, {
			rho: [entry.rho[0], entry.rho[1], entry.rho[2]],
			...(entry.labels ? { labels: [...entry.labels] } : {}),
		});
	}
	return {
		surface: 'stage',
		viewKey: 'view-1',
		width: 64,
		height: 48,
		sceneRevision: 'cabinet-v1',
		dependencies: {
			lensPresent: true,
			roughness: 0.04,
			sizeM: 0.6,
			spectrumKey: 'rgb-d65',
		},
		expected: fixture.expected,
		reflectance,
		...overrides,
	};
}

function publisherHarness() {
	const capacity = createOpticalCapacity();
	let overlay = 0;
	let visible = false;
	let installs = 0;
	let clears = 0;
	let lastClearReason = '';
	const installed: CausticAnyPublication[] = [];
	const binding = createCausticPublicationBinding({
		surface: 'stage',
		capacity,
		consumer: {
			install(publication) {
				installs += 1;
				visible = true;
				overlay = publication.view.width * publication.view.height * 4 * 2;
				installed.push(publication);
			},
			clear(reason) {
				clears += 1;
				lastClearReason = reason;
				visible = false;
				overlay = 0;
			},
			overlayBytes: () => overlay,
		},
	});
	binding.setView({ key: 'view-1', width: 64, height: 48 });
	return {
		capacity,
		binding,
		get overlay() {
			return overlay;
		},
		get visible() {
			return visible;
		},
		get installs() {
			return installs;
		},
		get clears() {
			return clears;
		},
		get lastClearReason() {
			return lastClearReason;
		},
		installed,
	};
}

describe('Stage 3c physical publication', () => {
	it('builds one immutable version with plain cloneable trace payload and terms', () => {
		const fixture = makeQProviderFixture();
		const out = buildCausticPublication(candidateOf(fixture), identityOf(fixture));
		expect(out.ok).toBe(true);
		if (!out.ok) throw new Error(out.reason);
		const publication = out.publication;
		expect(publication.contract).toBe('g4-caustic-publication/v1');
		expect(publication.qualified).toBe(true);
		expect(publication.diagnostic).toBe(false);
		expect(publication.attribution).toEqual({
			terms: ['ordinary', 'retainedQ', 'explicitU', 'combined'],
			additiveTolerance: 1e-12,
			gradingIndependent: true,
		});
		expect(publication.estimatedBytes).toBeGreaterThan(0);
		expect(publication.view).toEqual({ key: 'view-1', width: 64, height: 48 });
		expect(publication.trace.contract).toBe('g4-caustic-trace/v1');
		expect(publication.trace.publicationVersion).toBe(publication.version);
		const cloned = structuredClone(publication.trace);
		expect(cloned.publicationVersion).toBe(publication.version);
		const runtime = buildCausticTraceRuntime(cloned);
		expect(runtime.provider.isAvailable()).toBe(true);
		expect(runtime.uStore).toBeNull();
		const second = buildCausticPublication(candidateOf(fixture), identityOf(fixture));
		expect(second.ok && second.publication.version).toBe(publication.version);
	});

	it('binds and round-trips an optional registered U store through plain payload', () => {
		const fixture = makeQProviderFixture();
		const store = makeUStore();
		const out = buildCausticPublication(
			candidateOf(fixture, { uStore: store }),
			identityOf(fixture, { uExpectedIdentity: U_IDENTITY }),
		);
		expect(out.ok).toBe(true);
		if (!out.ok) throw new Error(out.reason);
		expect(out.publication.labels).toContain('u-store-bound');
		expect(out.publication.trace.uStore).not.toBeNull();
		const cloned = structuredClone(out.publication.trace);
		const runtime = buildCausticTraceRuntime(cloned);
		expect(runtime.uStore).not.toBeNull();
		expect(isRegisteredUReceiverStore(runtime.uStore)).toBe(true);
		expect(runtime.uPointResolver).not.toBeNull();
		const mismatch = buildCausticPublication(
			candidateOf(fixture, { uStore: store }),
			identityOf(fixture, {
				uExpectedIdentity: { ...U_IDENTITY, materialGeneration: 'other' },
			}),
		);
		expect(mismatch.ok).toBe(false);
		if (!mismatch.ok) expect(mismatch.reason).toBe('u-store-identity-mismatch');
	});

	it('fails closed on scene edits, stale identity, liveness and withheld D1', () => {
		const fixture = makeQProviderFixture();
		const candidate = candidateOf(fixture);
		const base = identityOf(fixture);
		const expectFailure = (
			out: ReturnType<typeof buildCausticPublication>,
			status: 'absent' | 'withheld' | 'invalid',
			reason: string,
			label?: string,
		) => {
			expect(out.ok).toBe(false);
			if (out.ok) return;
			expect(out.status).toBe(status);
			expect(out.reason).toBe(reason);
			if (label) expect(out.labels).toContain(label);
		};
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				dependencies: { ...base.dependencies, lensPresent: false },
			}),
			'invalid',
			'lens-removed',
			'path-invalidated',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				dependencies: { ...base.dependencies, roughness: Number.NaN },
			}),
			'invalid',
			'invalid-roughness',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				dependencies: { ...base.dependencies, sizeM: 0 },
			}),
			'invalid',
			'invalid-size',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				dependencies: { ...base.dependencies, spectrumKey: '  ' },
			}),
			'invalid',
			'invalid-spectrum',
		);
		expectFailure(buildCausticPublication(candidate, { ...base, viewKey: '' }), 'invalid', 'stale-view-identity');
		expectFailure(
			buildCausticPublication(candidate, { ...base, sceneRevision: '' }),
			'invalid',
			'stale-scene-revision',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				expected: { ...IDENTITY, snapshotKey: 'stale-snapshot' },
			}),
			'withheld',
			'snapshot-key-mismatch',
			'stale-identity',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				expected: { ...IDENTITY, partitionGeneration: 'stale-partition' },
			}),
			'withheld',
			'partition-generation-mismatch',
			'stale-identity',
		);
		expectFailure(
			buildCausticPublication(candidate, {
				...base,
				expected: { ...IDENTITY, basisKey: 'stale-basis' },
			}),
			'withheld',
			'basis-key-mismatch',
			'stale-identity',
		);
		expectFailure(
			buildCausticPublication(
				{ ...candidate, isLive: () => ({ live: false, reason: 'store-released' }) },
				base,
			),
			'withheld',
			'store-released',
			'resident-released',
		);
		const withheld = makeQProviderFixture({
			causticStatus: 'withheld',
			withholdReason: 'd1-withheld',
			qualified: false,
		});
		expectFailure(
			buildCausticPublication(candidateOf(withheld), identityOf(withheld)),
			'withheld',
			'd1-withheld',
			'd1-withheld',
		);
		const off = makeQProviderFixture({ causticStatus: 'off', qualified: false });
		expectFailure(
			buildCausticPublication(candidateOf(off), identityOf(off)),
			'absent',
			'no-g4',
			'g3-only-fallback',
		);
		const lab = {
			...candidate.readback,
			domain: 'lab' as const,
		};
		expectFailure(
			buildCausticPublication({ ...candidate, readback: lab }, base),
			'withheld',
			'q-readback-domain-mismatch',
			'lab-domain-refused',
		);
	});

	it('accepts provisional Q only with diagnostic opt-in and never qualifies it', () => {
		const provisional = makeQProviderFixture({
			causticStatus: 'provisional',
			fieldStatus: 'provisional',
			qualified: false,
		});
		const refused = buildCausticPublication(
			candidateOf(provisional),
			identityOf(provisional),
		);
		expect(refused.ok).toBe(false);
		if (!refused.ok) {
			expect(refused.reason).toBe('provisional-field-not-permitted');
			expect(refused.labels).toContain('caustic-provisional-diagnostic');
		}
		const accepted = buildCausticPublication(
			candidateOf(provisional),
			identityOf(provisional, { diagnosticOptIn: true }),
		);
		expect(accepted.ok).toBe(true);
		if (!accepted.ok) return;
		expect(accepted.publication.diagnostic).toBe(true);
		expect(accepted.publication.qualified).toBe(false);
		expect(accepted.publication.coverage.provisionalQDiagnostic).toBe(true);
		expect(accepted.publication.coverage.qualified).toBe(false);
		expect(accepted.publication.labels).toEqual(
			expect.arrayContaining(['caustic-provisional-diagnostic', 'qualified-false']),
		);
	});
});

describe('Stage 3c publication binding and residency', () => {
	it('installs one version, ignores grading changes, and clears synchronously on every edit', () => {
		const fixture = makeQProviderFixture();
		const candidate = candidateOf(fixture);
		const harness = publisherHarness();
		const request = (
			overrides: Partial<CausticPresentationIdentity & { displayResponseKey: string }> = {},
		): CausticStageRequest => ({
			candidate,
			identity: {
				sceneRevision: 'cabinet-v1',
				dependencies: {
					lensPresent: true,
					roughness: 0.04,
					sizeM: 0.6,
					spectrumKey: 'rgb-d65',
				},
				expected: fixture.expected,
				reflectance: identityOf(fixture).reflectance,
				...overrides,
			},
		});
		const first = harness.binding.publish(request());
		expect(first?.ok).toBe(true);
		const version = harness.binding.status().version;
		expect(version).not.toBeNull();
		expect(harness.installs).toBe(1);
		expect(harness.visible).toBe(true);
		expect(harness.overlay).toBe(64 * 48 * 8);
		expect(harness.capacity.stats().used).toEqual({
			cpu: harness.installed[0]!.estimatedBytes,
			gpu: 64 * 48 * 8,
		});
		expect(harness.binding.status().coverage?.qualified).toBe(true);
		expect(harness.binding.status().fog.atComposition).toBe('identity');

		// Grading/display identity is presentation-only: no reinstallation or version change.
		harness.binding.publish(request({ displayResponseKey: 'spatial+4' }));
		harness.binding.publish(request({ displayResponseKey: 'calibrated' }));
		expect(harness.binding.status().version).toBe(version);
		expect(harness.installs).toBe(1);
		expect(harness.clears).toBe(0);

		// Roughness, size and spectrum edits invalidate the bound publication:
		// clear the old layer synchronously and fall back to ordinary G3 until a
		// fresh publication is supplied (same scene revision keeps it invalid).
		for (const [dependencies, expectedReason] of [
			[{ ...request().identity.dependencies, roughness: 0.08 }, 'roughness-changed'],
			[{ ...request().identity.dependencies, sizeM: 0.9 }, 'size-changed'],
			[{ ...request().identity.dependencies, spectrumKey: 'rgb-d55' }, 'spectrum-changed'],
		] as const) {
			const previousInstalls = harness.installs;
			const previousClears = harness.clears;
			const edited = harness.binding.publish(request({ dependencies }));
			if (!edited) throw new Error('expected an edit outcome');
			expect(edited.ok).toBe(false);
			if (!edited.ok) {
				expect(edited.status).toBe('invalid');
				expect(edited.reason).toBe(expectedReason);
				expect(edited.labels).toContain('path-invalidated');
			}
			expect(harness.binding.current()).toBeNull();
			expect(harness.visible).toBe(false);
			expect(harness.overlay).toBe(0);
			expect(harness.installs).toBe(previousInstalls);
			expect(harness.clears).toBe(previousClears + 1);
			expect(harness.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
			expect(harness.binding.status().ghostFrames).toBe(0);
			const restored = harness.binding.publish(request());
			expect(restored?.ok).toBe(true);
			expect(harness.installs).toBe(previousInstalls + 1);
			expect(harness.overlay).toBeGreaterThan(0);
			expect(harness.binding.status().ghostFrames).toBe(0);
		}

		const transitions: [string, boolean][] = [];
		const checkInvalid = (
			name: string,
			publish: () => ReturnType<typeof harness.binding.publish>,
			expectedStatus: 'invalid' | 'withheld',
			reason: string,
		) => {
			// Start from a valid installed version each time.
			const restore = harness.binding.publish(request());
			expect(restore?.ok).toBe(true);
			const before = harness.binding.status();
			expect(before.state).toBe('valid');
			const outcome = publish();
			if (!outcome) throw new Error('expected an invalid outcome');
			expect(outcome.ok).toBe(false);
			if (outcome.ok) return;
			expect(outcome.status).toBe(expectedStatus);
			expect(outcome.reason).toBe(reason);
			expect(harness.binding.current()).toBeNull();
			expect(harness.visible).toBe(false);
			expect(harness.overlay).toBe(0);
			expect(harness.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
			expect(harness.binding.status().ghostFrames).toBe(0);
			transitions.push([name, harness.clears > before.clears]);
		};

		checkInvalid(
			'lens-removed',
			() =>
				harness.binding.publish(
					request({
						dependencies: { ...request().identity.dependencies, lensPresent: false },
					}),
				),
			'invalid',
			'lens-removed',
		);
		checkInvalid(
			'size-edit',
			() =>
				harness.binding.publish(
								request({ dependencies: { ...request().identity.dependencies, sizeM: 0 } }),
			),
			'invalid',
			'invalid-size',
		);
		checkInvalid(
			'spectrum-edit',
			() =>
				harness.binding.publish(
					request({
						dependencies: { ...request().identity.dependencies, spectrumKey: '' },
					}),
				),
			'invalid',
			'invalid-spectrum',
		);
		checkInvalid(
			'stale-identity',
			() =>
				harness.binding.publish(
					request({ expected: { ...fixture.expected, snapshotKey: 'other-snapshot' } }),
				),
			'withheld',
			'snapshot-key-mismatch',
		);
		const withheld = makeQProviderFixture({
			causticStatus: 'withheld',
			withholdReason: 'd1-withheld',
			qualified: false,
		});
		checkInvalid(
			'withheld-d1',
			() =>
				harness.binding.publish({
					candidate: candidateOf(withheld),
					identity: request().identity,
				}),
			'withheld',
			'd1-withheld',
		);
		const releasedFixture = candidateOf(fixture, {
			isLive: () => ({ live: false, reason: 'resident-released' }),
		});
		checkInvalid(
			'released-resident',
			() =>
				harness.binding.publish({
					candidate: releasedFixture,
					identity: request().identity,
				}),
			'withheld',
			'resident-released',
		);
		expect(transitions.every(([, cleared]) => cleared)).toBe(true);
		expect(harness.binding.status().ghostFrames).toBe(0);

		// Publish null (G4 off) also clears to the ordinary fallback.
		expect(harness.binding.publish(request())?.ok).toBe(true);
		expect(harness.binding.publish(null)).toMatchObject({ ok: false, status: 'absent' });
		expect(harness.binding.current()).toBeNull();
		expect(harness.visible).toBe(false);
		expect(harness.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
	});

	it('changes physical version on view/surface and releases cleanly to zero capacity', () => {
		const fixture = makeQProviderFixture();
		const candidate = candidateOf(fixture);
		const harness = publisherHarness();
		const request: CausticStageRequest = {
			candidate,
			identity: {
				sceneRevision: 'cabinet-v1',
				dependencies: { lensPresent: true, roughness: 0.04, sizeM: 0.6, spectrumKey: 'rgb-d65' },
				expected: fixture.expected,
				reflectance: identityOf(fixture).reflectance,
			},
		};
		expect(harness.binding.publish(request)?.ok).toBe(true);
		const firstVersion = harness.binding.status().version;
		harness.binding.setView({ key: 'view-2', width: 64, height: 48 });
		expect(harness.binding.publish(request)?.ok).toBe(true);
		const secondVersion = harness.binding.status().version;
		expect(secondVersion).not.toBe(firstVersion);
		expect(harness.binding.status().surface).toBe('stage');
		const limits = harness.capacity.stats().limits;
		expect(limits).toEqual({ cpu: 128 * 1024 * 1024, gpu: 64 * 1024 * 1024 });
		expect(harness.capacity.stats().reservations).toBe(2);
		expect(harness.capacity.stats().leases).toBe(1);
		harness.binding.release();
		expect(harness.binding.status().state).toBe('released');
		expect(harness.binding.status().overlayBytes).toBe(0);
		expect(harness.visible).toBe(false);
		expect(harness.capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(harness.capacity.stats().leases).toBe(0);
		harness.binding.release();
		expect(harness.binding.status().state).toBe('released');
	});

	it('refuses admission on the shared ledger without charging or showing a layer', () => {
		const fixture = makeQProviderFixture();
		const candidate = candidateOf(fixture);
		const capacity = createOpticalCapacity({ cpu: 1, gpu: 1 });
		let clears = 0;
		let installed = 0;
		const binding = createCausticPublicationBinding({
			surface: 'preview',
			capacity,
			consumer: {
				install() {
					installed += 1;
				},
				clear() {
					clears += 1;
				},
			},
		});
		binding.setView({ key: 'view-1', width: 64, height: 48 });
		const outcome = binding.publish({
			candidate,
			identity: {
				sceneRevision: 'cabinet-v1',
				dependencies: { lensPresent: true, roughness: 0.04, sizeM: 0.6, spectrumKey: 'rgb-d65' },
				expected: fixture.expected,
				reflectance: identityOf(fixture).reflectance,
			},
		});
		expect(outcome).toMatchObject({ ok: false, status: 'withheld', reason: 'allocation-refused' });
		expect(binding.status().state).toBe('withheld');
		expect(binding.current()).toBeNull();
		expect(installed).toBe(0);
		expect(clears).toBe(1);
		expect(binding.status().overlayBytes).toBe(0);
		expect(capacity.stats().used).toEqual({ cpu: 0, gpu: 0 });
		expect(capacity.stats().refusals).toBe(1);
		expect(binding.status().surface).toBe('preview');
	});
});
