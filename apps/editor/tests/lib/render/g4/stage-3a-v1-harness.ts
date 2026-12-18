/**
 * Shared real-V1 → Stage 2c worker → Stage 3a Q-only RHS → D1 readback harness.
 * Used by the regression witness and the compact Stage 3a qualification runner.
 */
import { BoxGeometry, Mesh, PlaneGeometry } from 'three';
import {
	DiffuseEngine,
	type DiffuseResult,
} from '$lib/render/diffuse/engine';
import type { DiffuseOptions, DiffuseSources } from '$lib/render/diffuse/types';
import { admitClosedRootHistory, type ClosedRootRecord } from '$lib/render/g4/incident-history';
import { createAcceptedDomain, type SurfaceAddress } from '$lib/render/g4/domain';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { createCausticPageStaging, createCausticRhsResident } from '$lib/render/g4/caustic-resident';
import { buildCausticQOnlyRhsFromPackedPages, causticRhsToDiffuseRequest } from '$lib/render/g4/caustic-rhs';
import { buildCausticLabReadback, buildCausticWorldReadback } from '$lib/render/g4/caustic-readback';
import {
	buildV1ReceiverGeometry,
	type V1PatchChartBinding,
} from '$lib/render/g4/receiver-v1-geometry';
import type { ReceiverCell } from '$lib/render/g4/receiver-coverage';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { basisLayoutKey } from '$lib/render/g4/units';
import {
	createG4ReceiverWorkerClient,
	createG4ReceiverWorkerHost,
} from '$lib/render/g4/receiver-worker-delivery';
import type { BoundedWorkerLike } from '$lib/render/optics/bounded-worker';
import type { BoundedWorkerHost } from '$lib/render/optics/bounded-worker-host';
import type {
	BoundedWorkerRequest,
	InstallSnapshotInput,
	ProductToken,
} from '$lib/render/optics/bounded-protocol';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { makeRgbField } from './stage-3a-fixtures';
import {
	HALL_TRIAL_CEILINGS,
	fieldUnits,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	radiometricRgbUnits,
	rgbOnlyBasis,
} from './g4-fixtures';

const EPOCH = { project: 'g4-3a', source: 1, assets: 2, acceptance: 3 };
const DEVICE = 7;

class HostWorker implements BoundedWorkerLike {
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	onerror: ((event: { message?: string }) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminated = 0;
	constructor(
		readonly host: BoundedWorkerHost,
		readonly dispose: () => void,
	) {}
	postMessage(message: unknown): void {
		const request = message as BoundedWorkerRequest;
		queueMicrotask(() => {
			void this.host.receive(request, (response) => {
				this.onmessage?.({ data: response } as MessageEvent<unknown>);
			});
		});
	}
	terminate(): void {
		this.terminated += 1;
		this.dispose();
	}
}

export async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function addressForLeaf(
	leaf: ReceiverCell,
	binding: V1PatchChartBinding,
	u: number,
	v: number,
	coverageRevision: string,
): SurfaceAddress {
	if (leaf.chart.kind !== 's1-chart') throw new Error('expected s1-chart');
	const { origin, uAxis, vAxis, normal, parity } = binding.frame;
	const position: [number, number, number] = [
		origin[0]! + uAxis[0]! * u + vAxis[0]! * v,
		origin[1]! + uAxis[1]! * u + vAxis[1]! * v,
		origin[2]! + uAxis[2]! * u + vAxis[2]! * v,
	];
	return {
		identityVersion: 1,
		occurrencePath: leaf.occurrencePath,
		meshRevision: leaf.meshRevision,
		activeRange: 0,
		group: -1,
		triangle: 0,
		side: leaf.side,
		component: leaf.component,
		chart: { kind: 's1-chart', chartId: leaf.chart.chartId, u, v },
		position,
		geometricNormal: [normal[0]!, normal[1]!, normal[2]!],
		shadingNormal: [normal[0]!, normal[1]!, normal[2]!],
		frame: {
			normal: [normal[0]!, normal[1]!, normal[2]!],
			tangent: [uAxis[0]!, uAxis[1]!, uAxis[2]!],
			bitangent: [vAxis[0]!, vAxis[1]!, vAxis[2]!],
		},
		parity,
		coverageRevision,
	};
}

async function buildRealFixture() {
	const floor = new Mesh(new PlaneGeometry(4, 4), lambert(0.5));
	floor.uuid = 'floor';
	floor.rotation.x = -Math.PI / 2;
	const box = new Mesh(new BoxGeometry(1, 1, 1), lambert(0.7));
	box.uuid = 'box';
	box.position.set(0, 0.5, 0);
	const world = opticalWorld([floor, box]);
	await world.install();
	const changes = world.take();
	const participants = [...world.scene.occurrences.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([path, occurrence], index) => ({
			path,
			meshRevision: occurrence.record.mesh,
			matrix: [...occurrence.record.world],
			parity: occurrence.parity,
			coverageDigest: `cov-${index}`,
			descriptorKey: `desc-${index}`,
		}));
	const snapshot = makeSnapshot({
		participants,
		coverage: {
			revision: 'v1-cov-1',
			contactRevision: 'v1-contact-1',
			complete: true,
			errors: [],
		},
		units: fieldUnits(radiometricRgbUnits()),
	});
	const built = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: 'v1-part-1',
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		patchSizeM: 1,
	});
	if (!built.ok) throw new Error(`${built.reason}: ${built.message}`);
	const leaves = built.mesh.cells.filter((cell) => cell.isLeaf);
	const domain = createAcceptedDomain(snapshot, {
		identityVersion: 1,
		partitionGeneration: built.mesh.partitionGeneration,
		snapshotKey: acceptedSnapshotKey(snapshot),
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
	const layout = rgbOnlyBasis();
	const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
	const bindingByChartKey = new Map<string, V1PatchChartBinding>();
	for (const binding of built.patchBindings)
		if (!bindingByChartKey.has(binding.chartKey)) bindingByChartKey.set(binding.chartKey, binding);
	const areaByPath = new Map<string, number>();
	for (const cell of leaves)
		areaByPath.set(cell.occurrencePath, (areaByPath.get(cell.occurrencePath) ?? 0) + cell.coveredAreaM2);
	const floorPath = [...areaByPath.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
	if (!floorPath) throw new Error('missing floor occurrence');
	const floorLeaves = leaves
		.filter((cell) => cell.occurrencePath === floorPath && cell.side === 'front')
		.sort((a, b) => b.coveredAreaM2 - a.coveredAreaM2);
	if (floorLeaves.length === 0) throw new Error('missing floor leaves');
	const roots: ClosedRootRecord[] = [];
	for (let ordinal = 0; ordinal < 4; ordinal++) {
		const raw = makeClosedRoot({
			plan,
			ordinal,
			events: [
				{ eventId: `sink-${ordinal}-a`, u: 0.5, v: 0.5, power: 1 + ordinal * 0.5 },
				{ eventId: `sink-${ordinal}-b`, u: 0.5, v: 0.5, power: 0.5 + ordinal * 0.25 },
			],
		});
		const sink = raw.sink.map((entry, index) => {
			const leaf = floorLeaves[(ordinal * 2 + index) % floorLeaves.length]!;
			const binding = bindingByChartKey.get(leaf.chartKey);
			if (!binding) throw new Error(`missing binding for leaf ${leaf.cellId}`);
			const width = leaf.bounds.uMax - leaf.bounds.uMin;
			const height = leaf.bounds.vMax - leaf.bounds.vMin;
			const u = leaf.bounds.uMin + width * (0.3 + 0.2 * index);
			const v = leaf.bounds.vMin + height * (0.35 + 0.15 * index);
			return {
				...entry,
				address: addressForLeaf(leaf, binding, u, v, snapshot.coverage.revision),
				domainKey: leaf.domainKey,
				incomingDirection: [
					binding.frame.normal[0]!,
					binding.frame.normal[1]!,
					binding.frame.normal[2]!,
				] as [number, number, number],
			};
		});
		const admitted = admitClosedRootHistory({ ...raw, sink }, plan, domain);
		if (!admitted.ok) throw new Error(JSON.stringify(admitted.issues));
		roots.push(admitted.value);
	}
	return {
		world,
		changes,
		snapshot,
		built,
		leaves,
		layout,
		plan,
		roots,
		materialReflectance: world.reflectance(),
	};
}

type Fixture = Awaited<ReturnType<typeof buildRealFixture>>;

function installInput(fixture: Fixture): InstallSnapshotInput {
	return {
		family: 'install-snapshot',
		requestId: 1,
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotId: 'snap-g4-3a',
		snapshotKey: acceptedSnapshotKey(fixture.snapshot),
		partitionGeneration: fixture.built.mesh.partitionGeneration,
		manifest: {
			version: 'v1',
			hash: 'h1',
			geometryHash: 'g1',
			coverageHash: 'c1',
			textureHash: 't1',
			byteLength: 16,
		},
		changed: [{ name: 'geometry', bytes: new ArrayBuffer(16), byteLength: 16 }],
		released: [],
	};
}

function tokenFor(fixture: Fixture): Omit<ProductToken, 'id' | 'deviceGeneration'> {
	return {
		project: EPOCH.project,
		epoch: EPOCH,
		acceptedRevision: 'rev-1',
		dependencySignature: 'dep',
		snapshotKey: acceptedSnapshotKey(fixture.snapshot),
		partitionGeneration: fixture.built.mesh.partitionGeneration,
		producer: 'g4',
		producerVersion: '2c/1',
		purpose: 'coarse',
	};
}

function makeHarness(fixture: Fixture) {
	const capacity = createOpticalCapacity();
	const ownership = createOwnershipLedger(fixture.snapshot, HALL_TRIAL_CEILINGS);
	const hosts: ReturnType<typeof createG4ReceiverWorkerHost>[] = [];
	const workers: HostWorker[] = [];
	const client = createG4ReceiverWorkerClient({
		createWorker: () => {
			const created = createG4ReceiverWorkerHost({
				capacity,
				ownership,
				snapshot: fixture.snapshot,
				mesh: fixture.built.mesh,
				layout: fixture.layout,
				sourceUnits: fixture.snapshot.units.source,
				sources: [{ sourceId: 'A', baseGain: 3, roots: 4 }],
				method: 'neumann-diffusion',
				chunks: [
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 0,
						roots: fixture.roots.slice(0, 2),
					},
					{
						sourceId: 'A',
						replicateId: 'rep-0',
						firstOrdinal: 2,
						roots: fixture.roots.slice(2, 4),
					},
				],
				maxPageBytes: 4096,
				sessionOptions: { maxEventCount: 32, maxRootScoreEntries: 64 },
			});
			hosts.push(created);
			const worker = new HostWorker(created.host, () => created.dispose());
			workers.push(worker);
			return worker;
		},
		deviceGeneration: () => DEVICE,
		restoreManifest: (previous) => ({
			...previous,
			requestId: previous.requestId + 1,
			changed: previous.changed.map((entry) => ({
				...entry,
				bytes: new ArrayBuffer(entry.byteLength),
			})),
		}),
	});
	return { client, hosts, workers, capacity, ownership };
}

function pointSource(position: [number, number, number], intensity: number): DiffuseSources {
	return {
		sky: null,
		lights: [{ kind: 'point', key: 'p', position, intensity: [intensity, intensity, intensity] }],
		key: 'point',
	};
}

const D1_OPTIONS: Partial<DiffuseOptions> = {
	patch: 1,
	rays: 64,
	maxRays: 64,
	tolerance: 1e-6,
	maxSweeps: 2000,
	solver: 'cg',
};

async function runD1(
	fixture: Fixture,
	caustic?: ReturnType<typeof causticRhsToDiffuseRequest>,
): Promise<DiffuseResult> {
	const result = await new DiffuseEngine(D1_OPTIONS).update(fixture.world.scene, {
		reflectance: fixture.materialReflectance,
		sources: pointSource([1.5, 1.5, 1.5], 8),
		receivers: [{ position: [0.8, 0.6, 0.8], normal: [0, 1, 0] }],
		gatherRays: 512,
		changes: fixture.changes,
		...(caustic ? { caustic } : {}),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result;
}

export type Stage3aPipelineMetrics = {
	readonly cells: number;
	readonly patches: number;
	readonly pages: number;
	readonly fieldKey: string;
	readonly rhsStatus: string;
	readonly rhsLabels: readonly string[];
	readonly rhsTotal: number[];
	readonly rhsIncidentTotal: number[];
	readonly rhsAreaUncertaintyM2: number;
	readonly rhsProductFluxRelativeError: number[] | null;
	readonly rhsTotalFluxRelativeError: number[] | null;
	readonly combinedStatus: string;
	readonly combinedQuality: string;
	readonly combinedLabels: readonly string[];
	readonly solve: {
		readonly residual: number;
		readonly bound: number;
		readonly contraction: number;
		readonly status: string;
	};
	readonly d1Memory: {
		readonly caustic: number;
		readonly retained: number;
		readonly peak: number;
		readonly retainedBytes: number;
	};
	readonly causticReadback: {
		readonly worldQualified: boolean;
		readonly labDomain: string;
		readonly causticStatus: string;
		readonly maxCausticTotal: number;
		readonly maxCausticBounce: number;
		readonly maxReceiverCausticTotal: number;
		readonly certificateKind: string;
	};
	readonly memory: {
		readonly residentBytes: number;
		readonly stagingBytes: number;
		readonly residentLedgerBytes: number;
		readonly stagingLedgerBytes: number;
		readonly usedWhileHeld: { readonly cpu: number; readonly gpu: number };
		readonly peak: { readonly cpu: number; readonly gpu: number };
		readonly limits: { readonly cpu: number; readonly gpu: number };
		readonly reservations: number;
		readonly refusals: number;
		readonly overruns: number;
		readonly releaseClearedResident: boolean;
		readonly releaseClearedStaging: boolean;
		readonly releasedGetRhs: { readonly ok: boolean; readonly reason?: string };
		readonly releasedGetPages: { readonly ok: boolean; readonly reason?: string };
		readonly liveHandlesAfterDispose: number;
		readonly residentHoldingsAfterDispose: number;
		readonly usedAfterDispose: { readonly cpu: number; readonly gpu: number };
	};
};

async function runStage3aV1PipelineCore() {
	const fixture = await buildRealFixture();
	const { client, hosts, capacity, ownership } = makeHarness(fixture);
	const ack = await client.installSnapshot(installInput(fixture));
	if (!ack.ok) throw new Error(`snapshot install refused: ${ack.reason}`);
	const first = client.requestMilestone({
		snapshotId: 'snap-g4-3a',
		token: tokenFor(fixture),
	});
	const firstResult = await first.promise;
	if (!firstResult.decoded.ok) throw new Error(`first milestone failed: ${firstResult.decoded.reason}`);
	client.release(firstResult.leases);
	await flushMicrotasks();
	const second = client.requestMilestone({
		snapshotId: 'snap-g4-3a',
		token: tokenFor(fixture),
	});
	const pagesResult = await second.promise;
	if (!pagesResult.decoded.ok)
		throw new Error(`second milestone failed: ${JSON.stringify(pagesResult.decoded)}`);
	const staged = createCausticPageStaging({
		capacity,
		ownership,
		snapshot: fixture.snapshot,
		pages: pagesResult.pages.map((page) => page.bytes),
	});
	if (!staged.ok) throw new Error(`page staging refused: ${staged.message}`);
	const staging = staged.staging;
	client.release(pagesResult.leases);
	await flushMicrotasks();

	const ordinary = await runD1(fixture);
	if (ordinary.quality !== 'qualified') throw new Error(`ordinary quality ${ordinary.quality}`);
	const bindingByKey = new Map(fixture.built.patchBindings.map((binding) => [binding.patchKey, binding]));
	const patches = ordinary.patches.keys.map((key, index) => {
		const binding = bindingByKey.get(key);
		if (!binding) throw new Error(`D1 patch ${key} has no V1 binding`);
		const area = ordinary.patches.area[index]!;
		return {
			key,
			domain: '',
			path: binding.path,
			range: binding.range,
			side: binding.side,
			material: binding.material,
			area,
			centroid: [0, 0, 0] as [number, number, number],
			normal: [
				binding.frame.normal[0]!,
				binding.frame.normal[1]!,
				binding.frame.normal[2]!,
			] as [number, number, number],
			triangles: Float64Array.from(binding.triangles),
			normals: new Float64Array(0),
			faces: new Int32Array(0),
			cdf: new Float64Array(0),
			covered: false,
		};
	});
	const set = {
		patches,
		occurrences: new Map(),
		index: new Map(patches.map((patch, index) => [patch.key, index])),
		contacts: new Map(),
		h: 1,
	};
	const identity = {
		snapshotKey: acceptedSnapshotKey(fixture.snapshot),
		partitionGeneration: fixture.built.mesh.partitionGeneration,
		coverageRevision: fixture.snapshot.coverage.revision,
		contactRevision: fixture.snapshot.coverage.contactRevision,
		basisKey: basisLayoutKey(fixture.layout),
	};
	const pageRead = staging.getPages();
	if (!pageRead.ok) throw new Error(`staged pages unavailable: ${pageRead.reason}`);
	const decodedWitness = staging.decode();
	if (!decodedWitness.ok)
		throw new Error(`decoded witness unavailable: ${decodedWitness.reason}`);
	const witnessField = makeRgbField(fixture.built.mesh, decodedWitness.valuesByCell, {
		status: 'measured',
		basisKey: identity.basisKey,
	});
	const fieldKey = pagesResult.header.support[0]!;
	const rhsResult = buildCausticQOnlyRhsFromPackedPages({
		pages: pageRead.pages,
		mesh: fixture.built.mesh,
		set,
		bindings: fixture.built.patchBindings,
		reflectance: fixture.materialReflectance,
		identity,
		expected: identity,
		expectedFieldKey: fieldKey,
		expectedChannelUnits: ['rgb', 'rgb', 'rgb'],
		sourceUnits: fixture.snapshot.units.source,
		expectedSourceUnits: fixture.snapshot.units.source,
		fieldStatus: 'measured',
		collapsedHistoryFraction: 0,
		maxInheritedCountFraction: 0,
	});
	if (!rhsResult.ok)
		throw new Error(`Stage 3a RHS withheld: ${rhsResult.reason}: ${rhsResult.message}`);
	const resident = createCausticRhsResident({
		capacity,
		ownership,
		snapshot: fixture.snapshot,
		result: rhsResult,
	});
	if (!resident.ok) throw new Error(`caustic resident refused: ${resident.message}`);
	const request = causticRhsToDiffuseRequest(rhsResult, {
		bytes: resident.resident.reservedBytes,
		isLive: () => resident.resident.isLive(),
	});
	const usedWhileHeld = capacity.stats().used;
	const combined = await runD1(fixture, request);
	if (combined.quality !== 'qualified')
		throw new Error(`combined quality ${combined.quality}: ${combined.labels.join(',')}`);
	const worldRead = buildCausticWorldReadback({ ordinary, combined, identity });
	const labRead = buildCausticLabReadback({ ordinary, combined, identity });
	if (!worldRead.ok) throw new Error(`world readback failed: ${worldRead.reason}`);
	if (!labRead.ok) throw new Error(`lab readback failed: ${labRead.reason}`);
	let maxCausticTotal = 0;
	let maxCausticBounce = 0;
	for (let i = 0; i < combined.patches.b.length; i++) {
		maxCausticTotal = Math.max(
			maxCausticTotal,
			Math.abs(worldRead.readback.caustic.patches!.total[i]!),
		);
		maxCausticBounce = Math.max(
			maxCausticBounce,
			Math.abs(worldRead.readback.caustic.patches!.bounce[i]!),
		);
	}
	let maxReceiverCausticTotal = 0;
	for (const value of worldRead.readback.caustic.receivers.total ?? [])
		maxReceiverCausticTotal = Math.max(maxReceiverCausticTotal, Math.abs(value));
	const rhsTotal = [0, 0, 0];
	const rhsIncidentTotal = [0, 0, 0];
	for (let i = 0; i < set.patches.length; i++)
		for (let channel = 0; channel < 3; channel++) {
			rhsTotal[channel]! += set.patches[i]!.area * rhsResult.rhs[i * 3 + channel]!;
			rhsIncidentTotal[channel]! +=
				set.patches[i]!.area * rhsResult.incident[i * 3 + channel]!;
		}
	const residentLedgerHeld = resident.resident.getStatus().ledgerBytes;
	const stagingLedgerHeld = staging.getStatus().ledgerBytes;
	const d1Memory = combined.work.memory;
	if (!d1Memory) throw new Error('missing D1 memory ledger');
	const peak = capacity.stats().peak;
	const limits = capacity.stats().limits;
	const releaseResident = ownership.releaseResident(resident.resident.handle);
	if (!releaseResident.ok) throw new Error(`resident release failed: ${releaseResident.reason}`);
	const releaseStaging = ownership.releaseResident(staging.handle);
	if (!releaseStaging.ok) throw new Error(`staging release failed: ${releaseStaging.reason}`);
	const releasedGetRhs = resident.resident.getRhs();
	const releasedGetPages = staging.getPages();
	client.dispose();
	for (const host of hosts) host.dispose();
	await flushMicrotasks();
	const stats = capacity.stats();
	const metrics: Stage3aPipelineMetrics = {
		cells: fixture.leaves.length,
		patches: set.patches.length,
		pages: pagesResult.pages.length,
		fieldKey,
		rhsStatus: rhsResult.status,
		rhsLabels: [...rhsResult.provenance.labels],
		rhsTotal,
		rhsIncidentTotal,
		rhsAreaUncertaintyM2: rhsResult.provenance.areaUncertaintyM2,
		rhsProductFluxRelativeError: rhsResult.provenance.productFluxRelativeError
			? [...rhsResult.provenance.productFluxRelativeError]
			: null,
		rhsTotalFluxRelativeError: rhsResult.provenance.totalFluxRelativeError
			? [...rhsResult.provenance.totalFluxRelativeError]
			: null,
		combinedStatus: combined.status,
		combinedQuality: combined.quality,
		combinedLabels: [...combined.labels],
		solve: {
			residual: combined.solve.residual,
			bound: combined.solve.bound,
			contraction: combined.solve.q,
			status: combined.solve.status,
		},
		d1Memory: {
			caustic: d1Memory.caustic,
			retained: d1Memory.retained,
			peak: d1Memory.peak,
			retainedBytes: combined.work.retainedBytes,
		},
		causticReadback: {
			worldQualified: worldRead.readback.qualified,
			labDomain: labRead.readback.domain,
			causticStatus: worldRead.readback.causticStatus,
			maxCausticTotal,
			maxCausticBounce,
			maxReceiverCausticTotal,
			certificateKind: worldRead.readback.provenance.d1Certificate.kind,
		},
		memory: {
			residentBytes: resident.resident.reservedBytes,
			stagingBytes: staging.reservedBytes,
			residentLedgerBytes: residentLedgerHeld,
			stagingLedgerBytes: stagingLedgerHeld,
			usedWhileHeld,
			peak,
			limits,
			reservations: stats.reservations,
			refusals: stats.refusals,
			overruns: stats.overruns,
			releaseClearedResident: resident.resident.getStatus().typedArrayBytes === 0,
			releaseClearedStaging: staging.getStatus().typedArrayBytes === 0,
			releasedGetRhs: releasedGetRhs.ok
				? { ok: true }
				: { ok: false, reason: releasedGetRhs.reason },
			releasedGetPages: releasedGetPages.ok
				? { ok: true }
				: { ok: false, reason: releasedGetPages.reason },
			liveHandlesAfterDispose: client.stats().liveHandles,
			residentHoldingsAfterDispose: ownership.getStatus().residentHoldingCount,
			usedAfterDispose: stats.used,
		},
	};
	return {
		metrics,
		witness: {
			readback: worldRead.readback,
			field: witnessField,
			mesh: fixture.built.mesh,
			bindings: fixture.built.patchBindings,
			world: fixture.world,
			identity,
			reflectance: fixture.materialReflectance,
		},
	};
}

export async function runStage3aV1Pipeline(): Promise<Stage3aPipelineMetrics> {
	return (await runStage3aV1PipelineCore()).metrics;
}

export async function runStage3aV1PipelineWitness() {
	return runStage3aV1PipelineCore();
}
