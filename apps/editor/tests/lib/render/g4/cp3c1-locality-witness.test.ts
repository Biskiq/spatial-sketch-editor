import { describe, expect, it } from 'vitest';
import {
	buildResidentPageDirectory,
	diffPageDirectories,
	NO_PLACE,
	ResidentSourceAccumulator,
	chooseFrozenQuantum,
} from '$lib/render/g4/resident-pages';
import {
	buildObjectiveIncidence,
	dirtyObjectivesOf,
	incrementalDisplayFootprints,
	keptPlanningBytes,
	type KeptPlanningState,
} from '$lib/render/g4/kept-planning';
import { fixedWs6DisplayFootprintSteps } from '$lib/render/g4/ws6-adaptive-mesh';
import type { ReceiverCell, ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { drainSteps } from '$lib/render/optics/cooperative';

/** Build a synthetic chart-aligned ReceiverMesh with isolated domains A, B, and optional B'. */
function buildDomainMesh(options: {
	readonly includeBPrime: boolean;
	/** Move a blocker onto leaf (1,1) of domain A (reduces its covered area, simulating a move into an old miss). */
	readonly movedInA?: boolean;
	/** Negative control: open a connecting aperture that also alters a leaf in domain B. */
	readonly connectApertureToB?: boolean;
}): ReceiverMesh {
	const cells: ReceiverCell[] = [];
	const addDomain = (domainId: string, cellCountX: number, cellCountY: number, alteredCell?: string) => {
		const chartKey = `chart:${domainId}:floor`;
		const pitch = 0.25;
		for (let y = 0; y < cellCountY; y++) {
			for (let x = 0; x < cellCountX; x++) {
				const cellId = `${domainId}:c_${x}_${y}`;
				const isAltered = cellId === alteredCell;
				const area = isAltered ? pitch * pitch * 0.45 : pitch * pitch;
				cells.push({
					cellId,
					chartKey,
					isLeaf: true,
					coveredAreaM2: area,
					centroidChart: [(x + 0.5) * pitch, (y + 0.5) * pitch],
					bounds: {
						uMin: x * pitch,
						vMin: y * pitch,
						uMax: (x + 1) * pitch,
						vMax: (y + 1) * pitch,
					},
				} as unknown as ReceiverCell);
			}
		}
	};

	addDomain('A', 8, 8, options.movedInA ? 'A:c_1_1' : undefined);
	addDomain('B', 8, 8, options.connectApertureToB ? 'B:c_2_2' : undefined);
	if (options.includeBPrime) {
		addDomain('B_prime', 8, 8);
	}

	return {
		cells,
		leafCount: cells.length,
		components: [],
		partitionGeneration: 1,
	} as unknown as ReceiverMesh;
}

describe('CP3C.1 unified directory & A+B vs A+B+B′ fixed-design doubling locality', () => {
	it('maintains identical expensive edit counts across A+B and A+B+B′ through cold -> move -> Undo -> repeat', () => {
		const runJourney = (includeBPrime: boolean) => {
			const meshCold = buildDomainMesh({ includeBPrime, movedInA: false });
			const meshMove = buildDomainMesh({ includeBPrime, movedInA: true });
			const meshUndo = buildDomainMesh({ includeBPrime, movedInA: false });
			const meshRepeat = buildDomainMesh({ includeBPrime, movedInA: true });

			const dirCold = buildResidentPageDirectory(meshCold);
			const dirMove = buildResidentPageDirectory(meshMove);
			const dirUndo = buildResidentPageDirectory(meshUndo);
			const dirRepeat = buildResidentPageDirectory(meshRepeat);

			const edgeM = 0.5;
			const fpCold = incrementalDisplayFootprints(dirCold, edgeM, null);
			const regionsCold = [...dirCold.chartToPages.keys()].map((chartKey) => ({
				regionId: `obj:${chartKey}`,
				leafIds: dirCold.leafIds.filter((_, i) => dirCold.leafChartKeys[i] === chartKey),
			}));
			const incCold = buildObjectiveIncidence(regionsCold);
			const stateCold: KeptPlanningState = {
				directory: dirCold,
				edgeM,
				footprintsByChart: fpCold.footprintsByChart,
				chartRevision: fpCold.chartRevision,
				leafToRegions: incCold.leafToRegions,
				regionToLeaves: incCold.regionToLeaves,
				sealedKey: 'plan:cold',
				sealedPlan: null,
				bytes: 0,
			};
			expect(keptPlanningBytes(stateCold)).toBeGreaterThan(0);

			// Verify cold footprints match fresh fixedWs6DisplayFootprintSteps bit-for-bit.
			const freshCold = drainSteps(fixedWs6DisplayFootprintSteps(meshCold, edgeM));
			expect(fpCold.footprints.map((f) => f.footprintId).sort()).toEqual(
				freshCold.map((f) => f.footprintId).sort(),
			);

			// Move into an old miss in A:
			const diffMove = diffPageDirectories(dirCold, dirMove);
			const fpMove = incrementalDisplayFootprints(dirMove, edgeM, stateCold);
			const dirtyObjMove = dirtyObjectivesOf(stateCold, dirMove);

			// Verify move footprints match fresh bit-for-bit:
			const freshMove = drainSteps(fixedWs6DisplayFootprintSteps(meshMove, edgeM));
			expect(fpMove.footprints.map((f) => f.footprintId).sort()).toEqual(
				freshMove.map((f) => f.footprintId).sort(),
			);

			// Undo (back to cold geometry):
			const diffUndoFromCold = diffPageDirectories(dirCold, dirUndo);
			const fpUndo = incrementalDisplayFootprints(dirUndo, edgeM, stateCold);

			// Repeat move:
			const diffRepeat = diffPageDirectories(dirUndo, dirRepeat);
			const fpRepeat = incrementalDisplayFootprints(dirRepeat, edgeM, stateCold);

			return {
				totalLeaves: dirCold.leafCount,
				moveDirtyPages: diffMove.dirtyPages.length,
				moveDirtyLeaves: diffMove.dirtyLeaves.length,
				moveRebuiltCharts: fpMove.rebuiltCharts,
				moveVisitedLeaves: fpMove.visitedLeaves,
				moveReusedCharts: fpMove.reusedCharts,
				moveDirtyObjectives: [...dirtyObjMove],
				undoDirtyPages: diffUndoFromCold.dirtyPages.length,
				undoVisitedLeaves: fpUndo.visitedLeaves,
				repeatDirtyPages: diffRepeat.dirtyPages.length,
				repeatVisitedLeaves: fpRepeat.visitedLeaves,
			};
		};

		const ab = runJourney(false);
		const abb = runJourney(true);

		// Fresh work grows with B′ (128 -> 192 leaves), while expensive edit counts are IDENTICAL:
		expect(abb.totalLeaves).toBeGreaterThan(ab.totalLeaves);
		expect(ab.moveDirtyPages).toBe(1);
		expect(abb.moveDirtyPages).toBe(ab.moveDirtyPages);
		expect(ab.moveDirtyLeaves).toBe(1);
		expect(abb.moveDirtyLeaves).toBe(ab.moveDirtyLeaves);
		expect(ab.moveRebuiltCharts).toBe(1);
		expect(abb.moveRebuiltCharts).toBe(ab.moveRebuiltCharts);
		expect(ab.moveVisitedLeaves).toBe(64);
		expect(abb.moveVisitedLeaves).toBe(ab.moveVisitedLeaves);
		// Reused charts grows from 1 (B) to 2 (B + B′):
		expect(ab.moveReusedCharts).toBe(1);
		expect(abb.moveReusedCharts).toBe(2);
		// Only A's objective is dirty:
		expect(ab.moveDirtyObjectives).toEqual(['obj:chart:A:floor']);
		expect(abb.moveDirtyObjectives).toEqual(['obj:chart:A:floor']);
		// Undo restores 100% of pages with 0 visited leaves:
		expect(ab.undoDirtyPages).toBe(0);
		expect(abb.undoDirtyPages).toBe(0);
		expect(ab.undoVisitedLeaves).toBe(0);
		expect(abb.undoVisitedLeaves).toBe(0);
		// Repeat matches move identically:
		expect(ab.repeatDirtyPages).toBe(ab.moveDirtyPages);
		expect(abb.repeatDirtyPages).toBe(abb.moveDirtyPages);
		expect(ab.repeatVisitedLeaves).toBe(ab.moveVisitedLeaves);
		expect(abb.repeatVisitedLeaves).toBe(abb.moveVisitedLeaves);
	});

	it('invalidates domain B on connecting-aperture negative control', () => {
		const meshCold = buildDomainMesh({ includeBPrime: true, movedInA: false });
		const meshAperture = buildDomainMesh({
			includeBPrime: true,
			movedInA: true,
			connectApertureToB: true,
		});
		const dirCold = buildResidentPageDirectory(meshCold);
		const dirAperture = buildResidentPageDirectory(meshAperture);
		const fpCold = incrementalDisplayFootprints(dirCold, 0.5, null);
		const regionsCold = [...dirCold.chartToPages.keys()].map((chartKey) => ({
			regionId: `obj:${chartKey}`,
			leafIds: dirCold.leafIds.filter((_, i) => dirCold.leafChartKeys[i] === chartKey),
		}));
		const incCold = buildObjectiveIncidence(regionsCold);
		const stateCold: KeptPlanningState = {
			directory: dirCold,
			edgeM: 0.5,
			footprintsByChart: fpCold.footprintsByChart,
			chartRevision: fpCold.chartRevision,
			leafToRegions: incCold.leafToRegions,
			regionToLeaves: incCold.regionToLeaves,
			sealedKey: null,
			sealedPlan: null,
			bytes: 0,
		};

		const diff = diffPageDirectories(dirCold, dirAperture);
		const fpAfter = incrementalDisplayFootprints(dirAperture, 0.5, stateCold);
		const dirtyObjs = [...dirtyObjectivesOf(stateCold, dirAperture)].sort();

		expect(diff.dirtyPages.length).toBe(2);
		expect(fpAfter.rebuiltCharts).toBe(2);
		expect(fpAfter.reusedCharts).toBe(1); // Only B′ stays untouched!
		expect(dirtyObjs).toEqual(['obj:chart:A:floor', 'obj:chart:B:floor']);
	});

	it('preserves exact signed replacement (sum - old + new) and joint R8 SE across edits', () => {
		const mesh = buildDomainMesh({ includeBPrime: false });
		const dir = buildResidentPageDirectory(mesh);
		const q = chooseFrozenQuantum(100);
		const acc = new ResidentSourceAccumulator(dir.leafCount, 8, 3, [q, q, q]);
		const fresh = new ResidentSourceAccumulator(dir.leafCount, 8, 3, [q, q, q]);
		for (let r = 0; r < 8; r++) {
			acc.rootCounts[r] = 4096;
			fresh.rootCounts[r] = 4096;
			// Unchanged domain B deposit:
			acc.addDeposit(r, 70, 0, 1.25 + r * 0.01, 0.37, 1);
			fresh.addDeposit(r, 70, 0, 1.25 + r * 0.01, 0.37, 1);
			// Old domain A deposit:
			acc.addDeposit(r, 5, 0, 0.75 + r * 0.02, 0.41, 1);
			// Exact signed replacement on domain A: subtract old, add new:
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
