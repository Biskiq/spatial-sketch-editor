import { describe, expect, it } from 'vitest';
import { makeReceiverLeaf } from './receiver-test-helpers';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { buildResidentPageDirectory } from '$lib/render/g4/resident-pages';
import { createWs6NeumannOperatorFromMesh, type Ws6KeptTopologies } from '$lib/render/g4/ws6-reconstruction';
import { keptPlanningBytes, type KeptPlanningState } from '$lib/render/g4/kept-planning';
import { createDesignStore } from '$lib/render/g4/kept-design';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

function makeMesh(tag: string) {
	const result = createReceiverMesh({
		partitionGeneration: `p:${tag}`,
		coverageRevision: `c:${tag}`,
		contactRevision: `r:${tag}`,
		cells: [0, 1].map((i) => ({
			leaf: makeReceiverLeaf({
				leafId: `a${i}`,
				bounds: { uMin: i, uMax: i + 1, vMin: 0, vMax: 1 },
			}),
			barrierGroup: 'common',
		})),
	});
	if (!result.ok) throw new Error(result.message);
	return result.mesh;
}

describe('retained directory capacity', () => {
	it('charges directory tables once across topologies and releases the reservation', () => {
		const mesh = makeMesh('first');
		const directory = buildResidentPageDirectory(mesh);
		const other = buildResidentPageDirectory(makeMesh('second'));
		// These tables are allocated by the directory, while packedLinks belong to the mesh.
		const directoryBytes = [
			directory.leafChartAreaScaleM2, directory.leafAreasM2, directory.leafCentroids,
			directory.leafBounds, directory.leafFaceCount, directory.leafFaceRevision,
			directory.leafFaceStart, directory.leafFaceOrder, directory.leafCoverageRevision,
			directory.leafToPage, directory.pageLeaves, directory.pageCoverageRevision,
			directory.pageOccupancyMask, directory.pageSplitMask, directory.leafDepth,
			directory.leafLocalX, directory.leafLocalY, ...directory.chartToPages.values(),
		].reduce((sum, view) => sum + (view?.byteLength ?? 0), 0);
		const state: KeptPlanningState = {
			directory, edgeM: 1, footprintsByChart: new Map(), chartRevision: new Map(),
			leafToRegions: new Map(), regionToLeaves: new Map(), sealedKey: null,
			sealedPlan: null, bytes: 0,
		};
		expect(keptPlanningBytes(state)).toBe(4096 + directoryBytes);
		const kept: Ws6KeptTopologies = { open: null, closed: null };
		const op = createWs6NeumannOperatorFromMesh({ mesh, kept, minimumCumulativeRoots: 8192 });
		if (!op.ok || !kept.open) throw new Error('Expected an open topology');
		const shared = { ...state, topologies: { open: kept.open, closed: { ...kept.open, directory } } };
		const distinct = { ...state, topologies: { open: kept.open, closed: { ...kept.open, directory: other } } };
		const aliased = {
			...directory,
			leafFaceRevision: new Uint32Array(directory.leafFaceCount.buffer),
		};
		const sharedBacking = {
			...state,
			topologies: { open: kept.open, closed: { ...kept.open, directory: aliased } },
		};
		expect(keptPlanningBytes(sharedBacking)).toBe(keptPlanningBytes(shared));
		expect(keptPlanningBytes(distinct) - keptPlanningBytes(shared)).toBe(directoryBytes);
		const bytes = keptPlanningBytes(distinct);
		const capacity = createOpticalCapacity({ gpu: 0, cpu: bytes });
		const designs = createDesignStore(capacity);
		designs.keepPlanning(distinct);
		expect(capacity.stats().used.cpu).toBe(bytes);
		designs.release();
		expect(capacity.stats().used.cpu).toBe(0);
		const limited = createOpticalCapacity({ gpu: 0, cpu: bytes - 1 });
		const refused = createDesignStore(limited);
		refused.keepPlanning(distinct);
		expect(refused.planning()).toBeNull();
		expect(limited.stats().used.cpu).toBe(0);
		refused.release();
	});
});
