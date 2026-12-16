/**
 * I1 · real-worker witness entry for legacy worker cancellation.
 *
 * Wraps the production scene worker handler with execution hooks so the
 * qualification page can observe actual concurrent jobs and the ordering of
 * job settlement against cancel acknowledgement. It runs the real
 * `OpticalScene`, cooperative query batches, install and capture protocol; only
 * the status messages below are qualification instrumentation.
 */
import type { Request } from '$lib/render/optics/protocol';
import { createSceneWorkerHandler } from '$lib/render/optics/scene-handler';

type TimelineEvent =
	| {
			seq: number;
			at: number;
			event: 'start' | 'settled';
			id: number;
			kind: string;
			active: number;
			cancelled?: boolean;
	  }
	| {
			seq: number;
			at: number;
			event: 'cancel';
			id: number;
			active: boolean;
			kind: string | null;
			activeCount: number;
	  }
	| { seq: number; at: number; event: 'cancel-ack'; id: number; active: number };

let seq = 0;
let maxActive = 0;
let started = 0;
let settled = 0;
const active = new Map<number, string>();
const timeline: TimelineEvent[] = [];

function emit(trigger: string, id: number | null): void {
	self.postMessage({
		kind: 'legacy-cancel-stats',
		trigger,
		jobId: id,
		active: active.size,
		maxActive,
		started,
		settled,
		timeline: timeline.slice(),
	});
}

const handle = createSceneWorkerHandler(
	(response, transfer = []) => {
		if (response.kind === 'cancel-ack') {
			timeline.push({ seq: ++seq, at: performance.now(), event: 'cancel-ack', id: response.id, active: active.size });
		}
		self.postMessage(response, { transfer });
		if (response.kind === 'cancel-ack') emit('cancel-ack', response.id);
	},
	{
		onJobStart(id, kind) {
			active.set(id, kind);
			started += 1;
			maxActive = Math.max(maxActive, active.size);
			timeline.push({ seq: ++seq, at: performance.now(), event: 'start', id, kind, active: active.size });
			emit('start', id);
		},
		onCancel(id, activeJob, kind) {
			timeline.push({
				seq: ++seq,
				at: performance.now(),
				event: 'cancel',
				id,
				active: activeJob,
				kind,
				activeCount: active.size,
			});
			emit('cancel', id);
		},
		onJobSettled(id, kind, cancelled) {
			active.delete(id);
			settled += 1;
			timeline.push({ seq: ++seq, at: performance.now(), event: 'settled', id, kind, active: active.size, cancelled });
			emit('settled', id);
		},
	},
);

self.onmessage = (event: MessageEvent<Request>) => handle(event.data);
