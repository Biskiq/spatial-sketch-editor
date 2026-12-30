// Injected only by the isolated timeline. Same device, one extra resolve and map per encoder.
export function instrument(device) {
	const count = 512,
		size = count * 8;
	const querySet = device.createQuerySet({ type: 'timestamp', count });
	const scratch = device.createBuffer({
		size,
		usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
	});
	const names = new WeakMap(),
		pending = new WeakMap(),
		pool = [];
	const make = device.createComputePipelineAsync.bind(device);
	device.createComputePipelineAsync = async (d) => {
		const p = await make(d);
		names.set(p, d.compute.entryPoint);
		return p;
	};
	const create = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = (...args) => {
		const enc = create(...args),
			labels = [];
		const begin = enc.beginComputePass.bind(enc),
			end = enc.finish.bind(enc);
		enc.beginComputePass = (d = {}) => {
			const i = labels.push('?') - 1;
			if (2 * i >= count) throw Error('too many passes');
			const p = begin({
				...d,
				timestampWrites: {
					querySet,
					beginningOfPassWriteIndex: 2 * i,
					endOfPassWriteIndex: 2 * i + 1,
				},
			});
			const set = p.setPipeline.bind(p);
			p.setPipeline = (t) => {
				labels[i] = names.get(t);
				set(t);
			};
			return p;
		};
		enc.finish = (...a) => {
			if (!labels.length) return end(...a);
			const stage =
				pool.pop() ??
				device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
			const bytes = labels.length * 16;
			enc.resolveQuerySet(querySet, 0, 2 * labels.length, scratch, 0);
			enc.copyBufferToBuffer(scratch, 0, stage, 0, bytes);
			const cmd = end(...a);
			pending.set(cmd, async () => {
				await stage.mapAsync(GPUMapMode.READ, 0, bytes);
				const ns = new BigUint64Array(stage.getMappedRange(0, bytes));
				console.log(
					'G4Stamp ' +
						JSON.stringify(labels.map((l, i) => [l, Number(ns[i * 2 + 1] - ns[i * 2]) / 1e6])),
				);
				stage.unmap();
				pool.push(stage);
			});
			return cmd;
		};
		return enc;
	};
	const send = device.queue.submit.bind(device.queue);
	device.queue.submit = (cmds) => {
		send(cmds);
		for (const cmd of cmds) pending.get(cmd)?.();
	};
	return device;
}
