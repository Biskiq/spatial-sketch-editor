import type { OpticalScene } from '../optics/scene';
import { passedOn } from './passed-on';
import { saturation } from '@portfolio/project-model/materials';
import { precipitation } from '../weather/bake';
import type { PatchSet } from './exchange';
import type { DiffuseSources, ReflectanceTable } from './types';
import type { State } from './passes';

/** What of the exitance `x` left patches by their matte part; `first` is what sources made them send. */
export function matteOf(
	x: Float64Array,
	first: Float64Array,
	rho: Float64Array,
	send: Float64Array,
): Float64Array {
	return x.map((v, k) =>
		send[k]! > rho[k]! ? first[k]! + (rho[k]! / send[k]!) * (v - first[k]!) : v,
	);
}

/** Build the per-patch diffuse reflectance and warm-start vector. */
export function prepareReflectance(
	scene: OpticalScene,
	set: PatchSet,
	request: { reflectance: ReflectanceTable; sources: DiffuseSources },
	previous: State | null,
	labels: Set<string>,
): { rho: Float64Array; send: Float64Array; x0: Float64Array | null } {
	const fog = request.sources.fog;
	if (fog?.length) {
		labels.add('fog-spatial-quadrature');
		labels.add('fog-extinction-only-surface-transport');
	}
	if (request.sources.sky?.field.weather) labels.add('cloud-column-closure');
	const n = set.patches.length;
	const rho = new Float64Array(3 * n);
	const send = new Float64Array(3 * n);
	const sheltering = { uncertain: 0 };
	set.patches.forEach((patch, i) => {
		// A film of water is smooth, and hides the dull surface under it.
		let dry = 1;
		const entry = request.reflectance.get(patch.material);
		if (!entry) labels.add('missing-reflectance');
		for (const label of entry?.labels ?? []) labels.add(label);
		if (entry?.wet) {
			const amount = request.sources.sky?.field.weather?.layer.precipitation ?? 0;
			const exposure =
				amount && patch.normal[1] > 0 ? precipitation(scene, patch.centroid, sheltering) : 0;
			const s = saturation(entry.wet, amount, exposure);
			// A wet entry without its own integrated ρ is reported, never guessed.
			if (!entry.wetRho) labels.add('missing-wet-reflectance');
			const wet = entry.wetRho ?? entry.rho;
			rho.set(
				entry.rho.map((a, c) => a * (1 - s) + s * wet[c]!),
				i * 3,
			);
			dry = 1 - s;
			labels.add('wet-flux-approximation');
		} else rho.set(entry?.rho ?? [0, 0, 0], i * 3);
		for (let k = i * 3; k < i * 3 + 3; k++)
			send[k] = passedOn(rho[k]!, dry * (entry?.gloss?.[k - i * 3] ?? 0));
	});
	if (sheltering.uncertain) labels.add('uncertain-rays');
	let x0: Float64Array | null = null;
	if (previous) {
		x0 = new Float64Array(3 * n);
		set.patches.forEach((patch, i) => {
			const old = previous.set.index.get(patch.key);
			if (old !== undefined) x0!.set(previous.x.subarray(old * 3, old * 3 + 3), i * 3);
		});
	}
	return { rho, send, x0 };
}
