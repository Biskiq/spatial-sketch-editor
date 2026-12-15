import { Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createReflectionStore, type InstalledReflection } from '$lib/render/resources/reflection-store';

function target() {
	return { texture: new Texture(), dispose: vi.fn() };
}

async function queue() {
	await Promise.resolve();
}

describe('Canvas reflection ownership', () => {
	it('coalesces requests, holds three ready choices and transfers draws before retiring', async () => {
		const store = createReflectionStore();
		const a = store.createHandle();
		const b = store.createHandle('local');
		const old = target();
		const replacement = target();
		const second = target();
		const shared = { key: 'old', realize: vi.fn(async () => old) };
		const live = [null, null] as (InstalledReflection | null)[];
		const releases = live.map((_, index) =>
			a.binding.subscribe((value) => {
				live[index] = value;
				expect(old.dispose).not.toHaveBeenCalled();
			}),
		);
		const secondBinding = vi.fn();
		b.binding.subscribe(secondBinding);
		a.request(shared);
		b.request(shared);
		await store.settled();
		expect(shared.realize).toHaveBeenCalledTimes(1);
		expect(live).toEqual([old, old]);
		expect(secondBinding).toHaveBeenLastCalledWith(old);
		const next = Promise.withResolvers<typeof replacement>();
		a.request({ key: 'next', realize: () => next.promise });
		b.request({ key: 'second', realize: async () => second });
		await queue();
		expect(store.stats()).toMatchObject({ ready: 1, running: 1, builds: 2 });
		expect(live).toEqual([old, old]);
		next.resolve(replacement);
		await store.settled();
		expect(live).toEqual([replacement, replacement]);
		expect(secondBinding).toHaveBeenLastCalledWith(second);
		expect(old.dispose).toHaveBeenCalledTimes(1);
		expect(store.stats()).toMatchObject({ ready: 2, peakReady: 2, running: 0, builds: 3 });
		for (const release of releases) release();
		store.dispose();
		expect(replacement.dispose).toHaveBeenCalledTimes(1);
		expect(second.dispose).toHaveBeenCalledTimes(1);
		expect(store.stats().ready).toBe(0);
	});

	it('rejects stale arrivals, preserves the active binding after failure and retries an accepted undo', async () => {
		const store = createReflectionStore();
		const handle = store.createHandle();
		const paint = vi.fn();
		handle.binding.subscribe(paint);
		const old = target();
		const first = { key: 'accepted', realize: vi.fn(async () => old) };
		handle.request(first);
		await store.settled();
		handle.request(first);
		await store.settled();
		expect(first.realize).toHaveBeenCalledTimes(1);

		const obsolete = Promise.withResolvers<ReturnType<typeof target>>();
		handle.request({ key: 'obsolete', realize: () => obsolete.promise });
		await queue();
		const failure = {
			key: 'broken',
			acceptedKey: 'v1',
			realize: vi.fn(async () => {
				throw new Error('GPU');
			}),
		};
		handle.request(failure);
		const stale = target();
		obsolete.resolve(stale);
		await store.settled();
		expect(stale.dispose).toHaveBeenCalledTimes(1);
		expect(paint.mock.calls).toEqual([[null], [old]]);
		expect(store.stats()).toMatchObject({ staleResults: 1, failures: 1 });
		handle.request(failure);
		await store.settled();
		expect(failure.realize).toHaveBeenCalledTimes(1);
		handle.request({ ...failure, acceptedKey: 'v2' });
		await store.settled();
		expect(failure.realize).toHaveBeenCalledTimes(2);
		handle.request(first);
		await store.settled();
		expect(first.realize).toHaveBeenCalledTimes(1);
		store.dispose();
	});

	it('retries a failed key only on an explicit wake event', async () => {
		const store = createReflectionStore();
		const handle = store.createHandle('local');
		const paint = vi.fn();
		handle.binding.subscribe(paint);
		const ready = target();
		let attempts = 0;
		const request = {
			key: 'local:hidden',
			acceptedKey: 'local:hidden',
			realize: vi.fn(async () => {
				attempts += 1;
				if (attempts === 1) throw new Error('AbortError: hidden');
				return ready;
			}),
		};
		handle.request(request);
		await store.settled();
		expect(request.realize).toHaveBeenCalledTimes(1);
		expect(store.stats().failures).toBe(1);
		// A normal same-key repeat stays suppressed after failure.
		handle.request({ ...request });
		await store.settled();
		expect(request.realize).toHaveBeenCalledTimes(1);
		// Visibility recovery opts into one explicit retry of the interrupted key.
		handle.request({ ...request, retry: true });
		await store.settled();
		expect(request.realize).toHaveBeenCalledTimes(2);
		expect(paint.mock.calls.at(-1)).toEqual([ready]);
		store.dispose();
	});

	it('ignores unused choices and aborts retired generations, including eventual partial arrivals', async () => {
		const store = createReflectionStore();
		const handle = store.createHandle();
		const pending = Promise.withResolvers<ReturnType<typeof target>>();
		const request = { key: 'same', realize: vi.fn((_signal: AbortSignal) => pending.promise) };
		handle.request(request);
		await store.settled();
		expect(store.stats().builds).toBe(0);
		const paint = vi.fn();
		handle.binding.subscribe(paint);
		await queue();
		const [signal] = request.realize.mock.calls[0]!;
		store.dispose();
		expect(signal.aborted).toBe(true);

		const recovered = createReflectionStore();
		const recoveredHandle = recovered.createHandle();
		const ready = target();
		const newPaint = vi.fn();
		recoveredHandle.binding.subscribe(newPaint);
		recoveredHandle.request({ key: 'same', realize: async () => ready });
		await recovered.settled();
		const late = target();
		pending.resolve(late);
		await store.settled();
		expect(paint.mock.calls).toEqual([[null]]);
		expect(newPaint).toHaveBeenLastCalledWith(ready);
		expect(late.dispose).toHaveBeenCalledTimes(1);
		expect(store.stats()).toMatchObject({ ready: 0, running: 0, staleResults: 1 });
		recovered.dispose();
		expect(ready.dispose).toHaveBeenCalledTimes(1);
	});

	it('supersedes an in-flight build when no selection asks for it and allows a third selection', async () => {
		const store = createReflectionStore();
		const interior = store.createHandle();
		const exterior = store.createHandle();
		const local = store.createHandle('local');
		expect(() => store.createHandle()).toThrow('three live selections');
		const paintLocal = vi.fn();
		local.binding.subscribe(paintLocal);
		const pending = Promise.withResolvers<ReturnType<typeof target>>();
		const captured: { signal: AbortSignal | null } = { signal: null };
		local.request({
			key: 'local:room',
			realize: (next) => {
				captured.signal = next;
				return pending.promise;
			},
		});
		await queue();
		expect(captured.signal?.aborted).toBe(false);
		local.request(null);
		expect(captured.signal?.aborted).toBe(true);
		pending.resolve(target());
		await store.settled();
		// The realize promise ignores its aborted signal and resolves; the store still
		// discards the partial arrival, and records it as stale rather than failed.
		expect(store.stats()).toMatchObject({ superseded: 0, staleResults: 1 });
		expect(paintLocal.mock.calls).toEqual([[null]]);
		interior.request(null);
		exterior.request(null);
		store.dispose();
	});

	it('releases a withdrawn selection, retires its product and frees its residency', async () => {
		const store = createReflectionStore(() => {}, 2);
		const a = store.createHandle();
		const b = store.createHandle();
		expect(() => store.createHandle()).toThrow('2 live selections');
		const owned = target();
		const shared = target();
		const seen: (InstalledReflection | null)[] = [];
		a.binding.subscribe((value) => seen.push(value));
		b.binding.subscribe(() => {});
		a.request({ key: 'a', realize: async () => owned });
		b.request({ key: 'b', realize: async () => shared });
		await store.settled();
		expect(seen.at(-1)).toBe(owned);
		a.release();
		expect(seen.at(-1)).toBe(null);
		expect(owned.dispose).toHaveBeenCalledTimes(1);
		expect(shared.dispose).not.toHaveBeenCalled();
		expect(store.stats().ready).toBe(1);
		const c = store.createHandle();
		c.binding.subscribe(() => {});
		c.request({ key: 'b', realize: async () => target() });
		await store.settled();
		expect(store.stats()).toMatchObject({ ready: 1, builds: 2 });
		a.release();
		store.dispose();
		expect(shared.dispose).toHaveBeenCalledTimes(1);
	});
});
