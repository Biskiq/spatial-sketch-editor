/**
 * G4 Stage 6b WS8 · production explicit-U store construction.
 *
 * Turns actual forward-transport incident deposits at accepted Stage 4c U
 * receiver leaves (`coupled-dielectric-diffuse`, `charlie-sheen-layered`) into
 * the existing Stage 3b explicit-U store. The store carries exact directions,
 * sides, moments/coverage and one validated response descriptor per leaf; eye
 * transport resolves it through `queryUReceiver` and the retained exact
 * response evaluator. No second dielectric transport path is introduced.
 */
import type { Vec3 } from '../atmosphere/types';
import { tangentFrame } from '../emitters/sampling';
import { toLocal } from '../transport/context';
import { encodeCanonicalTuple } from './contract';
import { spectralBundleLanes } from './wavelength-lanes';
import type { BoundIncidentDeposit } from './incident-history';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import { plainDataAccountedBytes, type ReceiverCell, type ReceiverMesh } from './receiver-coverage';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
	productionReceiverTransportEligibility,
} from './receiver-families';
import { responseDescriptorKey } from './response-eval';
import { hashString128 } from './measure-stage';
import { uReceiverEventIsPositive } from './u-receiver-event-validation';
import type { SurfaceShading } from '../optics/types';
import {
	createUReceiverStore,
	type UReceiverIncidentEvent,
	type UReceiverSide,
	type UReceiverStore,
	type UReceiverStoreEntry,
} from './u-receiver';

export type ProductionUSpectralMode = 'spectral-first' | 'rgb-control';

export type ProductionUCollectorInput = {
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly leafPatchKeys: Readonly<Record<string, string>>;
	readonly shadingByMaterialId: ReadonlyMap<string, SurfaceShading>;
	readonly spectralMode: ProductionUSpectralMode;
	readonly basisKey: string;
	readonly snapshotKey: string;
	readonly partitionGeneration: string;
	readonly sourcesKey: string;
	readonly maxEvents: number;
};

export type ProductionUStoreOutcome = {
	readonly store: UReceiverStore | null;
	readonly withheldReason: string | null;
	readonly entries: number;
	readonly events: number;
	readonly bytes: number;
};

export type ProductionUCollector = {
	readonly active: boolean;
	/** Supported U receiver leaf count, including leaves with no deposits. */
	readonly entryCount: number;
	/** U-family leaves that are recognised but withheld from production transport. */
	readonly withheldLeafCount: number;
	collect(root: {
		readonly closedRoot: { readonly deposits: readonly BoundIncidentDeposit[] } | null;
	}): void;
	build(input: {
		readonly totalRootsBySource: Readonly<Record<string, number>>;
	}): ProductionUStoreOutcome;
};

type LeafPlan = {
	readonly cell: ReceiverCell;
	readonly side: UReceiverSide;
	readonly family: ReturnType<typeof classifyProductionReceiverFamily>['family'];
	readonly descriptor: ReturnType<typeof productionReceiverDescriptor>;
};

const FRAME_GENERATION = 'production-frame-v1' as const;

function withheldOutcome(reason: string, entries = 0, events = 0): ProductionUStoreOutcome {
	return { store: null, withheldReason: reason, entries, events, bytes: 0 };
}

/**
 * Build a collector over actual forward deposits. The collector is inactive
 * (zero forward overhead) when the receiver mesh has no accepted U leaf.
 */
export function createProductionUCollector(input: ProductionUCollectorInput): ProductionUCollector {
	const bindingByPatchKey = new Map<string, V1PatchChartBinding>();
	for (const binding of input.bindings) bindingByPatchKey.set(binding.patchKey, binding);

	const planned: {
		cell: ReceiverCell;
		materialId: string;
		shading: SurfaceShading;
		family: ReturnType<typeof classifyProductionReceiverFamily>['family'];
	}[] = [];
	const seenLeaves = new Set<string>();
	let withheldLeafCount = 0;

	for (const cell of input.mesh.cells) {
		if (!cell.isLeaf || seenLeaves.has(cell.cellId)) continue;
		seenLeaves.add(cell.cellId);
		const patchKey = input.leafPatchKeys[cell.cellId];
		if (!patchKey) continue;
		const binding = bindingByPatchKey.get(patchKey);
		if (!binding) continue;
		const shading = input.shadingByMaterialId.get(binding.material);
		if (!shading) continue;
		const classified = classifyProductionReceiverFamily(shading);
		if (classified.class !== 'U') continue;
		const eligibility = productionReceiverTransportEligibility(shading, classified);
		if (eligibility) {
			withheldLeafCount += 1;
			continue;
		}
		planned.push({ cell, materialId: binding.material, shading, family: classified.family });
	}

	const active = planned.length > 0;
	const materialEntries = new Map<string, SurfaceShading>();
	for (const plan of planned) materialEntries.set(plan.materialId, plan.shading);
	const materialGeneration = `production-u-material:${hashString128(
		encodeCanonicalTuple([
			'g4-ws8-u-material/v1',
			input.spectralMode,
			FRAME_GENERATION,
			[...materialEntries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
		]),
	)}`;

	const plans: LeafPlan[] = [];
	const descriptorKeys = new Set<string>();
	for (const entry of planned) {
		const side: UReceiverSide = entry.cell.side === 'back' ? 'back' : 'front';
		const descriptor = productionReceiverDescriptor({
			id: `production-u-${hashString128(entry.materialId)}-${side}`,
			shading: entry.shading,
			spectral: input.spectralMode,
			materialGeneration,
			frameGeneration: FRAME_GENERATION,
			side,
		});
		const plan: LeafPlan = {
			cell: entry.cell,
			side,
			family: entry.family,
			descriptor,
		};
		plans.push(plan);
		descriptorKeys.add(responseDescriptorKey(descriptor));
	}
	const responseGeneration = `production-u-response:${hashString128(
		encodeCanonicalTuple(['g4-ws8-u-response/v1', [...descriptorKeys].sort()]),
	)}`;
	const fieldGeneration = `production-u-field:${hashString128(
		encodeCanonicalTuple([
			'g4-ws8-u-field/v1',
			input.snapshotKey,
			input.partitionGeneration,
			input.basisKey,
			input.sourcesKey,
			input.spectralMode,
		]),
	)}`;

	const collectedByLeaf = new Map<string, BoundIncidentDeposit[]>();
	for (const plan of plans) collectedByLeaf.set(plan.cell.cellId, []);
	let collectedCount = 0;
	let overflow = false;

	return {
		active,
		entryCount: plans.length,
		withheldLeafCount,
		collect(root) {
			if (!active || overflow || !root.closedRoot) return;
			for (const deposit of root.closedRoot.deposits) {
				const bucket = collectedByLeaf.get(deposit.leafId);
				if (!bucket) continue;
				if (collectedCount >= input.maxEvents) {
					overflow = true;
					return;
				}
				bucket.push(deposit);
				collectedCount += 1;
			}
		},
		build({ totalRootsBySource }): ProductionUStoreOutcome {
			if (!active) return { store: null, withheldReason: null, entries: 0, events: 0, bytes: 0 };
			if (overflow) return withheldOutcome('u-store-event-capacity', plans.length, collectedCount);
			const entries: UReceiverStoreEntry[] = [];
			let eventCount = 0;
			for (const plan of plans) {
				const cell = plan.cell;
				const areaM2 = cell.coveredAreaM2;
				if (!(areaM2 > 0) || !Number.isFinite(areaM2))
					return withheldOutcome('u-store-invalid-support-area', plans.length, 0);
				const events: UReceiverIncidentEvent[] = [];
				let hasPositive = false;
				for (const deposit of collectedByLeaf.get(plan.cell.cellId) ?? []) {
					const totalRoots = totalRootsBySource[deposit.sourceId];
					if (!(typeof totalRoots === 'number' && Number.isFinite(totalRoots) && totalRoots > 0))
						return withheldOutcome('u-store-source-roots-unavailable', plans.length, eventCount);
					const ns: Vec3 = [
						deposit.address.shadingNormal[0],
						deposit.address.shadingNormal[1],
						deposit.address.shadingNormal[2],
					];
					const [tx, bx] = tangentFrame(ns);
					const local = toLocal(deposit.incomingDirection, tx, bx, ns);
					const norm = Math.hypot(local[0], local[1], local[2]);
					if (!(norm > 0) || !Number.isFinite(norm)) continue;
					const direction: Vec3 = [local[0] / norm, local[1] / norm, local[2] / norm];
					if (!(direction[2] > 1e-12)) continue;
					const denom = areaM2 * totalRoots;
					const payload = deposit.payload;
					const baseEventId = `u:${deposit.sourceId}:${deposit.replicateId}:${deposit.ordinal}:${deposit.eventId}`;
					if (input.spectralMode === 'spectral-first') {
						if (payload.kind !== 'spectral-bundle')
							return withheldOutcome('u-store-payload-mode-mismatch', plans.length, eventCount);
						const lanes = spectralBundleLanes(payload);
						for (let laneIndex = 0; laneIndex < lanes.length; laneIndex += 1) {
							const lane = lanes[laneIndex]!;
							const measure = lane.extensiveWeight / denom;
							if (!(measure > 0) || !Number.isFinite(measure)) continue;
							if (events.length >= input.maxEvents || eventCount >= input.maxEvents)
								return withheldOutcome('u-store-event-capacity', plans.length, eventCount);
							events.push({
								eventId: `${baseEventId}:l${laneIndex}`,
								sourceId: deposit.sourceId,
								family: plan.family,
								side: plan.side,
								direction,
								power: measure,
								kind: 'spectral',
								wavelengthNm: lane.wavelengthNm,
								measure,
							});
							hasPositive = true;
							eventCount += 1;
						}
					} else {
						if (payload.kind !== 'rgb-control')
							return withheldOutcome('u-store-payload-mode-mismatch', plans.length, eventCount);
						const linearRgb: [number, number, number] = [
							payload.linearRgb[0] / denom,
							payload.linearRgb[1] / denom,
							payload.linearRgb[2] / denom,
						];
						if (!linearRgb.every((value) => Number.isFinite(value) && value >= 0)) continue;
						const hasLinear = linearRgb[0] > 0 || linearRgb[1] > 0 || linearRgb[2] > 0;
						// Preserve only the declared independent power channel. Working
						// linear RGB is never converted into invented calibrated power.
						if (!payload.power || !Number.isFinite(payload.power.value)) {
							if (hasLinear)
								return withheldOutcome(
									'u-store-independent-power-unavailable',
									plans.length,
									eventCount,
								);
							continue;
						}
						const power = Math.max(0, payload.power.value) / denom;
						if (!Number.isFinite(power)) continue;
						if (!(power > 0) && !hasLinear) continue;
						if (!(power > 0))
							return withheldOutcome(
								'u-store-nonpositive-independent-power',
								plans.length,
								eventCount,
							);
						if (eventCount >= input.maxEvents)
							return withheldOutcome('u-store-event-capacity', plans.length, eventCount);
						events.push({
							eventId: baseEventId,
							sourceId: deposit.sourceId,
							family: plan.family,
							side: plan.side,
							direction,
							power,
							kind: 'rgb',
							linearRgb,
						});
						hasPositive = true;
						eventCount += 1;
					}
				}
				if (!hasPositive) {
					// A sampled leaf with no positive deposit carries zero-valued
					// evidence per admitted source. This is a valid contract
					// sampled-zero U answer (never an inferred power or a refusal).
					for (const sourceId of Object.keys(totalRootsBySource).sort()) {
						const totalRoots = totalRootsBySource[sourceId];
						if (!(typeof totalRoots === 'number' && Number.isFinite(totalRoots) && totalRoots > 0))
							return withheldOutcome('u-store-source-roots-unavailable', plans.length, eventCount);
						if (eventCount >= input.maxEvents)
							return withheldOutcome('u-store-event-capacity', plans.length, eventCount);
						events.push(
							input.spectralMode === 'spectral-first'
								? {
										eventId: `u:zero:${cell.cellId}:${sourceId}`,
										sourceId,
										family: plan.family,
										side: plan.side,
										direction: [0, 0, 1],
										power: 0,
										kind: 'spectral',
										wavelengthNm: 520,
										measure: 0,
									}
								: {
										eventId: `u:zero:${cell.cellId}:${sourceId}`,
										sourceId,
										family: plan.family,
										side: plan.side,
										direction: [0, 0, 1],
										power: 0,
										kind: 'rgb',
										linearRgb: [0, 0, 0],
									},
						);
						eventCount += 1;
					}
				}
				const positive = events.some(uReceiverEventIsPositive);
				entries.push({
					leafId: cell.cellId,
					side: plan.side,
					support:
						cell.chart.kind === 's1-chart'
							? {
									kind: 's1-chart',
									chartKey: cell.chartKey,
									chartId: cell.chart.chartId,
									chartAreaScaleM2: cell.chartAreaScaleM2,
									polygon: cell.polygon,
								}
							: {
									kind: 'triangle-barycentric',
									occurrencePath: cell.occurrencePath,
									activeRange: cell.chart.activeRange,
									group: cell.chart.group,
									triangle: cell.chart.triangle,
									side: plan.side,
									polygon: cell.polygon,
								},
					coverage: positive ? 'supported' : 'sampled-zero',
					response: plan.descriptor,
					events,
				});
			}
			const identity = {
				snapshotKey: input.snapshotKey,
				partitionGeneration: input.partitionGeneration,
				fieldGeneration,
				responseGeneration,
				materialGeneration,
				frameGeneration: FRAME_GENERATION,
			};
			try {
				const store = createUReceiverStore({
					contract: 'g4-u-receiver-store/v1',
					identity,
					entries,
				});
				return {
					store,
					withheldReason: null,
					entries: entries.length,
					events: eventCount,
					bytes: productionUStoreAccountedBytes(store),
				};
			} catch (error) {
				return withheldOutcome(
					`u-store-validation-failed:${error instanceof Error ? error.message : 'invalid'}`,
					entries.length,
					eventCount,
				);
			}
		},
	};
}

/** Accounted plain-data bytes for resource reports and resident charges. */
export function productionUStoreAccountedBytes(store: UReceiverStore | null): number {
	if (!store) return 0;
	return plainDataAccountedBytes(store);
}
