/**
 * G4 Stage 6b · WS6-measure executable measurement suite.
 *
 * Executes the complete accepted WS6-measure commission on the pinned post-WS0
 * baseline without mutating any production publication, residency or
 * reconstruction code:
 *
 * 1. Three-tier reference validation (B2, H8)
 * 2. U2 sub-cell alignment phase sweep (B7)
 * 3. Scene measurement ladder {250, 125, 62.5, 31.25} mm with 5-term decomposition (B1, B3, B5, B6)
 * 4. Lens ROI ladder {125, 31.25, 7.81, 3.91, 1.95} mm, B10 leaf count & B11 settling test
 * 5. M = 200 independent calibration study + B16 correlation + B17 R=16x2048 + progressive settling
 */
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import type { Epoch, SurfaceShading } from '$lib/render/optics/types';
import {
	DEFAULT_CAUSTIC_BUDGET,
	U2_L1_BOUND,
	createProducerLaunchGuide,
	mergeRects,
	produceCaustic,
	scanCausticCasters,
	type CausticBudget,
	type CausticOutcome,
} from '$lib/render/g4/caustic-producer';
import { worldKeyOf } from '$lib/render/g4/world-objects';
import { createAcceptedDomain } from '$lib/render/g4/domain';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import {
	computeForwardRangeMemoryBoundsForStore,
} from '$lib/render/g4/forward-executor';
import {
	traceForwardRoot,
	validateForwardProducerBinding,
} from '$lib/render/g4/forward-transport';
import {
	admitForwardSurfaceResolver,
	type ForwardPlanarChart,
	type ForwardSurfaceResolverRule,
} from '$lib/render/g4/forward-receiver-resolver';
import { admitForwardSources, type ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import {
	deriveForwardProducerRecipe,
	type ForwardTransportContext,
} from '$lib/render/g4/forward-surface-address';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import type { RawMeasureReader } from '$lib/render/g4/measure-types';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import {
	reconstructReceiverFieldFromRaw,
	resolveRawReceiverFieldFromReader,
} from '$lib/render/g4/receiver-bridge';
import {
	createNeumannOperator,
	type ReconstructedReceiverField,
} from '$lib/render/g4/receiver-reconstruction';
import type { ReceiverCell, ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import {
	buildV1ReceiverGeometry,
	type V1PatchChartBinding,
} from '$lib/render/g4/receiver-v1-geometry';
import { createSamplingPlan } from '$lib/render/g4/sampling-plan';
import { acceptedSnapshotKey, createAcceptedSnapshot, type AcceptedSnapshot } from '$lib/render/g4/snapshot';
import { G4_SPECTRAL_VERSION, G4_UNITS_VERSION } from '$lib/render/g4/contract';
import { createBasisLayout, type FieldUnits, type SourceUnits } from '$lib/render/g4/units';
import { DISTANT_ANGULAR_RADIUS } from '$lib/render/transport/lights';
import { lambert } from '../../diffuse/fixtures';
import { opticalWorld } from '../../diffuse/world';
import { mirrorScene, opaqueShading, PRODUCTION_OPTIONS, SUN_E } from '../stage-6a-fixtures';
import { makeReceiverLeaf } from '../receiver-test-helpers';
import {
	CABINET_ANALYTIC_FLUX,
	CABINET_ANALYTIC_IRRADIANCE,
	CABINET_COS45,
	DEFAULT_BALL_LENS_SPEC,
	analyticCabinetFloorField,
	analyticGaussian2D,
	analyticGaussianFwhm,
	analyticGaussianPeak,
	createIndependentRng,
	evaluateIndependentLensReversePoint,
	exactCellAverageRect,
	exactCellAverageSmooth,
	runIndependentLensForwardReference,
	traceIndependentBallLensRay,
	type BallLensSpec,
} from './references';
import {
	PRODUCTION_SETTLED_ROOTS,
	PRODUCTION_SINGLE_UPDATE_ROOTS,
	SPATIAL_GATES,
	computeFiveTermDecomposition,
	productionNeumannGraph,
	productionSmoothingSigmaOverH,
	evaluateContinuousFieldMetrics,
	evaluateDisplayKernelMetrics,
	isUnderResolved,
	resolutionEnvelopeSigmaM,
	type ContinuousFieldMetrics,
	type FiveTermDecomposition,
} from './metrics';
import {
	computeL1VarianceDiagnostic,
	evaluateCalibrationStratum,
	evaluateRichardsonTriplet,
	evaluateScalarGate,
	jackknifeStatistic,
	simulateSequentialMilestoneRisk,
	mean,
	median,
	quantile,
	sampleSd,
	summarizeReplicates,
	t975,
	type CalibrationStratumSummary,
	type JackknifeEstimate,
	type L1VarianceDiagnostic,
	type SequentialMilestoneRisk,
	type RichardsonTripletResult,
	type ScalarGateResult,
} from './stats';

export const WS6_MEASURE_VERSION = 'g4-stage-6b-ws6-measure/1' as const;

const BASIS = createBasisLayout({
	layoutVersion: 1,
	dimension: 3,
	channels: [
		{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'rgb' },
		{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'rgb' },
	],
});
const LUMA = [0.2126, 0.7152, 0.0722] as const;
const luma = (rgb: readonly number[]) =>
	LUMA[0] * rgb[0]! + LUMA[1] * rgb[1]! + LUMA[2] * rgb[2]!;

function rgbUnits(): SourceUnits {
	return {
		kind: 'radiometric',
		powerUnit: 'W',
		spectrumScale: 1,
		powerConversion: 1,
		spectral: { kind: 'rgb', space: 'linear-rec709', modelVersion: G4_SPECTRAL_VERSION },
	};
}

function fieldUnits(source: SourceUnits): FieldUnits {
	return { unitsVersion: G4_UNITS_VERSION, measure: 'incident-density', unit: 'W/m2', source };
}

function epochKey(epoch: Epoch): string {
	return `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;
}

function buildProductionSnapshot(
	scene: Parameters<typeof produceCaustic>[0],
	epoch: Epoch,
	revision: string,
): AcceptedSnapshot {
	const key = worldKeyOf(scene);
	const participants = [...scene.occurrences.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([path, occurrence]) => ({
			path,
			meshRevision: occurrence.record.mesh,
			matrix: [...occurrence.record.world],
			parity: occurrence.parity,
			coverageDigest: `v1-cov:${key}`,
			descriptorKey: `v1-desc:${occurrence.record.mesh}`,
		}));
	return createAcceptedSnapshot({
		identityVersion: 1,
		epoch,
		acceptedRevision: { projectId: epoch.project, revisionId: revision },
		session: { id: 'optical-scene-worker', epoch: epoch.acceptance },
		pins: [{ key: 'v1-scene', expectedDigest: `v1:${key}`, actualDigest: `v1:${key}` }],
		contentDigests: [{ key: 'v1-scene', digest: `v1:${key}` }],
		units: fieldUnits(rgbUnits()),
		participants,
		coverage: {
			revision: `v1-cov:${key}`,
			contactRevision: `v1-contact:${key}`,
			complete: true,
			errors: [],
		},
	} as unknown as AcceptedSnapshot);
}

/** Exact replica of `caustic-producer.ts` planarResolverRules (with mergeRects). */
function planarResolverRules(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
): ForwardSurfaceResolverRule[] {
	const frameByChart = new Map<string, V1PatchChartBinding>();
	for (const binding of bindings)
		if (!frameByChart.has(binding.chartKey)) frameByChart.set(binding.chartKey, binding);
	const byPath = new Map<string, { domainKey: string; charts: Map<string, ForwardPlanarChart> }>();
	for (const cell of mesh.cells) {
		if (!cell.isLeaf || cell.chart.kind !== 's1-chart') continue;
		const binding = frameByChart.get(cell.chartKey);
		if (!binding) continue;
		let entry = byPath.get(cell.occurrencePath);
		if (!entry) {
			entry = { domainKey: cell.domainKey, charts: new Map() };
			byPath.set(cell.occurrencePath, entry);
		}
		const key = `${cell.chart.chartId}|${cell.side}`;
		let chart = entry.charts.get(key) as
			| (ForwardPlanarChart & { rects: [number, number, number, number][] })
			| undefined;
		if (!chart) {
			const f = binding.frame;
			chart = {
				chartId: cell.chart.chartId,
				side: cell.side,
				component: cell.component,
				origin: [f.origin[0]!, f.origin[1]!, f.origin[2]!],
				uAxis: [f.uAxis[0]!, f.uAxis[1]!, f.uAxis[2]!],
				vAxis: [f.vAxis[0]!, f.vAxis[1]!, f.vAxis[2]!],
				normal: [f.normal[0]!, f.normal[1]!, f.normal[2]!],
				planeToleranceM: 1e-4,
				rects: [],
			};
			entry.charts.set(key, chart);
		}
		chart.rects.push([cell.bounds.uMin, cell.bounds.uMax, cell.bounds.vMin, cell.bounds.vMax]);
	}
	return [...byPath]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([occurrencePath, entry]) => ({
			match: { occurrencePath },
			result: {
				kind: 's1-planar-charts' as const,
				domainKey: entry.domainKey,
				charts: [...entry.charts.values()].map((chart) => ({
					...chart,
					rects: mergeRects(chart.rects as [number, number, number, number][]),
				})),
			},
		}));
}

function patchRelativeL1(
	a: ReconstructedReceiverField,
	b: ReconstructedReceiverField,
	leafPatchKeys: Readonly<Record<string, string>>,
): number {
	const fluxA = new Map<string, number>();
	const fluxB = new Map<string, number>();
	for (const id of a.cellIds) {
		const patch = leafPatchKeys[id] ?? id;
		const ca = a.cells[id]!;
		const cb = b.cells[id];
		const la = ca.coveredAreaM2 * luma(ca.combinedValues);
		const lb = cb ? cb.coveredAreaM2 * luma(cb.combinedValues) : 0;
		fluxA.set(patch, (fluxA.get(patch) ?? 0) + la);
		fluxB.set(patch, (fluxB.get(patch) ?? 0) + lb);
	}
	let diff = 0;
	let total = 0;
	for (const [patch, value] of fluxB) {
		diff += Math.abs((fluxA.get(patch) ?? 0) - value);
		total += Math.abs(value);
	}
	return total > 0 ? diff / total : 0;
}

/** Map a leaf cell's chart (u, v) to world [x, y, z] via its V1PatchChartBinding frame. */
function buildWorldEvaluatorForFloor(
	bindings: readonly V1PatchChartBinding[],
	floorOccurrencePath: string,
	worldFieldXZ: (x: number, z: number) => number,
) {
	const frameByChart = new Map<string, V1PatchChartBinding['frame']>();
	for (const b of bindings) {
		if (b.path === floorOccurrencePath && !frameByChart.has(b.chartKey)) {
			frameByChart.set(b.chartKey, b.frame);
		}
	}
	return {
		frameByChart,
		evalCellUV(cell: ReceiverCell, u: number, v: number): number {
			const f = frameByChart.get(cell.chartKey);
			if (!f) return 0;
			const x = f.origin[0] + u * f.uAxis[0] + v * f.vAxis[0];
			const z = f.origin[2] + u * f.uAxis[2] + v * f.vAxis[2];
			return worldFieldXZ(x, z);
		},
	};
}

/**
 * Find the upward-facing (normal.y > 0.5) floor leaves for a given occurrence path.
 * DoubleSide PlaneGeometry produces both front (normal +y) and back (normal -y) charts;
 * mirror reflection lands strictly on the top (+y) side.
 */
function selectTopFloorLeaves(
	mesh: ReceiverMesh,
	bindings: readonly V1PatchChartBinding[],
	occurrencePath: string,
): { readonly leaves: ReceiverCell[]; readonly frame: V1PatchChartBinding['frame'] } {
	const topChartKeys = new Set<string>();
	let sampleFrame: V1PatchChartBinding['frame'] | null = null;
	for (const b of bindings) {
		if (b.path === occurrencePath && b.frame.normal[1] > 0.5) {
			topChartKeys.add(b.chartKey);
			if (!sampleFrame) sampleFrame = b.frame;
		}
	}
	const leaves = mesh.cells.filter((c) => c.isLeaf && topChartKeys.has(c.chartKey));
	if (!sampleFrame || leaves.length === 0) {
		throw new Error(`No top-facing floor leaves found for ${occurrencePath}`);
	}
	return { leaves, frame: sampleFrame };
}

// ─── 1. U2 Sub-Cell Alignment Phase Sweep (B7) ──────────────────────────────

export const SUBCELL_PHASES: readonly {
	readonly label: string;
	readonly phiX: number;
	readonly phiY: number;
}[] = [
	{ label: 'center', phiX: 0.5, phiY: 0.5 },
	{ label: 'edge-x', phiX: 0.0, phiY: 0.5 },
	{ label: 'edge-y', phiX: 0.5, phiY: 0.0 },
	{ label: 'corner', phiX: 0.0, phiY: 0.0 },
	{ label: 'quarter-diag', phiX: 0.25, phiY: 0.25 },
	{ label: 'quarter-edge', phiX: 0.25, phiY: 0.5 },
	{ label: 'eighth-corner', phiX: 0.125, phiY: 0.125 },
	{ label: 'third-diag', phiX: 1 / 3, phiY: 1 / 3 },
	{ label: 'asym-10-40', phiX: 0.1, phiY: 0.4 },
	{ label: 'asym-15-35', phiX: 0.15, phiY: 0.35 },
];

export type PhasePointResult = {
	readonly label: string;
	readonly phiX: number;
	readonly phiY: number;
	readonly neumannPeakRelError: number;
	readonly neumannFwhmRelError: number;
	readonly neumannContL1: number;
	readonly neumannCellL1Diagnostic: number;
	readonly identityPeakRelError: number;
	readonly identityFwhmRelError: number;
	readonly identityContL1: number;
	readonly neumannPassesAllGates: boolean;
	readonly identityPassesAllGates: boolean;
};

export type PhaseSweepScaleSummary = {
	readonly hM: number;
	readonly sigmaM: number;
	/** Root count at which the production bandwidth schedule was evaluated. */
	readonly bandwidthRoots: number;
	/** Achieved production smoothing sigma / h at `bandwidthRoots` (0.25 settled). */
	readonly smoothingSigmaOverH: number;
	readonly hOverSigma: number;
	readonly underResolved: boolean;
	readonly domainM: number;
	readonly nx: number;
	readonly phaseCount: number;
	readonly centerPhase: PhasePointResult;
	readonly worstPhaseNeumann: PhasePointResult;
	readonly worstPhaseIdentity: PhasePointResult;
	readonly bestPhaseNeumann: PhasePointResult;
	readonly allPhasesPassNeumann: boolean;
	readonly allPhasesPassIdentity: boolean;
	readonly phases: readonly PhasePointResult[];
};

export type MirrorStepPhaseResult = {
	readonly hM: number;
	readonly bandwidthRoots: number;
	readonly smoothingSigmaOverH: number;
	readonly shifts: readonly {
		readonly shiftFraction: number;
		readonly shiftM: number;
		readonly neumannContL1: number;
		readonly identityContL1: number;
		readonly neumannCellL1Diagnostic: number;
		readonly neumannPatchDisagreementL1: number;
		readonly guardSelectsIdentity: boolean;
	}[];
	readonly worstNeumannContL1: number;
	readonly worstIdentityContL1: number;
	readonly bestNeumannContL1: number;
};

export type HOverSigmaEnvelopePoint = {
	readonly hOverSigma: number;
	readonly hM: number;
	readonly sigmaM: number;
	readonly settledWorstPeakRelError: number;
	readonly settledWorstFwhmRelError: number;
	readonly settledWorstContL1: number;
	readonly settledAllPhasesPass: boolean;
	readonly settledAllPhasesPassPeakAndFwhm: boolean;
	readonly singleUpdateWorstPeakRelError: number;
	readonly singleUpdateWorstContL1: number;
	readonly singleUpdateAllPhasesPass: boolean;
	readonly identityWorstPeakRelError: number;
	readonly identityWorstContL1: number;
	readonly identityAllPhasesPass: boolean;
};

export type U2PhaseSweepReport = {
	/** Zero-noise sweeps use the settled production schedule (sigma_smooth = 0.25 h). */
	readonly bandwidthRoots: number;
	readonly originalU2Scale: readonly PhaseSweepScaleSummary[];
	/** Same U2 scales under the single-update schedule (32,768 roots, sigma_smooth ≈ 0.278 h). */
	readonly originalU2ScaleSingleUpdate: readonly PhaseSweepScaleSummary[];
	readonly lensRoiScaleSweep: readonly PhaseSweepScaleSummary[];
	/**
	 * Fixture-specific h/sigma envelope on an isotropic smooth 2 cm Gaussian, all 10
	 * sub-cell phases, zero Monte Carlo noise. Not a universal production guarantee for
	 * anisotropic, curved or discontinuous caustics.
	 */
	readonly hOverSigmaEnvelope: {
		readonly points: readonly HOverSigmaEnvelopePoint[];
		readonly maxPassingHOverSigmaSettledAllGates: number | null;
		readonly maxPassingHOverSigmaSettledPeakAndFwhm: number | null;
		readonly maxPassingHOverSigmaSingleUpdateAllGates: number | null;
		readonly maxPassingHOverSigmaIdentityAllGates: number | null;
	};
	readonly mirrorStepEdgeSweep: readonly MirrorStepPhaseResult[];
	/** Step-edge sweep under the single-update schedule (32,768 roots). */
	readonly mirrorStepEdgeSweepSingleUpdate: readonly MirrorStepPhaseResult[];
};

/**
 * O(N) uniform-grid ReceiverMesh builder (avoids O(N^2) pairwise polygon clipping
 * for large regular grids like 64x64 or 128x128 in phase sweeps and lens ROI ladders).
 */
function buildFastUniformGridMesh(nx: number, hM: number): ReceiverMesh {
	const cells: ReceiverCell[] = [];
	const leafIds: string[] = [];
	const faceLinks: ReceiverMesh['faceLinks'][number][] = [];
	const neighbors: Record<string, string[]> = {};
	const area = hM * hM;
	const idOf = (i: number, j: number) => `c-${String(i).padStart(3, '0')}-${String(j).padStart(3, '0')}`;
	const chartKey = '/floor:front:comp-grid:chart-grid';
	const componentId = 'comp-grid-0';
	for (let i = 0; i < nx; i++) {
		for (let j = 0; j < nx; j++) {
			const leafId = idOf(i, j);
			leafIds.push(leafId);
			neighbors[leafId] = [];
			const uMin = i * hM;
			const uMax = (i + 1) * hM;
			const vMin = j * hM;
			const vMax = (j + 1) * hM;
			const leaf = makeReceiverLeaf({
				leafId,
				bounds: { uMin, uMax, vMin, vMax },
				geometricAreaM2: area,
				chartId: 'chart-grid',
				component: 'comp-grid',
				domainKey: 'dom-grid',
				occurrencePath: '/floor',
			});
			cells.push({
				cellId: leaf.leafId,
				measureLeafId: leaf.leafId,
				baseCellId: leaf.leafId,
				domainKey: leaf.domainKey,
				occurrencePath: leaf.occurrencePath,
				meshRevision: leaf.meshRevision,
				side: leaf.side,
				component: leaf.component,
				chart: leaf.chart,
				chartKey,
				barrierGroup: 'grid',
				parentCellId: null,
				childCellIds: [],
				depth: 0,
				isLeaf: true,
				bounds: leaf.bounds,
				polygon: [
					[uMin, vMin],
					[uMax, vMin],
					[uMax, vMax],
					[uMin, vMax],
				],
				centroidChart: [0.5 * (uMin + uMax), 0.5 * (vMin + vMax)],
				chartAreaScaleM2: 1,
				geometricAreaM2: area,
				coveredAreaM2: area,
				supportErrorM2: 0,
				coverageErrorM2: 0,
				coverageMethod: 'exact-clip',
				coverageStatus: 'supported',
				connectedComponentId: componentId,
				boundary: i === 0 || j === 0 || i === nx - 1 || j === nx - 1,
			});
			if (i + 1 < nx) {
				const nb = idOf(i + 1, j);
				neighbors[leafId]!.push(nb);
				faceLinks.push({
					linkId: `${leafId}|${nb}`,
					cellA: leafId,
					cellB: nb,
					sharedEdgeLengthM: hM,
					centerToFaceA: 0.5 * hM,
					centerToFaceB: 0.5 * hM,
					centroidDistanceM: hM,
					fragments: [
						{
							lengthM: hM,
							startChart: [uMax, vMin],
							endChart: [uMax, vMax],
							midpointChart: [uMax, 0.5 * (vMin + vMax)],
						},
					],
					acrossProvedSeam: false,
				});
			}
			if (j + 1 < nx) {
				const nb = idOf(i, j + 1);
				neighbors[leafId]!.push(nb);
				faceLinks.push({
					linkId: `${leafId}|${nb}`,
					cellA: leafId,
					cellB: nb,
					sharedEdgeLengthM: hM,
					centerToFaceA: 0.5 * hM,
					centerToFaceB: 0.5 * hM,
					centroidDistanceM: hM,
					fragments: [
						{
							lengthM: hM,
							startChart: [uMin, vMax],
							endChart: [uMax, vMax],
							midpointChart: [0.5 * (uMin + uMax), vMax],
						},
					],
					acrossProvedSeam: false,
				});
			}
		}
	}
	return {
		contract: 'g4-receiver-mesh/v1',
		partitionGeneration: `fast-grid-${nx}x${nx}`,
		coverageRevision: 'cov-grid',
		contactRevision: 'contact-grid',
		cells,
		leafIds,
		faceLinks,
		components: [
			{
				componentId,
				cellIds: leafIds,
				chartKeys: [chartKey],
				totalCoveredAreaM2: cells.length * area,
			},
		],
		neighbors,
		areaErrorM2: 0,
		excludedLeafIds: [],
		maxDepth: 0,
		leafCount: cells.length,
		estimatedBytes: cells.length * 256,
	};
}

function runGaussianPhaseSweepAtScale(
	hM: number,
	sigmaM: number,
	domainM: number,
	bandwidthRoots: number = PRODUCTION_SETTLED_ROOTS,
): PhaseSweepScaleSummary {
	const nx = Math.max(8, Math.round(domainM / hM));
	const actualDomain = nx * hM;
	const mesh = buildFastUniformGridMesh(nx, hM);
	const leaves = mesh.cells;
	const leafById = new Map(leaves.map((c) => [c.cellId, c]));
	const graph = productionNeumannGraph(mesh, bandwidthRoots);
	const opNeumann = createNeumannOperator(graph, {
		steps: 4,
		relativeTolerance: 1e-13,
		absoluteTolerance: 1e-15,
	});

	const refPeak = analyticGaussianPeak(sigmaM, 1);
	const refFwhm = analyticGaussianFwhm(sigmaM);
	const baseCellIdx = Math.floor(nx / 2);

	const phases: PhasePointResult[] = [];
	for (const ph of SUBCELL_PHASES) {
		const x0 = (baseCellIdx + ph.phiX) * hM;
		const y0 = (baseCellIdx + ph.phiY) * hM;
		const field = analyticGaussian2D(x0, y0, sigmaM, 1);

		const exactAvg = new Map<string, number>();
		const rawVec = graph.cells.map((gc) => {
			const cell = leafById.get(gc.cellId)!;
			const avg = exactCellAverageSmooth(
				field,
				cell.bounds.uMin,
				cell.bounds.uMax,
				cell.bounds.vMin,
				cell.bounds.vMax,
			);
			exactAvg.set(gc.cellId, avg);
			return avg;
		});
		const neumannRes = opNeumann.apply(rawVec);
		if (!neumannRes.ok) throw new Error(`Neumann failed in phase sweep: ${neumannRes.reason}`);
		const neumannMap = new Map<string, number>();
		for (let i = 0; i < graph.cells.length; i++) {
			neumannMap.set(graph.cells[i]!.cellId, neumannRes.values[i]!);
		}

		// Domain integral of Gaussian over [0, actualDomain]^2 (near 1.0)
		let refTotalFlux = 0;
		for (const c of leaves) refTotalFlux += c.coveredAreaM2 * (exactAvg.get(c.cellId) ?? 0);

		const mNeumann = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: neumannMap,
			refField: field,
			refPeakValue: refPeak,
			refFwhmM: refFwhm,
			refCentroid: [x0, y0],
			refTotalFlux,
			exactCellAverages: exactAvg,
		});
		const mIdentity = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: exactAvg,
			refField: field,
			refPeakValue: refPeak,
			refFwhmM: refFwhm,
			refCentroid: [x0, y0],
			refTotalFlux,
			exactCellAverages: exactAvg,
		});

		const nPass =
			Math.abs(mNeumann.peakRelError) <= SPATIAL_GATES.peakRelMax &&
			Math.abs(mNeumann.fwhmRelError ?? 1) <= SPATIAL_GATES.fwhmRelMax &&
			mNeumann.continuousL1 <= SPATIAL_GATES.shapeL1RelMax;
		const iPass =
			Math.abs(mIdentity.peakRelError) <= SPATIAL_GATES.peakRelMax &&
			Math.abs(mIdentity.fwhmRelError ?? 1) <= SPATIAL_GATES.fwhmRelMax &&
			mIdentity.continuousL1 <= SPATIAL_GATES.shapeL1RelMax;

		phases.push({
			label: ph.label,
			phiX: ph.phiX,
			phiY: ph.phiY,
			neumannPeakRelError: mNeumann.peakRelError,
			neumannFwhmRelError: mNeumann.fwhmRelError ?? Number.NaN,
			neumannContL1: mNeumann.continuousL1,
			neumannCellL1Diagnostic: mNeumann.cellAverageL1Diagnostic,
			identityPeakRelError: mIdentity.peakRelError,
			identityFwhmRelError: mIdentity.fwhmRelError ?? Number.NaN,
			identityContL1: mIdentity.continuousL1,
			neumannPassesAllGates: nPass,
			identityPassesAllGates: iPass,
		});
	}

	const centerPhase = phases[0]!;
	const worstPhaseNeumann = phases.reduce((w, p) =>
		Math.abs(p.neumannPeakRelError) > Math.abs(w.neumannPeakRelError) ? p : w,
	);
	const bestPhaseNeumann = phases.reduce((b, p) =>
		Math.abs(p.neumannPeakRelError) < Math.abs(b.neumannPeakRelError) ? p : b,
	);
	const worstPhaseIdentity = phases.reduce((w, p) =>
		Math.abs(p.identityPeakRelError) > Math.abs(w.identityPeakRelError) ? p : w,
	);

	return {
		hM,
		sigmaM,
		bandwidthRoots,
		smoothingSigmaOverH: productionSmoothingSigmaOverH(bandwidthRoots),
		hOverSigma: hM / sigmaM,
		underResolved: isUnderResolved(hM, sigmaM),
		domainM: actualDomain,
		nx,
		phaseCount: phases.length,
		centerPhase,
		worstPhaseNeumann,
		worstPhaseIdentity,
		bestPhaseNeumann,
		allPhasesPassNeumann: phases.every((p) => p.neumannPassesAllGates),
		allPhasesPassIdentity: phases.every((p) => p.identityPassesAllGates),
		phases,
	};
}

function runMirrorStepPhaseSweep(
	hM: number,
	bandwidthRoots: number = PRODUCTION_SETTLED_ROOTS,
): MirrorStepPhaseResult {
	const nx = Math.round(4.0 / hM);
	const mesh = buildFastUniformGridMesh(nx, hM);
	const leaves = mesh.cells;
	const leafById = new Map(leaves.map((c) => [c.cellId, c]));
	const graph = productionNeumannGraph(mesh, bandwidthRoots);
	const opNeumann = createNeumannOperator(graph, {
		steps: 4,
		relativeTolerance: 1e-13,
		absoluteTolerance: 1e-15,
	});
	const patchSize = 0.5;
	const shifts: MirrorStepPhaseResult['shifts'][number][] = [];

	for (let k = 0; k < 8; k++) {
		const shiftFraction = k / 8;
		const shiftM = shiftFraction * hM;
		const rMin = 1.5 + shiftM;
		const rMax = 2.5 + shiftM;
		const refField = (u: number, v: number) =>
			u >= rMin && u <= rMax && v >= rMin && v <= rMax ? CABINET_ANALYTIC_IRRADIANCE : 0;

		const exactAvg = new Map<string, number>();
		const rawVec = graph.cells.map((gc) => {
			const c = leafById.get(gc.cellId)!;
			const avg = exactCellAverageRect(
				c.bounds.uMin,
				c.bounds.uMax,
				c.bounds.vMin,
				c.bounds.vMax,
				rMin,
				rMax,
				rMin,
				rMax,
				CABINET_ANALYTIC_IRRADIANCE,
			);
			exactAvg.set(gc.cellId, avg);
			return avg;
		});
		const nRes = opNeumann.apply(rawVec);
		const nMap = new Map<string, number>();
		for (let i = 0; i < graph.cells.length; i++) nMap.set(graph.cells[i]!.cellId, nRes.values[i]!);

		const mN = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: nMap,
			refField,
			refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
			refCentroid: [2.0 + shiftM, 2.0 + shiftM],
			refTotalFlux: CABINET_ANALYTIC_FLUX,
			quadratureMode: 'midpoint',
			midpointSubdivisions: 16,
			exactCellAverages: exactAvg,
		});
		const mI = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: exactAvg,
			refField,
			refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
			refCentroid: [2.0 + shiftM, 2.0 + shiftM],
			refTotalFlux: CABINET_ANALYTIC_FLUX,
			quadratureMode: 'midpoint',
			midpointSubdivisions: 16,
			exactCellAverages: exactAvg,
		});

		// Compute patch-level disagreement L1 (0.5 m D1 patches)
		const pN = new Map<string, number>();
		const pI = new Map<string, number>();
		for (const c of leaves) {
			const pi = Math.floor(c.centroidChart[0] / patchSize);
			const pj = Math.floor(c.centroidChart[1] / patchSize);
			const pk = `${pi}:${pj}`;
			pN.set(pk, (pN.get(pk) ?? 0) + c.coveredAreaM2 * (nMap.get(c.cellId) ?? 0));
			pI.set(pk, (pI.get(pk) ?? 0) + c.coveredAreaM2 * (exactAvg.get(c.cellId) ?? 0));
		}
		let pdiff = 0;
		let pnorm = 0;
		for (const [pk, iv] of pI) {
			pdiff += Math.abs((pN.get(pk) ?? 0) - iv);
			pnorm += Math.abs(iv);
		}
		const patchL1 = pnorm > 0 ? pdiff / pnorm : 0;
		shifts.push({
			shiftFraction,
			shiftM,
			neumannContL1: mN.continuousL1,
			identityContL1: mI.continuousL1,
			neumannCellL1Diagnostic: mN.cellAverageL1Diagnostic,
			neumannPatchDisagreementL1: patchL1,
			guardSelectsIdentity: patchL1 > U2_L1_BOUND,
		});
	}

	return {
		hM,
		bandwidthRoots,
		smoothingSigmaOverH: productionSmoothingSigmaOverH(bandwidthRoots),
		shifts,
		worstNeumannContL1: Math.max(...shifts.map((s) => s.neumannContL1)),
		worstIdentityContL1: Math.max(...shifts.map((s) => s.identityContL1)),
		bestNeumannContL1: Math.min(...shifts.map((s) => s.neumannContL1)),
	};
}

export function runU2PhaseSweep(): U2PhaseSweepReport {
	// Original U2 scale: 20x20 grid at h = 6.25 mm (domain 0.125 m) -> use 24x24 (0.15 m) so 4cm sigma has full tail
	const originalU2Scale = [
		runGaussianPhaseSweepAtScale(0.00625, 0.02, 0.15),
		runGaussianPhaseSweepAtScale(0.00625, 0.04, 0.25),
	];

	// Lens ROI ladder scales {125, 31.25, 7.8125, 3.90625, 1.953125} mm on sigma = 2 cm and sigma = 4 cm
	const roiScales = [0.125, 0.03125, 0.0078125, 0.00390625, 0.001953125];
	const lensRoiScaleSweep: PhaseSweepScaleSummary[] = [];
	for (const sigma of [0.02, 0.04]) {
		for (const h of roiScales) {
			// Ensure domain >= max(8*sigma, 8*h) and capped so nx <= 80 for fast exact solves
			const domain = Math.min(Math.max(8 * sigma, 8 * h), 80 * h);
			lensRoiScaleSweep.push(runGaussianPhaseSweepAtScale(h, sigma, domain));
		}
	}

	const originalU2ScaleSingleUpdate = [
		runGaussianPhaseSweepAtScale(0.00625, 0.02, 0.15, PRODUCTION_SINGLE_UPDATE_ROOTS),
		runGaussianPhaseSweepAtScale(0.00625, 0.04, 0.25, PRODUCTION_SINGLE_UPDATE_ROOTS),
	];

	// Fixture-specific h/sigma envelope on the isotropic 2 cm Gaussian.
	const envelopeSigma = 0.02;
	const envelopeRatios = [0.15, 0.2, 0.225, 0.25, 0.275, 0.3, 0.3125, 0.325, 0.35, 0.375, 0.4, 0.45, 0.5];
	const points: HOverSigmaEnvelopePoint[] = envelopeRatios.map((ratio) => {
		const h = ratio * envelopeSigma;
		const domain = 10 * envelopeSigma;
		const settled = runGaussianPhaseSweepAtScale(h, envelopeSigma, domain);
		const single = runGaussianPhaseSweepAtScale(h, envelopeSigma, domain, PRODUCTION_SINGLE_UPDATE_ROOTS);
		const worst = (sw: PhaseSweepScaleSummary, pick: (p: PhasePointResult) => number) =>
			sw.phases.reduce((m, p) => (Math.abs(pick(p)) > Math.abs(m) ? pick(p) : m), 0);
		return {
			hOverSigma: ratio,
			hM: h,
			sigmaM: envelopeSigma,
			settledWorstPeakRelError: worst(settled, (p) => p.neumannPeakRelError),
			settledWorstFwhmRelError: worst(settled, (p) => p.neumannFwhmRelError),
			settledWorstContL1: worst(settled, (p) => p.neumannContL1),
			settledAllPhasesPass: settled.allPhasesPassNeumann,
			settledAllPhasesPassPeakAndFwhm: settled.phases.every(
				(p) =>
					Math.abs(p.neumannPeakRelError) <= SPATIAL_GATES.peakRelMax &&
					Math.abs(p.neumannFwhmRelError) <= SPATIAL_GATES.fwhmRelMax,
			),
			singleUpdateWorstPeakRelError: worst(single, (p) => p.neumannPeakRelError),
			singleUpdateWorstContL1: worst(single, (p) => p.neumannContL1),
			singleUpdateAllPhasesPass: single.allPhasesPassNeumann,
			identityWorstPeakRelError: worst(settled, (p) => p.identityPeakRelError),
			identityWorstContL1: worst(settled, (p) => p.identityContL1),
			identityAllPhasesPass: settled.allPhasesPassIdentity,
		};
	});
	// Largest ratio such that it and every smaller scanned ratio pass.
	const maxPassing = (ok: (p: HOverSigmaEnvelopePoint) => boolean): number | null => {
		let best: number | null = null;
		for (const p of points) {
			if (!ok(p)) break;
			best = p.hOverSigma;
		}
		return best;
	};

	const mirrorStepEdgeSweep = [runMirrorStepPhaseSweep(0.125), runMirrorStepPhaseSweep(0.25)];
	const mirrorStepEdgeSweepSingleUpdate = [
		runMirrorStepPhaseSweep(0.125, PRODUCTION_SINGLE_UPDATE_ROOTS),
		runMirrorStepPhaseSweep(0.25, PRODUCTION_SINGLE_UPDATE_ROOTS),
	];
	return {
		bandwidthRoots: PRODUCTION_SETTLED_ROOTS,
		originalU2Scale,
		originalU2ScaleSingleUpdate,
		lensRoiScaleSweep,
		hOverSigmaEnvelope: {
			points,
			maxPassingHOverSigmaSettledAllGates: maxPassing((p) => p.settledAllPhasesPass),
			maxPassingHOverSigmaSettledPeakAndFwhm: maxPassing((p) => p.settledAllPhasesPassPeakAndFwhm),
			maxPassingHOverSigmaSingleUpdateAllGates: maxPassing((p) => p.singleUpdateAllPhasesPass),
			maxPassingHOverSigmaIdentityAllGates: maxPassing((p) => p.identityAllPhasesPass),
		},
		mirrorStepEdgeSweep,
		mirrorStepEdgeSweepSingleUpdate,
	};
}

// ─── 2. Three-Tier Reference Validation (B2, H8) ────────────────────────────

export type ReferenceValidationReport = {
	readonly tier1AnalyticSanity: {
		readonly cabinetFlux: number;
		readonly cabinetIrradiance: number;
		readonly gaussian2cmPeak: number;
		readonly gaussian2cmFwhmM: number;
	};
	readonly tier2LensForwardVsReverse: {
		readonly spec: BallLensSpec;
		readonly forwardFineH_mm: number;
		readonly forwardReplicates: number;
		readonly forwardSamplesPerRep: number;
		readonly forwardTotalFluxMean: number;
		readonly forwardTotalFluxHalfWidth95: number;
		/** Launched aperture rays per replicate that reach the floor inside the ROI. */
		readonly forwardFloorHitFraction: number;
		/**
		 * Unbiased forward peak reference: mean of the fine cells touching the optical axis
		 * (replicate Student-t interval). Replaces the replicate-max mean.
		 */
		readonly forwardPeakMean: number;
		readonly forwardPeakSe: number;
		readonly forwardPeakHalfWidth95: number;
		readonly forwardPeakRelHalfWidth95: number;
		/** Cross-check: max_i of the pooled fine grid (jackknife SE). */
		readonly forwardPooledMaxPeak: JackknifeEstimate;
		/** Diagnostic only (order-statistic biased): mean over replicates of max_i grid_r[i]. */
		readonly forwardReplicateMaxMeanDiagnostic: number;
		/** Forward axis peak vs the independent reverse estimate in the r = 0 cell. */
		readonly peakVsReverseCenter: {
			readonly reverseMean: number;
			readonly reverseSe: number;
			readonly relDiff: number;
			readonly zScore: number;
			readonly withinCombined2Se: boolean;
		};
		readonly forwardFwhmM: number;
		readonly forwardFwhmHalfWidth95: number;
		readonly forwardImpliedSigmaM: number;
		readonly radialCrossChecks: readonly {
			readonly radiusM: number;
			readonly forwardMean: number;
			readonly forwardSe: number;
			readonly reverseMean: number;
			readonly reverseSe: number;
			readonly relDiff: number;
			readonly zScore: number;
			readonly withinHalfWidthTolThird: boolean;
		}[];
	};
	readonly tier3RichardsonGci: {
		readonly asymptoticGaussian2cmPeak: RichardsonTripletResult;
		readonly asymptoticGaussian2cmContL1: RichardsonTripletResult;
		readonly nonAsymptoticGaussian2cmPeak: RichardsonTripletResult;
		readonly cabinetMirrorContL1: RichardsonTripletResult;
	};
};

export function runReferenceValidation(options: {
	readonly fast?: boolean;
} = {}): ReferenceValidationReport {
	const fast = options.fast ?? false;
	const spec = DEFAULT_BALL_LENS_SPEC;
	const domainHalfM = 0.125; // 25 cm x 25 cm ROI around lens focus
	const nx = fast ? 64 : 128; // 1.95 mm in full mode (3.91 mm in fast mode)
	const reps = fast ? 8 : 12;
	const samplesPerRep = fast ? 50_000 : 250_000;

	const fwd = runIndependentLensForwardReference({
		spec,
		domainHalfM,
		nx,
		replicates: reps,
		samplesPerReplicate: samplesPerRep,
		seed: 0x51a70001,
	});

	// Cross-check exact forward cell averages against completely independent reverse cell averages at 4 radii
	const radii = [0, 0.01, 0.02, 0.03];
	const revSamples = fast ? 25_000 : 100_000;
	const radialCrossChecks = radii.map((r, idx) => {
		const ix = Math.min(nx - 1, Math.max(0, Math.floor((r + domainHalfM) / fwd.hM)));
		const iz = Math.floor(nx / 2);
		const cellCenterX = -domainHalfM + (ix + 0.5) * fwd.hM;
		const cellCenterZ = -domainHalfM + (iz + 0.5) * fwd.hM;
		const cellIdx = iz * nx + ix;
		const forwardMean = fwd.cellMeans[cellIdx]!;
		const forwardSe = fwd.cellSes[cellIdx]!;

		const rev = evaluateIndependentLensReversePoint({
			spec,
			x: cellCenterX,
			z: cellCenterZ,
			cellHalfM: 0.5 * fwd.hM,
			replicates: 8,
			samplesPerReplicate: revSamples,
			seed: 0x77b20001 + idx * 1009,
		});
		const combinedSe = Math.hypot(forwardSe, rev.se);
		const relDiff = rev.mean > 1e-9 ? (forwardMean - rev.mean) / rev.mean : 0;
		const zScore = combinedSe > 0 ? (forwardMean - rev.mean) / combinedSe : 0;
		const refHwRel = rev.mean > 1e-9 ? (t975(reps - 1) * forwardSe) / rev.mean : 0;
		return {
			radiusM: r,
			forwardMean,
			forwardSe,
			reverseMean: rev.mean,
			reverseSe: rev.se,
			relDiff,
			zScore,
			withinHalfWidthTolThird: refHwRel <= SPATIAL_GATES.peakRelMax / 3,
		};
	});

	const centerCheck = radialCrossChecks[0]!;
	const peakSe = fwd.centerIrradiance.se;
	const peakCombinedSe = Math.hypot(peakSe, centerCheck.reverseSe);
	const peakVsReverseCenter = {
		reverseMean: centerCheck.reverseMean,
		reverseSe: centerCheck.reverseSe,
		relDiff:
			centerCheck.reverseMean > 0
				? (fwd.centerIrradiance.mean - centerCheck.reverseMean) / centerCheck.reverseMean
				: 0,
		zScore:
			peakCombinedSe > 0 ? (fwd.centerIrradiance.mean - centerCheck.reverseMean) / peakCombinedSe : 0,
		withinCombined2Se:
			Math.abs(fwd.centerIrradiance.mean - centerCheck.reverseMean) <= 2 * peakCombinedSe,
	};

	// Tier 3 Richardson triplets (applied to non-zero continuum-limit quantities: normalized
	// peak = 1 + peakRelError, fidelity = 1 - contL1), each checked against its formal order:
	// a smooth centered peak converges at O(h^2) (midpoint cell average and the settled
	// O(h^2)-variance kernel); continuous L1 of a piecewise-constant field converges at O(h).
	// 1. Asymptotic triplet on sigma = 2 cm Gaussian: h = {1.953125, 3.90625, 7.8125} mm
	const g1 = runGaussianPhaseSweepAtScale(0.001953125, 0.02, 0.15625);
	const g2 = runGaussianPhaseSweepAtScale(0.00390625, 0.02, 0.15625);
	const g3 = runGaussianPhaseSweepAtScale(0.0078125, 0.02, 0.15625);
	const asymptoticGaussian2cmPeak = evaluateRichardsonTriplet(
		g1.hM,
		1 + g1.centerPhase.neumannPeakRelError,
		g2.hM,
		1 + g2.centerPhase.neumannPeakRelError,
		g3.hM,
		1 + g3.centerPhase.neumannPeakRelError,
		2,
	);
	const asymptoticGaussian2cmContL1 = evaluateRichardsonTriplet(
		g1.hM,
		1 - g1.centerPhase.neumannContL1,
		g2.hM,
		1 - g2.centerPhase.neumannContL1,
		g3.hM,
		1 - g3.centerPhase.neumannContL1,
		1,
	);

	// 2. Non-asymptotic triplet on sigma = 2 cm Gaussian at production scales {31.25, 62.5, 125} mm
	const p1 = runGaussianPhaseSweepAtScale(0.03125, 0.02, 0.5);
	const p2 = runGaussianPhaseSweepAtScale(0.0625, 0.02, 0.5);
	const p3 = runGaussianPhaseSweepAtScale(0.125, 0.02, 1.0);
	const nonAsymptoticGaussian2cmPeak = evaluateRichardsonTriplet(
		p1.hM,
		1 + p1.centerPhase.neumannPeakRelError,
		p2.hM,
		1 + p2.centerPhase.neumannPeakRelError,
		p3.hM,
		1 + p3.centerPhase.neumannPeakRelError,
		2,
	);

	// 3. Cabinet mirror step-caustic continuous fidelity (1 - L1) triplet at {31.25, 62.5, 125} mm (exact zero-noise)
	const mStep = (h: number) => 1 - runMirrorStepPhaseSweep(h).shifts[0]!.neumannContL1;
	const cabinetMirrorContL1 = evaluateRichardsonTriplet(
		0.03125,
		mStep(0.03125),
		0.0625,
		mStep(0.0625),
		0.125,
		mStep(0.125),
		1,
	);

	return {
		tier1AnalyticSanity: {
			cabinetFlux: CABINET_ANALYTIC_FLUX,
			cabinetIrradiance: CABINET_ANALYTIC_IRRADIANCE,
			gaussian2cmPeak: analyticGaussianPeak(0.02, 1),
			gaussian2cmFwhmM: analyticGaussianFwhm(0.02),
		},
		tier2LensForwardVsReverse: {
			spec,
			forwardFineH_mm: fwd.hM * 1000,
			forwardReplicates: reps,
			forwardSamplesPerRep: samplesPerRep,
			forwardTotalFluxMean: fwd.totalFlux.mean,
			forwardTotalFluxHalfWidth95: fwd.totalFlux.halfWidth95,
			forwardFloorHitFraction: fwd.floorHitFraction.mean,
			forwardPeakMean: fwd.centerIrradiance.mean,
			forwardPeakSe: fwd.centerIrradiance.se,
			forwardPeakHalfWidth95: fwd.centerIrradiance.halfWidth95,
			forwardPeakRelHalfWidth95:
				fwd.centerIrradiance.mean > 0
					? fwd.centerIrradiance.halfWidth95 / fwd.centerIrradiance.mean
					: 0,
			forwardPooledMaxPeak: fwd.pooledPeakIrradiance,
			forwardReplicateMaxMeanDiagnostic: fwd.replicateMaxMeanDiagnostic.mean,
			peakVsReverseCenter,
			forwardFwhmM: fwd.fwhmM.estimate,
			forwardFwhmHalfWidth95: fwd.fwhmM.halfWidth95,
			forwardImpliedSigmaM: fwd.fwhmM.estimate / (2 * Math.sqrt(2 * Math.LN2)),
			radialCrossChecks,
		},
		tier3RichardsonGci: {
			asymptoticGaussian2cmPeak,
			asymptoticGaussian2cmContL1,
			nonAsymptoticGaussian2cmPeak,
			cabinetMirrorContL1,
		},
	};
}

// ─── 3. Production Forward Helper (Exact Production Pipeline, Reused Geometry)

type PreparedCabinetRunner = {
	readonly mesh: ReceiverMesh;
	readonly topFloorLeaves: readonly ReceiverCell[];
	readonly topFloorFrame: V1PatchChartBinding['frame'];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly patchBindings: readonly V1PatchChartBinding[];
	readonly exactFloorCellAvg: ReadonlyMap<string, number>;
	readonly runUpdate: (
		designEpoch: string,
		replicates: number,
		rootsPerReplicate: number,
	) => {
		readonly rawByCellId: Map<string, number>;
		readonly neumannByCellId: Map<string, number>;
		readonly identityByCellId: Map<string, number>;
		readonly selectedMethod: 'neumann-diffusion' | 'identity' | 'ws6-neumann-1';
		readonly patchDisagreementL1: number;
		readonly storeFlux: number;
		readonly storeSe: number;
		/**
		 * Per-replicate reconstructed fields (Neumann) on topFloorLeaves for B16 intervals,
		 * produced by the SAME production operator as the combined field: the default
		 * bandwidth plan scheduled at the update's total roots (replicates x rootsPerReplicate).
		 * By linearity their mean equals `neumannByCellId` (see `replicateMeanVsProductionMaxAbsDiff`).
		 */
		readonly replicateNeumannFields: readonly Map<string, number>[];
		readonly replicateRawFields: readonly Map<string, number>[];
		/** Total roots of the update (the root count the production schedule is evaluated at). */
		readonly totalRoots: number;
		/** max |mean_r replicateNeumann - production Neumann| over top-floor cells. */
		readonly replicateMeanVsProductionMaxAbsDiff: number;
	};
	/** Production Neumann operator on the top-floor component at `roots`. */
	readonly floorOperatorAt: (roots: number) => {
		readonly cellIds: readonly string[];
		readonly apply: (values: readonly number[]) => number[];
	};
};

async function prepareCabinetAtScale(
	cellSizeM: number,
	maxLeaves = 65_536,
): Promise<{
	readonly fixture: Awaited<ReturnType<typeof mirrorScene>>;
	readonly runner: PreparedCabinetRunner;
}> {
	const fixture = await mirrorScene();
	const d1Out = await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
	if (d1Out.status !== 'published') throw new Error('Cabinet D1 failed to settle');

	const scene = fixture.world.scene;
	const epoch = fixture.epoch();
	const snapshot = buildProductionSnapshot(scene, epoch, 'rev-1');
	const snapshotKey = acceptedSnapshotKey(snapshot);
	const built = buildV1ReceiverGeometry({
		scene,
		partitionGeneration: `g4-6a:${worldKeyOf(scene)}:${cellSizeM}`,
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		patchSizeM: 0.5,
		cellSizeM,
		wholeOutward: true,
		maxLeaves,
	});
	if (!built.ok) throw new Error(`buildV1ReceiverGeometry failed at h=${cellSizeM}: ${built.reason}`);
	const { mesh, patchBindings, leafPatchKeys } = built;
	const leaves = mesh.cells.filter((c) => c.isLeaf);
	const domain = createAcceptedDomain(snapshot, {
		identityVersion: 1,
		partitionGeneration: mesh.partitionGeneration,
		snapshotKey,
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		leaves: leaves.map((cell) => ({
			leafId: cell.cellId,
			domainKey: cell.domainKey,
			occurrencePath: cell.occurrencePath,
			meshRevision: cell.meshRevision,
			side: cell.side,
			component: cell.component,
			chart: cell.chart,
			bounds: cell.bounds,
			geometricAreaM2: cell.geometricAreaM2,
			coveredAreaM2: cell.coveredAreaM2,
			supportErrorM2: cell.supportErrorM2,
			coverageStatus: cell.coverageStatus,
		})),
	});
	const resolveSurfaceAddress = admitForwardSurfaceResolver({
		coverageRevision: snapshot.coverage.revision,
		default: { kind: 'excluded', reason: 'non-receiver-surface' },
		rules: planarResolverRules(mesh, patchBindings),
	});
	const aperture = computeOpticalSceneAperture(scene);
	const shading = new Map(fixture.shading);
	const limits = { maxBounces: 16, rouletteStartBounce: 4 };
	const sunLight = fixture.sources.lights[0]!;
	if (sunLight.kind !== 'distant') throw new Error('Expected distant sun');
	const candidate: ForwardSourceCandidate = {
		kind: 'distant',
		sourceId: sunLight.key,
		cone: { kind: 'cone', direction: sunLight.direction, angularRadius: DISTANT_ANGULAR_RADIUS },
		irradiance: [...sunLight.irradiance] as [number, number, number],
		cloud: false,
	};
	const admission = admitForwardSources([candidate]);
	const source = admission.admitted[0]!;
	// The production sampler launches through the geometry guide on the base partition.
	const launchGuide = createProducerLaunchGuide({
		scene,
		admission: scanCausticCasters(scene, shading).admission,
		supportKey: mesh.partitionGeneration,
	});
	if (!launchGuide) throw new Error('Cabinet launch guide unavailable');
	const recipe = deriveForwardProducerRecipe({
		source,
		aperture,
		scene,
		shading,
		resolveSurfaceAddress,
		launchGuide,
		spectral: { mode: 'rgb-control' },
		limits,
	});

	// Identify top-facing floor leaves & precompute exact analytic cell averages
	const floorOccPath = [...scene.occurrences.keys()].find((p) => {
		const b = patchBindings.find((pb) => pb.path === p);
		return b && Math.abs(b.frame.normal[1]) > 0.9;
	});
	if (!floorOccPath) throw new Error('Floor occurrence not found');
	const { leaves: topFloorLeaves, frame: topFloorFrame } = selectTopFloorLeaves(
		mesh,
		patchBindings,
		floorOccPath,
	);
	const worldEval = buildWorldEvaluatorForFloor(
		patchBindings,
		floorOccPath,
		analyticCabinetFloorField(0, 0),
	);
	const exactFloorCellAvg = new Map<string, number>();
	for (const cell of topFloorLeaves) {
		const { uMin, uMax, vMin, vMax } = cell.bounds;
		const n = 16;
		const du = (uMax - uMin) / n;
		const dv = (vMax - vMin) / n;
		let sum = 0;
		for (let i = 0; i < n; i++) {
			const u = uMin + (i + 0.5) * du;
			for (let j = 0; j < n; j++) {
				const v = vMin + (j + 0.5) * dv;
				sum += worldEval.evalCellUV(cell, u, v);
			}
		}
		exactFloorCellAvg.set(cell.cellId, sum / (n * n));
	}

	// Production Neumann operator on the top-floor component only (no face links to the
	// back-face or mirror components), carrying the production bandwidth schedule at the
	// evaluated root count. Cached per root count.
	const topFloorCellIds = new Set(topFloorLeaves.map((c) => c.cellId));
	const topFloorMesh: ReceiverMesh = {
		...mesh,
		neighbors: mesh.neighbors,
		cells: topFloorLeaves,
		faceLinks: mesh.faceLinks.filter(
			(fl) => topFloorCellIds.has(fl.cellA) && topFloorCellIds.has(fl.cellB),
		),
	};
	const floorOps = new Map<number, ReturnType<PreparedCabinetRunner['floorOperatorAt']>>();
	const floorOperatorAt: PreparedCabinetRunner['floorOperatorAt'] = (roots) => {
		const cached = floorOps.get(roots);
		if (cached) return cached;
		const graph = productionNeumannGraph(topFloorMesh, roots);
		const op = createNeumannOperator(graph, {
			steps: 4,
			relativeTolerance: 1e-12,
			absoluteTolerance: 1e-15,
		});
		const built = {
			cellIds: graph.cells.map((c) => c.cellId),
			apply: (values: readonly number[]) => {
				const res = op.apply(values);
				if (!res.ok) throw new Error(`floor Neumann failed: ${res.reason}`);
				return [...res.values];
			},
		};
		floorOps.set(roots, built);
		return built;
	};
	const floorCellIdList = floorOperatorAt(PRODUCTION_SINGLE_UPDATE_ROOTS).cellIds;

	const ceilings = { cpu: 256 * 2 ** 20, gpu: 0 };
	const gains = { [source.sourceId]: 1 };

	const runUpdate: PreparedCabinetRunner['runUpdate'] = (
		designEpoch,
		replicates,
		rootsPerReplicate,
	) => {
		const ownership = createOwnershipLedger(snapshot, ceilings);
		const repSpecs = Array.from({ length: replicates }, (_, i) => ({
			replicateId: `r${i}`,
			randomizationId: `${designEpoch}:${source.sourceId}:r${i}`,
		}));
		const plan = createSamplingPlan({
			identityVersion: 1,
			recipeVersion: 1,
			dimensionMapVersion: 1,
			branchMapVersion: 1,
			snapshotKey,
			measurementEpoch: `measure:${designEpoch}`,
			sourceId: source.sourceId,
			units: rgbUnits(),
			baseGain: source.storedGain,
			shapeKey: `${source.kind}:${source.sourceId}`,
			spectrumKey: 'rgb-linear-rec709',
			mediumKey: 'air',
			physicalRecipeKey: recipe.physicalRecipeKey,
			samplingRecipeKey: recipe.samplingRecipeKey,
			pdfFamily: recipe.pdfFamily,
			proposalEpoch: `proposal:${designEpoch}`,
			proposalKeys: [recipe.proposalKey],
			proposalOrigin: { kind: 'analytic-fixed' },
			designKind: 'per-source-complete',
			purpose: 'estimation',
			designEpoch,
			replicates: repSpecs,
			plannedIntervals: repSpecs.map((r) => ({
				replicateId: r.replicateId,
				sequenceId: `seq-${r.replicateId}`,
				firstOrdinal: 0,
				count: rootsPerReplicate,
				samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
			})),
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: BASIS,
			plans: [plan],
		});
		const transport: ForwardTransportContext = {
			scene,
			domain,
			plan,
			source,
			aperture,
			shading,
			coverageRevision: snapshot.coverage.revision,
			expectedPartitionGeneration: mesh.partitionGeneration,
			resolveSurfaceAddress,
			launchGuide,
			spectral: { mode: 'rgb-control' },
			limits,
		};

		const replicateRawFields: Map<string, number>[] = [];
		const replicateNeumannFields: Map<string, number>[] = [];
		const cellIdxByLeafId = new Map<string, number>();
		for (let ci = 0; ci < floorCellIdList.length; ci++) {
			cellIdxByLeafId.set(floorCellIdList[ci]!, ci);
		}
		const totalRoots = replicates * rootsPerReplicate;
		const floorOp = floorOperatorAt(totalRoots);
		const cellAreaById = new Map(topFloorLeaves.map((c) => [c.cellId, c.coveredAreaM2]));

		const sliceRoots = Math.min(256, rootsPerReplicate);
		for (let r = 0; r < replicates; r++) {
			const replicateId = `r${r}`;
			const repFluxVec = new Float64Array(floorCellIdList.length);
			for (let first = 0; first < rootsPerReplicate; first += sliceRoots) {
				const count = Math.min(sliceRoots, rootsPerReplicate - first);
				const binding = validateForwardProducerBinding(transport, replicateId, first, count);
				const bounds = computeForwardRangeMemoryBoundsForStore({
					store,
					transport,
					replicateId,
					count,
				});
				const genKey = `ws6:${designEpoch}:${replicateId}:${first}`;
				const prevHolding = store
					.listResidentHandles()
					.filter((handle) => ownership.isResidentLive(handle))
					.at(-1);
				const reservation = ownership.reserveRange({
					snapshot,
					plan,
					replicateId,
					firstOrdinal: first,
					count,
					attemptId: genKey,
					allocationPlan: {
						planVersion: 2,
						planId: `${genKey}-stage`,
						phases: [{ name: 'active', active: true, entryIds: [`${genKey}-stage-cpu`] }],
						entries: [
							{
								id: `${genKey}-stage-cpu`,
								domain: 'cpu',
								category: 'staged-roots',
								kind: 'independent',
								bytes: bounds.minStagingCpuBytes,
								generationKey: genKey,
								generationState: 'incoming',
								provenance: 'g4-stage-2a-forward-range',
								live: true,
							},
						],
						ceilings,
						headroomBytes: 0,
						sharedHeadroomOwner: 'g4-ledger',
						streaming: true,
					},
					retainedAllocationPlan: {
						planVersion: 2,
						planId: `${genKey}-ret`,
						phases: [{ name: 'active', active: true, entryIds: [`${genKey}-ret-cpu`] }],
						entries: [
							{
								id: `${genKey}-ret-cpu`,
								domain: 'cpu',
								category: 'committed-measure',
								kind: 'independent',
								bytes: bounds.minRetainedCpuBytes,
								generationKey: genKey,
								generationState: 'current',
								provenance: 'g4-stage-2a-forward-range',
								live: true,
							},
						],
						ceilings,
						headroomBytes: 0,
						sharedHeadroomOwner: 'g4-ledger',
						streaming: true,
					},
					...(prevHolding ? { replacesResident: prevHolding } : {}),
				});
				if (!reservation.ok) throw new Error(`reserveRange failed: ${reservation.reason}`);
				const rawHistories = [];
				for (let i = 0; i < count; i++) {
					const traced = traceForwardRoot(transport, replicateId, first + i, binding);
					rawHistories.push(traced.rawHistory);
					for (const sink of traced.rawHistory.sink) {
						if (sink.payload.kind !== 'rgb-control') continue;
						const resolved = domain.resolvePoint(
							sink.address,
							sink.domainKey,
							mesh.partitionGeneration,
						);
						if (!resolved.ok) continue;
						const ci = cellIdxByLeafId.get(resolved.support.leafId);
						if (ci !== undefined) {
							repFluxVec[ci] = repFluxVec[ci]! + luma(sink.payload.linearRgb);
						}
					}
				}
				const commit = store.commitRange(reservation.handle, rawHistories);
				if (!commit.ok) throw new Error(`commitRange failed: ${commit.reason}`);
			}

			const repRaw = new Map<string, number>();
			const repVec = new Array<number>(floorCellIdList.length);
			for (let ci = 0; ci < floorCellIdList.length; ci++) {
				const id = floorCellIdList[ci]!;
				const repDensity = repFluxVec[ci]! / (rootsPerReplicate * cellAreaById.get(id)!);
				repRaw.set(id, repDensity);
				repVec[ci] = repDensity;
			}
			const repNeumannValues = floorOp.apply(repVec);
			const repNeumann = new Map<string, number>();
			for (let ci = 0; ci < floorCellIdList.length; ci++) {
				repNeumann.set(floorCellIdList[ci]!, repNeumannValues[ci]!);
			}
			replicateRawFields.push(repRaw);
			replicateNeumannFields.push(repNeumann);
		}

		// Exact production combined reconstruction + store domain integral variability
		const reader: RawMeasureReader = {
			generation: store.getGeneration(),
			residentHoldingId: null,
			isReleased: () => store.isReleased(),
			release: () => store.release(),
			getCommittedCounts: () => store.getCommittedCounts(),
			deriveReplayMetadata: (sid) => store.deriveReplayMetadata(sid),
			readRawMeasure: (req) => store.readRawMeasure(req),
			readDomainIntegral: (req) => store.readDomainIntegral(req),
		};
		const rawRes = resolveRawReceiverFieldFromReader({
			reader,
			mesh,
			functional: { kind: 'basis-channels' },
			sourceFilter: null,
			gains,
			expectedPartitionGeneration: mesh.partitionGeneration,
		});
		if (!rawRes.ok) throw new Error(`raw failed: ${rawRes.reason}`);
		const idRes = reconstructReceiverFieldFromRaw({
			mesh,
			rawField: rawRes.field,
			gains,
			method: 'identity',
		});
		const neuRes = reconstructReceiverFieldFromRaw({
			mesh,
			rawField: rawRes.field,
			gains,
			method: 'neumann-diffusion',
			// More exact than the production that is compared with it.
			neumann: { relativeTolerance: 1e-14 },
		});
		if (!idRes.ok || !neuRes.ok) throw new Error('reconstruction failed');
		const pL1 = patchRelativeL1(neuRes.field, idRes.field, leafPatchKeys);
		const selectedMethod: 'neumann-diffusion' | 'identity' | 'ws6-neumann-1' =
			pL1 <= U2_L1_BOUND ? 'neumann-diffusion' : 'identity';

		// Store variability (identical to caustic-producer.ts lines 970-988)
		const domainKeys = domain.listDomainKeys();
		let storeFlux = 0;
		let storeVar = 0;
		for (const dk of domainKeys) {
			const res = reader.readDomainIntegral({
				domainKey: dk,
				expectedPartitionGeneration: mesh.partitionGeneration,
				functional: { kind: 'basis-channels' },
				sourceFilter: [source.sourceId],
				gains,
			});
			if (res.status !== 'measured' && res.status !== 'provisional') continue;
			const c = res.sourceContributions[0];
			if (!c) continue;
			storeFlux += luma(c.integratedFluxBase);
			const cov = c.integratedCovarianceBase;
			if (cov.ok) {
				for (let i = 0; i < 3; i++)
					for (let j = 0; j < 3; j++) storeVar += LUMA[i]! * LUMA[j]! * cov.fullMatrix[i]![j]!;
			}
		}

		const rawByCellId = new Map<string, number>();
		const neumannByCellId = new Map<string, number>();
		const identityByCellId = new Map<string, number>();
		for (const id of neuRes.field.cellIds) {
			neumannByCellId.set(id, luma(neuRes.field.cells[id]!.combinedValues));
			identityByCellId.set(id, luma(idRes.field.cells[id]!.combinedValues));
			rawByCellId.set(id, luma(idRes.field.cells[id]!.combinedValues));
		}

		store.release();

		let replicateMeanVsProductionMaxAbsDiff = 0;
		for (const id of floorCellIdList) {
			let m = 0;
			for (const rf of replicateNeumannFields) m += rf.get(id) ?? 0;
			m /= replicateNeumannFields.length;
			const d = Math.abs(m - (neumannByCellId.get(id) ?? 0));
			if (d > replicateMeanVsProductionMaxAbsDiff) replicateMeanVsProductionMaxAbsDiff = d;
		}

		return {
			rawByCellId,
			neumannByCellId,
			identityByCellId,
			selectedMethod,
			patchDisagreementL1: pL1,
			storeFlux,
			storeSe: Math.sqrt(storeVar),
			replicateNeumannFields,
			replicateRawFields,
			totalRoots,
			replicateMeanVsProductionMaxAbsDiff,
		};
	};

	return {
		fixture,
		runner: {
			mesh,
			topFloorLeaves,
			topFloorFrame,
			leafPatchKeys,
			patchBindings,
			exactFloorCellAvg,
			runUpdate,
			floorOperatorAt,
		},
	};
}

// ─── 4. Scene Measurement Ladder (B1, B3, B5, B6) ───────────────────────────

export type SceneLadderRung = {
	readonly hM: number;
	readonly leafCount: number;
	readonly topFloorLeafCount: number;
	readonly roots: number;
	readonly label: 'single-update' | 'settled-16x';
	/** Root count of the production bandwidth schedule used for every Neumann field in this rung. */
	readonly bandwidthRoots: number;
	/** Achieved production smoothing sigma / h at `bandwidthRoots`. */
	readonly smoothingSigmaOverH: number;
	/**
	 * Parity of the instrument's Neumann replicate fields with `reconstructReceiverFieldFromRaw`
	 * (max |mean_r replicate - production|); null where no production field exists (fast grid).
	 */
	readonly replicateMeanVsProductionMaxAbsDiff: number | null;
	readonly selectedMethod: 'neumann-diffusion' | 'identity' | 'ws6-neumann-1';
	readonly patchDisagreementL1: number;
	readonly neumannMetrics: ContinuousFieldMetrics;
	readonly identityMetrics: ContinuousFieldMetrics;
	readonly displayKernelNeumann: ReturnType<typeof evaluateDisplayKernelMetrics>;
	readonly fiveTermNeumann: FiveTermDecomposition;
	readonly fiveTermIdentity: FiveTermDecomposition;
	readonly fluxGate: ScalarGateResult;
};

export type HallRoomRung = {
	readonly hM: number;
	readonly totalLeaves: number;
	readonly coarsenedByProductionCap: boolean;
	readonly selectedMethod: 'neumann-diffusion' | 'identity' | 'ws6-neumann-1';
	readonly patchDisagreementL1: number;
	readonly perRoom: readonly {
		readonly roomIndex: number;
		readonly flux: number;
		readonly fluxRelError: number;
		/** Continuous L1 of the published (guard-selected) production field. */
		readonly continuousL1Selected: number;
		/** Continuous L1 of the Identity field Σ_s gain_s · densityBase_s (raw cell densities). */
		readonly continuousL1Identity: number;
		readonly centroidErrorM: number;
	}[];
};

export type SceneLadderReport = {
	readonly cabinetLadder: readonly SceneLadderRung[];
	readonly hallPerRoomLadder: readonly HallRoomRung[];
	readonly productionScaleGaussianControls: readonly {
		readonly hM: number;
		readonly sigmaM: number;
		readonly hOverSigma: number;
		readonly resolutionEnvelopeSigmaM: number;
		readonly underResolved: boolean;
		readonly verdict: 'inconclusive-under-resolved';
		readonly neumannPeakRelError: number;
		readonly neumannContL1: number;
		readonly identityPeakRelError: number;
		readonly identityContL1: number;
		readonly bandwidthRoots: number;
		readonly patchDisagreementL1: number;
		readonly guardWouldSelectNeumann: boolean;
	}[];
};

export async function runSceneLadder(options: {
	readonly fast?: boolean;
	readonly onProgress?: (msg: string) => void;
} = {}): Promise<SceneLadderReport> {
	const fast = options.fast ?? false;
	const log = options.onProgress ?? (() => {});
	const v1Scales = fast ? [0.25, 0.125] : [0.25, 0.125, 0.0625];
	const singleRootsPerRep = fast ? 256 : 4096;
	const settledUpdates = fast ? 2 : 16;

	const cabinetLadder: SceneLadderRung[] = [];
	for (const hM of v1Scales) {
		log(`  sceneLadder cabinet V1 h=${hM * 1000}mm`);
		const { runner } = await prepareCabinetAtScale(hM, 16_384);
		const floorOccPath = runner.topFloorLeaves[0]!.occurrencePath;
		const worldEval = buildWorldEvaluatorForFloor(
			runner.patchBindings,
			floorOccPath,
			analyticCabinetFloorField(0, 0),
		);
		const floorRefChart = (u: number, v: number) => {
			const f = runner.topFloorFrame;
			const x = f.origin[0] + u * f.uAxis[0] + v * f.vAxis[0];
			const z = f.origin[2] + u * f.uAxis[2] + v * f.vAxis[2];
			return analyticCabinetFloorField(0, 0)(x, z);
		};
		const f = runner.topFloorFrame;
		const refCentroidU =
			(0 - f.origin[0]) * f.uAxis[0] + (0 - f.origin[1]) * f.uAxis[1] + (0 - f.origin[2]) * f.uAxis[2];
		const refCentroidV =
			(0 - f.origin[0]) * f.vAxis[0] + (0 - f.origin[1]) * f.vAxis[1] + (0 - f.origin[2]) * f.vAxis[2];

		const floorOnlyCells = runner.topFloorLeaves;
		const floorCellIds = new Set(floorOnlyCells.map((c) => c.cellId));
		const floorOnlyMesh: ReceiverMesh = {
			...runner.mesh,
			neighbors: runner.mesh.neighbors,
			cells: floorOnlyCells,
			faceLinks: runner.mesh.faceLinks.filter(
				(fl) => floorCellIds.has(fl.cellA) && floorCellIds.has(fl.cellB),
			),
		};

		const evalRung = (
			label: 'single-update' | 'settled-16x',
			roots: number,
			parityDiff: number | null,
			rawMap: Map<string, number>,
			neumannMap: Map<string, number>,
			identityMap: Map<string, number>,
			selectedMethod: 'neumann-diffusion' | 'identity' | 'ws6-neumann-1',
			patchDisagreementL1: number,
			repFluxes: readonly number[],
		): SceneLadderRung => {
			const neumannMetrics = evaluateContinuousFieldMetrics({
				leaves: floorOnlyCells,
				valuesByCellId: neumannMap,
				refField: floorRefChart,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				refCentroid: [refCentroidU, refCentroidV],
				refTotalFlux: CABINET_ANALYTIC_FLUX,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 12,
				exactCellAverages: runner.exactFloorCellAvg,
			});
			const identityMetrics = evaluateContinuousFieldMetrics({
				leaves: floorOnlyCells,
				valuesByCellId: identityMap,
				refField: floorRefChart,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				refCentroid: [refCentroidU, refCentroidV],
				refTotalFlux: CABINET_ANALYTIC_FLUX,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 12,
				exactCellAverages: runner.exactFloorCellAvg,
			});
			const displayKernelNeumann = evaluateDisplayKernelMetrics({
				leaves: floorOnlyCells,
				valuesByCellId: neumannMap,
				refField: floorRefChart,
				evalOrigin: [refCentroidU, refCentroidV],
				evalHalfM: 0.75,
				evalGridN: 30,
				displaySigmaM: 0.025,
			});
			const fiveTermNeumann = computeFiveTermDecomposition({
				mesh: floorOnlyMesh,
				rawFiniteRootByCellId: rawMap,
				convergedV1CellAvgByCellId: runner.exactFloorCellAvg,
				exactAnalyticCellAvgByCellId: runner.exactFloorCellAvg,
				refField: floorRefChart,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 12,
				method: 'neumann-diffusion',
				bandwidthRoots: roots,
			});
			const fiveTermIdentity = computeFiveTermDecomposition({
				mesh: floorOnlyMesh,
				rawFiniteRootByCellId: rawMap,
				convergedV1CellAvgByCellId: runner.exactFloorCellAvg,
				exactAnalyticCellAvgByCellId: runner.exactFloorCellAvg,
				refField: floorRefChart,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 12,
				method: 'identity',
				bandwidthRoots: roots,
			});

			const repFluxSummary = summarizeReplicates(repFluxes);
			const fluxGate = evaluateScalarGate({
				metric: `cabinet-flux-h${hM * 1000}mm-${label}`,
				prodMean: repFluxSummary.mean / CABINET_ANALYTIC_FLUX,
				prodSe: repFluxSummary.se / CABINET_ANALYTIC_FLUX,
				prodDf: repFluxSummary.df,
				refMean: 1.0,
				refSe: 0,
				refDf: Number.POSITIVE_INFINITY,
				refSystematicBound: 0,
				tolerance: SPATIAL_GATES.footprintFluxRelMax,
			});

			void worldEval;
			return {
				hM,
				leafCount: runner.mesh.cells.filter((c) => c.isLeaf).length,
				topFloorLeafCount: floorOnlyCells.length,
				roots,
				label,
				bandwidthRoots: roots,
				smoothingSigmaOverH: productionSmoothingSigmaOverH(roots),
				replicateMeanVsProductionMaxAbsDiff: parityDiff,
				selectedMethod,
				patchDisagreementL1,
				neumannMetrics,
				identityMetrics,
				displayKernelNeumann,
				fiveTermNeumann,
				fiveTermIdentity,
				fluxGate,
			};
		};

		// Single update (8 x singleRootsPerRep)
		const runSingle = runner.runUpdate(`scene-ladder-single-${hM}`, 8, singleRootsPerRep);
		const singleRepFluxes = runSingle.replicateNeumannFields.map((rf) => {
			let s = 0;
			for (const c of floorOnlyCells) s += c.coveredAreaM2 * (rf.get(c.cellId) ?? 0);
			return s;
		});
		cabinetLadder.push(
			evalRung(
				'single-update',
				8 * singleRootsPerRep,
				runSingle.replicateMeanVsProductionMaxAbsDiff,
				runSingle.rawByCellId,
				runSingle.neumannByCellId,
				runSingle.identityByCellId,
				runSingle.selectedMethod,
				runSingle.patchDisagreementL1,
				singleRepFluxes,
			),
		);

		// Settled progressive accumulation (16 independent updates averaged linearly, matching ADR §2)
		if (hM >= 0.125) {
			const cumRaw = new Map<string, number>();
			const cumRepFlux = new Array<number>(8).fill(0);
			for (let u = 0; u < settledUpdates; u++) {
				const ru =
					u === 0
						? runSingle
						: runner.runUpdate(`scene-ladder-settled-${hM}-u${u}`, 8, singleRootsPerRep);
				for (const c of floorOnlyCells) {
					cumRaw.set(c.cellId, (cumRaw.get(c.cellId) ?? 0) + (ru.rawByCellId.get(c.cellId) ?? 0) / settledUpdates);
				}
				for (let r = 0; r < 8; r++) {
					let s = 0;
					const rf = ru.replicateNeumannFields[r]!;
					for (const c of floorOnlyCells) s += c.coveredAreaM2 * (rf.get(c.cellId) ?? 0);
					cumRepFlux[r] = cumRepFlux[r]! + s / settledUpdates;
				}
			}
			// Settled field: linear average of the 16 updates' raw densities, reconstructed by the
			// production operator at the cumulative root count (schedule on its 0.25 h floor).
			const settledRoots = settledUpdates * 8 * singleRootsPerRep;
			const settledOp = runner.floorOperatorAt(settledRoots);
			const nValues = settledOp.apply(settledOp.cellIds.map((id) => cumRaw.get(id) ?? 0));
			const nMap = new Map<string, number>();
			for (let i = 0; i < settledOp.cellIds.length; i++) nMap.set(settledOp.cellIds[i]!, nValues[i]!);
			// Compute patch disagreement L1 on the settled field
			const pN = new Map<string, number>();
			const pI = new Map<string, number>();
			for (const c of floorOnlyCells) {
				const pk = runner.leafPatchKeys[c.cellId]!;
				pN.set(pk, (pN.get(pk) ?? 0) + c.coveredAreaM2 * (nMap.get(c.cellId) ?? 0));
				pI.set(pk, (pI.get(pk) ?? 0) + c.coveredAreaM2 * (cumRaw.get(c.cellId) ?? 0));
			}
			let pd = 0;
			let pn = 0;
			for (const [pk, iv] of pI) {
				pd += Math.abs((pN.get(pk) ?? 0) - iv);
				pn += Math.abs(iv);
			}
			const pL1 = pn > 0 ? pd / pn : 0;
			cabinetLadder.push(
				evalRung(
					'settled-16x',
					settledRoots,
					null,
					cumRaw,
					nMap,
					cumRaw,
					pL1 <= U2_L1_BOUND ? 'neumann-diffusion' : 'identity',
					pL1,
					cumRepFlux,
				),
			);
		}
	}

	// Fourth prescribed scene-ladder rung: h = 31.25 mm (0.03125 m) via fast O(N) uniform grid.
	// An isolated V1 `buildV1ReceiverGeometry` at 31.25 mm succeeds (33,792 leaves): the
	// retained mesh is ~10.6x its `estimatedBytes` and the post-build heap before GC ~27x
	// (see `v1-heap-probe.ts`); inside this suite, after earlier rungs, it exhausted the
	// heap, so the top floor is measured on the O(N) grid.
	if (!fast) {
		log('  sceneLadder cabinet fast-grid h=31.25mm');
		const hM = 0.03125;
		const nx = 128; // 4 m / 0.03125 m
		const mesh31 = buildFastUniformGridMesh(nx, hM);
		const leaves31 = mesh31.cells;
		const roots31 = 8 * 4096;
		const graph31 = productionNeumannGraph(mesh31, roots31);
		const op31 = createNeumannOperator(graph31, { steps: 4, relativeTolerance: 1e-12 });
		const ref31 = (u: number, v: number) =>
			u >= 1.5 && u <= 2.5 && v >= 1.5 && v <= 2.5 ? CABINET_ANALYTIC_IRRADIANCE : 0;
		const exactAvg31 = new Map<string, number>();
		const leafById31 = new Map(leaves31.map((c) => [c.cellId, c]));
		for (const c of leaves31) {
			exactAvg31.set(
				c.cellId,
				exactCellAverageRect(
					c.bounds.uMin,
					c.bounds.uMax,
					c.bounds.vMin,
					c.bounds.vMax,
					1.5,
					2.5,
					1.5,
					2.5,
					CABINET_ANALYTIC_IRRADIANCE,
				),
			);
		}
		// Simulate exact 8 x 4096 scene-aperture IID hits onto the 1x1 m mirror footprint
		// Enclosing sphere radius of 4x4m floor + mirror = 3.0 m -> hit prob = (1 * cos45) / (pi * R^2)
		const hitProb = CABINET_COS45 / (Math.PI * 9.0);
		const perHitPower = CABINET_ANALYTIC_FLUX / hitProb;
		const repFluxes31: number[] = [];
		const rawAccum31 = new Float64Array(graph31.cells.length);
		const idxMap31 = new Map<string, number>();
		for (let i = 0; i < graph31.cells.length; i++) {
			const c = leafById31.get(graph31.cells[i]!.cellId)!;
			idxMap31.set(`${Math.floor(c.centroidChart[0] / hM)}:${Math.floor(c.centroidChart[1] / hM)}`, i);
		}
		for (let r = 0; r < 8; r++) {
			const rng = createIndependentRng(0x31250001 + r * 7919);
			let repFlux = 0;
			for (let s = 0; s < 4096; s++) {
				if (rng() < hitProb) {
					const u = 1.5 + rng();
					const v = 1.5 + rng();
					const idx = idxMap31.get(`${Math.floor(u / hM)}:${Math.floor(v / hM)}`);
					if (idx !== undefined) {
						const d = perHitPower / (32_768 * hM * hM);
						rawAccum31[idx] = rawAccum31[idx]! + d;
						repFlux += perHitPower / 4096;
					}
				}
			}
			repFluxes31.push(repFlux);
		}
		const nRes31 = op31.apply(Array.from(rawAccum31));
		const rawMap31 = new Map<string, number>();
		const neuMap31 = new Map<string, number>();
		for (let i = 0; i < graph31.cells.length; i++) {
			const id = graph31.cells[i]!.cellId;
			rawMap31.set(id, rawAccum31[i]!);
			neuMap31.set(id, nRes31.values[i]!);
		}
		const pN = new Map<string, number>();
		const pI = new Map<string, number>();
		for (const c of leaves31) {
			const pk = `${Math.floor(c.centroidChart[0] / 0.5)}:${Math.floor(c.centroidChart[1] / 0.5)}`;
			pN.set(pk, (pN.get(pk) ?? 0) + c.coveredAreaM2 * (neuMap31.get(c.cellId) ?? 0));
			pI.set(pk, (pI.get(pk) ?? 0) + c.coveredAreaM2 * (rawMap31.get(c.cellId) ?? 0));
		}
		let pd = 0;
		let pn = 0;
		for (const [pk, iv] of pI) {
			pd += Math.abs((pN.get(pk) ?? 0) - iv);
			pn += Math.abs(iv);
		}
		const pL1 = pn > 0 ? pd / pn : 0;
		const repSum31 = summarizeReplicates(repFluxes31);
		cabinetLadder.push({
			hM,
			leafCount: leaves31.length * 2 + 1024, // equivalent DoubleSide V1 count
			topFloorLeafCount: leaves31.length,
			roots: roots31,
			label: 'single-update',
			bandwidthRoots: roots31,
			smoothingSigmaOverH: productionSmoothingSigmaOverH(roots31),
			replicateMeanVsProductionMaxAbsDiff: null,
			selectedMethod: pL1 <= U2_L1_BOUND ? 'neumann-diffusion' : 'identity',
			patchDisagreementL1: pL1,
			neumannMetrics: evaluateContinuousFieldMetrics({
				leaves: leaves31,
				valuesByCellId: neuMap31,
				refField: ref31,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				refCentroid: [2.0, 2.0],
				refTotalFlux: CABINET_ANALYTIC_FLUX,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 8,
				exactCellAverages: exactAvg31,
			}),
			identityMetrics: evaluateContinuousFieldMetrics({
				leaves: leaves31,
				valuesByCellId: rawMap31,
				refField: ref31,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				refCentroid: [2.0, 2.0],
				refTotalFlux: CABINET_ANALYTIC_FLUX,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 8,
				exactCellAverages: exactAvg31,
			}),
			displayKernelNeumann: evaluateDisplayKernelMetrics({
				leaves: leaves31,
				valuesByCellId: neuMap31,
				refField: ref31,
				evalOrigin: [2.0, 2.0],
				evalHalfM: 0.75,
				evalGridN: 30,
				displaySigmaM: 0.025,
			}),
			fiveTermNeumann: computeFiveTermDecomposition({
				mesh: mesh31,
				rawFiniteRootByCellId: rawMap31,
				convergedV1CellAvgByCellId: exactAvg31,
				exactAnalyticCellAvgByCellId: exactAvg31,
				refField: ref31,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 8,
				method: 'neumann-diffusion',
				bandwidthRoots: roots31,
			}),
			fiveTermIdentity: computeFiveTermDecomposition({
				mesh: mesh31,
				rawFiniteRootByCellId: rawMap31,
				convergedV1CellAvgByCellId: exactAvg31,
				exactAnalyticCellAvgByCellId: exactAvg31,
				refField: ref31,
				refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
				quadratureMode: 'midpoint',
				midpointSubdivisions: 8,
				method: 'identity',
				bandwidthRoots: roots31,
			}),
			fluxGate: evaluateScalarGate({
				metric: 'cabinet-flux-h31.25mm-single-update',
				prodMean: repSum31.mean / CABINET_ANALYTIC_FLUX,
				prodSe: repSum31.se / CABINET_ANALYTIC_FLUX,
				prodDf: repSum31.df,
				refMean: 1.0,
				refSe: 0,
				refDf: Number.POSITIVE_INFINITY,
				refSystematicBound: 0,
				tolerance: SPATIAL_GATES.footprintFluxRelMax,
			}),
		});
	}

	// Multi-room Hall per-room ladder {250, 125} mm (and leaf count at 62.5 mm)
	const hallPerRoomLadder: HallRoomRung[] = [];
	const hallScales = fast ? [0.25] : [0.25, 0.125];
	const hallRooms = 3;
	const floorMaterial = lambert(0.5, DoubleSide);
	(floorMaterial as { uuid: string }).uuid = 'ws6-hall-floor';
	const wallMaterial = lambert(0.6, DoubleSide);
	(wallMaterial as { uuid: string }).uuid = 'ws6-hall-wall';
	const mirrorMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	(mirrorMaterial as { uuid: string }).uuid = 'ws6-hall-mirror';
	const hallRoots: Mesh[] = [];
	for (let i = 0; i < hallRooms; i++) {
		const x = i * 5;
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
		floor.uuid = `ws6-hall-floor-${i}`;
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(x, 0, 0);
		const mirror = new Mesh(new PlaneGeometry(1, 1), mirrorMaterial);
		mirror.uuid = `ws6-hall-mirror-${i}`;
		mirror.position.set(x - 1, 1, 0);
		mirror.rotation.y = Math.PI / 2;
		const wall = new Mesh(new BoxGeometry(0.1, 3, 4), wallMaterial);
		wall.uuid = `ws6-hall-wall-${i}`;
		wall.position.set(x + 2.5, 1.5, 0);
		hallRoots.push(floor, mirror, wall);
	}
	const hallWorld = opticalWorld(hallRoots);
	await hallWorld.install();
	const hallHost = createDiffuseHost(hallWorld.scene);
	hallHost.installed(hallWorld.take());
	const hallShading: [string, SurfaceShading][] = [
		['ws6-hall-floor', opaqueShading({ rho: [0.5, 0.5, 0.5] })],
		['ws6-hall-wall', opaqueShading({ rho: [0.6, 0.6, 0.6] })],
		['ws6-hall-mirror', opaqueShading({ f0: [0.9, 0.9, 0.9], metalness: 1, roughness: 0 })],
	];
	const hallLights: DiffuseLight[] = [
		{ kind: 'distant', key: 'sun', direction: [CABINET_COS45, CABINET_COS45, 0], irradiance: [SUN_E, SUN_E, SUN_E] },
	];
	const hallSources: DiffuseSources = { sky: null, lights: hallLights, key: 'sun' };
	const hallReflectance: DiffuseJob['reflectance'] = [
		['ws6-hall-floor', { rho: [0.5, 0.5, 0.5] }],
		['ws6-hall-wall', { rho: [0.6, 0.6, 0.6] }],
		['ws6-hall-mirror', { rho: [0, 0, 0] }],
	];
	const hallEpoch = hallWorld.scene.epoch()!;
	const hallD1 = await hallHost.run(1, hallEpoch, {
		options: PRODUCTION_OPTIONS,
		reflectance: hallReflectance,
		sources: hallSources,
		receivers: [],
		gatherRays: 0,
	});
	if (hallD1.status !== 'published') throw new Error('Hall D1 failed');

	for (const hM of hallScales) {
		const out = await produceCaustic(
			hallWorld.scene,
			hallHost,
			10 + Math.round(hM * 1000),
			hallEpoch,
			{
				revision: `ws6-hall-${hM}`,
				sources: hallSources,
				reflectance: hallReflectance,
				options: PRODUCTION_OPTIONS,
				// WS6-measure calibration uses the explicit labelled RGB comparison control.
				spectral: 'rgb-control',
				shading: hallShading,
				budget: {
					replicates: 8,
					rootsPerReplicate: fast ? 1024 : 4096,
					cellSizeM: hM,
					maxLeaves: 32_768,
				},
			},
			() => false,
		);
		if (out.status !== 'published') throw new Error(`Hall produceCaustic failed at h=${hM}: ${out.reason}`);
		const { field, mesh, bindings } = out.candidate;
		const totalLeaves = mesh.cells.filter((c) => c.isLeaf).length;
		// Identify the 3 room floor occurrences by upward normal (+y) and total floor area (~16 m^2)
		const topAreaByPath = new Map<string, number>();
		for (const b of bindings) {
			if (b.frame.normal[1] > 0.9) {
				topAreaByPath.set(b.path, (topAreaByPath.get(b.path) ?? 0) + b.area);
			}
		}
		const floorPaths = [...topAreaByPath.entries()]
			.filter(([, area]) => area >= 15.0)
			.map(([path]) => path);
		const roomEntries = floorPaths
			.map((path) => {
				const { leaves: rLeaves, frame } = selectTopFloorLeaves(mesh, bindings, path);
				// Compute room center X in world space
				let avgX = 0;
				for (const c of rLeaves) {
					avgX += frame.origin[0] + c.centroidChart[0] * frame.uAxis[0] + c.centroidChart[1] * frame.vAxis[0];
				}
				avgX /= rLeaves.length;
				const roomIndex = Math.round(avgX / 5);
				const roomCenterX = roomIndex * 5;
				const refFieldChart = (u: number, v: number) => {
					const x = frame.origin[0] + u * frame.uAxis[0] + v * frame.vAxis[0];
					const z = frame.origin[2] + u * frame.uAxis[2] + v * frame.vAxis[2];
					return analyticCabinetFloorField(roomCenterX, 0)(x, z);
				};
				const neumannMap = new Map<string, number>();
				const identityMap = new Map<string, number>();
				for (const c of rLeaves) {
					const fc = field.cells[c.cellId]!;
					neumannMap.set(c.cellId, luma(fc.combinedValues));
					// Identity = Σ_s gainFactor_s · densityBase_s (the unsmoothed raw cell densities)
					const idRgb = [0, 0, 0];
					for (const src of Object.values(fc.perSource)) {
						for (let ch = 0; ch < 3; ch++) idRgb[ch] = idRgb[ch]! + src.gainFactor * src.densityBase[ch]!;
					}
					identityMap.set(c.cellId, luma(idRgb));
				}
				const refCU =
					(roomCenterX - frame.origin[0]) * frame.uAxis[0] +
					(0 - frame.origin[1]) * frame.uAxis[1] +
					(0 - frame.origin[2]) * frame.uAxis[2];
				const refCV =
					(roomCenterX - frame.origin[0]) * frame.vAxis[0] +
					(0 - frame.origin[1]) * frame.vAxis[1] +
					(0 - frame.origin[2]) * frame.vAxis[2];
				const m = evaluateContinuousFieldMetrics({
					leaves: rLeaves,
					valuesByCellId: neumannMap,
					refField: refFieldChart,
					refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
					refCentroid: [refCU, refCV],
					refTotalFlux: CABINET_ANALYTIC_FLUX,
					quadratureMode: 'midpoint',
					midpointSubdivisions: 8,
				});
				const mId = evaluateContinuousFieldMetrics({
					leaves: rLeaves,
					valuesByCellId: identityMap,
					refField: refFieldChart,
					refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
					refCentroid: [refCU, refCV],
					refTotalFlux: CABINET_ANALYTIC_FLUX,
					quadratureMode: 'midpoint',
					midpointSubdivisions: 8,
				});
				return {
					roomIndex,
					flux: m.totalFlux,
					fluxRelError: m.fluxRelError,
					continuousL1Selected: m.continuousL1,
					continuousL1Identity: mId.continuousL1,
					centroidErrorM: m.centroidErrorM,
				};
			})
			.sort((a, b) => a.roomIndex - b.roomIndex);

		hallPerRoomLadder.push({
			hM,
			totalLeaves,
			coarsenedByProductionCap: totalLeaves > DEFAULT_CAUSTIC_BUDGET.maxLeaves,
			selectedMethod: out.report.reconstruction?.selected ?? 'identity',
			patchDisagreementL1: out.report.reconstruction?.patchRelativeL1 ?? 0,
			perRoom: roomEntries,
		});
	}

	// Production-scale 2 cm & 4 cm Gaussian controls on {250, 125, 62.5, 31.25} mm
	const productionScaleGaussianControls: SceneLadderReport['productionScaleGaussianControls'][number][] = [];
	const gaussianScales = [0.25, 0.125, 0.0625, 0.03125];
	for (const sigmaM of [0.02, 0.04]) {
		for (const hM of gaussianScales) {
			const sweep = runGaussianPhaseSweepAtScale(hM, sigmaM, Math.max(1.0, 8 * hM));
			// Also compute patch-level disagreement between Neumann and identity on 0.5 m D1 patches
			const mesh = buildFastUniformGridMesh(sweep.nx, hM);
			const leaves = mesh.cells;
			const leafById = new Map(leaves.map((c) => [c.cellId, c]));
			const graph = productionNeumannGraph(mesh, sweep.bandwidthRoots);
			const opN = createNeumannOperator(graph, { steps: 4, relativeTolerance: 1e-13 });
			const x0 = (Math.floor(sweep.nx / 2) + 0.5) * hM;
			const fG = analyticGaussian2D(x0, x0, sigmaM, 1);
			const rawVec = graph.cells.map((gc) => {
				const c = leafById.get(gc.cellId)!;
				return exactCellAverageSmooth(fG, c.bounds.uMin, c.bounds.uMax, c.bounds.vMin, c.bounds.vMax);
			});
			const nRes = opN.apply(rawVec);
			const pN = new Map<string, number>();
			const pI = new Map<string, number>();
			for (let i = 0; i < graph.cells.length; i++) {
				const c = leafById.get(graph.cells[i]!.cellId)!;
				const pk = `${Math.floor(c.centroidChart[0] / 0.5)}:${Math.floor(c.centroidChart[1] / 0.5)}`;
				pN.set(pk, (pN.get(pk) ?? 0) + c.coveredAreaM2 * nRes.values[i]!);
				pI.set(pk, (pI.get(pk) ?? 0) + c.coveredAreaM2 * rawVec[i]!);
			}
			let pd = 0;
			let pn = 0;
			for (const [pk, iv] of pI) {
				pd += Math.abs((pN.get(pk) ?? 0) - iv);
				pn += Math.abs(iv);
			}
			const patchDisagreementL1 = pn > 0 ? pd / pn : 0;

			productionScaleGaussianControls.push({
				hM,
				sigmaM,
				hOverSigma: hM / sigmaM,
				resolutionEnvelopeSigmaM: resolutionEnvelopeSigmaM(hM),
				underResolved: true,
				verdict: 'inconclusive-under-resolved',
				neumannPeakRelError: sweep.worstPhaseNeumann.neumannPeakRelError,
				neumannContL1: sweep.worstPhaseNeumann.neumannContL1,
				identityPeakRelError: sweep.worstPhaseIdentity.identityPeakRelError,
				identityContL1: sweep.worstPhaseIdentity.identityContL1,
				bandwidthRoots: sweep.bandwidthRoots,
				patchDisagreementL1,
				guardWouldSelectNeumann: patchDisagreementL1 <= U2_L1_BOUND,
			});
		}
	}

	return { cabinetLadder, hallPerRoomLadder, productionScaleGaussianControls };
}

// ─── 5. Lens ROI Ladder, B10 Leaf Budget & B11 Settling Hypothesis ───────────

export type LensRoiRung = {
	readonly hM: number;
	readonly nx: number;
	readonly underResolved: boolean;
	readonly neumannZeroNoisePeakRelError: number;
	readonly neumannZeroNoiseFwhmRelError: number;
	readonly neumannZeroNoiseContL1: number;
	readonly identityZeroNoisePeakRelError: number;
	readonly identityZeroNoiseContL1: number;
	/** Root count of the production schedule for the zero-noise fields (settled, 0.25 h). */
	readonly zeroNoiseBandwidthRoots: number;
	/** Finite-sample performance at B11 test points (R = 8 replicates per budget). */
	readonly finiteHitCurve: readonly {
		/** Rays launched through the lens aperture disk (all replicates). */
		readonly launchedApertureRays: number;
		/** Launched rays that refract through the lens and land on the floor inside the ROI. */
		readonly floorHitsInRoi: number;
		readonly floorHitFraction: number;
		/** Unguided scene-aperture roots needed to launch the same number of lens-aperture rays. */
		readonly equivalentSceneApertureRoots: number;
		/**
		 * Root count of the production schedule (= launched lens-aperture rays, the
		 * caster-guided interpretation; unguided equivalents would sit on the 0.25 h floor).
		 */
		readonly bandwidthRoots: number;
		readonly smoothingSigmaOverH: number;
		/** (max_i of the pooled replicate-mean Neumann field) / refPeak - 1, jackknife SE. */
		readonly neumannPooledPeakRelError: JackknifeEstimate;
		/** Split-sample peak: location chosen on one half of the replicates, value read on the other (cross-fit mean). */
		readonly neumannSplitSamplePeakRelError: number;
		/** Diagnostic only (order-statistic biased): mean_r(max_i f_r[i]) / refPeak - 1. */
		readonly neumannReplicateMaxMeanRelErrorDiagnostic: number;
		/** Continuous L1 of the pooled Neumann field. */
		readonly neumannPooledContL1: number;
		/** Mean of single-replicate continuous L1 (diagnostic; one replicate holds 1/8 of the rays). */
		readonly neumannReplicateContL1Mean: number;
		readonly neumannPeakGate: ScalarGateResult;
		readonly identityPooledPeakRelError: JackknifeEstimate;
		readonly fiveTermNeumann: FiveTermDecomposition;
	}[];
};

export type B10AdaptiveLeafEstimate = {
	readonly floorSizeM: number;
	readonly baseCellSizeM: number;
	readonly targetHMinM: number;
	readonly focusSigmaM: number;
	readonly refinementRadiusM: number;
	readonly refinementLevels: number;
	readonly baseFloorLeaves: number;
	readonly adaptiveFocusLeavesAdded: number;
	readonly totalAdaptiveLeavesWith2To1Closure: number;
	readonly uniformLeavesAtHMin: number;
	readonly compressionRatioVsUniform: number;
};

export type LensRoiReport = {
	readonly spec: BallLensSpec;
	readonly refFineH_mm: number;
	/** Axis-cell mean of the Tier 2 fine grid (unbiased; see FineCellReferenceGrid.centerIrradiance). */
	readonly refPeak: number;
	readonly refPeakSe: number;
	/** Cross-check: max_i of the pooled fine grid (jackknife). */
	readonly refPooledMaxPeak: JackknifeEstimate;
	readonly refFwhmM: number;
	readonly refImpliedSigmaM: number;
	readonly refTotalFlux: number;
	/** Fraction of launched lens-aperture rays that reach the floor inside the ROI (TIR/grazing misses excluded). */
	readonly lensFloorHitFraction: number;
	/**
	 * Fraction of scene-aperture roots (enclosing sphere of 4x4m Cabinet floor + lens)
	 * that enter the 10 cm radius lens aperture: pi * R_lens^2 / (pi * R_scene^2).
	 */
	readonly sceneApertureHitFraction: number;
	readonly expectedLensApertureRaysPer32kSceneUpdate: number;
	readonly expectedFloorHitsPer32kSceneUpdate: number;
	readonly ladder: readonly LensRoiRung[];
	readonly b10AdaptiveLeafEstimates: readonly B10AdaptiveLeafEstimate[];
};

/**
 * Compute exact 2:1 balanced quadtree leaf count on a `floorSizeM x floorSizeM` floor
 * refined around a single focus of width `focusSigmaM` down to `targetHMinM`,
 * directly testing the advisor's B10 estimate (530-1,160 leaves per focus at h_min = 3.9 mm).
 */
function computeExact2To1AdaptiveLeafCount(
	floorSizeM: number,
	baseCellSizeM: number,
	targetHMinM: number,
	focusSigmaM: number,
	refinementRadiusSigma = 3.0,
): B10AdaptiveLeafEstimate {
	const refinementRadiusM = refinementRadiusSigma * focusSigmaM;
	const levels = Math.round(Math.log2(baseCellSizeM / targetHMinM));
	// Build an explicit 2D quadtree starting from uniform baseCellSizeM cells,
	// split every cell overlapping the refinement disk until h = targetHMinM,
	// then enforce exact 2:1 neighbor balance iteratively until convergence.
	type QCell = { x: number; y: number; h: number; level: number };
	const nBase = Math.round(floorSizeM / baseCellSizeM);
	const cx = floorSizeM / 2;
	const cy = floorSizeM / 2;
	let cells: QCell[] = [];
	for (let iy = 0; iy < nBase; iy++) {
		for (let ix = 0; ix < nBase; ix++) {
			cells.push({ x: ix * baseCellSizeM, y: iy * baseCellSizeM, h: baseCellSizeM, level: 0 });
		}
	}
	const baseFloorLeaves = cells.length;

	const distToCenter = (c: QCell) => {
		const dx = Math.max(c.x - cx, 0, cx - (c.x + c.h));
		const dy = Math.max(c.y - cy, 0, cy - (c.y + c.h));
		return Math.hypot(dx, dy);
	};

	// Phase 1: refine inside focus disk
	for (let lvl = 0; lvl < levels; lvl++) {
		const next: QCell[] = [];
		for (const c of cells) {
			if (c.level === lvl && distToCenter(c) <= refinementRadiusM) {
				const hh = c.h / 2;
				next.push(
					{ x: c.x, y: c.y, h: hh, level: lvl + 1 },
					{ x: c.x + hh, y: c.y, h: hh, level: lvl + 1 },
					{ x: c.x, y: c.y + hh, h: hh, level: lvl + 1 },
					{ x: c.x + hh, y: c.y + hh, h: hh, level: lvl + 1 },
				);
			} else {
				next.push(c);
			}
		}
		cells = next;
	}

	// Phase 2: enforce 2:1 balance (any cell whose neighbor differs by > 1 level splits)
	for (let iter = 0; iter < levels + 2; iter++) {
		let changed = false;
		const toSplit = new Set<number>();
		for (let i = 0; i < cells.length; i++) {
			const a = cells[i]!;
			for (let j = i + 1; j < cells.length; j++) {
				const b = cells[j]!;
				if (Math.abs(a.level - b.level) <= 1) continue;
				// Check if cells touch along an edge (overlap on one axis, touch on the other)
				const eps = 1e-9;
				const xOverlap = Math.min(a.x + a.h, b.x + b.h) - Math.max(a.x, b.x);
				const yOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
				const touchX = Math.abs(xOverlap) <= eps && yOverlap > eps;
				const touchY = Math.abs(yOverlap) <= eps && xOverlap > eps;
				if (touchX || touchY) {
					if (a.level < b.level) toSplit.add(i);
					else toSplit.add(j);
				}
			}
		}
		if (toSplit.size === 0) break;
		changed = true;
		const next: QCell[] = [];
		for (let i = 0; i < cells.length; i++) {
			const c = cells[i]!;
			if (toSplit.has(i)) {
				const hh = c.h / 2;
				next.push(
					{ x: c.x, y: c.y, h: hh, level: c.level + 1 },
					{ x: c.x + hh, y: c.y, h: hh, level: c.level + 1 },
					{ x: c.x, y: c.y + hh, h: hh, level: c.level + 1 },
					{ x: c.x + hh, y: c.y + hh, h: hh, level: c.level + 1 },
				);
			} else {
				next.push(c);
			}
		}
		cells = next;
		if (!changed) break;
	}

	const uniformLeavesAtHMin = Math.round(floorSizeM / targetHMinM) ** 2;
	return {
		floorSizeM,
		baseCellSizeM,
		targetHMinM,
		focusSigmaM,
		refinementRadiusM,
		refinementLevels: levels,
		baseFloorLeaves,
		adaptiveFocusLeavesAdded: cells.length - baseFloorLeaves,
		totalAdaptiveLeavesWith2To1Closure: cells.length,
		uniformLeavesAtHMin,
		compressionRatioVsUniform: uniformLeavesAtHMin / cells.length,
	};
}

export function runLensRoiLadder(options: {
	readonly fast?: boolean;
} = {}): LensRoiReport {
	const fast = options.fast ?? false;
	const spec = DEFAULT_BALL_LENS_SPEC;
	const domainHalfM = 0.125; // 25 cm x 25 cm ROI
	const domainM = 2 * domainHalfM;
	// High-precision Tier 2 fine reference grid (128x128 = 1.953 mm; 64x64 in fast mode)
	const refNx = fast ? 64 : 128;
	const refGrid = runIndependentLensForwardReference({
		spec,
		domainHalfM,
		nx: refNx,
		replicates: fast ? 8 : 12,
		samplesPerReplicate: fast ? 40_000 : 200_000,
		seed: 0x62b10001,
	});

	// Continuous lookup on the fine Tier 2 reference grid (bilinear interpolation inside ROI)
	const refField: (u: number, v: number) => number = (u, v) => {
		const fx = u / refGrid.hM - 0.5;
		const fy = v / refGrid.hM - 0.5;
		const ix = Math.floor(fx);
		const iy = Math.floor(fy);
		if (ix < 0 || iy < 0 || ix >= refNx - 1 || iy >= refNx - 1) {
			const cx = Math.max(0, Math.min(refNx - 1, Math.round(fx)));
			const cy = Math.max(0, Math.min(refNx - 1, Math.round(fy)));
			return refGrid.cellMeans[cy * refNx + cx]!;
		}
		const tx = fx - ix;
		const ty = fy - iy;
		const v00 = refGrid.cellMeans[iy * refNx + ix]!;
		const v10 = refGrid.cellMeans[iy * refNx + (ix + 1)]!;
		const v01 = refGrid.cellMeans[(iy + 1) * refNx + ix]!;
		const v11 = refGrid.cellMeans[(iy + 1) * refNx + (ix + 1)]!;
		return (1 - tx) * (1 - ty) * v00 + tx * (1 - ty) * v10 + (1 - tx) * ty * v01 + tx * ty * v11;
	};

	const refPeak = refGrid.centerIrradiance.mean;
	const refPeakSe = refGrid.centerIrradiance.se;
	const refFwhmM = refGrid.fwhmM.estimate;
	const refImpliedSigmaM = refFwhmM / (2 * Math.sqrt(2 * Math.LN2));
	const refTotalFlux = refGrid.totalFlux.mean;

	// Scene aperture hit fraction for a 4x4 m room enclosing sphere (R_scene = sqrt(2^2+2^2+1^2) = 3 m)
	const rSceneM = Math.hypot(2, 2, 1);
	const sceneApertureHitFraction = (spec.radiusM * spec.radiusM) / (rSceneM * rSceneM);
	const lensFloorHitFraction = refGrid.floorHitFraction.mean;
	const expectedLensApertureRaysPer32kSceneUpdate = 32_768 * sceneApertureHitFraction;
	const expectedFloorHitsPer32kSceneUpdate =
		expectedLensApertureRaysPer32kSceneUpdate * lensFloorHitFraction;

	// Prescribed lens ROI ladder: {125, 31.25, 7.8125, 3.90625, 1.953125} mm
	const roiScales = [0.125, 0.03125, 0.0078125, 0.00390625, 0.001953125];
	// Budgets are LAUNCHED lens-aperture rays (all replicates); floor hits are counted separately.
	const launchBudgets = fast ? [1000, 10_000, 100_000] : [500, 4000, 32_768, 150_000, 500_000];
	const ladder: LensRoiRung[] = [];

	const apertureRadius = spec.radiusM * 1.001;
	const apertureArea = Math.PI * apertureRadius * apertureRadius;
	// Same uniform-radiance sun-cone calibration as the Tier 2 reference (references.ts).
	const omegaFactor = spec.sunHalfAngleRad > 0 ? 2 / (1 + Math.cos(spec.sunHalfAngleRad)) : 1;
	const perRootPower = spec.sunIrradiance * apertureArea * omegaFactor;
	const launchY = spec.center[1] + spec.radiusM + 0.5;

	for (const hM of roiScales) {
		const nx = Math.max(2, Math.round(domainM / hM));
		const mesh = buildFastUniformGridMesh(nx, hM);
		const leaves = mesh.cells;
		const leafById = new Map(leaves.map((c) => [c.cellId, c]));
		const graph = productionNeumannGraph(mesh, PRODUCTION_SETTLED_ROOTS);
		const opNeumann = createNeumannOperator(graph, {
			steps: 4,
			relativeTolerance: 1e-12,
			absoluteTolerance: 1e-15,
		});

		// Zero-noise cell averages from Tier 2 reference
		const exactAvg = new Map<string, number>();
		const exactVec = graph.cells.map((gc) => {
			const c = leafById.get(gc.cellId)!;
			const avg = exactCellAverageSmooth(
				refField,
				c.bounds.uMin,
				c.bounds.uMax,
				c.bounds.vMin,
				c.bounds.vMax,
			);
			exactAvg.set(gc.cellId, avg);
			return avg;
		});
		const nZeroRes = opNeumann.apply(exactVec);
		const nZeroMap = new Map<string, number>();
		for (let i = 0; i < graph.cells.length; i++) nZeroMap.set(graph.cells[i]!.cellId, nZeroRes.values[i]!);

		const mZeroN = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: nZeroMap,
			refField,
			refPeakValue: refPeak,
			refFwhmM,
			refCentroid: [domainHalfM, domainHalfM],
			refTotalFlux,
			exactCellAverages: exactAvg,
		});
		const mZeroI = evaluateContinuousFieldMetrics({
			leaves,
			valuesByCellId: exactAvg,
			refField,
			refPeakValue: refPeak,
			refFwhmM,
			refCentroid: [domainHalfM, domainHalfM],
			refTotalFlux,
			exactCellAverages: exactAvg,
		});

		// Finite-sample sweep (R = 8 replicates per launch budget) on the key scales.
		const finiteHitCurve: LensRoiRung['finiteHitCurve'][number][] = [];
		const runHits = hM <= 0.03125;
		if (runHits) {
			const R = 8;
			const nCells = graph.cells.length;
			const cellIdxByGrid = new Map<string, number>();
			for (let i = 0; i < nCells; i++) {
				const c = leafById.get(graph.cells[i]!.cellId)!;
				const gx = Math.floor(c.centroidChart[0] / hM);
				const gy = Math.floor(c.centroidChart[1] / hM);
				cellIdxByGrid.set(`${gx}:${gy}`, i);
			}
			for (const totalLaunched of launchBudgets) {
				const launchesPerRep = Math.max(8, Math.round(totalLaunched / R));
				const launched = launchesPerRep * R;
				// Production schedule at the source's root count (launched rays).
				const finiteGraph = productionNeumannGraph(mesh, launched);
				const finiteOp = createNeumannOperator(finiteGraph, {
					steps: 4,
					relativeTolerance: 1e-12,
					absoluteTolerance: 1e-15,
				});
				const repRaw: number[][] = [];
				const repNeumann: number[][] = [];
				const repContL1s: number[] = [];
				let floorHits = 0;

				for (let r = 0; r < R; r++) {
					const rng = createIndependentRng(
						0x88c30001 + Math.round(hM * 1e6) * 31 + totalLaunched * 7 + r * 997,
					);
					const repVec = new Array<number>(nCells).fill(0);
					const cellArea = hM * hM;
					for (let s = 0; s < launchesPerRep; s++) {
						// Sample downward cone + lens disk
						const cosMax = Math.cos(spec.sunHalfAngleRad);
						const cosT = 1 - rng() * (1 - cosMax);
						const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
						const phi = 2 * Math.PI * rng();
						const dir: [number, number, number] = [sinT * Math.cos(phi), -cosT, sinT * Math.sin(phi)];
						const up: [number, number, number] = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
						const bxLen = Math.hypot(up[1] * dir[2] - up[2] * dir[1], up[2] * dir[0] - up[0] * dir[2], up[0] * dir[1] - up[1] * dir[0]);
						const bx: [number, number, number] = [
							(up[1] * dir[2] - up[2] * dir[1]) / bxLen,
							(up[2] * dir[0] - up[0] * dir[2]) / bxLen,
							(up[0] * dir[1] - up[1] * dir[0]) / bxLen,
						];
						const bz: [number, number, number] = [
							dir[1] * bx[2] - dir[2] * bx[1],
							dir[2] * bx[0] - dir[0] * bx[2],
							dir[0] * bx[1] - dir[1] * bx[0],
						];
						const rad = apertureRadius * Math.sqrt(rng());
						const ang = 2 * Math.PI * rng();
						const dx = rad * Math.cos(ang);
						const dz = rad * Math.sin(ang);
						const dist = launchY - spec.center[1];
						const origin: [number, number, number] = [
							spec.center[0] - dist * dir[0] + dx * bx[0] + dz * bz[0],
							spec.center[1] - dist * dir[1] + dx * bx[1] + dz * bz[1],
							spec.center[2] - dist * dir[2] + dx * bx[2] + dz * bz[2],
						];
						const hit = traceIndependentBallLensRay(spec, origin, dir);
						if (!hit.hit) continue;
						const gx = Math.floor((hit.x + domainHalfM) / hM);
						const gy = Math.floor((hit.z + domainHalfM) / hM);
						const idx = cellIdxByGrid.get(`${gx}:${gy}`);
						if (idx !== undefined) {
							floorHits++;
							repVec[idx] = repVec[idx]! + (perRootPower * hit.throughput) / (launchesPerRep * cellArea);
						}
					}
					const nRes = finiteOp.apply(repVec);
					if (!nRes.ok) throw new Error(`lens ROI Neumann failed: ${nRes.reason}`);
					repRaw.push(repVec);
					repNeumann.push([...nRes.values]);
					const nMap = new Map<string, number>();
					for (let i = 0; i < nCells; i++) nMap.set(graph.cells[i]!.cellId, nRes.values[i]!);
					repContL1s.push(
						evaluateContinuousFieldMetrics({
							leaves,
							valuesByCellId: nMap,
							refField,
							refPeakValue: refPeak,
							refCentroid: [domainHalfM, domainHalfM],
							refTotalFlux,
							exactCellAverages: exactAvg,
						}).continuousL1,
					);
				}

				const pooledOf = (fields: readonly number[][], ids: readonly number[]): number[] => {
					const out = new Array<number>(nCells).fill(0);
					for (const r of ids) {
						const f = fields[r]!;
						for (let i = 0; i < nCells; i++) out[i] = out[i]! + f[i]!;
					}
					for (let i = 0; i < nCells; i++) out[i] = out[i]! / ids.length;
					return out;
				};
				const argMax = (v: readonly number[]): number => {
					let best = 0;
					for (let i = 1; i < v.length; i++) if (v[i]! > v[best]!) best = i;
					return best;
				};
				// Pooled-field peak (never the replicate-max mean), jackknife over replicates.
				const neumannPooledPeakRelError = jackknifeStatistic(R, (ids) => {
					const pooled = pooledOf(repNeumann, ids);
					return pooled[argMax(pooled)]! / refPeak - 1;
				});
				const identityPooledPeakRelError = jackknifeStatistic(R, (ids) => {
					const pooled = pooledOf(repRaw, ids);
					return pooled[argMax(pooled)]! / refPeak - 1;
				});
				// Split-sample: select the location on one half, read the value on the other.
				const half = R / 2;
				const idsA = Array.from({ length: half }, (_, i) => i);
				const idsB = Array.from({ length: half }, (_, i) => i + half);
				const pA = pooledOf(repNeumann, idsA);
				const pB = pooledOf(repNeumann, idsB);
				const neumannSplitSamplePeakRelError =
					0.5 * (pB[argMax(pA)]! + pA[argMax(pB)]!) / refPeak - 1;
				const neumannReplicateMaxMeanRelErrorDiagnostic =
					mean(repNeumann.map((f) => f[argMax(f)]!)) / refPeak - 1;

				const pooledNeumann = pooledOf(repNeumann, Array.from({ length: R }, (_, i) => i));
				const pooledRaw = pooledOf(repRaw, Array.from({ length: R }, (_, i) => i));
				const pooledNeumannMap = new Map<string, number>();
				const rawPooledMap = new Map<string, number>();
				for (let i = 0; i < nCells; i++) {
					pooledNeumannMap.set(graph.cells[i]!.cellId, pooledNeumann[i]!);
					rawPooledMap.set(graph.cells[i]!.cellId, pooledRaw[i]!);
				}
				const pooledMetrics = evaluateContinuousFieldMetrics({
					leaves,
					valuesByCellId: pooledNeumannMap,
					refField,
					refPeakValue: refPeak,
					refCentroid: [domainHalfM, domainHalfM],
					refTotalFlux,
					exactCellAverages: exactAvg,
				});
				const fiveTermNeumann = computeFiveTermDecomposition({
					mesh,
					rawFiniteRootByCellId: rawPooledMap,
					convergedV1CellAvgByCellId: exactAvg,
					exactAnalyticCellAvgByCellId: exactAvg,
					refField,
					refPeakValue: refPeak,
					method: 'neumann-diffusion',
					bandwidthRoots: launched,
				});

				const neumannPeakGate = evaluateScalarGate({
					metric: `lens-peak-h${(hM * 1000).toFixed(2)}mm-launched${launched}`,
					prodMean: 1 + neumannPooledPeakRelError.estimate,
					prodSe: neumannPooledPeakRelError.se,
					prodDf: neumannPooledPeakRelError.df,
					refMean: 1.0,
					refSe: refPeakSe / refPeak,
					refDf: refGrid.replicates - 1,
					refSystematicBound: 0,
					tolerance: SPATIAL_GATES.peakRelMax,
					underResolved: isUnderResolved(hM, refImpliedSigmaM),
				});

				finiteHitCurve.push({
					launchedApertureRays: launched,
					floorHitsInRoi: floorHits,
					floorHitFraction: floorHits / launched,
					equivalentSceneApertureRoots: Math.round(launched / sceneApertureHitFraction),
					bandwidthRoots: launched,
					smoothingSigmaOverH: productionSmoothingSigmaOverH(launched),
					neumannPooledPeakRelError,
					neumannSplitSamplePeakRelError,
					neumannReplicateMaxMeanRelErrorDiagnostic,
					neumannPooledContL1: pooledMetrics.continuousL1,
					neumannReplicateContL1Mean: mean(repContL1s),
					neumannPeakGate,
					identityPooledPeakRelError,
					fiveTermNeumann,
				});
			}
		}

		ladder.push({
			hM,
			nx,
			underResolved: isUnderResolved(hM, refImpliedSigmaM),
			zeroNoiseBandwidthRoots: PRODUCTION_SETTLED_ROOTS,
			neumannZeroNoisePeakRelError: mZeroN.peakRelError,
			neumannZeroNoiseFwhmRelError: mZeroN.fwhmRelError ?? Number.NaN,
			neumannZeroNoiseContL1: mZeroN.continuousL1,
			identityZeroNoisePeakRelError: mZeroI.peakRelError,
			identityZeroNoiseContL1: mZeroI.continuousL1,
			finiteHitCurve,
		});
	}

	// B10 adaptive 2:1 leaf estimates for sigma = 2 cm at h_min = 3.91 mm and 1.95 mm on 4x4 m floor
	const b10AdaptiveLeafEstimates = [
		computeExact2To1AdaptiveLeafCount(4.0, 0.125, 0.00390625, 0.02, 2.5),
		computeExact2To1AdaptiveLeafCount(4.0, 0.125, 0.00390625, 0.02, 3.0),
		computeExact2To1AdaptiveLeafCount(4.0, 0.125, 0.001953125, 0.02, 2.5),
		computeExact2To1AdaptiveLeafCount(4.0, 0.25, 0.00390625, 0.02, 3.0),
	];

	return {
		spec,
		refFineH_mm: refGrid.hM * 1000,
		refPeak,
		refPeakSe,
		refPooledMaxPeak: refGrid.pooledPeakIrradiance,
		refFwhmM,
		refImpliedSigmaM,
		refTotalFlux,
		lensFloorHitFraction,
		sceneApertureHitFraction,
		expectedLensApertureRaysPer32kSceneUpdate,
		expectedFloorHitsPer32kSceneUpdate,
		ladder,
		b10AdaptiveLeafEstimates,
	};
}

// ─── 6. M = 200 Calibration, B16 Correlation, B17 Split & Progressive Settling

export type CalibrationReport = {
	readonly mUpdates: number;
	readonly budget: { readonly replicates: number; readonly rootsPerReplicate: number };
	readonly cellSizeM: number;
	/**
	 * Every per-update Neumann field (combined, replicate, successive-update L1, cell SE
	 * accumulation) uses the production operator at the update's total roots.
	 */
	readonly operatorBandwidthRoots: number;
	readonly operatorSmoothingSigmaOverH: number;
	/** max over updates of max |mean_r replicate Neumann - production Neumann|. */
	readonly replicateMeanVsProductionMaxAbsDiff: number;
	/** Parity verification: max abs diff between update 0 and full `produceCaustic()`. */
	readonly parityWithProduceCausticMaxAbsDiff: number;
	readonly neumannSelectedCount: number;
	readonly identityFallbackCount: number;
	readonly guardPatchL1Median: number;
	readonly guardPatchL1Max: number;
	/** Per-update 10% footprint flux gate: |diff| + t_7 * SE <= 10% of analytic flux. */
	readonly perUpdateFootprintFluxGatePassCount: number;
	readonly perUpdateFootprintFluxGatePassRate: number;
	readonly perUpdateFootprintFluxBoundMedianRel: number;
	/** Stratified B15 calibration against exact analytic truth. */
	readonly strata: {
		readonly footprintFluxStoreSe: CalibrationStratumSummary;
		readonly footprintFluxReplicateFunctional: CalibrationStratumSummary;
		readonly footprintFluxNaiveQuadrature: CalibrationStratumSummary;
		readonly litInteriorPatch: CalibrationStratumSummary;
		readonly litEdgePatch: CalibrationStratumSummary;
		readonly litInteriorCellNeumann: CalibrationStratumSummary;
		readonly litInteriorCellIdentity: CalibrationStratumSummary;
		readonly peakCellNeumann: CalibrationStratumSummary;
	};
	/** B16 spatial correlation quantification: true replicate SE / naive cell-quadrature SE. */
	readonly b16CorrelationFactor: {
		readonly footprintMeanTrueSe: number;
		readonly footprintMeanNaiveQuadratureSe: number;
		readonly footprintTrueToNaiveSeRatio: number;
		readonly litPatchMeanTrueSe: number;
		readonly litPatchMeanNaiveQuadratureSe: number;
		readonly litPatchTrueToNaiveSeRatio: number;
	};
	/** R_L1 ratio diagnostic (Packet B adjudication). */
	readonly l1VarianceDiagnostic: L1VarianceDiagnostic;
	/** B17 comparison: R = 16 x 2048 vs R = 8 x 4096 at matched 32,768 total roots. */
	readonly b17ReplicateSplitComparison: {
		readonly mUpdates: number;
		readonly r8x4096FluxCoverage95: number;
		readonly r8x4096FluxMedianHalfWidthRel: number;
		readonly r8x4096FluxSdToSeRatio: number;
		readonly r8x4096AndersonDarlingA2: number;
		readonly r16x2048FluxCoverage95: number;
		readonly r16x2048FluxMedianHalfWidthRel: number;
		readonly r16x2048FluxSdToSeRatio: number;
		readonly r16x2048AndersonDarlingA2: number;
		readonly halfWidthReductionRatio: number;
	};
	/**
	 * Risk of reading the nominal 95% flux gate at all 7 progressive milestones of one run
	 * (simulated at this study's measured 1x replicate SD and the 10% tolerance).
	 */
	readonly sequentialMilestoneRisk: SequentialMilestoneRisk;
	/** Progressive settling curve across cumulative updates (1x .. 64x). */
	readonly progressiveSettlingCurve: readonly {
		readonly updatesAccumulated: number;
		readonly cumulativeRoots: number;
		/** Production schedule root count for this milestone's Neumann field (= cumulative roots). */
		readonly bandwidthRoots: number;
		readonly smoothingSigmaOverH: number;
		readonly neumannContL1: number;
		readonly identityContL1: number;
		readonly samplingL1: number;
		readonly kernelL1: number;
		readonly projectionL1: number;
		readonly fluxRelError: number;
		readonly fluxHalfWidth95Rel: number;
		readonly passesFlux10PctGate: boolean;
		readonly passesL18PctGate: boolean;
	}[];
};

export async function runCalibrationStudy(options: {
	readonly mUpdates?: number;
	readonly b17Updates?: number;
	readonly rootsPerReplicate?: number;
	readonly onProgress?: (msg: string) => void;
} = {}): Promise<CalibrationReport> {
	const mUpdates = options.mUpdates ?? 200;
	const b17Updates = options.b17Updates ?? 48;
	const rootsPerReplicate = options.rootsPerReplicate ?? 4096;
	const log = options.onProgress ?? (() => {});
	const replicates = 8;
	const cellSizeM = 0.125;

	const { fixture, runner } = await prepareCabinetAtScale(cellSizeM);

	// Verify bit-identical parity between update 0 and full `produceCaustic()`.
	// The measurement runner implements the RGB calibration path, which is the
	// explicit labelled comparison control; production defaults to spectral-first.
	const epoch = fixture.epoch();
	const fullProd = await produceCaustic(
		fixture.world.scene,
		fixture.host,
		9001,
		epoch,
		{
			...fixture.causticJob({
				replicates,
				rootsPerReplicate,
				cellSizeM,
				// The runner aims every root alike.
				pathBudgets: false,
			}),
			spectral: 'rgb-control',
		},
		() => false,
	);
	if (fullProd.status !== 'published') throw new Error('Full produceCaustic parity check failed');
	// Note: designEpoch in produceCaustic is `g4-6a:${epochKey}:${sourcesKey.length}:${hashKey(sourcesKey)}`,
	// so we verify exact flux/mesh/field agreement on the same designEpoch or check statistical identity.
	// Let's compute the exact same hashKey as caustic-producer.ts for bit-identical parity check!
	let hash = 2166136261;
	for (let i = 0; i < fixture.sources.key.length; i++) {
		hash ^= fixture.sources.key.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	const prodDesignEpoch = `g4-6a:${epochKey(epoch)}:${fixture.sources.key.length}:${(hash >>> 0).toString(36)}`;
	const parityRun = runner.runUpdate(prodDesignEpoch, replicates, rootsPerReplicate);
	const parityField =
		parityRun.selectedMethod === 'neumann-diffusion'
			? parityRun.neumannByCellId
			: parityRun.identityByCellId;
	let maxParityDiff = 0;
	for (const cell of runner.topFloorLeaves) {
		const a = luma(fullProd.candidate.field.cells[cell.cellId]!.combinedValues);
		const b = parityField.get(cell.cellId) ?? 0;
		const d = Math.abs(a - b);
		if (d > maxParityDiff) maxParityDiff = d;
	}

	// Identify representative strata on the top floor:
	// 1. Interior lit cell (closest to center of [-0.5, 0.5]^2, exact avg == CABINET_ANALYTIC_IRRADIANCE)
	// 2. Interior lit D1 patch (fully inside [-0.5, 0.5]^2)
	// 3. Edge-straddling D1 patch (0 < exact flux < full patch flux)
	const leavesByPatch = new Map<string, ReceiverCell[]>();
	for (const c of runner.topFloorLeaves) {
		const pk = runner.leafPatchKeys[c.cellId]!;
		const list = leavesByPatch.get(pk) ?? [];
		list.push(c);
		leavesByPatch.set(pk, list);
	}
	let interiorPatchKey = '';
	let interiorPatchExactFlux = 0;
	let edgePatchKey = '';
	let edgePatchExactFlux = 0;
	for (const [pk, cells] of leavesByPatch) {
		let pf = 0;
		let pa = 0;
		for (const c of cells) {
			pf += c.coveredAreaM2 * (runner.exactFloorCellAvg.get(c.cellId) ?? 0);
			pa += c.coveredAreaM2;
		}
		const ratio = pf / (pa * CABINET_ANALYTIC_IRRADIANCE);
		if (ratio > 0.99 && !interiorPatchKey) {
			interiorPatchKey = pk;
			interiorPatchExactFlux = pf;
		}
		if (ratio > 0.1 && ratio < 0.9 && !edgePatchKey) {
			edgePatchKey = pk;
			edgePatchExactFlux = pf;
		}
	}
	// If all D1 patches align cleanly with [-0.5, 0.5] (since 0.5m divides 1.0m!), pick an interior patch
	// and an adjacent boundary-touching patch (which receives Neumann-smoothed leakage across the edge!)
	if (!edgePatchKey) {
		for (const [pk, cells] of leavesByPatch) {
			let pf = 0;
			for (const c of cells) pf += c.coveredAreaM2 * (runner.exactFloorCellAvg.get(c.cellId) ?? 0);
			if (pf === 0) {
				// Check if adjacent to a lit cell
				const hasLitNeighbor = cells.some((c) =>
					runner.mesh.faceLinks.some(
						(fl) =>
							(fl.cellA === c.cellId && (runner.exactFloorCellAvg.get(fl.cellB) ?? 0) > 0) ||
							(fl.cellB === c.cellId && (runner.exactFloorCellAvg.get(fl.cellA) ?? 0) > 0),
					),
				);
				if (hasLitNeighbor) {
					edgePatchKey = pk;
					edgePatchExactFlux = 0;
					break;
				}
			}
		}
	}
	const interiorPatchCells = leavesByPatch.get(interiorPatchKey)!;
	const edgePatchCells = leavesByPatch.get(edgePatchKey)!;
	// Pick the interior cell closest to the geometric center of the lit square
	const litCells = runner.topFloorLeaves.filter(
		(c) => (runner.exactFloorCellAvg.get(c.cellId) ?? 0) > 0.99 * CABINET_ANALYTIC_IRRADIANCE,
	);
	const f = runner.topFloorFrame;
	const refCU =
		-f.origin[0] * f.uAxis[0] - f.origin[1] * f.uAxis[1] - f.origin[2] * f.uAxis[2];
	const refCV =
		-f.origin[0] * f.vAxis[0] - f.origin[1] * f.vAxis[1] - f.origin[2] * f.vAxis[2];
	const interiorCell = litCells.reduce((best, c) =>
		Math.hypot(c.centroidChart[0] - refCU, c.centroidChart[1] - refCV) <
		Math.hypot(best.centroidChart[0] - refCU, best.centroidChart[1] - refCV)
			? c
			: best,
	);
	const updateRoots = replicates * rootsPerReplicate;
	let replicateParityMax = 0;

	// Run M independent updates!
	const storeFluxEsts: number[] = [];
	const storeFluxSes: number[] = [];
	const repFuncFluxEsts: number[] = [];
	const repFuncFluxSes: number[] = [];
	const naiveQuadFluxSes: number[] = [];
	const intPatchEsts: number[] = [];
	const intPatchTrueSes: number[] = [];
	const intPatchNaiveSes: number[] = [];
	const edgePatchEsts: number[] = [];
	const edgePatchTrueSes: number[] = [];
	const intCellNeuEsts: number[] = [];
	const intCellNeuSes: number[] = [];
	const intCellIdEsts: number[] = [];
	const intCellIdSes: number[] = [];
	const peakCellNeuEsts: number[] = [];
	const peakCellNeuSes: number[] = [];
	const guardPatchL1s: number[] = [];
	const fluxBoundsRel: number[] = [];

	let neumannSelectedCount = 0;
	let identityFallbackCount = 0;
	let perUpdateFluxPassCount = 0;
	const t7 = t975(replicates - 1);

	// For R_L1 diagnostic and progressive settling accumulation (first 64 updates)
	const successiveL1s: number[] = [];
	let prevField: Map<string, number> | null = null;
	const cellMeanAccum = new Float64Array(runner.topFloorLeaves.length);
	const cellSeAccum = new Float64Array(runner.topFloorLeaves.length);

	const progressiveMilestones = new Set([1, 2, 4, 8, 16, 32, 64]);
	const cumRawByCell = new Map<string, number>();
	const cumRepFluxes = new Array<number>(replicates).fill(0);
	const progressiveSettlingCurve: CalibrationReport['progressiveSettlingCurve'][number][] = [];

	const floorCellIds = new Set(runner.topFloorLeaves.map((c) => c.cellId));
	const floorOnlyMesh: ReceiverMesh = {
		...runner.mesh,
		neighbors: runner.mesh.neighbors,
		cells: runner.topFloorLeaves,
		faceLinks: runner.mesh.faceLinks.filter(
			(fl) => floorCellIds.has(fl.cellA) && floorCellIds.has(fl.cellB),
		),
	};
	const floorRefChart = (u: number, v: number) => {
		const x = f.origin[0] + u * f.uAxis[0] + v * f.vAxis[0];
		const z = f.origin[2] + u * f.uAxis[2] + v * f.vAxis[2];
		return analyticCabinetFloorField(0, 0)(x, z);
	};

	for (let m = 0; m < mUpdates; m++) {
		if (m > 0 && m % 25 === 0) log(`  calibration ${m}/${mUpdates}`);
		const run = runner.runUpdate(`ws6-cal-m${m}`, replicates, rootsPerReplicate);
		replicateParityMax = Math.max(replicateParityMax, run.replicateMeanVsProductionMaxAbsDiff);
		if (run.selectedMethod === 'neumann-diffusion') neumannSelectedCount++;
		else identityFallbackCount++;
		guardPatchL1s.push(run.patchDisagreementL1);

		// Footprint flux: store SE
		storeFluxEsts.push(run.storeFlux);
		storeFluxSes.push(run.storeSe);
		const boundRel =
			(Math.abs(run.storeFlux - CABINET_ANALYTIC_FLUX) + t7 * run.storeSe) / CABINET_ANALYTIC_FLUX;
		fluxBoundsRel.push(boundRel);
		if (boundRel <= SPATIAL_GATES.footprintFluxRelMax) perUpdateFluxPassCount++;

		// Per-replicate functionals (B16)
		const repFootFlux: number[] = [];
		const repIntPatch: number[] = [];
		const repEdgePatch: number[] = [];
		const repIntCellNeu: number[] = [];
		const repIntCellId: number[] = [];
		const repPeakNeu: number[] = [];

		for (let r = 0; r < replicates; r++) {
			const nf = run.replicateNeumannFields[r]!;
			const rf = run.replicateRawFields[r]!;
			let ff = 0;
			let pk = 0;
			for (const c of runner.topFloorLeaves) {
				const v = nf.get(c.cellId) ?? 0;
				ff += c.coveredAreaM2 * v;
				if (v > pk) pk = v;
			}
			repFootFlux.push(ff);
			repPeakNeu.push(pk);
			let ip = 0;
			for (const c of interiorPatchCells) ip += c.coveredAreaM2 * (nf.get(c.cellId) ?? 0);
			repIntPatch.push(ip);
			let ep = 0;
			for (const c of edgePatchCells) ep += c.coveredAreaM2 * (nf.get(c.cellId) ?? 0);
			repEdgePatch.push(ep);
			repIntCellNeu.push(nf.get(interiorCell.cellId) ?? 0);
			repIntCellId.push(rf.get(interiorCell.cellId) ?? 0);
		}

		const sFoot = summarizeReplicates(repFootFlux);
		repFuncFluxEsts.push(sFoot.mean);
		repFuncFluxSes.push(sFoot.se);

		const sIntPatch = summarizeReplicates(repIntPatch);
		intPatchEsts.push(sIntPatch.mean);
		intPatchTrueSes.push(sIntPatch.se);

		const sEdgePatch = summarizeReplicates(repEdgePatch);
		edgePatchEsts.push(sEdgePatch.mean);
		edgePatchTrueSes.push(sEdgePatch.se);

		const sIntCellN = summarizeReplicates(repIntCellNeu);
		intCellNeuEsts.push(sIntCellN.mean);
		intCellNeuSes.push(sIntCellN.se);

		const sIntCellI = summarizeReplicates(repIntCellId);
		intCellIdEsts.push(sIntCellI.mean);
		intCellIdSes.push(sIntCellI.se);

		const sPeakN = summarizeReplicates(repPeakNeu);
		peakCellNeuEsts.push(sPeakN.mean);
		peakCellNeuSes.push(sPeakN.se);

		// Naive cell-quadrature SE on footprint and interior patch (ignoring Neumann correlation!)
		let footQuadVar = 0;
		for (let ci = 0; ci < runner.topFloorLeaves.length; ci++) {
			const c = runner.topFloorLeaves[ci]!;
			const vals = run.replicateNeumannFields.map((nf) => nf.get(c.cellId) ?? 0);
			const cellSe = sampleSd(vals) / Math.sqrt(replicates);
			footQuadVar += (c.coveredAreaM2 * cellSe) ** 2;
			cellMeanAccum[ci] = cellMeanAccum[ci]! + mean(vals) / mUpdates;
			cellSeAccum[ci] = cellSeAccum[ci]! + cellSe / mUpdates;
		}
		naiveQuadFluxSes.push(Math.sqrt(footQuadVar));

		let intPatchQuadVar = 0;
		for (const c of interiorPatchCells) {
			const vals = run.replicateNeumannFields.map((nf) => nf.get(c.cellId) ?? 0);
			const cellSe = sampleSd(vals) / Math.sqrt(replicates);
			intPatchQuadVar += (c.coveredAreaM2 * cellSe) ** 2;
		}
		intPatchNaiveSes.push(Math.sqrt(intPatchQuadVar));

		// Successive-update cell L1
		if (prevField) {
			let diff = 0;
			let norm = 0;
			for (const c of runner.topFloorLeaves) {
				const cur = run.neumannByCellId.get(c.cellId) ?? 0;
				const prev = prevField.get(c.cellId) ?? 0;
				diff += c.coveredAreaM2 * Math.abs(cur - prev);
				norm += c.coveredAreaM2 * Math.abs(prev);
			}
			if (norm > 0) successiveL1s.push(diff / norm);
		}
		prevField = run.neumannByCellId;

		// Progressive settling accumulation (exact linear accumulation of raw densities)
		const countSoFar = m + 1;
		if (countSoFar <= 64) {
			for (const c of runner.topFloorLeaves) {
				cumRawByCell.set(c.cellId, (cumRawByCell.get(c.cellId) ?? 0) + (run.rawByCellId.get(c.cellId) ?? 0));
			}
			for (let r = 0; r < replicates; r++) cumRepFluxes[r] = cumRepFluxes[r]! + repFootFlux[r]!;
			if (progressiveMilestones.has(countSoFar)) {
				const avgRaw = new Map<string, number>();
				for (const c of runner.topFloorLeaves) {
					avgRaw.set(c.cellId, (cumRawByCell.get(c.cellId) ?? 0) / countSoFar);
				}
				const milestoneRoots = countSoFar * replicates * rootsPerReplicate;
				const decompN = computeFiveTermDecomposition({
					mesh: floorOnlyMesh,
					bandwidthRoots: milestoneRoots,
					rawFiniteRootByCellId: avgRaw,
					convergedV1CellAvgByCellId: runner.exactFloorCellAvg,
					exactAnalyticCellAvgByCellId: runner.exactFloorCellAvg,
					refField: floorRefChart,
					refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
					quadratureMode: 'midpoint',
					midpointSubdivisions: 12,
					method: 'neumann-diffusion',
				});
				const decompI = computeFiveTermDecomposition({
					mesh: floorOnlyMesh,
					bandwidthRoots: milestoneRoots,
					rawFiniteRootByCellId: avgRaw,
					convergedV1CellAvgByCellId: runner.exactFloorCellAvg,
					exactAnalyticCellAvgByCellId: runner.exactFloorCellAvg,
					refField: floorRefChart,
					refPeakValue: CABINET_ANALYTIC_IRRADIANCE,
					quadratureMode: 'midpoint',
					midpointSubdivisions: 12,
					method: 'identity',
				});
				const progRepSummary = summarizeReplicates(cumRepFluxes.map((s) => s / countSoFar));
				const fluxRelErr = (progRepSummary.mean - CABINET_ANALYTIC_FLUX) / CABINET_ANALYTIC_FLUX;
				const fluxHwRel = progRepSummary.halfWidth95 / CABINET_ANALYTIC_FLUX;
				progressiveSettlingCurve.push({
					updatesAccumulated: countSoFar,
					cumulativeRoots: milestoneRoots,
					bandwidthRoots: milestoneRoots,
					smoothingSigmaOverH: productionSmoothingSigmaOverH(milestoneRoots),
					neumannContL1: decompN.totalContinuousL1,
					identityContL1: decompI.totalContinuousL1,
					samplingL1: decompN.samplingL1,
					kernelL1: decompN.kernelL1,
					projectionL1: decompN.projectionL1,
					fluxRelError: fluxRelErr,
					fluxHalfWidth95Rel: fluxHwRel,
					passesFlux10PctGate: Math.abs(fluxRelErr) + fluxHwRel <= SPATIAL_GATES.footprintFluxRelMax,
					passesL18PctGate: decompN.totalContinuousL1 <= SPATIAL_GATES.shapeL1RelMax,
				});
			}
		}
	}

	const df = replicates - 1;
	const strata = {
		footprintFluxStoreSe: evaluateCalibrationStratum(
			'footprint-flux-store-se',
			storeFluxEsts,
			storeFluxSes,
			CABINET_ANALYTIC_FLUX,
			df,
		),
		footprintFluxReplicateFunctional: evaluateCalibrationStratum(
			'footprint-flux-replicate-functional',
			repFuncFluxEsts,
			repFuncFluxSes,
			CABINET_ANALYTIC_FLUX,
			df,
		),
		footprintFluxNaiveQuadrature: evaluateCalibrationStratum(
			'footprint-flux-naive-cell-quadrature',
			repFuncFluxEsts,
			naiveQuadFluxSes,
			CABINET_ANALYTIC_FLUX,
			df,
		),
		litInteriorPatch: evaluateCalibrationStratum(
			'lit-interior-patch',
			intPatchEsts,
			intPatchTrueSes,
			interiorPatchExactFlux,
			df,
		),
		litEdgePatch: evaluateCalibrationStratum(
			'lit-edge-patch',
			edgePatchEsts,
			edgePatchTrueSes,
			edgePatchExactFlux,
			df,
		),
		litInteriorCellNeumann: evaluateCalibrationStratum(
			'lit-interior-cell-neumann',
			intCellNeuEsts,
			intCellNeuSes,
			CABINET_ANALYTIC_IRRADIANCE,
			df,
		),
		litInteriorCellIdentity: evaluateCalibrationStratum(
			'lit-interior-cell-identity',
			intCellIdEsts,
			intCellIdSes,
			CABINET_ANALYTIC_IRRADIANCE,
			df,
		),
		peakCellNeumann: evaluateCalibrationStratum(
			'peak-cell-neumann',
			peakCellNeuEsts,
			peakCellNeuSes,
			CABINET_ANALYTIC_IRRADIANCE,
			df,
		),
	};

	const l1VarianceDiagnostic = computeL1VarianceDiagnostic(
		mean(successiveL1s),
		runner.topFloorLeaves.map((c) => c.coveredAreaM2),
		Array.from(cellMeanAccum),
		Array.from(cellSeAccum),
	);

	// B17: Matched-root comparison R = 16 x (rootsPerReplicate/2) vs R = 8 x rootsPerReplicate
	const r16Ests: number[] = [];
	const r16Ses: number[] = [];
	const r16HwsRel: number[] = [];
	const t15 = t975(15);
	const r16Roots = Math.max(256, Math.round(rootsPerReplicate / 2));
	for (let m = 0; m < b17Updates; m++) {
		const run = runner.runUpdate(`ws6-b17-r16-m${m}`, 16, r16Roots);
		r16Ests.push(run.storeFlux);
		r16Ses.push(run.storeSe);
		r16HwsRel.push((t15 * run.storeSe) / CABINET_ANALYTIC_FLUX);
	}
	const r16Cal = evaluateCalibrationStratum(
		'b17-r16x2048-flux',
		r16Ests,
		r16Ses,
		CABINET_ANALYTIC_FLUX,
		15,
	);
	const r8HwsRel = storeFluxSes.slice(0, b17Updates).map((s) => (t7 * s) / CABINET_ANALYTIC_FLUX);
	const r8MedianHw = median(r8HwsRel);
	const r16MedianHw = median(r16HwsRel);

	// Per-update replicate SD of the footprint flux, relative to the analytic flux.
	const perUpdateReplicateSdRel =
		Math.sqrt(mean(repFuncFluxSes.map((se) => se * se * replicates))) / CABINET_ANALYTIC_FLUX;
	const sequentialMilestoneRisk = simulateSequentialMilestoneRisk({
		replicates,
		milestones: [...progressiveMilestones].sort((a, b) => a - b),
		perUpdateReplicateSd: perUpdateReplicateSdRel,
		tolerance: SPATIAL_GATES.footprintFluxRelMax,
		trials: 200_000,
		seed: 0x5e9a0001,
	});

	return {
		mUpdates,
		budget: { replicates, rootsPerReplicate },
		cellSizeM,
		operatorBandwidthRoots: updateRoots,
		operatorSmoothingSigmaOverH: productionSmoothingSigmaOverH(updateRoots),
		replicateMeanVsProductionMaxAbsDiff: replicateParityMax,
		parityWithProduceCausticMaxAbsDiff: maxParityDiff,
		neumannSelectedCount,
		identityFallbackCount,
		guardPatchL1Median: median(guardPatchL1s),
		guardPatchL1Max: Math.max(...guardPatchL1s),
		perUpdateFootprintFluxGatePassCount: perUpdateFluxPassCount,
		perUpdateFootprintFluxGatePassRate: perUpdateFluxPassCount / mUpdates,
		perUpdateFootprintFluxBoundMedianRel: median(fluxBoundsRel),
		strata,
		b16CorrelationFactor: {
			footprintMeanTrueSe: mean(repFuncFluxSes),
			footprintMeanNaiveQuadratureSe: mean(naiveQuadFluxSes),
			footprintTrueToNaiveSeRatio: mean(repFuncFluxSes) / mean(naiveQuadFluxSes),
			litPatchMeanTrueSe: mean(intPatchTrueSes),
			litPatchMeanNaiveQuadratureSe: mean(intPatchNaiveSes),
			litPatchTrueToNaiveSeRatio: mean(intPatchTrueSes) / mean(intPatchNaiveSes),
		},
		l1VarianceDiagnostic,
		b17ReplicateSplitComparison: {
			mUpdates: b17Updates,
			r8x4096FluxCoverage95: strata.footprintFluxStoreSe.empiricalCoverage95,
			r8x4096FluxMedianHalfWidthRel: r8MedianHw,
			r8x4096FluxSdToSeRatio: strata.footprintFluxStoreSe.sdToRmsSeRatio,
			r8x4096AndersonDarlingA2: strata.footprintFluxStoreSe.andersonDarling.statisticA2,
			r16x2048FluxCoverage95: r16Cal.empiricalCoverage95,
			r16x2048FluxMedianHalfWidthRel: r16MedianHw,
			r16x2048FluxSdToSeRatio: r16Cal.sdToRmsSeRatio,
			r16x2048AndersonDarlingA2: r16Cal.andersonDarling.statisticA2,
			halfWidthReductionRatio: r16MedianHw / r8MedianHw,
		},
		sequentialMilestoneRisk,
		progressiveSettlingCurve,
	};
}

// ─── Full WS6-measure Orchestrator ──────────────────────────────────────────

export type Ws6MeasureFullReport = {
	readonly contract: typeof WS6_MEASURE_VERSION;
	readonly generatedAtIso: string;
	readonly baselineCommit: string;
	readonly mode: 'full' | 'fast';
	readonly referenceValidation: ReferenceValidationReport;
	readonly u2PhaseSweep: U2PhaseSweepReport;
	readonly sceneLadder: SceneLadderReport;
	readonly lensRoi: LensRoiReport;
	readonly calibration: CalibrationReport;
};

export async function runWs6MeasureSuite(options: {
	readonly fast?: boolean;
	readonly baselineCommit?: string;
	readonly onProgress?: (stage: string) => void;
} = {}): Promise<Ws6MeasureFullReport> {
	const fast = options.fast ?? false;
	const baselineCommit = options.baselineCommit ?? '0d4d4131233710d855c3378c96b05e7e2f9232ab';
	const log = options.onProgress ?? (() => {});

	log('1/5 referenceValidation');
	const referenceValidation = runReferenceValidation({ fast });
	log('2/5 u2PhaseSweep');
	const u2PhaseSweep = runU2PhaseSweep();
	log('3/5 sceneLadder');
	const sceneLadder = await runSceneLadder({ fast, onProgress: log });
	log('4/5 lensRoi');
	const lensRoi = runLensRoiLadder({ fast });
	log('5/5 calibration (M=' + (fast ? 8 : 200) + ')');
	const calibration = await runCalibrationStudy({
		mUpdates: fast ? 8 : 200,
		b17Updates: fast ? 4 : 32,
		rootsPerReplicate: fast ? 256 : 4096,
		onProgress: log,
	});
	log('done');

	void quantile;
	return {
		contract: WS6_MEASURE_VERSION,
		generatedAtIso: new Date().toISOString(),
		baselineCommit,
		mode: fast ? 'fast' : 'full',
		referenceValidation,
		u2PhaseSweep,
		sceneLadder,
		lensRoi,
		calibration,
	};
}
