/** Matte responses, prepared so that light of many wavelengths costs one short sum. */
import type { SurfaceShading } from '../optics/types';
import { hashString128 } from './measure-stage';
import {
	classifyProductionReceiverFamily,
	productionReceiverDescriptor,
} from './receiver-families';
import {
	resolveDiffuseKernel,
	supportsSeparableMoments,
	type DiffuseKernel,
	type Dir,
} from './response-eval';
import type { ResponseDescriptor } from './response-types';
import type { Rgb } from '../diffuse/types';
import {
	WAVELENGTH_NODES,
	nodeWavelength,
	spectralBundleStride,
	wavelengthTables,
	type SpectralBundlePayload,
} from './wavelength-lanes';

export type PreparedResponse = {
	readonly descriptor: ResponseDescriptor;
	readonly separable: boolean;
	readonly kernel: DiffuseKernel;
	/** Per term: `c(λ)·w_k(λ)` at each wavelength node, or the RGB factor. */
	readonly terms: readonly Float64Array[];
};

export function prepareResponse(
	descriptor: ResponseDescriptor,
	mode: 'rgb-control' | 'spectral-first',
): PreparedResponse {
	const kernel = resolveDiffuseKernel(descriptor);
	const { dual } = wavelengthTables();
	return {
		descriptor,
		separable: supportsSeparableMoments(descriptor),
		kernel,
		terms: kernel.terms.map((term) => {
			if (mode === 'rgb-control') return Float64Array.from(term.rgbFactor);
			const values = new Float64Array(WAVELENGTH_NODES * 3);
			for (let node = 0; node < WAVELENGTH_NODES; node++) {
				const factor = term.spectralFactor(nodeWavelength(node));
				for (let c = 0; c < 3; c++) values[node * 3 + c] = factor * dual[node * 3 + c]!;
			}
			return values;
		}),
	};
}

const PREPARED = new WeakMap<SurfaceShading, PreparedResponse | null>();

/** The spectral matte response of a surface, or `null` when no accepted receiver has it. */
export function matteResponseOf(shading: SurfaceShading): PreparedResponse | null {
	const known = PREPARED.get(shading);
	if (known !== undefined) return known;
	const id = `matte-${hashString128(JSON.stringify(shading))}`;
	const prepared = classifyProductionReceiverFamily(shading)
		? prepareResponse(
				productionReceiverDescriptor({
					id,
					shading,
					spectral: 'spectral-first',
					materialGeneration: id,
					frameGeneration: 'matte-frame-v1',
					side: 'front',
					explicit: true,
				}),
				'spectral-first',
			)
		: null;
	PREPARED.set(shading, prepared);
	return prepared;
}

/** Radiance towards `wo` of light that arrives from `wi` with irradiance `payload`. */
export function matteRadiance(
	{ kernel, terms }: PreparedResponse,
	payload: SpectralBundlePayload,
	wi: Dir,
	wo: Dir,
): Rgb {
	const out: Rgb = [0, 0, 0];
	const { firstNode, weights } = payload;
	const stride = spectralBundleStride(payload) * 3;
	for (let t = 0; t < terms.length; t++) {
		const angular = kernel.terms[t]!.angular(wi, wo);
		if (angular === 0) continue;
		const factors = terms[t]!;
		for (let j = 0, at = firstNode * 3; j < weights.length; j++, at += stride)
			for (let c = 0; c < 3; c++) out[c]! += angular * weights[j]! * factors[at + c]!;
	}
	return out;
}
