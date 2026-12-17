import type { Polygon2 } from '$lib/render/g4/chart-geometry';
import type { DomainLeaf } from '$lib/render/g4/domain';
import {
	createReceiverMesh,
	type ReceiverMesh,
	type ReceiverBounds,
} from '$lib/render/g4/receiver-coverage';
import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';

export function makeReceiverLeaf(input: {
	readonly leafId: string;
	readonly bounds?: ReceiverBounds;
	readonly geometricAreaM2?: number;
	readonly coveredAreaM2?: number;
	readonly chartId?: string;
	readonly domainKey?: string;
	readonly occurrencePath?: string;
	readonly meshRevision?: string;
	readonly component?: string;
	readonly side?: 'front' | 'back';
}): DomainLeaf {
	const bounds = input.bounds ?? { uMin: 0, uMax: 1, vMin: 0, vMax: 1 };
	const boundsArea = (bounds.uMax - bounds.uMin) * (bounds.vMax - bounds.vMin);
	const geometricAreaM2 = input.geometricAreaM2 ?? boundsArea;
	return {
		leafId: input.leafId,
		domainKey: input.domainKey ?? 'dom-grid',
		occurrencePath: input.occurrencePath ?? '/floor',
		meshRevision: input.meshRevision ?? 'mesh-v1',
		side: input.side ?? 'front',
		component: input.component ?? 'comp-grid',
		chart: { kind: 's1-chart', chartId: input.chartId ?? 'chart-grid' },
		bounds,
		geometricAreaM2,
		coveredAreaM2: input.coveredAreaM2 ?? geometricAreaM2,
		supportErrorM2: 0,
		coverageStatus: 'supported',
	};
}

export function makeGridMesh(input: {
	readonly nx: number;
	readonly ny: number;
	readonly h?: number;
	readonly x0?: number;
	readonly y0?: number;
	readonly chartAreaScaleM2?: number;
	readonly chartId?: string;
	readonly component?: string;
	readonly domainKey?: string;
	readonly occurrencePath?: string;
	readonly barrierGroup?: string;
}): ReceiverMesh {
	const h = input.h ?? 1;
	const x0 = input.x0 ?? 0;
	const y0 = input.y0 ?? 0;
	const scale = input.chartAreaScaleM2 ?? 1;
	const cells = [];
	for (let i = 0; i < input.nx; i++) {
		for (let j = 0; j < input.ny; j++) {
			const leafId = `c-${String(i).padStart(3, '0')}-${String(j).padStart(3, '0')}`;
			const bounds: ReceiverBounds = {
				uMin: x0 + i * h,
				uMax: x0 + (i + 1) * h,
				vMin: y0 + j * h,
				vMax: y0 + (j + 1) * h,
			};
			cells.push({
				leaf: makeReceiverLeaf({
					leafId,
					bounds,
					geometricAreaM2: h * h * scale,
					chartId: input.chartId ?? 'chart-grid',
					component: input.component ?? 'comp-grid',
					domainKey: input.domainKey ?? 'dom-grid',
					occurrencePath: input.occurrencePath ?? '/floor',
				}),
				...(input.barrierGroup ? { barrierGroup: input.barrierGroup } : {}),
			});
		}
	}
	const result = createReceiverMesh({
		partitionGeneration: 'part-grid',
		coverageRevision: 'cov-grid',
		contactRevision: 'contact-grid',
		cells,
	});
	if (!result.ok) throw new Error(`makeGridMesh failed: ${result.reason}: ${result.message}`);
	return result.mesh;
}

export function makeManualField(input: {
	readonly mesh: ReceiverMesh;
	readonly valuesByCell: Readonly<Record<string, readonly number[]>>;
	readonly status?: 'measured' | 'provisional';
	readonly dimension?: number;
}): ReconstructedReceiverField {
	const leaves = input.mesh.cells.filter((cell) => cell.isLeaf);
	const first = Object.values(input.valuesByCell)[0];
	const dimension = input.dimension ?? first?.length ?? 1;
	const cells: Record<string, ReconstructedReceiverField['cells'][string]> = {};
	for (const leaf of leaves) {
		const values = input.valuesByCell[leaf.cellId];
		if (!values || values.length !== dimension)
			throw new Error(`makeManualField missing values for ${leaf.cellId}`);
		cells[leaf.cellId] = {
			cellId: leaf.cellId,
			coveredAreaM2: leaf.coveredAreaM2,
			combinedValues: Object.freeze([...values]),
			perSource: {},
		};
	}
	return {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: input.status ?? 'measured',
		method: 'neumann-diffusion',
		effectiveMethodBySource: {},
		basisKey: 'test-basis',
		dimension,
		channelSignedness: new Array<boolean>(dimension).fill(false),
		channelUnits: new Array<string>(dimension).fill('W'),
		cellIds: leaves.map((leaf) => leaf.cellId),
		cells,
		sources: {},
		collapsedHistoryFraction: 0,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 1e-9,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: 0,
		},
	};
}

export function polygonFromPoints(...points: [number, number][]): Polygon2 {
	return points;
}
