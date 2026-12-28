/**
 * `GROUPS=<n>`: the device says that a dimension takes no more groups than that, and refuses more. So
 * every dispatch over it lies in rows, where a kernel that counts along one dimension leaves work out
 * and does other work again.
 */
export const GROUPS = Number(process.env.GROUPS ?? 0);
export function fewGroups(most) {
	const { get } = Object.getOwnPropertyDescriptor(GPUDevice.prototype, 'limits');
	Object.defineProperty(GPUDevice.prototype, 'limits', {
		get() {
			const limits = get.call(this);
			return new Proxy(limits, { get: (_, key) => (key === 'maxComputeWorkgroupsPerDimension' ? most : limits[key]) });
		},
	});
	const { dispatchWorkgroups } = GPUComputePassEncoder.prototype;
	GPUComputePassEncoder.prototype.dispatchWorkgroups = function (...groups) {
		if (groups.some((n) => n > most)) {
			const where = new Error().stack.split('\n').find((line) => /gpu-|render/.test(line)) ?? '';
			console.error(`dispatched ${groups} of ${most} groups ${where.trim()}`);
			throw new RangeError('too many groups');
		}
		return dispatchWorkgroups.apply(this, groups);
	};
}
