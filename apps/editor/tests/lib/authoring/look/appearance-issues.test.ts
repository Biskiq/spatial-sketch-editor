import { describe, expect, it, vi } from 'vitest';
import { createEmptyUnitEnvelope, type ProjectEnvelope } from '@portfolio/project-model/units';
import {
	actionsForIssue,
	classifyRuntimeFailure,
	createAppearanceIssues
} from '$lib/authoring/look/appearance-issues.svelte';
import { classifyFinishViewIssues } from '$lib/render/resources/finish-outcome-sink';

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
		const service = createAppearanceIssues({ envelope: () => envelope });
		service.recordOutcome({
			targetKey: 'entity:box-1',
			finishKey: 'project:fin-tile',
			state: 'failed',
			issues: [
				{ code: 'image-load-failed', role: 'color', uri: 'project-asset://tex-a', phase: 'acquire', httpStatus: 404 },
				{ code: 'image-load-failed', role: 'normal', uri: 'project-asset://tex-b', phase: 'acquire', httpStatus: 404 }
			]
		});
		expect(service.count).toBe(2);
		expect(new Set(service.open.map((issue) => issue.assetId))).toEqual(new Set(['tex-a', 'tex-b']));
		service.reset();
		expect(service.count).toBe(0);
	});
});
