// @vitest-environment jsdom
/**
 * Spatial route — mounted World-lens integration.
 *
 * This suite owns only the caller-level facts the headless adapter, facade, input and
 * session suites cannot prove: that the real route mounts, wires the dock, Card and Stage
 * to the one facade/acceptance host, gives adapter gestures ownership before navigation,
 * and routes refusals and interruptions without a mutation or a history entry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import type { StageFacade } from '$lib/authoring/stage/stage-facade';

const harness = vi.hoisted(() => ({
	document: null as unknown,
	facade: null as unknown,
	host: null as unknown,
	artwork: {
		assetId: '00000000-0000-4000-8000-000000000001',
		bytes: Uint8Array.from(
			Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
		),
		row: {
			id: '00000000-0000-4000-8000-000000000001',
			projectId: 'project-1',
			name: 'Gesture print',
			kind: 'texture',
			storageKind: 'r2',
			sourceKind: 'upload',
			sourceRef: null,
			mime: 'image/png',
			byteSize: 68,
			sha256: 'sha256-5e3d382db4dd83d59aa5742793ad6b7903409e865c83bcbc54835049f043bc15',
			importState: 'ready',
			createdAt: '2026-11-11T00:00:00.000Z',
			updatedAt: '2026-11-11T00:00:00.000Z'
		}
	}
}));
vi.mock('$lib/render/artwork/artwork-decode', () => ({ verifyArtworkDecode: async () => {} }));
vi.mock('$lib/authoring/stage/stage-facade', async (original) => {
	const actual = await original<typeof import('$lib/authoring/stage/stage-facade')>();
	return {
		...actual,
		createStageFacade: (...args: Parameters<typeof actual.createStageFacade>) => {
			const facade = actual.createStageFacade(...args);
			vi.spyOn(facade, 'acquireInspection');
			harness.facade = facade;
			return facade;
		}
	};
});
vi.mock('$lib/authoring/stage/host-acceptance', async (original) => {
	const actual = await original<typeof import('$lib/authoring/stage/host-acceptance')>();
	return {
		...actual,
		createStageAcceptanceHost: (...args: Parameters<typeof actual.createStageAcceptanceHost>) => {
			const host = actual.createStageAcceptanceHost(...args);
			harness.host = host;
			return host;
		}
	};
});
vi.mock('$lib/authoring/stage/shell/EditorHead.svelte', async () => ({ default: (await import('../fixtures/HeadProbe.svelte')).default }));
vi.mock('$lib/authoring/stage/shell/StageCanvas.svelte', async () => ({ default: (await import('../fixtures/StageCanvasProbe.svelte')).default }));
vi.mock('$lib/platform/project-persistence', async (original) => {
	const actual = await original<typeof import('$lib/platform/project-persistence')>();
	return {
		...actual,
		createProjectAuth: () => ({ getSession: async () => ({ authenticated: false }), signIn() {}, async signOut() {} }),
		createProjectApi: () => ({
			async loadProject() {
				return {
					document: harness.document,
					savedBaseToken: 'base',
					savedRevision: { projectId: 'project-1', revisionId: 'revision-1' },
					savedSourceContentId: 'content-1'
				};
			},
			async listAssets() {
				return [harness.artwork.row];
			},
			async loadAssetContent() {
				return { bytes: harness.artwork.bytes, mime: 'image/png' };
			}
		})
	};
});

import { mount, tick, unmount } from 'svelte';
import {
	captureUnitSave,
	createEmptyUnitSceneDocument,
	type CameraFreeSceneDocument
} from '@portfolio/project-model/units';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { primitiveEntity } from '../__fixtures__/f4-current-source-fixtures';
import { buildStarterEnclosureLayout } from '$lib/authoring/stage/starter-gallery';
import { wallUnfold } from '$lib/authoring/layout/wall-unfold-store.svelte';
import { pausedWallProposal } from '$lib/authoring/adapters/layout/paused-proposal';
import { sceneEntityReference } from '$lib/authoring/adapters/scene/placement';
import { inkSurface } from '$lib/authoring/adapters/layout/ink';
import { sliceReading } from '$lib/authoring/stage/slice/slice-reading.svelte';
import { resolvedSliceNow } from '$lib/authoring/stage/slice/slice-resolved';
import Page from '../../../../src/routes/project/[projectId]/spatial/+page.svelte';

const RECT = { left: 352, top: 73, width: 928, height: 720, right: 1280, bottom: 793, x: 352, y: 73, toJSON() {} };
const ARTWORK_ID = 'gesture-artwork';
const ARTWORK_ASSET = harness.artwork.assetId;
let component: ReturnType<typeof mount>;
let componentMounted = false;
let target: HTMLElement;
let frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
let wallId: string;
let captureDescriptor: PropertyDescriptor | undefined;

const facade = () => harness.facade as StageFacade;
const host = () => harness.host as StageAcceptanceHost;

const button = (text: string) => {
	const found = [...target.querySelectorAll('button')].find(
		(node) =>
			(node.getAttribute('aria-label') ?? node.textContent ?? '')
				.replace(/\s+/g, '')
				.toLowerCase() === text.replace(/\s+/g, '').toLowerCase()
	);
	if (found === undefined) throw new Error(`Missing button ${text}`);
	return found;
};
function indexRowOf(root: ParentNode, sourceId: string): HTMLButtonElement | null {
	const row = [...root.querySelectorAll<HTMLElement>('.item[data-source-id]')].find((item) => {
		const identity = item.getAttribute('data-source-id') ?? '';
		return identity === sourceId || identity.endsWith(`:${sourceId}`);
	});
	return row?.querySelector<HTMLButtonElement>('.item-row') ?? null;
}
const stage = () => target.querySelector<HTMLElement>('.stage')!;
async function fitAll() {
	stage().dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
	await tick();
}
async function frame() {
	await tick();
	const pending = [...frames.values()];
	frames.clear();
	for (const callback of pending) callback(performance.now());
	await tick();
}
async function settled() {
	await tick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	await frame();
}
function projected(point: readonly [number, number, number]): [number, number] {
	const result = facade().projectWorld(point, facade().evaluationId()!);
	if (result.kind !== 'projected') throw new Error(JSON.stringify(result));
	return [...result.css];
}
function pointer(type: string, point: readonly [number, number], shift = false, id = 1, pointerType = 'mouse') {
	const event = new MouseEvent(type, { bubbles: true, clientX: point[0], clientY: point[1], shiftKey: shift });
	Object.defineProperty(event, 'pointerId', { value: id });
	Object.defineProperty(event, 'pointerType', { value: pointerType });
	stage().dispatchEvent(event);
}
const history = () => target.querySelector<HTMLElement>('[data-testid="head"]')!.dataset;
function key(value: string) {
	window.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }));
}
/** A projected Wall that is not the selected one. */
function anotherWall(): { readonly id: string; readonly css: [number, number] } {
	const plan = facade().plan();
	if (plan.kind !== 'evaluated') throw new Error('no Plan');
	const fragment = plan.plan.fragments.find(
		(candidate) => candidate.ref.sourceKind === 'wall' && candidate.ref.sourceId !== wallId
	);
	if (fragment === undefined) throw new Error('no other Wall');
	const geometry = fragment.geometry;
	const points =
		geometry.kind === 'span' ? [geometry.start, geometry.end] : geometry.kind === 'polyline' ? geometry.polyline : geometry.polygon;
	const center = points.reduce(
		(sum, point) => [sum[0]! + point[0] / points.length, sum[1]! + point[1] / points.length],
		[0, 0]
	);
	return { id: fragment.ref.sourceId, css: projected([center[0]!, fragment.elevationMeters, center[1]!]) };
}
function revealWallSize(): void {
	if (facade().marks().some((candidate) => candidate.id === 'layout-wall-length')) return;
	const chip = facade().marks().find(
		(candidate) => candidate.id === 'layout-wall-size-chip' && candidate.role === 'disclose'
	);
	if (chip === undefined || !facade().activateDisclosure(chip.id)) throw new Error('the Wall size chip did not open');
}
async function startDrag(): Promise<[number, number]> {
	revealWallSize();
	const ray = facade().marks().find((mark) => mark.id === 'layout-wall-length');
	if (ray?.tip === null || ray?.tip === undefined) throw new Error('the Wall length ray is not projected');
	pointer('pointerdown', [ray.tip[0] + RECT.left, ray.tip[1] + RECT.top]);
	await frame();
	expect(facade().session.gesture()).not.toBeNull();
	const desired = projected([5.5, 0, -4]);
	pointer('pointermove', desired);
	await frame();
	expect(facade().session.liveProposal()).not.toBeNull();
	return desired;
}
function worldKey(label: string): HTMLButtonElement {
	const found = [...target.querySelectorAll<HTMLButtonElement>('[data-world-toolbar] .dock .key')].find((node) =>
		`${node.getAttribute('title') ?? ''} ${node.textContent ?? ''}`.includes(label)
	);
	if (found === undefined) throw new Error(`Missing World key ${label}`);
	return found;
}
function expectAzimuth(actual: number, expected: number): void {
	expect(Math.atan2(Math.sin(actual - expected), Math.cos(actual - expected))).toBeCloseTo(0, 6);
}
function artworkScene(): CameraFreeSceneDocument {
	return {
		...createEmptyUnitSceneDocument(),
		artworkLibrary: [{ assetId: ARTWORK_ASSET, name: 'Gesture print', pixelWidth: 1, pixelHeight: 1 }],
		entities: [
			{
				kind: 'artwork',
				id: ARTWORK_ID,
				name: 'Gesture print',
				position: [0, 1.6, 0],
				rotation: [0, 0, 0],
				source: { kind: 'image', assetId: ARTWORK_ASSET, pixelWidth: 1, pixelHeight: 1 },
				widthMeters: 1.4
			}
		]
	};
}
async function mountRoute(layout = buildStarterEnclosureLayout(), scene?: CameraFreeSceneDocument): Promise<void> {
	wallId = layout.walls[0]!.id;
	harness.document = await createUnitProject({
		id: 'project-1',
		name: 'Mounted gestures',
		layout,
		...(scene === undefined ? {} : { scene })
	});
	target = document.createElement('div');
	document.body.append(target);
	component = mount(Page, { target });
	componentMounted = true;
	await vi.waitFor(() => expect(target.querySelector('[data-testid="stage-canvas"]')).not.toBeNull());
	await frame();
	button('Plan').click();
	await frame();
	await fitAll();
	await frame();
}
async function remountRouteWithScene(scene: CameraFreeSceneDocument): Promise<void> {
	unmount(component);
	target.remove();
	await mountRoute(buildStarterEnclosureLayout(), scene);
	await frame();
}
async function selectFirstWall(): Promise<void> {
	const center = projected([3.5, 0, -4]);
	pointer('pointerdown', center);
	pointer('pointerup', center);
	pointer('click', center);
	await frame();
	expect(facade().selection()?.sourceId).toBe(wallId);
}
async function settle3d(): Promise<void> {
	const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
	button('3D').click();
	clock.mockReturnValue(2_000);
	for (let index = 0; index < 4; index += 1) await frame();
	expect(facade().evaluation()?.settledReading).toBe('3d');
}
function pointerOn(node: EventTarget, type: string, point: readonly [number, number], id = 1): void {
	const event = new MouseEvent(type, { bubbles: true, clientX: point[0], clientY: point[1] });
	Object.defineProperty(event, 'pointerId', { value: id });
	Object.defineProperty(event, 'pointerType', { value: 'mouse' });
	node.dispatchEvent(event);
}
function gripPoint(grip: HTMLElement): [number, number] {
	return [Number.parseFloat(grip.style.left) + RECT.left, Number.parseFloat(grip.style.top) + RECT.top];
}
beforeEach(async () => {
	try {
		globalThis.localStorage?.clear();
	} catch {
		// A runtime without web storage cannot have persisted a preference.
	}
	frames = new Map();
	frameId = 0;
	vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
		frames.set(++frameId, cb);
		return frameId;
	});
	vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
	vi.stubGlobal('matchMedia', (query: string) => ({
		matches: query.includes('prefers-reduced-motion'),
		addEventListener() {},
		removeEventListener() {}
	}));
	vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(RECT);
	vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(RECT.width);
	vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(RECT.height);
	captureDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'setPointerCapture');
	Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, value: () => {} });
	await mountRoute();
	await selectFirstWall();
	target.querySelector<HTMLButtonElement>('.facets button[aria-label="Walls"]')?.click();
	await tick();
	await settled();
});

afterEach(() => {
	wallUnfold.exit();
	if (componentMounted) unmount(component);
	componentMounted = false;
	target.remove();
	if (captureDescriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
	else Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', captureDescriptor);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('Stage press ownership', () => {
	it('pans from an unselected Wall or the empty Stage without selecting or writing history, and keeps a click a click', async () => {
		const body = projected([3.5, 0, -4]);
		const historyBefore = history();
		pointer('pointerdown', body);
		pointer('pointerup', body);
		pointer('click', body);
		await frame();
		expect(facade().selection()?.sourceId).toBe(wallId);
		expect(history()).toEqual(historyBefore);
		expect(facade().candidatePreviews()).toHaveLength(0);

		const other = anotherWall();
		const beforeTarget = [...facade().camera.state().pose.target];
		const beforeSelection = facade().selection()?.sourceId;
		pointer('pointerdown', other.css);
		pointer('pointermove', [other.css[0] + 60, other.css[1] + 40]);
		await frame();
		pointer('pointerup', [other.css[0] + 60, other.css[1] + 40]);
		pointer('click', [other.css[0] + 60, other.css[1] + 40]);
		await frame();
		expect(facade().camera.state().pose.target).not.toEqual(beforeTarget);
		expect(facade().selection()?.sourceId).toBe(beforeSelection);
		expect(history()).toEqual(historyBefore);

		const start: [number, number] = [RECT.left + 40, RECT.bottom - 40];
		const beforeEmptyTarget = [...facade().camera.state().pose.target];
		pointer('pointerdown', start);
		pointer('pointermove', [start[0] + 50, start[1] - 20]);
		await frame();
		pointer('pointerup', [start[0] + 50, start[1] - 20]);
		pointer('click', [start[0] + 50, start[1] - 20]);
		await frame();
		expect(facade().camera.state().pose.target).not.toEqual(beforeEmptyTarget);
		expect(facade().selection()?.sourceId).toBe(beforeSelection);
		expect(history()).toEqual(historyBefore);
	});

	it('offers adapter presses before navigation, releases a failed pointer capture, and commits one Wall length edit', async () => {
		const point: [number, number] = [RECT.left + 25, RECT.top + 25];
		vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockImplementationOnce(() => {
			throw new DOMException('Pointer ended', 'NotFoundError');
		});
		expect(() => pointer('pointerdown', point)).not.toThrow();
		expect(facade().session.gesture()).toBeNull();
		pointer('pointerdown', point);
		expect(facade().session.gesture()?.navigation).toBe(true);
		pointer('pointerup', point);

		const adapter = vi.spyOn(facade(), 'pointerIntent');
		const gesture = vi.spyOn(facade(), 'acquireGesture');
		adapter.mockClear();
		gesture.mockClear();
		pointer('pointerdown', point);
		const adapterDown = adapter.mock.calls.findIndex(([request]) => request.phase === 'down');
		const navigation = gesture.mock.calls.findIndex(([request]) => request.owner === 'stage-pointer');
		expect(adapterDown).toBeGreaterThanOrEqual(0);
		expect(navigation).toBeGreaterThanOrEqual(0);
		expect(adapter.mock.invocationCallOrder[adapterDown]!).toBeLessThan(gesture.mock.invocationCallOrder[navigation]!);
		expect(facade().session.gesture()?.navigation).toBe(true);
		pointer('pointerup', point);
		adapter.mockRestore();
		gesture.mockRestore();

		const baseline = facade().snapshot().canonicalJson;
		const beforeSave = await captureUnitSave({
			snapshot: host().coordinator().acceptedSnapshot(),
			operationId: 'before',
			precondition: { kind: 'create-only' }
		});
		const dragAdapter = vi.spyOn(facade(), 'pointerIntent');
		const dragGesture = vi.spyOn(facade(), 'acquireGesture');
		const end = await startDrag();
		expect(dragAdapter).toHaveBeenCalledWith(expect.objectContaining({ phase: 'down' }));
		expect(dragGesture.mock.calls.some(([request]) => request.owner === 'stage-pointer')).toBe(false);
		expect(facade().session.gesture()?.owner).not.toBe('stage-pointer');
		const reason = facade().session.liveProposal()?.reason;
		expect(reason).toBeTruthy();
		expect(history().undoReason).toBe(reason);
		const duringSave = await captureUnitSave({
			snapshot: host().coordinator().acceptedSnapshot(),
			operationId: 'during',
			precondition: { kind: 'create-only' }
		});
		expect(beforeSave.kind).toBe('captured');
		expect(duringSave.kind).toBe('captured');
		if (beforeSave.kind === 'captured' && duringSave.kind === 'captured') {
			expect(duringSave.capture.canonicalJson).toBe(beforeSave.capture.canonicalJson);
		}

		pointer('pointerup', end, true);
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(baseline));
		await frame();
		expect(history().canUndo).toBe('true');
		expect(history().canRedo).toBe('false');
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(facade().snapshot().canonicalJson).toBe(baseline);
	});

	it('pauses a Wall drag on a reading flip, resumes the exact request once, and ignores the stale release', async () => {
		const baseline = facade().snapshot().canonicalJson;
		const point = await startDrag();
		key('3');
		await frame();
		pointer('pointerup', point, true);
		await frame();
		expect(facade().snapshot().canonicalJson).toBe(baseline);
		expect(history().canUndo).toBe('false');
		const paused = pausedWallProposal(facade().snapshot().domain.unitRevisions.layout, wallId);
		expect(paused).not.toBeNull();
		if (paused === null) return;
		expect(paused.request.kind).toBe('length');
		expect(button('Resume')).toBeDefined();
		expect(button('Discard')).toBeDefined();
		const request = paused.request;
		const accept = vi.spyOn(host(), 'accept');
		button('Resume').click();
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(baseline));
		await frame();
		expect(history().canUndo).toBe('true');
		expect(accept).toHaveBeenCalledTimes(1);
		expect(accept.mock.calls[0]![0]).toMatchObject({
			payload: { length: request.kind === 'length' ? request.length : Number.NaN, fixed: 'start' }
		});
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(facade().snapshot().canonicalJson).toBe(baseline);
	});

	it('discards a reading-interrupted Wall proposal without history or a stale release commit', async () => {
		const baseline = facade().snapshot().canonicalJson;
		const point = await startDrag();
		button('3D').click();
		await frame();
		button('Discard').click();
		await frame();
		pointer('pointerup', point, true);
		await frame();
		expect(facade().snapshot().canonicalJson).toBe(baseline);
		expect(history().canUndo).toBe('false');
		expect(pausedWallProposal(facade().snapshot().domain.unitRevisions.layout, wallId)).toBeNull();
	});

	it('cancels a Wall drag on Escape or window blur without mutation or history, then accepts a new drag', async () => {
		const baseline = facade().snapshot().canonicalJson;
		for (const interruption of ['Escape', 'blur'] as const) {
			const point = await startDrag();
			if (interruption === 'Escape') key('Escape');
			else window.dispatchEvent(new Event('blur'));
			pointer('pointerup', point, true);
			await frame();
			expect(facade().snapshot().canonicalJson).toBe(baseline);
			expect(history().canUndo).toBe('false');
			expect(pausedWallProposal(facade().snapshot().domain.unitRevisions.layout, wallId)).toBeNull();
			expect(facade().session.gesture()).toBeNull();
		}
		const point = await startDrag();
		pointer('pointerup', point, true);
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(baseline));
	});

	it('cancels a Scene object drag on Escape or pointercancel without mutation or history', async () => {
		unmount(component);
		target.remove();
		const entity = primitiveEntity(0);
		harness.document = await createUnitProject({
			id: 'project-1',
			name: 'Scene gesture',
			layout: buildStarterEnclosureLayout(),
			scene: { ...createEmptyUnitSceneDocument(), entities: [entity] }
		});
		target = document.createElement('div');
		document.body.append(target);
		component = mount(Page, { target });
		componentMounted = true;
		await vi.waitFor(() => expect(target.querySelector('[data-testid="stage-canvas"]')).not.toBeNull());
		await frame();
		const reference = sceneEntityReference(entity.id, facade().snapshot().domain.unitRevisions.scene);
		expect(facade().setSelection({ ordered: [{ reference }], primary: reference }).kind).toBe('selected');
		await frame();
		const move = facade().marks().find((mark) => mark.id === 'scene-object-move');
		if (move === undefined) throw new Error('the admitted Move mark is missing');
		const selected = facade().selectionState();
		const baseline = facade().snapshot().canonicalJson;
		const point: [number, number] = [RECT.left + move.anchor[0], RECT.top + move.anchor[1]];
		for (const ending of ['Escape', 'pointercancel'] as const) {
			pointer('pointerdown', point);
			expect(facade().session.gesture()).not.toBeNull();
			pointer('pointermove', [point[0] + 30, point[1]], true);
			if (ending === 'Escape') key('Escape');
			else pointer('pointercancel', point);
			await frame();
			expect(facade().session.gesture()).toBeNull();
			expect(facade().session.liveProposal()).toBeNull();
			expect(facade().snapshot().canonicalJson).toBe(baseline);
			expect(facade().selectionState()).toEqual(selected);
			expect(host().history().depth).toBe(1);
		}
	});
});

describe('Stage tools and view state', () => {
	function dockKey(id: string): HTMLButtonElement {
		if (id === 'layout-ink') return worldKey('Build');
		const found = target.querySelector<HTMLButtonElement>(`[data-dock-tool="${id}"]`);
		if (found === null) throw new Error(`Missing dock key ${id}`);
		return found;
	}
	async function drawPoint(point: readonly [number, number, number]): Promise<void> {
		const css = projected(point);
		pointer('pointerdown', css);
		pointer('pointerup', css);
		pointer('click', css);
		await frame();
	}

	it('arms Ink from the dock, taps points without reselecting, and finishes with Enter as one undoable edit', async () => {
		const beforeSelection = facade().selection()?.sourceId;
		const pose = facade().camera.state().pose;
		dockKey('layout-ink').click();
		await settled();
		expect(facade().session.task()?.kind).toBe('layout-ink');
		expect(target.querySelector('[data-ink-plate]')).not.toBeNull();
		await drawPoint([2, 0, -1]);
		await drawPoint([5, 0, -1]);
		expect(facade().selection()?.sourceId).toBe(beforeSelection);
		expect(facade().camera.state().pose).toEqual(pose);
		expect(inkSurface()?.snapshot().points).toHaveLength(2);
		const canonical = facade().snapshot().canonicalJson;
		key('Enter');
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(canonical));
		await frame();
		await settled();
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(facade().session.task()?.kind).toBe('layout-ink');
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(facade().snapshot().canonicalJson).toBe(canonical);
	});

	it('cancels a live Ink chain before folding the palette and disarming on the following presses', async () => {
		dockKey('layout-ink').click();
		await settled();
		target.querySelector<HTMLButtonElement>('[data-ink-plate] .act.more')!.click();
		await settled();
		const canonical = facade().snapshot().canonicalJson;
		await drawPoint([2, 0, -1]);
		expect(inkSurface()?.snapshot().points).toHaveLength(1);
		key('Escape');
		await frame();
		expect(inkSurface()?.snapshot().points).toHaveLength(0);
		expect(facade().session.task()?.kind).toBe('layout-ink');
		expect(history().canUndo).toBe('false');
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		key('Escape');
		await frame();
		expect(facade().session.task()?.kind).toBe('layout-ink');
		expect(target.querySelector('[data-layout-ink-palette]')).toBeNull();
		key('Escape');
		await frame();
		expect(facade().session.task()).toBeNull();
	});

	it('measures without writing and clears then disarms on Escape', async () => {
		const canonical = facade().snapshot().canonicalJson;
		key('m');
		await settled();
		await drawPoint([0, 0, 0]);
		await drawPoint([7, 0, 0]);
		expect(target.querySelector('[data-measure]')).not.toBeNull();
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		expect(host().history()).toMatchObject({ depth: 1, position: 0 });
		expect(facade().session.liveProposal()).toBeNull();
		key('Escape');
		await frame();
		expect(target.querySelector('[data-measure]')).toBeNull();
		expect(facade().session.task()?.kind).toBe('host-measure');
		key('Escape');
		await frame();
		expect(facade().session.task()).toBeNull();
	});

	it('erases a Wall only after its disclosure, refuses a Room floor, and restores by Undo', async () => {
		const other = anotherWall();
		key('e');
		await settled();
		pointer('pointermove', [other.css[0] + 1, other.css[1]]);
		await frame();
		const canvas = () => target.querySelector<HTMLElement>('[data-testid="stage-canvas"]')!;
		expect(canvas().dataset.hoverTone).toBe('erase');
		const canonical = facade().snapshot().canonicalJson;
		const selection = facade().selectionState();
		pointer('pointerdown', other.css);
		pointer('pointerup', other.css);
		pointer('click', other.css);
		await settled();
		expect(target.querySelector('[data-erase-notice="disclose"]')).not.toBeNull();
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		expect(facade().selectionState()).toEqual(selection);
		pointer('pointerdown', other.css);
		pointer('pointerup', other.css);
		pointer('click', other.css);
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(canonical));
		await settled();
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(facade().session.task()?.kind).toBe('host-erase');
		key('Escape');
		await settled();
		key('Escape');
		await settled();
		expect(facade().session.task()).toBeNull();
		expect(canvas().dataset.hoverTone).toBe('hover');
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(facade().snapshot().canonicalJson).toBe(canonical);

		key('e');
		await settled();
		const floor = projected([2, 0, -2]);
		pointer('pointerdown', floor);
		pointer('pointerup', floor);
		pointer('click', floor);
		await settled();
		expect(target.querySelector('[data-erase-notice="refused"]')).not.toBeNull();
		expect(facade().snapshot().canonicalJson).toBe(canonical);
	});

	it('discloses Wall deletion before a second press, and Escape spends the offer without mutation', async () => {
		const canonical = facade().snapshot().canonicalJson;
		key('Delete');
		await frame();
		expect(target.querySelectorAll('.stage-note').length).toBeGreaterThan(0);
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		key('Escape');
		await frame();
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		key('Delete');
		await frame();
		key('Delete');
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(canonical));
		await frame();
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(facade().snapshot().canonicalJson).toBe(canonical);
	});

	it('toggles Grid and Snap as view state without history or changed Save bytes, and restores a held Snap on blur', async () => {
		const gridKey = () => target.querySelector<HTMLButtonElement>('[data-drafting-grid]')!;
		const snapKey = () => target.querySelector<HTMLButtonElement>('[data-drafting-snap]')!;
		const before = facade().snapshot().canonicalJson;
		const historyBefore = host().history();
		const saveBefore = await captureUnitSave({
			snapshot: host().coordinator().acceptedSnapshot(),
			operationId: 'drafting-before',
			precondition: { kind: 'create-only' }
		});
		expect(gridKey().getAttribute('aria-pressed')).toBe('true');
		gridKey().click();
		await frame();
		expect(gridKey().getAttribute('aria-pressed')).toBe('false');
		expect(snapKey().getAttribute('aria-pressed')).toBe('true');
		snapKey().click();
		await frame();
		expect(snapKey().getAttribute('aria-pressed')).toBe('false');
		expect(facade().snapshot().canonicalJson).toBe(before);
		expect(host().history()).toEqual(historyBefore);
		const saveAfter = await captureUnitSave({
			snapshot: host().coordinator().acceptedSnapshot(),
			operationId: 'drafting-after',
			precondition: { kind: 'create-only' }
		});
		expect(saveBefore.kind).toBe('captured');
		expect(saveAfter.kind).toBe('captured');
		if (saveBefore.kind === 'captured' && saveAfter.kind === 'captured') {
			expect(saveAfter.capture.canonicalJson).toBe(saveBefore.capture.canonicalJson);
		}
		snapKey().click();
		await frame();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true }));
		await frame();
		expect(facade().session.drafting().snapSuspended).toBe(true);
		window.dispatchEvent(new Event('blur'));
		await frame();
		expect(facade().session.drafting().snapSuspended).toBe(false);
	});

	it('steps the Height Sheet as view state and hides it in Experience without losing the working height', async () => {
		const sheetNode = () => target.querySelector<HTMLElement>('[data-stage-height-sheet]');
		const sliderNode = () => sheetNode()?.querySelector<HTMLElement>('[role="slider"]') ?? null;
		const height = () => facade().session.heightSheet().height();
		const canvas = () => target.querySelector<HTMLElement>('[data-testid="stage-canvas"]');
		const before = facade().snapshot().canonicalJson;
		const historyBefore = host().history();
		expect(sliderNode()?.getAttribute('aria-valuenow')).toBe('0');
		sliderNode()!.focus();
		sliderNode()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		await frame();
		expect(height()).toBeCloseTo(0.05, 6);
		facade().session.heightSheet().addPin(0.4);
		await frame();
		sheetNode()!.querySelector<HTMLButtonElement>('button[aria-label^="Jump to pin at 0.40"]')!.click();
		await frame();
		expect(height()).toBeCloseTo(0.4, 6);
		expect(facade().snapshot().canonicalJson).toBe(before);
		expect(host().history()).toEqual(historyBefore);
		expect(canvas()?.dataset.heightMeters).toBe('0.4');

		target.querySelector<HTMLButtonElement>('[data-testid="lens-experience"]')!.click();
		await frame();
		expect(sheetNode()).toBeNull();
		expect(canvas()?.dataset.heightMeters ?? 'none').toBe('none');
		expect(height()).toBeCloseTo(0.4, 6);

		target.querySelector<HTMLButtonElement>('[data-testid="lens-world"]')!.click();
		await frame();
		expect(sheetNode()).not.toBeNull();
		expect(Number(sliderNode()!.getAttribute('aria-valuenow'))).toBeCloseTo(0.4, 6);
	});

	it('arms a drawn Slice cut from Build, faces it, and restores the entry standpoint on Put back', async () => {
		worldKey('Build').click();
		await settled();
		const sliceTool = [...target.querySelectorAll<HTMLButtonElement>('[data-world-toolbar] .tier .sub')].find(
			(node) => node.textContent?.trim() === 'Slice'
		);
		if (sliceTool === undefined) throw new Error('the Build family offers no Slice tool');
		sliceTool.click();
		await settled();
		expect(target.querySelector('[data-slice-plate]')).not.toBeNull();
		button('Drawn cut').click();
		await settled();
		const entry = facade().camera.state();
		const start = projected([0, 0, -4]);
		const end = projected([4, 0, -4]);
		pointer('pointerdown', start);
		await frame();
		pointer('pointermove', end);
		await frame();
		pointer('pointerup', end);
		await settled();
		const reading = sliceReading.reading;
		if (reading?.kind !== 'drawn') throw new Error('the drawn gesture did not commit');
		expect(reading.start[0]).toBeCloseTo(0, 6);
		expect(reading.start[1]).toBeCloseTo(-4, 6);
		expect(reading.end[0]).toBeCloseTo(4, 6);
		expect(reading.end[1]).toBeCloseTo(-4, 6);
		expect(reading.depthMeters).toBeGreaterThanOrEqual(0.1);

		const face = target.querySelector<HTMLButtonElement>('[data-slice-face]');
		if (face === null) throw new Error('the Slice plate offers no Face control');
		face.click();
		await settled();
		const facedCut = resolvedSliceNow();
		if (facedCut?.kind !== 'drawn') throw new Error('the cut is not resolved');
		const faced = facade().camera.state();
		expect(faced.reading).toBe('3d');
		expectAzimuth(faced.pose.azimuthRadians, Math.atan2(facedCut.hiddenNormal[0], facedCut.hiddenNormal[2]));
		expect(faced.pose.elevationRadians).toBeCloseTo(0, 6);

		target.querySelector<HTMLButtonElement>('[data-slice-put-back]')!.click();
		await settled();
		expect(facade().camera.state()).toEqual(entry);
		expect(sliceReading.reading).toBeNull();
	});

	it('commits an Artwork resize once and cancels the next on Escape without history', async () => {
		await remountRouteWithScene(artworkScene());
		await settle3d();
		const row = indexRowOf(target, ARTWORK_ID);
		if (row === null) throw new Error('the Artwork has no Index row');
		row.click();
		await frame();
		await vi.waitFor(() => expect(target.querySelector('[aria-label="Resize Artwork"]')).not.toBeNull());
		const grip = target.querySelector<HTMLButtonElement>('[aria-label="Resize Artwork"]')!;
		const start = gripPoint(grip);
		const baseline = facade().snapshot().canonicalJson;

		pointerOn(grip, 'pointerdown', start, 21);
		expect(facade().session.gesture()?.owner).toBe('artwork-resize');
		pointer('pointermove', [start[0] + 90, start[1] + 60], false, 21);
		await frame();
		pointer('pointerup', [start[0] + 90, start[1] + 60], false, 21);
		await vi.waitFor(() => expect(facade().snapshot().canonicalJson).not.toBe(baseline));
		await settled();
		expect(host().history()).toMatchObject({ depth: 2, position: 1 });
		expect(facade().selectionState().primary?.subject.id).toBe(ARTWORK_ID);
		expect(facade().session.gesture()).toBeNull();

		const accepted = facade().snapshot().canonicalJson;
		const historyBefore = host().history();
		const nextGrip = target.querySelector<HTMLButtonElement>('[aria-label="Resize Artwork"]');
		if (nextGrip === null) throw new Error('the Artwork resize grip disappeared');
		const nextStart = gripPoint(nextGrip);
		pointerOn(nextGrip, 'pointerdown', nextStart, 22);
		pointer('pointermove', [nextStart[0] + 90, nextStart[1] + 60], false, 22);
		await frame();
		key('Escape');
		await frame();
		pointer('pointerup', [nextStart[0] + 90, nextStart[1] + 60], false, 22);
		await frame();
		expect(facade().snapshot().canonicalJson).toBe(accepted);
		expect(host().history()).toEqual(historyBefore);
		expect(facade().selectionState().primary?.subject.id).toBe(ARTWORK_ID);
		expect(facade().session.gesture()).toBeNull();
	});
});
