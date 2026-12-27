/** Solves directional tables on the GPU for `parity.mjs`. */
import { buildColumnTable } from '$lib/render/atmosphere/spectral/columns';
import { createSpectralMedium, type EarthRecipe } from '$lib/render/atmosphere/spectral/medium';
import { encodeDirectionalTable } from '$lib/render/atmosphere/spectral/ms-table-file';
import { worldBasis } from '$lib/render/atmosphere/spectral/world';
import { openDirectionalGpu, TOO_LARGE } from '$lib/render/atmosphere/gpu/solve';
import { openRelayedDevice, type RelayPort } from '$lib/render/gpu-view/device-relay';
import './canvas';
import { borrowDevice } from '$lib/render/optics/lent-device';

async function solveSky(recipe: EarthRecipe) {
	const started = performance.now();
	let giveBack = () => {};
	const port = await new Promise<MessagePort | null>((resolve) => (giveBack = borrowDevice(resolve)));
	const gpu = await openDirectionalGpu(() => openRelayedDevice(port as unknown as RelayPort));
	const opened = performance.now();
	if (!gpu) throw new Error('no WebGPU');
	const medium = createSpectralMedium(recipe, worldBasis());
	const columns = buildColumnTable(medium);
	const ready = performance.now();
	const times: number[] = [];
	let blocks = null;
	for (let i = 0; i < 3; i += 1) {
		const from = performance.now();
		blocks = await gpu.solve(medium, columns);
		times.push(performance.now() - from);
	}
	giveBack();
	if (blocks === TOO_LARGE) throw new Error('the table is larger than a solve may be');
	if (!blocks) throw new Error('the GPU gave the table back');
	const bytes = encodeDirectionalTable(medium, blocks);
	let text = '';
	for (let i = 0; i < bytes.length; i += 32_768)
		text += String.fromCharCode(...bytes.subarray(i, i + 32_768));
	return { table: btoa(text), openMs: opened - started, columnsMs: ready - opened, solveMs: times };
}
declare global {
	interface Window {
		solveSky?: typeof solveSky;
	}
}
window.solveSky = solveSky;
