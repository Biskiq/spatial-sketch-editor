import { createGenerationDigest } from '../generation';
import type {
	CompiledLayoutGeometry,
	CompiledRegion,
	CompiledRoom,
	LayoutGeometryIssue,
} from '../types';
import { surfaceEvaluator, type EvaluatedInput } from './evaluate';
import { byKey, meets, sameInput, surfaceInputs, type SurfaceInput } from './inputs';
import type { PhysicalSurface, RoomCover, SurfaceVoid } from './types';

type Entry = { input: SurfaceInput; result: EvaluatedInput };
export type SurfaceStage = {
	readonly surfaces: readonly PhysicalSurface[];
	readonly regions: ReadonlyMap<string, CompiledRegion>;
	readonly covers: ReadonlyMap<string, RoomCover>;
	readonly revision: string;
	readonly issues: readonly LayoutGeometryIssue[];
	readonly evaluated: number;
	readonly entries: ReadonlyMap<string, Entry>;
};

export function evaluateSurfaceStage(
	geometry: CompiledLayoutGeometry,
	previous?: SurfaceStage,
	voids: readonly SurfaceVoid[] = [],
): SurfaceStage {
	const input = surfaceInputs(geometry, voids);
	const all = [...input.planes, ...input.carriers, ...input.openings].sort(byKey);
	const byId = new Map(all.map((entry) => [entry.key, entry]));
	const dirty: SurfaceInput[] = [];
	const changedTargets = new Set<string>();

	for (const entry of all) {
		const prior = previous?.entries.get(entry.key)?.input;
		if (prior && sameInput(prior, entry)) continue;
		if (
			entry.kind === 'void' &&
			prior?.kind === 'void' &&
			(entry.source.cuts.length !== prior.source.cuts.length ||
				entry.source.cuts.some((id) => !prior.source.cuts.includes(id)))
		) {
			for (const id of [...prior.source.cuts, ...entry.source.cuts]) changedTargets.add(id);
		}
		if (prior) dirty.push(prior);
		dirty.push(entry);
	}
	for (const { input: before } of previous?.entries.values() ?? []) {
		if (!byId.has(before.key)) dirty.push(before);
	}

	// Claim eligibility is a union across a Room. A local change can complete
	// or break that union, so invalidate every carrier at that Room's face
	// even when it sits beyond the edited carrier's old and new footprints.
	const indirectlyAffected = [
		...input.planes,
		...[...(previous?.entries.values() ?? [])].flatMap(({ input }) =>
			input.kind === 'floor' || input.kind === 'lid' ? [input] : [],
		),
	].filter((plane) => dirty.some((change) => meets(plane, change)));
	const isAffected = (entry: SurfaceInput) =>
		dirty.some((change) => entry.key === change.key) ||
		(entry.kind === 'carrier' && changedTargets.has(entry.region.regionId)) ||
		((entry.kind !== 'carrier' || entry.flat) &&
			(dirty.some((change) => meets(entry, change)) ||
				(entry.kind === 'carrier' && indirectlyAffected.some((plane) => meets(entry, plane)))));

	const evaluate = surfaceEvaluator(input);
	const entries = new Map<string, Entry>();
	const surfaces: PhysicalSurface[] = [];
	const regions = new Map<string, CompiledRegion>();
	const covers = new Map<string, RoomCover>();
	const issues = new Map<string, LayoutGeometryIssue>();
	const digests: string[] = [];
	let evaluated = 0;

	for (const current of all) {
		const prior = previous?.entries.get(current.key)?.result;
		let result: EvaluatedInput = prior ?? { surfaces: [] };
		if (current.kind !== 'void' && (!prior || isAffected(current))) {
			result = evaluate(current);
			evaluated += 1;
			if (prior) {
				const oldSurfaces = new Map(prior.surfaces.map((surface) => [surface.digest, surface]));
				result = {
					...result,
					surfaces: result.surfaces.map((surface) => oldSurfaces.get(surface.digest) ?? surface),
					region:
						result.region &&
						result.digest === prior.digest &&
						result.region.cacheKey === prior.region?.cacheKey
							? prior.region
							: result.region,
				};
			}
		}
		entries.set(current.key, { input: current, result });
		surfaces.push(...result.surfaces);
		if (result.region) regions.set(result.region.regionId, result.region);
		if ((current.kind === 'lid' || current.kind === 'floor') && result.cover) {
			covers.set(current.room.roomId, result.cover);
		}
		for (const issue of result.issues ?? []) issues.set(issue.targetId!, issue);
		if (result.digest) digests.push(result.digest);
	}
	digests.push(...surfaces.map((surface) => surface.digest));
	const revision = createGenerationDigest({ countBuild: false });
	for (const digest of digests.sort()) revision.addDigest(digest);
	for (const [roomId, cover] of covers) {
		// The ordinary lid already contributes its surface digest. A completely
		// covered or suppressed lid can have no pieces, so record perforations separately.
		if (cover === 'perforated') revision.add(roomId);
	}
	return {
		surfaces,
		regions,
		covers,
		revision: revision.finish(),
		evaluated,
		issues: [...issues.values()],
		entries,
	};
}

type RoomRings = {
	surfaces: readonly PhysicalSurface[];
	floor: CompiledRoom['floorPolygon'][];
	lid: CompiledRoom['ceilingPolygon'][];
};
const coveredRoom = new WeakMap<CompiledRoom, { key: string; value: CompiledRoom }>();

export function roomsWithSurfaces(rooms: CompiledRoom[], stage: SurfaceStage): CompiledRoom[] {
	const byId = new Map<string, RoomRings>();
	for (const surface of stage.surfaces) {
		const { ref } = surface;
		if (ref.kind !== 'room-floor' && ref.kind !== 'room-lid') continue;
		let rings = byId.get(ref.roomId);
		if (!rings) byId.set(ref.roomId, (rings = { surfaces: [], floor: [], lid: [] }));
		rings.surfaces = [...rings.surfaces, surface];
		const target = ref.kind === 'room-floor' ? rings.floor : rings.lid;
		target.push(...surface.pieces.map(({ ring }) => ring));
	}
	return rooms.map((room) => {
		const cover =
			room.overhead === 'open-to-sky' ? 'open' : (stage.covers.get(room.roomId) ?? 'closed');
		const rings = byId.get(room.roomId);
		const key = [cover, ...(rings?.surfaces ?? []).map(({ digest }) => digest)].join(':');
		const cached = coveredRoom.get(room);
		if (cached?.key === key) return cached.value;
		const value = { ...room, cover, floorRings: rings?.floor ?? [], lidRings: rings?.lid ?? [] };
		coveredRoom.set(room, { key, value });
		return value;
	});
}
