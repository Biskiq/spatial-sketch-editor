/**
 * The Level datum edit's transient proposal (§6.10 Preview).
 *
 * One proposal per adapter epoch, shared by the Level Card (its writer) and the
 * Layout binding's `candidatePreview` (its Stage drawing): the moved
 * architecture and the carried content preview together, from one candidate.
 *
 * - **Revision-qualified.** A proposal records the accepted Layout and Scene
 *   revisions it was planned on. Any install (Undo, Redo, another writer) makes
 *   it stale, and a stale proposal is never drawn or committed.
 * - **Leased.** While a proposal is visible it holds the session's proposal
 *   lease, so Undo/Redo names the edit to finish or cancel first. Clearing,
 *   committing or refusing releases it.
 * - **Never authored.** Nothing here is serialized or written to history; the
 *   commit is the ordinary `layout-level-elevation` intent, which re-plans.
 */
import type { CompiledLayoutGeometry, LayoutVec2 } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentWallFirst } from '@portfolio/layout-core/wall';
import { formatLevelElevation } from '@portfolio/layout-core/level';
import {
	rootContactOf,
	type ArchitecturalMovementHost,
	type MovementBounds,
} from '@portfolio/project-model/scene-planning';
import type { SceneEntity, Vec3 } from '@portfolio/project-model/scene';

import {
	stageEnvelope,
	stageLayout,
	stageScene,
	stageUnitRevision,
	type ProposalLease,
	type StageAdapterServices,
	type StageCandidatePreview,
	type StageReadSnapshot,
} from '$lib/authoring/stage/stage-adapter-host';
import { architecturalMovementHost } from '$lib/authoring/movement-carry-host';
import { levelAttentionRoots, previewLevelDatum, type LevelDatumPreview } from './level-card';
import { compileLayoutGeometryNow } from './compile-context';
import type { LayoutCandidatePresenter } from './candidate-presenter';

export const LEVEL_DATUM_PROPOSAL_OWNER = 'layout-level-datum';
const LEVEL_DATUM_PROPOSAL_REASON = 'Finish or cancel the level elevation edit first.';

export type LevelDatumProposal = {
	readonly levelId: string;
	readonly levelName: string;
	readonly elevation: number;
	readonly carry: boolean;
	/** `layout@scene` content revisions the proposal was planned on. */
	readonly revision: string;
	readonly preview: LevelDatumPreview;
};

export type LevelDatumProposalStore = {
	/** The live proposal, or `null` when none or when it no longer matches the accepted revision. */
	current(): LevelDatumProposal | null;
	/** Plan one value against the accepted snapshot and present it. */
	propose(input: {
		readonly levelId: string;
		readonly elevation: number;
		readonly carry: boolean;
	}): LevelDatumProposal | null;
	/**
	 * The live proposal a commit may install: planned on the accepted revision
	 * for exactly this Level, value and carry, or `null` (stale, refused or a
	 * different draft), in which case nothing is committed.
	 */
	committable(input: {
		readonly levelId: string;
		readonly elevation: number;
		readonly carry: boolean;
	}): (LevelDatumProposal & { readonly preview: { readonly kind: 'planned' } }) | null;
	/** Present the same plan with the carry toggled. */
	setCarry(carry: boolean): void;
	/** End the proposal and release its lease. */
	clear(): void;
};

function revisionOf(snapshot: StageReadSnapshot): string {
	return `${stageUnitRevision(snapshot, 'layout')}@${stageUnitRevision(snapshot, 'scene')}`;
}

const stores = new WeakMap<object, LevelDatumProposalStore>();

/**
 * The one store for this adapter epoch. Keyed by the epoch's authoring port,
 * which every Card view and binding of the epoch share; a new epoch starts empty.
 */
const EMPTY_PROPOSAL: LevelDatumProposalStore = {
	current: () => null,
	propose: () => null,
	committable: () => null,
	setCarry: () => {},
	clear: () => {},
};

export function levelDatumProposalFor(
	services: StageAdapterServices | null,
): LevelDatumProposalStore {
	if (services === null) return EMPTY_PROPOSAL;
	const key = services.authoring;
	const existing = stores.get(key);
	if (existing !== undefined) return existing;
	let proposal: LevelDatumProposal | null = null;
	let lease: ProposalLease | null = null;

	const release = () => {
		lease?.release();
		lease = null;
	};
	const store: LevelDatumProposalStore = {
		current() {
			if (proposal === null) return null;
			if (proposal.revision !== revisionOf(services.stage.snapshot())) {
				// Stale: an install moved the accepted source under the proposal.
				proposal = null;
				release();
				return null;
			}
			return proposal;
		},
		propose(input) {
			const snapshot = services.stage.snapshot();
			const document = stageLayout(snapshot);
			const level = document.levels.find((entry) => entry.id === input.levelId);
			if (level === undefined) {
				store.clear();
				return null;
			}
			proposal = {
				levelId: input.levelId,
				levelName: level.name,
				elevation: input.elevation,
				carry: input.carry,
				revision: revisionOf(snapshot),
				preview: previewLevelDatum({
					envelope: stageEnvelope(snapshot),
					document,
					geometry: snapshot.domain.geometry,
					levelId: input.levelId,
					elevation: input.elevation,
				}),
			};
			if (lease === null || !lease.active) {
				lease = services.stage.session.registerProposal({
					owner: LEVEL_DATUM_PROPOSAL_OWNER,
					reason: LEVEL_DATUM_PROPOSAL_REASON,
				});
			}
			services.stage.notifySurfaceChange();
			return proposal;
		},
		committable(input) {
			const live = store.current();
			if (
				live === null ||
				live.preview.kind !== 'planned' ||
				live.levelId !== input.levelId ||
				live.elevation !== input.elevation ||
				live.carry !== input.carry
			)
				return null;
			return live as LevelDatumProposal & { readonly preview: { readonly kind: 'planned' } };
		},
		setCarry(carry) {
			if (proposal === null || proposal.carry === carry) return;
			proposal = { ...proposal, carry };
			services.stage.notifySurfaceChange();
		},
		clear() {
			const had = proposal !== null;
			proposal = null;
			release();
			if (had) services.stage.notifySurfaceChange();
		},
	};
	stores.set(key, store);
	return store;
}

function ringSegments(ring: readonly LayoutVec2[], y: number): [Vec3, Vec3][] {
	return ring.map((point, index) => {
		const next = ring[(index + 1) % ring.length]!;
		return [
			[point[0], y, point[1]],
			[next[0], y, next[1]],
		];
	});
}

function boxSegments(bounds: MovementBounds): [Vec3, Vec3][] {
	const [x0, y0, z0] = bounds.min;
	const [x1, y1, z1] = bounds.max;
	const ring: LayoutVec2[] = [
		[x0, z0],
		[x1, z0],
		[x1, z1],
		[x0, z1],
	];
	const segments = [...ringSegments(ring, y0)];
	if (y1 - y0 > 1e-6) {
		segments.push(...ringSegments(ring, y1));
		for (const [x, z] of ring)
			segments.push([
				[x, y0, z],
				[x, y1, z],
			]);
	}
	return segments;
}

function wallOutline(wall: CompiledLayoutGeometry['walls'][number]): [Vec3, Vec3][] {
	const half = wall.thickness / 2;
	const base = wall.bounds3.min[1];
	const top = wall.bounds3.max[1];
	const segments: [Vec3, Vec3][] = [];
	for (let index = 0; index + 1 < wall.samples.length; index += 1) {
		const [ax, az] = wall.samples[index]!.point;
		const [bx, bz] = wall.samples[index + 1]!.point;
		const length = Math.hypot(bx - ax, bz - az);
		if (length === 0) continue;
		const nx = (-(bz - az) / length) * half;
		const nz = ((bx - ax) / length) * half;
		for (const side of [1, -1]) {
			const a: Vec3 = [ax + nx * side, base, az + nz * side];
			const b: Vec3 = [bx + nx * side, base, bz + nz * side];
			segments.push(
				[a, b],
				[
					[a[0], top, a[2]],
					[b[0], top, b[2]],
				],
			);
		}
	}
	return segments;
}

/**
 * The compound Stage drawing: the moved Level's Walls, Room floors and Regions
 * at their candidate elevation (subject), each carried root at its carried
 * position (affected) and each warned root in amber (warning). A refused value
 * draws nothing; the Card states the refusal and the preview holds no candidate.
 */
export function levelDatumCandidatePreviews(input: {
	readonly proposal: LevelDatumProposal;
	/** The candidate's compile; the caller memoises it per proposal. */
	readonly candidate: CompiledLayoutGeometry;
	readonly entities: readonly SceneEntity[];
	readonly host: ArchitecturalMovementHost;
}): readonly StageCandidatePreview[] {
	const { proposal, candidate } = input;
	if (proposal.preview.kind !== 'planned') return [];
	const { movement } = proposal.preview;
	const levelId = proposal.levelId;
	const segments: [Vec3, Vec3][] = [];
	for (const wall of candidate.walls) {
		if (wall.floorId === levelId) segments.push(...wallOutline(wall));
	}
	for (const room of candidate.rooms) {
		if (room.floorId !== levelId) continue;
		for (const ring of room.floorRings ?? [])
			segments.push(...ringSegments(ring, room.floorElevation));
	}
	for (const region of candidate.regions) {
		if (region.floorId === levelId) segments.push(...ringSegments(region.footprint, region.topY));
	}
	let anchor: Vec3 = [0, proposal.elevation, 0];
	if (segments.length > 0) {
		const [x, z] = segments.reduce(([sx, sz], [a]) => [sx + a[0], sz + a[2]], [0, 0]);
		anchor = [x / segments.length, proposal.elevation, z / segments.length];
	}
	const previews: StageCandidatePreview[] = [
		{
			id: `level-datum:${levelId}`,
			role: 'subject',
			polygons: [],
			segments,
			labels: [
				{
					world: anchor,
					text: `${proposal.levelName} → ${formatLevelElevation(proposal.elevation)}`,
				},
			],
		},
	];
	if (proposal.carry) {
		const moved = new Map(movement.entities.map((entity) => [entity.id, entity] as const));
		const carried = movement.carried.flatMap((id) => {
			const entity = moved.get(id);
			if (entity === undefined) return [];
			const contact = rootContactOf(entity, input.host);
			return contact.kind === 'free' ? [] : boxSegments(contact.bounds);
		});
		if (carried.length > 0) {
			previews.push({
				id: `level-datum:${levelId}:carried`,
				role: 'affected',
				polygons: [],
				segments: carried,
				labels: [],
			});
		}
	}
	const byId = new Map(input.entities.map((entity) => [entity.id, entity] as const));
	const warned = levelAttentionRoots(movement, proposal.carry).flatMap((id) => {
		const entity = byId.get(id);
		if (entity === undefined) return [];
		const contact = rootContactOf(entity, input.host);
		return contact.kind === 'free' ? [] : boxSegments(contact.bounds);
	});
	if (warned.length > 0) {
		previews.push({
			id: `level-datum:${levelId}:warnings`,
			role: 'warning',
			polygons: [],
			segments: warned,
			labels: [],
		});
	}
	return previews;
}

/** The host the drawing reads: the same one the preview and the commit plan with. */
export function levelDatumHost(snapshot: StageReadSnapshot): ArchitecturalMovementHost {
	return architecturalMovementHost(stageEnvelope(snapshot), snapshot.domain.geometry);
}

/** The candidate document a planned proposal draws, or `null`. */
export function levelDatumCandidateDocument(
	proposal: LevelDatumProposal,
): LayoutDocumentWallFirst | null {
	return proposal.preview.kind === 'planned' ? proposal.preview.document : null;
}

/**
 * The binding's `candidatePreview` hook (§6.10): the moved architecture and the
 * carried content, from one candidate, memoised per proposal so a still Stage
 * never re-compiles it. `null` when no live proposal, so other previews answer.
 */
export function levelDatumStagePreviews(
	services: StageAdapterServices,
	presenter: Pick<LayoutCandidatePresenter, 'proposal'>,
	snapshot: StageReadSnapshot,
): readonly StageCandidatePreview[] | null {
	const proposal = levelDatumProposalFor(services).current();
	if (proposal === null) return null;
	const candidate = levelDatumCandidateDocument(proposal);
	if (candidate === null) return [];
	return presenter.proposal(['level-datum', proposal], () =>
		levelDatumCandidatePreviews({
			proposal,
			candidate: compileLayoutGeometryNow(candidate),
			entities: stageScene(snapshot).entities,
			host: levelDatumHost(snapshot),
		}),
	);
}
