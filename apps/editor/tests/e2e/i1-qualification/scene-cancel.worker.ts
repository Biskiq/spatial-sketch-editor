/**
 * I1/I2 · real-worker witness entry for scene worker cancellation.
 *
 * Serves the production scene host over the bounded families and observes
 * job execution, incoming Cancel and the terminal cancelled reply, so the
 * qualification page can measure concurrent jobs and the ordering of job
 * settlement against the settlement proof. It runs the real `OpticalScene`,
 * cooperative query batches and bounded install; only the status messages
 * below are qualification instrumentation.
 */
import { serveSceneHost } from '$lib/render/optics/scene-host';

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
	| { seq: number; at: number; event: 'cancel'; id: number; active: boolean; activeCount: number }
	| { seq: number; at: number; event: 'cancel-ack'; id: number; active: number };

let seq = 0;
let maxActive = 0;
let started = 0;
let settled = 0;
const active = new Map<number, string>();
const timeline: TimelineEvent[] = [];

function emit(trigger: string, id: number | null): void {
	self.postMessage({
		kind: 'scene-cancel-stats',
		trigger,
		jobId: id,
		active: active.size,
		maxActive,
		started,
		settled,
		timeline: timeline.slice(),
	});
}

// Registered before the host's listener, so Cancel is recorded on arrival.
self.addEventListener('message', (event: MessageEvent<unknown>) => {
	const data = event.data as { family?: unknown; tokenId?: unknown } | null;
	if (data?.family !== 'cancel' || typeof data.tokenId !== 'number') return;
	timeline.push({
		seq: ++seq,
		at: performance.now(),
		event: 'cancel',
		id: data.tokenId,
		active: active.has(data.tokenId),
		activeCount: active.size,
	});
	emit('cancel', data.tokenId);
});

serveSceneHost(
	{
		postMessage(message, transfer = []) {
			const reply = message as { family?: unknown; tokenId?: unknown; cancelled?: unknown };
			const ack = reply.family === 'product' && reply.cancelled === true && typeof reply.tokenId === 'number';
			if (ack) {
				timeline.push({
					seq: ++seq,
					at: performance.now(),
					event: 'cancel-ack',
					id: reply.tokenId as number,
					active: active.size,
				});
			}
			self.postMessage(message, { transfer });
			if (ack) emit('cancel-ack', reply.tokenId as number);
		},
		addEventListener: (type, listener) => self.addEventListener(type, listener),
		removeEventListener: (type, listener) => self.removeEventListener(type, listener),
	},
	{
		onJobStart(id, kind) {
			active.set(id, kind);
			started += 1;
			maxActive = Math.max(maxActive, active.size);
			timeline.push({ seq: ++seq, at: performance.now(), event: 'start', id, kind, active: active.size });
			emit('start', id);
		},
		onJobSettled(id, kind, cancelled) {
			active.delete(id);
			settled += 1;
			timeline.push({ seq: ++seq, at: performance.now(), event: 'settled', id, kind, active: active.size, cancelled });
			emit('settled', id);
		},
	},
);
