/**
 * Read-only selection, Index, source-locator
 * and Card projections.
 *
 * These records derive from the admitted snapshot and the facade. They are
 * presentation reads: the selection, the compiled Plan,
 * the located subjects and the authored payloads stay their owners, and this
 * module only shapes what the Index, the source crumb and the one Card show.
 *
 * Nothing here writes: no selection command, no task, no acceptance, no
 * history, no renderer resource. `createStageSelectionView` owns the existing
 * `worldIndexModel` memo (one per mounted route) rather than re-creating its
 * relation index on every frame.
 */
import type {
	PlanEvaluation,
	PlanMembershipReason,
	PlanSourceMembership,
} from '@portfolio/layout-core/world';
import { planFragmentOf, planMembershipOf } from '@portfolio/layout-core/world';
import type { CameraFreeSceneDocument, ProjectEnvelope } from '@portfolio/project-model/units';
import type { SceneArtworkEntity, SceneEntity } from '@portfolio/project-model/scene';
import type { StageReadSnapshot } from '../accepted-read';
import type {
	StageCardActionRecord,
	StageCardSubject,
	StageCardWriterRecord,
	StageFacade,
	StageSubject,
} from '../stage-facade';
import type { StageSelectionEntry } from '../semantic-selection';
import { stageCardActions, stageCardFacts, stageCardWriter } from '../stage-contributions';
import {
	indexLabels,
	layoutKindWord,
	membershipKey,
	membershipLabel,
	sceneKindWord,
	type IndexLabel,
	type IndexLabelInput,
} from '../shell/index-labels';
import {
	createWorldIndexModel,
	resolveWorldScope,
	type WorldIndexModel,
	type WorldScope,
} from '../shell/world-index-model';
import { stageLayout, stageScene } from '../unit-stage-source';
import { sceneClusterById, sceneClusterOf } from '$lib/authoring/scene/selection-target';

/** One Index row before search: membership or a located subject. */
export type StageIndexEntry = {
	readonly group: string;
	readonly sourceId: string;
	readonly kindWord: string;
	readonly name: string | null;
	readonly eligible: boolean;
	readonly revealed: boolean;
	readonly membership: string;
	relation?: string;
};

type LayoutPayload = ReturnType<typeof stageLayout>;

/** A Region's name; an unnamed floor that carries a Space reads "*Space* floor" (SP3). */
function floorRegionName(layout: LayoutPayload, regionId: string): string | null {
	const name = layout.regions.find((region) => region.id === regionId)?.name;
	if (name !== undefined) return name;
	const space = layout.rooms.find((room) => room.floorRegionId === regionId);
	return space === undefined ? null : `${space.name} floor`;
}

/** The Index relation of a floor that carries a Space: "Floor of *Space*" (SP3 §11). */
function floorRelation(
	layout: LayoutPayload | null,
	sourceKind: string,
	sourceId: string,
): Pick<StageIndexEntry, 'relation'> {
	if (layout === null || sourceKind !== 'region') return {};
	const space = layout.rooms.find((room) => room.floorRegionId === sourceId);
	return space === undefined ? {} : { relation: `Floor of ${space.name}` };
}

/** The Card's identity line: authored/generated name, kind and Plan status. */
export type StageCardIdentity = {
	readonly sourceId: string;
	readonly label: string;
	readonly kind: string;
	readonly status: string;
};

/** The Card's contributed facts, name writer, field writer and scoped actions. */
export type StageWorldCardView = {
	readonly facts: readonly {
		readonly label: string;
		readonly value: string;
		readonly fieldId?: string;
	}[];
	readonly nameWriter: ReturnType<StageFacade['cardNameWriter']> | null;
	readonly writer: StageCardWriterRecord | null;
	readonly actions: readonly StageCardActionRecord[];
};

/** The stable document/Index read; selection and scope never rebuild it. */
export type StageIndexProjection = {
	readonly layoutPayload: ReturnType<typeof stageLayout> | null;
	readonly scenePayload: ReturnType<typeof stageScene> | null;
	readonly entries: readonly StageIndexEntry[];
	readonly labels: ReadonlyMap<string, IndexLabel>;
	readonly entryMap: ReadonlyMap<string, StageIndexEntry>;
	readonly worldIndex: WorldIndexModel;
	readonly sceneEntityOf: (
		entityId: string,
	) => ReturnType<typeof stageScene>['entities'][number] | null;
};

export type StageSelectionView = StageIndexProjection & {
	readonly selectedLocatorId: string | null;
	/** The canonical multi-identity selection; empty or one for a single subject. */
	readonly selectionSet: readonly StageSelectionEntry[];
	readonly isSelectionSet: boolean;
	readonly resolvedScope: WorldScope;
	readonly locationLabel: string;
	readonly selectedMembership: PlanMembershipReason | null;
	readonly cardIdentity: StageCardIdentity | null;
	readonly cardSubject: StageCardSubject | null;
	readonly selectedArtwork: SceneArtworkEntity | null;
	readonly referenceLabel: (reference: StageSelectionEntry['reference']) => string | null;
	readonly selectedWorldPoint: () => [number, number, number] | null;
	readonly sourceWorldPoint: (sourceId: string) => [number, number, number] | null;
};

export type StageSelectionViewInput = {
	/** The admitted source, or null before boot/admission. */
	readonly snapshot: StageReadSnapshot | null;
	/** The accepted envelope, already read by the route for its other owners. */
	readonly envelope: ProjectEnvelope | null;
	/** Accepted Scene→Room membership, read once by the route from the envelope. */
	readonly sceneRooms: ReadonlyMap<string, string>;
	readonly selection: StageSelectionEntry | null;
	/** The canonical ordered selection, so a set (no primary) still has a Card. */
	readonly selectionSet?: readonly StageSelectionEntry[];
	readonly planView: PlanEvaluation | null;
	readonly subjects: readonly StageSubject[];
	readonly scope: WorldScope;
};

export type StageWorldCardInput = {
	readonly facade: StageFacade | null;
	readonly subject: StageCardSubject | null;
	readonly datumMeters: number;
	readonly look: {
		readonly facts: readonly {
			readonly label: string;
			readonly value: string;
			readonly fieldId?: string;
		}[];
		readonly writer: StageCardWriterRecord | null;
		readonly actions: readonly StageCardActionRecord[];
	};
	/** Adapter registration/disposal signal: a new fact reaches the Card at once. */
	readonly revision: number;
};

function locatorOf(entry: StageSelectionEntry): string {
	if (entry.reference.domain === 'scene' && entry.reference.componentId !== null) {
		return `scene:part:${JSON.stringify([entry.reference.subject.id, entry.reference.componentId])}`;
	}
	return `${entry.reference.domain}:${
		entry.reference.subject.kind === 'room' ? 'room-floor' : entry.reference.subject.kind
	}:${entry.reference.subject.id}`;
}

/** The plan-space centre used by both selection reveal and Index bring-into-view. */
function layoutWorldPoint(
	plan: PlanEvaluation | null,
	sourceId: string,
): [number, number, number] | null {
	if (plan === null) return null;
	const fragment = planFragmentOf(plan, sourceId);
	if (fragment === undefined) return null;
	const points =
		fragment.geometry.kind === 'span'
			? [fragment.geometry.start, fragment.geometry.end]
			: fragment.geometry.kind === 'polyline'
				? fragment.geometry.polyline
				: fragment.geometry.polygon;
	if (points.length === 0) return null;
	const center = points.reduce<[number, number]>(
		(accumulator, point) => [
			accumulator[0] + point[0] / points.length,
			accumulator[1] + point[1] / points.length,
		],
		[0, 0],
	);
	return [center[0], fragment.elevationMeters, center[1]];
}

function sceneIndexRelation(
	cluster: ReturnType<typeof sceneClusterById>,
	entity: ReturnType<typeof stageScene>['entities'][number] | null,
	scene: ReturnType<typeof stageScene> | null,
): Pick<StageIndexEntry, 'relation'> {
	if (cluster !== null) return { relation: `Group · ${cluster.memberIds.length} items` };
	if (entity === null || scene === null) return {};
	const group = sceneClusterOf(scene, entity.id);
	return group === null ? {} : { relation: `${sceneKindWord(entity.kind)} · in ${group.name}` };
}

/**
 * The read-only selection projection for one frame.
 *
 * A missing payload (a boot state or a refused decode) yields empty Index
 * rows, never a throw: the route still renders its boot surface.
 */
function sceneIndexEntry(
	subject: StageSubject,
	scenePayload: CameraFreeSceneDocument | null,
	sceneEntityOf: (id: string) => SceneEntity | null,
) {
	const cluster =
		subject.reference.domain === 'scene' && subject.reference.subject.kind === 'cluster'
			? scenePayload === null
				? null
				: sceneClusterById(scenePayload, subject.reference.subject.id)
			: null;
	const entity =
		subject.reference.domain === 'scene' && subject.reference.subject.kind === 'entity'
			? sceneEntityOf(subject.reference.subject.id)
			: null;
	return {
		group:
			cluster !== null ? 'scene' : entity?.kind === 'light' ? 'light' : subject.reference.domain,
		sourceId: subject.id,
		kindWord:
			subject.reference.componentId !== null
				? 'Part'
				: cluster !== null
					? 'Group'
					: entity === null
						? 'Subject'
						: sceneKindWord(entity.kind),
		name:
			subject.reference.componentId !== null
				? subject.label
				: (cluster?.name ?? entity?.name ?? null),
		eligible: true,
		revealed: false,
		membership: 'included' as const,
		...sceneIndexRelation(cluster, entity, scenePayload),
	};
}

export function createStageSelectionView() {
	const worldIndexModel = createWorldIndexModel();
	let indexKey: {
		readonly snapshot: StageReadSnapshot | null;
		readonly envelope: ProjectEnvelope | null;
		readonly sceneRooms: ReadonlyMap<string, string>;
		readonly planView: PlanEvaluation | null;
		readonly subjects: readonly StageSubject[];
	} | null = null;
	let indexValue: StageIndexProjection | null = null;

	function indexFor(input: StageSelectionViewInput): StageIndexProjection {
		const cached = indexKey;
		if (
			cached !== null &&
			cached.snapshot === input.snapshot &&
			cached.envelope === input.envelope &&
			cached.sceneRooms === input.sceneRooms &&
			cached.planView === input.planView &&
			cached.subjects === input.subjects
		) {
			return indexValue!;
		}

		let layoutPayload: ReturnType<typeof stageLayout> | null = null;
		let scenePayload: ReturnType<typeof stageScene> | null = null;
		if (input.snapshot !== null) {
			try {
				layoutPayload = stageLayout(input.snapshot);
			} catch {
				layoutPayload = null;
			}
			try {
				scenePayload = stageScene(input.snapshot);
			} catch {
				scenePayload = null;
			}
		}

		const layoutNameOf = (sourceKind: string, sourceId: string): string | null => {
			if (layoutPayload === null) return null;
			if (sourceKind === 'wall') {
				return layoutPayload.walls.find((wall) => wall.id === sourceId)?.name ?? null;
			}
			if (sourceKind === 'opening') {
				return layoutPayload.openings.find((opening) => opening.id === sourceId)?.name ?? null;
			}
			if (sourceKind === 'room-floor' || sourceKind === 'room') {
				return layoutPayload.rooms.find((room) => room.id === sourceId)?.name ?? null;
			}
			if (sourceKind === 'region') return floorRegionName(layoutPayload, sourceId);
			return null;
		};

		const layoutKindWordOf = (sourceKind: string, sourceId: string): string => {
			if (sourceKind === 'opening') {
				const opening = layoutPayload?.openings.find((candidate) => candidate.id === sourceId);
				return layoutKindWord(sourceKind, opening?.kind);
			}
			if (sourceKind === 'room-floor' || sourceKind === 'room') {
				const room = layoutPayload?.rooms.find((candidate) => candidate.id === sourceId);
				const open = !!room?.virtualEdges.length || room?.floorRegionId !== undefined;
				return layoutKindWord(sourceKind, undefined, open, !!room?.round);
			}
			return layoutKindWord(sourceKind);
		};

		const sceneEntityOf = (entityId: string) =>
			scenePayload?.entities.find((entity) => entity.id === entityId) ?? null;

		const entries: StageIndexEntry[] = [];
		if (input.planView !== null) {
			for (const membership of input.planView.membership) {
				entries.push({
					group: membership.sourceKind,
					sourceId: `layout:${membership.sourceKind}:${membership.sourceId}`,
					kindWord: layoutKindWordOf(membership.sourceKind, membership.sourceId),
					name: layoutNameOf(membership.sourceKind, membership.sourceId),
					eligible: membership.eligible,
					revealed: membership.revealed,
					membership: membershipKey(membership),
					...floorRelation(layoutPayload, membership.sourceKind, membership.sourceId),
				});
			}
		}
		for (const subject of input.subjects)
			entries.push(sceneIndexEntry(subject, scenePayload, sceneEntityOf));

		const labels = indexLabels(
			entries.map(
				(entry): IndexLabelInput => ({
					identity: entry.sourceId,
					kind: entry.kindWord,
					name: entry.name,
				}),
			),
		);
		const entryMap = new Map(entries.map((entry) => [entry.sourceId, entry] as const));

		const worldIndex = worldIndexModel(
			layoutPayload,
			entries.map((entry) => ({
				...entry,
				label: labels.get(entry.sourceId)?.label ?? entry.kindWord,
				authored: labels.get(entry.sourceId)?.authored ?? false,
				kind: entry.kindWord,
			})),
			input.snapshot?.domain.name ?? 'Project',
			input.envelope === null ? new Map() : input.sceneRooms,
		);

		const value: StageIndexProjection = {
			layoutPayload,
			scenePayload,
			entries,
			labels,
			entryMap,
			worldIndex,
			sceneEntityOf,
		};
		indexKey = {
			snapshot: input.snapshot,
			envelope: input.envelope,
			sceneRooms: input.sceneRooms,
			planView: input.planView,
			subjects: input.subjects,
		};
		indexValue = value;
		return value;
	}

	return {
		read(input: StageSelectionViewInput): StageSelectionView {
			const index = indexFor(input);
			const { layoutPayload, scenePayload, entries, labels, entryMap, worldIndex, sceneEntityOf } =
				index;
			const selectedLocatorId = input.selection === null ? null : locatorOf(input.selection);
			const resolvedScope = resolveWorldScope(worldIndex, input.scope);
			const locationLabel = worldIndex.contexts
				.filter((context) => context.id === 'project' || context.id === resolvedScope)
				.map((context) => context.label)
				.join(' › ');

			const selectedMembershipRow = ((): PlanSourceMembership | null => {
				const selected = input.selection;
				const plan = input.planView;
				if (plan === null || selected === null || selected.reference.domain !== 'layout')
					return null;
				return planMembershipOf(plan, selected.reference.subject.id) ?? null;
			})();

			const selectionSet = input.selectionSet ?? [];
			const isSelectionSet = input.selection === null && selectionSet.length >= 2;
			const cardIdentity = ((): StageCardIdentity | null => {
				if (isSelectionSet) return selectionSetIdentity(selectionSet.length);
				const selected = input.selection;
				if (selected === null) return null;
				const opening = openingCardIdentity(layoutPayload, selected.reference);
				if (opening !== null) return opening;
				const entry = entryMap.get(selectedLocatorId ?? '');
				const label = labels.get(selectedLocatorId ?? '');
				const domainWord = selected.reference.domain === 'layout' ? 'Layout' : 'Scene';
				const cluster =
					selected.reference.domain === 'scene' && scenePayload !== null
						? selected.reference.subject.kind === 'cluster'
							? sceneClusterById(scenePayload, selected.reference.subject.id)
							: selected.reference.subject.kind === 'entity'
								? sceneClusterOf(scenePayload, selected.reference.subject.id)
								: null
						: null;
				// A group's kind line is its size; a member's names the group it is drilled in.
				const kind =
					cluster === null
						? (entry?.kindWord ?? domainWord)
						: selected.reference.subject.kind === 'cluster'
							? `Group · ${cluster.memberIds.length} items`
							: `${entry?.kindWord ?? domainWord} · in`;
				return {
					sourceId: selected.reference.subject.id,
					label: label?.label ?? entry?.kindWord ?? domainWord,
					kind,
					status:
						selected.reference.domain !== 'layout'
							? domainWord
							: selectedMembershipRow !== null
								? membershipLabel(membershipKey(selectedMembershipRow))
								: 'Not in the current Plan',
					...levelIdentity(worldIndex, selected.reference),
				};
			})();

			const cardSubject = ((): StageCardSubject | null => {
				const selected = input.selection;
				if (selected === null || isSelectionSet) return null;
				return {
					sourceId: selected.reference.subject.id,
					sourceKind: selected.reference.subject.kind,
					reference: selected.reference,
					ref: selected.representation ?? null,
				};
			})();

			const selectedArtwork = ((): SceneArtworkEntity | null => {
				if (cardSubject?.reference?.domain !== 'scene') return null;
				const entity = scenePayload?.entities.find(
					(candidate) => candidate.id === cardSubject.sourceId,
				);
				return entity?.kind === 'artwork' ? entity : null;
			})();

			const referenceLabel = (reference: StageSelectionEntry['reference']): string | null => {
				const kind = reference.subject.kind === 'room' ? 'room-floor' : reference.subject.kind;
				return labels.get(`${reference.domain}:${kind}:${reference.subject.id}`)?.label ?? null;
			};

			const selectedWorldPoint = (): [number, number, number] | null => {
				const plan = input.planView;
				const selected = input.selection;
				if (plan === null || selected === null) return null;
				if (selected.reference.domain !== 'layout') {
					const subject = input.subjects.find(
						(item) =>
							item.reference.domain === selected.reference.domain &&
							item.reference.subject.id === selected.reference.subject.id,
					);
					return subject === undefined ? null : [...subject.worldPoint];
				}
				return layoutWorldPoint(plan, selected.reference.subject.id);
			};

			const sourceWorldPoint = (sourceId: string): [number, number, number] | null => {
				const subject = input.subjects.find((item) => item.id === sourceId);
				if (subject !== undefined) return [...subject.worldPoint];
				const layoutId = sourceId.startsWith('layout:')
					? sourceId.slice(sourceId.indexOf(':', 7) + 1)
					: sourceId;
				return layoutWorldPoint(input.planView, layoutId);
			};

			return {
				layoutPayload,
				scenePayload,
				entries,
				labels,
				entryMap,
				selectedLocatorId,
				selectionSet,
				isSelectionSet,
				worldIndex,
				resolvedScope,
				locationLabel,
				selectedMembership: selectedMembershipRow?.reason ?? null,
				cardIdentity,
				cardSubject,
				selectedArtwork,
				referenceLabel,
				selectedWorldPoint,
				sourceWorldPoint,
				sceneEntityOf,
			};
		},
	};
}

/** The Card's contributed read for one selection; pure and write-free. */
export function stageWorldCardView(input: StageWorldCardInput): StageWorldCardView {
	void input.revision;
	const subject = input.subject;
	if (subject === null) {
		return { facts: [], nameWriter: null, writer: null, actions: [] };
	}
	const reference = subject.reference;
	if (reference === undefined) {
		return { facts: [], nameWriter: null, writer: null, actions: [] };
	}
	const own =
		reference.domain === 'layout' ? [{ label: 'Datum', value: `${input.datumMeters} m` }] : [];
	return {
		facts: [...stageCardFacts(input.facade, subject, own), ...input.look.facts],
		nameWriter: input.facade?.cardNameWriter(subject) ?? null,
		writer: input.look.writer ?? stageCardWriter(input.facade, subject),
		actions: [
			...(input.facade === null ? [] : stageCardActions(input.facade, subject)),
			...input.look.actions,
		],
	};
}

/** ML8: a Level is no published subject; its Card names it from the Index. */
function selectionSetIdentity(count: number): StageCardIdentity {
	return {
		sourceId: 'selection-set',
		label: `${count} selected`,
		kind: 'Selection',
		status: 'Scene',
	};
}

/**
 * ML10 — an opening is not a Plan membership row, so the Index has no entry for
 * it; its Card still reads `Opening` with its authored name or `Opening n`,
 * never the domain word.
 */
function openingCardIdentity(
	layout: ReturnType<typeof stageLayout> | null,
	reference: StageSelectionEntry['reference'],
): StageCardIdentity | null {
	if (layout === null || reference.domain !== 'layout') return null;
	if ((reference.subject.kind as string) !== 'void') return null;
	const voidRecord = layout.voids.find(({ id }) => id === reference.subject.id);
	if (voidRecord === undefined) return null;
	const labels = indexLabels(
		layout.voids.map((candidate) => ({
			identity: candidate.id,
			kind: 'Opening',
			name: candidate.name ?? null,
		})),
	);
	return {
		sourceId: voidRecord.id,
		label: labels.get(voidRecord.id)?.label ?? 'Opening',
		kind: 'Opening',
		status: 'Layout',
	};
}

function levelIdentity(
	worldIndex: WorldIndexModel,
	reference: StageSelectionEntry['reference'],
): { label: string; kind: string; status: string } | null {
	if (reference.subject.kind !== 'level') return null;
	const level = worldIndex.levels.find(({ id }) => id === reference.subject.id);
	return level === undefined ? null : { label: level.name, kind: 'Level', status: 'Layout' };
}
