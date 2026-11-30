import { describe, expect, it, vi } from 'vitest';
import type { FinishEntityView } from '$lib/authoring/look/finish-authoring-contract';
import { createItemDraftReach } from '$lib/authoring/look/paint-item-draft';
import type { PaintItemDraftPick } from '$lib/authoring/look/paint-pick';

const PICK: PaintItemDraftPick = {
	kind: 'item-draft',
	itemId: 'item-1',
	contentId: 'content-1',
	recipeHash: 'recipe-hash',
	name: 'Linen',
	recipe: { id: 'linen' } as unknown as PaintItemDraftPick['recipe'],
};

function view(entityId: string, kind: FinishEntityView['kind'] = 'primitive'): FinishEntityView {
	return {
		entityId,
		entityName: entityId,
		kind,
		key: `entity:${entityId}`,
		ref: { kind: 'project', project: `m-${entityId}` },
	} as unknown as FinishEntityView;
}

function harness(options: {
	readonly views?: Readonly<Record<string, FinishEntityView>>;
	readonly transfer?: (value: {
		readonly targets: { readonly entityIds: readonly string[]; readonly surfaces: readonly unknown[] };
	}) => Promise<{ readonly ok: true; readonly finishId: string } | { readonly ok: false; readonly message: string }>;
	readonly busy?: boolean;
}) {
	const transfer = vi.fn(
		options.transfer ?? (async () => ({ ok: true as const, finishId: 'finish-9' })),
	);
	const rearm = vi.fn();
	const clearDraft = vi.fn();
	const noteUsed = vi.fn();
	const notice = vi.fn();
	const reach = createItemDraftReach({
		viewFor: (entityId) => options.views?.[entityId] ?? null,
		paintabilityNotice: () => 'Select a Scene object first.',
		transfer,
		busy: () => options.busy ?? false,
		setBusy: vi.fn(),
		noteUsed,
		notice,
		rearm,
		clearDraft,
	});
	return { reach, transfer, rearm, clearDraft, noteUsed, notice };
}

describe('first-stroke Paint for a saved-item draft', () => {
	it('runs one transfer over the stroke reach and re-arms the returned Finish', async () => {
		const h = harness({ views: { e1: view('e1'), e2: view('e2') } });
		const result = await h.reach(PICK, ['e1', 'e2'], []);
		expect(result).toEqual({ kind: 'accepted', finishId: 'finish-9' });
		expect(h.transfer).toHaveBeenCalledTimes(1);
		expect(h.transfer.mock.calls[0]?.[0].targets).toEqual({ entityIds: ['e1', 'e2'], surfaces: [] });
		expect(h.noteUsed).toHaveBeenCalledWith('project:finish-9');
		expect(h.rearm).toHaveBeenCalledWith('project:finish-9');
		expect(h.clearDraft).toHaveBeenCalledTimes(1);
	});

	it('keeps the draft armed when the transfer refuses', async () => {
		const h = harness({
			views: { e1: view('e1') },
			transfer: async () => ({ ok: false as const, message: 'That material is gone.' }),
		});
		const result = await h.reach(PICK, ['e1'], []);
		expect(result).toEqual({ kind: 'refused' });
		expect(h.notice).toHaveBeenCalledWith('That material is gone.');
		expect(h.rearm).not.toHaveBeenCalled();
		expect(h.clearDraft).not.toHaveBeenCalled();
	});

	it('refuses a mixed stroke that includes a model, like Apply does', async () => {
		const h = harness({ views: { e1: view('e1'), e2: view('e2', 'model') } });
		const result = await h.reach(PICK, ['e1', 'e2'], []);
		expect(result).toEqual({ kind: 'refused' });
		expect(h.transfer).not.toHaveBeenCalled();
		expect(h.notice).toHaveBeenCalledWith(
			'A model keeps its own material here. Choose a primitive, a Form or a surface.',
		);
	});

	it('paints a surface reach without entities', async () => {
		const surface = { levelId: 'level', structurePath: [], elementId: 'wall' };
		const h = harness({});
		const result = await h.reach(PICK, [], [surface as never]);
		expect(result).toEqual({ kind: 'accepted', finishId: 'finish-9' });
		expect(h.transfer.mock.calls[0]?.[0].targets).toEqual({ entityIds: [], surfaces: [surface] });
	});

	it('takes no transfer while Paint is busy', async () => {
		const h = harness({ views: { e1: view('e1') }, busy: true });
		expect(await h.reach(PICK, ['e1'], [])).toEqual({ kind: 'refused' });
		expect(h.transfer).not.toHaveBeenCalled();
	});
});
