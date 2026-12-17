// @vitest-environment jsdom
/**
 * Spatial route — mounted Experience-lens integration.
 *
 * The controller, homes components and projection suites own the Experience commands and
 * rendering. This suite keeps only the caller-level route wiring: lens entry on the real
 * route, the one shared Card subject, Capture/Present this and Guide structure through
 * the acceptance host, Stage View placement, and lens-local gesture posture.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import type { StageFacade } from '$lib/authoring/stage/stage-facade';

const harness = vi.hoisted(() => ({
	document: null as unknown,
	facade: null as unknown,
	host: null as unknown
}));
vi.mock('$lib/authoring/stage/stage-facade', async (original) => {
	const actual = await original<typeof import('$lib/authoring/stage/stage-facade')>();
	return {
		...actual,
		createStageFacade: (...args: Parameters<typeof actual.createStageFacade>) => {
			const facade = actual.createStageFacade(...args);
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
// The Stage canvas is doubled, so no Scene meshes register with the real pick source.
// Present this needs drawn bounds for the seeded entity; picking stays production code.
vi.mock('$lib/authoring/scene/scene-pick-source', async (original) => {
	const actual = await original<typeof import('$lib/authoring/scene/scene-pick-source')>();
	return {
		...actual,
		createScenePickSource: () => {
			const source = actual.createScenePickSource();
			return {
				...source,
				bounds: (id: string, scene: Parameters<typeof source.bounds>[1]) =>
					source.bounds(id, scene) ??
					(scene.entities.some((entity) => entity.id === id)
						? {
								min: [-0.5, 0, -0.5] as [number, number, number],
								max: [0.5, 1, 0.5] as [number, number, number]
							}
						: null)
			};
		}
	};
});
vi.mock('$lib/authoring/stage/shell/EditorHead.svelte', async () => ({ default: (await import('../fixtures/HeadProbe.svelte')).default }));
vi.mock('$lib/authoring/stage/shell/StageCanvas.svelte', async () => ({ default: (await import('../fixtures/StageCanvasProbe.svelte')).default }));
vi.mock('$lib/visitor/VisitorPreviewSurface.svelte', async () => ({ default: (await import('../fixtures/StageCanvasProbe.svelte')).default }));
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
			}
		})
	};
});

import { mount, tick, unmount } from 'svelte';
import { CAMERA_UNIT_FORMAT_VERSION, createEmptyUnitSceneDocument } from '@portfolio/project-model/units';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { primitiveEntity } from '../__fixtures__/f4-current-source-fixtures';
import { buildStarterEnclosureLayout } from '$lib/authoring/stage/starter-gallery';
import { stageCamera, stageExperience } from '$lib/authoring/stage/unit-stage-source';
import { experienceFocus } from '$lib/authoring/experience/focus.svelte';
import { CONNECTIONS, EXPERIENCE, VIEWS } from '../../experience/fixtures';
import Page from '../../../../src/routes/project/[projectId]/spatial/+page.svelte';

const RECT = { left: 352, top: 73, width: 928, height: 720, right: 1280, bottom: 793, x: 352, y: 73, toJSON() {} };
let component: ReturnType<typeof mount>;
let target: HTMLElement;
let frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
let captureDescriptor: PropertyDescriptor | undefined;
const facade = () => harness.facade as StageFacade;
const host = () => harness.host as StageAcceptanceHost;

async function frame(): Promise<void> {
	await tick();
	const pending = [...frames.values()];
	frames.clear();
	for (const callback of pending) callback(performance.now());
	await tick();
}
async function pumpFramesUntil(predicate: () => boolean, max = 120): Promise<void> {
	for (let pumped = 0; pumped < max && !predicate(); pumped += 1) {
		await frame();
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	if (!predicate()) throw new Error('the mounted route did not reach the expected state');
}
function control(text: string): HTMLButtonElement {
	const wanted = text.replace(/\s+/g, '').toLowerCase();
	const found = [...target.querySelectorAll<HTMLButtonElement>('button')].find(
		(button) =>
			(button.getAttribute('aria-label') ?? button.textContent ?? '').replace(/\s+/g, '').toLowerCase() === wanted
	);
	if (found === undefined) throw new Error(`Missing button ${text}`);
	return found;
}
function dockKey(tool: string): HTMLButtonElement {
	return target.querySelector<HTMLButtonElement>(`[data-experience-dock] [data-dock-tool="${tool}"]`)!;
}
const dockGuide = () => dockKey('guide');
function guidePanel(): Element | null {
	return target.querySelector('[data-experience-guide]');
}
function card(): HTMLElement | null {
	return target.querySelector<HTMLElement>('aside.card');
}
function experienceName(): string | null {
	return target.querySelector('[data-experience-row] [aria-current="location"] .exp-name')?.textContent ?? null;
}
function presentationRow(presentationId: string): HTMLButtonElement | null {
	return target.querySelector<HTMLButtonElement>(`[data-presentation-id="${presentationId}"] .presentation-row`);
}
function presentationRows(): NodeListOf<Element> {
	return target.querySelectorAll('[data-presentation-id]');
}
function guideRow(guideId: string): HTMLButtonElement | null {
	return target.querySelector<HTMLButtonElement>(`[data-guide-id="${guideId}"] .guide-row`);
}
async function mountRoute(source?: unknown): Promise<void> {
	harness.document =
		source ?? (await createUnitProject({ id: 'project-1', name: 'Experience homes', layout: buildStarterEnclosureLayout() }));
	target = document.createElement('div');
	document.body.append(target);
	component = mount(Page, { target });
	await vi.waitFor(() => expect(target.querySelector('[data-testid="stage-canvas"]')).not.toBeNull());
	await frame();
	control('Plan').click();
	await frame();
}
async function remountRouteWith(source: unknown): Promise<void> {
	unmount(component);
	target.remove();
	await mountRoute(source);
}
async function seededExperienceProject(experience = EXPERIENCE): Promise<unknown> {
	return createUnitProject({
		id: 'project-1',
		name: 'Experience homes',
		layout: buildStarterEnclosureLayout(),
		scene: { ...createEmptyUnitSceneDocument(), entities: [primitiveEntity(0)] },
		camera: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: VIEWS, connections: CONNECTIONS },
		experience
	});
}
async function enterExperience(): Promise<void> {
	target.querySelector<HTMLButtonElement>('[data-testid="lens-experience"]')!.click();
	await frame();
	await vi.waitFor(() => expect(target.querySelector('#index-presentations')).not.toBeNull());
}
async function createExperience(): Promise<void> {
	control('New Experience').click();
	await frame();
	const input = target.querySelector<HTMLInputElement>('input[aria-label="New Experience name"]')!;
	input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	await vi.waitFor(() => expect(experienceName()).toBe('Experience 1'));
	await frame();
}
async function settleReading(reading: '3d' | 'plan'): Promise<void> {
	let now = performance.now();
	const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
	try {
		for (let pumped = 0; pumped < 160; pumped += 1) {
			const state = facade().camera.state();
			if (state.reading === reading && state.transition === null) return;
			now += 20;
			await frame();
		}
	} finally {
		clock.mockRestore();
	}
	throw new Error(`The Stage reading did not settle to ${reading}.`);
}
async function setThreeD(): Promise<void> {
	control('3D').click();
	await frame();
	await settleReading('3d');
}
async function pressCapture(): Promise<void> {
	dockKey('capture').click();
	await frame();
}
async function selectWallOnStage(): Promise<void> {
	const stage = target.querySelector<HTMLElement>('.stage')!;
	stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
	await frame();
	const stageFacade = facade();
	const evaluationId = stageFacade.evaluationId();
	if (evaluationId === null) throw new Error('the Stage has no evaluation');
	const projected = stageFacade.projectWorld([3.5, 0, -4], evaluationId);
	if (projected.kind !== 'projected') throw new Error('the starter Wall is not projected');
	for (const type of ['pointerdown', 'pointerup', 'click']) {
		const event = new MouseEvent(type, { bubbles: true, clientX: projected.css[0], clientY: projected.css[1] });
		Object.defineProperty(event, 'pointerId', { value: 1 });
		Object.defineProperty(event, 'pointerType', { value: 'mouse' });
		stage.dispatchEvent(event);
	}
	await frame();
	expect(facade().selectionState().primary?.subject.kind).toBe('wall');
}
async function selectSceneEntityOnStage(): Promise<void> {
	const stage = facade();
	const subject = stage.subjects().find((item) => item.reference.domain === 'scene' && item.reference.subject.kind === 'entity');
	if (subject === undefined) throw new Error('the seeded Scene has no entity subject');
	stage.setSelection({ ordered: [{ reference: subject.reference }], primary: subject.reference });
	await frame();
}

beforeEach(async () => {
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
});

afterEach(() => {
	unmount(component);
	target.remove();
	if (captureDescriptor === undefined) Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
	else Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', captureDescriptor);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('Experience lens on the mounted route', () => {
	it('mounts the shared homes with the Guide closed and opens the Guide from the Index without losing the Experience Card', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		expect(target.querySelector('[data-experience-dock]')).not.toBeNull();
		expect(target.querySelector('[data-stage-dock]')).toBeNull();
		expect(guidePanel()).toBeNull();
		guideRow('guide-1')!.click();
		await frame();
		expect(guidePanel()).not.toBeNull();
		expect(dockGuide().getAttribute('aria-pressed')).toBe('true');
		expect(experienceFocus.subject).toEqual({ kind: 'experience' });
		expect(experienceFocus.read()).toMatchObject({ guideId: 'guide-1' });
	});

	it('keeps one Card subject: an Index Presentation clears a Stage selection, and a Stage Scene pick replaces it', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		await selectWallOnStage();
		expect(facade().selectionState().primary?.subject.kind).toBe('wall');

		presentationRow('presentation-1')!.click();
		await frame();
		expect(experienceFocus.read().presentationId).toBe('presentation-1');
		expect(facade().selectionState().primary ?? null).toBeNull();

		await setThreeD();
		await selectSceneEntityOnStage();
		expect(experienceFocus.subject).toBeNull();
		expect(experienceFocus.read().presentationId).toBeNull();
		expect(facade().selectionState().primary?.subject.kind).toBe('entity');
		expect(control('Present this')).toBeDefined();
	});

	it('keeps an Experience subject through a revision-only rename', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		presentationRow('presentation-1')!.click();
		await frame();
		const before = experienceFocus.subject;
		expect(before).toMatchObject({ kind: 'presentation', presentationId: 'presentation-1' });

		card()!.querySelector<HTMLButtonElement>('h2.name button')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		await frame();
		const input = card()!.querySelector<HTMLInputElement>('input.rename-input')!;
		input.value = 'Piano first';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		await vi.waitFor(() =>
			expect(
				stageExperience(facade().snapshot())
					.experiences[0]!.presentations.find((presentation) => presentation.id === 'presentation-1')!.label
			).toBe('Piano first')
		);
		expect(experienceFocus.subject).toEqual(before);
	});

	it('places a View on the Stage once and restores it through Undo and Redo', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		await setThreeD();
		const stageFacade = facade();
		const before = stageCamera(stageFacade.snapshot()).views.map((view) => view.id);
		dockKey('place-view').click();
		await frame();
		const id = stageFacade.evaluationId();
		if (id === null) throw new Error('the Stage has no evaluation');
		const start = stageFacade.projectWorld([1, 0, 1], id);
		if (start.kind !== 'projected') throw new Error('the Floor point is not projected');
		const surface = target.querySelector<HTMLElement>('.stage')!;
		for (const type of ['pointerdown', 'pointerup']) {
			const event = new MouseEvent(type, { bubbles: true, clientX: start.css[0], clientY: start.css[1] });
			Object.defineProperty(event, 'pointerId', { value: 1 });
			Object.defineProperty(event, 'pointerType', { value: 'mouse' });
			surface.dispatchEvent(event);
		}
		await pumpFramesUntil(() => stageCamera(stageFacade.snapshot()).views.length > before.length);
		await vi.waitFor(() => expect(stageCamera(stageFacade.snapshot()).views).toHaveLength(before.length + 1));
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		expect(stageCamera(stageFacade.snapshot()).views.map((view) => view.id)).toEqual(before);
		expect(await host().redo()).toMatchObject({ kind: 'installed' });
		expect(stageCamera(stageFacade.snapshot()).views).toHaveLength(before.length + 1);
	}, 15000);

	it('refuses Capture in Plan without writing, captures a Presentation in 3D with no Stop, and adds the first Tour', async () => {
		await enterExperience();
		await createExperience();
		const canonical = facade().snapshot().canonicalJson;
		await pressCapture();
		await vi.waitFor(() => expect(target.querySelector('.experience-feedback')).not.toBeNull());
		expect(facade().snapshot().canonicalJson).toBe(canonical);
		expect(stageExperience(facade().snapshot()).experiences[0]!.presentations).toHaveLength(0);

		await setThreeD();
		await pressCapture();
		await pumpFramesUntil(() => stageExperience(facade().snapshot()).experiences[0]?.presentations.length === 1);
		await vi.waitFor(() => expect(presentationRows()).toHaveLength(1));
		const captured = stageExperience(facade().snapshot()).experiences[0]!;
		expect(captured.presentations[0]!.views).toHaveLength(1);
		expect(captured.stops).toHaveLength(0);
		expect(experienceFocus.read().presentationId).toBe(captured.presentations[0]!.id);

		control('Add to Guide').click();
		await pumpFramesUntil(() => stageExperience(facade().snapshot()).experiences[0]?.guides.length === 1);
		const withTour = stageExperience(facade().snapshot()).experiences[0]!;
		expect(withTour.guides).toHaveLength(1);
		expect(withTour.stops).toHaveLength(1);
		expect(withTour.stops[0]!.presentationId).toBe(captured.presentations[0]!.id);
	}, 15000);

	it('binds a selected Scene entity to a new Presentation with no Stop and restores the source by Undo', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		await setThreeD();
		await selectSceneEntityOnStage();
		const before = stageExperience(facade().snapshot()).experiences[0]!;
		const standpoint = facade().camera.state().pose;
		control('Present this').click();
		await pumpFramesUntil(
			() => stageExperience(facade().snapshot()).experiences[0]!.presentations.length === before.presentations.length + 1
		);
		await vi.waitFor(() => expect(presentationRows()).toHaveLength(before.presentations.length + 1), { timeout: 6000 });
		expect(facade().camera.state().pose).toEqual(standpoint);
		const after = stageExperience(facade().snapshot()).experiences[0]!;
		expect(after.stops).toHaveLength(before.stops.length);
		expect(after.presentations.at(-1)?.subject).not.toBeNull();
		expect(experienceFocus.read().presentationId).toBe(after.presentations.at(-1)?.id);
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		await vi.waitFor(() =>
			expect(stageExperience(facade().snapshot()).experiences[0]!.presentations).toHaveLength(before.presentations.length)
		);
	}, 15000);

	it('removes a Stop after its consequence block and restores it through Undo', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		experienceFocus.select({ kind: 'stop', stopId: 'stop-2' });
		await frame();
		card()!.querySelector<HTMLButtonElement>('[aria-label="Subject actions"]')!.click();
		await frame();
		card()!.querySelector<HTMLButtonElement>('[data-card-menu="remove-stop"]')!.click();
		await frame();
		const block = card()!.querySelector<HTMLElement>('[data-card-consequence="remove-stop"]');
		if (block === null) throw new Error('the Stop removal consequence block did not open');
		block.querySelector<HTMLButtonElement>('[data-card-consequence-run]')!.click();
		await pumpFramesUntil(() =>
			!stageExperience(facade().snapshot()).experiences[0]!.stops.some((stop) => stop.id === 'stop-2')
		);
		await vi.waitFor(() =>
			expect(stageExperience(facade().snapshot()).experiences[0]!.stops.some((stop) => stop.id === 'stop-2')).toBe(false)
		);
		expect(experienceFocus.subject).toBeNull();
		expect(await host().undo()).toMatchObject({ kind: 'installed' });
		await vi.waitFor(() =>
			expect(stageExperience(facade().snapshot()).experiences[0]!.stops.some((stop) => stop.id === 'stop-2')).toBe(true)
		);
	});

	it('keeps an armed Place View lens-local: World presses navigate and re-entry starts unarmed', async () => {
		await remountRouteWith(await seededExperienceProject());
		await enterExperience();
		const stageFacade = facade();
		const viewIds = new Set(stageCamera(stageFacade.snapshot()).views.map((view) => view.id));
		dockKey('place-view').click();
		await frame();
		expect(dockKey('place-view').getAttribute('aria-pressed')).toBe('true');

		target.querySelector<HTMLButtonElement>('[data-testid="lens-world"]')!.click();
		await frame();
		const id = stageFacade.evaluationId();
		if (id === null) throw new Error('the Stage has no evaluation in World');
		const projected = stageFacade.projectWorld([1, 0, 1], id);
		if (projected.kind !== 'projected') throw new Error('the Floor point is not projected');
		const acquireGesture = vi.spyOn(stageFacade, 'acquireGesture');
		const adapterPointer = vi.spyOn(stageFacade, 'pointerIntent');
		const surface = target.querySelector<HTMLElement>('.stage')!;
		for (const type of ['pointerdown', 'pointerup', 'click']) {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: projected.css[0], clientY: projected.css[1] });
			Object.defineProperty(event, 'pointerId', { value: 1 });
			Object.defineProperty(event, 'pointerType', { value: 'mouse' });
			surface.dispatchEvent(event);
		}
		await frame();
		expect(stageCamera(stageFacade.snapshot()).views).toHaveLength(viewIds.size);
		expect(acquireGesture.mock.calls.length + adapterPointer.mock.calls.length).toBeGreaterThan(0);

		await enterExperience();
		expect(dockKey('place-view').getAttribute('aria-pressed')).toBe('false');
	});
});
