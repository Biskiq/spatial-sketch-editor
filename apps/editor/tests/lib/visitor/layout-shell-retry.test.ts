// @vitest-environment jsdom
/** The mounted shell hands a host's texture Retry to Walls, Rooms and Regions once. */
import { expect, it, vi } from 'vitest';

const spies = vi.hoisted(() => ({
	walls: vi.fn(),
	rooms: vi.fn(),
	regions: vi.fn(),
	events: [] as string[],
	wallInitScope: null as unknown,
	roomInitScope: null as unknown,
	regionInitScope: null as unknown,
}));
const representation = vi.hoisted(
	() => (kind: 'walls' | 'rooms' | 'regions' | 'objects', reloadTextures?: () => void) =>
		(...args: unknown[]) => {
			if (kind === 'walls') spies.wallInitScope = args[3];
			if (kind === 'rooms') spies.roomInitScope = args[3];
			if (kind === 'regions') spies.regionInitScope = args[1];
			return {
				object3d: {},
				shades: {},
				setLidsBlockLight: () => false,
				setShaded: () => false,
				reloadTextures,
				update: () => {
					spies.events.push(`${kind}:update`);
					return false;
				},
				setHidden() {},
				setCutaway: () => false,
				setTreatment: () => {
					spies.events.push(`${kind}:setTreatment`);
					return false;
				},
				setScene: (_scene: unknown, scope: unknown) => {
					spies.events.push(`${kind}:setScene:${scope === null ? 'null' : 'scoped'}`);
					return false;
				},
				setLifted: () => false,
				objectOf: () => null,
				meshes: () => [],
				dispose() {},
			};
		},
);
vi.mock('$lib/render/layout-wall-representation', () => ({ createWallRepresentation: representation('walls', spies.walls) }));
vi.mock('$lib/render/layout-room-representation', () => ({ createRoomRepresentation: representation('rooms', spies.rooms) }));
vi.mock('$lib/render/layout-region-representation', () => ({ createRegionRepresentation: representation('regions', spies.regions) }));
vi.mock('$lib/render/layout-object-representation', () => ({ createObjectRepresentation: representation('objects') }));
vi.mock('$lib/render/resources/render-resources', () => ({ useRenderResources: () => ({}) }));
vi.mock('$lib/render/renderer-context', () => ({ tryUseCanvasRendererState: () => null }));
vi.mock('@threlte/core', () => ({
	T: Object.assign(() => {}, { Group: () => {} }),
	useThrelte: () => ({ invalidate() {} })
}));
vi.mock('$lib/render/layout/RoomPortal.svelte', () => ({ default: () => {} }));
vi.mock('$lib/render/layout/GroundPlinth.svelte', () => ({ default: () => {} }));

import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import VisitorLayoutShell from '$lib/visitor/VisitorLayoutShell.svelte';

it('reloads once per Retry, and neither on mount nor on a compile', async () => {
	const compiled = () => ({ floors: [], walls: [] }) as unknown as CompiledLayoutGeometry;
	const geometry = writable(compiled());
	const revision = writable(0);
	const currentGeometry = fromStore(geometry);
	const currentRevision = fromStore(revision);
	const shell = mount(VisitorLayoutShell, {
		target: document.createElement('div'),
		props: {
			get geometry() {
				return currentGeometry.current;
			},
			get textureRevision() {
				return currentRevision.current;
			}
		}
	});
	flushSync();
	const calls = () => [spies.walls, spies.rooms, spies.regions].map((spy) => spy.mock.calls.length);
	expect(calls()).toEqual([0, 0, 0]);
	for (const next of [1, 2]) {
		revision.set(next);
		flushSync();
		expect(calls()).toEqual([next, next, next]);
	}
	geometry.set(compiled());
	flushSync();
	expect(calls()).toEqual([2, 2, 2]);
	await unmount(shell);
});

it('propagates textureScope before the initial and subsequent geometry updates', async () => {
	spies.events.length = 0;
	spies.wallInitScope = null;
	spies.roomInitScope = null;
	spies.regionInitScope = null;
	const scope = { scopeId: 'project:test', loader: vi.fn() };
	const compiled = () => ({ floors: [], walls: [] }) as unknown as CompiledLayoutGeometry;
	const shell = mount(VisitorLayoutShell, {
		target: document.createElement('div'),
		props: {
			geometry: compiled(),
			textureScope: scope,
		},
	});
	flushSync();
	expect(spies.wallInitScope).toBe(scope);
	expect(spies.roomInitScope).toBe(scope);
	expect(spies.regionInitScope).toBe(scope);
	for (const kind of ['walls', 'rooms', 'regions'] as const) {
		const sceneIdx = spies.events.indexOf(`${kind}:setScene:scoped`);
		const updateIdx = spies.events.indexOf(`${kind}:update`);
		expect(sceneIdx).toBeGreaterThanOrEqual(0);
		expect(updateIdx).toBeGreaterThan(sceneIdx);
	}
	await unmount(shell);
});
