/** The aerial table of a sky, built by a second worker beside the sky's field. */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { geographicSkyFrom } from '@portfolio/project-model/units';
import { buildAerialTable } from '$lib/render/atmosphere/spectral/aerial';
import type { AerialWork } from '$lib/render/atmosphere/spectral/world';
import { createAerialBuilder, type AerialWorkerLike } from '$lib/render/geographic-aerial';
import type { AerialReply, AerialRequest } from '$lib/render/geographic-aerial.worker';
import {
	DEFAULT_SKY_SITE,
	geographicOpticalSteps,
	resolveGeographicOpticalProduct,
	type GeographicOpticalProduct,
} from '$lib/render/geographic-environment';

const skyAt = (utcSeconds: number) =>
	geographicSkyFrom({ site: { ...DEFAULT_SKY_SITE }, instant: { utcSeconds, offsetMinutes: -240 } });
const NOON = 1_750_514_400;

/** The worker's module on this thread; every message is copied as it would be. */
let serve: (request: AerialRequest) => AerialReply;
beforeAll(async () => {
	const scope = globalThis as unknown as {
		onmessage: ((event: { data: AerialRequest }) => void) | null;
		postMessage: unknown;
	};
	const before = { onmessage: scope.onmessage, postMessage: scope.postMessage };
	await import('$lib/render/geographic-aerial.worker');
	const answer = scope.onmessage!;
	Object.assign(scope, before);
	serve = (request) => {
		let reply!: AerialReply;
		const post = scope.postMessage;
		scope.postMessage = (message: AerialReply) => (reply = structuredClone(message));
		answer({ data: structuredClone(request) });
		scope.postMessage = post;
		return reply;
	};
});

function workers(reply = (request: AerialRequest): AerialReply | null => serve(request)) {
	const made: (AerialWorkerLike & { terminate: ReturnType<typeof vi.fn>; asked: AerialRequest[] })[] = [];
	const spawn = () => {
		const worker = {
			onmessage: null as AerialWorkerLike['onmessage'],
			onerror: null as AerialWorkerLike['onerror'],
			terminate: vi.fn(),
			asked: [] as AerialRequest[],
			postMessage(request: AerialRequest) {
				this.asked.push(request);
				const data = reply(request);
				if (data) queueMicrotask(() => this.onmessage?.({ data }));
			},
		};
		made.push(worker);
		return worker;
	};
	return { made, spawn };
}
/** A product that is finished is kept, so each test has hours of its own. */
let hour = NOON;
const nextWork = (): AerialWork =>
	geographicOpticalSteps(skyAt((hour += 3_600)), 'coarse').next().value as AerialWork;

describe('the aerial table of a sky', () => {
	it('is the same from a second worker, and so is the sky', async () => {
		const { made, spawn } = workers();
		const aerials = createAerialBuilder(spawn);
		const steps = geographicOpticalSteps(skyAt(NOON), 'coarse');
		const building = aerials.build(steps.next().value as AerialWork);
		expect(steps.next()).toEqual({ done: false, value: null });
		const there = await building;
		const { value, done } = steps.next(there!);
		expect(done).toBe(true);
		// Another module instance knows nothing of the product that is cached now.
		vi.resetModules();
		const fresh = await import('$lib/render/geographic-environment');
		expect(value).not.toBe(resolveGeographicOpticalProduct(skyAt(NOON), 'full'));
		const untabled = ({ field: { sample: _, ...field }, ...rest }: GeographicOpticalProduct) => ({
			...rest,
			field,
		});
		expect(untabled(value as GeographicOpticalProduct)).toEqual(
			untabled(fresh.resolveGeographicOpticalProduct(skyAt(NOON), 'coarse')),
		);
		// The tables of a recipe are sent once.
		const later = nextWork();
		expect(await aerials.build(later)).toEqual(
			buildAerialTable(later.tables, later.sun, later.moon, later.options),
		);
		expect(made).toHaveLength(1);
		expect(made[0]!.asked.map(({ tables }) => tables !== undefined)).toEqual([true, false]);
		aerials.release();
	});

	it('is left to the caller when the worker does not start, fails or is silent', async () => {
		const work = nextWork();
		expect(await createAerialBuilder(() => null).build(work)).toBeNull();
		const throws = createAerialBuilder(() => {
			throw new Error('no workers here');
		});
		expect(await throws.build(work)).toBeNull();
		vi.useFakeTimers();
		try {
			const { made, spawn } = workers(() => null);
			const silent = createAerialBuilder(spawn);
			const waiting = silent.build(work);
			expect(await silent.build(work)).toBeNull();
			await vi.advanceTimersByTimeAsync(20_000);
			expect(await waiting).toBeNull();
			expect(made[0]!.terminate).toHaveBeenCalledTimes(1);
			// It is not tried again.
			expect(await silent.build(work)).toBeNull();
			expect(made).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves no worker behind that nobody uses', async () => {
		vi.useFakeTimers();
		try {
			const { made, spawn } = workers();
			const aerials = createAerialBuilder(spawn);
			aerials.warm();
			await aerials.build(nextWork());
			await vi.advanceTimersByTimeAsync(4_000);
			expect(made[0]!.terminate).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(4_000);
			expect(made[0]!.terminate).toHaveBeenCalledTimes(1);
			// The next one is told the tables again.
			await aerials.build(nextWork());
			expect(made[1]!.asked[0]!.tables).toBeDefined();
			aerials.warm();
			aerials.release();
			expect(made[1]!.terminate).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
