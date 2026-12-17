/** Shared deterministic fixtures for G4 Stage 3a witnesses. */
import type { PatchSet } from '$lib/render/diffuse/exchange';
import type { PatchGeometry } from '$lib/render/diffuse/patches';
import type { DiffuseCausticIdentity } from '$lib/render/diffuse/engine-types';
import { createReceiverMesh, type ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { buildCausticD1PatchTargets, type CausticRhsInput } from '$lib/render/g4/caustic-rhs';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import type {
	ReconstructedCellSource,
	ReconstructedReceiverCell,
	ReconstructedReceiverField,
} from '$lib/render/g4/receiver-reconstruction';
import { encodeReceiverFieldPages, type ReceiverFieldPage } from '$lib/render/g4/receiver-page-codec';
import { acceptedSnapshotKey, createAcceptedSnapshot } from '$lib/render/g4/snapshot';
import { basisLayoutKey, type BasisLayout } from '$lib/render/g4/units';
import { HALL_TRIAL_CEILINGS, makeSnapshot, rgbOnlyBasis } from './g4-fixtures';
import { makeReceiverLeaf } from './receiver-test-helpers';

export const IDENTITY: DiffuseCausticIdentity = {
	snapshotKey: acceptedSnapshotKey(makeSnapshot()),
	partitionGeneration: 'part-3a',
	coverageRevision: 'cov-3a',
	contactRevision: 'contact-3a',
	basisKey: basisLayoutKey(rgbOnlyBasis()),
};

export const RGB_LAYOUT: BasisLayout = rgbOnlyBasis();

export type SyntheticCausticFixture = {
	readonly mesh: ReceiverMesh;
	readonly cellA: string;
	readonly cellB: string;
	readonly binding: V1PatchChartBinding;
	readonly set: PatchSet;
	readonly reflectance: CausticRhsInput['reflectance'];
	readonly identity: DiffuseCausticIdentity;
	readonly expected: DiffuseCausticIdentity;
};

/**
 * One D1 patch covering [0,4]×[0,1] with two unequal receiver cells (area 1 and 3).
 * Different per-cell responses prove product-before-average inside one patch.
 */
export function makeSyntheticCausticFixture(): SyntheticCausticFixture {
	const meshResult = createReceiverMesh({
		partitionGeneration: IDENTITY.partitionGeneration,
		coverageRevision: IDENTITY.coverageRevision,
		contactRevision: IDENTITY.contactRevision,
		cells: [
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-a',
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					domainKey: 'v1-domain:/floor',
					occurrencePath: '/floor',
					component: 'comp-1',
				}),
				chartAreaScaleM2: 1,
			},
			{
				leaf: makeReceiverLeaf({
					leafId: 'cell-b',
					bounds: { uMin: 1, uMax: 4, vMin: 0, vMax: 1 },
					chartId: 'chart-1',
					domainKey: 'v1-domain:/floor',
					occurrencePath: '/floor',
					component: 'comp-1',
				}),
				chartAreaScaleM2: 1,
			},
		],
	});
	if (!meshResult.ok) throw new Error(`${meshResult.reason}: ${meshResult.message}`);
	const mesh = meshResult.mesh;
	const cell = mesh.cells.find((entry) => entry.isLeaf)!;
	const binding: V1PatchChartBinding = {
		patchKey: 'p-single',
		path: cell.occurrencePath,
		range: 0,
		side: 0,
		parity: 1,
		material: 'mat-1',
		chartId: 'chart-1',
		chartKey: cell.chartKey,
		component: cell.component,
		barrierGroup: cell.barrierGroup,
		chartAreaScaleM2: 1,
		area: 4,
		triangles: [0, 0, 0, 4, 0, 0, 0, 0, 1, 4, 0, 0, 4, 0, 1, 0, 0, 1],
		frame: {
			origin: [0, 0, 0],
			uAxis: [1, 0, 0],
			vAxis: [0, 0, 1],
			normal: [0, 1, 0],
			parity: 1,
		},
	};
	const patch: PatchGeometry = {
		key: 'p-single',
		domain: '',
		path: binding.path,
		range: 0,
		side: 0,
		material: 'mat-1',
		area: 4,
		centroid: [2, 0, 0.5],
		normal: [0, 1, 0],
		triangles: Float64Array.from(binding.triangles),
		normals: Float64Array.from([0, 1, 0, 0, 1, 0]),
		faces: Int32Array.from([0, 0]),
		cdf: Float64Array.from([0.5, 1]),
		covered: false,
	};
	const set: PatchSet = {
		patches: [patch],
		occurrences: new Map(),
		index: new Map([['p-single', 0]]),
		contacts: new Map(),
		h: 1,
	};
	const reflectance: CausticRhsInput['reflectance'] = new Map([
		['mat-1', { rho: [0.5, 0.5, 0.5] }],
	]);
	return {
		mesh,
		cellA: 'cell-a',
		cellB: 'cell-b',
		binding,
		set,
		reflectance,
		identity: IDENTITY,
		expected: IDENTITY,
	};
}

export function makeRgbField(
	mesh: ReceiverMesh,
	valuesByCell: Readonly<Record<string, readonly number[]>>,
	options: {
		readonly status?: 'measured' | 'provisional';
		readonly basisKey?: string;
		readonly channelUnits?: readonly string[];
		readonly collapsedHistoryFraction?: number;
		readonly maxInheritedCountFraction?: number;
		readonly baseGains?: Readonly<Record<string, number>>;
		readonly perSourceValues?: Readonly<Record<string, Readonly<Record<string, readonly number[]>>>>;
	} = {},
): ReconstructedReceiverField {
	const leaves = mesh.cells.filter((cell) => cell.isLeaf);
	const cells: Record<string, ReconstructedReceiverCell> = {};
	const sourceTotalBase: Record<string, number[]> = {};
	const sourceIds = Object.keys(options.baseGains ?? {});
	for (const leaf of leaves) {
		const combined = valuesByCell[leaf.cellId];
		if (!combined || combined.length !== 3)
			throw new Error(`makeRgbField missing 3-channel values for ${leaf.cellId}`);
		const perSource: Record<string, ReconstructedCellSource> = {};
		const sourceValues = options.perSourceValues?.[leaf.cellId];
		if (sourceValues) {
			for (const sourceId of Object.keys(sourceValues)) {
				const valuesBase = sourceValues[sourceId]!;
				perSource[sourceId] = {
					sourceId,
					valuesBase: Object.freeze([...valuesBase]),
					densityBase: Object.freeze([...valuesBase]),
					roots: 4,
					gainFactor: 1,
					bandwidthRadiusM: 1,
					supportAreaM2: leaf.coveredAreaM2,
					collapsedFraction: 0,
					inheritedCountFraction: 0,
				};
				const totals = (sourceTotalBase[sourceId] ??= [0, 0, 0]);
				for (let channel = 0; channel < 3; channel++)
					totals[channel] = totals[channel]! + leaf.coveredAreaM2 * valuesBase[channel]!;
			}
		}
		cells[leaf.cellId] = {
			cellId: leaf.cellId,
			coveredAreaM2: leaf.coveredAreaM2,
			combinedValues: Object.freeze([...combined]),
			perSource,
		};
	}
	const sources: Record<string, ReconstructedReceiverField['sources'][string]> = {};
	for (const sourceId of sourceIds) {
		const total = sourceTotalBase[sourceId] ?? [0, 0, 0];
		sources[sourceId] = {
			baseGain: options.baseGains![sourceId]!,
			roots: 4,
			gainFactor: 1,
			totalFluxBase: total,
			totalFluxReconstructed: [...total],
			conservationRelativeError: [0, 0, 0],
			bandwidthRadiusMByCell: {},
		};
	}
	return {
		contract: 'g4-reconstructed-receiver-field/v1',
		status: options.status ?? 'measured',
		method: 'neumann-diffusion',
		effectiveMethodBySource: {},
		basisKey: options.basisKey ?? IDENTITY.basisKey,
		dimension: 3,
		channelSignedness: [false, false, false],
		channelUnits: options.channelUnits ?? ['rgb', 'rgb', 'rgb'],
		cellIds: leaves.map((leaf) => leaf.cellId),
		cells,
		sources,
		collapsedHistoryFraction: options.collapsedHistoryFraction ?? 0,
		omittedMassBound: 0,
		diagnostics: {
			operatorFallbackSources: [],
			maxResidual: 0,
			minPhysicalValue: 0,
			negativePhysicalThreshold: 1e-9,
			hasNegativePublishedTotal: false,
			maxInheritedCountFraction: options.maxInheritedCountFraction ?? 0,
		},
	};
}

export function makePackedPages(
	field: ReconstructedReceiverField,
	options: { readonly fieldKey?: string; readonly precision?: 'float32' | 'float64' } = {},
) {
	const encoded = encodeReceiverFieldPages({
		field,
		maxPageBytes: 4096,
		precision: options.precision ?? 'float32',
		...(options.fieldKey ? { fieldKey: options.fieldKey } : {}),
	});
	if (!encoded.ok) throw new Error(`${encoded.reason}: ${encoded.message}`);
	return encoded.pages;
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnv1aUpdate(hash: number, bytes: Uint8Array): number {
	for (let i = 0; i < bytes.length; i++) {
		hash ^= bytes[i]!;
		hash = Math.imul(hash, FNV_PRIME) >>> 0;
	}
	return hash >>> 0;
}

/** Write a float value into a packed page payload and recompute its checksum. */
export function tamperPagePayload(
	page: ReceiverFieldPage,
	cellIndex: number,
	channel: number,
	value: number,
): Uint8Array {
	const bytes = Uint8Array.from(page.bytes);
	const view = new DataView(bytes.buffer);
	const headerJsonLength = view.getUint32(28, true);
	const payloadLength = view.getUint32(32, true);
	const dimension = view.getUint16(20, true);
	const offset = 64 + headerJsonLength + (cellIndex * dimension + channel) * 4;
	view.setFloat32(offset, value, true);
	let hash = FNV_OFFSET;
	hash = fnv1aUpdate(hash, bytes.subarray(0, 36));
	hash = fnv1aUpdate(hash, bytes.subarray(40, 64));
	hash = fnv1aUpdate(hash, bytes.subarray(64, 64 + headerJsonLength));
	hash = fnv1aUpdate(hash, bytes.subarray(64 + headerJsonLength, 64 + headerJsonLength + payloadLength));
	view.setUint32(36, hash, true);
	return bytes;
}

export function corruptPageByte(page: ReceiverFieldPage): Uint8Array {
	const bytes = Uint8Array.from(page.bytes);
	bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0xff;
	return bytes;
}

export { HALL_TRIAL_CEILINGS, makeSnapshot, createAcceptedSnapshot, buildCausticD1PatchTargets };
