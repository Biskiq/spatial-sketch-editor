/**
 * The browser-visible probe record and its readiness promise.
 *
 * Readiness is earned, not timed: the Reporter resolves `__D8C_READY__` only
 * after the model has arrived, every sampled texture has decoded image data,
 * `compileAsync` has built every pipeline, the GPU queue has drained (WebGPU)
 * and a run of frames has been observed AFTER the auto-render task. The
 * driver then proves stability by comparing two lossless captures.
 */
export type ProbeRecord = {
	status: 'booting' | 'preparing' | 'rendering' | 'ready' | 'failed';
	backend: string | null;
	generation: number | null;
	modelDrawn: boolean;
	/** Frames observed after Threlte's auto-render task ran. */
	renderedFrames: number;
	texturesPending: number | null;
	compiled: boolean;
	drawCalls: number | null;
	triangles: number | null;
	meshes: number | null;
	materials: unknown[];
	mountAudit: unknown;
	emitterAudit: unknown;
	reflectionAudit: unknown;
	glowAudit: unknown;
	error: string | null;
	readyAt: number | null;
	scenario: Record<string, unknown> | null;
};

const KEY = '__D8C_PROBE__';
const READY = '__D8C_READY__';
const FRAMES = '__D8C_FRAMES__';

type WindowWithProbe = Window & {
	[KEY]?: ProbeRecord;
	[READY]?: Promise<ProbeRecord>;
	[FRAMES]?: (count: number) => Promise<number>;
};

const target = window as WindowWithProbe;

export const probe: ProbeRecord = (target[KEY] ??= {
	status: 'booting',
	backend: null,
	generation: null,
	modelDrawn: false,
	renderedFrames: 0,
	texturesPending: null,
	compiled: false,
	drawCalls: null,
	triangles: null,
	meshes: null,
	materials: [],
	mountAudit: null,
	emitterAudit: null,
	reflectionAudit: null,
	glowAudit: null,
	error: null,
	readyAt: null,
	scenario: null
});

let resolveReady!: (record: ProbeRecord) => void;
let rejectReady!: (error: Error) => void;
target[READY] = new Promise<ProbeRecord>((resolve, reject) => {
	resolveReady = resolve;
	rejectReady = reject;
});
// A rejection is read by the driver; never let it surface as unhandled.
target[READY].catch(() => undefined);

const frameWaiters: { until: number; resolve: (value: number) => void }[] = [];

/** Resolve after `count` more observed frames. */
target[FRAMES] = (count: number) =>
	new Promise<number>((resolve) => frameWaiters.push({ until: probe.renderedFrames + count, resolve }));

export function markRenderedFrame(): void {
	probe.renderedFrames += 1;
	for (let i = frameWaiters.length - 1; i >= 0; i -= 1) {
		const waiter = frameWaiters[i]!;
		if (probe.renderedFrames >= waiter.until) {
			frameWaiters.splice(i, 1);
			waiter.resolve(probe.renderedFrames);
		}
	}
}

export function nextFrames(count: number): Promise<number> {
	return target[FRAMES]!(count);
}

export function markModelDrawn(): void {
	probe.modelDrawn = true;
}

export function markReady(): void {
	if (probe.status === 'failed' || probe.status === 'ready') return;
	probe.status = 'ready';
	probe.readyAt = performance.now();
	resolveReady(probe);
}

export function markFailed(message: string): void {
	if (probe.status === 'ready') return;
	probe.status = 'failed';
	probe.error = message;
	rejectReady(new Error(message));
}

window.addEventListener('error', (event) => markFailed(event.message));
window.addEventListener('unhandledrejection', (event) => {
	const reason = event.reason;
	markFailed(reason instanceof Error ? reason.message : String(reason));
});
