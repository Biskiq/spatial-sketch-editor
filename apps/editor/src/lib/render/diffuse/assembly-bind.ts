/**
 * D4 · local patch binding for eligible assembly placements.
 *
 * After discretization, every promoted member occurrence must map one-to-one
 * to the prototype's member-local patches and have congruent local geometry.
 * A single ineligible member excludes its whole placement instance.
 */
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { PatchGeometry } from './patches';
import type { AssemblyGroup, AssemblyPlan } from './assemblies';

/** World patch geometry expressed in one occurrence's local frame. */
function localPatchShape(occurrence: BuiltOccurrence, patch: PatchGeometry) {
	const e = occurrence.inverse.elements;
	const point = (x: number, y: number, z: number): Vec3 => [
		e[0]! * x + e[4]! * y + e[8]! * z + e[12]!,
		e[1]! * x + e[5]! * y + e[9]! * z + e[13]!,
		e[2]! * x + e[6]! * y + e[10]! * z + e[14]!,
	];
	const dir = (x: number, y: number, z: number): Vec3 => {
		const v: Vec3 = [
			e[0]! * x + e[4]! * y + e[8]! * z,
			e[1]! * x + e[5]! * y + e[9]! * z,
			e[2]! * x + e[6]! * y + e[10]! * z,
		];
		const l = Math.hypot(...v);
		return l > 0 ? [v[0] / l, v[1] / l, v[2] / l] : v;
	};
	const triangles = new Float64Array(patch.triangles.length);
	for (let i = 0; i < patch.triangles.length; i += 3) {
		const q = point(patch.triangles[i]!, patch.triangles[i + 1]!, patch.triangles[i + 2]!);
		triangles[i] = q[0];
		triangles[i + 1] = q[1];
		triangles[i + 2] = q[2];
	}
	return {
		area: patch.area,
		centroid: point(...patch.centroid),
		normal: dir(...patch.normal),
		triangles,
	};
}

/** True when two occurrences' patches have congruent local-frame geometry. */
export function congruentLocal(
	prototype: BuiltOccurrence,
	prototypePatch: PatchGeometry,
	occurrence: BuiltOccurrence,
	patch: PatchGeometry,
): boolean {
	const a = localPatchShape(prototype, prototypePatch);
	const b = localPatchShape(occurrence, patch);
	const scale = Math.max(1, ...a.centroid.map(Math.abs), ...b.centroid.map(Math.abs));
	if (Math.abs(a.area - b.area) > 1e-5 * Math.max(1, a.area)) return false;
	if (
		Math.hypot(
			a.centroid[0] - b.centroid[0],
			a.centroid[1] - b.centroid[1],
			a.centroid[2] - b.centroid[2],
		) >
		1e-4 * scale
	)
		return false;
	if (a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2] < 1 - 1e-6)
		return false;
	if (a.triangles.length !== b.triangles.length) return false;
	for (let i = 0; i < a.triangles.length; i++)
		if (Math.abs(a.triangles[i]! - b.triangles[i]!) > 1e-4 * scale) return false;
	return true;
}

/**
 * Attach global/local patch maps to a plan after the patch set is built. An
 * instance loses eligibility as a whole if any member is contact-split, has no
 * opaque patches, changes count or is not congruent to the prototype member.
 */
export function bindAssemblyPlan(
	plan: AssemblyPlan,
	set: PatchSet,
	scene: OpticalScene,
	prototypeLocalPatches: (local: Int32Array) => boolean = () => true,
): AssemblyPlan {
	const groups: AssemblyGroup[] = [];
	const localFrames = new Set<string>();
	const groupByPath = new Map<string, AssemblyGroup>();
	let duplicateLocalPatches = 0;
	let extraBytes = 0;
	for (const group of plan.groups) {
		const excluded = new Map(group.excluded);
		const eligibleInstances: string[] = [];
		const eligible: string[] = [];
		const map = new Map<string, Int32Array>();
		const frameByInstance = new Map<string, string>();
		const membersByInstance = new Map<string, Map<string, string>>();
		let prototypeInstance: string | null = null;
		let prototypeOccurrences: Map<string, BuiltOccurrence> | null = null;
		let prototypePatches: Map<string, PatchGeometry[]> | null = null;
		let prototypeCounts: Map<string, number> | null = null;
		let prototypeMaps: Map<string, Int32Array> | null = null;
		const excludeInstance = (id: string, reason: string) => {
			const members = group.membersByInstance.get(id);
			if (!members) return;
			for (const path of members.values()) excluded.set(path, reason);
		};
		for (const id of group.eligibleInstances) {
			const memberPaths = group.membersByInstance.get(id);
			const framePath = group.frameByInstance.get(id);
			if (!memberPaths || !framePath) {
				excludeInstance(id, 'missing-patch-entry');
				continue;
			}
			const instanceMaps = new Map<string, Int32Array>();
			const instanceOccurrences = new Map<string, BuiltOccurrence>();
			let failure: string | null = null;
			for (const member of group.members) {
				const path = memberPaths.get(member.memberKey);
				const entry = path ? set.occurrences.get(path) : undefined;
				const occurrence = path ? scene.occurrences.get(path) : undefined;
				if (!path || !entry || !occurrence) {
					failure = 'missing-patch-entry';
					break;
				}
				if (entry.splits.size > 0) {
					failure = 'contact-split';
					break;
				}
				const count = entry.local.patches.length;
				if (count === 0) {
					failure = 'no-opaque-patches';
					break;
				}
				const globalMap = new Int32Array(count);
				for (let p = 0; p < count; p++) {
					if (entry.global[p]! < 0) {
						failure = 'contact-split';
						break;
					}
					globalMap[p] = entry.global[p]!;
				}
				if (failure) break;
				instanceMaps.set(member.memberKey, globalMap);
				instanceOccurrences.set(member.memberKey, occurrence);
			}
			if (failure) {
				excludeInstance(id, failure);
				continue;
			}
			if (prototypeInstance === null) {
				let ok = true;
				for (const member of group.members) {
					const path = memberPaths.get(member.memberKey)!;
					const entry = set.occurrences.get(path)!;
					if (!prototypeLocalPatches(entry.global)) {
						ok = false;
						break;
					}
				}
				if (!ok) {
					excludeInstance(id, 'prototype-ineligible');
					continue;
				}
				prototypeInstance = id;
				prototypeMaps = instanceMaps;
				prototypeOccurrences = instanceOccurrences;
				prototypeCounts = new Map(
					group.members.map((member) => [
						member.memberKey,
						instanceMaps.get(member.memberKey)!.length,
					]),
				);
				const patches = new Map<string, PatchGeometry[]>();
				for (const member of group.members) {
					const ptr = instanceMaps.get(member.memberKey)!;
					patches.set(
						member.memberKey,
						Array.from(ptr, (g) => set.patches[g]!),
					);
				}
				prototypePatches = patches;
			} else {
				let mismatch: string | null = null;
				for (const member of group.members) {
					const globalMap = instanceMaps.get(member.memberKey)!;
					if (globalMap.length !== prototypeCounts!.get(member.memberKey)) {
						mismatch = 'discretization-mismatch';
						break;
					}
					const protoOcc = prototypeOccurrences!.get(member.memberKey)!;
					const protoPatches = prototypePatches!.get(member.memberKey)!;
					const occurrence = instanceOccurrences.get(member.memberKey)!;
					for (let p = 0; p < globalMap.length; p++) {
						if (
							!congruentLocal(protoOcc, protoPatches[p]!, occurrence, set.patches[globalMap[p]!]!)
						) {
							mismatch = 'local-geometry-mismatch';
							break;
						}
					}
					if (mismatch) break;
				}
				if (mismatch) {
					excludeInstance(id, mismatch);
					continue;
				}
			}
			eligibleInstances.push(id);
			frameByInstance.set(id, framePath);
			membersByInstance.set(id, new Map(memberPaths));
			for (const member of group.members) {
				const path = memberPaths.get(member.memberKey)!;
				const globalMap = instanceMaps.get(member.memberKey)!;
				map.set(path, globalMap);
				eligible.push(path);
				localFrames.add(path);
				extraBytes += globalMap.byteLength;
			}
		}

		const promoted = eligibleInstances.length > 0 && prototypeInstance !== null;
		const localPatchIndex: { memberKey: string; memberLocal: number }[] = [];
		if (promoted) {
			for (const member of group.members) {
				const count = prototypeCounts!.get(member.memberKey) ?? 0;
				for (let p = 0; p < count; p++)
					localPatchIndex.push({ memberKey: member.memberKey, memberLocal: p });
			}
		}
		const members = group.members.map((member) => ({
			...member,
			prototypePath: promoted
				? group.membersByInstance.get(prototypeInstance!)!.get(member.memberKey)!
				: member.prototypePath,
			localPatches: promoted ? (prototypeCounts!.get(member.memberKey) ?? 0) : 0,
		}));
		const localPatches = localPatchIndex.length;
		const bound: AssemblyGroup = {
			...group,
			members,
			eligibleInstances: promoted ? eligibleInstances : [],
			eligible: promoted ? eligible.sort() : [],
			excluded,
			prototype: promoted ? members[0]!.prototypePath : group.prototype,
			prototypeInstance: promoted ? prototypeInstance! : group.prototypeInstance,
			localPatches,
			map: promoted ? map : new Map(),
			localPatchIndex,
			frameByInstance: promoted ? frameByInstance : new Map(),
			membersByInstance: promoted ? membersByInstance : new Map(),
			instances: group.instances,
		};
		if (promoted) {
			duplicateLocalPatches += (eligibleInstances.length - 1) * localPatches;
			for (const path of bound.eligible) groupByPath.set(path, bound);
		}
		groups.push(bound);
	}
	return {
		...plan,
		groups,
		localFrames,
		groupByPath,
		duplicateLocalPatches,
		bytes: plan.bytes + extraBytes + groups.length * 256,
	};
}
