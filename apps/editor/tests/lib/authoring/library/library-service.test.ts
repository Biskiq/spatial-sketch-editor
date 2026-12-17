/**
 * T2.S8 U5 — the Library service over a real unit coordinator.
 *
 * Selecting users writes nothing; Apply is exactly one assignment or one
 * `scene-finish-patch`, and Undo restores the project. A draft can be opened
 * and stepped with an empty history; its Apply is the single write, with the
 * Finish Card's in-place / just-this / all reach. A target wearing another
 * Finish refuses in place and preserves the draft.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SceneEntity, SceneMaterialInstance, SceneSurfaceRef } from '@portfolio/project-model/scene';
import type { SemanticReference } from '@portfolio/project-model/references';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { SCENE_UNIT_FORMAT_VERSION } from '@portfolio/project-model/units';
import { createFinishPlanners } from '@portfolio/project-model/scene-planning';
import { createFinishAuthoring } from '$lib/authoring/look/finish-authoring.svelte';
import { libraryWorldTargetOf } from '$lib/authoring/library/library-target';
import type { LibraryItemDraft } from '$lib/authoring/library/library-draft';
import { createTransferAttempt, type ItemDraftInput } from '$lib/authoring/library/library-transfer-attempt';
import type { DraftTargets } from '$lib/authoring/materials/material-set';
import type { Recipe } from '@portfolio/project-model/materials';
import { createMemoryPaintPreferences } from '$lib/authoring/look/paint-preferences';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { getMaterial, materialById } from '$lib/content/materials';
import type { MaterialId } from '$lib/types/materials';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
	unitRevision
} from '../__fixtures__/unit-envelope-fixtures';

const label = (id: MaterialId): string => (materialById.has(id) ? getMaterial(id).label : id);
const facts = materialTreatmentFacts(label);

function box(id: string, finish?: string): SceneEntity {
	return {
		kind: 'primitive',
		id,
		name: id,
		position: [0, 0, 0],
		rotation: [0, 0, 0],
		primitive: 'box',
		dimensions: { width: 1, height: 1, depth: 1 },
		materialId: 'wood-oak-veneer',
		castShadow: true,
		receiveShadow: true,
		...(finish === undefined ? {} : { materialInstanceId: finish })
	} as SceneEntity;
}

type ItemTransferInput = {
	readonly itemId: string;
	readonly contentId: string;
	readonly recipeHash: string;
	readonly name: string;
	readonly recipe: Recipe;
	readonly target?: unknown;
	readonly targets?: {
		readonly entityIds: readonly string[];
		readonly surfaces: readonly unknown[];
	};
	readonly stale?: () => boolean;
};

type ItemTransferOutcome =
	| { readonly ok: true; readonly finishId: string }
	| { readonly ok: false; readonly message: string };

async function harness(input: {
	readonly entities: readonly SceneEntity[];
	readonly materials?: readonly SceneMaterialInstance[];
	readonly surfaces?: readonly { surface: SceneSurfaceRef; finish: unknown }[];
	readonly transferItemDraft?: (input: ItemTransferInput) => Promise<ItemTransferOutcome>;
}) {
	const layout = createEmptyWallFirstLayoutDocument();
	layout.junctions = [
		{ id: 'a', point: [0, 0] },
		{ id: 'b', point: [4, 0] }
	];
	layout.walls = [
		{ levelId: 'floor',  id: 'wall', startJunctionId: 'a', endJunctionId: 'b', thickness: 0.2, height: 3,
		top: { kind: 'level' }, centerline: { kind: 'line' } }
	];
	const project = await createUnitProject({
		id: 'project-library',
		name: 'Library',
		layout,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION,
			textures: [],
			materials: [...(input.materials ?? [])],
			entities: [...input.entities],
			palette: [],
			...(input.surfaces === undefined ? {} : { surfaceFinishes: input.surfaces as never })
		}
	});
	const revision = unitRevision(project.id);
	const admitted = await admitUnitProject(project, revision);
	if (admitted.kind !== 'admitted') throw new Error(`fixture not admitted: ${admitted.message}`);
	const coordinator = await createUnitCoordinator({
		baseline: {
			revision,
			source: admitted.project,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId
		},
		planners: createFinishPlanners({
			labelForMaterial: label,
			treatmentFacts: facts,
			targetAnalysis: (requests) =>
				requests.map((request) => ({
					subject: request.subject,
					geometryRevision: request.expectedGeometryRevision,
					metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
					draws: [{ drawKey: request.subject, uvSets: [0], normalFrameSets: [0] }]
				})) as never
		}),
		mintRevisionId: (ordinal) => `revision-${ordinal + 1}`
	});
	const accepted: string[] = [];
	const notices: string[] = [];
	let primary: SemanticReference | null = null;
	let ordered: { reference: SemanticReference }[] = [];
	const snapshot = () => {
		const source = coordinator.current().source;
		return attachUnitStageSource(
			{
				...admitted.snapshot,
				acceptedRevision: coordinator.acceptedRevision(),
				domain: {
					...admitted.snapshot.domain,
					scene: source.units.scene.data,
					unitRevisions: {
						...admitted.snapshot.domain.unitRevisions,
						scene: source.units.scene.header.contentRevision,
						layout: source.units.layout.header.contentRevision
					}
				}
			} as never,
			source
		);
	};
	const services = {
		stage: {
			snapshot,
			selectionState: () => ({ ordered, primary }),
			setSelection: (state: { ordered: { reference: SemanticReference }[]; primary: SemanticReference | null }) => {
				ordered = state.ordered;
				primary = state.primary;
				return { kind: 'selected' as const };
			}
		},
		authoring: {
			accept: async (intent: Parameters<typeof coordinator.accept>[0]) => {
				const result = await coordinator.accept(intent);
				if (result.kind === 'accepted') accepted.push(intent.kind);
				return result.kind === 'accepted'
					? { kind: 'installed' as const }
					: {
							kind: 'refused' as const,
							code: (result as { code?: string }).code,
							reason: (result as { reason?: string | null }).reason ?? null,
							message: (result as { message?: string }).message ?? ''
						};
			}
		}
	} as unknown as StageAdapterServices;
	const finishes = createFinishAuthoring({
		services: () => services,
		onNotice: (message) => notices.push(message),
		openFinishes: () => undefined,
		armPaint: () => undefined,
		openLibrarySwap: () => undefined,
		preferences: createMemoryPaintPreferences(),
		...(input.transferItemDraft === undefined
			? {}
			: { transferItemDraft: input.transferItemDraft as never })
	});
	const scene = () => coordinator.current().source.units.scene.data;
	const entityReference = (id: string): SemanticReference => {
		const current = snapshot();
		return {
			version: 1,
			domain: 'scene',
			revision: { kind: 'exact', contentRevision: current.domain.unitRevisions.scene },
			subject: { kind: 'entity', id },
			instancePath: [],
			location: { kind: 'project-root' },
			componentId: null,
			capabilityId: null
		};
	};
	const selectEntity = (id: string): void => {
		primary = entityReference(id);
		ordered = [{ reference: primary }];
	};
	return {
		coordinator,
		finishes,
		accepted,
		notices,
		scene,
		selectEntity,
		envelope: () => coordinator.current().source,
		selection: () => ({ ordered, primary }),
	};
}


const SAVED_RECIPE: Recipe = {
	profile: 'pbr-metallic-roughness/v1',
	color: '#c8a078',
	roughness: 0.55,
	metalness: 0.1,
	occlusionStrength: 0.9,
	normalScale: 1,
	mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
	maps: {}
};

function savedItem(overrides: Partial<LibraryItemDraft> = {}): LibraryItemDraft {
	return {
		itemId: '11111111-1111-4111-8111-111111111111',
		contentId: `sha256-${'b'.repeat(64)}`,
		originalName: 'Saved oak',
		originalRecipe: SAVED_RECIPE,
		recipeHash: `sha256-${'c'.repeat(64)}`,
		images: [],
		sources: new Map(),
		...overrides
	};
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe('T2.S8 U5 — Library service', () => {
	it('browses 21 curated entries and selects every user without a write', async () => {
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Lobby oak',
			base: { catalogue: 'wood-oak-veneer' },
			overrides: { roughness: 0.9 }
		};
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		const entries = fx.finishes.libraryBrowse();
		expect(entries.filter((entry) => entry.source === 'curated')).toHaveLength(21);
		expect(entries[0]).toMatchObject({
			key: 'project:oak',
			name: 'Lobby oak',
			usage: 2,
			userKeys: ['entity:a', 'entity:b']
		});
		fx.selectEntity('a');
		expect(fx.finishes.libraryTarget()).toMatchObject({ kind: 'entity', key: 'entity:a', label: 'a' });
		expect(await fx.finishes.selectFinishUsers({ project: 'oak' })).toBe(true);
		expect(fx.accepted).toEqual([]);
		expect(fx.selection().ordered).toHaveLength(2);
		expect(fx.selection().primary).toMatchObject({ subject: { kind: 'entity', id: 'a' } });

		// This World: the sole user qualifies; the selected one wins when a shared
		// Finish has two, and an unrelated selection never invents a target.
		const entry = entries[0]!;
		expect(entry.mapFacts?.map((fact) => fact.role)).toEqual(
			expect.arrayContaining(['color', 'normal', 'roughness']),
		);
		expect(entry.mapFacts?.every((fact) => fact.provenance === 'base')).toBe(true);
		const one = await harness({ entities: [box('a', 'oak')], materials: [shared] });
		expect(libraryWorldTargetOf(one.finishes.libraryBrowse()[0]!, null, one.envelope())).toEqual({
			target: { kind: 'entity', entityId: 'a' },
			reason: null,
		});
		expect(libraryWorldTargetOf(entry, null, fx.envelope())).toEqual({
			target: null,
			reason: 'Select a placed use to see it in this room',
		});
		fx.selectEntity('b');
		expect(libraryWorldTargetOf(entry, fx.selection().primary, fx.envelope())).toEqual({
			target: { kind: 'entity', entityId: 'b' },
			reason: null,
		});
		fx.selectEntity('a');
		expect(libraryWorldTargetOf(entry, fx.selection().primary, fx.envelope())).toEqual({
			target: { kind: 'entity', entityId: 'a' },
			reason: null,
		});
	});

	it('applies a browsed material to the selection as one assignment and one Undo', async () => {
		const fx = await harness({ entities: [box('a')] });
		fx.selectEntity('a');
		expect(await fx.finishes.applyLibraryFinish({ curated: 'wood-walnut-veneer' })).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-assign']);
		expect((fx.scene().entities[0] as { materialId?: string }).materialId).toBe('wood-walnut-veneer');
		expect((await fx.coordinator.undo()).kind).toBe('restored');
		expect((fx.scene().entities[0] as { materialId?: string }).materialId).toBe('wood-oak-veneer');
	});

	it('opens and steps a draft with no history, then applies as derived reuse without mutating the source Finish', async () => {
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Lobby oak',
			base: { catalogue: 'wood-oak-veneer' },
			overrides: { roughness: 0.9 }
		};
		const fx = await harness({ entities: [box('a', 'oak')], materials: [shared] });
		fx.selectEntity('a');
		expect(fx.finishes.libraryDraft).toBeNull();
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(fx.accepted).toEqual([]);
		expect(fx.finishes.libraryDraft?.step).toBe('gloss');
		const status = fx.finishes.libraryDraftStatus();
		expect(status).toMatchObject({ active: true, canApply: true, changed: true, targetLabel: 'a', canPaint: true });
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-assign']);
		expect(fx.finishes.libraryDraft).toBeNull();
		// Source Finish definition stays byte-identical; target gets a new derived Finish.
		expect(fx.scene().materials.find((m) => m.id === 'oak')).toEqual(shared);
		const assignedId = (fx.scene().entities[0] as { materialInstanceId?: string }).materialInstanceId;
		expect(assignedId).not.toBe('oak');
		expect(fx.scene().materials.find((m) => m.id === assignedId)?.overrides?.roughness).toBeLessThan(0.9);
		expect((await fx.coordinator.undo()).kind).toBe('restored');
		expect((fx.scene().entities[0] as { materialInstanceId?: string }).materialInstanceId).toBe('oak');
	});

	it('applies an edited draft to one user of a shared project Finish, leaving the other user and definition untouched, and reuses it on a second Apply', async () => {
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Lobby oak',
			base: { catalogue: 'wood-oak-veneer' },
			overrides: { roughness: 0.9 }
		};
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		fx.selectEntity('a');
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-assign']);
		expect(fx.scene().materials).toHaveLength(2);
		const created = fx.scene().materials.find((material) => material.id !== 'oak');
		expect((fx.scene().entities.find((entity) => entity.id === 'a') as { materialInstanceId?: string }).materialInstanceId).toBe(created?.id);
		expect((fx.scene().entities.find((entity) => entity.id === 'b') as { materialInstanceId?: string }).materialInstanceId).toBe('oak');
		expect(fx.scene().materials.find((m) => m.id === 'oak')).toEqual(shared);

		// Applying the same edited draft to `b` reuses the Finish created above (no 3rd Finish)
		fx.selectEntity('b');
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.scene().materials).toHaveLength(2);
		expect((fx.scene().entities.find((entity) => entity.id === 'b') as { materialInstanceId?: string }).materialInstanceId).toBe(created?.id);
	});

	it('materializes a curated draft for its user via derive reuse, then Undo returns the curated normal form', async () => {
		const fx = await harness({ entities: [box('a')] });
		fx.selectEntity('a');
		expect(fx.finishes.openLibraryDraft({ curated: 'wood-oak-veneer' })).toBe(true);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-assign']);
		expect(fx.scene().materials).toHaveLength(1);
		expect((fx.scene().entities[0] as { materialInstanceId?: string }).materialInstanceId).toBe(fx.scene().materials[0]?.id);
		expect((await fx.coordinator.undo()).kind).toBe('restored');
		expect(fx.scene().materials).toHaveLength(0);
		expect((fx.scene().entities[0] as { materialInstanceId?: string }).materialInstanceId).toBeUndefined();
	});

	it('applies an edited draft to a target wearing another Finish without mutating either Finish', async () => {
		const oak: SceneMaterialInstance = {
			id: 'oak',
			name: 'Oak',
			base: { catalogue: 'wood-oak-veneer' },
			overrides: { roughness: 0.9 }
		};
		const walnut: SceneMaterialInstance = {
			id: 'walnut',
			name: 'Walnut',
			base: { catalogue: 'wood-walnut-veneer' },
			overrides: { roughness: 0.9 }
		};
		const fx = await harness({
			entities: [box('a', 'oak'), box('b', 'walnut')],
			materials: [oak, walnut]
		});
		fx.selectEntity('b');
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(fx.finishes.libraryDraftStatus()).toMatchObject({ canApply: true, changed: true, canPaint: true });
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-assign']);
		expect(fx.scene().materials.find((m) => m.id === 'oak')).toEqual(oak);
		expect(fx.scene().materials.find((m) => m.id === 'walnut')).toEqual(walnut);
		expect(fx.scene().materials).toHaveLength(3);
	});

	it('assigns an unchanged draft to another target as one Undo', async () => {
		const oak: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-oak-veneer' }, overrides: { color: '#a07850' } } as SceneMaterialInstance;
		const walnut: SceneMaterialInstance = { id: 'walnut', name: 'Walnut', base: { catalogue: 'wood-walnut-veneer' }, overrides: { roughness: 0.9 } };
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'walnut')], materials: [oak, walnut] });
		fx.selectEntity('b');
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		expect(fx.finishes.libraryDraftStatus()).toMatchObject({ canApply: true, changed: false, canPaint: true });
		expect(fx.finishes.libraryDraftPreview()?.instance.id).toBe('oak');
		expect(await fx.finishes.applyLibraryDraft()).toBe(true);
		expect(fx.accepted).toHaveLength(1);
		expect((fx.scene().entities[1] as { materialInstanceId?: string }).materialInstanceId).toBe('oak');
		expect(fx.finishes.libraryDraft).toBeNull();
		expect((await fx.coordinator.undo()).kind).toBe('restored');
		expect((fx.scene().entities[1] as { materialInstanceId?: string }).materialInstanceId).toBe('walnut');
	});

	it('retargets the draft preview and arms Use for Paint on an edited draft, resolving once and reusing on the second stroke', async () => {
		const oak: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-oak-veneer' }, overrides: { color: '#a07850' } } as SceneMaterialInstance;
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [oak] });
		fx.selectEntity('a');
		const before = fx.selection();
		expect(fx.finishes.openLibraryDraft({ project: 'oak' })).toBe(true);
		expect(fx.finishes.libraryDraftTarget()?.label).toBe('a');
		const moved = fx.finishes.retargetLibraryDraft({ kind: 'entity', entityId: 'b' });
		expect(moved).toBe(true);
		expect(fx.finishes.libraryDraftTarget()?.label).toBe('b');
		expect(fx.finishes.retargetLibraryDraft({ kind: 'entity', entityId: 'missing' })).toBe(false);
		expect(fx.finishes.libraryDraftTarget()?.label).toBe('b');
		expect(fx.selection()).toEqual(before);
		fx.finishes.setLibraryDraftStep('gloss');
		expect(fx.finishes.libraryDraftPreview()?.users).toEqual([fx.finishes.libraryDraftTarget()?.key]);
		expect(fx.finishes.paintLibraryDraft()).toBe(true);
		expect(fx.finishes.libraryDraft).toBeNull();
		expect(fx.finishes.activePick?.kind).toBe('draft');
		expect(fx.accepted).toEqual([]);
		// First stroke creates one Finish and re-arms its key; second stroke reuses it without adding another.
		expect(await fx.finishes.paintEntities(['a'])).toBe('accepted');
		expect(fx.scene().materials).toHaveLength(2);
		expect(fx.finishes.activePick?.kind).toBe('finish');
		expect(await fx.finishes.paintEntities(['b'])).toBe('accepted');
		expect(fx.scene().materials).toHaveLength(2);
	});

	it('swaps the Card target through the treatment-preserving command and refuses a stale reach', async () => {
		const oak: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-oak-veneer' }, overrides: { roughness: 0.9 } };
		const fx = await harness({ entities: [box('a', 'oak')], materials: [oak] });
		const target = { kind: 'entity' as const, entityId: 'a' };
		expect(fx.finishes.requestLibrarySwap(target, 'a')).toBe(true);
		expect(fx.finishes.librarySwap).toMatchObject({ place: 'a', currentId: 'wood-oak-veneer', users: 1 });
		expect(await fx.finishes.applyLibrarySwap('wood-oak-veneer')).toMatchObject({ ok: false });
		expect(fx.accepted).toEqual([]);
		expect(await fx.finishes.applyLibrarySwap('wood-walnut-veneer')).toEqual({ ok: true });
		expect(fx.accepted).toHaveLength(1);
		const finish = fx.scene().materials.find((material) => material.id === (fx.scene().entities[0] as { materialInstanceId?: string }).materialInstanceId);
		const worn = fx.scene().entities[0] as { materialId?: string };
		expect(finish?.base ?? { catalogue: worn.materialId }).toEqual({ catalogue: 'wood-walnut-veneer' });
		fx.finishes.clearLibrarySwap();
		expect(await fx.finishes.applyLibrarySwap('wood-oak-veneer')).toMatchObject({ ok: false });
	});
	it('paints a saved item draft across the first stroke and re-arms the returned Finish', async () => {
		const transfer = vi.fn(async (_input: ItemTransferInput): Promise<ItemTransferOutcome> => ({ ok: true, finishId: 'finish-9' }));
		const fx = await harness({ entities: [box('a'), box('b')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		expect(fx.finishes.libraryDraftStatus()).toMatchObject({ canPaint: true });
		expect(fx.finishes.paintLibraryDraft()).toBe(true);
		expect(fx.finishes.activePick?.kind).toBe('item-draft');
		expect(fx.accepted).toEqual([]);
		expect(await fx.finishes.paintEntities(['a', 'b'])).toBe('accepted');
		expect(transfer).toHaveBeenCalledTimes(1);
		expect(transfer.mock.calls[0]![0].targets).toEqual({ entityIds: ['a', 'b'], surfaces: [] });
		expect(fx.finishes.libraryDraft).toBeNull();
		expect(fx.finishes.activePick).toMatchObject({ kind: 'finish', key: 'project:finish-9' });
		// The second stroke reuses the returned key; it never transfers again.
		await fx.finishes.paintEntities(['b']);
		expect(transfer).toHaveBeenCalledTimes(1);
	});

	it('keeps a saved item draft armed when its first-stroke transfer refuses', async () => {
		const transfer = vi.fn(async (_input: ItemTransferInput): Promise<ItemTransferOutcome> => ({ ok: false, message: 'That material is gone.' }));
		const fx = await harness({ entities: [box('a')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		expect(fx.finishes.paintLibraryDraft()).toBe(true);
		expect(await fx.finishes.paintEntities(['a'])).toBe('refused');
		expect(transfer).toHaveBeenCalledTimes(1);
		expect(fx.finishes.libraryDraft).toBeNull();
		expect(fx.finishes.activePick?.kind).toBe('item-draft');
		expect(fx.notices).toContain('That material is gone.');
	});

	it('paints a saved item draft across a first surface stroke through the same transfer', async () => {
		const transfer = vi.fn(async (_input: ItemTransferInput): Promise<ItemTransferOutcome> => ({ ok: true, finishId: 'finish-10' }));
		const fx = await harness({ entities: [box('a')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		expect(fx.finishes.paintLibraryDraft()).toBe(true);
		const surface = { kind: 'wall-side', wallId: 'wall', side: 'left' } as const;
		expect(await fx.finishes.paintSurface([surface])).toBe(true);
		expect(transfer).toHaveBeenCalledTimes(1);
		expect(transfer.mock.calls[0]![0].targets).toEqual({ entityIds: [], surfaces: [surface] });
		expect(typeof transfer.mock.calls[0]![0].stale).toBe('function');
		expect(fx.finishes.activePick).toMatchObject({ kind: 'finish', key: 'project:finish-10' });
	});

	it('rejects retargeting while a saved item transfer is in flight and keeps its captured target', async () => {
		const reply = deferred<ItemTransferOutcome>();
		const transfer = vi.fn((_input: ItemTransferInput) => reply.promise);
		const fx = await harness({ entities: [box('a'), box('b')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		const applying = fx.finishes.applyLibraryDraft();
		await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
		expect(transfer.mock.calls[0]![0].target).toMatchObject({ kind: 'entity', entityId: 'a' });
		expect(fx.finishes.retargetLibraryDraft({ kind: 'entity', entityId: 'b' })).toBe(false);
		expect(fx.finishes.libraryDraftTarget()?.label).toBe('a');
		reply.resolve({ ok: true, finishId: 'finish-11' });
		expect(await applying).toBe(true);
		expect(fx.finishes.libraryDraft).toBeNull();
	});

	it('refuses a saved item transfer when its captured recipe changes in flight', async () => {
		const reply = deferred<ItemTransferOutcome>();
		const transfer = vi.fn(async (input: ItemTransferInput): Promise<ItemTransferOutcome> => {
			const transferred = await reply.promise;
			return input.stale?.()
				? { ok: false, message: 'The draft changed before the material could be added.' }
				: transferred;
		});
		const fx = await harness({ entities: [box('a')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		const applying = fx.finishes.applyLibraryDraft();
		await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
		fx.finishes.setLibraryDraftStep('gloss');
		expect(transfer.mock.calls[0]![0].stale?.()).toBe(true);
		reply.resolve({ ok: true, finishId: 'finish-12' });
		expect(await applying).toBe(false);
		expect(fx.accepted).toEqual([]);
		expect(fx.finishes.libraryDraft).not.toBeNull();
		expect(fx.finishes.libraryDraftStatus().reason).toBe(
			'The draft changed before the material could be added.',
		);
	});

	it('refuses a saved item transfer when the same item id now has a different content id', async () => {
		const reply = deferred<ItemTransferOutcome>();
		const transfer = vi.fn(async (input: ItemTransferInput): Promise<ItemTransferOutcome> => {
			const transferred = await reply.promise;
			return input.stale?.()
				? { ok: false, message: 'The draft changed before the material could be added.' }
				: transferred;
		});
		const fx = await harness({ entities: [box('a')], transferItemDraft: transfer });
		fx.selectEntity('a');
		expect(fx.finishes.openItemLibraryDraft(savedItem())).toBe(true);
		const applying = fx.finishes.applyLibraryDraft();
		await vi.waitFor(() => expect(transfer).toHaveBeenCalledTimes(1));
		fx.finishes.openItemLibraryDraft(
			savedItem({ contentId: `sha256-${'d'.repeat(64)}` }),
		);
		expect(transfer.mock.calls[0]![0].stale?.()).toBe(true);
		reply.resolve({ ok: true, finishId: 'finish-13' });
		expect(await applying).toBe(false);
		expect(fx.accepted).toEqual([]);
		expect(fx.finishes.libraryDraft?.item?.contentId).toBe(`sha256-${'d'.repeat(64)}`);
	});
});

describe('saved-item transfer attempt identity', () => {
	const input: ItemDraftInput = {
		itemId: 'item-1',
		contentId: 'content-1',
		recipeHash: 'recipe-hash',
		name: 'Linen',
		recipe: { id: 'linen' } as unknown as ItemDraftInput['recipe']
	};
	const targets: DraftTargets = { entityIds: ['e1'], surfaces: [] };

	it('reuses the id on retry and settles into a new attempt for a changed edit or reach', () => {
		const attempt = createTransferAttempt();
		const first = attempt.id(input, targets);
		expect(attempt.id(input, targets)).toBe(first);
		expect(attempt.id({ ...input, name: 'Linen 2' }, targets)).not.toBe(first);
		expect(attempt.id(input, { entityIds: ['e2'], surfaces: [] })).not.toBe(first);
		attempt.settle();
		expect(attempt.id(input, targets)).not.toBe(first);
	});
});
