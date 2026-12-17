// @vitest-environment jsdom
/**
 * A door frame's geometry lives exactly as long as its box.
 *
 * Visitor Preview re-renders every `RoomPortal` when the accepted Layout geometry
 * is replaced. Threlte's `<T>` builds a new object when `args` change and disposes
 * only on unmount, so a frame drawn through `<T.BoxGeometry args>` left one live
 * GPU geometry behind per box per replace. This mounts the real shell, with
 * framed doors, replaces its geometry several times with the same source, and
 * counts the frame geometries that have left the scene without being disposed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { BufferGeometry, Mesh, Scene } from 'three';
import { compileWallFirstLayoutGeometry, type CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { LayoutDocumentFields } from '@portfolio/layout-core/wall';

// Threlte's import graph reads `svelte/reactivity/window`, which jsdom lacks.
vi.hoisted(() => {
	window.matchMedia ??= ((query: string) => ({
		matches: false,
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false
	})) as typeof window.matchMedia;
});

vi.mock('@threlte/core', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@threlte/core')>();
	// The shell's own `useThrelte` reads the DOM and renderer contexts, which need
	// WebGL; it only asks for frames, so a no-op stands in.
	return { ...actual, useThrelte: () => ({ invalidate: () => {}, scene: null, renderer: null }) };
});

import FramedShellProbe from '../fixtures/FramedShellProbe.svelte';
import { valueCell } from '../fixtures/value-cell.svelte';
import { twoRoomDocument } from '../../layout/__fixtures__/two-room-fixture';

const DOORS = 4;
const BOXES_PER_FRAME = 3;

function framedDocument(width = 0.9): LayoutDocumentFields {
	const document = twoRoomDocument();
	const openings = document.walls.slice(0, DOORS).map((wall, index) => ({
		id: `door-${index}`,
		wallId: wall.id,
		kind: 'door' as const,
		offset: 1,
		width,
		height: 2,
		sillHeight: 0,
		profile: 'rectangular' as const
	}));
	return { ...document, openings };
}

/** An accepted source replace: the same document, compiled again. */
function compile(document: LayoutDocumentFields): CompiledLayoutGeometry {
	return compileWallFirstLayoutGeometry(document).geometry;
}

function frameGeometries(scene: Scene): Set<BufferGeometry> {
	const found = new Set<BufferGeometry>();
	scene.traverse((object) => {
		const geometry = (object as Mesh).geometry as BufferGeometry | undefined;
		if ((object as Mesh).isMesh && geometry?.type === 'BoxGeometry') found.add(geometry);
	});
	return found;
}

let mounted: ReturnType<typeof mount> | null = null;

afterEach(() => {
	if (mounted !== null) unmount(mounted);
	mounted = null;
});

describe('RoomPortal frame geometry lifetime', () => {
	it('keeps live frame geometries constant across geometry replaces and disposes them on unmount', () => {
		const document = framedDocument();
		const cell = valueCell(compile(document));
		const probe: { scene: Scene | null } = { scene: null };
		const scene = () => probe.scene!;
		mounted = mount(FramedShellProbe, {
			target: window.document.createElement('div'),
			props: {
				get geometry() {
					return cell.value;
				},
				onScene: (value: Scene) => (probe.scene = value)
			}
		});
		flushSync();

		const seen = new Set<BufferGeometry>();
		const disposed = new Set<BufferGeometry>();
		const observe = () => {
			for (const geometry of frameGeometries(scene())) {
				if (seen.has(geometry)) continue;
				seen.add(geometry);
				geometry.addEventListener('dispose', () => disposed.add(geometry));
			}
		};
		const live = () => [...seen].filter((geometry) => !disposed.has(geometry));
		const orphaned = () => {
			const drawn = frameGeometries(scene());
			return live().filter((geometry) => !drawn.has(geometry));
		};

		observe();
		const initial = frameGeometries(scene()).size;
		expect(initial).toBeGreaterThan(0);
		expect(initial).toBeLessThanOrEqual(DOORS * BOXES_PER_FRAME);

		for (let replace = 0; replace < 5; replace += 1) {
			cell.value = compile(document);
			flushSync();
			observe();
			expect(orphaned().length, `undisposed frames after replace ${replace + 1}`).toBe(0);
			expect(live().length).toBe(initial);
		}

		// A resized door rebuilds its frame and releases the boxes it replaced.
		cell.value = compile(framedDocument(1.1));
		flushSync();
		observe();
		expect(orphaned().length, 'undisposed frames after a resize').toBe(0);
		expect(live().length).toBe(initial);

		unmount(mounted);
		mounted = null;
		expect(live().length).toBe(0);
	});
});
