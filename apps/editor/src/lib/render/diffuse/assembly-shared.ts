/**
 * D4 · reusable prototype internal exchange rows.
 *
 * Each group measures its assembly's internal ray classification once in the
 * canonical first-member frame of one prototype placement. Every promoted
 * placement rigidly transforms those prototype rays into its own world and:
 *   - reuses local internal targets/distances (mapped through that instance's
 *     member-local patch maps),
 *   - casts only cage-escaping or non-local rays in the full scene.
 *
 * There is no second operator, dense Schur matrix or compressed solve: rows
 * feed the single D1 operator and its ordinary physical residual certificate.
 * The prototype table cache is byte-bounded and counts canonical geometry,
 * preallocated admitted-maxRays ray slabs, per-patch/table overhead, active
 * descriptor maps and pinned-but-evicted entries.
 */
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { Vec3 } from '../atmosphere/types';
import {
	frameOf,
	inverseRigid,
	rayBox,
	transformDirection,
	transformPoint,
	type Frame,
} from './assembly-cage';
import type { AssemblyGroup, AssemblyPlan } from './assemblies';
import {
	REJECTED,
	castRay,
	classify,
	countHit,
	coveredAt,
	samplePatch,
	type CastArgs,
	type ChordMode,
	type PatchSet,
	type RowCast,
} from './exchange';
import type { PatchGeometry } from './patches';
import { basis, cosineDirection, streamForKey } from './random';
import { ESCAPE, type DiffuseOptions } from './types';
import {
	AssemblyRowCache,
	allocatedSlot,
	slotCapacityBytes,
	tableBytes,
	PATCH_OVERHEAD,
	TABLE_OVERHEAD,
	type CanonicalPatch,
	type PrototypeTable,
} from './assembly-cache';
export { AssemblyRowCache } from './assembly-cache';
export type { AssemblyCacheStats } from './assembly-cache';

const SHARED_CAST = -2000;
export type { SharedAssemblyWork, SharedCertificate } from './engine-types';
import { emptySharedWork, type SharedAssemblyWork } from './engine-types';

type GroupRuntime = {
	group: AssemblyGroup;
	table: PrototypeTable;
	frameWorld: Frame;
	prototypeMemberPaths: ReadonlySet<string>;
	prototypeGlobalToLocal: ReadonlyMap<number, number>;
	prototypeMemberByKey: Map<string, { path: string; patches: PatchGeometry[] }>;
	cache: AssemblyRowCache;
	workingBytes: number;
};

type Descriptor = {
	runtime: GroupRuntime;
	pL: number;
	framePath: string;
	targetMap: Int32Array;
	cast: RowCast;
};

export type SharedExchange = {
	castFor(index: number): RowCast | null;
	readonly work: SharedAssemblyWork;
	/** Record the D1 certificate; false means the caller must retry on conventional D1. */
	setCertificate(cert: { residual: number; bound: number; q: number; status: string }): boolean;
	release(): void;
};

function canonicalGeometry(
	patch: PatchGeometry,
	inverse: Frame,
	pL: number,
	memberKey: string,
	memberLocal: number,
): CanonicalPatch {
	const triangles = new Float64Array(patch.triangles.length);
	for (let i = 0; i < patch.triangles.length; i += 3) {
		const point = transformPoint(inverse, [
			patch.triangles[i]!,
			patch.triangles[i + 1]!,
			patch.triangles[i + 2]!,
		]);
		triangles[i] = point[0];
		triangles[i + 1] = point[1];
		triangles[i + 2] = point[2];
	}
	const normals = new Float64Array(patch.normals.length);
	for (let i = 0; i < patch.normals.length; i += 3)
		normals.set(
			transformDirection(inverse, [
				patch.normals[i]!,
				patch.normals[i + 1]!,
				patch.normals[i + 2]!,
			]),
			i,
		);
	return {
		pL,
		memberKey,
		memberLocal,
		samplingKey: patch.samplingKey ?? patch.key,
		covered: patch.covered,
		triangles,
		normals,
		faces: Int32Array.from(patch.faces),
		cdf: Float64Array.from(patch.cdf),
	};
}

function groupTableKey(group: AssemblyGroup, set: PatchSet, o: DiffuseOptions): string {
	return JSON.stringify([
		'shared-row-v1',
		group.key,
		group.layoutKey,
		set.h,
		o.seed,
		o.offset,
		o.maxRays,
		group.localPatches,
		group.localPatchIndex.map((entry) => `${entry.memberKey}:${entry.memberLocal}`),
	]);
}

function estimateTableReserve(group: AssemblyGroup, set: PatchSet, o: DiffuseOptions): number {
	let geometry = TABLE_OVERHEAD;
	for (const entry of group.localPatchIndex) {
		const member = group.members.find((m) => m.memberKey === entry.memberKey)!;
		const patch = set.patches[group.map.get(member.prototypePath)![entry.memberLocal]!];
		if (!patch) continue;
		geometry +=
			patch.triangles.byteLength +
			patch.normals.byteLength +
			patch.faces.byteLength +
			patch.cdf.byteLength +
			PATCH_OVERHEAD;
	}
	return geometry + group.localPatches * slotCapacityBytes(o.maxRays);
}

function buildTable(
	group: AssemblyGroup,
	key: string,
	scene: OpticalScene,
	set: PatchSet,
	maxRays: number,
): PrototypeTable {
	const framePath = group.frameByInstance.get(group.prototypeInstance)!;
	const occurrence = scene.occurrences.get(framePath)!;
	const inverse = inverseRigid(frameOf(occurrence));
	const patches: CanonicalPatch[] = [];
	for (let pL = 0; pL < group.localPatchIndex.length; pL++) {
		const info = group.localPatchIndex[pL]!;
		const member = group.members.find((m) => m.memberKey === info.memberKey)!;
		const patch = set.patches[group.map.get(member.prototypePath)![info.memberLocal]!]!;
		patches.push(canonicalGeometry(patch, inverse, pL, info.memberKey, info.memberLocal));
	}
	const table: PrototypeTable = {
		key,
		localPatches: patches.length,
		patches,
		// Preallocate the admitted maxRays capacity up front: refinement grows only the
		// active count inside each slot, with no old/replacement typed-array overlap.
		slots: patches.map(() => allocatedSlot(maxRays)),
		bytes: () => tableBytes(table),
	};
	return table;
}

function ensureRays(
	runtime: GroupRuntime,
	slotIndex: number,
	count: number,
	scene: OpticalScene,
	set: PatchSet,
	options: DiffuseOptions,
	work: CastWorkLike,
	stats: SharedAssemblyWork,
	cache: AssemblyRowCache,
): void {
	const slot = runtime.table.slots[slotIndex]!;
	if (slot.count >= count) return;
	const patch = runtime.table.patches[slotIndex]!;
	const stream = streamForKey(options.seed, patch.samplingKey, '');
	const maxCount = Math.min(count, options.maxRays);
	if (slot.target.length < maxCount) throw new Error('prototype row slot capacity below maxRays');
	const frameWorld = runtime.frameWorld;
	const memberInfo = runtime.prototypeMemberByKey.get(patch.memberKey);
	const prototypeOccurrence = memberInfo ? scene.occurrences.get(memberInfo.path) : undefined;
	const prototypePatch = memberInfo?.patches[patch.memberLocal];
	const offset = options.offset;
	for (let k = slot.count; k < maxCount; k++) {
		const point = samplePatch(patch, stream(k, 0), stream(k, 1), stream(k, 2));
		const base = k * 3;
		if (
			patch.covered &&
			prototypeOccurrence &&
			prototypePatch &&
			!coveredAt(
				prototypeOccurrence,
				prototypePatch,
				point.face,
				transformPoint(frameWorld, point.position),
			)
		) {
			slot.target[k] = REJECTED;
			slot.distance[k] = 0;
			slot.pdf[k] = 0;
			slot.origin[base] = slot.origin[base + 1] = slot.origin[base + 2] = 0;
			slot.direction[base] = slot.direction[base + 1] = slot.direction[base + 2] = 0;
			continue;
		}
		const originLocal: Vec3 = [
			point.position[0] + point.normal[0] * offset,
			point.position[1] + point.normal[1] * offset,
			point.position[2] + point.normal[2] * offset,
		];
		const directionLocal = cosineDirection(
			point.normal,
			basis(point.normal),
			stream(k, 3),
			stream(k, 4),
		);
		const cosine =
			directionLocal[0] * point.normal[0] +
			directionLocal[1] * point.normal[1] +
			directionLocal[2] * point.normal[2];
		const pdf = cosine > 0 ? cosine / Math.PI : 0;
		slot.origin[base] = originLocal[0];
		slot.origin[base + 1] = originLocal[1];
		slot.origin[base + 2] = originLocal[2];
		slot.direction[base] = directionLocal[0];
		slot.direction[base + 1] = directionLocal[1];
		slot.direction[base + 2] = directionLocal[2];
		slot.pdf[k] = pdf;
		slot.distance[k] = 0;
		slot.target[k] = SHARED_CAST;
		const exit = rayBox(runtime.group.localCage, originLocal, directionLocal);
		if (!exit) continue;
		const far = exit.exit - 1e-4;
		if (!(far > 1e-6)) continue;
		const originWorld = transformPoint(frameWorld, originLocal);
		const directionWorld = transformDirection(frameWorld, directionLocal);
		const result = queryOpticalScene(scene, {
			kind: 'incident',
			ray: { origin: originWorld, direction: directionWorld, mip: 0, blockBackfaces: true, far },
		});
		work.rays++;
		work.triangles += result.work.triangles;
		stats.prototypeRays++;
		if (result.status !== 'incident' && result.status !== 'segment') continue;
		if (result.termination !== 'surface' || !result.hit) continue;
		if (!runtime.prototypeMemberPaths.has(result.hit.instancePath)) continue;
		const hit = classify(set, result);
		if (hit.target === ESCAPE) continue;
		if (hit.target >= 0) {
			const local = runtime.prototypeGlobalToLocal.get(hit.target);
			if (local === undefined) continue;
			slot.target[k] = local;
			slot.distance[k] = hit.distance;
		} else {
			slot.target[k] = hit.target;
			slot.distance[k] = hit.distance;
		}
	}
	slot.count = maxCount;
	cache.observe(runtime.workingBytes);
}

type CastWorkLike = {
	rays: number;
	triangles: number;
	uncertain: number;
	recast?: number;
	retained?: number;
	chromaticChordGated?: number;
};

function castShared(
	descriptor: Descriptor,
	args: CastArgs,
	scene: OpticalScene,
	set: PatchSet,
	options: DiffuseOptions,
	work: CastWorkLike,
	stats: SharedAssemblyWork,
	cache: AssemblyRowCache,
	chordMode: ChordMode,
): void {
	const { runtime, pL, framePath, targetMap } = descriptor;
	const slot = runtime.table.slots[pL]!;
	if (slot.count <= args.k)
		ensureRays(runtime, pL, args.k + 1, scene, set, options, work, stats, cache);
	const targetLocal = slot.target[args.k]!;
	const row = args.row;
	const k = args.k;
	if (targetLocal === REJECTED) {
		row.target[k] = REJECTED;
		row.distance[k] = 0;
		row.weight[k] = 0;
		row.chord[k] = 0;
		row.spectralChord[k] = 0;
		return;
	}
	const frameWorld = frameOf(scene.occurrences.get(framePath)!);
	const base = k * 3;
	const origin = transformPoint(frameWorld, [
		slot.origin[base]!,
		slot.origin[base + 1]!,
		slot.origin[base + 2]!,
	]);
	const direction = transformDirection(frameWorld, [
		slot.direction[base]!,
		slot.direction[base + 1]!,
		slot.direction[base + 2]!,
	]);
	if (targetLocal === SHARED_CAST) {
		// Non-local/uncertain prototype outcome: cast this occurrence's own ray.
		const result = castRay(scene, origin, direction, work, chordMode);
		stats.externalQueries++;
		const hit = classify(set, result);
		countHit(work, hit.target);
		if (hit.chromaticChordGated) work.chromaticChordGated = (work.chromaticChordGated ?? 0) + 1;
		row.target[k] = hit.target;
		row.distance[k] = hit.distance;
		row.origin.set(origin, base);
		row.direction.set(direction, base);
		row.transmission.set(hit.transmission, base);
		row.chord[k] = hit.chord ? 1 : 0;
		if (hit.chord && hit.spectral) {
			row.chordSpectral.set(hit.spectral, base);
			row.spectralChord[k] = 1;
		} else {
			row.chordSpectral[base] = 0;
			row.chordSpectral[base + 1] = 0;
			row.chordSpectral[base + 2] = 0;
			row.spectralChord[k] = 0;
		}
		row.weight[k] = 1;
		return;
	}
	row.target[k] = targetLocal >= 0 ? targetMap[targetLocal]! : targetLocal;
	row.distance[k] = slot.distance[k]!;
	row.origin.set(origin, base);
	row.direction.set(direction, base);
	row.transmission[base] = 0;
	row.transmission[base + 1] = 0;
	row.transmission[base + 2] = 0;
	row.chord[k] = 0;
	row.chordSpectral[base] = 0;
	row.chordSpectral[base + 1] = 0;
	row.chordSpectral[base + 2] = 0;
	row.spectralChord[k] = 0;
	row.weight[k] = 1;
	countHit(work, targetLocal);
	stats.skippedInternal++;
}

export type PrepareSharedResult =
	| { ok: true; exchange: SharedExchange }
	| { ok: false; reason: string; stats: SharedAssemblyWork };

export function prepareSharedExchange(args: {
	scene: OpticalScene;
	set: PatchSet;
	plan: AssemblyPlan;
	options: DiffuseOptions;
	cache: AssemblyRowCache;
	guideActive: boolean;
	chordMode?: ChordMode;
}): PrepareSharedResult {
	const { scene, set, plan, options: o, cache, guideActive } = args;
	const groups = plan.groups.filter((group) => group.eligible.length > 0 && group.localPatches > 0);
	const work = emptySharedWork();
	work.groups = groups.length;
	work.instances = groups.reduce((sum, g) => sum + g.eligibleInstances.length, 0);
	work.promoted = groups.reduce((sum, g) => sum + g.eligible.length, 0);
	work.members = groups.reduce((sum, g) => sum + g.members.length, 0);
	work.localPatchesUnique = groups.reduce((sum, g) => sum + g.localPatches, 0);
	work.cacheBudgetBytes = cache.budgetBytes;
	if (!groups.length) return { ok: false, reason: 'no-eligible-groups', stats: work };
	if (guideActive || o.portals !== 'off')
		return { ok: false, reason: 'portal-mode-active', stats: work };
	const workingBytes =
		groups.reduce(
			(sum, group) =>
				sum +
				group.eligibleInstances.length * group.localPatches * 4 +
				group.localPatches * 32 +
				group.eligible.length * 64 +
				2048,
			0,
		) +
		groups.length * 512;
	work.workingBytes = workingBytes;
	const keys = groups.map((group) => groupTableKey(group, set, o));
	const needed = new Set(keys);
	const newReserves = new Map<string, number>();
	work.tableHits = 0;
	work.tableMisses = 0;
	for (let i = 0; i < groups.length; i++) {
		const key = keys[i]!;
		if (cache.table(key)) work.tableHits++;
		else if (!newReserves.has(key)) {
			work.tableMisses++;
			newReserves.set(key, estimateTableReserve(groups[i]!, set, o));
		}
	}
	cache.beginUpdate();
	if (!cache.prepare(needed, newReserves, workingBytes))
		return { ok: false, reason: 'assembly-memory-budget', stats: work };
	const pinned: string[] = [];
	const runtimes: GroupRuntime[] = [];
	for (let i = 0; i < groups.length; i++) {
		const group = groups[i]!;
		const key = keys[i]!;
		let table = cache.table(key);
		if (!table) {
			table = buildTable(group, key, scene, set, o.maxRays);
			if (!cache.insert(table, newReserves.get(key) ?? estimateTableReserve(group, set, o))) {
				for (const pin of pinned) cache.unpin(pin);
				return { ok: false, reason: 'assembly-memory-budget', stats: work };
			}
		}
		cache.pin(key);
		pinned.push(key);
		const framePath = group.frameByInstance.get(group.prototypeInstance)!;
		const frameWorld = frameOf(scene.occurrences.get(framePath)!);
		const prototypeMemberPaths = new Set(group.members.map((member) => member.prototypePath));
		const prototypeGlobalToLocal = new Map<number, number>();
		const prototypeMemberByKey = new Map<string, { path: string; patches: PatchGeometry[] }>();
		for (let pL = 0; pL < group.localPatchIndex.length; pL++) {
			const info = group.localPatchIndex[pL]!;
			const member = group.members.find((m) => m.memberKey === info.memberKey)!;
			const path = member.prototypePath;
			const global = group.map.get(path)![info.memberLocal]!;
			prototypeGlobalToLocal.set(global, pL);
			let patches = prototypeMemberByKey.get(info.memberKey)?.patches;
			if (!patches) patches = [];
			patches.push(set.patches[global]!);
			prototypeMemberByKey.set(info.memberKey, { path, patches });
		}
		runtimes.push({
			group,
			table,
			frameWorld,
			prototypeMemberPaths,
			prototypeGlobalToLocal,
			prototypeMemberByKey,
			cache,
			workingBytes,
		});
	}
	const descriptors = new Map<number, Descriptor>();
	for (const runtime of runtimes) {
		const { group, table } = runtime;
		const memberOffsets = new Map<string, number>();
		let offset = 0;
		for (const member of group.members) {
			memberOffsets.set(member.memberKey, offset);
			offset += member.localPatches;
		}
		for (const instanceId of group.eligibleInstances) {
			const members = group.membersByInstance.get(instanceId)!;
			const framePath = group.frameByInstance.get(instanceId)!;
			const targetMap = new Int32Array(group.localPatches);
			for (const member of group.members) {
				const path = members.get(member.memberKey)!;
				const gmap = group.map.get(path)!;
				const base = memberOffsets.get(member.memberKey)!;
				for (let local = 0; local < gmap.length; local++) targetMap[base + local] = gmap[local]!;
			}
			for (const member of group.members) {
				const path = members.get(member.memberKey)!;
				const gmap = group.map.get(path)!;
				const base = memberOffsets.get(member.memberKey)!;
				for (let local = 0; local < gmap.length; local++) {
					const global = gmap[local]!;
					const pL = base + local;
					const descriptor: Descriptor = {
						runtime,
						pL,
						framePath,
						targetMap,
						cast: () => undefined,
					};
					descriptor.cast = (castArgs: CastArgs) =>
						castShared(
							descriptor,
							castArgs,
							scene,
							set,
							o,
							castArgs.work as CastWorkLike,
							work,
							cache,
							args.chordMode ?? 'rgb',
						);
					descriptors.set(global, descriptor);
				}
			}
		}
		// table slot count must match localPatches; key includes localPatches.
		if (table.localPatches !== group.localPatches) {
			for (const key of pinned) cache.unpin(key);
			cache.observe(0);
			return { ok: false, reason: 'table-layout-mismatch', stats: work };
		}
	}
	let released = false;
	const updateCache = () => {
		const st = cache.stats();
		work.cacheBytes = st.retainedBytes;
		work.cacheLiveBytes = st.liveBytes;
		work.cacheEvictedLiveBytes = st.evictedLiveBytes;
		work.cachePeakBytes = st.peakBytes;
		work.cacheReservedBytes = st.reservedBytes;
		work.cacheEvictions = st.evictions;
	};
	updateCache();
	const exchange: SharedExchange = {
		work,
		castFor: (index) => descriptors.get(index)?.cast ?? null,
		setCertificate(cert) {
			const physical = {
				kind: 'd1-physical' as const,
				residual: cert.residual,
				bound: cert.bound,
				contraction: cert.q,
				status: cert.status,
			};
			const finite =
				Number.isFinite(cert.residual) && Number.isFinite(cert.bound) && Number.isFinite(cert.q);
			if (!finite || cert.status === 'invalid') {
				work.certificate = null;
				work.rejectedCertificate = physical;
				work.accepted = false;
				work.fallbackReason = finite ? 'invalid-certificate' : 'non-finite-certificate';
				return false;
			}
			work.certificate = physical;
			return true;
		},
		release() {
			if (released) return;
			released = true;
			for (const key of pinned) cache.unpin(key);
			descriptors.clear();
			cache.observe(0);
			updateCache();
			work.reusedFraction =
				work.skippedInternal /
				Math.max(1, work.skippedInternal + work.prototypeRays + work.externalQueries);
		},
	};
	work.accepted = true;
	work.fallbackReason = null;
	return { ok: true, exchange };
}
