// @vitest-environment jsdom
/**
 * T2.D8f — saved groups in My Objects.
 *
 * The panel lists, reads, verifies and arms through the one D8p group-copy
 * session. These pin what a creator depends on:
 *
 * - the list loads only when the section opens;
 * - an item from another development format stays listed and removable but has
 *   no Place copy;
 * - Place copy reads the item and arms the shared session with a support origin;
 * - Remove asks once, and clearing an armed copy is session state, not a Scene
 *   write;
 * - a read failure shows words and arms nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import {
	canonicalGroupLibraryPayload,
	groupLibraryTemplate,
	type GroupLibraryItemSummary,
	type GroupLibraryPayload,
} from '@portfolio/project-model/library';

import type { StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
import GroupObjectsSection from '$lib/authoring/adapters/scene/library/GroupObjectsSection.svelte';
import type { GroupLibraryClient } from '$lib/authoring/adapters/scene/library/group-client';
import {
	armGroupCopy,
	clearArmedGroupCopy,
	groupCopyArmGeneration,
	peekArmedGroupCopy,
} from '$lib/authoring/adapters/scene/group-copy-arm';
import {
	clearArmedModel,
	peekArmedModel,
	rememberArmedModel,
} from '$lib/authoring/adapters/scene/import/definitions';
import { armTile, armedTile } from '$lib/authoring/adapters/scene/shape/armed-tile';
import { nativePlacementDefinition } from '$lib/authoring/scene/object-definition-policy';

const PROJECT_ID = 'project-saved-groups';
const USABLE_ID = '11111111-1111-4111-8111-111111111111';
const OLDER_ID = '22222222-2222-4222-8222-222222222222';

function payload(name = 'Saved arrangement'): GroupLibraryPayload {
	return canonicalGroupLibraryPayload({
		formatVersion: 1,
		kind: 'group',
		name,
		members: [
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [-0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
			{
				kind: 'primitive',
				primitive: 'box',
				name: 'Box',
				dimensions: { width: 1, height: 1, depth: 1 },
				materialId: 'plaster-warm',
				castShadow: true,
				receiveShadow: true,
				position: [0.5, 0, 0],
				rotation: [0, 0, 0],
				scale: 1,
			},
		],
	});
}

const usable = payload('Saved arrangement');
const older = payload('Older arrangement');

const summaries: GroupLibraryItemSummary[] = [
	{
		id: USABLE_ID,
		name: 'Saved arrangement',
		kind: 'group',
		formatVersion: 1,
		contentId: `sha256-${'a'.repeat(64)}`,
		createdAt: '2026-11-28T12:00:00.000Z',
	},
	{
		id: OLDER_ID,
		name: 'Older arrangement',
		kind: 'group',
		formatVersion: 0,
		contentId: `sha256-${'b'.repeat(64)}`,
		createdAt: '2026-11-27T12:00:00.000Z',
	},
];

type Client = GroupLibraryClient & {
	list: ReturnType<typeof vi.fn>;
	read: ReturnType<typeof vi.fn>;
	remove: ReturnType<typeof vi.fn>;
};

function client(overrides: Partial<Client> = {}): Client {
	return {
		list: vi.fn(async () => summaries),
		read: vi.fn(async (item: Pick<GroupLibraryItemSummary, 'id'>) => {
			if (item.id === OLDER_ID) throw new Error('an older item must not be read for placement');
			return { payload: usable, contentId: `sha256-${'a'.repeat(64)}` };
		}),
		save: vi.fn(),
		remove: vi.fn(async () => undefined),
		...overrides,
	} as Client;
}

type FakeStage = StageAdapterServices & {
	stage: {
		notifySurfaceChange: ReturnType<typeof vi.fn>;
		onAdaptersChanged: (listener: () => void) => () => void;
		session: { task: () => { kind: string } } | null;
	};
	/** What the Stage reports; a test may replace it mid-read. */
	state: { project: string; taskKind: string };
};

function services(options: { project?: string } = {}): FakeStage {
	const state = { project: options.project ?? PROJECT_ID, taskKind: 'place-object' };
	const listeners = new Set<() => void>();
	return {
		stage: {
			snapshot: () => ({ acceptedRevision: { projectId: state.project } }),
			// The real Stage calls every listener on a surface change.
			notifySurfaceChange: vi.fn(() => {
				for (const listener of [...listeners]) listener();
			}),
			onAdaptersChanged: (listener: () => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			session: { task: () => ({ kind: state.taskKind }) },
		},
		state,
	} as unknown as FakeStage;
}

let cleanup: (() => void) | undefined;

beforeEach(() => {
	clearArmedGroupCopy(PROJECT_ID);
	clearArmedModel(PROJECT_ID);
	armTile(PROJECT_ID, null);
});

afterEach(() => {
	cleanup?.();
	cleanup = undefined;
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

async function mountPanel(
	options: { client?: Client; stage?: ReturnType<typeof services> } = {},
): Promise<{ target: HTMLElement; stage: ReturnType<typeof services> }> {
	const stage = options.stage ?? services();
	const target = document.createElement('div');
	document.body.append(target);
	const component = mount(GroupObjectsSection, {
		target,
		props: { services: stage, client: options.client ?? client() },
	});
	cleanup = () => {
		void unmount(component);
	};
	await tick();
	return { target, stage };
}

async function open(target: HTMLElement): Promise<void> {
	target.querySelector<HTMLButtonElement>('[data-my-objects-groups-toggle]')!.click();
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 10));
	await tick();
}

describe('saved groups panel', () => {
	it('loads the list only when the section opens', async () => {
		const mock = client();
		const { target } = await mountPanel({ client: mock });
		expect(mock.list).not.toHaveBeenCalled();
		await open(target);
		expect(mock.list).toHaveBeenCalledTimes(1);
	});

	it('lists usable and older groups with the right affordances', async () => {
		const { target } = await mountPanel();
		await open(target);

		const usableRow = target.querySelector<HTMLElement>(`[data-my-objects-group="${USABLE_ID}"]`)!;
		expect(usableRow.querySelector('[data-group-mark]')).not.toBeNull();
		expect(usableRow.querySelector('[data-my-objects-group-place]')).not.toBeNull();
		// No thumbnail: the count is read with the item, so nothing claims one yet.
		expect(usableRow.textContent).toContain('Saved group');
		expect(usableRow.querySelector('img')).toBeNull();

		const olderRow = target.querySelector<HTMLElement>(`[data-my-objects-group="${OLDER_ID}"]`)!;
		expect(olderRow.textContent).toContain('earlier development version');
		expect(olderRow.querySelector('[data-my-objects-group-place]')).toBeNull();
		expect(olderRow.querySelector('[data-my-objects-group-remove]')).not.toBeNull();
		expect(target.textContent).toContain('Remove only.');
	});

	it('reads the item, arms the shared session with a support origin and reports the count', async () => {
		const mock = client();
		const { target, stage } = await mountPanel({ client: mock });
		await open(target);
		const row = target.querySelector<HTMLElement>(`[data-my-objects-group="${USABLE_ID}"]`)!;
		row.querySelector<HTMLButtonElement>('[data-my-objects-group-place]')!.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));
		await tick();

		expect(mock.read).toHaveBeenCalledWith(summaries[0]);
		const armed = peekArmedGroupCopy(PROJECT_ID);
		expect(armed).not.toBeNull();
		expect(armed?.name).toBe('Saved arrangement');
		expect(armed?.origin).toBe('support');
		expect(armed?.template.members).toHaveLength(2);
		expect(stage.stage.notifySurfaceChange).toHaveBeenCalled();
		expect(row.textContent).toContain('2 items');
		expect(target.textContent).toContain('is ready: click the floor');
	});

	it('shows a read refusal and arms nothing', async () => {
		const mock = client({
			read: vi.fn(async () => {
				throw new Error('that item cannot be read');
			}),
		});
		const { target } = await mountPanel({ client: mock });
		await open(target);
		target
			.querySelector<HTMLButtonElement>(
				`[data-my-objects-group="${USABLE_ID}"] [data-my-objects-group-place]`,
			)!
			.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(target.querySelector('[role="alert"]')?.textContent).toContain(
			'My Objects could not be reached',
		);
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
	});

	it('confirms Remove, then clears the arm it held', async () => {
		const mock = client();
		const { target, stage } = await mountPanel({ client: mock });
		await open(target);
		const row = target.querySelector<HTMLElement>(`[data-my-objects-group="${USABLE_ID}"]`)!;
		row.querySelector<HTMLButtonElement>('[data-my-objects-group-place]')!.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(peekArmedGroupCopy(PROJECT_ID)).not.toBeNull();

		const remove = row.querySelector<HTMLButtonElement>('[data-my-objects-group-remove]')!;
		remove.click();
		await tick();
		expect(mock.remove).not.toHaveBeenCalled();
		expect(remove.textContent).toContain('Confirm remove');
		remove.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(mock.remove).toHaveBeenCalledWith(USABLE_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(stage.stage.notifySurfaceChange).toHaveBeenCalled();
		expect(target.textContent).toContain('Copies already inserted are unaffected');
	});

	it('leaves another item’s arm alone when a different one is removed', async () => {
		const mock = client();
		const { target } = await mountPanel({ client: mock });
		await open(target);
		target
			.querySelector<HTMLButtonElement>(
				`[data-my-objects-group="${USABLE_ID}"] [data-my-objects-group-place]`,
			)!
			.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));

		const olderRow = target.querySelector<HTMLElement>(`[data-my-objects-group="${OLDER_ID}"]`)!;
		olderRow.querySelector<HTMLButtonElement>('[data-my-objects-group-remove]')!.click();
		await tick();
		olderRow.querySelector<HTMLButtonElement>('[data-my-objects-group-remove]')!.click();
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(mock.remove).toHaveBeenCalledWith(OLDER_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)?.name).toBe('Saved arrangement');
	});

	it('says when there is nothing saved yet', async () => {
		const { target } = await mountPanel({ client: client({ list: vi.fn(async () => []) }) });
		await open(target);
		expect(target.textContent).toContain('No groups saved yet');
	});
});

/** A read that completes only when the test says so. */
function pendingRead(): {
	readonly read: Promise<{ payload: GroupLibraryPayload; contentId: string }>;
	readonly release: () => void;
} {
	let release!: () => void;
	const read = new Promise<{ payload: GroupLibraryPayload; contentId: string }>((resolve) => {
		release = () => resolve({ payload: usable, contentId: `sha256-${'a'.repeat(64)}` });
	});
	return { read, release };
}

async function settle(): Promise<void> {
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 10));
	await tick();
}

function placeOn(target: HTMLElement, id = USABLE_ID): void {
	target
		.querySelector<HTMLButtonElement>(`[data-my-objects-group="${id}"] [data-my-objects-group-place]`)!
		.click();
}

describe('a saved-group read that is superseded never arms', () => {
	it('drops a completion after another placement source is chosen', async () => {
		const gate = pendingRead();
		const mock = client({ read: vi.fn(() => gate.read) });
		const { target } = await mountPanel({ client: mock });
		await open(target);
		placeOn(target);
		await tick();
		// Choosing a shape or a model clears the group arm, advancing its
		// generation; the read started under the earlier one.
		clearArmedGroupCopy(PROJECT_ID);
		gate.release();
		await settle();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(target.textContent).not.toContain('is ready');
	});

	it('drops a completion after the project is replaced', async () => {
		const gate = pendingRead();
		const mock = client({ read: vi.fn(() => gate.read) });
		const { target, stage } = await mountPanel({ client: mock });
		await open(target);
		placeOn(target);
		await tick();
		stage.state.project = 'project-replaced';
		gate.release();
		await settle();
		expect(peekArmedGroupCopy('project-replaced')).toBeNull();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(target.textContent).not.toContain('is ready');
	});

	it('drops a completion after the Place tool is replaced', async () => {
		const gate = pendingRead();
		const mock = client({ read: vi.fn(() => gate.read) });
		const { target, stage } = await mountPanel({ client: mock });
		await open(target);
		placeOn(target);
		await tick();
		stage.state.taskKind = 'scene-compose';
		gate.release();
		await settle();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
		expect(target.textContent).not.toContain('is ready');
	});

	it('drops a completion after the panel is destroyed', async () => {
		const gate = pendingRead();
		const mock = client({ read: vi.fn(() => gate.read) });
		const { target } = await mountPanel({ client: mock });
		await open(target);
		placeOn(target);
		await tick();
		cleanup?.();
		cleanup = undefined;
		gate.release();
		await settle();
		expect(peekArmedGroupCopy(PROJECT_ID)).toBeNull();
	});

	it('keeps the arm generation moving on every arm and clear', async () => {
		const start = groupCopyArmGeneration(PROJECT_ID);
		const armId = armGroupCopy(PROJECT_ID, {
			template: groupLibraryTemplate(usable),
			name: 'Saved arrangement',
			origin: 'support',
		});
		expect(armId).not.toBeNull();
		expect(groupCopyArmGeneration(PROJECT_ID)).toBeGreaterThan(start);
		clearArmedGroupCopy(PROJECT_ID);
		expect(groupCopyArmGeneration(PROJECT_ID)).toBeGreaterThan(start + 1);
	});
});

describe('tile readiness names the arm it owns', () => {
	it('drops readiness when its own arm is replaced by another arm', async () => {
		const { target, stage } = await mountPanel({ client: client() });
		await open(target);
		placeOn(target);
		await settle();
		const row = target.querySelector<HTMLElement>(`[data-my-objects-group="${USABLE_ID}"]`)!;
		expect(row.classList.contains('armed')).toBe(true);

		// Another surface (D8d's fixture, or another tile) arms the same project.
		armGroupCopy(PROJECT_ID, {
			template: groupLibraryTemplate(usable),
			name: 'Fixture',
			origin: 'support',
		});
		stage.stage.notifySurfaceChange();
		await tick();

		expect(row.classList.contains('armed')).toBe(false);
		expect(target.textContent).not.toContain('is ready');
	});

	it('leaves another surface’s arm alone when this tile removes its item', async () => {
		const mock = client();
		const { target } = await mountPanel({ client: mock });
		await open(target);
		armGroupCopy(PROJECT_ID, {
			template: groupLibraryTemplate(usable),
			name: 'Fixture',
			origin: 'support',
		});
		const row = target.querySelector<HTMLElement>(`[data-my-objects-group="${USABLE_ID}"]`)!;
		row.querySelector<HTMLButtonElement>('[data-my-objects-group-remove]')!.click();
		await tick();
		row.querySelector<HTMLButtonElement>('[data-my-objects-group-remove]')!.click();
		await settle();

		expect(mock.remove).toHaveBeenCalledWith(USABLE_ID);
		expect(peekArmedGroupCopy(PROJECT_ID)?.name).toBe('Fixture');
	});
});

describe('choosing a saved group retires the other arms', () => {
	it('clears a pending model arm and the shape tile', async () => {
		rememberArmedModel(PROJECT_ID, {
			definition: await nativePlacementDefinition('box'),
			resource: null,
		});
		armTile(PROJECT_ID, 'box');
		const { target } = await mountPanel({ client: client() });
		await open(target);
		placeOn(target);
		await settle();

		expect(peekArmedGroupCopy(PROJECT_ID)?.name).toBe('Saved arrangement');
		expect(peekArmedModel(PROJECT_ID)).toBeNull();
		expect(armedTile(PROJECT_ID)).toBeNull();
	});
});
