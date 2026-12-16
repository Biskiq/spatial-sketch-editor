/**
 * I1 · real Worker endpoint for the executable four-family bounded boundary.
 * The qualification page drives this through `createBoundedWorkerClient`.
 */
import { serveBoundedWorkerHost, type BoundedWorkerHostPort } from '$lib/render/optics/bounded-worker-host';

let snapshotBytes = new Uint8Array(0);

serveBoundedWorkerHost(self as unknown as BoundedWorkerHostPort, {
	integrateSnapshot({ changed }) {
		const geometry = changed.get('geometry');
		if (geometry === undefined || geometry.byteLength < 8) return false;
		snapshotBytes = new Uint8Array(geometry.slice(0));
		return true;
	},
	async requestProduct(context) {
		const { recipe } = context;
		if (recipe.name === 'delayed') {
			await new Promise<void>((resolve) => setTimeout(resolve, 80));
			if (context.signal.aborted) return;
		}
		const resolution = Math.min(32, recipe.resolution);
		const leaseBytes = 8;
		context.emitHeader({
			kind: 'coarse',
			resolution,
			support: [...recipe.sourceMask],
			sampleCount: snapshotBytes.byteLength,
			varianceCount: 0,
			byteLength: leaseBytes,
		});
		const bytes = new ArrayBuffer(leaseBytes);
		new Uint8Array(bytes).set(snapshotBytes.subarray(0, leaseBytes));
		context.emitPage({
			kind: 'page',
			page: recipe.pageRange[0] ?? 0,
			resolution,
			achievedError: 0,
			achievedSupport: [...recipe.pathMask],
			sampleCount: 1,
			varianceCount: 0,
			byteLength: leaseBytes,
			bytes,
			final: true,
		});
	},
});
