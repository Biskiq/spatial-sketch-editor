/**
 * The LF surface worker, in process: the production trace behind a
 * structured-clone boundary. `hold` parks deliveries so a witness can cancel
 * while a trace is in flight.
 */
import { acquireSurfaceVisibility, type SurfaceTraceRequest } from '$lib/render/skylight/surface-field';

export class TraceWorker {
	static held: TraceWorker[] = [];
	static hold = false;
	static requests: SurfaceTraceRequest[] = [];
	static reset() {
		TraceWorker.held = [];
		TraceWorker.hold = false;
		TraceWorker.requests = [];
	}
	onmessage: ((event: MessageEvent) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	terminated = false;
	private request: SurfaceTraceRequest | null = null;
	postMessage(request: SurfaceTraceRequest) {
		this.request = structuredClone(request);
		TraceWorker.requests.push(this.request);
		if (TraceWorker.hold) TraceWorker.held.push(this);
		else queueMicrotask(() => this.deliver());
	}
	deliver() {
		if (this.terminated || this.request === null) return;
		const { snapshot, ...rest } = this.request;
		this.onmessage?.({ data: structuredClone(acquireSurfaceVisibility(snapshot, rest)) } as MessageEvent);
	}
	terminate() {
		this.terminated = true;
	}
}
