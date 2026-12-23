/**
 * D4 · native definition placement grouping and eligibility.
 *
 * Native definition/repeat metadata groups all members of a placed definition
 * as one assembly instance. Copies of that placement form one group when their
 * member content and rigid relative layout agree. Eligibility rejects non-rigid
 * or mirrored occurrences, internal emitters, foreign geometry inside the tight
 * assembly cage and contact-split patches. Nothing here caches illumination;
 * the prototype internal-row table is built and keyed by `assembly-shared.ts`.
 */
import { Box3, Matrix4, Triangle, Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { PatchSet } from './exchange';
import type { PatchGeometry } from './patches';
import {
	emptyBounds,
	expandedBox,
	frameOf,
	framesClose,
	hasInternalSource,
	includeBox,
	intoFrame,
	inverseRigid,
	localBoundsOf,
	multiplyFrame,
	rigidTransform,
	transformPoint,
	worldAabbFromFrame,
	type AssemblyBox,
	type Frame,
} from './assembly-cage';

export type AssemblyMode = 'off' | 'shared' | 'auto';

export type AssemblyMemberSpec = {
	memberKey: string;
	memberId: string;
	repeatId: string | null;
	meshKey: string;
	opticsKey: string;
};

export type AssemblyMember = AssemblyMemberSpec & {
	prototypePath: string;
	localPatches: number;
};

export type AssemblyGroup = {
	key: string;
	definitionKey: string;
	/** Member-relative layout in the canonical first-member frame. */
	layoutKey: string;
	members: AssemblyMember[];
	/** Every candidate occurrence path in this group, sorted by path. */
	occurrences: string[];
	/** Every candidate placement id. */
	instances: string[];
	/** Placements that passed plan + bind eligibility. */
	eligibleInstances: string[];
	/** Every member occurrence path of eligible placements. */
	eligible: string[];
	excluded: Map<string, string>;
	/** First member occurrence path of the tied prototype placement. */
	prototype: string;
	prototypeInstance: string;
	/** Total local patches in one assembly instance (all members). */
	localPatches: number;
	/** Per promoted member occurrence path → its member-local global patches. */
	map: Map<string, Int32Array>;
	/** Local assembly patch index → its member and member-local patch index. */
	localPatchIndex: { memberKey: string; memberLocal: number }[];
	/** Tight local cage in the canonical first-member frame. */
	localCage: AssemblyBox;
	frameByInstance: Map<string, string>;
	membersByInstance: Map<string, Map<string, string>>;
};

export type AssemblyPlan = {
	groups: AssemblyGroup[];
	/** Eligible member occurrence paths that use local-frame discretization. */
	localFrames: Set<string>;
	groupByPath: Map<string, AssemblyGroup>;
	candidatePaths: number;
	/** Patch entries not queried or stored per-instance for promoted copies. */
	duplicateLocalPatches: number;
	bytes: number;
};

export type AssemblyPlanOptions = {
	cageMargin: number;
	hasInternalSource?: (box: AssemblyBox, occurrence: BuiltOccurrence) => boolean;
};

const coverageKeys = new WeakMap<object, string>();
const HEX = '0123456789abcdef';
function exactPixelBytes(pixels: Uint8Array): string {
	let out = '';
	for (let offset = 0; offset < pixels.length; offset += 4096) {
		const end = Math.min(pixels.length, offset + 4096);
		let chunk = '';
		for (let i = offset; i < end; i++) {
			const byte = pixels[i]!;
			chunk += HEX[byte >> 4]! + HEX[byte & 15]!;
		}
		out += chunk;
	}
	return out;
}
function coverageContentKey(
	coverage: NonNullable<BuiltOccurrence['materials'][number]>['coverage'],
): string {
	if (!coverage) return 'none';
	const cached = coverageKeys.get(coverage);
	if (cached !== undefined) return cached;
	const texture = (t: typeof coverage.map) =>
		t === null
			? null
			: [
					t.resourceKey ?? exactPixelBytes(t.pixels),
					t.width,
					t.height,
					t.channel,
					t.matrix,
					t.wrapS,
					t.wrapT,
					t.flipY,
					t.nearest,
					t.pixels.length,
				];
	const key = JSON.stringify([
		coverage.cutoff,
		coverage.opacity,
		coverage.vertex,
		texture(coverage.map),
		texture(coverage.alpha),
	]);
	coverageKeys.set(coverage, key);
	return key;
}

function opticsKeyOf(occurrence: BuiltOccurrence): string {
	return JSON.stringify(
		occurrence.materials.map((material) =>
			material === null
				? null
				: [material.side, material.surface.kind, coverageContentKey(material.coverage)],
		),
	);
}

type CandidateMember = AssemblyMemberSpec & {
	occurrence: BuiltOccurrence;
	path: string;
};

type CandidateInstance = {
	id: string;
	members: CandidateMember[];
};

type LayoutProfile = { key: string; cage: AssemblyBox; protoFrame: Frame };

/** Member-relative rigid layout of one placement, canonicalized on its first member. */
function rigidLayout(instance: CandidateInstance, margin: number): LayoutProfile | null {
	if (!instance.members.every((m) => rigidTransform(m.occurrence.record.world))) return null;
	const protoFrame = frameOf(instance.members[0]!.occurrence);
	const localCage = emptyBounds();
	const relative: Record<string, number[]> = {};
	for (const member of instance.members) {
		const rel = intoFrame(protoFrame, frameOf(member.occurrence));
		relative[member.memberKey] = rel.map((value) => Math.round(value * 1e6) / 1e6);
		const bounds = localBoundsOf(member.occurrence);
		for (let i = 0; i < 8; i++) {
			includeBox(localCage, {
				min: transformPoint(rel, [
					i & 1 ? bounds.max[0] : bounds.min[0],
					i & 2 ? bounds.max[1] : bounds.min[1],
					i & 4 ? bounds.max[2] : bounds.min[2],
				]),
				max: transformPoint(rel, [
					i & 1 ? bounds.max[0] : bounds.min[0],
					i & 2 ? bounds.max[1] : bounds.min[1],
					i & 4 ? bounds.max[2] : bounds.min[2],
				]),
			});
		}
	}
	return { key: JSON.stringify(relative), cage: expandedBox(localCage, margin), protoFrame };
}

function foreignIntersectsCage(
	scene: OpticalScene,
	frame: Frame,
	localCage: AssemblyBox,
	worldCage: AssemblyBox,
	skip: ReadonlySet<string>,
): string | null {
	const cage = new Box3(
		new Vector3(localCage.min[0], localCage.min[1], localCage.min[2]),
		new Vector3(localCage.max[0], localCage.max[1], localCage.max[2]),
	);
	const local = new Matrix4();
	const a = new Vector3();
	const b = new Vector3();
	const c = new Vector3();
	const tri = new Triangle();
	const positionCache = new Map<string, Float32Array>();
	const inverse = inverseRigid(frame);
	for (const [path, other] of scene.occurrences) {
		if (skip.has(path)) continue;
		const ob = other.bounds;
		if (
			!(
				ob.min.x <= worldCage.max[0] &&
				ob.max.x >= worldCage.min[0] &&
				ob.min.y <= worldCage.max[1] &&
				ob.max.y >= worldCage.min[1] &&
				ob.min.z <= worldCage.max[2] &&
				ob.max.z >= worldCage.min[2]
			)
		)
			continue;
		// Its triangles lie inside an exact sphere; its bounds are the safe answer.
		if (other.sphere) return path;
		local.fromArray(multiplyFrame(inverse, frameOf(other)));
		const position = positionCache.get(other.record.mesh) ?? other.mesh.data.position;
		positionCache.set(other.record.mesh, position);
		for (const { primitive } of other.mesh.ranges) {
			const indices = primitive.indices;
			for (let f = 0; f < primitive.triangleCount; f++) {
				const ia = indices[f * 3]!;
				const ib = indices[f * 3 + 1]!;
				const ic = indices[f * 3 + 2]!;
				a.set(position[ia * 3]!, position[ia * 3 + 1]!, position[ia * 3 + 2]!).applyMatrix4(local);
				b.set(position[ib * 3]!, position[ib * 3 + 1]!, position[ib * 3 + 2]!).applyMatrix4(local);
				c.set(position[ic * 3]!, position[ic * 3 + 1]!, position[ic * 3 + 2]!).applyMatrix4(local);
				if (tri.set(a, b, c).intersectsBox(cage)) return path;
			}
		}
	}
	return null;
}

function memberKeyOf(repeat: { repeatId: string | null; memberId: string }): string {
	return `${repeat.repeatId ?? 'literal'}|${repeat.memberId}`;
}

/**
 * Build native placement groups from accepted occurrences. Occurrences with a
 * native `placementId` from assembly draw roots group every member of that
 * placed definition; legacy repeat-tagged single meshes (no placementId) still
 * group their identical member occurrences as one-member placements.
 */
export function planAssemblies(
	scene: OpticalScene,
	options: AssemblyPlanOptions & { mode: AssemblyMode; minInstances: number },
): AssemblyPlan {
	const empty: AssemblyPlan = {
		groups: [],
		localFrames: new Set(),
		groupByPath: new Map(),
		candidatePaths: 0,
		duplicateLocalPatches: 0,
		bytes: 0,
	};
	if (options.mode === 'off') return empty;

	const sorted = [...scene.occurrences].sort(([a], [b]) => (a < b ? -1 : 1));
	let candidatePaths = 0;
	const native = new Map<string, { id: string; members: CandidateMember[] }>();
	const singleton: { id: string; signature: string; member: CandidateMember }[] = [];
	for (const [path, occurrence] of sorted) {
		const repeat = occurrence.record.repeat;
		if (!repeat) continue;
		candidatePaths++;
		const memberKey = memberKeyOf(repeat);
		const opticsKey = opticsKeyOf(occurrence);
		const member: CandidateMember = {
			memberKey,
			memberId: repeat.memberId,
			repeatId: repeat.repeatId,
			meshKey: occurrence.record.mesh,
			opticsKey,
			occurrence,
			path,
		};
		if (repeat.placementId !== undefined) {
			const placementId = `${repeat.definitionKey}|${repeat.placementId}`;
			const list = native.get(placementId) ?? { id: repeat.placementId, members: [] };
			if (!list.members.some((entry) => entry.memberKey === memberKey)) list.members.push(member);
			native.set(placementId, list);
		} else {
			const signature = JSON.stringify([
				repeat.definitionKey,
				repeat.repeatId ?? 'literal',
				repeat.memberId,
				occurrence.record.mesh,
				opticsKey,
			]);
			singleton.push({ id: path, signature, member });
		}
	}

	const byGroup = new Map<
		string,
		{ definitionKey: string; instances: CandidateInstance[]; single: boolean }
	>();
	for (const { id, members } of native.values()) {
		const ordered = [...members].sort((a, b) => (a.memberKey < b.memberKey ? -1 : 1));
		const signature = JSON.stringify([
			ordered[0]!.occurrence.record.repeat!.definitionKey,
			ordered.map((m) => [m.memberKey, m.memberId, m.repeatId, m.meshKey, m.opticsKey]),
		]);
		const entry = byGroup.get(signature) ?? {
			definitionKey: ordered[0]!.occurrence.record.repeat!.definitionKey,
			instances: [],
			single: ordered.length === 1,
		};
		entry.instances.push({ id, members: ordered });
		byGroup.set(signature, entry);
	}
	for (const { id, signature, member } of singleton) {
		const entry = byGroup.get(signature) ?? {
			definitionKey: member.occurrence.record.repeat!.definitionKey,
			instances: [],
			single: true,
		};
		entry.instances.push({ id, members: [member] });
		byGroup.set(signature, entry);
	}

	const margin = Math.max(0, options.cageMargin);
	const groups: AssemblyGroup[] = [];
	const localFrames = new Set<string>();
	const groupByPath = new Map<string, AssemblyGroup>();
	let duplicateLocalPatches = 0;
	let bytes = 0;

	for (const [key, built] of [...byGroup].sort(([a], [b]) => (a < b ? -1 : 1))) {
		const instances = [...built.instances].sort((a, b) => (a.id < b.id ? -1 : 1));
		const memberKeys = instances[0]!.members.map((m) => m.memberKey);
		const excluded = new Map<string, string>();
		const excludeInstance = (instance: CandidateInstance, reason: string) => {
			for (const member of instance.members) excluded.set(member.path, reason);
		};
		// Choose a rigid, most-common placement layout as prototype so one edited or
		// scaled copy cannot exclude its congruent siblings.
		const layouts = new Map<string, { count: number; instance: CandidateInstance }>();
		for (const instance of instances) {
			const profile = rigidLayout(instance, margin);
			if (!profile) continue;
			const entry = layouts.get(profile.key) ?? { count: 0, instance };
			entry.count++;
			layouts.set(profile.key, entry);
		}
		const bestLayout = [...layouts].sort(
			([, a], [, b]) => b.count - a.count || (a.instance.id < b.instance.id ? -1 : 1),
		)[0];
		const rigidPrototype = bestLayout?.[1].instance ?? null;
		const candidates: string[] = [];
		let prototypeInstance = instances[0]!.id;
		let layoutKey = '';
		let canonicalCage: AssemblyBox = {
			min: [-margin, -margin, -margin],
			max: [margin, margin, margin],
		};
		if (rigidPrototype !== null) {
			const profile = rigidLayout(rigidPrototype, margin)!;
			prototypeInstance = rigidPrototype.id;
			const protoFrame = profile.protoFrame;
			layoutKey = profile.key;
			const cage = profile.cage;
			canonicalCage = cage;
			for (const instance of instances) {
				if (instance.members.length !== memberKeys.length) {
					excludeInstance(instance, 'member-set-mismatch');
					continue;
				}
				if (!instance.members.every((m) => rigidTransform(m.occurrence.record.world))) {
					excludeInstance(instance, 'non-rigid-transform');
					continue;
				}
				const instFirst = instance.members[0]!;
				const instFrame = frameOf(instFirst.occurrence);
				const transform = multiplyFrame(instFrame, inverseRigid(protoFrame));
				let layoutOk = true;
				for (const member of instance.members) {
					const protoMember = rigidPrototype.members.find((m) => m.memberKey === member.memberKey);
					if (!protoMember) {
						layoutOk = false;
						break;
					}
					const expected = multiplyFrame(transform, frameOf(protoMember.occurrence));
					if (!framesClose(expected, frameOf(member.occurrence))) {
						layoutOk = false;
						break;
					}
				}
				if (!layoutOk) {
					excludeInstance(instance, 'layout-mismatch');
					continue;
				}
				const worldCage = worldAabbFromFrame(instFrame, cage);
				const representative = instFirst.occurrence;
				const source = options.hasInternalSource?.(worldCage, representative) ?? false;
				if (source) {
					excludeInstance(instance, 'internal-source');
					continue;
				}
				const skip = new Set(instance.members.map((m) => m.path));
				const foreign = foreignIntersectsCage(scene, instFrame, cage, worldCage, skip);
				if (foreign !== null) {
					excludeInstance(instance, `cage-intersected:${foreign}`);
					continue;
				}
				candidates.push(instance.id);
			}
		} else {
			for (const instance of instances) excludeInstance(instance, 'non-rigid-transform');
		}

		const promoteCount = options.mode === 'auto' ? Math.max(1, options.minInstances) : 1;
		let eligibleInstances = candidates;
		if (eligibleInstances.length < promoteCount) {
			for (const id of eligibleInstances) {
				const instance = instances.find((entry) => entry.id === id)!;
				excludeInstance(instance, 'below-promotion-threshold');
			}
			eligibleInstances = [];
		}
		const membersByInstance = new Map<string, Map<string, string>>();
		const frameByInstance = new Map<string, string>();
		const prototypePaths = new Map<string, string>();
		for (const instance of instances) {
			const map = new Map<string, string>();
			for (const member of instance.members) map.set(member.memberKey, member.path);
			membersByInstance.set(instance.id, map);
			frameByInstance.set(instance.id, instance.members[0]!.path);
			if (instance.id === prototypeInstance) {
				for (const member of instance.members) prototypePaths.set(member.memberKey, member.path);
			}
		}
		for (const id of eligibleInstances) {
			const instance = instances.find((entry) => entry.id === id)!;
			for (const member of instance.members) localFrames.add(member.path);
		}
		const prototypeMembers = instances
			.find((entry) => entry.id === prototypeInstance)!
			.members.map((member) => ({
				memberKey: member.memberKey,
				memberId: member.memberId,
				repeatId: member.repeatId,
				meshKey: member.meshKey,
				opticsKey: member.opticsKey,
				prototypePath: prototypePaths.get(member.memberKey) ?? member.path,
				localPatches: 0,
			}));
		const group: AssemblyGroup = {
			key,
			definitionKey: built.definitionKey,
			layoutKey,
			members: prototypeMembers,
			occurrences: instances.flatMap((instance) => instance.members.map((m) => m.path)).sort(),
			instances: instances.map((instance) => instance.id),
			eligibleInstances,
			eligible: [],
			excluded,
			prototype: prototypeMembers[0]?.prototypePath ?? '',
			prototypeInstance,
			localPatches: 0,
			map: new Map(),
			localPatchIndex: [],
			localCage: canonicalCage,
			frameByInstance,
			membersByInstance,
		};
		for (const id of eligibleInstances) {
			const instance = instances.find((entry) => entry.id === id)!;
			group.eligible.push(...instance.members.map((m) => m.path));
		}
		group.eligible.sort();
		groups.push(group);
		bytes += 384 + group.occurrences.length * 96;
	}

	return {
		groups,
		localFrames,
		groupByPath,
		candidatePaths,
		duplicateLocalPatches,
		bytes,
	};
}

export { bindAssemblyPlan, congruentLocal } from './assembly-bind';
export { hasInternalSource } from './assembly-cage';
export type { AssemblyBox } from './assembly-cage';
