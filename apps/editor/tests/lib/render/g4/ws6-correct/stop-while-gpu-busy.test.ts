/** WS6 · a solve that is stopped while a busy GPU owes it an answer leaves without that answer. */
import { expect, it } from 'vitest';
import { createGpuResidentPhotons } from '$lib/render/gpu-photons/resident-photons';
import { closeTables } from '$lib/render/gpu-view/shared-tables';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { fakeDevice } from '../../gpu-view/fake-device';
import { type Behaviour, tryOpen } from './continuation-fixture';

const never = () => new Promise<never>(() => {});
type Begun = Parameters<NonNullable<Behaviour['ready']>>[0];

it('leaves while the session that is to trace for it is still being opened', async () => {
	let waits = false;
	const own = await tryOpen({ ready: () => ((waits = true), never()) }, () => waits);
	expect(own.ok).toBe(false);
	expect(own.gpu.state.ended).toBe(1);
	expect(own.capacity.stats().used).toMatchObject({ cpu: 0, gpu: 0 });
}, 30_000);

it('gives back all that a session was still being opened with, and the GPU only once it is done', async () => {
	let begun: Begun | null = null;
	const { scene } = await tryOpen({ ready: async (input) => ((begun = input), false) }, () => begun !== null);
	const turn = () => new Promise((resolve) => setTimeout(resolve, 1));
	// Ended at every answer that it waits for in turn: its two tables, and the buffers of its own.
	for (let after = 0; after < 3; after++) {
		const fake = fakeDevice();
		Object.assign(fake.device.limits, { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 });
		const answers: (() => void)[] = [];
		let holds = true;
		let done = () => {};
		(fake.device as { popErrorScope: unknown }).popErrorScope = () =>
			new Promise((resolve) => (holds ? answers.push(() => resolve(null)) : resolve(null)));
		(fake.device.queue as { onSubmittedWorkDone: unknown }).onSubmittedWorkDone = () =>
			holds ? new Promise<void>((resolve) => (done = resolve)) : Promise.resolve();
		const capacity = createOpticalCapacity();
		const held = () => capacity.stats().scratchOwners?.['gpu-resident-photons'] ?? { gpu: 0, cpu: 0 };
		const photons = createGpuResidentPhotons({ capacity, device: async () => fake.device });
		const session = photons.begin({ scene, ...begun! });
		const asked = async () => {
			for (let i = 0; i < 2_000 && !answers.length; i++) await turn();
			expect(answers.length, `answer ${after}`).toBeGreaterThan(0);
		};
		await asked();
		for (let passed = 0; passed < after; passed++) {
			for (const answer of answers.splice(0)) answer();
			await asked();
		}
		expect(held().cpu).toBeGreaterThan(0);
		session.end();
		expect(held().cpu).toBe(0);
		expect(held().gpu).toBeGreaterThan(0);
		// The answers come after all, and then the GPU is done.
		holds = false;
		for (const answer of answers.splice(0)) answer();
		expect(await session.ready).toBe(false);
		expect(held().gpu).toBeGreaterThan(0);
		done();
		// The last table of each kind stays for the next World, unless somebody still holds it: then not even this drops it.
		closeTables(fake.device);
		for (let i = 0; i < 2_000 && capacity.stats().used.gpu > 0; i++) await turn();
		expect(capacity.stats().used).toMatchObject({ gpu: 0, cpu: 0 });
		expect(fake.alive.size).toBe(0);
	}
}, 60_000);
