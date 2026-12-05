/**
 * T2.S8 U4 — the Finish Card adapter over a real unit coordinator.
 *
 * Reach is decided before the edit (D2) and each completed control is exactly
 * one acceptance and one Undo: the reach table, D5's same-kind rule, a stale
 * reach that writes nothing, swap, rename, reset, and a preview that cancel
 * removes without a write.
 */
import { describe, expect, it } from 'vitest';
import type { SceneEntity, SceneMaterialInstance } from '@portfolio/project-model/scene';
import {
	MATERIAL_CAPABILITY,
	SHIPPED_MATERIAL_IMAGES,
	recipeHash,
	type Hash,
	type Recipe,
} from '@portfolio/project-model/materials';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import type { LayoutSurfaceRef } from '@portfolio/layout-core/plan';
import {
	RESOURCE_UNIT_FORMAT_VERSION,
	materialRuntimeIndexOf,
	SCENE_UNIT_FORMAT_VERSION,
	type CameraFreeSceneDocument,
	type ProjectEnvelope,
	type ScenePaletteSlot,
} from '@portfolio/project-model/units';
import { createFinishPlanners } from '@portfolio/project-model/scene-planning';
import { createFinishCard, finishCardTargetKey, finishWritePlan, roleImageBinding, type FinishCardTarget } from '$lib/authoring/look/finish-card.svelte';
import { repairRoleMappingEdits } from '$lib/authoring/look/finish-editor.svelte';
import { materialTreatmentFacts } from '$lib/content/material-presentation';
import { getMaterial, materialById } from '$lib/content/materials';
import type { MaterialId } from '$lib/types/materials';
import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import { createMaterialProofRegistry } from '$lib/authoring/material-proof';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import {
	admitUnitProject,
	createUnitCoordinator,
	createUnitProject,
	unitRevision
} from '../__fixtures__/unit-envelope-fixtures';

const SAGE: ScenePaletteSlot = { id: 'slot-sage', name: 'Sage', color: '#8a9a7b' };
const label = (id: MaterialId): string => (materialById.has(id) ? getMaterial(id).label : id);
const facts = materialTreatmentFacts(label);

const LEFT: LayoutSurfaceRef = { kind: 'wall-side', wallId: 'wall', side: 'left' };
const RIGHT: LayoutSurfaceRef = { kind: 'wall-side', wallId: 'wall', side: 'right' };

function box(id: string, finish?: string): SceneEntity {
	return {
		kind: 'primitive', id, name: id, position: [0, 0, 0], rotation: [0, 0, 0], primitive: 'box',
		dimensions: { width: 1, height: 1, depth: 1 }, materialId: 'wood-walnut', castShadow: true, receiveShadow: true,
		...(finish === undefined ? {} : { materialInstanceId: finish })
	} as SceneEntity;
}

async function harness(input: {
	readonly entities: readonly SceneEntity[];
	readonly materials?: readonly SceneMaterialInstance[];
	readonly surfaces?: readonly { surface: LayoutSurfaceRef; finish: unknown; alignment?: unknown }[];
	readonly textures?: CameraFreeSceneDocument['textures'];
	readonly resources?: ProjectEnvelope['units']['resources']['data'];
	readonly carrierChannelsOf?: (textureId: string) => 1 | 2 | 3 | 4 | null;
}) {
	// A vendored definition always carries its one `resource:material` lock.
	const materialLocks = (input.resources?.resources ?? [])
		.filter((resource) => resource.kind === 'material')
		.map((resource) => ({
			domain: 'resource:material',
			subjectKind: 'resource',
			subjectId: resource.id,
			instancePath: [],
			contentRevision: resource.id,
			requiredCapabilities: [MATERIAL_CAPABILITY],
			pin: null,
		}));
	const layout = createEmptyWallFirstLayoutDocument();
	layout.junctions = [{ id: 'a', point: [0, 0] }, { id: 'b', point: [4, 0] }];
	layout.walls = [{ levelId: 'floor',  id: 'wall', startJunctionId: 'a', endJunctionId: 'b', thickness: 0.2, height: 3,
	top: { kind: 'level' }, centerline: { kind: 'line' } }];
	const project = await createUnitProject({
		id: 'project-card', name: 'Card', layout,
		scene: {
			formatVersion: SCENE_UNIT_FORMAT_VERSION, textures: [...(input.textures ?? [])], materials: [...(input.materials ?? [])],
			entities: [...input.entities], palette: [SAGE],
			...(input.surfaces === undefined ? {} : { surfaceFinishes: input.surfaces as never })
		},
		...(input.resources === undefined ? {} : { resources: input.resources })
	});
	const locked = {
		...project,
		dependencyLock: {
			...project.dependencyLock,
			entries: [...project.dependencyLock.entries, ...materialLocks],
		},
	} as ProjectEnvelope;
	const revision = unitRevision(locked.id);
	const admitted = await admitUnitProject(locked, revision);
	if (admitted.kind !== 'admitted') throw new Error(`fixture not admitted: ${admitted.message}`);
	const materialProofs = createMaterialProofRegistry();
	const coordinator = await createUnitCoordinator({
		baseline: { revision, source: admitted.project, canonicalJson: admitted.canonicalJson, sourceContentId: admitted.sourceContentId },
		planners: createFinishPlanners({
			labelForMaterial: label,
			treatmentFacts: facts,
			materialProof: () => materialProofs.proof(),
			// Host geometry analysis stand-in: every user draws one metric UV set.
			targetAnalysis: (requests) => requests.map((request) => ({
				subject: request.subject,
				geometryRevision: request.expectedGeometryRevision,
				metricBasis: { uvMeters: [1, 1], surfaceMeters: [1, 1] },
				draws: [{ drawKey: request.subject, uvSets: [0], normalFrameSets: [0] }]
			})) as never
		}),
		mintRevisionId: (ordinal) => `revision-${ordinal + 1}`
	});
	const accepted: string[] = [];
	/** A one-shot refusal the next accept returns instead of writing (a race stand-in). */
	const race: { next: { code: string; reason?: string | null; message: string } | null } = { next: null };
	const services = {
		materialProofs,
		stage: {
			snapshot: () => {
				const source = coordinator.current().source;
				return attachUnitStageSource({
					...admitted.snapshot,
					acceptedRevision: coordinator.acceptedRevision(),
											domain: {
						...admitted.snapshot.domain,
						scene: {
							...source.units.scene.data,
							// The resources unit's read projection, as the runtime derives it.
							...(materialRuntimeIndexOf(source.units.resources.data) === undefined
								? {}
								: { materialIndex: materialRuntimeIndexOf(source.units.resources.data) }),
						},
						unitRevisions: { ...admitted.snapshot.domain.unitRevisions, scene: source.units.scene.header.contentRevision, layout: source.units.layout.header.contentRevision }
					}
				} as never, source);
			}
		},
		authoring: {
			accept: async (intent: Parameters<typeof coordinator.accept>[0]) => {
				if (race.next !== null) {
					const refusal = race.next;
					race.next = null;
					return { kind: 'refused' as const, code: refusal.code, reason: refusal.reason ?? null, message: refusal.message };
				}
				const result = await coordinator.accept(intent);
				if (result.kind === 'accepted') accepted.push(intent.kind);
				return result.kind === 'accepted'
					? { kind: 'installed' as const }
					: { kind: 'refused' as const, code: (result as { code?: string }).code, reason: (result as { reason?: string | null }).reason ?? null, message: (result as { message?: string }).message ?? '' };
			}
		}
	} as unknown as StageAdapterServices;
	const card = createFinishCard({
		services: () => services,
		labelForMaterial: label,
		facts,
		...(input.carrierChannelsOf === undefined
			? {}
			: { carrierChannelsOf: input.carrierChannelsOf }),
	});
	const scene = () => coordinator.current().source.units.scene.data;
	return { coordinator, card, accepted, scene, race };
}

const entity = (entityId: string): FinishCardTarget => ({ kind: 'entity', entityId });
const surface = (ref: LayoutSurfaceRef): FinishCardTarget => ({ kind: 'surface', surface: ref });

function finishOfEntity(scene: { entities: readonly SceneEntity[] }, id: string): string | undefined {
	return (scene.entities.find((candidate) => candidate.id === id) as { materialInstanceId?: string } | undefined)?.materialInstanceId;
}

describe('the reach table (pure)', () => {
	it('maps every row of the table, including D5', () => {
		const one = { users: ['entity:a'], targetKey: 'entity:a' };
		expect(finishWritePlan({ ...one, curated: true }, 'this')).toMatchObject({ mode: 'all', allocates: true });
		expect(finishWritePlan({ ...one, curated: false }, 'this')).toMatchObject({ mode: 'in-place', allocates: false });
		const many = { users: ['entity:a', 'entity:b'], targetKey: 'entity:a' };
		expect(finishWritePlan({ ...many, curated: true }, 'this')).toMatchObject({ mode: 'just-this', selectedUsers: ['entity:a'] });
		expect(finishWritePlan({ ...many, curated: true }, 'all')).toMatchObject({ mode: 'all', selectedUsers: many.users });
		expect(finishWritePlan({ ...many, curated: false }, 'all')).toMatchObject({ mode: 'all', allocates: false });
		expect(finishWritePlan({ ...many, curated: false }, 'this')).toMatchObject({ mode: 'just-this', allocates: true });
		// D5: a curated All reaches the target's own kind only.
		const mixed = { users: ['entity:t', 'surface:w1', 'surface:w2'], targetKey: 'surface:w1', curated: true };
		expect(finishWritePlan(mixed, 'all')).toMatchObject({ mode: 'just-this', selectedUsers: ['surface:w1', 'surface:w2'] });
	});
});

describe('T2 P10 #537 — the Card commits a deterministic Align intent', () => {
	it('accepts one surface Align instead of refusing the intent for missing capture fields', async () => {
		const finish = { materialId: 'wood-oak-veneer' as const };
		const { card, accepted, scene } = await harness({
			entities: [box('a')],
			surfaces: [{ surface: LEFT, finish }],
		});
		const alignment = { scale: 2, angle: 0.4, offsetMeters: [1, -2] as [number, number] };
		expect(await card.alignSurface(surface(LEFT), alignment)).toBe(true);
		expect(card.refusalFor(surface(LEFT))).toBeNull();
		expect(accepted).toEqual(['scene-surface-align']);
		expect(scene().surfaceFinishes).toEqual([{ surface: LEFT, finish, alignment }]);
	});
});

describe('T2.S8 U4 — Finish Card adapter', () => {
	it('shows a curated shared Finish as This by default and Satin changes only the target, one Undo', async () => {
		const { card, accepted, scene, coordinator } = await harness({ entities: [box('a'), box('b')] });
		const view = card.view(entity('a'), 'a');
		expect(view?.kind).toBe('finish');
		if (view?.kind !== 'finish') return;
		expect(view.curated).toBe(true);
		expect(view.reach.choice).toBe('this');
		expect(view.reach.users).toBe(2);
		// The prototype's meta line and Material sub-line (`finish.js`, `ui-card.js`).
		expect(view.meta).toBe('Curated material · your first change makes a Finish');
		expect(view.material.sub).toMatch(/ · Curated$/);
		expect(await card.setSheen(entity('a'), 'satin')).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const materials = scene().materials;
		expect(materials).toHaveLength(1);
		expect(materials[0]!.name).toContain('Satin');
		expect(finishOfEntity(scene(), 'a')).toBe(materials[0]!.id);
		expect(finishOfEntity(scene(), 'b')).toBeUndefined();
		expect((await coordinator.undo()).kind).toBe('restored');
		expect(scene().materials).toEqual([]);
	});

	it('edits a shared project Finish in place for All and copies it for This', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Walnut Veneer · Sage', base: { catalogue: 'wood-walnut' }, overrides: { color: { slot: SAGE.id } } };
		const { card, accepted, scene } = await harness({ entities: [box('a', 'oak'), box('b', 'oak'), box('c', 'oak')], materials: [shared] });
		const view = card.view(entity('a'), 'a');
		if (view?.kind !== 'finish') throw new Error('expected a Finish');
		expect(view.reach.choice).toBe('all');
		expect(view.meta).toBe('Project Finish · from Walnut Wood');
		expect(view.material.sub).toBe('Wood · Curated');
		expect(card.proposals(entity('a')).entityIds).toEqual(['b', 'c']);
		card.focus(entity('a'));
		expect(card.proposalEntries().map((entry) => entry.reference.subject.id)).toEqual(['b', 'c']);
		expect(await card.setSheen(entity('a'), 'gloss')).toBe(true);
		expect(scene().materials).toHaveLength(1);
		expect(scene().materials[0]!.id).toBe('oak');
		card.setReach(entity('a'), 'this');
		expect(card.proposals(entity('a')).entityIds).toEqual([]);
		// Pattern changes sampling and needs host target analysis; Metal does not.
		expect(await card.setMetal(entity('a'), true)).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch', 'scene-finish-patch']);
		expect(scene().materials).toHaveLength(2);
		expect(finishOfEntity(scene(), 'a')).not.toBe('oak');
		expect(finishOfEntity(scene(), 'b')).toBe('oak');
	});

	it('D5: All on a curated Finish opened from a wall reaches the walls only and notes the object', async () => {
		const { card, scene } = await harness({
			entities: [box('table')],
			surfaces: [
				{ surface: LEFT, finish: { materialId: 'wood-walnut' } },
				{ surface: RIGHT, finish: { materialId: 'wood-walnut' } }
			]
		});
		const view = card.view(surface(LEFT), 'wall · left');
		if (view?.kind !== 'finish') throw new Error('expected a Finish');
		expect(view.reach.users).toBe(3);
		card.setReach(surface(LEFT), 'all');
		const after = card.view(surface(LEFT), 'wall · left');
		if (after?.kind !== 'finish') throw new Error('expected a Finish');
		expect(after.reach.keepNote).toMatch(/1 object keeps/);
		expect(await card.setSheen(surface(LEFT), 'satin')).toBe(true);
		const created = scene().materials;
		expect(created).toHaveLength(1);
		const assigned = (scene().surfaceFinishes ?? []).map((entry) => (entry.finish as { materialInstanceId?: string }).materialInstanceId);
		expect(assigned).toEqual([created[0]!.id, created[0]!.id]);
		expect(finishOfEntity(scene(), 'table')).toBeUndefined();
	});

	it('refuses a stale reach in place, resets the reach and writes nothing', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-walnut' }, overrides: { roughness: 0.9 } };
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		fx.card.setReach(entity('a'), 'this');
		fx.race.next = { code: 'planner-rejected', reason: 'stale-reach', message: 'The Finish users changed.' };
		expect(await fx.card.setSheen(entity('a'), 'gloss')).toBe(false);
		expect(fx.accepted).toEqual([]);
		expect(fx.card.refusalFor(entity('a'))).toMatch(/Now used by 2 — reach updated\. Nothing changed\./);
		const view = fx.card.view(entity('a'), 'a');
		if (view?.kind !== 'finish') throw new Error('expected a Finish');
		expect(view.reach.choice).toBe('all');
		expect(fx.scene().materials).toEqual([shared]);
	});

	it('asks the edited surface to stay open across the install, and keeps its More open', async () => {
		const fx = await harness({ entities: [box('a')] });
		const key = finishCardTargetKey(entity('a'));
		fx.card.setMoreOpen(key);
		expect(fx.card.requested).toBeNull();
		expect(await fx.card.setSheen(entity('a'), 'satin')).toBe(true);
		expect(fx.card.requested).toBe(key);
		expect(fx.card.moreOpenFor).toBe(key);
		fx.card.clearRequest();
		// A refused write installs nothing, so nothing asks to reopen.
		fx.race.next = { code: 'stale-revision', message: 'The project changed. Try again.' };
		expect(await fx.card.setSheen(entity('a'), 'gloss')).toBe(false);
		expect(fx.card.requested).toBeNull();
	});

	it('repairs a shared Finish role mapping in one intent, then Undo restores it', async () => {
		const image = { shipped: SHIPPED_MATERIAL_IMAGES[0]!.uri };
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Oak · UV1',
			base: { catalogue: 'wood-walnut' },
			overrides: {
				maps: {
					color: {
						image,
						mapping: { kind: 'uv', set: 1, repeat: [1, 1], rotation: 0, offset: [0, 0] }
					}
				}
			}
		};
		const fx = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		const ok = await fx.card.edit(entity('a'), (source, recipes) => {
			const repair = repairRoleMappingEdits(source, recipes, 'color', 'uv0');
			if (repair.kind !== 'edits') throw new Error(repair.message);
			return repair.edits;
		});
		expect(ok).toBe(true);
		expect(fx.accepted).toEqual(['scene-finish-patch']);
		const repaired = fx.scene().materials.find((material) => material.id === 'oak')!;
		expect(repaired.overrides?.maps?.color?.mapping).toMatchObject({ kind: 'uv', set: 0 });
		expect(fx.scene().materials).toHaveLength(1);

		expect((await fx.coordinator.undo()).kind).toBe('restored');
		const restored = fx.scene().materials.find((material) => material.id === 'oak')!;
		expect(restored.overrides?.maps?.color?.mapping).toMatchObject({ kind: 'uv', set: 1 });
		expect(restored.overrides?.maps?.color?.image).toEqual(image);
	});

	it('shows any other refusal in place', async () => {
		const fx = await harness({ entities: [box('a')] });
		fx.race.next = { code: 'stale-revision', message: 'The project changed. Try again.' };
		expect(await fx.card.setSheen(entity('a'), 'satin')).toBe(false);
		expect(fx.card.refusalFor(entity('a'))).toBe('The project changed. Try again.');
		expect(await fx.card.setSheen(entity('a'), 'satin')).toBe(true);
		expect(fx.card.refusalFor(entity('a'))).toBeNull();
	});

	it('paints Stained then Natural as one patch each', async () => {
		const { card, accepted, scene } = await harness({ entities: [box('a')] });
		expect(await card.setColour(entity('a'), { slot: SAGE.id })).toBe(true);
		const stained = card.view(entity('a'), 'a');
		if (stained?.kind !== 'finish') throw new Error('expected a Finish');
		expect(stained.colour.mode).toBe('stained');
		expect(stained.name).toContain('Sage stain');
		expect(await card.setColourMode(entity('a'), 'natural')).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch', 'scene-finish-patch']);
		// Natural with nothing else left collapses back to the curated normal form.
		expect(finishOfEntity(scene(), 'a') === undefined || scene().materials.every((material) => material.overrides?.color === undefined)).toBe(true);
	});

	it('swaps the base keeping the treatment, and renames a project Finish', async () => {
		const stain: SceneMaterialInstance = { id: 'oak', name: `${label('wood-walnut' as MaterialId)} · Sage stain`, base: { catalogue: 'wood-walnut' }, overrides: { color: { slot: SAGE.id } } };
		const { card, accepted, scene } = await harness({ entities: [box('a', 'oak')], materials: [stain] });
		const target = 'wood-oak-veneer' as MaterialId;
		expect(materialById.has(target)).toBe(true);
		expect(await card.swap(entity('a'), target)).toBe(true);
		const swapped = scene().materials.find((material) => material.id === 'oak')!;
		expect(swapped.base).toEqual({ catalogue: target });
		expect(swapped.overrides?.color).toEqual({ slot: SAGE.id });
		expect(swapped.name).toBe(`${label(target)} · Sage stain`);
		expect(await card.rename(entity('a'), 'Lobby oak')).toBe(true);
		expect(scene().materials.find((material) => material.id === 'oak')!.name).toBe('Lobby oak');
		expect(accepted.at(-1)).toBe('scene-finish-rename');
		expect(await card.setSheen(entity('a'), 'gloss')).toBe(true);
		expect(scene().materials.find((material) => material.id === 'oak')!.name).toBe('Lobby oak');
	});

	it('resets a surface-only project Finish to the curated normal form (no scope violation)', async () => {
		const stain: SceneMaterialInstance = { id: 'stain', name: 'Walnut Veneer · Sage stain', base: { catalogue: 'wood-walnut' }, overrides: { color: { slot: SAGE.id } } };
		const { card, accepted, scene } = await harness({
			entities: [],
			materials: [stain],
			surfaces: [{ surface: LEFT, finish: { materialInstanceId: 'stain' } }, { surface: RIGHT, finish: { materialInstanceId: 'stain' } }]
		});
		card.setReach(surface(LEFT), 'all');
		expect(await card.setColourMode(surface(LEFT), 'natural')).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		expect(scene().materials).toEqual([]);
		expect(scene().surfaceFinishes?.map((entry) => entry.finish)).toEqual([{ materialId: 'wood-walnut' }, { materialId: 'wood-walnut' }]);
	});

	it('resets a primitive-only project Finish without leaving a pristine instance behind', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Walnut Veneer · Sage stain', base: { catalogue: 'wood-walnut' }, overrides: { color: { slot: SAGE.id } } };
		const { card, scene } = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		expect(await card.setColourMode(entity('a'), 'natural')).toBe(true);
		expect(scene().materials).toEqual([]);
		expect(finishOfEntity(scene(), 'a')).toBeUndefined();
		expect(finishOfEntity(scene(), 'b')).toBeUndefined();
	});

	it('drops a preview dragged back to the accepted value', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-walnut' }, overrides: { roughness: 0.5 } };
		const { card, accepted } = await harness({ entities: [box('a', 'oak')], materials: [shared] });
		card.previewRoughness(entity('a'), 0.8);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(card.gestureActive).toBe(true);
		const view = card.view(entity('a'), 'a');
		if (view?.kind !== 'finish') throw new Error('expected a Finish');
		card.previewRoughness(entity('a'), view.more.roughness);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(card.preview).toBeNull();
		expect(card.gestureActive).toBe(false);
		expect(accepted).toEqual([]);
	});

	it('resets to the original in one patch', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-walnut' }, overrides: { roughness: 0.9, metalness: 1 } };
		const { card, accepted, scene } = await harness({ entities: [box('a', 'oak')], materials: [shared] });
		const view = card.view(entity('a'), 'a');
		if (view?.kind !== 'finish') throw new Error('expected a Finish');
		expect(view.resetCount).toBe(2);
		expect(await card.resetToOriginal(entity('a'))).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		expect(scene().materials.find((material) => material.id === 'oak')?.overrides ?? {}).toEqual({});
	});

	it('previews on every reached user and cancel removes it without a write', async () => {
		const shared: SceneMaterialInstance = { id: 'oak', name: 'Oak', base: { catalogue: 'wood-walnut' } };
		const { card, accepted } = await harness({ entities: [box('a', 'oak'), box('b', 'oak')], materials: [shared] });
		card.focus(entity('a'));
		card.previewColour(entity('a'), '#ff0000');
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(card.gestureActive).toBe(true);
		expect(card.cancel()).toBe(true);
		expect(card.preview).toBeNull();
		expect(card.gestureActive).toBe(false);
		expect(accepted).toEqual([]);
	});

	it('shows no Finish for an unpainted wall and nothing for a missing object', async () => {
		const { card } = await harness({ entities: [box('a')] });
		expect(card.view(surface(LEFT), 'wall')?.kind).toBe('none');
		expect(card.view(entity('missing'), 'x')).toBeNull();
	});
});

describe('T2.S8 U6 — role-aware Replace image…', () => {
	const HASH = `sha256-${'a'.repeat(64)}`;
	const ASSET = '00000000-0000-4000-8000-0000000000b1';
	const IMAGE = { assetId: ASSET, sha256: HASH, mime: 'image/png', byteSize: 1024, name: 'relief.png' } as const;

	it('binds each role in its own shape and keeps the existing mapping, convention and component', () => {
		const mapping = { kind: 'metric', size: [2, 2] } as never;
		const source = {
			base: { catalogue: 'wood-walnut' },
			overrides: {
				maps: {
					normal: { image: { textureId: 'old' }, convention: '-Y', mapping },
					roughness: { image: { textureId: 'old' }, component: 'a', invert: true }
				}
			}
		} as never;
		const recipes = new Map();
		expect(roleImageBinding(source, recipes, 'normal', 'tex-new')).toEqual({ image: { textureId: 'tex-new' }, convention: '-Y', mapping });
		expect(roleImageBinding(source, recipes, 'roughness', 'tex-new')).toEqual({ image: { textureId: 'tex-new' }, component: 'a', invert: true });
		// No binding yet: the role's defaults.
		expect(roleImageBinding(source, recipes, 'metalness', 'tex-new')).toEqual({ image: { textureId: 'tex-new' }, component: 'b', invert: false });
		expect(roleImageBinding(source, recipes, 'occlusion', 'tex-new')).toEqual({ image: { textureId: 'tex-new' }, component: 'r', invert: false });
		expect(roleImageBinding({ base: { catalogue: 'wood-walnut' } } as never, recipes, 'normal', 'tex-new')).toEqual({ image: { textureId: 'tex-new' }, convention: '+Y' });
		expect(roleImageBinding({ base: { catalogue: 'wood-walnut' } } as never, recipes, 'color', 'tex-new')).toEqual({ image: { textureId: 'tex-new' } });
	});

	it('replaces a non-colour role on a surface as one Finish patch that stages the image', async () => {
		const { card, accepted, scene } = await harness({
			entities: [],
			surfaces: [{ surface: LEFT, finish: { materialId: 'wood-walnut' } }]
		});
		expect(await card.replaceRoleImage(surface(LEFT), 'normal', IMAGE)).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const finish = scene().materials.find((material) => (material.overrides?.maps as Record<string, unknown> | undefined)?.normal !== undefined);
		expect((finish?.overrides?.maps as Record<string, { image: unknown }>).normal.image).toEqual({ textureId: ASSET });
		expect(scene().textures.map((texture) => texture.id)).toContain(ASSET);
	});

	it('replaces every role of a shared packed image in one Finish patch', async () => {
		const { card, accepted, scene } = await harness({
			entities: [],
			surfaces: [{ surface: LEFT, finish: { materialId: 'wood-walnut' } }]
		});
		expect(await card.replaceRoleImages(surface(LEFT), ['roughness', 'metalness', 'occlusion'], IMAGE)).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const finish = scene().materials.find((material) => (material.overrides?.maps as Record<string, unknown> | undefined)?.roughness !== undefined);
		const maps = finish?.overrides?.maps as Record<string, { image: { textureId: string } }>;
		expect(maps.roughness.image.textureId).toBe(ASSET);
		expect(maps.metalness.image.textureId).toBe(ASSET);
		expect(maps.occlusion.image.textureId).toBe(ASSET);
		expect(scene().textures.filter((texture) => texture.id === ASSET)).toHaveLength(1);
	});

	it('touches only roles naming the affected pin, preserving a healthy sibling image', async () => {
		const OLD_ASSET = '00000000-0000-4000-8000-0000000000c0';
		const HEALTHY_ASSET = '00000000-0000-4000-8000-0000000000c1';
		const OLD_HASH = `sha256-${'b'.repeat(64)}`;
		const HEALTHY_HASH = `sha256-${'c'.repeat(64)}`;
		const { card, accepted, scene, coordinator } = await harness({
			entities: [box('a', 'finish-a')],
			materials: [
				{
					id: 'finish-a',
					name: 'Finish A',
					base: { catalogue: 'paper-aged' },
					overrides: {
						color: '#ffccaa',
						maps: {
							color: { image: { textureId: OLD_ASSET } },
							normal: { image: { textureId: HEALTHY_ASSET }, convention: '+Y' }
						}
					}
				}
			],
			textures: [
				{ id: OLD_ASSET, name: 'lost.png', uri: `/project-assets/${OLD_ASSET}` },
				{ id: HEALTHY_ASSET, name: 'healthy.png', uri: `/project-assets/${HEALTHY_ASSET}` }
			],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'texture',
						id: OLD_ASSET,
						contentRevision: OLD_HASH,
						pin: { hash: OLD_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${OLD_ASSET}` },
						unresolved: null
					},
					{
						kind: 'texture',
						id: HEALTHY_ASSET,
						contentRevision: HEALTHY_HASH,
						pin: { hash: HEALTHY_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${HEALTHY_ASSET}` },
						unresolved: null
					}
				]
			}
		});
		expect(
			await card.replaceRoleImages(entity('a'), ['color', 'normal'], IMAGE, {
				affected: { assetId: OLD_ASSET, pin: OLD_HASH },
				releaseOld: true
			})
		).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const finish = scene().materials.find((material) => material.id === 'finish-a')!;
		const maps = finish.overrides?.maps as Record<string, { image: { textureId: string } }>;
		expect(maps.color.image.textureId).toBe(ASSET);
		expect(maps.normal.image.textureId).toBe(HEALTHY_ASSET);
		expect(finish.overrides?.color).toBe('#ffccaa');
		expect(scene().textures.map((texture) => texture.id).sort()).toEqual(
			[ASSET, HEALTHY_ASSET].sort()
		);
		expect(
			coordinator.current().source.units.resources.data.resources.map((resource) => resource.id).sort()
		).toEqual([ASSET, HEALTHY_ASSET].sort());
	});

	it('does not overwrite a role whose live binding already left the incident pin', async () => {
		const OLD_ASSET = '00000000-0000-4000-8000-0000000000c2';
		const HEALTHY_ASSET = '00000000-0000-4000-8000-0000000000c3';
		const OLD_HASH = `sha256-${'d'.repeat(64)}`;
		const HEALTHY_HASH = `sha256-${'e'.repeat(64)}`;
		const { card, accepted, scene } = await harness({
			entities: [box('a', 'finish-a')],
			materials: [
				{
					id: 'finish-a',
					name: 'Finish A',
					base: { catalogue: 'paper-aged' },
					overrides: { maps: { color: { image: { textureId: HEALTHY_ASSET } } } }
				}
			],
			textures: [
				{ id: OLD_ASSET, name: 'lost.png', uri: `/project-assets/${OLD_ASSET}` },
				{ id: HEALTHY_ASSET, name: 'healthy.png', uri: `/project-assets/${HEALTHY_ASSET}` }
			],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'texture',
						id: OLD_ASSET,
						contentRevision: OLD_HASH,
						pin: { hash: OLD_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${OLD_ASSET}` },
						unresolved: null
					},
					{
						kind: 'texture',
						id: HEALTHY_ASSET,
						contentRevision: HEALTHY_HASH,
						pin: { hash: HEALTHY_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${HEALTHY_ASSET}` },
						unresolved: null
					}
				]
			}
		});
		expect(
			await card.replaceRoleImages(entity('a'), ['color'], IMAGE, {
				affected: { assetId: OLD_ASSET, pin: OLD_HASH },
				releaseOld: true
			})
		).toBe(false);
		expect(accepted).toEqual([]);
		const maps = scene().materials[0]!.overrides?.maps as Record<string, { image: { textureId: string } }>;
		expect(maps.color.image.textureId).toBe(HEALTHY_ASSET);
		expect(scene().textures.map((texture) => texture.id)).toEqual([OLD_ASSET, HEALTHY_ASSET]);
	});

	it('disables only the affected role and releases only its texture', async () => {
		const OLD_ASSET = '00000000-0000-4000-8000-0000000000c4';
		const HEALTHY_ASSET = '00000000-0000-4000-8000-0000000000c5';
		const OLD_HASH = `sha256-${'f'.repeat(64)}`;
		const HEALTHY_HASH = `sha256-${'1'.repeat(64)}`;
		const { card, accepted, scene } = await harness({
			entities: [box('a', 'finish-a')],
			materials: [
				{
					id: 'finish-a',
					name: 'Finish A',
					base: { catalogue: 'paper-aged' },
					overrides: {
						maps: {
							color: { image: { textureId: OLD_ASSET } },
							normal: { image: { textureId: HEALTHY_ASSET }, convention: '+Y' }
						}
					}
				}
			],
			textures: [
				{ id: OLD_ASSET, name: 'lost.png', uri: `/project-assets/${OLD_ASSET}` },
				{ id: HEALTHY_ASSET, name: 'healthy.png', uri: `/project-assets/${HEALTHY_ASSET}` }
			],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'texture',
						id: OLD_ASSET,
						contentRevision: OLD_HASH,
						pin: { hash: OLD_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${OLD_ASSET}` },
						unresolved: null
					},
					{
						kind: 'texture',
						id: HEALTHY_ASSET,
						contentRevision: HEALTHY_HASH,
						pin: { hash: HEALTHY_HASH, mime: 'image/png', size: 1024, locator: `/project-assets/${HEALTHY_ASSET}` },
						unresolved: null
					}
				]
			}
		});
		expect(
			await card.disableRoleImages(entity('a'), ['color', 'normal'], {
				affected: { assetId: OLD_ASSET, pin: OLD_HASH }
			})
		).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const maps = scene().materials[0]!.overrides?.maps as Record<string, { image: { textureId: string } } | null>;
		expect(maps.color).toBeNull();
		expect(maps.normal?.image.textureId).toBe(HEALTHY_ASSET);
		expect(scene().textures.map((texture) => texture.id)).toEqual([HEALTHY_ASSET]);
	});

	it('releases a lost packed record only in recovery, and Undo restores it', async () => {
		const OLD_ASSET = '00000000-0000-4000-8000-0000000000b0';
		const OLD_URI = `/project-assets/${OLD_ASSET}`;
		const OLD_PIN = { hash: HASH, mime: 'image/png', size: 1024, locator: OLD_URI } as const;
		const { card, accepted, scene, coordinator } = await harness({
			entities: [],
			materials: [
				{
					id: 'packed',
					name: 'Packed',
					base: { catalogue: 'paper-aged' },
					overrides: {
						maps: {
							roughness: { image: { textureId: OLD_ASSET }, component: 'g', invert: false }
						}
					}
				}
			],
			surfaces: [{ surface: LEFT, finish: { materialInstanceId: 'packed' } }],
			textures: [{ id: OLD_ASSET, name: 'Packed old', uri: OLD_URI }],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{ kind: 'texture', id: OLD_ASSET, contentRevision: HASH, pin: OLD_PIN, unresolved: null }
				]
			}
		});
		expect(
			await card.replaceRoleImages(surface(LEFT), ['roughness'], IMAGE, { releaseOld: true })
		).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		expect(scene().textures.map((texture) => texture.id)).toEqual([ASSET]);
		expect(
			coordinator.current().source.units.resources.data.resources.map((resource) => resource.id)
		).toEqual([ASSET]);

		expect((await coordinator.undo()).kind).toBe('restored');
		expect(scene().textures.map((texture) => texture.id)).toEqual([OLD_ASSET]);
		expect(
			coordinator.current().source.units.resources.data.resources.map((resource) => resource.id)
		).toEqual([OLD_ASSET]);
	});

	it('P7 — an All Glow revision keeps the Finish, its overrides and its mixed Scene/Layout reach and Align', async () => {
		const ALIGN = { scale: 2, angle: 0.5, offsetMeters: [0.25, -0.5] } as const;
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Walnut Glow',
			base: { catalogue: 'wood-walnut' },
			overrides: { roughness: 0.42 },
		};
		const { card, accepted, scene, coordinator } = await harness({
			entities: [box('a', 'oak'), box('b', 'oak')],
			materials: [shared],
			surfaces: [{ surface: LEFT, finish: { materialInstanceId: 'oak' }, alignment: ALIGN }],
		});
		card.setReach(entity('a'), 'all');
		const glow = (emissionStrength: number) => ({
			profile: 'pbr-glow/v1',
			alphaCutoff: 0.5,
			emissionColor: '#ff7a36',
			emissionStrength,
		});
		const definitions = () =>
			coordinator
				.current()
				.source.units.resources.data.resources.filter((resource) => resource.kind === 'material');
		const materialLocks = () =>
			coordinator
				.current()
				.source.dependencyLock.entries.filter((entry) => entry.domain === 'resource:material');
		const assertRetained = () => {
			// One Finish: same id, same sparse overrides, every user and the
			// surface's own alignment untouched. The Glow owner stays `project:oak`.
			expect(scene().materials.map((material) => material.id)).toEqual(['oak']);
			expect(scene().materials[0]!.overrides).toEqual({ roughness: 0.42 });
			for (const id of ['a', 'b']) expect(finishOfEntity(scene(), id)).toBe('oak');
			expect(scene().surfaceFinishes).toEqual([
				{ surface: LEFT, finish: { materialInstanceId: 'oak' }, alignment: ALIGN },
			]);
		};

		expect(await card.reviseOptical(entity('a'), glow(0.25))).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		assertRetained();
		const firstBase = scene().materials[0]!.base;
		if (!('material' in firstBase)) throw new Error('expected a material base');
		expect(definitions().map((resource) => resource.id)).toEqual([firstBase.material]);
		expect(materialLocks().map((entry) => entry.subjectId)).toEqual([firstBase.material]);
		const first = definitions()[0]!;
		if (first.kind !== 'material' || first.material?.recipe.profile !== 'pbr-glow/v1') {
			throw new Error('the revised definition is not Glow');
		}
		expect(first.material.recipe.emissionStrength).toBe(0.25);
		// The base is revised, not flattened: the instance's roughness stays an override.
		expect(first.material.recipe.roughness).not.toBe(0.42);

		// A second strength edit moves the same Finish again; the superseded
		// definition and its lock leave with their last Finish.
		const secondOk = await card.reviseOptical(entity('a'), glow(0.6));
		expect(card.refusalFor(entity('a'))).toBeNull();
		expect(secondOk).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch', 'scene-finish-patch']);
		assertRetained();
		const secondBase = scene().materials[0]!.base;
		if (!('material' in secondBase)) throw new Error('expected a material base');
		expect(secondBase.material).not.toBe(firstBase.material);
		expect(definitions().map((resource) => resource.id)).toEqual([secondBase.material]);
		expect(materialLocks().map((entry) => entry.subjectId)).toEqual([secondBase.material]);

		expect((await coordinator.undo()).kind).toBe('restored');
		assertRetained();
		expect(scene().materials[0]!.base).toEqual(firstBase);
		expect(definitions().map((resource) => resource.id)).toEqual([firstBase.material]);
		expect((await coordinator.undo()).kind).toBe('restored');
		assertRetained();
		expect(scene().materials[0]!.base).toEqual({ catalogue: 'wood-walnut' });
		expect(definitions()).toEqual([]);
		expect(materialLocks()).toEqual([]);
	});

	it('P7 — This reach forks an independent revised Finish that keeps its surface alignment', async () => {
		const ALIGN = { scale: 1.5, angle: 1, offsetMeters: [0.4, 0.1] } as const;
		const shared: SceneMaterialInstance = {
			id: 'oak',
			name: 'Walnut',
			base: { catalogue: 'wood-walnut' },
			overrides: { roughness: 0.42 },
		};
		const { card, accepted, scene, coordinator } = await harness({
			entities: [box('a', 'oak')],
			materials: [shared],
			surfaces: [{ surface: LEFT, finish: { materialInstanceId: 'oak' }, alignment: ALIGN }],
		});
		card.setReach(surface(LEFT), 'this');
		expect(
			await card.reviseOptical(surface(LEFT), {
				profile: 'pbr-glow/v1',
				alphaCutoff: 0.5,
				emissionColor: '#ff7a36',
				emissionStrength: 0.4,
			})
		).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const [assignment] = scene().surfaceFinishes ?? [];
		const forkId = (assignment?.finish as { materialInstanceId?: string }).materialInstanceId;
		expect(forkId).toBeDefined();
		expect(forkId).not.toBe('oak');
		expect(assignment?.alignment).toEqual(ALIGN);
		const fork = scene().materials.find((material) => material.id === forkId)!;
		expect('material' in fork.base).toBe(true);
		expect(fork.overrides).toEqual({ roughness: 0.42 });
		// The rest keep the shared Finish exactly as it was.
		expect(finishOfEntity(scene(), 'a')).toBe('oak');
		expect(scene().materials.find((material) => material.id === 'oak')).toEqual(shared);
		expect((await coordinator.undo()).kind).toBe('restored');
		expect(scene().materials).toEqual([shared]);
		expect(scene().surfaceFinishes).toEqual([
			{ surface: LEFT, finish: { materialInstanceId: 'oak' }, alignment: ALIGN },
		]);
	});

	it('P7 — a revision keeps a definition another Finish still uses, and refuses an unproved digest', async () => {
		const glowRecipe: Recipe = {
			profile: 'pbr-glow/v1',
			color: '#dddddd',
			roughness: 0.6,
			metalness: 0,
			occlusionStrength: 1,
			normalScale: 1,
			mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
			maps: {},
			emissionColor: '#ffaa00',
			emissionStrength: 0.25,
		} as Recipe;
		const shared = await recipeHash(glowRecipe);
		const { card, accepted, scene, coordinator } = await harness({
			entities: [box('a', 'glow-a'), box('b', 'glow-b')],
			materials: [
				{ id: 'glow-a', name: 'Sign A', base: { material: shared } },
				{ id: 'glow-b', name: 'Sign B', base: { material: shared } },
			],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'material',
						id: shared,
						contentRevision: shared,
						pin: null,
						unresolved: null,
						material: { recipe: glowRecipe, images: [] },
					},
				],
			},
		});
		const definitionIds = () =>
			coordinator
				.current()
				.source.units.resources.data.resources.filter((resource) => resource.kind === 'material')
				.map((resource) => resource.id)
				.sort();

		// An unproved digest never lands: the patch admits a definition exactly
		// as registration does.
		const bogus = { ...glowRecipe, emissionStrength: 0.9 } as Recipe;
		const unproved = await coordinator.accept({
			version: 1,
			kind: 'scene-finish-patch',
			operationId: crypto.randomUUID(),
			expectedRevision: coordinator.acceptedRevision(),
			targets: [],
			payload: {
				finish: { project: 'glow-a' },
				edits: [],
				mode: 'in-place',
				selectedUsers: ['entity:a'],
				expectedUsers: ['entity:a'],
				base: { material: { recipeHash: await recipeHash(bogus), recipe: bogus, images: [] } },
			} as never,
			capturedInputs: [],
			allocatedIds: [],
		});
		expect(unproved.kind).toBe('rejected');
		expect(JSON.stringify(unproved)).toContain('material-digest-mismatch');
		expect(definitionIds()).toEqual([shared]);

		expect(
			await card.reviseOptical(entity('a'), {
				profile: 'pbr-glow/v1',
				alphaCutoff: 0.5,
				emissionColor: '#ffaa00',
				emissionStrength: 0.6,
			})
		).toBe(true);
		expect(accepted).toEqual(['scene-finish-patch']);
		const revised = scene().materials.find((material) => material.id === 'glow-a')!.base;
		if (!('material' in revised)) throw new Error('expected a material base');
		expect(revised.material).not.toBe(shared);
		// Sign B still names the original immutable definition, so it stays.
		expect(scene().materials.find((material) => material.id === 'glow-b')!.base).toEqual({
			material: shared,
		});
		expect(definitionIds()).toEqual([shared, revised.material].sort());
		expect((await coordinator.undo()).kind).toBe('restored');
		expect(definitionIds()).toEqual([shared]);
		expect(scene().materials.map((material) => material.base)).toEqual([
			{ material: shared },
			{ material: shared },
		]);
	});

	it('P7 — Cutout refuses a verified RGB-only carrier bound by an override, not only by the base', async () => {
		const RGB_ASSET = '00000000-0000-4000-8000-0000000000d2';
		const RGB_HASH = `sha256-${'3'.repeat(64)}` as Hash;
		const { card, accepted, scene } = await harness({
			entities: [box('a', 'printed')],
			materials: [
				{
					id: 'printed',
					name: 'Printed',
					base: { catalogue: 'wood-walnut' },
					overrides: { maps: { color: { image: { textureId: RGB_ASSET } } } },
				},
			],
			textures: [{ id: RGB_ASSET, name: 'rgb.png', uri: `/project-assets/${RGB_ASSET}` }],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'texture',
						id: RGB_ASSET,
						contentRevision: RGB_HASH,
						pin: {
							hash: RGB_HASH,
							mime: 'image/png',
							size: 1024,
							locator: `/project-assets/${RGB_ASSET}`,
						},
						unresolved: null,
					},
				],
			},
			carrierChannelsOf: (textureId) => (textureId === RGB_ASSET ? 3 : null),
		});
		expect(
			await card.reviseOptical(entity('a'), {
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0.4,
				emissionColor: '#ffffff',
				emissionStrength: 0,
			})
		).toBe(false);
		expect(accepted).toEqual([]);
		expect(card.refusalFor(entity('a'))).toMatch(/RGBA base-colour image/);
		expect(scene().materials[0]!.base).toEqual({ catalogue: 'wood-walnut' });
	});

	it('P7 — a verified RGB-only carrier refuses Cutout before an assignment is accepted', async () => {
		const RGB_ASSET = '00000000-0000-4000-8000-0000000000d1';
		const RGB_HASH = `sha256-${'2'.repeat(64)}` as Hash;
		const baseRecipe: Recipe = {
			profile: 'pbr-metallic-roughness/v1',
			color: '#ffffff',
			roughness: 0.55,
			metalness: 0,
			occlusionStrength: 1,
			normalScale: 1,
			mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
			maps: { color: { image: RGB_HASH } },
		};
		const baseHash = await recipeHash(baseRecipe);
		const { card, accepted, scene } = await harness({
			entities: [box('a', 'rgb-finish')],
			materials: [{ id: 'rgb-finish', name: 'RGB only', base: { material: baseHash } }],
			textures: [{ id: RGB_ASSET, name: 'rgb.png', uri: `/project-assets/${RGB_ASSET}` }],
			resources: {
				formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
				resources: [
					{
						kind: 'material',
						id: baseHash,
						contentRevision: baseHash,
						pin: null,
						unresolved: null,
						material: {
							recipe: baseRecipe,
							images: [{ hash: RGB_HASH, source: { textureId: RGB_ASSET } }],
						},
					},
					{
						kind: 'texture',
						id: RGB_ASSET,
						contentRevision: RGB_HASH,
						pin: {
							hash: RGB_HASH,
							mime: 'image/png',
							size: 1024,
							locator: `/project-assets/${RGB_ASSET}`,
						},
						unresolved: null,
					},
				],
			},
			carrierChannelsOf: () => 3,
		});
		expect(
			await card.reviseOptical(entity('a'), {
				profile: 'pbr-cutout/v1',
				alphaCutoff: 0.4,
				emissionColor: '#ffffff',
				emissionStrength: 0,
			})
		).toBe(false);
		expect(accepted).toEqual([]);
		expect(card.refusalFor(entity('a'))).toMatch(/RGBA base-colour image/);
		expect(finishOfEntity(scene(), 'a')).toBe('rgb-finish');
	});
});
