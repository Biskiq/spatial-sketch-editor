/**
 * G4 Stage 3a · reproducible measured qualification report.
 *
 * Deterministic research measurements for PR evidence and the compact runner:
 * W3 product-before-average / feedback / black / sealed-lossless / linearity
 * controls, gain rescaling, fail-closed withhold reasons, diffuse-field
 * accuracy gates, and the real V1 worker pipeline memory/lease report.
 */
import { G4_SPECTRAL_VERSION } from '$lib/render/g4/contract';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import {
	buildCausticQOnlyRhs,
	buildCausticQOnlyRhsFromPackedPages,
	rescaleReconstructedFieldGains,
} from '$lib/render/g4/caustic-rhs';
import { createCausticRhsResident } from '$lib/render/g4/caustic-resident';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import type { SourceUnits } from '$lib/render/g4/units';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { group, lambert, sealedRoom } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { HALL_TRIAL_CEILINGS, makeSnapshot, radiometricRgbUnits } from './g4-fixtures';
import {
	corruptPageByte,
	IDENTITY,
	makePackedPages,
	makeRgbField,
	makeSyntheticCausticFixture,
	tamperPagePayload,
} from './stage-3a-fixtures';
import { runStage3aV1Pipeline } from './stage-3a-v1-harness';

const NONE: DiffuseSources = { sky: null, lights: [], key: 'none' };

const TIGHT: Partial<DiffuseOptions> = {
	rays: 256,
	maxRays: 256,
	tolerance: 1e-8,
	maxSweeps: 2000,
	solver: 'cg',
};

function causticRequest(ordinary: DiffuseResult, rhsFor: (i: number, c: number) => number) {
	const n = ordinary.patches.keys.length;
	const rhs = new Float64Array(3 * n);
	const incident = new Float64Array(3 * n);
	for (let i = 0; i < n; i++)
		for (let c = 0; c < 3; c++) {
			rhs[i * 3 + c] = rhsFor(i, c);
			incident[i * 3 + c] = 1;
		}
	return {
		status: 'qualified' as const,
		identity: IDENTITY,
		expected: IDENTITY,
		patchKeys: ordinary.patches.keys,
		rhs,
		incident,
		provenance: { labels: ['measured'], fieldStatus: 'measured', areaUncertaintyM2: 0 },
	};
}

async function runSealed(
	rho: number,
	options: Partial<DiffuseOptions> & {
		readonly receivers?: readonly {
			readonly position: [number, number, number];
			readonly normal: [number, number, number];
		}[];
		readonly gatherRays?: number;
	} = {},
) {
	const world = opticalWorld([group(sealedRoom([4, 3, 5], lambert(rho)))]);
	await world.install();
	const changes = world.take();
	const { receivers, gatherRays, ...engineOptions } = options;
	const base = { ...TIGHT, ...engineOptions };
	const read = async (caustic?: ReturnType<typeof causticRequest>) => {
		const result = await new DiffuseEngine(base).update(world.scene, {
			reflectance: world.reflectance(),
			sources: NONE,
			receivers: receivers ? [...receivers] : [],
			...(gatherRays ? { gatherRays } : {}),
			changes,
			...(caustic ? { caustic } : {}),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		return result;
	};
	const ordinary = await read();
	const combined = await read(causticRequest(ordinary, () => rho));
	return { ordinary, combined };
}

function fluxConservation(combined: DiffuseResult) {
	let leaving = 0;
	let injected = 0;
	let area = 0;
	for (let i = 0; i < combined.patches.keys.length; i++) {
		const a = combined.patches.area[i]!;
		area += a;
		leaving += a * combined.patches.b[i * 3]!;
		injected += a * combined.caustic!.firstResponse![i * 3]!;
	}
	return {
		leavingFlux: leaving,
		injectedFlux: injected,
		area,
		massRelativeError: Math.abs(leaving / (injected / (1 - combined.patches.rho[0]!)) - 1),
		bounceFlux: leaving - injected,
	};
}

function accuracyMetrics(combined: DiffuseResult, analytic: number) {
	const n = combined.patches.keys.length;
	const relativeErrors: number[] = [];
	let areaSum = 0;
	let sqSum = 0;
	let l1Num = 0;
	let l1Den = 0;
	let l2Num = 0;
	let l2Den = 0;
	let peakNum = 0;
	let peakDen = 0;
	for (let i = 0; i < n; i++) {
		const area = combined.patches.area[i]!;
		const value = combined.patches.b[i * 3]!;
		const rel = Math.abs(value - analytic) / analytic;
		relativeErrors.push(rel);
		areaSum += area;
		sqSum += area * rel * rel;
		l1Num += area * Math.abs(value - analytic);
		l1Den += area * analytic;
		l2Num += area * (value - analytic) ** 2;
		l2Den += area * analytic ** 2;
		peakNum = Math.max(peakNum, Math.abs(value - analytic));
		peakDen = Math.max(peakDen, analytic);
	}
	const sorted = [...relativeErrors].sort((a, b) => a - b);
	const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
	return {
		areaWeightedNormalizedRms: Math.sqrt(sqSum / areaSum),
		areaWeightedP95: p95,
		relativeL1: l1Num / l1Den,
		relativeL2: Math.sqrt(l2Num / l2Den),
		relativePeak: peakNum / peakDen,
		maxRelativeError: sorted[sorted.length - 1]!,
	};
}

function profileCentroidFwhm(samples: readonly { readonly x: number; readonly value: number }[]) {
	let total = 0;
	let weighted = 0;
	let max = 0;
	for (const sample of samples) {
		total += sample.value;
		weighted += sample.x * sample.value;
		max = Math.max(max, sample.value);
	}
	if (!(total > 0) || !(max > 0)) return { centroidM: null, fwhmM: null, peak: max };
	const half = 0.5 * max;
	const above = samples.filter((sample) => sample.value >= half).map((sample) => sample.x);
	return {
		centroidM: weighted / total,
		fwhmM: above.length ? Math.max(...above) - Math.min(...above) : 0,
		peak: max,
	};
}

function exactSyntheticInput(
	fixture: ReturnType<typeof makeSyntheticCausticFixture>,
	valuesByCell: Readonly<Record<string, readonly number[]>>,
	options: {
		readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
		readonly status?: 'measured' | 'provisional';
		readonly collapsedHistoryFraction?: number;
		readonly channelUnits?: readonly string[];
		readonly expectedChannelUnits?: readonly string[];
		readonly sourceUnits?: SourceUnits;
		readonly expectedSourceUnits?: SourceUnits;
		readonly identity?: typeof IDENTITY;
		readonly expected?: typeof IDENTITY;
	} = {},
) {
	const field = makeRgbField(fixture.mesh, valuesByCell, {
		...(options.status ? { status: options.status } : {}),
		...(options.collapsedHistoryFraction !== undefined
			? { collapsedHistoryFraction: options.collapsedHistoryFraction }
			: {}),
		...(options.channelUnits ? { channelUnits: options.channelUnits } : {}),
	});
	return {
		mesh: fixture.mesh,
		field,
		set: fixture.set,
		bindings: [fixture.binding],
		reflectance: fixture.reflectance,
		identity: options.identity ?? fixture.identity,
		expected: options.expected ?? fixture.expected,
		...(options.responseByCell ? { responseByCell: options.responseByCell } : {}),
		...(options.expectedChannelUnits
			? { expectedChannelUnits: options.expectedChannelUnits }
			: {}),
		...(options.sourceUnits ? { sourceUnits: options.sourceUnits } : {}),
		...(options.expectedSourceUnits
			? { expectedSourceUnits: options.expectedSourceUnits }
			: {}),
	};
}

const SYNTH_VALUES = {
	'cell-a': [1, 2, 3],
	'cell-b': [3, 6, 9],
} as const;

export async function runStage3aQualification() {
	const fixture = makeSyntheticCausticFixture();
	const product = buildCausticQOnlyRhs({
		...exactSyntheticInput(fixture, SYNTH_VALUES, {
			responseByCell: {
				'cell-a': [0.1, 0.2, 0.3],
				'cell-b': [0.9, 0.8, 0.7],
			},
		}),
	});
	if (!product.ok) throw new Error(`product witness failed: ${product.reason}`);

	const rho05 = 0.5;
	const lineReceivers = Array.from({ length: 13 }, (_, i) => ({
		position: [0.5 + i * 0.25, 1.5, 2.5] as [number, number, number],
		normal: [0, 1, 0] as [number, number, number],
	}));
	const series05 = await runSealed(rho05, { receivers: lineReceivers, gatherRays: 1024 });
	const analytic05 = rho05 / (1 - rho05);
	const accuracy = accuracyMetrics(series05.combined, analytic05);
	const conservation05 = fluxConservation(series05.combined);
	const profile = series05.combined.receivers;
	const receiverSamples = lineReceivers.map((receiver, i) => ({
		x: receiver.position[0],
		value: profile.bounceOne[i * 3]! + profile.remaining[i * 3]!,
	}));
	const profileShape = profileCentroidFwhm(receiverSamples);
	const remoteBounceRelativeError =
		Math.abs(
			(profile.bounceOne[6 * 3]! + profile.remaining[6 * 3]!) / analytic05 - 1,
		);

	const series085 = await runSealed(0.85);
	const analytic085 = 0.85 / (1 - 0.85);
	let weighted085 = 0;
	let area085 = 0;
	for (let i = 0; i < series085.combined.patches.keys.length; i++) {
		weighted085 += series085.combined.patches.area[i]! * series085.combined.patches.b[i * 3]!;
		area085 += series085.combined.patches.area[i]!;
	}
	const feedback085RelativeError = Math.abs(weighted085 / area085 / analytic085 - 1);
	const conservation085 = fluxConservation(series085.combined);

	const blackAtOne = await (async () => {
		const world = opticalWorld([group(sealedRoom([3, 3, 3], lambert(0)))]);
		await world.install();
		const changes = world.take();
		const options = { ...TIGHT, rays: 64, maxRays: 64 };
		const read = async (caustic?: ReturnType<typeof causticRequest>) => {
			const result = await new DiffuseEngine(options).update(world.scene, {
				reflectance: world.reflectance(),
				sources: NONE,
				receivers: [],
				changes,
				...(caustic ? { caustic } : {}),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const ordinary = await read();
		const combined = await read(causticRequest(ordinary, () => 1));
		return { ordinary, combined };
	})();
	let blackBounce = 0;
	for (let i = 0; i < blackAtOne.combined.patches.b.length; i++)
		blackBounce = Math.max(
			blackBounce,
			Math.abs(
				blackAtOne.combined.patches.b[i]! -
					blackAtOne.ordinary.patches.b[i]! -
					blackAtOne.combined.caustic!.firstResponse![i]!,
			),
		);

	const lossless = await runSealed(1);
	const losslessWithheld = {
		status: lossless.combined.status,
		quality: lossless.combined.quality,
		causticStatus: lossless.combined.caustic?.status ?? null,
		reason: lossless.combined.caustic?.reason ?? null,
		withheldAll: [...lossless.combined.patches.withheld].every((v) => v === 1),
	};

	const field = makeRgbField(fixture.mesh, SYNTH_VALUES, {
		baseGains: { A: 3 },
		perSourceValues: {
			'cell-a': { A: [1, 2, 3] },
			'cell-b': { A: [3, 6, 9] },
		},
	});
	const baseRhs = buildCausticQOnlyRhs({
		...exactSyntheticInput(fixture, SYNTH_VALUES, {
			responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
		}),
	});
	if (!baseRhs.ok) throw new Error('base rescale input withheld');
	const gainMetrics = (() => {
		const doubledField = rescaleReconstructedFieldGains({ field, gains: { A: 6 } });
		const hiddenField = rescaleReconstructedFieldGains({ field, gains: { A: 0 } });
		const reactivated = rescaleReconstructedFieldGains({ field, gains: { A: 3 } });
		if (!doubledField.ok || !hiddenField.ok || !reactivated.ok)
			throw new Error('gain rescale failed');
		const build = (scaledField: typeof field) =>
			buildCausticQOnlyRhs({
				mesh: fixture.mesh,
				field: scaledField,
				set: fixture.set,
				bindings: [fixture.binding],
				reflectance: fixture.reflectance,
				responseByCell: { 'cell-a': [0.1, 0.2, 0.3], 'cell-b': [0.9, 0.8, 0.7] },
				identity: fixture.identity,
				expected: fixture.expected,
			});
		const doubled = build(doubledField.field);
		const hidden = build(hiddenField.field);
		const active = build(reactivated.field);
		if (!doubled.ok || !hidden.ok || !active.ok) throw new Error('gain build withheld');
		let doubledRelativeError = 0;
		for (let i = 0; i < 3; i++)
			doubledRelativeError = Math.max(
				doubledRelativeError,
				Math.abs(doubled.rhs[i]! / (baseRhs.rhs[i]! * 2) - 1),
			);
		return {
			doubledRelativeError,
			hiddenZero: [...hidden.rhs].every((v) => v === 0),
			reactivatedMatches: [...active.rhs].every(
				(value, i) => Math.abs(value - baseRhs.rhs[i]!) < 1e-12,
			),
		};
	})();

	const packedPages = makePackedPages(makeRgbField(fixture.mesh, SYNTH_VALUES), {
		fieldKey: 'field-3a',
	});
	const photometric: SourceUnits = {
		kind: 'photometric',
		powerUnit: 'lm',
		observer: 'cie-1931-2deg',
		efficacyLmPerW: 683,
		spectrumScale: 1,
		powerConversion: 1,
		spectral: { kind: 'rgb', space: 'linear-rec709', modelVersion: G4_SPECTRAL_VERSION },
	};
	const response = { 'cell-a': [0.2, 0.2, 0.2], 'cell-b': [0.2, 0.2, 0.2] };
	const withheld = {
		provisional:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(fixture, SYNTH_VALUES, {
						status: 'provisional',
						responseByCell: response,
					}),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		collapsedNoBound:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(fixture, SYNTH_VALUES, {
						collapsedHistoryFraction: 0.25,
						responseByCell: response,
					}),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		staleSnapshot:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(fixture, SYNTH_VALUES, {
						identity: { ...IDENTITY, snapshotKey: 'stale' },
						expected: IDENTITY,
						responseByCell: response,
					}),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		channelUnits:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(fixture, SYNTH_VALUES, {
						channelUnits: ['W', 'W', 'W'],
						expectedChannelUnits: ['rgb', 'rgb', 'rgb'],
						responseByCell: response,
					}),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		sourceUnits:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(fixture, SYNTH_VALUES, {
						sourceUnits: photometric,
						expectedSourceUnits: radiometricRgbUnits(),
						responseByCell: response,
					}),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		nonFinite:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(
						fixture,
						{ 'cell-a': [1, Number.NaN, 3], 'cell-b': [3, 6, 9] },
						{ responseByCell: response },
					),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		negative:
			(function () {
				const r = buildCausticQOnlyRhs(
					exactSyntheticInput(
						fixture,
						{ 'cell-a': [1, -2, 3], 'cell-b': [3, 6, 9] },
						{ responseByCell: response },
					),
				);
				return r.ok ? 'admitted' : r.reason;
			})(),
		corruptPage:
			(function () {
				const r = buildCausticQOnlyRhsFromPackedPages({
					mesh: fixture.mesh,
					set: fixture.set,
					bindings: [fixture.binding],
					reflectance: fixture.reflectance,
					responseByCell: response,
					identity: fixture.identity,
					expected: fixture.expected,
					expectedFieldKey: 'field-3a',
					fieldStatus: 'measured',
					collapsedHistoryFraction: 0,
					maxInheritedCountFraction: 0,
					pages: [corruptPageByte(packedPages[0]!)],
				});
				return r.ok ? 'admitted' : r.reason;
			})(),
		nanPage:
			(function () {
				const r = buildCausticQOnlyRhsFromPackedPages({
					mesh: fixture.mesh,
					set: fixture.set,
					bindings: [fixture.binding],
					reflectance: fixture.reflectance,
					responseByCell: response,
					identity: fixture.identity,
					expected: fixture.expected,
					expectedFieldKey: 'field-3a',
					fieldStatus: 'measured',
					collapsedHistoryFraction: 0,
					maxInheritedCountFraction: 0,
					pages: [tamperPagePayload(packedPages[0]!, 0, 0, Number.NaN)],
				});
				return r.ok ? 'admitted' : r.reason;
			})(),
	};

	const residentChecks = (() => {
		const capacity = createOpticalCapacity();
		const snapshot = makeSnapshot();
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const tiny = createOpticalCapacity();
		tiny.setLimits({ cpu: 64, gpu: 0 });
		const refused = createCausticRhsResident({
			capacity: tiny,
			ownership,
			snapshot,
			result: product,
		});
		const admitted = createCausticRhsResident({
			capacity,
			ownership,
			snapshot,
			result: product,
		});
		if (admitted.ok) {
			const read = admitted.resident.getRhs();
			if (!read.ok) throw new Error('resident read failed');
			const released = ownership.releaseResident(admitted.resident.handle);
			const after = admitted.resident.getRhs();
			return {
				overCeilingReason: refused.ok ? 'admitted' : refused.reason,
				overCeilingUsedCpu: tiny.stats().used.cpu,
				externalReleaseReason: after.ok ? 'still-live' : after.reason,
				externalReleaseReturnedOk: released.ok,
				releasedBytesZero: admitted.resident.getStatus().typedArrayBytes === 0,
				usedAfterRelease: capacity.stats().used,
			};
		}
		throw new Error('normal resident admission failed');
	})();

	const pipeline = await runStage3aV1Pipeline();

	return {
		stage: '3a',
		contracts: {
			productionOptions: 'unchanged',
			singleSolver: 'D1 solve (I-K)x = b_ordinary + b_caustic_Q',
			ordinaryControl:
				series05.ordinary.quality === 'qualified' ? 'qualified' : series05.ordinary.quality,
		},
		w3: {
			productBeforeAverage: {
				exactRhs: [...product.rhs],
				naiveProduct: [...product.naiveProduct],
				restrictionDifference: [...product.restrictionDifference],
				exactMatchesAnalytic: Math.abs(product.rhs[0]! - 2.05) < 1e-12,
				naiveDiffers: Math.abs(product.rhs[0]! - product.naiveProduct[0]!) > 0.1,
			},
			feedbackSeries: {
				rho05: {
					analytic: analytic05,
					contraction: series05.combined.solve.q,
					residual: series05.combined.solve.residual,
					bound: series05.combined.solve.bound,
					status: series05.combined.solve.status,
					...conservation05,
				},
				rho085: {
					analytic: analytic085,
					contraction: series085.combined.solve.q,
					status: series085.combined.solve.status,
					feedbackRelativeError: feedback085RelativeError,
					...conservation085,
				},
			},
			blackControl: {
				causticBounceMax: blackBounce,
				zeroBounceWithinTolerance: blackBounce < 1e-10,
			},
			sealedLossless: losslessWithheld,
			linearity: { measuredBy: 'stage-3a-d1-coupling.test.ts' },
			ownerGain: {
				...gainMetrics,
				ownerOff: 'zero-rhs off control in stage-3a-d1-coupling.test.ts',
			},
		},
		withheld,
		resident: residentChecks,
		accuracy: {
			rho: rho05,
			analytic: analytic05,
			...accuracy,
			rmsPercent: accuracy.areaWeightedNormalizedRms * 100,
			p95Percent: accuracy.areaWeightedP95 * 100,
			contraction: series05.combined.solve.q,
			residual: series05.combined.solve.residual,
			bound: series05.combined.solve.bound,
			solveStatus: series05.combined.solve.status,
			massMoved: conservation05.bounceFlux,
			massConservationRelativeError: conservation05.massRelativeError,
			remoteBounceRelativeError,
			profileCentroidM: profileShape.centroidM,
			profileFwhmM: profileShape.fwhmM,
			refinementTrends: 'not-applicable-stage-3a-fixed-d1-patches',
			gates: {
				rmsWithin5Percent: accuracy.areaWeightedNormalizedRms <= 0.05,
				p95Within10Percent: accuracy.areaWeightedP95 <= 0.1,
				remoteBounceWithin10Percent: remoteBounceRelativeError <= 0.1,
				contractionBelowOne: series05.combined.solve.q < 1,
			},
		},
		pipeline,
	};
}

export type Stage3aQualificationReport = Awaited<ReturnType<typeof runStage3aQualification>>;
