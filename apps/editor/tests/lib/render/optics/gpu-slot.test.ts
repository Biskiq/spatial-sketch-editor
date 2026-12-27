import { describe, expect, it } from 'vitest';
import {
	createOpticalCoordinator,
	opticalRequest,
	type OpticalPurpose,
} from '$lib/render/optics/coordinator';
import type { GpuRetirement } from '$lib/render/optics/gpu-completion';
import { inGpuSlot } from '$lib/render/optics/gpu-slot';

const epochAt = (source: number) => ({ project: 'p', source, assets: 0, acceptance: source });
const settle = (ms = 5) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A Canvas whose GPU finishes when told. */
function canvas() {
	let source = 1;
	let disposed = false;
	const retire: ((how?: GpuRetirement) => void)[] = [];
	const coordinator = createOpticalCoordinator({
		gpuCompletion: () =>
			new Promise<GpuRetirement>((resolve) =>
				retire.push((how = { status: 'retired' }) => resolve(how)),
			),
	});
	const accept = () =>
		coordinator.bindAccepted({
			project: 'p',
			epoch: epochAt(source),
			acceptedRevision: `r${source}`,
		});
	const request = (producer = 'optical-gpu', purpose: OpticalPurpose = 'refined') =>
		opticalRequest({
			project: 'p',
			epoch: epochAt(source),
			acceptedRevision: `r${source}`,
			dependencySignature: 'gpu',
			producer,
			producerVersion: '1',
			purpose,
			deviceGeneration: coordinator.stats().deviceGeneration,
		});
	accept();
	const ran: string[] = [];
	const unretired: string[] = [];
	return {
		coordinator,
		request,
		retire,
		ran,
		unretired,
		/** Whether it ran; its error is thrown, and why it did not retire kept. */
		run: async (name: string, work: () => void = () => {}) => {
			const got = await inGpuSlot(
				coordinator,
				() => request(),
				() => disposed,
				() => {
					ran.push(name);
					work();
				},
			);
			void got?.retired.then((reason) => reason && unretired.push(reason));
			if (got?.error) throw got.error;
			return got !== null;
		},
		edit() {
			source++;
			accept();
		},
		dispose() {
			disposed = true;
			coordinator.dispose();
		},
	};
}

describe('the turn of the scene worker at the GPU slot of a Canvas', () => {
	it('runs one group at a time, the next only after the GPU retired the last', async () => {
		const { run, ran, retire, coordinator } = canvas();
		expect(await run('a')).toBe(true);
		const next = run('b');
		await settle();
		expect(ran).toEqual(['a']);
		retire.shift()!();
		expect(await next).toBe(true);
		expect(ran).toEqual(['a', 'b']);
		expect(coordinator.stats().peakActiveGpuGroups).toBe(1);
	});

	it('shares the slot with the passes that draw the light', async () => {
		const { run, ran, retire, coordinator, request } = canvas();
		await run('a');
		const drawn = coordinator.submit(coordinator.open(request('display', 'first-valid')), {
			kind: 'gpu',
			run: () => void ran.push('display'),
		});
		const next = run('b');
		await settle();
		expect(ran).toEqual(['a']);
		retire.shift()!();
		await settle();
		expect(ran).toEqual(['a', 'display']);
		retire.shift()!();
		await drawn;
		await next;
		expect(ran).toEqual(['a', 'display', 'b']);
	});

	it('keeps work that an edit overtook, and runs it once', async () => {
		const { run, ran, retire, edit } = canvas();
		await run('a');
		const next = run('b');
		await settle();
		edit();
		await settle();
		// What the edit cancelled still holds the GPU until it retires.
		expect(ran).toEqual(['a']);
		retire.shift()!();
		expect(await next).toBe(true);
		expect(ran).toEqual(['a', 'b']);
	});

	it('gives nothing to a hidden Canvas, and goes on when it is seen again', async () => {
		const { run, ran, coordinator } = canvas();
		coordinator.setHidden(true);
		const next = run('a');
		await settle(150);
		expect(ran).toEqual([]);
		coordinator.setHidden(false);
		expect(await next).toBe(true);
		expect(ran).toEqual(['a']);
	});

	it.each([
		{ status: 'device-lost', reason: 'unknown' },
		{ status: 'unconfirmed', reason: 'timeout' },
	] as const)('ends when the GPU is $status', async (how) => {
		const { run, ran, retire } = canvas();
		await run('a');
		const next = run('b');
		retire.shift()!(how);
		expect(await next).toBe(false);
		expect(await run('c')).toBe(false);
		expect(ran).toEqual(['a']);
	});

	it('never repeats work that failed, and tells its error', async () => {
		const { run, ran, retire } = canvas();
		const fail = () => {
			throw new Error('refused');
		};
		await expect(run('a', fail)).rejects.toThrow('refused');
		// Part of it may be on the GPU: the slot waits for that.
		const next = run('b');
		await settle();
		expect(ran).toEqual(['a']);
		retire.shift()!();
		expect(await next).toBe(true);
		expect(ran).toEqual(['a', 'b']);
	});

	it('tells when what ran did not retire, but not when an edit came after it', async () => {
		const { run, retire, edit, unretired } = canvas();
		await run('a');
		edit();
		retire.shift()!();
		await run('b');
		await settle();
		expect(unretired).toEqual([]);
		retire.shift()!({ status: 'device-lost', reason: 'unknown' });
		await settle();
		expect(unretired).toEqual(['gpu-device-lost:unknown']);
	});

	it('tells when the renderer was replaced before what ran retired', async () => {
		const { run, retire, unretired, coordinator } = canvas();
		await run('a');
		coordinator.setDeviceGeneration(coordinator.stats().deviceGeneration + 1);
		retire.shift()!();
		await settle();
		expect(unretired).toEqual(['gpu-device-replaced']);
	});

	it('ends with its Canvas', async () => {
		const { run, ran, dispose } = canvas();
		await run('a');
		const next = run('b');
		dispose();
		expect(await next).toBe(false);
		expect(ran).toEqual(['a']);
	});
});
