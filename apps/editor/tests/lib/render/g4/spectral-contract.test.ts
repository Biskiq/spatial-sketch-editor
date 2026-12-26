import { describe, expect, it } from 'vitest';
import { G4ContractError } from '$lib/render/g4/contract';
import { readResponseDescriptor } from '$lib/render/g4/response';
import {
	SPECTRAL_BASIS_ID,
	SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS,
	checkSpectralFrozenReuse,
	checkSpectralGainProportionality,
	createSpectralBasisContract,
	createSpectralProductionContract,
	createSpectralReplayIdentity,
	createSpectralResponseContract,
	createSpectralSamplingContract,
	packCovarianceUpper,
	packedCovarianceLength,
	projectSpectralDisplay,
	rankSpectralSources,
	spectralLaneAbsoluteBounds,
	spectralObserverLuminance,
	spectralReplayMatches,
	spectralStorageSizing,
	unpackCovarianceUpper,
	validateSpectralBasisContract,
	validateSpectralResponseContract,
	validateSpectralSamplingContract,
} from '$lib/render/g4/spectral-contract';
import { LAMBDA_PDF } from '$lib/render/transport/spectrum';
import { RGB_MODEL, SPECTRAL_MODEL, makeDescriptor } from './stage-3b-fixtures';

describe('WS8 canonical spectral contract', () => {
	it('defines ordered signed-dual lanes, units, normalization and absolute bounds', () => {
		const basis = createSpectralBasisContract();
		expect(validateSpectralBasisContract(basis)).toEqual([]);
		expect(basis.basisId).toBe(SPECTRAL_BASIS_ID);
		expect(basis.dimension).toBe(3);
		expect(basis.lanes.map((lane) => lane.id)).toEqual(['r', 'g', 'b']);
		expect(basis.lanes.map((lane) => lane.index)).toEqual([0, 1, 2]);
		expect(basis.lanes.every((lane) => lane.kind === 'signed-dual' && lane.signed === true)).toBe(true);
		expect(basis.lanes.every((lane) => lane.unit === 'W' && lane.absoluteBound > 0)).toBe(true);
		expect(basis.layout.channels.map((channel) => channel.kind)).toEqual([
			'signed-dual',
			'signed-dual',
			'signed-dual',
		]);
		expect(basis.layoutKey).toMatch(/g4-basis-layout/);
		expect(basis.units.kind).toBe('radiometric');
		expect(basis.units.powerUnit).toBe('W');
		expect(basis.units.spectral).toMatchObject({
			kind: 'coupled-spectral',
			observer: 'cie-1931-2deg',
			basisVersion: 1,
			minNm: 380,
			maxNm: 780,
		});
		expect(basis.measureTag).toBe('radiometric-extensive');
		expect(basis.fieldUnits.unit).toBe('W/m2');
		expect(basis.normalization.jointPdf).toBe(LAMBDA_PDF);
		expect(basis.normalization.clamped).toBe(false);
		expect(basis.bounds.laneAbsoluteBounds).toEqual([...SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS]);
		const scaled = spectralLaneAbsoluteBounds({ sourcePowerW: 10, receiverAreaM2: 0.5 });
		expect(scaled).toEqual([
			SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[0] * 20,
			SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[1] * 20,
			SPECTRAL_LANE_DUAL_WEIGHT_BOUNDS[2] * 20,
		]);
		const custom = createSpectralBasisContract({
			referencePowerW: 10,
			referenceAreaM2: 0.5,
		});
		expect(custom.bounds.laneAbsoluteBounds).toEqual([...scaled]);
	});

	it('fails closed on lane order, signedness, units, bounds and keys', () => {
		const basis = createSpectralBasisContract();
		const swapped = {
			...basis,
			lanes: [basis.lanes[1], basis.lanes[0], basis.lanes[2]],
		};
		expect(validateSpectralBasisContract(swapped).some((entry) => entry.code === 'lane-order-mismatch')).toBe(true);
		const clamped = { ...basis, normalization: { ...basis.normalization, clamped: true } };
		expect(validateSpectralBasisContract(clamped).some((entry) => entry.code === 'linear-channel-clamp-forbidden')).toBe(true);
		const badUnit = { ...basis, units: { ...basis.units, powerUnit: 'lm' } };
		expect(validateSpectralBasisContract(badUnit).length).toBeGreaterThan(0);
		const tampered = { ...basis, key: 'tampered' };
		expect(validateSpectralBasisContract(tampered).some((entry) => entry.code === 'contract-key-mismatch')).toBe(true);
	});

	it('normalizes conditional wavelength sampling with joint PDF one', () => {
		const sampling = createSpectralSamplingContract();
		expect(validateSpectralSamplingContract(sampling)).toEqual([]);
		expect(sampling.law).toBe('full-domain-sampling');
		expect(sampling.domain).toEqual({ minNm: 380, maxNm: 780 });
		expect(sampling.proposal.kind).toBe('uniform');
		expect(sampling.proposal.jointPdfNormalization).toBe(1);
		expect(sampling.proposal.unconditionalPdfMin).toBe(LAMBDA_PDF);
		expect(sampling.proposal.unconditionalPdfMax).toBe(LAMBDA_PDF);
		expect(sampling.proposal.normalizationResidual).toBe(0);
		expect(sampling.weightLaw).toMatchObject({
			kind: 'extensive-weight',
			formula: 'conditionalIntegrand / pdf',
			homogeneousInSourceRadiometry: true,
		});
		expect(sampling.conditionalLaw).toMatchObject({
			independence: 'wavelength-conditional-on-root',
			achromaticProposalPerRoot: true,
		});
		const unnormalized = {
			...sampling,
			proposal: { ...sampling.proposal, jointPdfNormalization: 2 },
		};
		expect(validateSpectralSamplingContract(unnormalized).some((entry) => entry.code === 'joint-pdf-not-normalized')).toBe(true);
	});

	it('validates receiver response frame and response-span identity', () => {
		const descriptor = readResponseDescriptor(makeDescriptor({ family: 'lambert-uncoupled', cls: 'Q', spectral: SPECTRAL_MODEL, materialGeneration: 'ws8-contract', frameGeneration: 'ws8-frame' }));
		expect(descriptor.ok).toBe(true);
		if (!descriptor.ok) return;
		const response = createSpectralResponseContract(descriptor.value);
		expect(validateSpectralResponseContract(response)).toEqual([]);
		expect(response.frameValid).toBe(true);
		expect(response.responseValid).toBe(true);
		expect(response.basisCompatibility.ok).toBe(true);
		expect(response.query).toBe('spectral-lambert');
		expect(response.span.requiredMoments).toContain('spectral-material-response');
		expect(response.span.invalidates).toContain('spectral-model');
		expect(response.spanKey).toMatch(/g4-response-span/);
		const rgb = readResponseDescriptor(makeDescriptor({ family: 'lambert-uncoupled', cls: 'Q', spectral: RGB_MODEL, materialGeneration: 'ws8-rgb', frameGeneration: 'ws8-frame' }));
		expect(rgb.ok).toBe(true);
		if (rgb.ok) {
			const rgbResponse = createSpectralResponseContract(rgb.value);
			expect(rgbResponse.basisCompatibility.ok).toBe(false);
			expect(rgbResponse.basisCompatibility.issues).toContain('rgb-descriptor-is-comparison-control');
			expect(() => createSpectralProductionContract({ responseDescriptor: rgb.value })).toThrow(G4ContractError);
		}
		const production = createSpectralProductionContract({
			responseDescriptor: descriptor.value,
			replay: {
				quadratureId: 'ws8-quadrature',
				replayManifestKey: 'ws8-replay',
				nodeCount: 32,
			},
		});
		expect(production.response?.spanKey).toBe(response.spanKey);
		expect(production.replay?.quadrature.suffixKey).toMatch(/g4-spectral-suffix/);
		expect(production.storage.dimension).toBe(3);
		expect(production.storage.packedCovarianceLength).toBe(6);
		expect(production.storage.rawBytesPerSourceReplicate).toBe(8 * 9);
	});

	it('keeps observer projection linear, ranks by observer Y and projects display only', () => {
		const a = [0.2, 0.4, 0.1];
		const b = [-0.05, 0.1, 0.3];
		expect(spectralObserverLuminance([a[0] + b[0], a[1] + b[1], a[2] + b[2]])).toBeCloseTo(
			spectralObserverLuminance(a) + spectralObserverLuminance(b),
			12,
		);
		const ranked = rankSpectralSources([
			{ sourceId: 'b', dual: [0.1, 0.2, 0.1] },
			{ sourceId: 'a', dual: [0.1, 0.2, 0.1] },
			{ sourceId: 'bright', dual: [0.5, 0.5, 0.5], gain: 2 },
		]);
		expect(ranked.map((entry) => entry.sourceId)).toEqual(['bright', 'a', 'b']);
		const projection = projectSpectralDisplay([-0.1, 0.2, 0.4]);
		expect(projection.kind).toBe('nonnegative-display-projection');
		expect(projection.status).toBe('feasible');
		expect(projection.yPreservedResidual).toBeLessThan(1e-12);
	});

	it('checks gain proportionality and frozen-field reuse identity', () => {
		const base = [-0.2, 0.4, 0.1];
		const scaled = base.map((value) => value * 2.5);
		expect(checkSpectralGainProportionality({ base, scaled, factor: 2.5 }).ok).toBe(true);
		expect(checkSpectralGainProportionality({ base, scaled, factor: 2 }).ok).toBe(false);
		const zero = checkSpectralGainProportionality({ base, scaled: [0, 0, 0], factor: 0 });
		expect(zero.ok).toBe(true);
		const basis = createSpectralBasisContract();
		const sampling = createSpectralSamplingContract();
		const replay = createSpectralReplayIdentity({
			basis,
			sampling,
			quadratureId: 'q',
			replayManifestKey: 'r',
			nodeCount: 4,
		});
		expect(spectralReplayMatches(replay, replay)).toEqual({ same: true, reasons: [] });
		const changed = createSpectralReplayIdentity({
			basis,
			sampling,
			quadratureId: 'q',
			replayManifestKey: 'other',
			nodeCount: 4,
		});
		expect(spectralReplayMatches(replay, changed).reasons).toContain('replay-manifest-changed');
		const reuse = checkSpectralFrozenReuse({
			previous: { basisKey: basis.key, responseSpanKey: 'span', replayKey: replay.key, storedGain: 2 },
			next: { basisKey: basis.key, responseSpanKey: 'span', replayKey: replay.key, storedGain: 2, gain: 3 },
		});
		expect(reuse.ok).toBe(true);
		expect(reuse.factor).toBe(1.5);
		const changedStored = checkSpectralFrozenReuse({
			previous: { basisKey: basis.key, responseSpanKey: 'span', replayKey: replay.key, storedGain: 2 },
			next: { basisKey: basis.key, responseSpanKey: 'span', replayKey: replay.key, storedGain: 4, gain: 3 },
		});
		expect(changedStored.ok).toBe(false);
		expect(changedStored.reasons).toContain('stored-gain-changed');
		const changedSpan = checkSpectralFrozenReuse({
			previous: { basisKey: basis.key, responseSpanKey: 'span-a', replayKey: replay.key, storedGain: 2 },
			next: { basisKey: basis.key, responseSpanKey: 'span-b', replayKey: replay.key, storedGain: 2, gain: 1 },
		});
		expect(changedSpan.reasons).toContain('response-span-changed');
	});

	it('packs covariance for arbitrary spectral dimension and sizes raw storage', () => {
		expect(packedCovarianceLength(3)).toBe(6);
		expect(packedCovarianceLength(5)).toBe(15);
		const full = [
			[4, 1, -2],
			[1, 3, 0.5],
			[-2, 0.5, 2],
		];
		const upper = packCovarianceUpper(full);
		expect(upper).toEqual([4, 1, -2, 3, 0.5, 2]);
		expect(unpackCovarianceUpper(upper, 3)).toEqual(full);
		const sizing = spectralStorageSizing({
			dimension: 3,
			leaves: 10,
			domains: 2,
			sources: 2,
			replicates: 4,
		});
		expect(sizing.packedCovarianceLength).toBe(6);
		expect(sizing.rawBytesPerSourceReplicate).toBe(8 * 12 * 9);
		expect(sizing.rawMomentBytes).toBe(8 * 12 * 9 * 8);
		expect(() => unpackCovarianceUpper([1, 2], 3)).toThrow(G4ContractError);
	});
});
