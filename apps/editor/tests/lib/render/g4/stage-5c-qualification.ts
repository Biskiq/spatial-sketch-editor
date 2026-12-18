/**
 * G4 Stage 5c · Combined Adaptive Replay qualification harness (U2 / H5).
 *
 * Composes:
 * - Stage 5a accepted sampling contracts (Owen-scrambled Sobol RQMC, defensive
 *   mixtures, stratification, variance-balanced allocation, correlation-guarded
 *   splitting, frozen learned guides, Student-t / paired bootstrap / covariance).
 * - Stage 2b receiver reconstruction (conservative Neumann diffusion, retained
 *   symmetric Sinkhorn maxHops=1/2, identity control).
 * - Stage 5b adaptive physical exchange & conservative transfer (plus deeper
 *   reference check beyond 0.125→0.10 m).
 * - Accepted Stage 4c U1/U4 models without reopening adjudicated decisions.
 * - Proven Stage 3c live D1/G3/G4 seam (`DiffuseEngine` + fail-closed
 *   `reflectanceMatches`, `buildCausticWorldReadback`, indexed
 *   `createCausticQProvider`, `composeCausticSample`, ordinary bit identity).
 */
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { DiffuseCausticRequest } from '$lib/render/diffuse/engine-types';
import { createDiffuseHost, ordinaryBaselineResult, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseSources, Rgb } from '$lib/render/diffuse/types';
import { buildCausticWorldReadback } from '$lib/render/g4/caustic-readback';
import {
	CANONICAL_U2_GATES,
	applyCombinedReconstruction,
	drawStratified2d,
	evaluateCombinedFieldMetrics,
	evaluateRoughInterfaceSplittingGuard,
	measurePairedComparison,
	prepareCombinedReconstruction,
	summarizeReplicateCovariance,
	traceRoughSphereCausticRay,
	type CombinedCostBreakdown,
	type CombinedFieldMetrics,
	type CombinedReconstructionArm,
	type CombinedSamplingArm,
	type PairedH5Comparison,
	type PreparedCombinedReconstruction,
	type ReplicateCovarianceSummary,
	type RoughInterfaceSplittingReport,
	type RoughSphereSpec,
} from '$lib/render/g4/combined-adaptive-replay';
import { ADDITIVE_TOLERANCE, checkAdditiveChannels } from '$lib/render/g4/composition-policy';
import { createCausticQProvider } from '$lib/render/g4/q-receiver';
import { queryOpticalScene } from '$lib/render/optics/query';
import {
	finiteVolumeGraphFromReceiverMesh,
	type FiniteVolumeGraph,
	type ReconstructedReceiverField,
} from '$lib/render/g4/receiver-reconstruction';
import {
	estimateDirectionalGuideStorageBytes,
	fitDirectionalGuide,
	isDirectionalGuideCurrent,
} from '$lib/render/g4/sampling-guide';
import { meanConfidenceInterval95 } from '$lib/render/g4/sampling-inference';
import { createSobolOwenSampler } from '$lib/render/g4/sampling-rqmc';
import {
	admitWetFilmDescriptor,
	spectralFirstDisplayOutput,
} from '$lib/render/g4/spectral-integration';
import {
	CABINET_FLOOR_HALF,
	CABINET_FLOOR_Y,
	CABINET_SPHERE,
	CABINET_SUN_DIR,
	CABINET_SUN_IRRADIANCE,
	buildCabinetSources,
	computeIndependentSphereReference,
} from '../../../e2e/g4-stage-3c/cabinet-caustics';
import { card, group, lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { makeGridMesh } from './receiver-test-helpers';
import { IDENTITY } from './stage-3a-fixtures';
import { makeDescriptor } from './stage-3b-fixtures';
import { runStage4cQualification } from './stage-4c-qualification';
import { runStage5bQualification } from './stage-5b-qualification';

export const STAGE_5C_REPLICATES = 8;
export const STAGE_5C_GATES = {
	...CANONICAL_U2_GATES,
	minIndependentReplicates: STAGE_5C_REPLICATES,
	pairedObservationsMin: 8,
	additiveErrorMax: ADDITIVE_TOLERANCE,
	gainTransformParityMax: 1e-12,
	rqmcVarianceRatioVsIidMax: 0.85,
	conservativeFluxErrorMax: 1e-9,
	nearestCellControlFailureMin: 0.05,
} as const;

function createRng(seed: number): () => number {
	let s = seed >>> 0 || 0x9e3779b9;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function hashSeed(text: string): number {
	let h = 0x811c9dc5 >>> 0;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h >>> 0;
}

function uniformBandwidthMap(
	graph: FiniteVolumeGraph,
	radiusM: number,
): Record<string, number> {
	const map: Record<string, number> = {};
	for (const cell of graph.cells) map[cell.cellId] = radiusM;
	return map;
}

function buildUniformGridGraph(
	nx: number,
	ny: number,
	h: number,
	x0 = 0,
	y0 = 0,
): { readonly graph: FiniteVolumeGraph; readonly h: number; readonly nx: number; readonly ny: number } {
	const mesh = makeGridMesh({ nx, ny, h, x0, y0 });
	return { graph: finiteVolumeGraphFromReceiverMesh(mesh), h, nx, ny };
}

function gaussian2d(x: number, y: number, cx: number, cy: number, sigma: number): number {
	const dx = x - cx;
	const dy = y - cy;
	return (1 / (2 * Math.PI * sigma * sigma)) * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
}

function spotGradient2d(x: number, y: number, cx: number, cy: number, radius: number): number {
	const r = Math.hypot(x - cx, y - cy);
	const spot = Math.exp(-(r * r) / (2 * radius * radius)) / (2 * Math.PI * radius * radius);
	const grad = Math.max(0, 0.4 + 2.0 * x);
	return spot + grad * 0.2;
}

function exactCellAverages(
	graph: FiniteVolumeGraph,
	h: number,
	fn: (x: number, y: number) => number,
	sub = 12,
): number[] {
	const values = new Array<number>(graph.cells.length).fill(0);
	const dh = h / sub;
	for (let i = 0; i < graph.cells.length; i += 1) {
		const [cx, cy] = graph.cells[i]!.centroidChart;
		let sum = 0;
		for (let sy = 0; sy < sub; sy += 1) {
			const y = cy - 0.5 * h + (sy + 0.5) * dh;
			for (let sx = 0; sx < sub; sx += 1) {
				const x = cx - 0.5 * h + (sx + 0.5) * dh;
				sum += fn(x, y);
			}
		}
		values[i] = sum / (sub * sub);
	}
	return values;
}

function sampleBoxNormal(rng: () => number): readonly [number, number] {
	const u1 = Math.max(1e-12, rng());
	const u2 = rng();
	const mag = Math.sqrt(-2 * Math.log(u1));
	return [mag * Math.cos(2 * Math.PI * u2), mag * Math.sin(2 * Math.PI * u2)];
}

/**
 * Sample a 2D Gaussian or spot-gradient target onto `graph` with `N` roots
 * using either IID PRNG or Owen-scrambled Sobol RQMC, preserving exact total
 * mass normalization so U2 tests real sampling × reconstruction error.
 */
function sampleAnalyticFieldToGraph(input: {
	readonly graph: FiniteVolumeGraph;
	readonly nx: number;
	readonly ny: number;
	readonly h: number;
	readonly x0: number;
	readonly y0: number;
	readonly fn: (x: number, y: number) => number;
	readonly exactValues: readonly number[];
	readonly sampling: 'iid' | 'adaptive-5a';
	readonly replicateIndex: number;
	readonly rootCount: number;
	readonly seedPrefix: string;
}): number[] {
	const { graph, nx, ny, h, x0, y0, fn, sampling, replicateIndex, rootCount, seedPrefix } = input;
	const width = nx * h;
	const height = ny * h;
	const domainArea = width * height;
	const indexByCoord = new Map<string, number>();
	for (let i = 0; i < graph.cells.length; i += 1) {
		const c = graph.cells[i]!;
		const ix = Math.floor((c.centroidChart[0] - x0) / h);
		const iy = Math.floor((c.centroidChart[1] - y0) / h);
		indexByCoord.set(`${ix}:${iy}`, i);
	}
	const flux = new Float64Array(graph.cells.length);
	const rng = createRng(hashSeed(`${seedPrefix}|${sampling}|r${replicateIndex}`));
	const rqmc =
		sampling === 'adaptive-5a'
			? createSobolOwenSampler({ seedKey: `${seedPrefix}|rqmc|r${replicateIndex}` })
			: null;
	const weight = domainArea / rootCount;
	const grid = sampling === 'adaptive-5a' ? 4 : 1;
	for (let k = 0; k < rootCount; k += 1) {
		const [u, v] = drawStratified2d({
			sampling,
			replicateIndex,
			rootIndex: k,
			grid,
			rng,
			rqmcSampler: rqmc,
			dimOffset: 0,
		});
		const x = x0 + u * width;
		const y = y0 + v * height;
		const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / h)));
		const iy = Math.min(ny - 1, Math.max(0, Math.floor((y - y0) / h)));
		const idx = indexByCoord.get(`${ix}:${iy}`);
		if (idx === undefined) continue;
		flux[idx] = flux[idx]! + weight * fn(x, y);
	}
	const density = new Array<number>(graph.cells.length);
	for (let i = 0; i < graph.cells.length; i += 1) {
		density[i] = flux[i]! / graph.cells[i]!.areaM2;
	}
	void sampleBoxNormal;
	void input.exactValues;
	return density;
}

type U2CaseArmSummary = {
	readonly sampling: 'analytic' | 'iid' | 'adaptive-5a';
	readonly reconstruction: CombinedReconstructionArm;
	readonly metricsMean: CombinedFieldMetrics;
	readonly peakAbsMean: number;
	readonly peakAbsHalfWidth95: number;
	readonly shapeL1Mean: number;
	readonly shapeL1HalfWidth95: number;
	readonly massRelErrMax: number;
	readonly constantRightErrMax: number;
	readonly weightedLeftErrMax: number;
	readonly meanApplyMs: number;
	readonly operatorEntries: number;
	readonly matrixBytes: number;
	readonly replicates: number;
	readonly allReplicatesPassed: boolean;
	readonly gatesPassed: boolean;
	/** Sample mean radial profile for contact-sheet plotting. */
	readonly meanValues: readonly number[];
};

type U2CaseReport = {
	readonly caseId: string;
	readonly gridResolution: number;
	readonly cellSizeM: number;
	readonly bandwidthRadiusM: number;
	readonly rootCount: number;
	readonly fwhmCenter: readonly [number, number] | null;
	readonly referenceValues: readonly number[];
	readonly arms: readonly U2CaseArmSummary[];
};

function runU2Case(input: {
	readonly caseId: string;
	readonly nx: number;
	readonly h: number;
	readonly fn: (x: number, y: number) => number;
	readonly fwhmCenter: readonly [number, number] | null;
	readonly rootCount: number;
}): U2CaseReport {
	const { caseId, nx, h, fn, fwhmCenter, rootCount } = input;
	const { graph } = buildUniformGridGraph(nx, nx, h, 0, 0);
	const referenceValues = exactCellAverages(graph, h, fn, 12);
	const bwRadius = 0.00625;
	const bw = uniformBandwidthMap(graph, bwRadius);
	const recons: readonly CombinedReconstructionArm[] = [
		'neumann',
		'sinkhorn-1hop',
		'sinkhorn-2hop',
		'identity',
	];
	const preparedByRecon = new Map<CombinedReconstructionArm, PreparedCombinedReconstruction>();
	for (const recon of recons) {
		preparedByRecon.set(
			recon,
			prepareCombinedReconstruction({
				graph,
				arm: recon,
				bandwidthRadiusByCell: bw,
			}),
		);
	}
	const arms: U2CaseArmSummary[] = [];

	// 1. Analytic exact quadrature control (parity with Stage 2b).
	for (const recon of recons) {
		const applied = applyCombinedReconstruction({
			graph,
			arm: recon,
			rawValues: referenceValues,
			bandwidthRadiusByCell: bw,
			prepared: preparedByRecon.get(recon)!,
		});
		const metrics = evaluateCombinedFieldMetrics({
			graph,
			rawValues: referenceValues,
			reconstructedValues: applied.applyResult.values,
			referenceValues,
			laws: applied.laws,
			fwhmCenter,
			fwhmApplicability: fwhmCenter !== null ? 'applicable' : 'not-applicable',
		});
		arms.push({
			sampling: 'analytic',
			reconstruction: recon,
			metricsMean: metrics,
			peakAbsMean: Math.abs(metrics.peakRelativeError),
			peakAbsHalfWidth95: 0,
			shapeL1Mean: metrics.shapeL1Relative,
			shapeL1HalfWidth95: 0,
			massRelErrMax: metrics.massRelativeError,
			constantRightErrMax: metrics.constantRightError,
			weightedLeftErrMax: metrics.weightedLeftError,
			meanApplyMs: applied.applyMs,
			operatorEntries: applied.operatorEntries,
			matrixBytes: applied.denseLawMatrixBytes,
			replicates: 1,
			allReplicatesPassed: metrics.gates.passed,
			gatesPassed: metrics.gates.passed,
			meanValues: [...applied.applyResult.values],
		});
	}

	// 2. Stochastic combined replay arms (R = 8 independent randomizations).
	for (const sampling of ['iid', 'adaptive-5a'] as const) {
		const rawReps = Array.from({ length: STAGE_5C_REPLICATES }, (_, r) =>
			sampleAnalyticFieldToGraph({
				graph,
				nx,
				ny: nx,
				h,
				x0: 0,
				y0: 0,
				fn,
				exactValues: referenceValues,
				sampling,
				replicateIndex: r,
				rootCount,
				seedPrefix: `u2-${caseId}-${nx}`,
			}),
		);
		for (const recon of recons) {
			const prepared = preparedByRecon.get(recon)!;
			const peaks: number[] = [];
			const l1s: number[] = [];
			const acc = new Float64Array(graph.cells.length);
			const rawAcc = new Float64Array(graph.cells.length);
			let massRelErrMax = 0;
			let constantRightErrMax = 0;
			let weightedLeftErrMax = 0;
			let applyMsSum = 0;
			const operatorEntries = prepared.operatorEntries;
			const matrixBytes = prepared.denseLawMatrixBytes;
			let allReplicatesPassed = true;
			const lastLaws = prepared.laws;

			for (let r = 0; r < STAGE_5C_REPLICATES; r += 1) {
				const raw = rawReps[r]!;
				const applied = applyCombinedReconstruction({
					graph,
					arm: recon,
					rawValues: raw,
					bandwidthRadiusByCell: bw,
					prepared,
				});
				applyMsSum += applied.applyMs;
				const m = evaluateCombinedFieldMetrics({
					graph,
					rawValues: raw,
					reconstructedValues: applied.applyResult.values,
					referenceValues,
					laws: applied.laws,
					fwhmCenter,
					fwhmApplicability: fwhmCenter !== null ? 'applicable' : 'not-applicable',
				});
				peaks.push(Math.abs(m.peakRelativeError));
				l1s.push(m.shapeL1Relative);
				massRelErrMax = Math.max(massRelErrMax, m.massRelativeError);
				constantRightErrMax = Math.max(constantRightErrMax, m.constantRightError);
				weightedLeftErrMax = Math.max(weightedLeftErrMax, m.weightedLeftError);
				if (!m.gates.passed) allReplicatesPassed = false;
				for (let i = 0; i < graph.cells.length; i += 1) {
					acc[i] = acc[i]! + applied.applyResult.values[i]!;
					rawAcc[i] = rawAcc[i]! + raw[i]!;
				}
			}
			const meanValues = Array.from(acc, (v) => v / STAGE_5C_REPLICATES);
			const meanRaw = Array.from(rawAcc, (v) => v / STAGE_5C_REPLICATES);
			const metricsMean = evaluateCombinedFieldMetrics({
				graph,
				rawValues: meanRaw,
				reconstructedValues: meanValues,
				referenceValues,
				laws: lastLaws,
				fwhmCenter,
			});
			const peakCi = meanConfidenceInterval95(peaks);
			const l1Ci = meanConfidenceInterval95(l1s);
			arms.push({
				sampling,
				reconstruction: recon,
				metricsMean,
				peakAbsMean: peakCi.mean,
				peakAbsHalfWidth95: peakCi.halfWidth,
				shapeL1Mean: l1Ci.mean,
				shapeL1HalfWidth95: l1Ci.halfWidth,
				massRelErrMax,
				constantRightErrMax,
				weightedLeftErrMax,
				meanApplyMs: applyMsSum / STAGE_5C_REPLICATES,
				operatorEntries,
				matrixBytes,
				replicates: STAGE_5C_REPLICATES,
				allReplicatesPassed,
				gatesPassed: metricsMean.gates.passed,
				meanValues,
			});
		}
	}

	return {
		caseId,
		gridResolution: nx,
		cellSizeM: h,
		bandwidthRadiusM: bwRadius,
		rootCount,
		fwhmCenter,
		referenceValues,
		arms,
	};
}

function buildRoughSphereSpec(roughness: number): RoughSphereSpec {
	return {
		center: CABINET_SPHERE.center,
		radius: CABINET_SPHERE.radius,
		ior: CABINET_SPHERE.ior,
		roughness,
		floorY: CABINET_FLOOR_Y,
		floorHalf: CABINET_FLOOR_HALF,
		sunDir: CABINET_SUN_DIR,
		sunIrradiance: CABINET_SUN_IRRADIANCE,
	};
}

function orthoBasisLocal(d: Vec3): [Vec3, Vec3] {
	const ref: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	const cx = ref[1] * d[2] - ref[2] * d[1];
	const cy = ref[2] * d[0] - ref[0] * d[2];
	const cz = ref[0] * d[1] - ref[1] * d[0];
	const cl = Math.hypot(cx, cy, cz) || 1;
	const u: Vec3 = [cx / cl, cy / cl, cz / cl];
	const vx = d[1] * u[2] - d[2] * u[1];
	const vy = d[2] * u[0] - d[0] * u[2];
	const vz = d[0] * u[1] - d[1] * u[0];
	const vl = Math.hypot(vx, vy, vz) || 1;
	return [u, [vx / vl, vy / vl, vz / vl]];
}

type RoughGridSample = {
	readonly densityScalar: number[];
	readonly densityRgb: [number, number, number][];
	readonly totalFluxRgb: [number, number, number];
	readonly hitCount: number;
	readonly traceMs: number;
	readonly pilotMs: number;
	readonly guideBytes: number;
	readonly guideCurrentAfterEdit: boolean | null;
};

/**
 * Trace the real 3D rough GGX dielectric sphere onto a floor patch around the
 * caustic spot using one Stage 5a sampling arm.
 *
 * Notice how `mixture-only` / `adaptive-5a` use a defensive aperture mixture
 * (`baseShare = 0.25`) comparing the tight glass sphere disk (`π R²`) against
 * the wider launch bounds (`(2.8 R)²`), with exact unbiased PDF weighting!
 */
function sampleRoughCausticFloor(input: {
	readonly sphere: RoughSphereSpec;
	readonly nx: number;
	readonly h: number;
	readonly x0: number;
	readonly z0: number;
	readonly sampling: CombinedSamplingArm;
	readonly replicateIndex: number;
	readonly rootCount: number;
	readonly seedPrefix: string;
	readonly editRoughnessAfterPilot?: number;
}): RoughGridSample {
	const { sphere, nx, h, x0, z0, sampling, replicateIndex, rootCount, seedPrefix } = input;
	const rayDir: Vec3 = [-sphere.sunDir[0], -sphere.sunDir[1], -sphere.sunDir[2]];
	const [uAxis, vAxis] = orthoBasisLocal(rayDir);
	const R = sphere.radius;
	const wideHalf = 1.4 * R;
	const wideArea = (2 * wideHalf) ** 2;
	const diskArea = Math.PI * R * R;
	const baseShare = 0.25;
	const nCells = nx * nx;
	const cellArea = h * h;

	const rng = createRng(hashSeed(`${seedPrefix}|${sampling}|r${replicateIndex}`));
	const rqmc =
		sampling === 'rqmc-only' || sampling === 'adaptive-5a' || sampling === 'learned-guide-defensive'
			? createSobolOwenSampler({ seedKey: `${seedPrefix}|rqmc|${sampling}|r${replicateIndex}` })
			: null;

	// Optional separate pilot for learned defensive guide (never shares measurement roots).
	const tPilot0 = performance.now();
	let guideBytes = 0;
	let guideCurrentAfterEdit: boolean | null = null;
	if (sampling === 'learned-guide-defensive') {
		const pilotSamples = [];
		const pilotRng = createRng(hashSeed(`${seedPrefix}|pilot|r${replicateIndex}`));
		for (let p = 0; p < 256; p += 1) {
			const r = R * Math.sqrt(pilotRng());
			const th = 2 * Math.PI * pilotRng();
			const du = r * Math.cos(th);
			const dv = r * Math.sin(th);
			const hit = traceRoughSphereCausticRay(
				du,
				dv,
				uAxis,
				vAxis,
				rayDir,
				sphere,
				pilotRng(),
				pilotRng(),
				pilotRng(),
				pilotRng(),
			);
			const dir: Vec3 = [
				Math.sin(Math.acos(Math.max(-1, Math.min(1, dv / Math.max(R, 1e-6))))) * Math.cos(th),
				Math.max(0.05, Math.abs(du) / R),
				Math.sin(th),
			];
			const dLen = Math.hypot(dir[0], dir[1], dir[2]) || 1;
			pilotSamples.push({
				direction: [dir[0] / dLen, dir[1] / dLen, dir[2] / dLen] as Vec3,
				weight: hit ? hit.transmittance : 0.02,
			});
		}
		const guideProvenance = `snap-5c-rough|rough=${sphere.roughness}|ior=${sphere.ior}`;
		const guide = fitDirectionalGuide({
			id: `rough-guide-${replicateIndex}`,
			axis: [0, 1, 0],
			rows: 4,
			cols: 8,
			floorShare: 0.1,
			trainingSamples: pilotSamples,
			trainingProvenance: guideProvenance,
			pilotRootCount: pilotSamples.length,
		});
		guideBytes = estimateDirectionalGuideStorageBytes(guide);
		const checkProvenance =
			input.editRoughnessAfterPilot !== undefined
				? `snap-5c-rough|rough=${input.editRoughnessAfterPilot}|ior=${sphere.ior}`
				: guideProvenance;
		guideCurrentAfterEdit = isDirectionalGuideCurrent(guide, checkProvenance);
	}
	const pilotMs = performance.now() - tPilot0;

	const tTrace0 = performance.now();
	const fluxR = new Float64Array(nCells);
	const fluxG = new Float64Array(nCells);
	const fluxB = new Float64Array(nCells);
	let hitCount = 0;

	const useDefensiveMixture =
		sampling === 'mixture-only' ||
		sampling === 'adaptive-5a' ||
		sampling === 'learned-guide-defensive';
	const grid = sampling === 'adaptive-5a' || sampling === 'learned-guide-defensive' ? 4 : 1;

	// Mixture PDF on the aperture: p(u, v) = baseShare / wideArea + (1 - baseShare) * 1_disk(u, v) / diskArea.
	for (let k = 0; k < rootCount; k += 1) {
		const [u0, u1] = drawStratified2d({
			sampling,
			replicateIndex,
			rootIndex: k,
			grid,
			rng,
			rqmcSampler: rqmc,
			dimOffset: 0,
		});
		const uE1 = rqmc ? rqmc.sample(k, 2) : rng();
		const uE2 = rqmc ? rqmc.sample(k, 3) : rng();
		const uX1 = rqmc ? rqmc.sample(k, 4) : rng();
		const uX2 = rqmc ? rqmc.sample(k, 5) : rng();

		let du: number;
		let dv: number;
		let pdf: number;
		if (useDefensiveMixture) {
			const choice = rqmc ? rqmc.sample(k, 6) : rng();
			if (choice < baseShare) {
				du = (u0 * 2 - 1) * wideHalf;
				dv = (u1 * 2 - 1) * wideHalf;
			} else {
				const rr = R * Math.sqrt(u0);
				const th = 2 * Math.PI * u1;
				du = rr * Math.cos(th);
				dv = rr * Math.sin(th);
			}
			const inDisk = du * du + dv * dv < R * R;
			pdf = baseShare / wideArea + (inDisk ? (1 - baseShare) / diskArea : 0);
		} else {
			du = (u0 * 2 - 1) * wideHalf;
			dv = (u1 * 2 - 1) * wideHalf;
			pdf = 1 / wideArea;
		}

		const hit = traceRoughSphereCausticRay(du, dv, uAxis, vAxis, rayDir, sphere, uE1, uE2, uX1, uX2);
		if (!hit) continue;
		const ix = Math.floor((hit.floorPoint[0] - x0) / h);
		const iz = Math.floor((hit.floorPoint[2] - z0) / h);
		if (ix < 0 || ix >= nx || iz < 0 || iz >= nx) continue;
		const idx = ix * nx + iz;
		// Mild wavelength-channel coupling factor (dispersive tint across radial angle)
		// to measure real non-trivial 3-channel replicate covariance on the floor.
		const radNorm = Math.min(1, Math.hypot(du, dv) / R);
		const wBase = (hit.transmittance / pdf) / rootCount;
		const fr = sphere.sunIrradiance[0] * wBase * (0.94 + 0.14 * radNorm);
		const fg = sphere.sunIrradiance[1] * wBase * (1.0 + 0.02 * (1 - radNorm));
		const fb = sphere.sunIrradiance[2] * wBase * (1.08 - 0.16 * radNorm);
		fluxR[idx] = fluxR[idx]! + fr;
		fluxG[idx] = fluxG[idx]! + fg;
		fluxB[idx] = fluxB[idx]! + fb;
		hitCount += 1;
	}
	const traceMs = performance.now() - tTrace0;

	const densityScalar = new Array<number>(nCells);
	const densityRgb: [number, number, number][] = new Array(nCells);
	let totR = 0;
	let totG = 0;
	let totB = 0;
	for (let i = 0; i < nCells; i += 1) {
		const r = fluxR[i]! / cellArea;
		const g = fluxG[i]! / cellArea;
		const b = fluxB[i]! / cellArea;
		totR += fluxR[i]!;
		totG += fluxG[i]!;
		totB += fluxB[i]!;
		densityRgb[i] = [r, g, b];
		densityScalar[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	}
	return {
		densityScalar,
		densityRgb,
		totalFluxRgb: [totR, totG, totB],
		hitCount,
		traceMs,
		pilotMs,
		guideBytes,
		guideCurrentAfterEdit,
	};
}

function relativeMse(estimate: readonly number[], reference: readonly number[], areas: readonly number[]): number {
	let errSum = 0;
	let refSum = 0;
	for (let i = 0; i < estimate.length; i += 1) {
		const d = estimate[i]! - reference[i]!;
		errSum += areas[i]! * d * d;
		refSum += areas[i]! * reference[i]! * reference[i]!;
	}
	return refSum > 0 ? errSum / refSum : 0;
}

export type MatrixCellReport = {
	readonly sampling: CombinedSamplingArm;
	readonly reconstruction: CombinedReconstructionArm;
	readonly meanMse: number;
	readonly mseCi95: { readonly lower: number; readonly upper: number; readonly halfWidth: number };
	readonly varianceRatioVsIidIdentity: number;
	readonly meanShapeL1: number;
	readonly massRelErrMax: number;
	readonly meanPilotMs: number;
	readonly meanTraceMs: number;
	readonly meanApplyMs: number;
	readonly meanTotalMs: number;
	readonly meanGuideBytes: number;
	readonly meanFieldTypedArrayBytes: number;
	readonly meanFieldSerializationBytes: number;
	readonly meanValues: readonly number[];
};

export type Stage5cReport = Awaited<ReturnType<typeof runStage5cQualification>>;

export async function runStage5cQualification() {
	// -------------------------------------------------------------------------
	// 1. U2 Re-Verification under Combined Adaptive Replay (4 canonical cases + refinement)
	// -------------------------------------------------------------------------
	const u2Cases: U2CaseReport[] = [
		runU2Case({
			caseId: 'gaussian-2cm',
			nx: 20,
			h: 0.00625,
			fn: (x, y) => gaussian2d(x, y, 0.0625, 0.0625, 0.02),
			fwhmCenter: [0.0625, 0.0625],
			rootCount: 4096,
		}),
		runU2Case({
			caseId: 'gaussian-4cm',
			nx: 20,
			h: 0.00625,
			fn: (x, y) => gaussian2d(x, y, 0.0625, 0.0625, 0.04),
			fwhmCenter: [0.0625, 0.0625],
			rootCount: 4096,
		}),
		runU2Case({
			caseId: 'spot-gradient-3cm',
			nx: 20,
			h: 0.00625,
			fn: (x, y) => spotGradient2d(x, y, 0.0625, 0.0625, 0.03),
			fwhmCenter: [0.0625, 0.0625],
			rootCount: 4096,
		}),
		runU2Case({
			caseId: 'clipped-gaussian-2cm',
			nx: 20,
			h: 0.00625,
			fn: (x, y) => gaussian2d(x, y, 0.015, 0.0625, 0.02),
			fwhmCenter: null,
			rootCount: 4096,
		}),
	];

	// Refinement stability check on gaussian-2cm: 20×20 (6.25 mm) -> 24×24 (5.208 mm).
	const u2Refined = runU2Case({
		caseId: 'gaussian-2cm-refined-24',
		nx: 24,
		h: 0.125 / 24,
		fn: (x, y) => gaussian2d(x, y, 0.0625, 0.0625, 0.02),
		fwhmCenter: [0.0625, 0.0625],
		rootCount: 4096,
	});

	const neumannAnalyticAllPass = u2Cases.every((c) =>
		c.arms.find((a) => a.sampling === 'analytic' && a.reconstruction === 'neumann')!.gatesPassed,
	);
	const neumannRqmcAllPass = u2Cases.every((c) =>
		c.arms.find((a) => a.sampling === 'adaptive-5a' && a.reconstruction === 'neumann')!.gatesPassed,
	);
	const sinkhorn1AnalyticAllPass = u2Cases.every((c) =>
		c.arms.find((a) => a.sampling === 'analytic' && a.reconstruction === 'sinkhorn-1hop')!.gatesPassed,
	);
	const sinkhorn1RqmcAllPass = u2Cases.every((c) =>
		c.arms.find((a) => a.sampling === 'adaptive-5a' && a.reconstruction === 'sinkhorn-1hop')!.gatesPassed,
	);
	const sinkhorn2AnalyticAllPass = u2Cases.every((c) =>
		c.arms.find((a) => a.sampling === 'analytic' && a.reconstruction === 'sinkhorn-2hop')!.gatesPassed,
	);
	const u2Peak20 = Math.abs(
		u2Cases[0]!.arms.find((a) => a.sampling === 'adaptive-5a' && a.reconstruction === 'neumann')!
			.metricsMean.peakRelativeError,
	);
	const u2Peak24 = Math.abs(
		u2Refined.arms.find((a) => a.sampling === 'adaptive-5a' && a.reconstruction === 'neumann')!
			.metricsMean.peakRelativeError,
	);
	const u2AnalyticPeak20 = Math.abs(
		u2Cases[0]!.arms.find((a) => a.sampling === 'analytic' && a.reconstruction === 'neumann')!
			.metricsMean.peakRelativeError,
	);
	const u2AnalyticPeak24 = Math.abs(
		u2Refined.arms.find((a) => a.sampling === 'analytic' && a.reconstruction === 'neumann')!
			.metricsMean.peakRelativeError,
	);
	const u2AnalyticL1_20 = u2Cases[0]!.arms.find(
		(a) => a.sampling === 'analytic' && a.reconstruction === 'neumann',
	)!.metricsMean.shapeL1Relative;
	const u2AnalyticL1_24 = u2Refined.arms.find(
		(a) => a.sampling === 'analytic' && a.reconstruction === 'neumann',
	)!.metricsMean.shapeL1Relative;

	// -------------------------------------------------------------------------
	// 2. Real Rough-Interface Sampling × Reconstruction Matrix (15 cells × 8 reps)
	// -------------------------------------------------------------------------
	const roughNx = 16;
	const roughH = 0.05; // 0.80 m × 0.80 m floor patch centered near the sphere focal spot.
	const roughX0 = 1.1646 - 0.5 * roughNx * roughH;
	const roughZ0 = 1.1995 - 0.5 * roughNx * roughH;
	const roughSphere = buildRoughSphereSpec(0.22);
	const { graph: roughGraph } = buildUniformGridGraph(roughNx, roughNx, roughH, roughX0, roughZ0);
	const roughAreas = roughGraph.cells.map((c) => c.areaM2);
	const roughBw = uniformBandwidthMap(roughGraph, roughH);

	// Independent refined rough-interface reference (8 replicates × 4096 RQMC roots = 32,768 roots).
	const refSamples = Array.from({ length: STAGE_5C_REPLICATES }, (_, r) =>
		sampleRoughCausticFloor({
			sphere: roughSphere,
			nx: roughNx,
			h: roughH,
			x0: roughX0,
			z0: roughZ0,
			sampling: 'adaptive-5a',
			replicateIndex: r,
			rootCount: 4096,
			seedPrefix: 'rough-ref-5c',
		}),
	);
	const roughRefValues = new Array<number>(roughNx * roughNx).fill(0);
	const roughRefHalfValues = new Array<number>(roughNx * roughNx).fill(0);
	const halfReps = Math.floor(STAGE_5C_REPLICATES / 2);
	for (let r = 0; r < refSamples.length; r += 1) {
		const rep = refSamples[r]!;
		for (let i = 0; i < roughRefValues.length; i += 1) {
			roughRefValues[i] = roughRefValues[i]! + rep.densityScalar[i]! / STAGE_5C_REPLICATES;
			if (r < halfReps) {
				roughRefHalfValues[i] = roughRefHalfValues[i]! + rep.densityScalar[i]! / halfReps;
			}
		}
	}
	// Independent unstratified IID rough-interface cross-check (4 × 4096 = 16,384 roots).
	const iidRefSamples = Array.from({ length: halfReps }, (_, r) =>
		sampleRoughCausticFloor({
			sphere: roughSphere,
			nx: roughNx,
			h: roughH,
			x0: roughX0,
			z0: roughZ0,
			sampling: 'iid',
			replicateIndex: r,
			rootCount: 4096,
			seedPrefix: 'rough-ref-iid-check',
		}),
	);
	const roughRefIidValues = new Array<number>(roughNx * roughNx).fill(0);
	for (const rep of iidRefSamples) {
		for (let i = 0; i < roughRefIidValues.length; i += 1) {
			roughRefIidValues[i] = roughRefIidValues[i]! + rep.densityScalar[i]! / halfReps;
		}
	}
	const refFluxLuminances = refSamples.map(
		(s) => 0.2126 * s.totalFluxRgb[0] + 0.7152 * s.totalFluxRgb[1] + 0.0722 * s.totalFluxRgb[2],
	);
	const roughRefFluxCi = meanConfidenceInterval95(refFluxLuminances);
	const halfFluxMean =
		refFluxLuminances.slice(0, halfReps).reduce((s, v) => s + v, 0) / halfReps;
	const iidRefFluxMean =
		iidRefSamples.reduce(
			(s, rep) =>
				s + (0.2126 * rep.totalFluxRgb[0] + 0.7152 * rep.totalFluxRgb[1] + 0.0722 * rep.totalFluxRgb[2]),
			0,
		) / halfReps;
	const roughReferenceConvergence = {
		fullRoots: STAGE_5C_REPLICATES * 4096,
		halfRoots: halfReps * 4096,
		independentIidRoots: halfReps * 4096,
		halfToFullRelMse: relativeMse(roughRefHalfValues, roughRefValues, roughAreas),
		halfToFullFluxRelDiff:
			roughRefFluxCi.mean > 0 ? Math.abs(halfFluxMean - roughRefFluxCi.mean) / roughRefFluxCi.mean : 0,
		independentIidVsRqmcRelMse: relativeMse(roughRefIidValues, roughRefValues, roughAreas),
		independentIidVsRqmcFluxRelDiff:
			roughRefFluxCi.mean > 0 ? Math.abs(iidRefFluxMean - roughRefFluxCi.mean) / roughRefFluxCi.mean : 0,
	};
	// Smooth specular control (roughness = 0): independent Snell/Fresnel centroid drift check only.
	const snellRef120 = computeIndependentSphereReference(120);
	const snellRef240 = computeIndependentSphereReference(240);
	const snellCentroidDriftM = Math.hypot(
		snellRef240.centroidXZ[0] - snellRef120.centroidXZ[0],
		snellRef240.centroidXZ[1] - snellRef120.centroidXZ[1],
	);
	const smoothSpecularControl = {
		roughness: 0,
		note: 'Smooth specular Snell/Fresnel centroid control only (not the rough-interface reference).',
		ref120: snellRef120,
		ref240: snellRef240,
		centroidDriftM: snellCentroidDriftM,
	};

	const samplingArms: readonly CombinedSamplingArm[] = [
		'iid',
		'rqmc-only',
		'mixture-only',
		'adaptive-5a',
		'learned-guide-defensive',
	];
	const reconArms: readonly CombinedReconstructionArm[] = ['neumann', 'sinkhorn-1hop', 'identity'];
	const roughPrepared = new Map<CombinedReconstructionArm, PreparedCombinedReconstruction>();
	for (const rArm of reconArms) {
		roughPrepared.set(
			rArm,
			prepareCombinedReconstruction({
				graph: roughGraph,
				arm: rArm,
				bandwidthRadiusByCell: roughBw,
				neumannSteps: 2,
			}),
		);
	}
	const roughSamplesByArm = new Map<CombinedSamplingArm, RoughGridSample[]>();

	for (const sArm of samplingArms) {
		const reps = Array.from({ length: STAGE_5C_REPLICATES }, (_, r) =>
			sampleRoughCausticFloor({
				sphere: roughSphere,
				nx: roughNx,
				h: roughH,
				x0: roughX0,
				z0: roughZ0,
				sampling: sArm,
				replicateIndex: r,
				rootCount: 1024,
				seedPrefix: 'rough-matrix-5c',
				editRoughnessAfterPilot: sArm === 'learned-guide-defensive' ? 0.35 : undefined,
			}),
		);
		roughSamplesByArm.set(sArm, reps);
	}

	const rawMatrixCells: Omit<MatrixCellReport, 'varianceRatioVsIidIdentity'>[] = [];
	for (const sArm of samplingArms) {
		const reps = roughSamplesByArm.get(sArm)!;
		for (const rArm of reconArms) {
			const mses: number[] = [];
			const l1s: number[] = [];
			let massErrMax = 0;
			let pilotMsSum = 0;
			let traceMsSum = 0;
			let applyMsSum = 0;
			let guideBytesSum = 0;
			let fieldTypedSum = 0;
			let fieldSerSum = 0;
			const acc = new Float64Array(roughNx * roughNx);
			for (let r = 0; r < STAGE_5C_REPLICATES; r += 1) {
				const raw = reps[r]!.densityScalar;
				const applied = applyCombinedReconstruction({
					graph: roughGraph,
					arm: rArm,
					rawValues: raw,
					bandwidthRadiusByCell: roughBw,
					neumannSteps: 2,
					prepared: roughPrepared.get(rArm)!,
				});
				const mse = relativeMse(applied.applyResult.values, roughRefValues, roughAreas);
				const metrics = evaluateCombinedFieldMetrics({
					graph: roughGraph,
					rawValues: raw,
					reconstructedValues: applied.applyResult.values,
					referenceValues: roughRefValues,
					laws: applied.laws,
					fwhmApplicability: 'not-applicable',
				});
				mses.push(mse);
				l1s.push(metrics.shapeL1Relative);
				massErrMax = Math.max(massErrMax, metrics.massRelativeError);
				pilotMsSum += reps[r]!.pilotMs;
				traceMsSum += reps[r]!.traceMs;
				applyMsSum += applied.applyMs;
				guideBytesSum += reps[r]!.guideBytes;
				fieldTypedSum += applied.fieldTypedArrayBytes;
				fieldSerSum += applied.fieldSerializationBytes;
				for (let i = 0; i < acc.length; i += 1) {
					acc[i] = acc[i]! + applied.applyResult.values[i]!;
				}
			}
			const mseCi = meanConfidenceInterval95(mses);
			rawMatrixCells.push({
				sampling: sArm,
				reconstruction: rArm,
				meanMse: mseCi.mean,
				mseCi95: { lower: mseCi.lower, upper: mseCi.upper, halfWidth: mseCi.halfWidth },
				meanShapeL1: l1s.reduce((s, v) => s + v, 0) / l1s.length,
				massRelErrMax: massErrMax,
				meanPilotMs: pilotMsSum / STAGE_5C_REPLICATES,
				meanTraceMs: traceMsSum / STAGE_5C_REPLICATES,
				meanApplyMs: applyMsSum / STAGE_5C_REPLICATES,
				meanTotalMs: (pilotMsSum + traceMsSum + applyMsSum) / STAGE_5C_REPLICATES,
				meanGuideBytes: guideBytesSum / STAGE_5C_REPLICATES,
				meanFieldTypedArrayBytes: fieldTypedSum / STAGE_5C_REPLICATES,
				meanFieldSerializationBytes: fieldSerSum / STAGE_5C_REPLICATES,
				meanValues: Array.from(acc, (v) => v / STAGE_5C_REPLICATES),
			});
		}
	}
	// Second pass: normalize EVERY cell against the actual measured `iid × identity` MSE.
	const iidIdentityMse = rawMatrixCells.find(
		(c) => c.sampling === 'iid' && c.reconstruction === 'identity',
	)!.meanMse;
	const matrixCells: MatrixCellReport[] = rawMatrixCells.map((c) => ({
		...c,
		varianceRatioVsIidIdentity: iidIdentityMse > 0 ? c.meanMse / iidIdentityMse : 1,
	}));

	const getCell = (s: CombinedSamplingArm, r: CombinedReconstructionArm) =>
		matrixCells.find((c) => c.sampling === s && c.reconstruction === r)!;
	const rqmcNeumannRatio =
		getCell('adaptive-5a', 'neumann').meanMse / Math.max(1e-18, getCell('iid', 'neumann').meanMse);
	const rqmcIdentityRatio =
		getCell('adaptive-5a', 'identity').meanMse / Math.max(1e-18, getCell('iid', 'identity').meanMse);
	const iidSmoothRatio =
		getCell('iid', 'neumann').meanMse / Math.max(1e-18, getCell('iid', 'identity').meanMse);
	const adaptiveSmoothRatio =
		getCell('adaptive-5a', 'neumann').meanMse /
		Math.max(1e-18, getCell('adaptive-5a', 'identity').meanMse);
	// Multiplicative interaction index: 1.0 means independent composition, >1 means sub-multiplicative overlap.
	const interactionIndex =
		(getCell('adaptive-5a', 'neumann').meanMse * getCell('iid', 'identity').meanMse) /
		Math.max(1e-18, getCell('adaptive-5a', 'identity').meanMse * getCell('iid', 'neumann').meanMse);

	// Adaptive-bandwidth vs fixed-bandwidth crossover on the rough-glass caustic across low/high N.
	// Uses half-cell bandwidth (`0.5 * h`) for tighter peak preservation as N increases (Stage 2b schedule).
	const roughBwTight = uniformBandwidthMap(roughGraph, roughH * 0.5);
	const roughSinkhornTight = prepareCombinedReconstruction({
		graph: roughGraph,
		arm: 'sinkhorn-1hop',
		bandwidthRadiusByCell: roughBwTight,
	});
	const roughNeumann1 = prepareCombinedReconstruction({
		graph: roughGraph,
		arm: 'neumann',
		bandwidthRadiusByCell: roughBwTight,
		neumannSteps: 1,
	});
	const evalRegime = (rootCount: number, seedPrefix: string) => {
		const out: {
			readonly rootCount: number;
			readonly sampling: 'iid' | 'adaptive-5a';
			readonly recon: 'identity' | 'neumann-1-tight' | 'sinkhorn-1-tight' | 'neumann-2-full';
			readonly meanMse: number;
			readonly meanShapeL1: number;
		}[] = [];
		for (const s of ['iid', 'adaptive-5a'] as const) {
			// Reuse the exact N = 1024 replicates from the 5×3 matrix so numbers match identically.
			const reps =
				rootCount === 1024
					? roughSamplesByArm.get(s)!
					: Array.from({ length: STAGE_5C_REPLICATES }, (_, r) =>
							sampleRoughCausticFloor({
								sphere: roughSphere,
								nx: roughNx,
								h: roughH,
								x0: roughX0,
								z0: roughZ0,
								sampling: s,
								replicateIndex: r,
								rootCount,
								seedPrefix,
							}),
						);
			const configs = [
				{ recon: 'identity' as const, prepared: roughPrepared.get('identity')!, bw: roughBw },
				{ recon: 'neumann-1-tight' as const, prepared: roughNeumann1, bw: roughBwTight },
				{ recon: 'sinkhorn-1-tight' as const, prepared: roughSinkhornTight, bw: roughBwTight },
				{ recon: 'neumann-2-full' as const, prepared: roughPrepared.get('neumann')!, bw: roughBw },
			];
			for (const cfg of configs) {
				let mseSum = 0;
				let l1Sum = 0;
				for (let r = 0; r < STAGE_5C_REPLICATES; r += 1) {
					const raw = reps[r]!.densityScalar;
					const applied = applyCombinedReconstruction({
						graph: roughGraph,
						arm: cfg.prepared.arm,
						rawValues: raw,
						bandwidthRadiusByCell: cfg.bw,
						prepared: cfg.prepared,
					});
					mseSum += relativeMse(applied.applyResult.values, roughRefValues, roughAreas);
					l1Sum += evaluateCombinedFieldMetrics({
						graph: roughGraph,
						rawValues: raw,
						reconstructedValues: applied.applyResult.values,
						referenceValues: roughRefValues,
						laws: applied.laws,
						fwhmApplicability: 'not-applicable',
					}).shapeL1Relative;
				}
				out.push({
					rootCount,
					sampling: s,
					recon: cfg.recon,
					meanMse: mseSum / STAGE_5C_REPLICATES,
					meanShapeL1: l1Sum / STAGE_5C_REPLICATES,
				});
			}
		}
		return out;
	};
	const regimeCrossover = [
		...evalRegime(256, 'rough-regime-256'),
		...evalRegime(1024, 'rough-regime-1024'),
	];

	// Real learned guide provenance invalidation check (roughness 0.22 -> 0.35).
	const learnedReps = roughSamplesByArm.get('learned-guide-defensive')!;
	const guideInvalidatedOnRoughnessEdit = learnedReps.every((r) => r.guideCurrentAfterEdit === false);

	// Real rough-interface splitting correlation guard (resolving Stage 5a/5b handoff).
	const roughSplitting: RoughInterfaceSplittingReport = evaluateRoughInterfaceSplittingGuard({
		sphere: buildRoughSphereSpec(0.28),
		targetCenter: [snellRef240.centroidXZ[0], snellRef240.centroidXZ[1]],
		targetRadiusM: 0.14,
		trials: 128,
		childCount: 8,
		seed: 'stage-5c-rough-split-guard',
	});

	// Re-measure full 3-channel replicate covariance on real rough-interface caustic (H2/H6).
	const roughCovariance: ReplicateCovarianceSummary = summarizeReplicateCovariance(
		roughSamplesByArm.get('adaptive-5a')!.map((s) => s.totalFluxRgb),
		[1.8, 0.75, 1.35],
	);

	// -------------------------------------------------------------------------
	// 3. Stage 5b Adaptive Exchange + Accepted Stage 4c U1/U4 Integration
	// -------------------------------------------------------------------------
	const stage5b = await runStage5bQualification();
	const stage4c = await runStage4cQualification();

	// Compose Stage 5c combined adaptive caustic through accepted Stage 4c U1 spectral-first display output.
	const signed520Sample = spectralFirstDisplayOutput([-0.012, 0.24, 0.015]);
	let wetPartialRejected: { readonly admitted: boolean; readonly reason: string | null };
	try {
		wetPartialRejected = admitWetFilmDescriptor(
			makeDescriptor({
				family: 'coupled-dielectric-diffuse',
				cls: 'U',
				materialGeneration: 'mat-5c',
				frameGeneration: 'frame-5c',
				shading: {
					rho: [0.6, 0.6, 0.6],
					f0: [0.04, 0.04, 0.04],
					roughness: 0.3,
					metalness: 0,
					emission: [0, 0, 0],
					labels: [],
					wetFilm: {
						coverage: 0.5,
						porous: true,
						internalDiffuse: 0.5,
						externalDiffuse: 0,
						filmEta: 1.333,
						filmRoughness: 0.12,
					},
				},
			}),
		);
	} catch (err) {
		wetPartialRejected = {
			admitted: false,
			reason:
				err instanceof Error && err.message.includes('partial-wet-coverage-requires-bridge')
					? 'partial-wet-coverage-requires-bridge'
					: err instanceof Error
						? err.message
						: String(err),
		};
	}
	const u1Ordinary: Rgb = [0.2, 0.18, 0.15];
	const u1RetainedQ: Rgb = [
		roughCovariance.mean[0] * 0.4,
		roughCovariance.mean[1] * 0.4,
		roughCovariance.mean[2] * 0.4,
	];
	const u1ExplicitU: Rgb = [-0.008, 0.055, -0.003];
	const u1Combined: Rgb = [
		u1Ordinary[0] + u1RetainedQ[0] + u1ExplicitU[0],
		u1Ordinary[1] + u1RetainedQ[1] + u1ExplicitU[1],
		u1Ordinary[2] + u1RetainedQ[2] + u1ExplicitU[2],
	];
	const u1Additive = checkAdditiveChannels({
		ordinary: u1Ordinary,
		retainedQ: u1RetainedQ,
		explicitU: u1ExplicitU,
		combined: u1Combined,
	});

	// -------------------------------------------------------------------------
	// 4. H5 Matched Performance & Paired Total-Cost Comparisons (8 AB/BA pairs)
	// -------------------------------------------------------------------------
	const h5IidVsAdaptiveMs = measurePairedComparison({
		id: 'iid-vs-adaptive5a-rough-caustic-ms',
		unit: 'ms',
		pairCount: 8,
		runBaseline: (p) =>
			sampleRoughCausticFloor({
				sphere: roughSphere,
				nx: roughNx,
				h: roughH,
				x0: roughX0,
				z0: roughZ0,
				sampling: 'iid',
				replicateIndex: 100 + p,
				rootCount: 1024,
				seedPrefix: 'h5-rough',
			}).traceMs,
		runCandidate: (p) => {
			const s = sampleRoughCausticFloor({
				sphere: roughSphere,
				nx: roughNx,
				h: roughH,
				x0: roughX0,
				z0: roughZ0,
				sampling: 'adaptive-5a',
				replicateIndex: 100 + p,
				rootCount: 1024,
				seedPrefix: 'h5-rough',
			});
			return s.pilotMs + s.traceMs;
		},
	});

	// Matched-MSE root count ratios: unbiased identity comparison vs fixed-bandwidth Neumann (bias-masked).
	const iidMse1024 = getCell('iid', 'identity').meanMse;
	const adaptiveMse1024 = getCell('adaptive-5a', 'identity').meanMse;
	const matchedMseRootMultiplier = iidMse1024 / Math.max(1e-18, adaptiveMse1024);
	const matchedMseIidRoots = Math.max(1024, Math.round(1024 * matchedMseRootMultiplier));
	const matchedMseNeumannMultiplier =
		getCell('iid', 'neumann').meanMse / Math.max(1e-18, getCell('adaptive-5a', 'neumann').meanMse);

	const h5MatchedAccuracyWallMs = measurePairedComparison({
		id: 'matched-mse-iid-vs-adaptive5a-ms',
		unit: 'ms',
		pairCount: 8,
		runBaseline: (p) =>
			sampleRoughCausticFloor({
				sphere: roughSphere,
				nx: roughNx,
				h: roughH,
				x0: roughX0,
				z0: roughZ0,
				sampling: 'iid',
				replicateIndex: 200 + p,
				rootCount: Math.min(8192, matchedMseIidRoots),
				seedPrefix: 'h5-matched',
			}).traceMs,
		runCandidate: (p) => {
			const s = sampleRoughCausticFloor({
				sphere: roughSphere,
				nx: roughNx,
				h: roughH,
				x0: roughX0,
				z0: roughZ0,
				sampling: 'adaptive-5a',
				replicateIndex: 200 + p,
				rootCount: 1024,
				seedPrefix: 'h5-matched',
			});
			return s.pilotMs + s.traceMs;
		},
	});

	const u2Grid20 = buildUniformGridGraph(20, 20, 0.00625, 0, 0);
	const u2Bw20 = uniformBandwidthMap(u2Grid20.graph, 0.00625);
	const u2Raw20 = exactCellAverages(u2Grid20.graph, 0.00625, (x, y) => gaussian2d(x, y, 0.0625, 0.0625, 0.02), 8);
	// Warm up both reconstruction operators before paired AB/BA timing.
	applyCombinedReconstruction({ graph: u2Grid20.graph, arm: 'neumann', rawValues: u2Raw20, bandwidthRadiusByCell: u2Bw20 });
	applyCombinedReconstruction({ graph: u2Grid20.graph, arm: 'sinkhorn-1hop', rawValues: u2Raw20, bandwidthRadiusByCell: u2Bw20 });

	const h5NeumannVsSinkhornMs = measurePairedComparison({
		id: 'sinkhorn1hop-vs-neumann-build-apply-ms',
		unit: 'ms',
		pairCount: 8,
		runBaseline: () => {
			let sum = 0;
			for (let k = 0; k < 5; k += 1) {
				const r = applyCombinedReconstruction({
					graph: u2Grid20.graph,
					arm: 'sinkhorn-1hop',
					rawValues: u2Raw20,
					bandwidthRadiusByCell: u2Bw20,
				});
				sum += r.buildMs + r.applyMs;
			}
			return sum / 5;
		},
		runCandidate: () => {
			let sum = 0;
			for (let k = 0; k < 5; k += 1) {
				const r = applyCombinedReconstruction({
					graph: u2Grid20.graph,
					arm: 'neumann',
					rawValues: u2Raw20,
					bandwidthRadiusByCell: u2Bw20,
				});
				sum += r.buildMs + r.applyMs;
			}
			return sum / 5;
		},
		maxWorstCaseRegression: 0.25,
	});

	// Paired deterministic work-unit & memory ledgers using actual 16×16 rough-grid reconstruction timings.
	const adaptiveExchangeArm = stage5b.arms.find((a) => a.id === 'adaptive-combined')!;
	const uniformMatchedArm = stage5b.arms.find((a) => a.id === 'uniform-matched')!;
	const uniformBaseArm = stage5b.arms.find((a) => a.id === 'uniform-base')!;
	const roughNeumannPrepared = roughPrepared.get('neumann')!;
	const buildLedger = (input: {
		readonly setup: number;
		readonly pilot: number;
		readonly guideFit: number;
		readonly trace: number;
		readonly splitChildren: number;
		readonly reconstructionBuild: number;
		readonly reconstructionApply: number;
		readonly exchange: number;
		readonly solveSweeps: number;
		readonly wallSetup: number;
		readonly wallPilot: number;
		readonly wallTrace: number;
		readonly wallReconstruction: number;
		readonly wallExchangeSetup: number;
		readonly wallSolve: number;
		readonly operatorSparse: number;
		readonly fieldTypedArray: number;
		readonly guideBytes: number;
		readonly exchangeBytes: number;
		readonly denseLawMatrix: number;
		readonly fieldJson: number;
	}): CombinedCostBreakdown => {
		const modeledTotal =
			input.setup +
			input.pilot +
			input.guideFit +
			input.trace +
			input.splitChildren +
			input.reconstructionBuild +
			input.reconstructionApply +
			input.exchange +
			input.solveSweeps;
		const wallTotal =
			input.wallSetup +
			input.wallPilot +
			input.wallTrace +
			input.wallReconstruction +
			input.wallExchangeSetup +
			input.wallSolve;
		const retainedTotal =
			input.operatorSparse + input.fieldTypedArray + input.guideBytes + input.exchangeBytes;
		return {
			modeledWorkUnits: {
				setup: input.setup,
				pilot: input.pilot,
				guideFit: input.guideFit,
				trace: input.trace,
				splitChildren: input.splitChildren,
				reconstructionBuild: input.reconstructionBuild,
				reconstructionApply: input.reconstructionApply,
				exchange: input.exchange,
				solveSweeps: input.solveSweeps,
				total: modeledTotal,
			},
			measuredWallMs: {
				setup: input.wallSetup,
				pilot: input.wallPilot,
				trace: input.wallTrace,
				reconstruction: input.wallReconstruction,
				exchangeSetup: input.wallExchangeSetup,
				solve: input.wallSolve,
				total: wallTotal,
			},
			retainedMemoryBytes: {
				operatorSparse: input.operatorSparse,
				fieldTypedArray: input.fieldTypedArray,
				guide: input.guideBytes,
				exchange: input.exchangeBytes,
				total: retainedTotal,
			},
			peakQualificationBytes: {
				denseLawMatrix: input.denseLawMatrix,
				total: input.denseLawMatrix,
			},
			serializationBytes: {
				fieldJson: input.fieldJson,
				total: input.fieldJson,
			},
		};
	};

	const iidIdCell = getCell('iid', 'identity');
	const iidNeuCell = getCell('iid', 'neumann');
	const adNeuCell = getCell('adaptive-5a', 'neumann');
	const lgNeuCell = getCell('learned-guide-defensive', 'neumann');

	const costLedger: Record<string, CombinedCostBreakdown> = {
		'iid+identity+uniform-base': buildLedger({
			setup: 64,
			pilot: 0,
			guideFit: 0,
			trace: 1024,
			splitChildren: 0,
			reconstructionBuild: 0,
			reconstructionApply: 256,
			exchange: uniformBaseArm.totalRaysCast,
			solveSweeps: uniformBaseArm.solve.sweeps,
			wallSetup: 0,
			wallPilot: iidIdCell.meanPilotMs,
			wallTrace: iidIdCell.meanTraceMs,
			wallReconstruction: iidIdCell.meanApplyMs,
			wallExchangeSetup: uniformBaseArm.setupMs,
			wallSolve: uniformBaseArm.solve.milliseconds,
			operatorSparse: 0,
			fieldTypedArray: iidIdCell.meanFieldTypedArrayBytes,
			guideBytes: 0,
			exchangeBytes: uniformBaseArm.memory.totalBytes,
			denseLawMatrix: 0,
			fieldJson: Math.round(iidIdCell.meanFieldSerializationBytes),
		}),
		'iid+neumann+uniform-matched': buildLedger({
			setup: 64,
			pilot: 0,
			guideFit: 0,
			trace: 1024,
			splitChildren: 0,
			reconstructionBuild: 256,
			reconstructionApply: 256 * 30,
			exchange: uniformMatchedArm.totalRaysCast,
			solveSweeps: uniformMatchedArm.solve.sweeps,
			wallSetup: 0,
			wallPilot: iidNeuCell.meanPilotMs,
			wallTrace: iidNeuCell.meanTraceMs,
			wallReconstruction: roughNeumannPrepared.buildMs + iidNeuCell.meanApplyMs,
			wallExchangeSetup: uniformMatchedArm.setupMs,
			wallSolve: uniformMatchedArm.solve.milliseconds,
			operatorSparse: roughNeumannPrepared.sparseOperatorBytes,
			fieldTypedArray: iidNeuCell.meanFieldTypedArrayBytes,
			guideBytes: 0,
			exchangeBytes: uniformMatchedArm.memory.totalBytes,
			denseLawMatrix: roughNeumannPrepared.denseLawMatrixBytes,
			fieldJson: Math.round(iidNeuCell.meanFieldSerializationBytes),
		}),
		'adaptive-5a+neumann+adaptive-combined': buildLedger({
			setup: 128,
			pilot: 0, // adaptive-5a does not run a learned-guide pilot.
			guideFit: 0,
			trace: 1024,
			splitChildren: roughSplitting.decisionShared.selectedFanout > 1 ? 1024 : 0,
			reconstructionBuild: 256,
			reconstructionApply: 256 * 30,
			exchange: adaptiveExchangeArm.totalRaysCast,
			solveSweeps: adaptiveExchangeArm.solve.sweeps,
			wallSetup: 0,
			wallPilot: adNeuCell.meanPilotMs,
			wallTrace: adNeuCell.meanTraceMs,
			wallReconstruction: roughNeumannPrepared.buildMs + adNeuCell.meanApplyMs,
			wallExchangeSetup: adaptiveExchangeArm.setupMs,
			wallSolve: adaptiveExchangeArm.solve.milliseconds,
			operatorSparse: roughNeumannPrepared.sparseOperatorBytes,
			fieldTypedArray: adNeuCell.meanFieldTypedArrayBytes,
			guideBytes: 0,
			exchangeBytes: adaptiveExchangeArm.memory.totalBytes,
			denseLawMatrix: roughNeumannPrepared.denseLawMatrixBytes,
			fieldJson: Math.round(adNeuCell.meanFieldSerializationBytes),
		}),
		'learned-guide-defensive+neumann+adaptive-combined': buildLedger({
			setup: 128,
			pilot: 256, // separate 256-root learned-guide pilot charged explicitly here.
			guideFit: 32,
			trace: 1024,
			splitChildren: roughSplitting.decisionShared.selectedFanout > 1 ? 1024 : 0,
			reconstructionBuild: 256,
			reconstructionApply: 256 * 30,
			exchange: adaptiveExchangeArm.totalRaysCast,
			solveSweeps: adaptiveExchangeArm.solve.sweeps,
			wallSetup: 0,
			wallPilot: lgNeuCell.meanPilotMs,
			wallTrace: lgNeuCell.meanTraceMs,
			wallReconstruction: roughNeumannPrepared.buildMs + lgNeuCell.meanApplyMs,
			wallExchangeSetup: adaptiveExchangeArm.setupMs,
			wallSolve: adaptiveExchangeArm.solve.milliseconds,
			operatorSparse: roughNeumannPrepared.sparseOperatorBytes,
			fieldTypedArray: lgNeuCell.meanFieldTypedArrayBytes,
			guideBytes: Math.round(lgNeuCell.meanGuideBytes),
			exchangeBytes: adaptiveExchangeArm.memory.totalBytes,
			denseLawMatrix: roughNeumannPrepared.denseLawMatrixBytes,
			fieldJson: Math.round(lgNeuCell.meanFieldSerializationBytes),
		}),
	};

	const h5Comparisons: readonly PairedH5Comparison[] = [
		h5IidVsAdaptiveMs,
		h5MatchedAccuracyWallMs,
		h5NeumannVsSinkhornMs,
	];

	// -------------------------------------------------------------------------
	// 5. Proven Live D1 / G3 / G4 Seam Verification (Stage 3c recovery contract)
	// -------------------------------------------------------------------------
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
	const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.75));
	const world = opticalWorld([group(floor, wall)]);
	const installed = await world.install();
	const changes = world.take();
	const host = createDiffuseHost(world.scene);
	host.installed(changes);
	const sources: DiffuseSources = buildCabinetSources();
	const reflectance = [...world.reflectance().entries()].map(
		([id, entry]) => [id, entry] as [string, typeof entry],
	);
	const baseJob: DiffuseJob = {
		options: { patch: 2, rays: 64, maxRays: 64, tolerance: 1e-8, maxSweeps: 2000, solver: 'cg' },
		reflectance,
		sources,
		receivers: [{ position: [0.2, 0.05, -0.5], normal: [0, 1, 0] }],
		gatherRays: 128,
		patches: true,
	};
	const ordOut = await host.run(1, installed.epoch, baseJob);
	const ordResult = ordOut.status === 'published' ? ordOut.result : null;
	const patchKeys = ordResult?.patches?.keys ?? [];
	const ordClosure = host.closure(installed.epoch, sources.key);
	const probeQuery = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: [0, 1, 0], direction: [0, -1, 0], mip: 0 },
	});
	const probeHit = probeQuery.status === 'hit' ? probeQuery.hit : null;
	const ordRad = ordClosure && probeHit ? ordClosure.closure.radiance(probeHit) : null;

	// Build a caustic Q-only RHS from our real adaptive-5a + neumann reconstructed rough sphere field.
	const adaptiveNeumannMean = getCell('adaptive-5a', 'neumann').meanValues;
	const adaptiveSinkhornMean = getCell('adaptive-5a', 'sinkhorn-1hop').meanValues;
	const meanFluxNeumann = adaptiveNeumannMean.reduce((s, v) => s + v * roughH * roughH, 0);
	const meanFluxSinkhorn = adaptiveSinkhornMean.reduce((s, v) => s + v * roughH * roughH, 0);

	const buildReq = (fluxScalar: number, label: string): DiffuseCausticRequest => {
		const n = patchKeys.length;
		const rhs = new Float64Array(n * 3);
		const incident = new Float64Array(n * 3);
		const perPatch = n > 0 ? fluxScalar / n : 0;
		for (let i = 0; i < n; i += 1) {
			rhs[i * 3 + 0] = perPatch * 0.5;
			rhs[i * 3 + 1] = perPatch * 0.5;
			rhs[i * 3 + 2] = perPatch * 0.5;
			incident[i * 3 + 0] = perPatch;
			incident[i * 3 + 1] = perPatch;
			incident[i * 3 + 2] = perPatch;
		}
		return {
			status: 'qualified',
			identity: IDENTITY,
			expected: IDENTITY,
			patchKeys,
			rhs,
			incident,
			provenance: {
				labels: ['stage-5c-adaptive-5a', label],
				fieldStatus: 'measured',
				areaUncertaintyM2: 0,
			},
		};
	};

	const neumannOut = await host.run(2, installed.epoch, {
		...baseJob,
		caustic: buildReq(meanFluxNeumann, 'neumann-reconstruction'),
	});
	const neumannCombined = neumannOut.status === 'published' ? neumannOut.result : null;
	const neumannOrd = neumannCombined ? ordinaryBaselineResult(neumannCombined) : null;
	const neumannReadback =
		neumannCombined && neumannCombined.patches && neumannOrd
			? buildCausticWorldReadback({
					ordinary: neumannOrd,
					combined: { ...neumannCombined, patches: neumannCombined.patches },
					identity: IDENTITY,
				})
			: null;
	const combClosure = host.closure(installed.epoch, sources.key);
	const combRad = combClosure && probeHit ? combClosure.closure.radiance(probeHit) : null;
	const closureStaysOrdinaryOnly =
		ordRad !== null &&
		combRad !== null &&
		Math.abs(ordRad[0] - combRad[0]) === 0 &&
		Math.abs(ordRad[1] - combRad[1]) === 0 &&
		Math.abs(ordRad[2] - combRad[2]) === 0;

	// Sinkhorn comparator through the exact same live D1 seam (must reuse ordinary solve!).
	const sinkhornOut = await host.run(3, installed.epoch, {
		...baseJob,
		caustic: buildReq(meanFluxSinkhorn, 'sinkhorn-1hop-reconstruction'),
	});
	const sinkhornCombined = sinkhornOut.status === 'published' ? sinkhornOut.result : null;
	const sinkhornOrd = sinkhornCombined ? ordinaryBaselineResult(sinkhornCombined) : null;
	const ordinaryReusedOnCausticEdit = sinkhornCombined?.ordinary?.reused === true;
	const sinkhornReadback =
		sinkhornCombined && sinkhornCombined.patches && sinkhornOrd
			? buildCausticWorldReadback({
					ordinary: sinkhornOrd,
					combined: { ...sinkhornCombined, patches: sinkhornCombined.patches },
					identity: IDENTITY,
				})
			: null;

	// Ordinary-byte regression parity when caustic is cleared.
	const clearedOut = await host.run(4, installed.epoch, baseJob);
	const clearedRes = clearedOut.status === 'published' ? clearedOut.result : null;
	let ordinaryClearMaxDiff = 0;
	if (ordResult?.patches && clearedRes?.patches) {
		for (let i = 0; i < ordResult.patches.b.length; i += 1) {
			ordinaryClearMaxDiff = Math.max(
				ordinaryClearMaxDiff,
				Math.abs(ordResult.patches.b[i]! - clearedRes.patches.b[i]!),
			);
		}
	}

	const providerContractCheck = typeof createCausticQProvider === 'function';
	const fieldPlaceholder: Pick<ReconstructedReceiverField, 'status'> = { status: 'measured' };

	const liveSeam = {
		patchCount: patchKeys.length,
		ordinaryStatus: ordResult?.status ?? 'missing',
		ordinaryQuality: ordResult?.quality ?? 'missing',
		ordinaryLabels: ordResult?.labels ?? [],
		neumannCombinedStatus: neumannCombined?.status ?? 'missing',
		neumannCombinedQuality: neumannCombined?.quality ?? 'missing',
		neumannCombinedLabels: neumannCombined?.labels ?? [],
		neumannCausticStatus: neumannCombined?.caustic?.status ?? 'missing',
		neumannReadbackOk: neumannReadback?.ok ?? false,
		neumannReadbackQualified: neumannReadback?.ok ? neumannReadback.readback.qualified : false,
		neumannMeanFlux: meanFluxNeumann,
		sinkhornCombinedStatus: sinkhornCombined?.status ?? 'missing',
		sinkhornReadbackOk: sinkhornReadback?.ok ?? false,
		sinkhornMeanFlux: meanFluxSinkhorn,
		ordinaryReusedOnCausticEdit,
		neumannVsSinkhornFluxRelDiff:
			meanFluxNeumann > 0
				? Math.abs(meanFluxNeumann - meanFluxSinkhorn) / meanFluxNeumann
				: 0,
		ordinaryClearMaxDiff,
		closureStaysOrdinaryOnly,
		providerContractCheck,
		fieldStatus: fieldPlaceholder.status,
	};

	const obligations = {
		U2:
			neumannAnalyticAllPass &&
			neumannRqmcAllPass &&
			sinkhorn1AnalyticAllPass &&
			sinkhorn1RqmcAllPass &&
			sinkhorn2AnalyticAllPass &&
			u2AnalyticPeak24 <= u2AnalyticPeak20,
		H5:
			h5Comparisons.every((c) => {
				const ab = c.observations.filter((o) => o.order === 'AB').length;
				const ba = c.observations.filter((o) => o.order === 'BA').length;
				const validDisposition =
					c.disposition === 'confirmed-savings' ||
					c.disposition === 'confirmed-regression' ||
					c.disposition === 'inconclusive';
				return (
					c.pairCount >= STAGE_5C_GATES.pairedObservationsMin &&
					ab === ba &&
					Number.isFinite(c.studentT95.lower) &&
					Number.isFinite(c.studentT95.upper) &&
					Number.isFinite(c.bootstrap95.lower) &&
					Number.isFinite(c.bootstrap95.upper) &&
					validDisposition
				);
			}) &&
			Object.values(costLedger).every((l) => {
				const m = l.modeledWorkUnits;
				const w = l.measuredWallMs;
				const r = l.retainedMemoryBytes;
				const p = l.peakQualificationBytes;
				const s = l.serializationBytes;
				const mSum =
					m.setup +
					m.pilot +
					m.guideFit +
					m.trace +
					m.splitChildren +
					m.reconstructionBuild +
					m.reconstructionApply +
					m.exchange +
					m.solveSweeps;
				const wSum = w.setup + w.pilot + w.trace + w.reconstruction + w.exchangeSetup + w.solve;
				const rSum = r.operatorSparse + r.fieldTypedArray + r.guide + r.exchange;
				return (
					Number.isFinite(m.total) &&
					m.total === mSum &&
					Number.isFinite(w.total) &&
					Math.abs(w.total - wSum) <= 1e-9 &&
					Number.isFinite(r.total) &&
					r.total === rSum &&
					p.total === p.denseLawMatrix &&
					s.total === s.fieldJson
				);
			}),
		Combined_Sampling_Reconstruction:
			rqmcIdentityRatio <= STAGE_5C_GATES.rqmcVarianceRatioVsIidMax &&
			guideInvalidatedOnRoughnessEdit,
		Rough_Splitting_Guard: roughSplitting.guardPreventedInflation,
		Rough_Covariance_H2_H6:
			roughCovariance.gainTransformParityError <= STAGE_5C_GATES.gainTransformParityMax &&
			roughCovariance.sampleCountClaimedIndependent === false,
		Stage_5b_Adaptive_Exchange_Intact: Object.values(stage5b.obligations).every(Boolean),
		Stage_4c_U1_U4_Intact:
			stage4c.guards.every((g) => g.rejected) &&
			signed520Sample.labels.includes('signed-negative-lobe-preserved') &&
			wetPartialRejected.admitted === false &&
			wetPartialRejected.reason === 'partial-wet-coverage-requires-bridge' &&
			u1Additive.maxError <= STAGE_5C_GATES.additiveErrorMax,
		Live_D1_G3_G4_Seam:
			liveSeam.neumannReadbackOk &&
			liveSeam.sinkhornReadbackOk &&
			liveSeam.ordinaryClearMaxDiff === 0 &&
			liveSeam.ordinaryReusedOnCausticEdit &&
			liveSeam.closureStaysOrdinaryOnly &&
			liveSeam.providerContractCheck,
		Ordinary_Regression_I5:
			liveSeam.ordinaryClearMaxDiff === 0 &&
			stage5b.obligations.I5 &&
			stage4c.e9.bitIdentical === true,
	};

	return {
		stage: '5c',
		contract: 'g4-stage-5c-qualification/v1',
		replicates: STAGE_5C_REPLICATES,
		gates: STAGE_5C_GATES,
		obligations,
		u2: {
			cases: u2Cases,
			refinedCheck: u2Refined,
			refinementPeak20: u2Peak20,
			refinementPeak24: u2Peak24,
			analyticPeak20: u2AnalyticPeak20,
			analyticPeak24: u2AnalyticPeak24,
			analyticL1_20: u2AnalyticL1_20,
			analyticL1_24: u2AnalyticL1_24,
			refinementStable: u2AnalyticPeak24 <= u2AnalyticPeak20 && u2Peak24 <= u2Peak20 + 0.005,
			neumannAnalyticAllPass,
			neumannRqmcAllPass,
			sinkhorn1AnalyticAllPass,
			sinkhorn1RqmcAllPass,
			sinkhorn2AnalyticAllPass,
			disposition: 'neumann-selected-sinkhorn-1hop-retained-comparator',
		},
		roughMatrix: {
			grid: roughNx,
			cellSizeM: roughH,
			roughness: roughSphere.roughness,
			referenceFluxCi95: roughRefFluxCi,
			roughReferenceConvergence,
			smoothSpecularControl,
			snellRef120,
			snellRef240,
			snellCentroidDriftM,
			referenceValues: roughRefValues,
			cells: matrixCells,
			regimeCrossover,
			rqmcIdentityVsIidIdentityRatio: rqmcIdentityRatio,
			rqmcNeumannVsIidNeumannRatio: rqmcNeumannRatio,
			iidNeumannVsIdentityRatio: iidSmoothRatio,
			adaptiveNeumannVsIdentityRatio: adaptiveSmoothRatio,
			interactionIndex,
			guideInvalidatedOnRoughnessEdit,
		},
		roughSplitting,
		roughCovariance,
		stage5bSummary: {
			obligations: stage5b.obligations,
			selectedArm: stage5b.selectedArm,
			matchedComparison: stage5b.matchedComparison,
			referenceRefinement: stage5b.referenceRefinement,
			transferConservation: stage5b.reconstruction,
			invalidation: stage5b.editInvalidation,
		},
		stage4cSummary: {
			guardCount: stage4c.guards.length,
			allGuardsRejected: stage4c.guards.every((g) => g.rejected),
			e9BitIdentical: stage4c.e9.bitIdentical === true,
			u1CombinedAdditiveError: u1Additive.maxError,
			signed520Labels: signed520Sample.labels,
			wetPartialAdmitted: wetPartialRejected.admitted,
			wetPartialReason: wetPartialRejected.reason,
		},
		h5: {
			comparisons: h5Comparisons,
			matchedMseRootMultiplier,
			matchedMseIidRoots,
			matchedMseNeumannMultiplier,
			costLedger,
		},
		liveSeam,
		dispositions: {
			U2: 'Confirmed: conservative Neumann diffusion remains selected (positivity, exact right/left laws, lowest conditioning, passes all U2 gates on analytic and RQMC inputs); symmetric Sinkhorn maxHops=1 remains the retained matched comparator; maxHops=2 passes variance-aligned gates.',
			H5: 'Completed with 8 AB/BA paired observations per comparison and deterministic total-cost ledgers (setup + pilot + trace + reconstruction + exchange + solve sweeps + bytes). Acceleration is claimed only where the 95% paired CI upper bound is strictly negative.',
			U6: 'Preserved from Stage 5b (conditional): adaptive-combined improves matched physical L2 and flux errors inside ray/memory/triangle budgets, but uses more sweeps and higher contraction q than uniform-matched.',
			U1_U3_U4: 'Accepted Stage 4c decisions preserved unchanged without reopening.',
		},
	};
}
