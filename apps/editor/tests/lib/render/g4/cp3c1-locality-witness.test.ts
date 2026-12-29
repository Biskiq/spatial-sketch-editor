import { describe, expect, it } from 'vitest';
import { makeReceiverLeaf } from './receiver-test-helpers';
import {
	createReceiverMesh,
	refineReceiverMesh,
	type ReceiverMesh,
} from '$lib/render/g4/receiver-coverage';
import {
	buildResidentPageDirectory,
	diffPageDirectories,
	ResidentSourceAccumulator,
	chooseFrozenQuantum,
} from '$lib/render/g4/resident-pages';
import {
	dirtyObjectivesOf,
	incrementalDisplayFootprints,
	incrementalObjectiveIncidence,
	keptPlanningBytes,
	type KeptPlanningState,
} from '$lib/render/g4/kept-planning';
import { createDesignStore } from '$lib/render/g4/kept-design';
import {
	fixedWs6DisplayFootprintSteps,
	ws6RegionSummariesSteps,
	ws6RegionSummarySignature,
	ws6ValidationRegionsSteps,
} from '$lib/render/g4/ws6-adaptive-mesh';
import {
	createWs6NeumannOperatorFromMesh,
	keptTopologyBytes,
	type Ws6KeptTopologies,
	type Ws6OperatorAssemblyStats,
} from '$lib/render/g4/ws6-reconstruction';
import {
	createKeptGather,
	skyEvidenceWords,
	type SkyGather,
} from '$lib/render/gpu-photons/kept-gather';
import { GATHERED_PLANE } from '$lib/render/g4/solve-help';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { drainSteps } from '$lib/render/optics/cooperative';
import { fakeDevice } from '../gpu-view/fake-device';

function drainMesh<T>(steps: Generator<unknown, T, undefined>): T {
	for (;;) {
		const next = steps.next();
		if (next.done) return next.value;
	}
}

/** Build a real registered ReceiverMesh with disconnected 8×8 domains A, B, and optional B′. */
function buildRegisteredDomains(options: {
	readonly includeBPrime: boolean;
	readonly editA?: boolean;
	readonly joinAB?: boolean;
	readonly tag: string;
}): ReceiverMesh {
	const domains = options.includeBPrime ? (['A', 'B', 'C'] as const) : (['A', 'B'] as const);
	const cells = [];
	for (const d of domains) {
		const isJoined = Boolean(options.joinAB && (d === 'A' || d === 'B'));
		const uOffset = isJoined && d === 'B' ? 2 : 0;
		const chartId = isJoined ? 'AB' : d;
		const component = isJoined ? 'AB' : d;
		const barrierGroup = isJoined ? 'AB' : d;
		for (let i = 0; i < 8; i++) {
			for (let j = 0; j < 8; j++) {
				const leafId = `${d}${i}${j}`;
				const w = options.editA && leafId === 'A77' ? 0.2 : 0.25;
				cells.push({
					leaf: makeReceiverLeaf({
						leafId,
						chartId,
						component,
						bounds: {
							uMin: uOffset + i * 0.25,
							uMax: uOffset + i * 0.25 + w,
							vMin: j * 0.25,
							vMax: (j + 1) * 0.25,
						},
					}),
					barrierGroup,
				});
			}
		}
	}
	const built = createReceiverMesh({
		cells,
		partitionGeneration: `p:${options.tag}`,
		coverageRevision: `c:${options.tag}`,
		contactRevision: `k:${options.tag}`,
	});
	if (!built.ok) throw new Error(built.message);
	return built.mesh;
}

describe('CP3C.1 P0.2 directory & validation-region semantic dependencies', () => {
	function makeTwoCellMesh(split: boolean) {
		const built = createReceiverMesh({
			partitionGeneration: `gen:${split}`,
			coverageRevision: `cov:${split}`,
			contactRevision: `rev:${split}`,
			cells: [0, 1].map((i) => ({
				leaf: makeReceiverLeaf({
					leafId: `a${i}`,
					bounds: { uMin: i, uMax: i + 1, vMin: 0, vMax: 1 },
				}),
				barrierGroup: i === 1 && split ? 'wall' : 'common',
			})),
		});
		if (!built.ok) throw new Error(built.message);
		const mesh = built.mesh;
		const directory = buildResidentPageDirectory(mesh);
		const displayFootprints = incrementalDisplayFootprints(directory, 0.25, null).footprints;
		return { mesh, directory, displayFootprints, leafPatchKeys: { a0: 'p', a1: 'q' } };
	}

	it('propagates barrier-only split and join with exact fresh parity', () => {
		for (const [a, b, expectedComps] of [
			[makeTwoCellMesh(false), makeTwoCellMesh(true), [['a0'], ['a1']]],
			[makeTwoCellMesh(true), makeTwoCellMesh(false), [['a0', 'a1']]],
		] as const) {
			const diff = diffPageDirectories(a.directory, b.directory);
			expect(diff.dirtyPages.length).toBeGreaterThan(0);

			const fresh = drainMesh(ws6ValidationRegionsSteps(b));
			const before = drainMesh(ws6ValidationRegionsSteps(a));
			const reuse = drainMesh(
				ws6ValidationRegionsSteps({
					...b,
					previous: {
						directory: a.directory,
						regions: before,
						leafPatchKeys: a.leafPatchKeys,
						votesKey: '[]',
					},
				}),
			);
			const comps = (r: typeof fresh) =>
				r.regions.filter((x) => x.regionKind === 'chart-component').map((x) => x.leafIds);
			expect(reuse).not.toBe(before);
			expect(comps(fresh)).toEqual(expectedComps);
			expect(comps(reuse)).toEqual(comps(fresh));
			expect(reuse.ofLeaf(b.mesh.cells[1]!)).toEqual(fresh.ofLeaf(b.mesh.cells[1]!));
		}
	});

	it('resolves inherited base-cell patch ownership for refined children', () => {
		const base = makeTwoCellMesh(false);
		const refined = refineReceiverMesh(base.mesh, [{ cellId: 'a0' }]);
		if (!refined.ok) throw new Error(refined.message);
		const mesh = refined.mesh;
		const directory = buildResidentPageDirectory(mesh);
		const displayFootprints = incrementalDisplayFootprints(directory, 0.25, null).footprints;
		const beforeIn = { mesh, directory, displayFootprints, leafPatchKeys: { a0: 'P', a1: 'Q' } };
		const afterIn = { mesh, directory, displayFootprints, leafPatchKeys: { a0: 'R', a1: 'Q' } };

		const before = drainMesh(ws6ValidationRegionsSteps(beforeIn));
		const fresh = drainMesh(ws6ValidationRegionsSteps(afterIn));
		const reuse = drainMesh(
			ws6ValidationRegionsSteps({
				...afterIn,
				previous: {
					directory,
					regions: before,
					leafPatchKeys: beforeIn.leafPatchKeys,
					votesKey: '[]',
				},
			}),
		);
		const refinedChild = mesh.cells.find((c) => c.cellId === 'a0:q0')!;
		expect(reuse).not.toBe(before);
		expect(fresh.ofLeaf(refinedChild)).toContain('d1-patch:R');
		expect(reuse.ofLeaf(refinedChild)).toEqual(fresh.ofLeaf(refinedChild));
	});

	it('refuses reuse on forced 32-bit revision hash collision when canonical fields differ', () => {
		const a = makeTwoCellMesh(false);
		const b = makeTwoCellMesh(true);
		// Force identical 32-bit coverage hashes to simulate a hash collision.
		const collidedDir = {
			...b.directory,
			leafCoverageRevision: new Uint32Array(a.directory.leafCoverageRevision),
			pageCoverageRevision: new Uint32Array(a.directory.pageCoverageRevision),
		};
		const diff = diffPageDirectories(a.directory, collidedDir);
		expect(diff.dirtyLeaves.length).toBeGreaterThan(0);
		expect(diff.dirtyPages.length).toBeGreaterThan(0);
	});

	it('refuses reuse on forced 32-bit face-revision collision with equal face counts (canonical adjacency check)', () => {
		const cells = Array.from({ length: 16 }, (_, k) => {
			const x = k % 4;
			const y = Math.floor(k / 4);
			const id = 'abcdefghijklmnop'[k]!;
			return {
				leaf: makeReceiverLeaf({
					leafId: id,
					chartId: id,
					bounds: { uMin: x, uMax: x + 1, vMin: y, vMax: y + 1 },
				}),
			};
		});
		const make = (
			provedSeams: {
				readonly chartKeyA: string;
				readonly chartKeyB: string;
				readonly continuousSupport: true;
				readonly frameTransport: 'identity';
			}[],
		) => {
			const res = createReceiverMesh({
				partitionGeneration: 'adj',
				coverageRevision: 'adj',
				contactRevision: 'adj',
				cells,
				provedSeams,
			});
			if (!res.ok) throw new Error(res.message);
			return res.mesh;
		};
		const keys = make([]).cells.map((c) => c.chartKey);
		const scene = (horizontal: boolean) => {
			const seams: {
				readonly chartKeyA: string;
				readonly chartKeyB: string;
				readonly continuousSupport: true;
				readonly frameTransport: 'identity';
			}[] = [];
			for (let i = 0; i < 16; i++) {
				for (const j of [i + 1, i + 4]) {
					if (j >= 16 || (j === i + 1 && i % 4 === 3)) continue;
					if ([5, 6, 9, 10].includes(i) && [5, 6, 9, 10].includes(j) && (j === i + 1) !== horizontal)
						continue;
					seams.push({
						chartKeyA: keys[i]!,
						chartKeyB: keys[j]!,
						continuousSupport: true,
						frameTransport: 'identity',
					});
				}
			}
			return buildResidentPageDirectory(make(seams));
		};
		const a = scene(true);
		const b = scene(false);
		expect(a.leafFaceCount).toEqual(b.leafFaceCount);
		const forced = {
			...b,
			leafFaceRevision: a.leafFaceRevision,
			leafCoverageRevision: a.leafCoverageRevision,
			pageCoverageRevision: a.pageCoverageRevision,
		};
		expect(Array.from(diffPageDirectories(a, b).dirtyLeaves)).toEqual([5, 6, 9, 10]);
		expect(Array.from(diffPageDirectories(a, forced).dirtyLeaves)).toEqual([5, 6, 9, 10]);
	});
});

describe('CP3C.1 P1.3 & P1.4 production A+B vs A+B+B′ locality and Neumann reconstruction', () => {
	it('keeps expensive planning, incidence, and Neumann operator counts unchanged when B′ doubles across cold -> move -> Undo -> repeat', () => {
		const runProductionJourney = (includeBPrime: boolean) => {
			const meshCold = buildRegisteredDomains({ includeBPrime, editA: false, tag: `cold:${includeBPrime}` });
			const meshMove = buildRegisteredDomains({ includeBPrime, editA: true, tag: `move:${includeBPrime}` });
			const meshUndo = buildRegisteredDomains({ includeBPrime, editA: false, tag: `undo:${includeBPrime}` });
			const meshRepeat = buildRegisteredDomains({ includeBPrime, editA: true, tag: `repeat:${includeBPrime}` });

			const capacity = createOpticalCapacity({ gpu: 0, cpu: 16 * 1024 * 1024 });
			const designs = createDesignStore(capacity);
			const keptTops: Ws6KeptTopologies = { open: null, closed: null };
			const edgeM = 0.5;

			const step = (mesh: ReceiverMesh) => {
				const dir = buildResidentPageDirectory(mesh);
				const prev = designs.planning();
				const fp = incrementalDisplayFootprints(dir, edgeM, prev);
				const regions = drainMesh(
					ws6ValidationRegionsSteps({
						mesh,
						displayFootprints: fp.footprints,
						directory: dir,
						previous: prev?.validationRegions
							? {
									directory: prev.directory,
									votesKey: '[]',
									regions: prev.validationRegions,
								}
							: null,
					}),
				);
				const inc = incrementalObjectiveIncidence(regions, dir, prev);
				const prevTop = keptTops.open?.topology ?? null;
				let assembly: Ws6OperatorAssemblyStats = {
					rebuiltComponents: 0,
					reusedComponents: 0,
					conductanceEvaluations: 0,
					diagonalRowsAssembled: 0,
				};
				const opRes = createWs6NeumannOperatorFromMesh({
					mesh,
					kept: keptTops,
					minimumCumulativeRoots: 8192,
					onAssembly: (stats) => {
						assembly = stats;
					},
				});
				if (!opRes.ok) throw new Error(opRes.message);
				const freshOpRes = createWs6NeumannOperatorFromMesh({
					mesh,
					minimumCumulativeRoots: 8192,
				});
				if (!freshOpRes.ok) throw new Error(freshOpRes.message);
				// Exact operator parity against genuinely cold fresh build:
				expect(opRes.operator.operatorKey).toBe(freshOpRes.operator.operatorKey);
				expect(opRes.operator.bandwidthKey).toBe(freshOpRes.operator.bandwidthKey);
				const probeVec = Float64Array.from({ length: dir.leafCount }, (_, i) => (i % 7) + 1);
				expect(opRes.operator.apply(Array.from(probeVec)).values).toEqual(
					freshOpRes.operator.apply(Array.from(probeVec)).values,
				);
				// Exact footprint parity against fresh:
				const freshFp = drainSteps(fixedWs6DisplayFootprintSteps(mesh, edgeM));
				expect(fp.footprints.map((f) => f.footprintId).sort()).toEqual(
					freshFp.map((f) => f.footprintId).sort(),
				);

				const curTop = keptTops.open!.topology;
				const rebuiltPairs = prevTop
					? curTop.components.map((c, i) => (prevTop.components[i] === c ? 0 : c.pairs.length))
					: curTop.components.map((c) => c.pairs.length);

				designs.keepPlanning({
					directory: dir,
					edgeM,
					footprintsByChart: fp.footprintsByChart,
					chartRevision: fp.chartRevision,
					leafToRegions: inc.leafToRegions,
					regionToLeaves: inc.regionToLeaves,
					validationRegions: regions,
					votesKey: '[]',
					topologies: { open: keptTops.open, closed: keptTops.closed },
					sealedKey: null,
					sealedPlan: null,
					bytes: 0,
				});
				return {
					totalLeaves: dir.leafCount,
					rebuiltCharts: fp.rebuiltCharts,
					reusedCharts: fp.reusedCharts,
					visitedLeaves: fp.visitedLeaves,
					rebuiltPairs,
					rebuiltPairSum: rebuiltPairs.reduce((a, b) => a + b, 0),
					dirtyObjectives: inc.dirtyObjectives.size,
					assembly,
				};
			};

			const cold = step(meshCold);
			const move = step(meshMove);
			const undo = step(meshUndo);
			const repeat = step(meshRepeat);
			expect(capacity.stats().used.cpu).toBeGreaterThan(0);
			designs.release();
			expect(capacity.stats().used.cpu).toBe(0);
			return { cold, move, undo, repeat };
		};

		const ab = runProductionJourney(false);
		const abb = runProductionJourney(true);

		expect(abb.cold.totalLeaves).toBeGreaterThan(ab.cold.totalLeaves);
		// Move: only component A's 112 pairs, 112 conductances, 64 diagonal rows, and 1 chart (64 leaves) are rebuilt; B and B′ stay 0!
		expect(ab.move.rebuiltPairs).toEqual([112, 0]);
		expect(abb.move.rebuiltPairs).toEqual([112, 0, 0]);
		expect(abb.move.rebuiltPairSum).toBe(ab.move.rebuiltPairSum);
		expect(ab.move.assembly).toEqual({
			rebuiltComponents: 1,
			reusedComponents: 1,
			conductanceEvaluations: 112,
			diagonalRowsAssembled: 64,
		});
		expect(abb.move.assembly).toEqual({
			rebuiltComponents: 1,
			reusedComponents: 2,
			conductanceEvaluations: 112,
			diagonalRowsAssembled: 64,
		});
		expect(ab.move.rebuiltCharts).toBe(1);
		expect(abb.move.rebuiltCharts).toBe(1);
		expect(ab.move.visitedLeaves).toBe(64);
		expect(abb.move.visitedLeaves).toBe(64);
		expect(ab.move.reusedCharts).toBe(1);
		expect(abb.move.reusedCharts).toBe(2);
		// Sequential Undo (from move back to cold): again only A's 112 conductances and 64 diagonal rows!
		expect(ab.undo.rebuiltPairs).toEqual([112, 0]);
		expect(abb.undo.rebuiltPairs).toEqual([112, 0, 0]);
		expect(ab.undo.assembly).toEqual({
			rebuiltComponents: 1,
			reusedComponents: 1,
			conductanceEvaluations: 112,
			diagonalRowsAssembled: 64,
		});
		expect(abb.undo.assembly).toEqual({
			rebuiltComponents: 1,
			reusedComponents: 2,
			conductanceEvaluations: 112,
			diagonalRowsAssembled: 64,
		});
		expect(ab.undo.visitedLeaves).toBe(64);
		expect(abb.undo.visitedLeaves).toBe(64);
		// Repeat matches move identically:
		expect(ab.repeat.rebuiltPairs).toEqual([112, 0]);
		expect(abb.repeat.rebuiltPairs).toEqual([112, 0, 0]);
		expect(ab.repeat.assembly).toEqual(ab.move.assembly);
		expect(abb.repeat.assembly).toEqual(abb.move.assembly);
	});

	it('invalidates Neumann operator on changed shared-edge length with equal area, centroid, and bounds (both directions)', () => {
		const rect = (x: number, y: number, u: number, v: number) =>
			[
				[x, y],
				[u, y],
				[u, v],
				[x, v],
			] as const;
		const buildFaceMesh = (variant: 0 | 1) => {
			const res = createReceiverMesh({
				partitionGeneration: `face:${variant}`,
				coverageRevision: `cov:${variant}`,
				contactRevision: `con:${variant}`,
				cells: [
					{
						leaf: makeReceiverLeaf({ leafId: 'a', coveredAreaM2: 0.5 }),
						polygon:
							variant === 0
								? rect(0, 0.25, 1, 0.75)
								: [
										[0, 0.375],
										[0.5, 0.125],
										[1, 0.375],
										[1, 0.625],
										[0.5, 0.875],
										[0, 0.625],
									],
					},
					{
						leaf: makeReceiverLeaf({
							leafId: 'b',
							bounds: { uMin: 1, uMax: 2, vMin: 0, vMax: 1 },
						}),
					},
				],
			});
			if (!res.ok) throw new Error(res.message);
			return res.mesh;
		};
		for (const dir of [1, 0] as const) {
			const kept: Ws6KeptTopologies = { open: null, closed: null };
			const a = buildFaceMesh((1 - dir) as 0 | 1);
			const b = buildFaceMesh(dir);
			const before = createWs6NeumannOperatorFromMesh({ mesh: a, kept, minimumCumulativeRoots: 8192 });
			const now = createWs6NeumannOperatorFromMesh({ mesh: b, kept, minimumCumulativeRoots: 8192 });
			const fresh = createWs6NeumannOperatorFromMesh({ mesh: b, minimumCumulativeRoots: 8192 });
			if (!before.ok || !now.ok || !fresh.ok) throw new Error('face operator failed');
			expect(diffPageDirectories(buildResidentPageDirectory(a), buildResidentPageDirectory(b)).dirtyLeaves.length).toBe(2);
			expect(now.operator.operatorKey).toBe(fresh.operator.operatorKey);
			expect(now.operator.operatorKey).not.toBe(before.operator.operatorKey);
			expect(now.operator.apply([1, 0]).values).toEqual(fresh.operator.apply([1, 0]).values);
		}
	});

	it('invalidates Neumann operator on internal seam addition and removal without changing component membership', () => {
		const buildSeamMesh = (variant: 0 | 1) => {
			const cells = ['a', 'b', 'c', 'd'].map((id, k) => {
				const x = k % 2;
				const y = Math.floor(k / 2);
				return {
					leaf: makeReceiverLeaf({
						leafId: id,
						chartId: id,
						bounds: { uMin: x, uMax: x + 1, vMin: y, vMax: y + 1 },
					}),
				};
			});
			const pre = createReceiverMesh({
				partitionGeneration: 'pre',
				coverageRevision: 'pre',
				contactRevision: 'pre',
				cells,
			});
			if (!pre.ok) throw new Error(pre.message);
			const keys = Object.fromEntries(pre.mesh.cells.map((c) => [c.cellId, c.chartKey]));
			const seamPairs = [
				['a', 'b'],
				['a', 'c'],
				['b', 'd'],
				['c', 'd'],
			] as const;
			const provedSeams = seamPairs.slice(0, 3 + variant).map(([a, b]) => ({
				chartKeyA: keys[a]!,
				chartKeyB: keys[b]!,
				continuousSupport: true as const,
				frameTransport: 'identity' as const,
			}));
			const res = createReceiverMesh({
				partitionGeneration: `seam:${variant}`,
				coverageRevision: `cov:${variant}`,
				contactRevision: `con:${variant}`,
				cells,
				provedSeams,
			});
			if (!res.ok) throw new Error(res.message);
			return res.mesh;
		};
		for (const dir of [1, 0] as const) {
			const kept: Ws6KeptTopologies = { open: null, closed: null };
			const a = buildSeamMesh((1 - dir) as 0 | 1);
			const b = buildSeamMesh(dir);
			expect(a.components.length).toBe(1);
			expect(b.components.length).toBe(1);
			const before = createWs6NeumannOperatorFromMesh({ mesh: a, kept, minimumCumulativeRoots: 8192 });
			const now = createWs6NeumannOperatorFromMesh({ mesh: b, kept, minimumCumulativeRoots: 8192 });
			const fresh = createWs6NeumannOperatorFromMesh({ mesh: b, minimumCumulativeRoots: 8192 });
			if (!before.ok || !now.ok || !fresh.ok) throw new Error('seam operator failed');
			expect(diffPageDirectories(buildResidentPageDirectory(a), buildResidentPageDirectory(b)).dirtyLeaves.length).toBe(2);
			expect(now.operator.operatorKey).toBe(fresh.operator.operatorKey);
			expect(now.operator.operatorKey).not.toBe(before.operator.operatorKey);
			expect(now.operator.apply([0, 0, 1, 0]).values).toEqual(fresh.operator.apply([0, 0, 1, 0]).values);
		}
	});

	it('drives ws6RegionSummariesSteps reuse from incrementalObjectiveIncidence dirtyObjectives with exact fresh parity', () => {
		const meshCold = buildRegisteredDomains({ includeBPrime: true, editA: false, tag: 'sum-cold' });
		const meshMove = buildRegisteredDomains({ includeBPrime: true, editA: true, tag: 'sum-move' });
		const dirCold = buildResidentPageDirectory(meshCold);
		const dirMove = buildResidentPageDirectory(meshMove);
		const fpCold = incrementalDisplayFootprints(dirCold, 0.5, null);
		const fpMove = incrementalDisplayFootprints(dirMove, 0.5, {
			directory: dirCold,
			edgeM: 0.5,
			footprintsByChart: fpCold.footprintsByChart,
			chartRevision: fpCold.chartRevision,
			leafToRegions: new Map(),
			regionToLeaves: new Map(),
			sealedKey: null,
			sealedPlan: null,
			bytes: 0,
		});
		const regCold = drainMesh(
			ws6ValidationRegionsSteps({ mesh: meshCold, displayFootprints: fpCold.footprints, directory: dirCold }),
		);
		const incCold = incrementalObjectiveIncidence(regCold, dirCold, null);
		const emptySpread = { channelCount: 3, spread: [{ sourceId: 'sun', roots: 2048, regions: new Map(), leaves: new Map() }] };
		const sumCold = drainMesh(ws6RegionSummariesSteps(regCold, emptySpread));
		if (!sumCold.ok) throw new Error('cold summaries failed');

		const prevState: KeptPlanningState = {
			directory: dirCold,
			edgeM: 0.5,
			footprintsByChart: fpCold.footprintsByChart,
			chartRevision: fpCold.chartRevision,
			leafToRegions: incCold.leafToRegions,
			regionToLeaves: incCold.regionToLeaves,
			validationRegions: regCold,
			regionSummariesById: new Map(sumCold.regions.map((r) => [r.regionId, r] as const)),
			regionSummarySignature: ws6RegionSummarySignature(emptySpread.channelCount, emptySpread.spread),
			sealedKey: null,
			sealedPlan: null,
			bytes: 0,
		};
		const regMove = drainMesh(
			ws6ValidationRegionsSteps({
				mesh: meshMove,
				displayFootprints: fpMove.footprints,
				directory: dirMove,
				previous: { directory: dirCold, votesKey: '[]', regions: regCold },
			}),
		);
		const incMove = incrementalObjectiveIncidence(regMove, dirMove, prevState);
		let summaryStats = { reusedRegions: 0, rebuiltRegions: 0 };
		const sumMove = drainMesh(
			ws6RegionSummariesSteps(
				regMove,
				emptySpread,
				{
					summariesByRegionId: prevState.regionSummariesById!,
					dirtyObjectives: incMove.dirtyObjectives,
					signature: prevState.regionSummarySignature!,
				},
				(stats) => {
					summaryStats = stats;
				},
			),
		);
		const freshMove = drainMesh(ws6RegionSummariesSteps(regMove, emptySpread));
		if (!sumMove.ok || !freshMove.ok) throw new Error('move summaries failed');
		expect(summaryStats.reusedRegions).toBeGreaterThan(0);
		expect(summaryStats.rebuiltRegions).toBeGreaterThan(0);
		expect(summaryStats.rebuiltRegions).toBeLessThan(regMove.regions.length);
		expect(sumMove.regions).toEqual(freshMove.regions);
	});

	it('prevents stale region summaries across interrupted intermediate planning publication and retry', () => {
		const designs = createDesignStore(createOpticalCapacity({ gpu: 0, cpu: 10e6 }));
		const darkSpread = {
			channelCount: 3,
			spread: [{ sourceId: 'sun', roots: 2048, regions: new Map(), leaves: new Map() }],
		};
		const step = (split: boolean, interrupted: boolean) => {
			const built = createReceiverMesh({
				partitionGeneration: `cancel:${split}`,
				coverageRevision: `cov:${split}`,
				contactRevision: `con:${split}`,
				cells: [0, 1].map((i) => ({
					leaf: makeReceiverLeaf({
						leafId: `a${i}`,
						bounds: { uMin: i, uMax: i + 1, vMin: 0, vMax: 1 },
					}),
					barrierGroup: split && i === 1 ? 'wall' : 'common',
				})),
			});
			if (!built.ok) throw new Error(built.message);
			const mesh = built.mesh;
			const directory = buildResidentPageDirectory(mesh);
			const prev = designs.planning();
			const fp = incrementalDisplayFootprints(directory, 0.25, prev);
			const regions = drainMesh(
				ws6ValidationRegionsSteps({
					mesh,
					directory,
					displayFootprints: fp.footprints,
					previous: prev?.validationRegions
						? { directory: prev.directory, regions: prev.validationRegions, votesKey: '[]' }
						: null,
				}),
			);
			const inc = incrementalObjectiveIncidence(regions, directory, prev);
			designs.keepPlanning({
				directory,
				edgeM: 0.25,
				footprintsByChart: fp.footprintsByChart,
				chartRevision: fp.chartRevision,
				leafToRegions: inc.leafToRegions,
				regionToLeaves: inc.regionToLeaves,
				validationRegions: regions,
				votesKey: '[]',
				regionSummariesById: null,
				regionSummarySignature: null,
				topologies: null,
				sealedKey: null,
				sealedPlan: null,
				bytes: 0,
			});
			if (interrupted) return;
			const summary = drainMesh(
				ws6RegionSummariesSteps(
					regions,
					darkSpread,
					prev?.regionSummariesById && prev.regionSummarySignature
						? {
								summariesByRegionId: prev.regionSummariesById,
								dirtyObjectives: inc.dirtyObjectives,
								signature: prev.regionSummarySignature,
							}
						: null,
				),
			);
			const fresh = drainMesh(ws6RegionSummariesSteps(regions, darkSpread));
			if (!summary.ok || !fresh.ok) throw new Error('summary failed');
			const comp = (s: typeof fresh) =>
				s.regions.filter((r) => r.regionKind === 'chart-component').map((r) => r.leafIds);
			expect(comp(summary)).toEqual(comp(fresh));
			expect(summary.regions).toEqual(fresh.regions);
			designs.keepPlanning({
				...designs.planning()!,
				regionSummariesById: new Map(summary.regions.map((r) => [r.regionId, r] as const)),
				regionSummarySignature: ws6RegionSummarySignature(
					darkSpread.channelCount,
					darkSpread.spread,
				),
			});
		};
		step(false, false);
		step(true, true);
		step(true, false);
		step(true, false);
		designs.release();
	});

	it('propagates across both A and B on a real connecting-component negative control while keeping B′ untouched', () => {
		const meshBefore = buildRegisteredDomains({ includeBPrime: true, joinAB: false, tag: 'sep' });
		const meshJoined = buildRegisteredDomains({ includeBPrime: true, joinAB: true, tag: 'join' });
		const keptTops: Ws6KeptTopologies = { open: null, closed: null };

		const opBefore = createWs6NeumannOperatorFromMesh({
			mesh: meshBefore,
			kept: keptTops,
			minimumCumulativeRoots: 8192,
		});
		if (!opBefore.ok) throw new Error(opBefore.message);
		const topBefore = keptTops.open!.topology;
		expect(topBefore.components.length).toBe(3);

		const opJoined = createWs6NeumannOperatorFromMesh({
			mesh: meshJoined,
			kept: keptTops,
			minimumCumulativeRoots: 8192,
		});
		if (!opJoined.ok) throw new Error(opJoined.message);
		const freshJoined = createWs6NeumannOperatorFromMesh({
			mesh: meshJoined,
			minimumCumulativeRoots: 8192,
		});
		if (!freshJoined.ok) throw new Error(freshJoined.message);
		const topJoined = keptTops.open!.topology;
		// A and B merged into 1 connected component (128 cells), while C (B′) stayed separate and reused!
		expect(topJoined.components.length).toBe(2);
		expect(topJoined.components[0]!.globalIndices.length).toBe(128);
		expect(topJoined.components[1]!.globalIndices.length).toBe(64);
		expect(opJoined.operator.operatorKey).toBe(freshJoined.operator.operatorKey);
	});
});

describe('CP3C.1 P1.5 bounded provenance history & OpticalCapacity planning accounting', () => {
	it('bounds kept-gather provenance across 15,000 retained generations with constant hostBytes and O(1) lookup', async () => {
		const CELLS = 1;
		const EVIDENCE = 4 * skyEvidenceWords(CELLS, 1);
		const PLANES = 8 * GATHERED_PLANE.sky * CELLS;
		const world = (): SkyGather => ({
			cells: {
				count: CELLS,
				names: Uint32Array.of(7),
				starts: Uint32Array.of(0, 1),
				corners: new Float64Array(9),
				areas: Float64Array.of(1),
				frames: new Float64Array(4),
				material: Int32Array.of(0),
				materials: ['a'],
			},
			looks: ['matte'],
			objects: new Map([['floor', { is: 'floor', min: [0, 0, 0], max: [1, 1, 1] }]]),
			sheets: 'sheets',
			sheetCount: 1,
			grid: { min: [0, 0, 0], max: [2, 2, 2], scale: [4, 4, 4], cells: [8, 8, 8] },
			places: [{ source: 0, name: 'sky', planes: 0, evidence: 0, quantum: 1, hasShown: false }],
		});

		const { device } = fakeDevice();
		const capacity = createOpticalCapacity({ gpu: 1e7, cpu: 1e7 });
		const kept = createKeptGather({
			capacity,
			read: async (_d, _from, _at, bytes) => new Uint32Array(bytes / 4).fill(1),
		});
		const buffer = (size: number) => device.createBuffer({ size, usage: 0 });
		const firstToken = {};
		let provenance = new Map([[0, (cell: number) => ({ token: firstToken, slot: cell })]]);
		let baselineBytes = 0;

		for (let i = 0; i <= 15_000; i++) {
			if (i > 0) {
				const repair = drainSteps(kept.repairSteps(device, world()))!;
				repair.done();
				provenance = repair.provenanceFor(Uint32Array.of(1), {}) as typeof provenance;
			}
			const offer = kept.offer(
				device,
				{ ...world(), provenanceBySource: provenance },
				{
					planes: buffer(PLANES),
					evidence: buffer(EVIDENCE),
					takeEvidence: () => capacity.reserve('session', { gpu: EVIDENCE, cpu: 0 }, 'job-scratch'),
				},
			)!;
			expect(await offer.settle(true)).toBe(true);
			if (i === 0) baselineBytes = kept.status().hostBytes;
		}
		expect(kept.status().hostBytes).toBe(baselineBytes);
		expect(baselineBytes).toBeGreaterThan(372);
		expect(provenance.get(0)!(0)!.token).toBe(firstToken);
		expect(provenance.get(0)!(0)!.slot).toBe(0);
		kept.release();
		expect(kept.status().hostBytes).toBe(0);
	});

	it('charges planning, incidence, and topologies to OpticalCapacity and evicts cleanly under pressure', () => {
		const mesh = buildRegisteredDomains({ includeBPrime: false, editA: false, tag: 'cap' });
		const dir = buildResidentPageDirectory(mesh);
		const fp = incrementalDisplayFootprints(dir, 0.5, null);
		const regions = drainMesh(ws6ValidationRegionsSteps({ mesh, displayFootprints: fp.footprints, directory: dir }));
		const inc = incrementalObjectiveIncidence(regions, dir, null);
		const keptTops: Ws6KeptTopologies = { open: null, closed: null };
		const op = createWs6NeumannOperatorFromMesh({ mesh, kept: keptTops, minimumCumulativeRoots: 8192 });
		if (!op.ok) throw new Error(op.message);

		const state: KeptPlanningState = {
			directory: dir,
			edgeM: 0.5,
			footprintsByChart: fp.footprintsByChart,
			chartRevision: fp.chartRevision,
			leafToRegions: inc.leafToRegions,
			regionToLeaves: inc.regionToLeaves,
			validationRegions: regions,
			votesKey: '[]',
			topologies: keptTops,
			sealedKey: 'sealed:cap',
			sealedPlan: null,
			bytes: 0,
		};
		const expectedBytes = keptPlanningBytes(state);
		expect(expectedBytes).toBeGreaterThan(keptTopologyBytes(keptTops));

		const capacity = createOpticalCapacity({ gpu: 0, cpu: Math.ceil(expectedBytes * 1.4) });
		const designs = createDesignStore(capacity);
		designs.keepPlanning(state);
		expect(designs.planning()).not.toBeNull();
		expect(capacity.stats().used.cpu).toBe(expectedBytes);

		// Reserve pressure triggers cache eviction of planning state:
		const pressure = capacity.reserve(
			'pressure-test',
			{ gpu: 0, cpu: Math.ceil(expectedBytes * 0.8) },
			'job-scratch',
		);
		expect(pressure).not.toBeNull();
		expect(designs.planning()).toBeNull();
		pressure!.release();
		expect(capacity.stats().used.cpu).toBe(0);
		designs.release();
	});

	it('preserves exact signed replacement (sum - old + new) and joint R8 SE across edits', () => {
		const mesh = buildRegisteredDomains({ includeBPrime: false, editA: false, tag: 'acc' });
		const dir = buildResidentPageDirectory(mesh);
		const q = chooseFrozenQuantum(100);
		const acc = new ResidentSourceAccumulator(dir.leafCount, 8, 3, [q, q, q]);
		const fresh = new ResidentSourceAccumulator(dir.leafCount, 8, 3, [q, q, q]);
		for (let r = 0; r < 8; r++) {
			acc.rootCounts[r] = 4096;
			fresh.rootCounts[r] = 4096;
			acc.addDeposit(r, 70, 0, 1.25 + r * 0.01, 0.37, 1);
			fresh.addDeposit(r, 70, 0, 1.25 + r * 0.01, 0.37, 1);
			acc.addDeposit(r, 5, 0, 0.75 + r * 0.02, 0.41, 1);
			acc.addDeposit(r, 5, 0, 0.75 + r * 0.02, 0.41, -1);
			acc.addDeposit(r, 5, 0, 0.35 + r * 0.01, 0.63, 1);
			fresh.addDeposit(r, 5, 0, 0.35 + r * 0.01, 0.63, 1);
		}
		expect(acc.words).toEqual(fresh.words);
		const regAcc = acc.readJointRegion([5, 70], 0);
		const regFresh = fresh.readJointRegion([5, 70], 0);
		expect(regAcc.mean).toBe(regFresh.mean);
		expect(regAcc.se).toBe(regFresh.se);
		expect(regAcc.perReplicate).toEqual(regFresh.perReplicate);
	});
});
