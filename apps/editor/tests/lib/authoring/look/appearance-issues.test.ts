import { describe, expect, it, vi } from 'vitest';
import { Texture } from 'three';
import type { FinishPatchEdit } from '@portfolio/project-model/scene-planning';
import { createEmptyUnitEnvelope, type ProjectEnvelope } from '@portfolio/project-model/units';
import {
	actionsForIssue,
	classifyRuntimeFailure,
	createAppearanceIssues,
	issueRolesForTarget
} from '$lib/authoring/look/appearance-issues.svelte';
import { classifyFinishViewIssues, type FinishTargetOutcome } from '$lib/render/resources/finish-outcome-sink';
import { createRelinkConfirmation } from '$lib/authoring/look/appearance/relink-confirmation.svelte';
import { createAppearanceRepairActions } from '$lib/authoring/look/appearance/repair-actions';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { ImageLoadFailure } from '$lib/render/resources/image-load-failure';
import {
	flushDeferredTextureReleases,
	invalidateTextureSource,
	resetTextureCachesForTests
} from '$lib/render/resources/texture-store';
import { invalidateFinishViewsForSource, resetFinishViewsForTests } from '$lib/render/resources/finish-views';

async function makeEnvelopeWithTwoUsers(options: { readonly overrides?: boolean } = {}): Promise<ProjectEnvelope> {
	const base = await createEmptyUnitEnvelope({
		id: 'proj-1',
		name: 'Test Project',
		acceptedRevision: { projectId: 'proj-1', revisionId: 'rev-1' }
	});
	const scene = {
		...base.units.scene.data,
		textures: [
			{
				id: 'tex-tile',
				name: 'client-tile_basecolor.png',
				uri: 'project-asset://tex-tile',
				mimeType: 'image/png' as const,
				sha256: 'sha256-abc123',
				pixelWidth: 256,
				pixelHeight: 256,
				byteLength: 128
			}
		],
		materials: [
			{
				id: 'fin-tile',
				name: 'Client Tile',
				base: { catalogue: 'plaster-warm' as const },
				...(options.overrides === false
					? {}
					: {
						overrides: {
							maps: {
								color: { image: { textureId: 'tex-tile' } }
							}
						}
					})
			}
		],
		entities: [
			{
				id: 'box-1',
				kind: 'primitive' as const,
				name: 'Box 1',
				primitive: 'box' as const,
				dimensions: { width: 1, height: 1, depth: 1 },
				position: [0, 0.5, 0] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				materialId: 'plaster-warm' as const,
				materialInstanceId: 'fin-tile',
				castShadow: true,
				receiveShadow: true
			},
			{
				id: 'box-2',
				kind: 'primitive' as const,
				name: 'Box 2',
				primitive: 'box' as const,
				dimensions: { width: 1, height: 1, depth: 1 },
				position: [2, 0.5, 0] as [number, number, number],
				rotation: [0, 0, 0] as [number, number, number],
				materialId: 'plaster-warm' as const,
				materialInstanceId: 'fin-tile',
				castShadow: true,
				receiveShadow: true
			}
		]
	};
	const resources = {
		...base.units.resources!.data,
		resources: [
			{
				id: 'tex-tile',
				kind: 'texture' as const,
				name: 'client-tile_basecolor.png',
				mimeType: 'image/png',
				byteLength: 128,
				pin: { hash: 'sha256-abc123' },
				unresolved: null
			}
		]
	};
	return {
		...base,
		units: {
			...base.units,
			scene: { ...base.units.scene, data: scene },
			resources: { ...base.units.resources!, data: resources as unknown as NonNullable<ProjectEnvelope['units']['resources']>['data'] }
		}
	};
}

describe('appearance-issues service (T2.S8 · U6)', () => {
	it('does not let a draw requested before Relink confirm the repaired pin', () => {
		const confirmation = createRelinkConfirmation({ windowMs: 50 });
		const issue = {
			id: 'incident',
			finishKey: 'project:fin-tile' as const,
			finishName: 'Client Tile',
			finishKeys: ['project:fin-tile' as const],
			finishNames: ['Client Tile'],
			code: 'image-unavailable' as const,
			role: 'color' as const,
			roles: ['color' as const],
			assetId: 'tex-tile',
			pin: 'sha256-abc123',
			associations: [
				{
					finishKey: 'project:fin-tile' as const,
					finishName: 'Client Tile',
					targetKey: 'entity:box-1',
					role: 'color' as const,
					assetId: 'tex-tile',
					pin: 'sha256-abc123'
				}
			]
		};
		confirmation.begin(issue, ['entity:box-1'], 5);
		const settle = (generation: number, pins: readonly string[], stillBound = true) =>
			confirmation.settle('entity:box-1', {
				requestGeneration: generation,
				state: 'ready',
				sampledPins: pins,
				stillBound: () => stillBound
			});
		expect(settle(5, ['sha256-abc123'])).toEqual([]);
		expect(confirmation.has(issue.id)).toBe(true);
		// A newer successful draw of another image proves nothing about this pin.
		expect(settle(6, ['sha256-other'])).toEqual([]);
		expect(confirmation.has(issue.id)).toBe(true);
		expect(settle(6, ['sha256-abc123'])).toEqual([issue]);
		expect(confirmation.has(issue.id)).toBe(false);
	});

	it('drops a changed or removed Relink target instead of calling a newer draw repaired', () => {
		const confirmation = createRelinkConfirmation({ windowMs: 50 });
		const issue = {
			id: 'incident',
			finishKey: 'project:fin-tile' as const,
			finishName: 'Client Tile',
			finishKeys: ['project:fin-tile' as const],
			finishNames: ['Client Tile'],
			code: 'image-unavailable' as const,
			role: 'color' as const,
			roles: ['color' as const],
			assetId: 'tex-tile',
			pin: 'sha256-abc123',
			associations: [
				{
					finishKey: 'project:fin-tile' as const,
					finishName: 'Client Tile',
					targetKey: 'entity:box-1',
					role: 'color' as const,
					assetId: 'tex-tile',
					pin: 'sha256-abc123'
				}
			]
		};
		confirmation.begin(issue, ['entity:box-1'], 5);
		expect(
			confirmation.settle('entity:box-1', {
				requestGeneration: 6,
				state: 'ready',
				sampledPins: ['sha256-other'],
				stillBound: () => false
			})
		).toEqual([]);
		expect(confirmation.has(issue.id)).toBe(false);

		confirmation.begin(issue, ['entity:box-1'], 7);
		confirmation.reconcile(() => false);
		expect(confirmation.has(issue.id)).toBe(false);

		confirmation.begin(issue, ['entity:box-1', 'entity:box-2'], 8);
		expect(
			confirmation.settle('entity:box-1', {
				requestGeneration: 9,
				state: 'ready',
				sampledPins: ['sha256-abc123'],
				stillBound: () => true
			})
		).toEqual([]);
		expect(
			confirmation.settle('entity:box-2', {
				requestGeneration: 9,
				state: 'ready',
				sampledPins: ['sha256-abc123'],
				stillBound: () => false
			})
		).toEqual([]);
		expect(confirmation.has(issue.id)).toBe(false);
	});

	it('classifies FinishViewIssue outcomes cleanly and never counts pending or budget as failed', () => {
		expect(classifyFinishViewIssues([], true)).toBe('ready');
		expect(classifyFinishViewIssues([], false)).toBe('pending');
		expect(
			classifyFinishViewIssues([{ code: 'texture-budget', role: 'color', uri: 'project-asset://a' }], false)
		).toBe('budget');
		expect(
			classifyFinishViewIssues(
				[{ code: 'image-load-failed', role: 'color', uri: 'project-asset://a', phase: 'acquire', httpStatus: 404 }],
				false
			)
		).toBe('failed');

		expect(
			classifyRuntimeFailure({ code: 'image-load-failed', role: 'color', phase: 'acquire', httpStatus: 404 })
		).toBe('image-unavailable');
		expect(
			classifyRuntimeFailure({ code: 'image-load-failed', role: 'color', phase: 'acquire', httpStatus: 503 })
		).toBe('image-unreachable');
		expect(
			classifyRuntimeFailure({ code: 'image-load-failed', role: 'color', phase: 'verify' })
		).toBe('image-mismatch');
		expect(
			classifyRuntimeFailure({ code: 'image-load-failed', role: 'color', phase: 'decode' })
		).toBe('image-undecodable');
	});

	it('never counts a cancellation (untyped load error) as failed or as an issue', () => {
		// A closed scope, a superseded load or a released source reach the outcome
		// as an untyped error: no phase, so the acquisition is still pending.
		const cancelled = {
			code: 'image-load-failed',
			role: 'color',
			uri: 'project-asset://a',
			message: 'That texture load was superseded.'
		} as const;
		expect(classifyFinishViewIssues([cancelled], false)).toBe('pending');
		expect(classifyFinishViewIssues([{ code: 'cancelled' }], false)).toBe('pending');
		expect(classifyFinishViewIssues([{ code: 'generation-mismatch' }], false)).toBe('pending');
		expect(classifyRuntimeFailure(cancelled)).toBeNull();
		expect(classifyRuntimeFailure({ code: 'cancelled' })).toBeNull();
		expect(classifyRuntimeFailure({ code: 'texture-budget' })).toBeNull();
	});

	it('scopes runtime failures strictly to affected targets and ignores pending/budget', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const service = createAppearanceIssues({ envelope: () => envelope });

		// Pending & budget never create issues or hatch.
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'pending',
			issues: []
		});
		service.recordOutcome({
			targetKey: 'entity:box-2',
			finishKey: 'project:fin-tile',
			state: 'budget',
			issues: [{ code: 'texture-budget', role: 'color', uri: 'project-asset://tex-tile' }]
		});
		expect(service.count).toBe(0);
		expect(service.hatchedTargets.size).toBe(0);
		expect(service.budgetTargets.has('entity:box-2')).toBe(true);

		// Only box-1 fails at runtime; box-2 shares the Finish but is NOT affected.
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{
					code: 'image-load-failed',
					role: 'color',
					uri: 'project-asset://tex-tile',
					phase: 'acquire',
					httpStatus: 404
				}
			]
		});
		expect(service.count).toBe(1);
		expect(service.open[0]?.code).toBe('image-unavailable');
		expect(service.open[0]?.affected).toEqual(['entity:box-1']);
		expect(service.hasIssuesForTarget('entity:box-1')).toBe(true);
		expect(service.hasIssuesForTarget('entity:box-2')).toBe(false);
		expect(service.open[0]?.actions.map((a) => a.label)).toEqual([
			'Relink…',
			'Replace image…',
			'Use colour instead'
		]);
	});

	it('associates every packed ORM role when one texture fails', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			textures: unknown[];
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
		};
		scene.textures.push({
			id: 'tex-orm',
			name: 'distinct-orm.png',
			uri: '/project-assets/tex-orm',
			mimeType: 'image/png',
			sha256: 'sha256-orm',
			pixelWidth: 256,
			pixelHeight: 256,
			byteLength: 128
		});
		scene.materials[0]!.overrides = {
			maps: {
				color: { image: { textureId: 'tex-tile' } },
				roughness: { image: { textureId: 'tex-orm' } },
				metalness: { image: { textureId: 'tex-orm' } },
				occlusion: { image: { textureId: 'tex-orm' } }
			}
		};
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{
					code: 'image-load-failed',
					role: 'roughness',
					uri: '/project-assets/tex-orm',
					phase: 'acquire',
					httpStatus: 404
				}
			]
		});
		expect(service.open[0]?.assetId).toBe('tex-orm');
		expect(service.open[0]?.roles).toEqual(['roughness', 'metalness', 'occlusion']);
		expect(service.open[0]?.affected).toEqual(['entity:box-1']);
		expect(service.open[0]?.actions.map((action) => action.label)).toContain(
			'Turn off roughness, metal and occlusion'
		);
	});

	it('keeps each Finish and target’s roles inside one asset-level incident', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			textures: unknown[];
			materials: { id: string; name: string; base: unknown; overrides?: { maps?: Record<string, unknown> } }[];
			entities: { id: string; materialInstanceId?: string }[];
		};
		scene.textures.push({
			id: 'tex-orm',
			name: 'packed-orm.png',
			uri: '/project-assets/tex-orm',
			mimeType: 'image/png',
			sha256: 'sha256-orm',
			pixelWidth: 256,
			pixelHeight: 256,
			byteLength: 128
		});
		(envelope.units.resources!.data.resources as unknown[]).push({
			kind: 'texture',
			id: 'tex-orm',
			contentRevision: 'sha256-orm',
			pin: { hash: 'sha256-orm', mime: 'image/png', size: 128, locator: '/project-assets/tex-orm' },
			unresolved: null
		});
		scene.materials[0]!.overrides = {
			maps: { color: { image: { textureId: 'tex-orm' } } }
		};
		scene.materials.push({
			id: 'fin-relief',
			name: 'Relief only',
			base: { catalogue: 'plaster-warm' },
			overrides: { maps: { normal: { image: { textureId: 'tex-orm' } } } }
		});
		scene.entities.push({ ...scene.entities[0]!, id: 'box-3', materialInstanceId: 'fin-relief' });
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: '/project-assets/tex-orm', phase: 'acquire', httpStatus: 404 }
			]
		});
		service.recordOutcome({
			targetKey: 'entity:box-3',
			finishKey: 'project:fin-relief',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'normal', uri: '/project-assets/tex-orm', phase: 'acquire', httpStatus: 404 }
			]
		});

		expect(service.count).toBe(1);
		const incident = service.open[0]!;
		expect(incident.roles).toEqual(['color', 'normal']);
		expect(issueRolesForTarget(incident, 'entity:box-1')).toEqual(['color']);
		expect(issueRolesForTarget(incident, 'entity:box-3')).toEqual(['normal']);
		expect(service.actionsForTarget(incident, 'entity:box-1').map((action) => action.label)).toEqual([
			'Relink…',
			'Replace image…',
			'Use colour instead'
		]);
		expect(service.actionsForTarget(incident, 'entity:box-3').map((action) => action.label)).toEqual([
			'Relink…',
			'Replace image…',
			'Turn off relief'
		]);
	});

	it('repairs only the metalness mapping when roughness and metalness share an image but use different UV sets', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
			entities: { id: string; kind: string }[];
		};
		scene.entities.splice(1, 1);
		scene.entities[0]!.kind = 'model';
		scene.materials[0]!.overrides = {
			maps: {
				roughness: {
					image: { textureId: 'tex-tile' },
					mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
					component: 'g',
					invert: false
				},
				metalness: {
					image: { textureId: 'tex-tile' },
					mapping: { kind: 'uv', set: 1, repeat: [1, 1], rotation: 0, offset: [0, 0] },
					component: 'b',
					invert: false
				}
			}
		};
		const service = createAppearanceIssues({
			envelope: () => envelope,
			targetAnalysis: () => (requests) =>
				requests.map((request) => ({
					subject: request.subject,
					geometryRevision: request.expectedGeometryRevision,
					draws: [{ drawKey: 'mesh-0', uvSets: [0], normalFrameSets: [0] }]
				}))
		});

		expect(service.count).toBe(1);
		const issue = service.open[0]!;
		expect(issue.code).toBe('missing-uv');
		expect(issue.role).toBe('metalness');
		expect(issue.affected).toEqual(['entity:box-1']);
		expect(issue.associations.map((association) => [association.targetKey, association.role])).toEqual([
			['entity:box-1', 'metalness']
		]);
		expect(service.actionsForTarget(issue, 'entity:box-1').map((action) => action.label)).toEqual([
			'Use UV set 0'
		]);

		let edits: readonly FinishPatchEdit[] = [];
		const source = {
			base: { material: 'm'.repeat(64) },
			overrides: {
				maps: {
					roughness: {
						image: { textureId: 'tex-tile' },
						mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] }
					},
					metalness: {
						image: { textureId: 'tex-tile' },
						mapping: { kind: 'uv', set: 1, repeat: [1, 1], rotation: 0, offset: [0, 0] }
					}
				}
			}
		};
		const edit = vi.fn(
			async (
				_target: unknown,
				plan: (
					source: never,
					recipes: never,
					inspected: never
				) => readonly FinishPatchEdit[]
			) => {
				edits = plan(
					source as never,
					new Map() as never,
					{ entityKind: 'model', images: {} } as never
				);
				return edits.length > 0;
			}
		);
		const repair = createAppearanceRepairActions({
			card: () => ({ edit, refusalFor: () => null }) as never,
			issues: service,
			imageFlow: { begin: vi.fn() } as never,
			captureImageWrite: () => null,
			imageWriteIsCurrent: () => true,
			onNotice: () => undefined
		});

		expect(await repair.run(issue, 'uv0', { kind: 'entity', entityId: 'box-1' })).toBe(true);
		expect(edit).toHaveBeenCalledTimes(1);
		expect(edits).toHaveLength(1);
		expect(edits[0]).toMatchObject({
			field: 'maps.metalness',
			op: 'set',
			value: { mapping: { kind: 'uv', set: 0 } }
		});
		expect(edits.some((candidate) => candidate.field === 'maps.roughness')).toBe(false);
	});

	it('keeps different qualification reasons on the same image separate and uses each role’s action', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
			entities: { id: string; kind: string }[];
		};
		scene.entities.splice(1, 1);
		scene.entities[0]!.kind = 'model';
		scene.materials[0]!.overrides = {
			maps: {
				normal: {
					image: { textureId: 'tex-tile' },
					mapping: { kind: 'uv', set: 0, repeat: [1, 1], rotation: 0, offset: [0, 0] },
					convention: '+Y'
				},
				metalness: {
					image: { textureId: 'tex-tile' },
					mapping: { kind: 'uv', set: 1, repeat: [1, 1], rotation: 0, offset: [0, 0] },
					component: 'b',
					invert: false
				}
			}
		};
		const service = createAppearanceIssues({
			envelope: () => envelope,
			targetAnalysis: () => (requests) =>
				requests.map((request) => ({
					subject: request.subject,
					geometryRevision: request.expectedGeometryRevision,
					draws: [{ drawKey: 'mesh-0', uvSets: [0], normalFrameSets: [] }]
				}))
		});

		expect(service.count).toBe(2);
		const normal = service.open.find((issue) => issue.code === 'missing-normal-frame')!;
		const metal = service.open.find((issue) => issue.code === 'missing-uv')!;
		expect(normal.id).not.toBe(metal.id);
		expect(normal.role).toBe('normal');
		expect(metal.role).toBe('metalness');
		expect(service.actionsForTarget(normal, 'entity:box-1').map((action) => action.label)).toEqual([
			'Turn off relief'
		]);
		expect(service.actionsForTarget(metal, 'entity:box-1').map((action) => action.label)).toEqual([
			'Use UV set 0'
		]);
	});

	it('canonicalises a pristine project instance to its curated Finish before merging', async () => {
		// A pristine instance renders exactly as its catalogue base; the Stage
		// still names `project:<id>` when it reports a failed image. The issue must
		// merge under the curated Finish that `inspectFinish` lists its users on.
		const envelope = await makeEnvelopeWithTwoUsers({ overrides: false });
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{
					code: 'image-load-failed',
					role: 'color',
					uri: 'project-asset://tex-tile',
					phase: 'acquire',
					httpStatus: 404
				}
			]
		});
		expect(service.count).toBe(1);
		expect(service.open[0]?.code).toBe('image-unavailable');
		expect(service.open[0]?.finishKey).toBe('curated:plaster-warm');
		expect(service.open[0]?.affected).toEqual(['entity:box-1']);
	});

	it('Relink restores bytes with zero history, invalidates cache, and records a non-undoable fix', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const repairAsset = vi.fn(async () => ({ ok: true as const }));
		const invalidateAndReloadAsset = vi.fn();
		const service = createAppearanceIssues({
			envelope: () => envelope,
			repairAsset,
			invalidateAndReloadAsset
		});

		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{
					code: 'image-load-failed',
					role: 'color',
					uri: 'project-asset://tex-tile',
					phase: 'verify'
				}
			]
		});
		const issue = service.open[0]!;
		expect(issue.code).toBe('image-mismatch');

		const file = new File([new Uint8Array([1, 2, 3, 4])], 'client-tile_basecolor.png', { type: 'image/png' });
		const outcome = await service.relink(issue, file);
		expect(outcome.ok).toBe(true);
		expect(repairAsset).toHaveBeenCalledWith('tex-tile', expect.any(Uint8Array), 'sha256-abc123', expect.any(AbortSignal));
		expect(invalidateAndReloadAsset).toHaveBeenCalledWith('tex-tile');
		// The bytes are back, but the incident is not repaired until a current
		// successful draw proves that the target recovered.
		expect(service.count).toBe(1);
		expect(service.repaired).toHaveLength(0);
		expect(service.isRepairing(issue.id)).toBe(false);
		expect(service.isRecovering(issue.id)).toBe(true);
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'ready',
			issues: [],
			sampledPins: ['sha256-abc123']
		});
		expect(service.count).toBe(0);
		expect(service.repaired).toHaveLength(1);
		expect(service.repaired[0]?.history).toBe('none');
	});

	it('ignores a relink completion after the project session is reset', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		let resolveRepair: ((value: { ok: true }) => void) | undefined;
		const repairAsset = vi.fn((_assetId: string, _bytes: Uint8Array, _pin: string, _signal?: AbortSignal) =>
			new Promise<{ ok: true }>((resolve) => { resolveRepair = resolve; })
		);
		const invalidateAndReloadAsset = vi.fn();
		const service = createAppearanceIssues({ envelope: () => envelope, repairAsset, invalidateAndReloadAsset });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'verify' }]
		});
		const pending = service.relink(service.open[0]!, new File([new Uint8Array([1])], 'tile.png'));
		await vi.waitFor(() => expect(resolveRepair).toBeDefined());
		expect(service.isRepairing(service.open[0]!.id)).toBe(true);
		const signal = repairAsset.mock.calls[0]![3];
		service.reset();
		expect(signal?.aborted).toBe(true);
		resolveRepair!({ ok: true });
		expect((await pending).ok).toBe(false);
		expect(invalidateAndReloadAsset).not.toHaveBeenCalled();
		expect(service.repaired).toHaveLength(0);
		expect(service.isRepairing(service.open[0]?.id ?? 'missing')).toBe(false);
	});

	it('drops authored Repaired entries if Undo brings the issue back, and clears all on reset()', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const service = createAppearanceIssues({ envelope: () => envelope });

		service.noteRepaired({
			finishKey: 'project:fin-tile',
			finishName: 'Client Tile',
			code: 'image-unavailable',
			role: 'color',
			assetId: 'tex-tile',
			action: 'used colour instead',
			pin: 'sha256-abc123',
			history: 'authored'
		});
		expect(service.repaired).toHaveLength(1);

		// Simulate Undo bringing the issue back: authored entry drops!
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{
					code: 'image-load-failed',
					role: 'color',
					uri: 'project-asset://tex-tile',
					phase: 'acquire',
					httpStatus: 404
				}
			]
		});
		expect(service.repaired).toHaveLength(0);

		// Redo clears the issue again; the dropped entry stays dropped.
		service.clearTargetOutcome('entity:box-1');
		expect(service.count).toBe(0);
		expect(service.repaired).toHaveLength(0);

		service.reset();
		expect(service.count).toBe(0);
		expect(service.repaired).toHaveLength(0);
	});

	it('keeps a Retried incident until a fresh terminal draw replaces it (#453)', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const invalidateAndReloadAsset = vi.fn();
		const service = createAppearanceIssues({ envelope: () => envelope, invalidateAndReloadAsset });
		const unreachable = {
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed' as const,
			issues: [
				{ code: 'image-load-failed' as const, role: 'color' as const, uri: 'project-asset://tex-tile', phase: 'acquire' as const, httpStatus: 503 }
			]
		};
		service.recordOutcome(unreachable);
		const issue = service.open[0]!;
		expect(issue.code).toBe('image-unreachable');

		service.retry(issue);
		expect(invalidateAndReloadAsset).toHaveBeenCalledWith('tex-tile');
		expect(service.isRetrying(issue.id)).toBe(true);
		// Re-acquiring the same Finish is not a resolution.
		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'pending', issues: [] });
		expect(service.count).toBe(1);
		expect(service.isRetrying(issue.id)).toBe(true);
		// Still-absent bytes: the incident stays and Retry is offered again.
		service.recordOutcome(unreachable);
		expect(service.count).toBe(1);
		expect(service.isRetrying(issue.id)).toBe(false);

		service.retry(service.open[0]!);
		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'ready', issues: [] });
		expect(service.count).toBe(0);
		expect(service.isRetrying(issue.id)).toBe(false);
	});

	it('offers the exact action table for model UV, normal frame, and unreachable image codes', () => {
		expect(
			actionsForIssue({ code: 'missing-uv', role: null, hasPin: false, hasMetricBasis: true }).map((a) => a.label)
		).toEqual(['Use UV set 0', 'Surface mapping']);
		expect(
			actionsForIssue({ code: 'missing-uv', role: null, hasPin: false, hasMetricBasis: false }).map((a) => a.label)
		).toEqual(['Use UV set 0']);
		expect(
			actionsForIssue({ code: 'missing-normal-frame', role: 'normal', hasPin: false, hasMetricBasis: false }).map(
				(a) => a.label
			)
		).toEqual(['Turn off relief']);
		expect(
			actionsForIssue({ code: 'image-unreachable', role: 'color', hasPin: true, hasMetricBasis: false }).map(
				(a) => a.label
			)
		).toEqual(['Retry']);
	});

	it('offers Turn off for a terminal model qualification, never Retry', () => {
		expect(
			actionsForIssue({ code: 'unsupported-target', role: 'color', hasPin: true, hasMetricBasis: false }).map(
				(action) => [action.kind, action.label]
			)
		).toEqual([['disable-role', 'Use colour instead']]);
		expect(
			actionsForIssue({ code: 'target-analysis-failed', role: 'normal', hasPin: true, hasMetricBasis: false }).map(
				(action) => [action.kind, action.label]
			)
		).toEqual([['disable-role', 'Turn off relief']]);
	});

	it('bounds an offscreen Retry instead of holding progress forever', async () => {
		vi.useFakeTimers();
		try {
			const envelope = await makeEnvelopeWithTwoUsers();
			const service = createAppearanceIssues({ envelope: () => envelope, retryWindowMs: 500 });
			service.recordOutcome({
				targetKey: 'entity:box-1',
				finishKey: 'project:fin-tile',
				state: 'failed',
				issues: [
					{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 503 }
				]
			});
			const issue = service.open[0]!;
			service.retry(issue);
			expect(service.isRetrying(issue.id)).toBe(true);
			vi.advanceTimersByTime(500);
			expect(service.isRetrying(issue.id)).toBe(false);
			// The incident remains, with Retry available again.
			expect(service.count).toBe(1);
			expect(service.open[0]?.actions.some((action) => action.kind === 'retry')).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('ignores an older draw generation and accepts the newest', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const service = createAppearanceIssues({ envelope: () => envelope });
		const failed = {
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed' as const,
			issues: [
				{ code: 'image-load-failed' as const, role: 'color' as const, uri: 'project-asset://tex-tile', phase: 'acquire' as const, httpStatus: 404 }
			]
		};
		service.recordOutcome({ ...failed, requestGeneration: 2 });
		expect(service.count).toBe(1);
		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'ready', issues: [], requestGeneration: 1 });
		expect(service.count).toBe(1);
		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'ready', issues: [], requestGeneration: 3 });
		expect(service.count).toBe(0);
	});

	it('keeps a distinct incident per pinned asset and unpins them on reset', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			textures: unknown[];
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
		};
		scene.textures.push({
			id: 'tex-normal',
			name: 'normal.png',
			uri: '/project-assets/tex-normal',
			mimeType: 'image/png',
			sha256: 'sha256-normal',
			pixelWidth: 256,
			pixelHeight: 256,
			byteLength: 128
		});
		scene.materials[0]!.overrides = {
			maps: {
				color: { image: { textureId: 'tex-tile' } },
				normal: { image: { textureId: 'tex-normal' }, convention: '+Y' }
			}
		};
		(envelope.units.resources!.data.resources as unknown[]).push({
			kind: 'texture',
			id: 'tex-normal',
			contentRevision: 'sha256-normal',
			pin: { hash: 'sha256-normal', mime: 'image/png', size: 128, locator: '/project-assets/tex-normal' },
			unresolved: null
		});
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 },
				{ code: 'image-load-failed', role: 'normal', uri: 'project-asset://tex-normal', phase: 'acquire', httpStatus: 404 }
			]
		});
		expect(service.count).toBe(2);
		expect(new Set(service.open.map((issue) => issue.assetId))).toEqual(
			new Set(['tex-tile', 'tex-normal'])
		);
		service.reset();
		expect(service.count).toBe(0);
	});

	it('keeps one incident per pinned asset and records every associated Finish, target and role', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
		};
		scene.materials[0]!.overrides = {
			maps: {
				color: { image: { textureId: 'tex-tile' } },
				normal: { image: { textureId: 'tex-tile' }, convention: '+Y' }
			}
		};
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 }
			]
		});
		service.recordOutcome({
			targetKey: 'entity:box-2',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'normal', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 }
			]
		});

		expect(service.count).toBe(1);
		const [incident] = service.open;
		expect(incident?.assetId).toBe('tex-tile');
		expect(incident?.pin).toBe('sha256-abc123');
		expect(incident?.roles).toEqual(['color', 'normal']);
		expect(incident?.finishKeys).toEqual(['project:fin-tile']);
		expect(incident?.finishNames).toEqual(['Client Tile']);
		expect(incident?.affected).toEqual(['entity:box-1', 'entity:box-2']);
	});

	it('keeps incidents from different assets distinct within one target', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			textures: unknown[];
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
		};
		scene.textures.push({
			id: 'tex-normal',
			name: 'normal.png',
			uri: '/project-assets/tex-normal',
			mimeType: 'image/png',
			sha256: 'sha256-normal',
			pixelWidth: 256,
			pixelHeight: 256,
			byteLength: 128
		});
		scene.materials[0]!.overrides = {
			maps: {
				color: { image: { textureId: 'tex-tile' } },
				normal: { image: { textureId: 'tex-normal' }, convention: '+Y' }
			}
		};
		(envelope.units.resources!.data.resources as unknown[]).push({
			kind: 'texture',
			id: 'tex-normal',
			contentRevision: 'sha256-normal',
			pin: { hash: 'sha256-normal', mime: 'image/png', size: 128, locator: '/project-assets/tex-normal' },
			unresolved: null
		});
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 },
				{ code: 'image-load-failed', role: 'normal', uri: 'project-asset://tex-normal', phase: 'acquire', httpStatus: 404 }
			]
		});

		expect(service.count).toBe(2);
		expect(service.open.map((issue) => issue.assetId).sort()).toEqual([
			'tex-normal',
			'tex-tile'
		]);
		expect(service.open.map((issue) => issue.affected)).toEqual([
			['entity:box-1'],
			['entity:box-1']
		]);
	});

	it('preserves an unresolved failure through pending and texture-budget outcomes', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const service = createAppearanceIssues({ envelope: () => envelope });
		const failed = {
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed' as const,
			issues: [
				{ code: 'image-load-failed' as const, role: 'color' as const, uri: 'project-asset://tex-tile', phase: 'acquire' as const, httpStatus: 503 }
			]
		};
		service.recordOutcome(failed);
		expect(service.count).toBe(1);

		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'budget',
			issues: [{ code: 'texture-budget', role: 'color', uri: 'project-asset://tex-tile' }]
		});
		expect(service.count).toBe(1);
		expect(service.open[0]?.code).toBe('image-unreachable');
		expect(service.budgetTargets.has('entity:box-1')).toBe(true);

		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'pending', issues: [] });
		expect(service.count).toBe(1);
		service.recordOutcome({ targetKey: 'entity:box-1', finishKey: 'project:fin-tile', state: 'ready', issues: [] });
		expect(service.count).toBe(0);
	});

	it('lets a newer typed failure replace the failure reason', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 503 }
			]
		});
		expect(service.open[0]?.code).toBe('image-unreachable');

		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 }
			]
		});
		expect(service.open[0]?.code).toBe('image-unavailable');
	});

	it('drops a runtime incident as soon as its binding is replaced or its target removed', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const scene = envelope.units.scene.data as unknown as {
			textures: unknown[];
			materials: { overrides?: { maps?: Record<string, unknown> } }[];
			entities: { id: string; materialInstanceId?: string }[];
		};
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 }
			]
		});
		expect(service.count).toBe(1);

		// The authored replacement changed this role's live identity; no new
		// outcome for box-1 is needed to retire the old failure.
		scene.textures.push({
			id: 'tex-healthy',
			name: 'healthy.png',
			uri: '/project-assets/tex-healthy',
			mimeType: 'image/png',
			sha256: 'sha256-healthy',
			pixelWidth: 256,
			pixelHeight: 256,
			byteLength: 128
		});
		(envelope.units.resources!.data.resources as unknown[]).push({
			kind: 'texture',
			id: 'tex-healthy',
			contentRevision: 'sha256-healthy',
			pin: { hash: 'sha256-healthy', mime: 'image/png', size: 128, locator: '/project-assets/tex-healthy' },
			unresolved: null
		});
		scene.materials[0]!.overrides = {
			maps: { color: { image: { textureId: 'tex-healthy' } } }
		};
		service.recordOutcome({
			targetKey: 'entity:box-2',
			finishKey: 'project:fin-tile',
			state: 'ready',
			issues: []
		});
		expect(service.count).toBe(0);

		scene.materials[0]!.overrides = {
			maps: { color: { image: { textureId: 'tex-tile' } } }
		};
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-tile', phase: 'acquire', httpStatus: 404 }
			]
		});
		expect(service.count).toBe(1);
		scene.entities.splice(0, 1);
		service.recordOutcome({
			targetKey: 'entity:box-2',
			finishKey: 'project:fin-tile',
			state: 'ready',
			issues: []
		});
		expect(service.count).toBe(0);
	});

	it('drives a runtime incident from the real entity producer and clears it on a real ready draw', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		let failing = true;
		const scope = {
			scopeId: 'project:producer',
			loader: async () => {
				if (failing) throw new ImageLoadFailure('backing object removed', 'acquire', 404);
				const texture = new Texture();
				(texture as unknown as { image: object }).image = { width: 8, height: 8 };
				return texture;
			}
		};
		const outcomes: FinishTargetOutcome[] = [];
		const store = createMaterialStore();
		const geometry = createGeometryStore();
		const representation = createSceneEntityRepresentation({
			store,
			geometry,
			scope: () => scope,
			onFinishOutcome: (outcome) => outcomes.push(outcome)
		});
		representation.update({
			items: [
				{
					id: 'box-1',
					key: 'box-1',
					geometry: { kind: 'unit', shape: 'box' },
					geometryScale: [1, 1, 1],
					material: {
						kind: 'standard',
						color: '#c4b4a0',
						roughness: 0.6,
						metalness: 0,
						finish: {
							profile: 'pbr-metallic-roughness/v1',
							entries: [
								{ role: 'color', view: 'colour', uvSet: 0, origin: 'legacy', repeat: [1, 1], rotation: 0, offset: [0, 0] }
							],
							occlusionStrength: 1,
							normalScale: 1
						}
					},
					textures: {
						variantSeed: 'producer',
						slotUris: {},
						repeat: [1, 1],
						rotation: 0,
						offset: [0, 0],
						views: [{ view: 'colour', uri: '/project-assets/tex-tile', role: 'color' }]
					},
					finishKey: 'project:fin-tile',
					transform: { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
					castShadow: true,
					receiveShadow: true
				}
			],
			artworks: [],
			models: []
		});
		for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
		expect(outcomes.some((outcome) => outcome.state === 'failed')).toBe(true);

		const service = createAppearanceIssues({ envelope: () => envelope });
		for (const outcome of outcomes) service.recordOutcome(outcome);
		expect(service.count).toBe(1);
		expect(service.open[0]?.assetId).toBe('tex-tile');
		expect(service.open[0]?.affected).toEqual(['entity:box-1']);

		failing = false;
		invalidateFinishViewsForSource(scope.scopeId, '/project-assets/tex-tile');
		invalidateTextureSource(scope.scopeId, '/project-assets/tex-tile');
		representation.reloadTextures();
		for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
		expect(outcomes.some((outcome) => outcome.state === 'ready')).toBe(true);
		for (const outcome of outcomes) service.recordOutcome(outcome);
		expect(service.count).toBe(0);

		representation.dispose();
		store.dispose();
		resetTextureCachesForTests();
		resetFinishViewsForTests();
		flushDeferredTextureReleases();
	});

	it('resolves assetId and expectedPin for imported MaterialResourceRecord recipes during Retry and Relink', async () => {
		const envelope = await makeEnvelopeWithTwoUsers();
		const colorHash = 'sha256-70eee93b9988df42424ead0e62ac7aa294c4c823f5dd4d3debaefb896b539c81';
		const materialHash = 'sha256-dc2e23d79f155241e1a432b9fb0eef5319da59e90bfb3849dde297548ec46e90';
		const scene = envelope.units.scene.data as unknown as {
			materials: { id: string; name: string; base: { material: string } }[];
			entities: { id: string; materialInstanceId?: string }[];
		};
		scene.materials = [
			{ id: 'fin-imported', name: 'Imported Glaze', base: { material: materialHash } },
		];
		scene.entities[0]!.materialInstanceId = 'fin-imported';
		const resources = envelope.units.resources.data.resources as unknown as Record<string, unknown>[];
		resources.push(
			{
				kind: 'texture',
				id: 'tex-imported-colour',
				contentRevision: colorHash,
				pin: { hash: colorHash, mime: 'image/png', size: 849, locator: '/project-assets/tex-imported-colour' },
			},
			{
				kind: 'material',
				id: materialHash,
				contentRevision: materialHash,
				// A synthetic top-level `maps` shape used to be read as a fallback.
				// The canonical definition below is the only resolved identity.
				maps: { color: { image: { textureId: 'tex-obsolete-shape' } } },
				material: {
					recipe: {
						profile: 'pbr-metallic-roughness/v1',
						maps: { color: { image: colorHash } },
					},
					images: [{ hash: colorHash, source: { textureId: 'tex-imported-colour' } }],
				},
			},
		);

		const reloaded: string[] = [];
		const service = createAppearanceIssues({
			envelope: () => envelope,
			invalidateAndReloadAsset: (assetId) => reloaded.push(assetId),
		});
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-imported',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', phase: 'acquire', httpStatus: 503 },
			],
		});
		expect(service.count).toBe(1);
		expect(service.open[0]?.assetId).toBe('tex-imported-colour');
		expect(service.open[0]?.expectedPin).toBe(colorHash);

		service.retry(service.open[0]!);
		expect(reloaded).toEqual(['tex-imported-colour']);
	});
});
