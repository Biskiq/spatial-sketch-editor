/**
 * D4 · repeated assembly planning, byte-bounded prototype rows and shared
 * physical transport. Each case owns one independent failure mode: plan
 * eligibility, cache accounting, shared geometry, engine reuse/fallback and
 * the refinement memory ceiling.
 */
import { describe, expect, it } from 'vitest';
import { BackSide, BoxGeometry, FrontSide, Group, Mesh, MeshLambertMaterial, PlaneGeometry, type Object3D, type Side } from 'three';
import type { RuntimeScene, SceneFormEntity } from '@portfolio/project-model/scene';
import type { ObjectDefinition } from '@portfolio/project-model/scene-planning';
import { buildOpticalMeshBVH, createOpticalBvhComputeData, measureOpticalBvhLayout } from '$lib/render/bvh-adapter';
import { createAssemblyDrawRoots } from '$lib/render/scene-assembly-draw-roots';
import { sceneDrawSubjects } from '$lib/render/scene-draw-subjects';
import { bindAssemblyPlan, planAssemblies } from '$lib/render/diffuse/assemblies';
import { allocatedSlot, AssemblyRowCache, BYTES_PER_RAY, SLOT_OVERHEAD, TABLE_OVERHEAD, tableBytes, type PrototypeTable } from '$lib/render/diffuse/assembly-cache';
import { DiffuseEngine, type DiffuseRequest, type DiffuseResult } from '$lib/render/diffuse/engine';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import { DEFAULT_OPTIONS, type DiffuseOptions, type DiffuseSources, type Receiver, type Rgb } from '$lib/render/diffuse/types';
import { occurrencePath } from '$lib/render/optics/capture';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import { lambert, sealedRoom } from './fixtures';
import { opticalWorld } from './world';

type Vec3 = [number, number, number];
type BayOptions = { bays: { position: Vec3; size?: Vec3; color?: Rgb | number; rotationY?: number; scale?: Vec3 }[]; shelf?: { center: Vec3; size: Vec3 } };

function colorMaterial(color: Rgb | number, side: Side = FrontSide): MeshLambertMaterial {
	const material = new MeshLambertMaterial({ side });
	if (Array.isArray(color)) material.color.setRGB(...color);
	else material.color.setRGB(color, color, color);
	return material;
}

function bayWorld(options: BayOptions) {
	const room: Vec3 = [4, 3, 4];
	const roots: Object3D[] = [sealedRoom(room, lambert(0.48, BackSide))];
	if (options.shelf) {
		const shelf = new Mesh(new BoxGeometry(...options.shelf.size), colorMaterial(0.35, FrontSide));
		shelf.position.set(...options.shelf.center);
		roots.push(shelf);
	}
	const bays = options.bays.map((bay, index) => {
		const material = colorMaterial(bay.color ?? 0.72, FrontSide);
		const mesh = new Mesh(new BoxGeometry(...(bay.size ?? [0.6, 0.4, 0.3])), material);
		mesh.position.set(...bay.position);
		if (bay.rotationY) mesh.rotation.y = bay.rotationY;
		if (bay.scale) mesh.scale.set(...bay.scale);
		mesh.userData.sceneRepeatIdentity = { definitionKey: 'd4-definition-bay', memberId: 'bay-body', repeatId: 'd4-repeat-bay', ordinal: index };
		mesh.userData.sceneComponentId = 'bay-body';
		roots.push(mesh);
		return { mesh, material };
	});
	const world = opticalWorld(roots);
	const sources: DiffuseSources = { sky: null, lights: [{ kind: 'point', key: 'd4-point', position: [1.1, 2.25, 1.2], intensity: [90, 84, 78] }], key: 'd4-point' };
	return { ...world, bays, sources };
}

function cavityWorld(options: { count: number }) {
	const cols = Math.ceil(Math.sqrt(options.count)), spacing = 1.35, side = 0.9, depth = 0.9;
	const span = Math.max(5, cols * spacing + 2);
	const room: Vec3 = [span, 3, span];
	const roots: Object3D[] = [sealedRoom(room, lambert(0.45, BackSide))];
	const base = new PlaneGeometry(side, side), deep = new PlaneGeometry(side, depth);
	const panels = [['back', [0, 0, -depth / 2], [0, 0, 0], false], ['left', [-side / 2, 0, 0], [0, Math.PI / 2, 0], true], ['right', [side / 2, 0, 0], [0, -Math.PI / 2, 0], true], ['bottom', [0, -side / 2, 0], [-Math.PI / 2, 0, 0], true], ['top', [0, side / 2, 0], [Math.PI / 2, 0, 0], true]] as const;
	const assemblies = Array.from({ length: options.count }, (_, i) => {
		const cx = room[0] / 2 - ((cols - 1) * spacing) / 2 + (i % cols) * spacing;
		const cz = room[2] / 2 - ((cols - 1) * spacing) / 2 + Math.floor(i / cols) * spacing;
		const group = new Group();
		group.position.set(cx, 1.55, cz);
		const material = colorMaterial(0.72, FrontSide);
		const members = panels.map(([id, pos, rot, isDeep]) => {
			const geometry = (isDeep ? deep : base).clone().rotateX(rot[0]).rotateY(rot[1]).rotateZ(rot[2]);
			const mesh = new Mesh(geometry, material);
			mesh.position.set(pos[0], pos[1], pos[2]);
			mesh.userData.sceneComponentId = `cavity-${i}-${id}`;
			mesh.userData.sceneRepeatIdentity = { definitionKey: 'd4-cavity', memberId: id, repeatId: null, ordinal: null, placementId: `cavity-${i}` };
			group.add(mesh);
			return { id, mesh, material };
		});
		roots.push(group);
		return { id: `cavity-${i}`, group, panels: members, material };
	});
	const world = opticalWorld(roots);
	const sources: DiffuseSources = { sky: null, lights: [{ kind: 'point', key: 'd4-cavity-point', position: [room[0] * 0.4, 2.4, room[2] * 0.4], intensity: [100, 95, 88] }], key: 'd4-cavity-point' };
	return { ...world, assemblies, sources };
}

function coupledPairWorld() {
	const gap = 0.6, side = 0.8;
	const roots: Object3D[] = [];
	const material = colorMaterial(0.72, FrontSide);
	for (let i = 0; i < 4; i++) {
		const group = new Group();
		group.position.set(1 + (i % 2) * 1.35, 1.5, 1 + Math.floor(i / 2) * 1.35);
		for (const [memberId, x, ry] of [['a', -gap / 2, Math.PI / 2], ['b', gap / 2, -Math.PI / 2]] as const) {
			const mesh = new Mesh(new PlaneGeometry(side, side).rotateY(ry), material);
			mesh.position.x = x;
			mesh.userData.sceneComponentId = `p-${i}-${memberId}`;
			mesh.userData.sceneRepeatIdentity = { definitionKey: 'two', memberId, repeatId: null, ordinal: null, placementId: `p-${i}` };
			group.add(mesh);
		}
		roots.push(group);
	}
	const world = opticalWorld(roots);
	const sources: DiffuseSources = { sky: null, lights: [{ kind: 'point', key: 'd4-pair-point', position: [2.5, 2.4, 2.5], intensity: [100, 95, 88] }], key: 'd4-pair-point' };
	return { ...world, sources };
}

const baseOptions = (extra: Partial<DiffuseOptions> = {}): Partial<DiffuseOptions> => ({ patch: 0.5, rays: 64, maxRays: 64, assemblyCageMargin: 0.02, tolerance: 1e-5, ...extra });
const positions4: Vec3[] = [[1.1, 1.4, 1.1], [2.2, 1.4, 1.1], [1.1, 1.4, 2.2], [2.2, 1.4, 2.2]];
type RunnableWorld = Pick<ReturnType<typeof bayWorld>, 'scene' | 'reflectance' | 'sources' | 'take'>;

async function runInstalled(world: RunnableWorld, options: Partial<DiffuseOptions>, request: { receivers?: Receiver[]; gatherRays?: number; changes?: DiffuseRequest['changes'] } = {}): Promise<DiffuseResult> {
	return (await new DiffuseEngine(options).update(world.scene, { reflectance: world.reflectance(), sources: world.sources, receivers: request.receivers ?? [], changes: request.changes ?? world.take(), gatherRays: request.gatherRays ?? 0 })) as DiffuseResult;
}

function boundPlan(world: Pick<ReturnType<typeof bayWorld>, 'scene' | 'take'>, options: Partial<DiffuseOptions>, extra: { hasInternalSource?: (box: { min: Vec3; max: Vec3 }) => boolean } = {}) {
	const mode = options.assemblies === 'off' ? 'off' : (options.assemblies ?? 'shared');
	const plan = planAssemblies(world.scene, { mode, minInstances: options.assemblyMinInstances ?? 16, cageMargin: options.assemblyCageMargin ?? 0.04, ...(extra.hasInternalSource ? { hasInternalSource: extra.hasInternalSource as never } : {}) });
	const { set } = buildPatchSet(world.scene, options.patch ?? 0.5, null, world.take(), plan.localFrames);
	return bindAssemblyPlan(plan, set, world.scene);
}

function planStats(plan: ReturnType<typeof bindAssemblyPlan>) {
	const groups = plan.groups.filter((group) => group.eligible.length > 0);
	return { groups: groups.length, instances: groups.reduce((sum, group) => sum + group.eligibleInstances.length, 0), promoted: groups.reduce((sum, group) => sum + group.eligible.length, 0), localPatches: groups.reduce((sum, group) => sum + group.eligibleInstances.length * group.localPatches, 0), localPatchesUnique: groups.reduce((sum, group) => sum + group.localPatches, 0), excluded: plan.groups.flatMap((group) => [...group.excluded.entries()]) };
}

function assemblyOf(result: DiffuseResult) {
	const stats = result.work.assembly;
	expect(stats?.arm).toBe('shared');
	return stats!;
}

function expectPhysicalCertificate(result: DiffuseResult) {
	const certificate = result.work.assembly?.certificate;
	expect(certificate).toMatchObject({ kind: 'd1-physical', status: result.status, residual: result.solve.residual, bound: result.solve.bound, contraction: result.solve.q });
	expect(Number.isFinite(certificate!.residual) && Number.isFinite(certificate!.bound)).toBe(true);
}

function occurrenceMean(result: DiffuseResult, path: string): Vec3 {
	let r = 0, g = 0, b = 0, area = 0;
	for (let i = 0; i < result.patches.keys.length; i++) {
		if (!result.patches.keys[i]!.startsWith(`${path}|`)) continue;
		const a = result.patches.area[i]!;
		r += result.patches.b[i * 3]! * a; g += result.patches.b[i * 3 + 1]! * a; b += result.patches.b[i * 3 + 2]! * a; area += a;
	}
	return [r / Math.max(area, 1e-30), g / Math.max(area, 1e-30), b / Math.max(area, 1e-30)];
}

function relativePatchDifference(a: DiffuseResult, b: DiffuseResult): number {
	const index = new Map(b.patches.keys.map((key, i) => [key, i]));
	let diff = 0, base = 0;
	for (let i = 0; i < a.patches.keys.length; i++) {
		const j = index.get(a.patches.keys[i]!);
		if (j === undefined) throw new Error(`patch key missing: ${a.patches.keys[i]}`);
		for (let c = 0; c < 3; c++) {
			const av = a.patches.b[i * 3 + c]!, bv = b.patches.b[j * 3 + c]!;
			diff += (av - bv) ** 2; base += bv ** 2;
		}
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

function relativeReceiverDifference(a: DiffuseResult, b: DiffuseResult, receivers: number): number {
	let diff = 0, base = 0;
	for (let i = 0; i < receivers * 3; i++) {
		const av = a.receivers.direct[i]! + a.receivers.sky[i]! + a.receivers.bounceOne[i]! + a.receivers.remaining[i]!;
		const bv = b.receivers.direct[i]! + b.receivers.sky[i]! + b.receivers.bounceOne[i]! + b.receivers.remaining[i]!;
		diff += (av - bv) ** 2; base += bv ** 2;
	}
	return Math.sqrt(diff / Math.max(base, 1e-30));
}

function table(key: string): PrototypeTable {
	const slot = allocatedSlot(0);
	slot.target = new Int32Array(176);
	const prototype: PrototypeTable = { key, localPatches: 0, patches: [], slots: [slot], bytes: () => tableBytes(prototype) };
	return prototype;
}

function boxForm(width: number, height: number, depth: number): SceneFormEntity['form'] {
	const hw = width / 2, hd = depth / 2;
	return { generator: { kind: 'extrude', plane: 'plan', extent: height, holes: [], outline: [{ key: 1, u: -hw, v: -hd, smooth: false }, { key: 2, u: hw, v: -hd, smooth: false }, { key: 3, u: hw, v: hd, smooth: false }, { key: 4, u: -hw, v: hd, smooth: false }] }, scale: [1, 1, 1], nextKey: 5 };
}

describe('D4 assembly planning', () => {
	it('groups rigid and multi-member placements, splits content, excludes mismatches and applies thresholds', async () => {
		const colors: Rgb[] = [[0.8, 0.2, 0.1], [0.1, 0.8, 0.2], [0.2, 0.1, 0.8], [0.7, 0.7, 0.2]];
		const bay = bayWorld({ bays: positions4.map((position, i) => ({ position, rotationY: [0, 0.4, -0.7, 1.1][i]!, color: colors[i]! })) });
		await bay.install();
		const bayPlan = boundPlan(bay, baseOptions({ assemblies: 'shared' }));
		expect(planStats(bayPlan)).toMatchObject({ groups: 1, instances: 4, promoted: 4, localPatches: 24, localPatchesUnique: 6, excluded: [] });

		const base = cavityWorld({ count: 4 });
		await base.install();
		const basePlan = boundPlan(base, baseOptions({ assemblies: 'shared' }));
		expect(planStats(basePlan)).toMatchObject({ groups: 1, instances: 4, promoted: 20, excluded: [] });

		const split = cavityWorld({ count: 4 });
		await split.install();
		const panel = split.assemblies[0]!.panels[0]!.mesh;
		panel.geometry = (panel.geometry as PlaneGeometry).clone().scale(1.1, 1.1, 1);
		panel.geometry.computeVertexNormals();
		await split.install();
		expect(planStats(boundPlan(split, baseOptions({ assemblies: 'shared' })))).toMatchObject({ groups: 2, instances: 4, promoted: 20 });

		const layout = cavityWorld({ count: 4 });
		await layout.install();
		layout.assemblies[0]!.panels[0]!.mesh.position.z += 0.2;
		await layout.install();
		const layoutStats = planStats(boundPlan(layout, baseOptions({ assemblies: 'shared' })));
		expect(layoutStats).toMatchObject({ groups: 1, instances: 3, promoted: 15 });
		expect(layoutStats.excluded).toHaveLength(5);
		expect(layoutStats.excluded.every(([, reason]) => reason.startsWith('layout-mismatch'))).toBe(true);

		const shelf = bayWorld({ bays: positions4.map((position) => ({ position })), shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] } });
		await shelf.install();
		const shelfStats = planStats(boundPlan(shelf, baseOptions({ assemblies: 'shared' })));
		expect(shelfStats.promoted).toBe(3);
		expect(shelfStats.excluded[0]![1]).toMatch(/^cage-intersected/);

		const light: Vec3 = [1.1, 1.61, 1.1];
		const internal = bayWorld({ bays: positions4.map((position) => ({ position })) });
		await internal.install();
		const internalStats = planStats(boundPlan(internal, baseOptions({ assemblies: 'shared' }), { hasInternalSource: (box) => box.min.every((v, axis) => light[axis]! >= v) && box.max.every((v, axis) => light[axis]! <= v) }));
		expect(internalStats.promoted).toBe(3);
		expect(internalStats.excluded.some(([, reason]) => reason.startsWith('internal-source'))).toBe(true);

		const nonRigid = bayWorld({ bays: positions4.map((position, i) => ({ position, ...(i === 0 ? { scale: [1, 1, 1.4] as Vec3 } : {}) })) });
		await nonRigid.install();
		const nonRigidStats = planStats(boundPlan(nonRigid, baseOptions({ assemblies: 'shared' })));
		expect(nonRigidStats.promoted).toBe(3);
		expect(nonRigidStats.excluded.some(([, reason]) => reason.startsWith('non-rigid'))).toBe(true);

		const plain = bayWorld({ bays: positions4.map((position) => ({ position })) });
		await plain.install();
		expect(planStats(boundPlan(plain, baseOptions({ assemblies: 'auto' }))).promoted).toBe(0);
		expect(planStats(boundPlan(plain, baseOptions({ assemblies: 'auto', assemblyMinInstances: 4 }))).promoted).toBe(4);
		const four = cavityWorld({ count: 4 });
		await four.install();
		expect(planStats(boundPlan(four, baseOptions({ assemblies: 'auto' }))).promoted).toBe(0);
		expect(planStats(boundPlan(four, baseOptions({ assemblies: 'auto', assemblyMinInstances: 4 })))).toMatchObject({ instances: 4, promoted: 20 });
	});
});

describe('D4 assembly cache accounting', () => {
	it('accounts exact bytes, refuses over-budget reserves, evicts LRU and retains pinned live bytes', () => {
		const prototype = table('a');
		expect(tableBytes(prototype)).toBe(1024);
		const cache = new AssemblyRowCache(4096);
		cache.beginUpdate();
		expect(cache.prepare(new Set(['a']), new Map([['a', 3000]]), 1500)).toBe(false);
		expect(cache.prepare(new Set(['a']), new Map([['a', 3000]]), 1000)).toBe(true);
		expect(cache.insert(prototype, 3000)).toBe(true);
		cache.observe(1000);
		expect(cache.stats()).toMatchObject({ retainedBytes: 1024, peakBytes: 2024, overBudget: false });

		const capacity = 32;
		const slot = allocatedSlot(capacity);
		slot.count = 16;
		const preallocated: PrototypeTable = { key: 'pre', localPatches: 1, patches: [], slots: [slot], bytes: () => tableBytes(preallocated) };
		const exact = TABLE_OVERHEAD + BYTES_PER_RAY * capacity + SLOT_OVERHEAD;
		expect(tableBytes(preallocated)).toBe(exact);
		const refused = new AssemblyRowCache(exact - 1);
		refused.beginUpdate();
		expect(refused.prepare(new Set(['pre']), new Map([['pre', exact]]), 0)).toBe(false);
		const accepted = new AssemblyRowCache(exact);
		accepted.beginUpdate();
		expect(accepted.prepare(new Set(['pre']), new Map([['pre', exact]]), 0)).toBe(true);
		expect(accepted.insert(preallocated, exact)).toBe(true);
		accepted.observe(0);

		const lru = new AssemblyRowCache(3000);
		lru.beginUpdate();
		expect(lru.prepare(new Set(['a']), new Map([['a', 1500]]), 500)).toBe(true);
		expect(lru.insert(table('a'), 1500)).toBe(true);
		expect(lru.prepare(new Set(['b']), new Map([['b', 1500]]), 500)).toBe(true);
		expect(lru.stats().evictions).toBe(1);
		expect(lru.insert(table('b'), 1500)).toBe(true);
		lru.observe(500);
		expect(lru.stats()).toMatchObject({ retainedBytes: 1024, evictedLiveBytes: 0, overBudget: false });

		const pinned = new AssemblyRowCache(100_000);
		pinned.beginUpdate();
		expect(pinned.prepare(new Set(['a']), new Map([['a', 2048]]), 512)).toBe(true);
		expect(pinned.insert(table('a'), 2048)).toBe(true);
		expect(pinned.pin('a')).not.toBeNull();
		pinned.observe(512);
		pinned.clear();
		expect(pinned.stats()).toMatchObject({ retainedBytes: 0, evictedLiveBytes: 1024, liveBytes: 1024, evictedLiveEvents: 1, peakBytes: 1536 });
		expect(pinned.pin('a')).not.toBeNull();
		pinned.unpin('a');
		expect(pinned.stats().evictedLiveBytes).toBe(1024);
		pinned.unpin('a');
		expect(pinned.stats()).toMatchObject({ evictedLiveBytes: 0, liveBytes: 0, overBudget: false });
	});
});

describe('D4 shared geometry baseline', () => {
	it('packs one shared BVH/index/attribute block and omits uploads on repeat placements and rigid moves', async () => {
		const makeGeometry = () => { const geometry = new BoxGeometry(0.6, 0.4, 0.3); geometry.boundsTree = buildOpticalMeshBVH(geometry, { targetLeafSize: 1 }); return geometry; };
		const makeLayout = async (sharedGeometry: boolean) => {
			const shared = sharedGeometry ? makeGeometry() : null;
			const meshes = positions4.map((position, i) => {
				const geometry = shared ?? makeGeometry();
				const material = new MeshLambertMaterial();
				material.color.setRGB(0.8, 0.1 + i * 0.2, 0.2);
				const mesh = new Mesh(geometry, material);
				mesh.position.set(...position);
				mesh.updateMatrixWorld(true);
				return mesh;
			});
			const data = await createOpticalBvhComputeData(meshes, { autogenerateBvh: false });
			await data.update();
			const layout = measureOpticalBvhLayout(data);
			const info = data.getAllObjectInfo().map((entry) => ({ indexOffset: entry.indexOffset, attributesOffset: entry.attributesOffset, primitiveCount: entry.primitiveCount }));
			data.dispose();
			return { layout, info };
		};
		const shared = await makeLayout(true);
		const distinct = await makeLayout(false);
		expect(shared.layout.geometryBytes).toBeLessThan(distinct.layout.geometryBytes);
		expect(shared.info.every((entry) => entry.indexOffset === shared.info[0]!.indexOffset)).toBe(true);
		expect(shared.info.every((entry) => entry.attributesOffset === shared.info[0]!.attributesOffset)).toBe(true);
		expect(new Set(distinct.info.map((entry) => entry.indexOffset)).size).toBeGreaterThan(1);

		const colors: Rgb[] = positions4.map((_, i) => [0.8, 0.1 + i * 0.2, 0.2]);
		const one = bayWorld({ bays: [{ position: [0.65, 1.4, 0.65], color: colors[0]! }] });
		const many = bayWorld({ bays: positions4.map((position, i) => ({ position, color: colors[i]! })) });
		const oneInstall = await one.install();
		const manyInstall = await many.install();
		expect(manyInstall.work.meshInstalls).toBe(oneInstall.work.meshInstalls);
		expect(manyInstall.work.geometryBytes).toBe(oneInstall.work.geometryBytes);
		const before = manyInstall.work;
		many.bays[0]!.mesh.position.set(0.7, 1.4, 0.7);
		const moved = await many.install();
		expect(moved.work.meshInstalls).toBe(0);
		expect(moved.work.meshUploadBytes).toBe(0);
		expect(moved.work.geometryBytes).toBe(before.geometryBytes);
		expect(moved.work.blasBuilds).toBe(0);
	});
});

describe('D4 shared prototype-row engine', () => {
	it('keeps physical accuracy, closure, distinct bay illumination and receiver return', async () => {
		const receiptReceivers: Receiver[] = [{ position: [1.65, 0.01, 3.1], normal: [0, 1, 0] }, { position: [3.3, 1.2, 1.5], normal: [-1, 0, 0] }];
		const spec: BayOptions = { bays: positions4.map((position) => ({ position })) };
		const sharedWorld = bayWorld(spec);
		const offWorld = bayWorld(spec);
		await sharedWorld.install();
		await offWorld.install();
		const shared = await runInstalled(sharedWorld, baseOptions({ assemblies: 'shared', rays: 16, maxRays: 16 }), { receivers: receiptReceivers, gatherRays: 16 });
		const off = await runInstalled(offWorld, baseOptions({ assemblies: 'off', rays: 16, maxRays: 16 }), { receivers: receiptReceivers, gatherRays: 16 });
		const stats = assemblyOf(shared);
		expect(stats).toMatchObject({ accepted: true, fallbackReason: null, groups: 1, instances: 4, promoted: 4, tableMisses: 1, tableHits: 0, localPatchesUnique: 6 });
		expect(stats.cacheBytes).toBeGreaterThan(0);
		expect(stats.cacheBytes).toBe(shared.work.memory!.assembly);
		expect(stats.prototypeRays).toBeGreaterThan(0);
		expectPhysicalCertificate(shared);
		expect(off.work.assembly).toBeNull();
		expect(shared.labels).not.toContain('assembly-fallback');
		const paths = sharedWorld.bays.map(({ mesh }) => occurrencePath(mesh).path);
		const means = paths.map((path) => occurrenceMean(shared, path));
		for (const mean of means) expect(mean.every(Number.isFinite) && mean.some((value) => value > 0)).toBe(true);
		const reds = means.map((mean) => mean[0]);
		expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(0.005);
		expect(relativePatchDifference(shared, off)).toBeLessThan(0.18);
		expect(relativeReceiverDifference(shared, off, receiptReceivers.length)).toBeLessThan(0.15);
		for (let i = 0; i < receiptReceivers.length * 3; i++) expect(shared.receivers.direct[i]!).toBeCloseTo(off.receivers.direct[i]!, 9);
	});

	it('keeps chord attenuation on rays a shared assembly casts through a dielectric', async () => {
		// The lamp lights the floor; the bays above see it only through dark glass.
		const world = async () => {
			const bays = positions4.map((position, index) => {
				const mesh = new Mesh(new BoxGeometry(0.6, 0.4, 0.3), colorMaterial(0.72, FrontSide));
				mesh.position.set(...position);
				mesh.userData.sceneRepeatIdentity = { definitionKey: 'd4-definition-bay', memberId: 'bay-body', repeatId: 'd4-repeat-bay', ordinal: index };
				mesh.userData.sceneComponentId = 'bay-body';
				return mesh;
			});
			const slab = new Mesh(new BoxGeometry(3.9, 0.1, 3.9), createOpticalSolidMaterial({ transmittance: [0.2, 0.2, 0.2], distance: 0.1, refraction: { kind: 'constant', ior: 1.5 }, roughness: 0 }));
			slab.position.set(2, 0.8, 2);
			const made = opticalWorld([sealedRoom([4, 3, 4], lambert(0.48, BackSide)), slab, ...bays]);
			await made.install();
			const sources: DiffuseSources = { sky: null, lights: [{ kind: 'point', key: 'd4-low-point', position: [2, 0.4, 2], intensity: [90, 84, 78] }], key: 'd4-low-point' };
			return { ...made, bays, sources };
		};
		const sharedWorld = await world();
		const offWorld = await world();
		const shared = await runInstalled(sharedWorld, baseOptions({ assemblies: 'shared', rays: 64, maxRays: 64 }));
		const off = await runInstalled(offWorld, baseOptions({ assemblies: 'off', rays: 64, maxRays: 64 }));
		expect(assemblyOf(shared)).toMatchObject({ accepted: true, fallbackReason: null, promoted: 4 });
		const mean = (result: DiffuseResult, bays: Mesh[]) => bays.reduce((sum, mesh) => sum + occurrenceMean(result, occurrencePath(mesh).path)[0], 0) / bays.length;
		const reference = mean(off, offWorld.bays);
		expect(reference).toBeGreaterThan(0);
		expect(Math.abs(mean(shared, sharedWorld.bays) / reference - 1)).toBeLessThan(0.2);
	});

	it('groups native S2 definition placements into one assembly group', async () => {
		const definition: ObjectDefinition = { components: [], parameters: [], bindings: [], repeats: [{ id: 'rep-0', name: 'Slat', template: { rotation: [0, 0, 0], leaf: { kind: 'form', form: boxForm(0.4, 0.8, 0.4), materialId: 'wood-oak-veneer', castShadow: true, receiveShadow: true } }, origin: [0, 0.8, 0], axis: 'x', spacing: 0.7, members: [{ id: 'slat-0', suppressed: false }] }] };
		const positions: Vec3[] = [[1.0, 0, 1.0]];
		const scene: RuntimeScene = { textures: [], materials: [], objects: [], entities: positions.map((position, i) => ({ kind: 'assembly', id: `assembly-${i}`, name: `Assembly ${i}`, position, rotation: [0, 0, 0], definitionId: 'def-1', definitionRevision: 'rev-1' })), objectDefinitions: new Map(positions.map((_, i) => [`assembly-${i}`, definition])) };
		const container = new Group();
		const drawRoots = createAssemblyDrawRoots(container);
		const material = new MeshLambertMaterial({ side: FrontSide });
		material.color.setRGB(0.72, 0.72, 0.72);
		for (const subject of sceneDrawSubjects(scene)) {
			const component = subject.component!, entity = subject.entity as SceneFormEntity, part = new Group(), mesh = new Mesh(new BoxGeometry(0.4, 0.8, 0.4), material);
			mesh.position.set(entity.position[0], entity.position[1], entity.position[2]);
			part.add(mesh); drawRoots.attach(component, part, mesh);
		}
		const world = opticalWorld([container]);
		await world.install();
		const repeatIdentities = [...world.scene.occurrences.values()].map((occurrence) => occurrence.record.repeat).filter((repeat) => repeat !== undefined);
		expect(repeatIdentities).toHaveLength(1);
		expect(repeatIdentities[0]).toMatchObject({ repeatId: 'rep-0', memberId: 'slat-0' });
		expect(planStats(boundPlan(world, baseOptions({ assemblies: 'shared' })))).toMatchObject({ groups: 1, instances: 1, promoted: 1, excluded: [] });
	});

	it('reuses prototype tables through override, Undo, plateau and rigid move', async () => {
		const world = cavityWorld({ count: 8 });
		const baseInstall = await world.install();
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'shared', rays: 16, maxRays: 16 }));
		const request = () => ({ reflectance: world.reflectance(), sources: world.sources, receivers: [], changes: world.take(), gatherRays: 0 });
		const cold = (await engine.update(world.scene, request())) as DiffuseResult;
		const b0 = assemblyOf(cold);
		expect(b0).toMatchObject({ accepted: true, tableMisses: 1, tableHits: 0 });
		expect(b0.prototypeRays).toBeGreaterThan(0);
		expect(b0.reusedFraction).toBeGreaterThan(0.7);
		expect(b0.cacheBytes).toBeGreaterThan(0);
		expect(b0.cacheBytes).toBe(cold.work.memory!.assembly);
		expectPhysicalCertificate(cold);

		const original = world.assemblies[0]!.material.color.clone();
		world.assemblies[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await world.install();
		const overridden = (await engine.update(world.scene, request())) as DiffuseResult;
		expect(assemblyOf(overridden)).toMatchObject({ tableHits: 1, tableMisses: 0, prototypeRays: 0, externalQueries: 0, fallbackReason: null });
		expect(overridden.work.exchange).toMatchObject({ rays: 0, recast: 0 });
		expect(overridden.work.operatorRebuilt).toBe(false);
		expect(overridden.work.memory!.assembly).toBe(b0.cacheBytes);
		expect(relativePatchDifference(overridden, cold)).toBeGreaterThan(0.05);
		expectPhysicalCertificate(overridden);

		world.assemblies[0]!.material.color.copy(original);
		await world.install();
		const undone = (await engine.update(world.scene, request())) as DiffuseResult;
		expect(assemblyOf(undone)).toMatchObject({ tableHits: 1, tableMisses: 0, prototypeRays: 0, externalQueries: 0 });
		expect(undone.work.exchange).toMatchObject({ rays: 0, recast: 0 });
		expect(undone.work.operatorRebuilt).toBe(false);
		expect(relativePatchDifference(undone, cold)).toBeLessThan(1e-4);
		expectPhysicalCertificate(undone);

		const repeat = (await engine.update(world.scene, { ...request(), changes: [] })) as DiffuseResult;
		expect(assemblyOf(repeat)).toMatchObject({ tableHits: 1, prototypeRays: 0, externalQueries: 0 });
		expect(repeat.work.exchange.rays).toBe(0);
		expect(repeat.work.operatorRebuilt).toBe(false);
		expect(relativePatchDifference(repeat, undone)).toBe(0);
		expectPhysicalCertificate(repeat);

		world.assemblies[0]!.group.position.x += 0.1;
		const movedInstall = await world.install();
		expect(movedInstall.work.blasBuilds).toBe(0);
		expect(movedInstall.work.meshInstalls).toBe(0);
		expect(movedInstall.work.meshUploadBytes).toBe(0);
		expect(movedInstall.work.geometryBytes).toBe(baseInstall.work.geometryBytes);
		const moved = (await engine.update(world.scene, request())) as DiffuseResult;
		expect(assemblyOf(moved)).toMatchObject({ accepted: true, tableHits: 1, tableMisses: 0, prototypeRays: 0, fallbackReason: null });
		expect(moved.work.exchange.recast).toBeGreaterThan(0);
		expect(moved.work.memory!.assembly).toBe(b0.cacheBytes);
		expect(relativePatchDifference(moved, cold)).toBeGreaterThan(0.001);
		expectPhysicalCertificate(moved);
		const off = await runInstalled(world, baseOptions({ assemblies: 'off', rays: 16, maxRays: 16 }), { changes: [] });
		expect(relativePatchDifference(moved, off)).toBeLessThan(0.1);
	});

	it('falls back on budget or non-finite certificate and repairs later', async () => {
		const world = cavityWorld({ count: 4 });
		await world.install();
		const request = () => ({ reflectance: world.reflectance(), sources: world.sources, receivers: [], changes: world.take(), gatherRays: 0 });
		const failed = (await new DiffuseEngine(baseOptions({ assemblies: 'shared', rays: 16, maxRays: 16, assemblyMemoryBytes: 0 })).update(world.scene, request())) as DiffuseResult;
		expect(assemblyOf(failed)).toMatchObject({ accepted: false, fallbackReason: 'assembly-memory-budget', cacheBytes: 0, certificate: null });
		expect(failed.labels).toContain('assembly-fallback');
		expect(failed.patches.b.every(Number.isFinite)).toBe(true);
		expect(failed).toMatchObject({ status: 'converged', quality: 'provisional' });
		const repaired = (await new DiffuseEngine(baseOptions({ assemblies: 'shared', rays: 16, maxRays: 16 })).update(world.scene, { ...request(), changes: [] })) as DiffuseResult;
		expect(assemblyOf(repaired)).toMatchObject({ accepted: true, fallbackReason: null });
		expect(repaired.labels).not.toContain('assembly-fallback');
		expectPhysicalCertificate(repaired);
		expect(relativePatchDifference(repaired, failed)).toBeLessThan(0.03);

		const certWorld = cavityWorld({ count: 4 });
		const reference = cavityWorld({ count: 4 });
		await certWorld.install();
		await reference.install();
		const badSources: DiffuseSources = { ...certWorld.sources, lights: certWorld.sources.lights.map((light) => light.kind === 'point' ? { ...light, intensity: [Number.NaN, 95, 88] as Rgb } : light) };
		const options = baseOptions({ assemblies: 'shared', rays: 16, maxRays: 32 });
		const engine = new DiffuseEngine(options);
		const bad = (await engine.update(certWorld.scene, { reflectance: certWorld.reflectance(), sources: badSources, receivers: [], changes: certWorld.take(), gatherRays: 0 })) as DiffuseResult;
		const rejected = assemblyOf(bad);
		expect(rejected).toMatchObject({ accepted: false, fallbackReason: 'non-finite-certificate', certificate: null });
		expect(rejected.rejectedCertificate).not.toBeNull();
		expect(Number.isFinite(rejected.rejectedCertificate!.residual)).toBe(false);
		expect(bad.work.memory!.assembly).toBe(0);
		expect(bad.labels).toContain('assembly-fallback');
		expect(bad.labels).toContain('non-finite');
		expect(bad).toMatchObject({ quality: 'invalid', status: 'invalid' });
		const off = (await new DiffuseEngine(baseOptions({ assemblies: 'off', rays: 16, maxRays: 32 })).update(reference.scene, { reflectance: reference.reflectance(), sources: badSources, receivers: [], changes: reference.take(), gatherRays: 0 })) as DiffuseResult;
		expect(bad.work.exchange.rays).toBe(off.work.exchange.rays);
		const recovered = (await engine.update(certWorld.scene, { reflectance: certWorld.reflectance(), sources: certWorld.sources, receivers: [], changes: [], gatherRays: 0 })) as DiffuseResult;
		expect(assemblyOf(recovered)).toMatchObject({ accepted: true, fallbackReason: null, tableMisses: 1, tableHits: 0 });
		expectPhysicalCertificate(recovered);
	});

	it('refines within the exact memory ceiling, refuses below it and recovers', async () => {
		const options = baseOptions({ assemblies: 'shared', rays: 32, maxRays: 64, patch: 1, seed: 12 });
		const baseWorld = coupledPairWorld();
		await baseWorld.install();
		const cold = await runInstalled(baseWorld, options);
		const c = assemblyOf(cold);
		expect(cold.work.refinedRows).toBeGreaterThan(0);
		expect(c.accepted).toBe(true);
		expect(c.cacheBytes).toBe(c.cacheReservedBytes);
		expect(c.workingBytes).toBeGreaterThan(0);
		const ceiling = c.cacheBytes + c.workingBytes;
		expect(c.cachePeakBytes).toBe(ceiling);
		expectPhysicalCertificate(cold);

		const fitWorld = coupledPairWorld();
		await fitWorld.install();
		const fit = await runInstalled(fitWorld, baseOptions({ ...options, assemblyMemoryBytes: ceiling }));
		expect(fit.work.refinedRows).toBeGreaterThan(0);
		expect(assemblyOf(fit)).toMatchObject({ accepted: true, cacheReservedBytes: c.cacheReservedBytes });
		expectPhysicalCertificate(fit);

		const refusedWorld = coupledPairWorld();
		await refusedWorld.install();
		const refused = (await new DiffuseEngine(baseOptions({ ...options, assemblyMemoryBytes: ceiling - 1 })).update(refusedWorld.scene, { reflectance: refusedWorld.reflectance(), sources: refusedWorld.sources, receivers: [], changes: refusedWorld.take(), gatherRays: 0 })) as DiffuseResult;
		expect(assemblyOf(refused)).toMatchObject({ accepted: false, fallbackReason: 'assembly-memory-budget', cacheBytes: 0 });
		expect(refused.labels).toContain('assembly-fallback');
		expect(refused.status).not.toBe('invalid');
		expect(refused.patches.b.every(Number.isFinite)).toBe(true);

		const recoveredWorld = coupledPairWorld();
		await recoveredWorld.install();
		const recovered = await runInstalled(recoveredWorld, baseOptions({ ...options, assemblyMemoryBytes: ceiling }));
		expect(assemblyOf(recovered)).toMatchObject({ accepted: true, fallbackReason: null });
		expectPhysicalCertificate(recovered);
	});

	it('keeps production off defaults and fails closed under active portal mode', async () => {
		expect(DEFAULT_OPTIONS.assemblies).toBe('off');
		expect(DEFAULT_OPTIONS.assemblyMinInstances).toBe(16);
		expect('assemblies' in PRODUCTION_DIFFUSE_OPTIONS).toBe(false);
		const autoWorld = bayWorld({ bays: positions4.map((position) => ({ position })) });
		await autoWorld.install();
		const auto = await runInstalled(autoWorld, baseOptions({ assemblies: 'auto', rays: 16, maxRays: 16 }));
		expect(auto.work.assembly ?? null).toBeNull();

		const four = cavityWorld({ count: 4 });
		await four.install();
		expect((await runInstalled(four, baseOptions({ assemblies: 'auto', rays: 16, maxRays: 16 }))).work.assembly ?? null).toBeNull();
		const explicitWorld = cavityWorld({ count: 4 });
		await explicitWorld.install();
		const explicit = await runInstalled(explicitWorld, baseOptions({ assemblies: 'auto', assemblyMinInstances: 4, rays: 16, maxRays: 16 }));
		expect(assemblyOf(explicit)).toMatchObject({ accepted: true, instances: 4, promoted: 20 });
		expectPhysicalCertificate(explicit);

		const portalWorld = cavityWorld({ count: 4 });
		await portalWorld.install();
		const portal = await runInstalled(portalWorld, baseOptions({ assemblies: 'shared', portals: 'area', rays: 16, maxRays: 16 }));
		expect(assemblyOf(portal)).toMatchObject({ accepted: false, fallbackReason: 'portal-mode-active' });
		expect(portal.labels).toContain('assembly-fallback');
		expect(portalWorld.assemblies.flatMap((assembly) => assembly.panels)).toHaveLength(20);
	});
});
