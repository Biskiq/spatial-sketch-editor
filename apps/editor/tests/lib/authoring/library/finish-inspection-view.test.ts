// @vitest-environment jsdom
/**
 * T2.S8 U5 Library inspection: one canvas stays mounted, the last valid frame
 * holds while the same material redraws, a new material (or the first open)
 * shows the neutral loading state, Studio and Grazing ask for the Library's own
 * rigs, and geometry and lighting are written back to session state. The fake
 * host answers only when told, so every render here is deliberately delayed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FinishInspectionView from '$lib/authoring/library/FinishInspectionView.svelte';
import { FINISH_TILES_CONTEXT_KEY } from '$lib/authoring/look/finish-tiles-context';
import type { InspectionRequest, InspectionState } from '$lib/render/materials/inspection-host';
import type { WorldLightSample } from '$lib/render/materials/inspection-world';
import { CALIBRATED_RESPONSE } from '$lib/render/presentation/reproduction';
import { reactiveProps } from '../__fixtures__/reactive-props.svelte';
import { settle } from '../../../kit/dom';

type Call = { request: InspectionRequest; onState: (state: InspectionState) => void; stopped: boolean };
type PreviewCall = {
	request: InspectionRequest;
	signal: AbortSignal;
	resolve: (state: InspectionState) => void;
};

const mounted: ReturnType<typeof mount>[] = [];
afterEach(() => {
	for (const component of mounted.splice(0)) unmount(component);
	document.body.innerHTML = '';
});

const ready = { status: 'ready', frame: { width: 1, height: 1, pixels: new Uint8Array([0, 0, 0, 255]) } } as unknown as InspectionState;

function render(initial: Record<string, unknown> = {}) {
	const calls: Call[] = [];
	const previewCalls: PreviewCall[] = [];
	const preview = vi.fn(
		(request: InspectionRequest, signal: AbortSignal) =>
			new Promise<InspectionState>((resolve) => {
				previewCalls.push({ request, signal, resolve });
			})
	);
	const tiles = reactiveProps({
		epoch: 0,
		// The refusal fallback's sample tile: never ready in this harness.
		leaseNow: () => null,
		lease: () => new Promise(() => {}),
		preview,
		inspect(request: InspectionRequest, onState: (state: InspectionState) => void) {
			const call: Call = { request, onState, stopped: false };
			calls.push(call);
			return () => {
				call.stopped = true;
			};
		}
	});
	const onSettings = vi.fn();
	const props = reactiveProps({
		source: { kind: 'catalogue', id: 'wood-oak-veneer' },
		color: '#a08060',
		label: 'Oak',
		materialKey: 'curated:wood-oak-veneer',
		caption: null as string | null,
		world: null as unknown,
		onSettings,
		...initial
	});
	const host = document.createElement('div');
	document.body.append(host);
	mounted.push(mount(FinishInspectionView, { target: host, props: props as never, context: new Map([[FINISH_TILES_CONTEXT_KEY, tiles]]) }));
	flushSync();
	const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector(selector) as T | null;
	const state = () => q('[data-library-inspect]')?.getAttribute('data-inspect-state');
	const last = () => calls[calls.length - 1]!;
	const answer = (call: Call = last()) => {
		call.onState(ready);
		flushSync();
	};
	const answerPreview = async (state: InspectionState, call: PreviewCall = previewCalls[previewCalls.length - 1]!) => {
		call.resolve(state);
		await settle();
	};
	return {
		host,
		q,
		state,
		calls,
		last,
		answer,
		props,
		tiles,
		onSettings,
		preview,
		previewCalls,
		answerPreview,
	};
}

const world = (targetKey: string): WorldLightSample => ({
	acceptedRevision: 'revision-1',
	targetKey,
	anchorWorld: [0, 0, 0],
	sky: null,
	frame: { bounds: null, shadowBounds: null, groundY: 0, flatGround: false },
	lights: [],
	treatment: undefined,
	display: CALIBRATED_RESPONSE,
});

describe('T2.S8 U5 Library inspection', () => {
	it("draws Import's two finite slots through preview, never the live observer", () => {
		const fx = render({ mode: 'finite' });
		expect(fx.preview).toHaveBeenCalledTimes(1);
		expect(fx.calls).toHaveLength(0);
		expect(fx.state()).toBe('loading');
	});

	it('retries one finite slot without restarting its sibling', async () => {
		const first = render({ mode: 'finite' });
		const second = render({ mode: 'finite' });
		expect(first.preview).toHaveBeenCalledTimes(1);
		expect(second.preview).toHaveBeenCalledTimes(1);
		await first.answerPreview({
			status: 'refused',
			issues: [{ code: 'texture-budget', message: 'Too many large textures open' }],
		} as unknown as InspectionState);
		expect(first.state()).toBe('refused');

		first.q<HTMLButtonElement>('[data-inspect-budget] button')!.click();
		flushSync();
		expect(first.preview).toHaveBeenCalledTimes(2);
		expect(first.previewCalls[1]!.request).toEqual(first.previewCalls[0]!.request);
		expect(first.previewCalls[0]!.signal.aborted).toBe(true);
		expect(second.preview).toHaveBeenCalledTimes(1);
		expect(second.previewCalls[0]!.signal.aborted).toBe(false);
	});

	it('re-pairs Compare when the Canvas generation changes', () => {
		const fx = render({
			compare: true,
			originalSource: { kind: 'catalogue', id: 'wood-walnut-veneer' },
			settings: { geometry: 'sphere', lighting: 'studio' },
		});
		expect(fx.calls[0]!.request.subject).toEqual({ kind: 'catalogue', id: 'wood-walnut-veneer' });
		fx.answer();
		expect(fx.calls[1]!.request.subject).toEqual({ kind: 'catalogue', id: 'wood-oak-veneer' });
		fx.answer();
		expect(fx.state()).toBe('ready');

		fx.tiles.epoch += 1;
		flushSync();
		expect(fx.calls).toHaveLength(3);
		expect(fx.calls[1]!.stopped).toBe(true);
		expect(fx.last().request.subject).toEqual({ kind: 'catalogue', id: 'wood-walnut-veneer' });
		expect(fx.q('[data-inspect-updating]')?.getAttribute('data-inspect-updating')).toBe('true');
	});

	it('re-pairs Compare when the World sample changes', () => {
		const fx = render({
			compare: true,
			originalSource: { kind: 'catalogue', id: 'wood-walnut-veneer' },
			settings: { geometry: 'sphere', lighting: 'world' },
			world: world('entity:a'),
		});
		expect(fx.last().request).toMatchObject({
			subject: { kind: 'catalogue', id: 'wood-walnut-veneer' },
			lighting: { world: { targetKey: 'entity:a' } },
		});
		fx.answer();
		// The original arrived: the live side is requested under the same key.
		expect(fx.calls).toHaveLength(2);
		fx.answer();
		expect(fx.state()).toBe('ready');

		fx.props.world = world('entity:b');
		flushSync();
		expect(fx.calls).toHaveLength(3);
		expect(fx.calls[1]!.stopped).toBe(true);
		expect(fx.last().request).toMatchObject({
			subject: { kind: 'catalogue', id: 'wood-walnut-veneer' },
			lighting: { world: { targetKey: 'entity:b' } },
		});
		expect(fx.q('[data-inspect-updating]')?.getAttribute('data-inspect-updating')).toBe('true');
	});
	it('opens on a neutral loading state with the canvas mounted, then shows the frame', () => {
		const fx = render();
		expect(fx.state()).toBe('loading');
		expect(fx.q('[data-inspect-loading]')).not.toBeNull();
		expect(fx.q('[data-inspect-canvas]')?.classList.contains('hidden')).toBe(true);
		expect(fx.last().request.lighting).toBe('library-studio');
		fx.answer();
		expect(fx.state()).toBe('ready');
		expect(fx.q('[data-inspect-loading]')).toBeNull();
		expect(fx.q('[data-inspect-canvas]')?.classList.contains('hidden')).toBe(false);
	});

	it('holds the last frame through rapid geometry and lighting switches on the same material', () => {
		const fx = render();
		fx.answer();
		const canvas = fx.q('[data-inspect-canvas]');
		fx.q<HTMLButtonElement>('[data-inspect-geometry="plane"]')!.click();
		flushSync();
		fx.q<HTMLButtonElement>('[data-inspect-lighting="grazing"]')!.click();
		flushSync();
		fx.q<HTMLButtonElement>('[data-inspect-geometry="block"]')!.click();
		flushSync();
		// Every switch before an answer replaced the request; the frame held throughout.
		expect(fx.calls.slice(0, -1).every((call) => call.stopped)).toBe(true);
		expect(fx.state()).toBe('redrawing');
		expect(fx.q('[data-inspect-loading]')).toBeNull();
		expect(fx.q('[data-inspect-canvas]')).toBe(canvas);
		expect(canvas?.classList.contains('hidden')).toBe(false);
		expect(fx.last().request).toMatchObject({ geometry: 'block', lighting: 'library-grazing' });
		fx.answer();
		expect(fx.state()).toBe('ready');
		expect(fx.q('[data-inspect-canvas]')).toBe(canvas);
		expect(fx.onSettings).toHaveBeenLastCalledWith({ geometry: 'block', lighting: 'grazing' });
	});

	it('shows the loading state, not the old picture, when the material changes', () => {
		const fx = render();
		fx.answer();
		fx.props.source = { kind: 'catalogue', id: 'tile-ceramic-white' };
		fx.props.materialKey = 'curated:tile-ceramic-white';
		flushSync();
		expect(fx.state()).toBe('loading');
		expect(fx.q('[data-inspect-canvas]')?.classList.contains('hidden')).toBe(true);
		fx.answer();
		expect(fx.state()).toBe('ready');
	});

	it('keeps the held frame\'s caption until the Compare frame arrives', () => {
		const fx = render({ caption: 'Draft' });
		fx.answer();
		expect(fx.q('[data-inspect-caption]')?.textContent).toBe('Draft');
		fx.props.source = { kind: 'catalogue', id: 'wood-walnut-veneer' };
		fx.props.caption = 'Original';
		flushSync();
		// Same material key: the Draft frame still shows, still labelled Draft.
		expect(fx.state()).toBe('redrawing');
		expect(fx.q('[data-inspect-caption]')?.textContent).toBe('Draft');
		fx.answer();
		expect(fx.q('[data-inspect-caption]')?.textContent).toBe('Original');
		fx.props.caption = 'Draft';
		flushSync();
		expect(fx.q('[data-inspect-caption]')?.textContent).toBe('Original');
		fx.answer();
		expect(fx.q('[data-inspect-caption]')?.textContent).toBe('Draft');
	});

	it('opens on the remembered session geometry and lighting', () => {
		const fx = render({ settings: { geometry: 'plane', lighting: 'grazing' } });
		expect(fx.last().request).toMatchObject({ geometry: 'plane', lighting: 'library-grazing' });
		expect(fx.q('[data-inspect-geometry="plane"]')?.getAttribute('aria-pressed')).toBe('true');
		expect(fx.q('[data-inspect-lighting="grazing"]')?.getAttribute('aria-pressed')).toBe('true');
	});

	it('shows the sample tile and says why when the host refuses the material', () => {
		const fx = render();
		fx.last().onState({ status: 'refused', issues: [{ code: 'subject-missing', action: 'x' }] } as InspectionState);
		flushSync();
		expect(fx.state()).toBe('refused');
		expect(fx.q('[data-inspect-note]')?.textContent).toMatch(/sample tile/);
	});
});
