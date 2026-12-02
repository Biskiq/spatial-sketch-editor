import type { Texture } from 'three';

/** The draw only sees the latest leased texture for this stable handle. */
export type ReflectionBinding = {
	readonly id: number;
	subscribe(update: (texture: Texture | null) => void): () => void;
};

export type ReflectionTarget = { readonly texture: Texture; dispose(): void };
type Request = {
	readonly key: string;
	readonly acceptedKey?: string;
	realize(signal: AbortSignal): Promise<ReflectionTarget>;
};
type Slot = {
	request: Request | null;
	active: string | null;
	failed: boolean;
	readonly listeners: Set<(texture: Texture | null) => void>;
};

let bindingSerial = 0;

export function createReflectionStore(onInstall: () => void = () => {}) {
	const ready = new Map<string, ReflectionTarget>();
	const slots: Slot[] = [];
	const lifetime = new AbortController();
	const idle = new Set<() => void>();
	let running = false;
	let scheduled = false;
	let builds = 0;
	let failures = 0;
	let peakReady = 0;
	let staleResults = 0;

	function retire() {
		for (const [key, target] of ready) {
			if (slots.some((slot) => slot.active === key)) continue;
			ready.delete(key);
			target.dispose();
		}
	}

	function install(slot: Slot, key: string | null) {
		if (slot.active === key) return;
		slot.active = key;
		const texture = key === null ? null : ready.get(key)!.texture;
		for (const update of slot.listeners) update(texture);
		onInstall();
	}

	function isPending(slot: Slot) {
		return (
			slot.listeners.size > 0 &&
			slot.request !== null &&
			slot.request.key !== slot.active &&
			!slot.failed
		);
	}

	function schedule() {
		if (running || scheduled) return;
		scheduled = true;
		queueMicrotask(() => {
			scheduled = false;
			void next();
		});
	}

	async function next() {
		for (const slot of slots) {
			if (isPending(slot) && ready.has(slot.request!.key)) install(slot, slot.request!.key);
		}
		retire();
		const request = slots.find(isPending)?.request;
		if (!request || lifetime.signal.aborted) {
			for (const resolve of idle) resolve();
			idle.clear();
			return;
		}
		running = true;
		builds++;
		try {
			const target = await request.realize(lifetime.signal);
			const consumers = slots.filter((slot) => slot.request?.key === request.key);
			if (lifetime.signal.aborted || consumers.length === 0) {
				target.dispose();
				staleResults++;
			} else {
				ready.set(request.key, target);
				for (const slot of consumers) install(slot, request.key);
			}
		} catch {
			if (!lifetime.signal.aborted) {
				failures++;
				for (const slot of slots) {
					if (
						slot.request?.key === request.key &&
						slot.request?.acceptedKey === request.acceptedKey
					)
						slot.failed = true;
				}
			}
		} finally {
			retire();
			peakReady = Math.max(peakReady, ready.size);
			running = false;
			schedule();
		}
	}

	return {
		createHandle() {
			if (slots.length === 2) throw new Error('Reflection store allows two live selections');
			const slot: Slot = { request: null, active: null, failed: false, listeners: new Set() };
			slots.push(slot);
			const binding: ReflectionBinding = {
				id: ++bindingSerial,
				subscribe(update) {
					if (lifetime.signal.aborted) return () => {};
					slot.listeners.add(update);
					schedule();
					update(slot.active === null ? null : ready.get(slot.active)!.texture);
					return () => slot.listeners.delete(update);
				},
			};
			return {
				binding,
				request(request: Request | null) {
					if (
						lifetime.signal.aborted ||
						(request?.key === slot.request?.key &&
							request?.acceptedKey === slot.request?.acceptedKey)
					)
						return;
					slot.request = request;
					slot.failed = false;
					if (request === null) {
						install(slot, null);
						retire();
					}
					schedule();
				},
			};
		},
		settled(): Promise<void> {
			if (!running && !scheduled) return Promise.resolve();
			return new Promise((resolve) => idle.add(resolve));
		},
		stats() {
			return {
				builds,
				failures,
				running: Number(running),
				ready: ready.size,
				peakReady,
				staleResults,
			};
		},
		dispose() {
			if (lifetime.signal.aborted) return;
			lifetime.abort();
			for (const slot of slots) {
				slot.request = null;
				install(slot, null);
				slot.listeners.clear();
			}
			retire();
		},
	};
}
