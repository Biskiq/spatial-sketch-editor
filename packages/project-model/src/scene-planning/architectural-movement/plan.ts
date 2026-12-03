/**
 * `planArchitecturalMovement` (§6.10): which Scene roots a rigid architectural
 * movement carries, which stay and why, and what needs attention.
 *
 * It reads the accepted compiled geometry from before the edit, the physical
 * surface stage, and the Scene. It never refuses: refusals belong to the Layout
 * gate and to Scene admission of the carried candidate. Eligibility is the least
 * fixpoint over supports, so a cycle never qualifies itself, and a group is
 * carried whole or not at all.
 */
import type { CompiledLayoutGeometry, SurfaceOwner } from '@portfolio/layout-core/geometry';
import type { SceneEntity, SceneObjectCluster } from '../../scene';
import { rootContactOf, type ArchitecturalMovementHost, type RootContact } from './contact';
import {
	COPLANAR,
	classify,
	meetsRings,
	movingExtent,
	newlyIntersected,
	pointClass,
	rectOf,
	supportFacesOf,
	type ContactClass,
	type MovementFacts,
	type MovingExtent,
	type SupportFace,
} from './geometry';

/** One rigid movement of architecture: what moves and by how much. */
export type ArchitecturalMovement = MovementFacts;

/** A Level datum edit moves the Level's Rooms, Regions and Walls by the datum change. */
export function levelDatumMovement(levelId: string, deltaY: number): ArchitecturalMovement {
	return {
		translation: [0, deltaY, 0],
		movesOwner: (owner) => owner.floorId === levelId,
		movesWall: (wall) => wall.floorId === levelId,
	};
}

export type ArchitecturalStayReason =
	| 'mixed-support'
	| 'possible-stationary-support'
	| 'rests-on-stationary'
	| 'rests-on-content-that-stays'
	| 'group-member-stays'
	| 'unknown-contact'
	| 'unresolved-support'
	| 'not-resting';

export type ArchitecturalSupportRef =
	| { readonly kind: 'surface'; readonly owner: SurfaceOwner }
	| { readonly kind: 'root'; readonly rootId: string };

export type ArchitecturalMovementStay = {
	readonly rootId: string;
	readonly reason: ArchitecturalStayReason;
	/** The stationary support or staying root the reason names. */
	readonly support?: ArchitecturalSupportRef;
	/** For `group-member-stays`: the member that stays, and its own reason. */
	readonly member?: {
		readonly rootId: string;
		readonly reason: ArchitecturalStayReason;
	};
};

export type ArchitecturalMovementWarning = {
	readonly rootId: string;
	readonly kind: 'loses-part-of-support' | 'intersects-moved-architecture';
	readonly support?: ArchitecturalSupportRef;
	readonly architecture?: {
		readonly kind: 'region' | 'wall';
		readonly id: string;
	};
};

export type ArchitecturalMovementPlan = {
	/** Carried root ids, sorted. Non-empty means the carry toggle appears. */
	readonly carried: readonly string[];
	/** Disclosed staying roots with their reasons, sorted by root id. */
	readonly stays: readonly ArchitecturalMovementStay[];
	/** Free roots (Lights) outside a carried group: they keep their position. */
	readonly keepsPosition: readonly string[];
	readonly warnings: readonly ArchitecturalMovementWarning[];
	/** The Scene entities with every carried root translated, in input order. */
	readonly entities: readonly SceneEntity[];
};

type SupportHit = {
	readonly ref: ArchitecturalSupportRef;
	readonly moving: boolean;
	readonly contact: ContactClass;
};

type Root = {
	readonly id: string;
	readonly entity: SceneEntity;
	readonly contact: RootContact;
	supports: SupportHit[];
};

function supportsOf(
	root: Root,
	faces: readonly SupportFace[],
	roots: readonly Root[],
): SupportHit[] {
	const contact = root.contact;
	if (contact.kind !== 'resting' && contact.kind !== 'overhead') return [];
	const facing = contact.kind === 'resting' ? 'up' : 'down';
	const hits: SupportHit[] = [];
	for (const face of faces) {
		if (face.facing !== facing) continue;
		const exact = face.plane.kind === 'flat';
		const near =
			face.plane.kind === 'flat'
				? Math.abs(face.plane.y - contact.plane) <= COPLANAR
				: contact.plane >= face.plane.bottom - COPLANAR &&
					contact.plane <= face.plane.top + COPLANAR;
		if (!near) continue;
		const found = classify(contact, face.rings);
		if (found === null) continue;
		hits.push({
			ref: { kind: 'surface', owner: face.owner },
			moving: face.moving,
			contact: exact ? found : 'candidate',
		});
	}
	if (contact.kind === 'resting') {
		for (const other of roots) {
			if (other === root) continue;
			const top = other.contact.kind === 'resting' ? other.contact.top : null;
			if (top === null || Math.abs(top.plane - contact.plane) > COPLANAR) continue;
			const found = classify(contact, [top.outer]);
			if (found !== null)
				hits.push({
					ref: { kind: 'root', rootId: other.id },
					moving: false,
					contact: found,
				});
		}
	}
	return hits;
}

/** Group membership: a root belongs to at most one unit; overlapping clusters merge. */
function unitsOf(roots: readonly Root[], clusters: readonly SceneObjectCluster[]): Root[][] {
	const parent = new Map(roots.map((root) => [root.id, root.id]));
	const find = (id: string): string => {
		let current = id;
		while (parent.get(current) !== current) current = parent.get(current)!;
		return current;
	};
	for (const cluster of clusters) {
		const members = cluster.memberIds.filter((id) => parent.has(id));
		for (const member of members.slice(1)) parent.set(find(member), find(members[0]!));
	}
	const units = new Map<string, Root[]>();
	for (const root of roots) {
		const key = find(root.id);
		units.set(key, [...(units.get(key) ?? []), root]);
	}
	return [...units.values()];
}

export type PlanArchitecturalMovementInput = {
	/** Accepted compiled geometry and its surface stage, before the edit. */
	readonly geometry: CompiledLayoutGeometry;
	readonly scene: {
		readonly entities: readonly SceneEntity[];
		readonly clusters?: readonly SceneObjectCluster[];
	};
	readonly movement: ArchitecturalMovement;
	readonly host?: ArchitecturalMovementHost;
};

export function planArchitecturalMovement(
	input: PlanArchitecturalMovementInput,
): ArchitecturalMovementPlan {
	const host = input.host ?? {};
	const { movement } = input;
	const roots: Root[] = [...input.scene.entities]
		.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
		.map((entity) => ({
			id: entity.id,
			entity,
			contact: rootContactOf(entity, host),
			supports: [],
		}));
	const faces = supportFacesOf(input.geometry, movement);
	for (const root of roots) root.supports = supportsOf(root, faces, roots);
	const movingWalls = new Set(
		input.geometry.walls.filter((wall) => movement.movesWall(wall)).map(({ wallId }) => wallId),
	);
	const units = unitsOf(roots, input.scene.clusters ?? []);
	const unitOf = new Map(units.flatMap((unit) => unit.map((root) => [root.id, unit] as const)));
	const bound = (root: Root) => root.contact.kind !== 'free';

	/** A root's own eligibility, given the roots that are carried. */
	const eligible = (root: Root, carried: ReadonlySet<string>): boolean => {
		const contact = root.contact;
		if (contact.kind === 'wall') return contact.wallId !== null && movingWalls.has(contact.wallId);
		if (contact.kind !== 'resting' && contact.kind !== 'overhead') return false;
		return (
			root.supports.length > 0 &&
			root.supports.every((hit) =>
				hit.ref.kind === 'root' ? carried.has(hit.ref.rootId) : hit.moving,
			)
		);
	};
	/** The bound members a unit reaches from outside support, given what is carried. */
	const reachedIn = (unit: readonly Root[], carried: ReadonlySet<string>): Set<string> => {
		const reached = new Set(carried);
		for (let grew = true; grew; ) {
			grew = false;
			for (const member of unit) {
				if (bound(member) && !reached.has(member.id) && eligible(member, reached)) {
					reached.add(member.id);
					grew = true;
				}
			}
		}
		return reached;
	};
	/** A unit qualifies when every bound member is reached: carried whole or not at all. */
	const unitQualifies = (unit: readonly Root[], carried: ReadonlySet<string>): boolean => {
		const members = unit.filter(bound);
		if (members.length === 0) return false;
		const reached = reachedIn(unit, carried);
		return members.every((member) => reached.has(member.id));
	};

	// Least fixpoint: what is carried from moving architecture outward.
	const carried = new Set<string>();
	for (let grew = true; grew; ) {
		grew = false;
		for (const unit of units) {
			if (carried.has(unit[0]!.id) || !unitQualifies(unit, carried)) continue;
			for (const root of unit) carried.add(root.id);
			grew = true;
		}
	}
	// Greatest fixpoint: what would be carried if mutual support counted.
	const optimistic = new Set(
		units
			.filter((unit) => unit.some(bound))
			.flat()
			.map(({ id }) => id),
	);
	for (let shrank = true; shrank; ) {
		shrank = false;
		for (const unit of units) {
			if (!optimistic.has(unit[0]!.id)) continue;
			if (unit.filter(bound).every((member) => eligible(member, optimistic))) continue;
			for (const root of unit) optimistic.delete(root.id);
			shrank = true;
		}
	}

	const ownReason = (
		root: Root,
	): { reason: ArchitecturalStayReason; support?: ArchitecturalSupportRef } => {
		const contact = root.contact;
		if (contact.kind === 'unknown' || (contact.kind === 'wall' && contact.wallId === null)) {
			return { reason: 'unknown-contact' };
		}
		if (contact.kind === 'wall') return { reason: 'rests-on-stationary' };
		if (root.supports.length === 0) return { reason: 'not-resting' };
		const onMoving = root.supports.some((hit) => hit.moving || hit.ref.kind === 'root');
		const stationary = root.supports.filter((hit) => hit.ref.kind === 'surface' && !hit.moving);
		const confirmed = stationary.find((hit) => hit.contact === 'confirmed');
		if (confirmed !== undefined) {
			return {
				reason: onMoving ? 'mixed-support' : 'rests-on-stationary',
				support: confirmed.ref,
			};
		}
		if (stationary.length > 0) {
			return {
				reason: onMoving ? 'possible-stationary-support' : 'rests-on-stationary',
				support: stationary[0]!.ref,
			};
		}
		if (optimistic.has(root.id)) return { reason: 'unresolved-support' };
		const staying = root.supports.find(
			(hit) => hit.ref.kind === 'root' && !carried.has(hit.ref.rootId),
		);
		return {
			reason: 'rests-on-content-that-stays',
			...(staying ? { support: staying.ref } : {}),
		};
	};

	const moving = movingExtent(input.geometry, movement, faces);
	const stays: ArchitecturalMovementStay[] = [];
	const disclosed = new Set<string>();
	const keepsPosition: string[] = [];
	const warnings: ArchitecturalMovementWarning[] = [];
	const own = new Map<string, ReturnType<typeof ownReason>>();
	for (const root of roots) {
		if (carried.has(root.id)) continue;
		if (!bound(root)) {
			keepsPosition.push(root.id);
			continue;
		}
		own.set(root.id, ownReason(root));
	}
	/** Eligible but held back by its group: it would be carried if its group were. */
	const heldByGroup = (root: Root): boolean =>
		reachedIn(unitOf.get(root.id)!, carried).has(root.id);
	// Disclosure runs to a fixpoint: content on a disclosed stay is disclosed too.
	const candidates = roots.filter((root) => own.has(root.id));
	for (let grew = true; grew; ) {
		grew = false;
		for (const root of candidates) {
			if (disclosed.has(root.id)) continue;
			const { reason, support } = own.get(root.id)!;
			const show = heldByGroup(root) || discloses(root, reason, support, disclosed, moving);
			if (!show) continue;
			disclosed.add(root.id);
			grew = true;
		}
	}
	for (const root of candidates) {
		const { reason, support } = own.get(root.id)!;
		if (disclosed.has(root.id)) {
			stays.push(
				heldByGroup(root)
					? groupStay(root, unitOf.get(root.id)!, heldByGroup, (id) => own.get(id)!.reason)
					: { rootId: root.id, reason, ...(support ? { support } : {}) },
			);
		}
		if (reason === 'mixed-support') {
			warnings.push({
				rootId: root.id,
				kind: 'loses-part-of-support',
				...(support ? { support } : {}),
			});
		}
		const hit = newlyIntersected(root.contact, input.geometry, movement);
		if (hit !== null)
			warnings.push({
				rootId: root.id,
				kind: 'intersects-moved-architecture',
				architecture: hit,
			});
	}

	const [tx, ty, tz] = movement.translation;
	return {
		carried: roots.filter((root) => carried.has(root.id)).map(({ id }) => id),
		stays,
		keepsPosition,
		warnings,
		entities: input.scene.entities.map((entity) =>
			carried.has(entity.id)
				? {
						...entity,
						position: [entity.position[0] + tx, entity.position[1] + ty, entity.position[2] + tz],
					}
				: entity,
		),
	};
}

/** A stay held back by its group, naming one bound member that stays on its own account. */
function groupStay(
	root: Root,
	unit: readonly Root[],
	heldByGroup: (root: Root) => boolean,
	reasonOf: (rootId: string) => ArchitecturalStayReason,
): ArchitecturalMovementStay {
	const other = unit.find(
		(member) => member.contact.kind !== 'free' && member.id !== root.id && !heldByGroup(member),
	);
	return {
		rootId: root.id,
		reason: 'group-member-stays',
		...(other ? { member: { rootId: other.id, reason: reasonOf(other.id) } } : {}),
	};
}

/** Unknown contact and not-resting are listed only near the moving architecture. */
function discloses(
	root: Root,
	reason: ArchitecturalStayReason,
	support: ArchitecturalSupportRef | undefined,
	disclosed: ReadonlySet<string>,
	moving: MovingExtent | null,
): boolean {
	switch (reason) {
		case 'mixed-support':
		case 'possible-stationary-support':
		case 'unresolved-support':
			return true;
		case 'rests-on-content-that-stays':
			return support?.kind === 'root' && disclosed.has(support.rootId);
		case 'rests-on-stationary':
			return false;
		case 'unknown-contact': {
			if (moving === null || root.contact.kind === 'free') return false;
			const bounds = 'bounds' in root.contact ? root.contact.bounds : null;
			return (
				bounds !== null &&
				bounds.max[1] >= moving.bottom &&
				bounds.min[1] <= moving.top &&
				meetsRings(rectOf(bounds), moving.rings)
			);
		}
		case 'not-resting': {
			const contact = root.contact;
			if (moving === null || (contact.kind !== 'resting' && contact.kind !== 'overhead'))
				return false;
			return (
				contact.plane >= moving.bottom &&
				contact.plane <= moving.top &&
				(contact.point
					? moving.rings.some((ring) => pointClass(contact.outer[0]!, [ring]) !== null)
					: meetsRings(contact.outer, moving.rings))
			);
		}
		case 'group-member-stays':
			return true;
	}
}
