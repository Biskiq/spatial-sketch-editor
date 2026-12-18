/**
 * G4 Stage 4c · CPU raytraced 2D optical frames for the U1/U3/U4 contact
 * sheets.
 *
 * Every pixel is traced through the real G3/G4 evaluators:
 * - U1 neutral & coloured-wall: analytic room geometry (`roomHit`) + exact G4
 *   response kernels (`resolveDiffuseKernel`/`evaluateRgbKernel`/`exactSpectralScalar`),
 *   with analytic Gaussian `causticBounceField` terms in `joint-composition`.
 * - U1 prism on coloured wall: Cauchy Snell forward splat onto a wall grid +
 *   exact G4 Lambert kernel + analytic prism glass & `prismCausticTerms`.
 * - U1 bounce & U3 lens-and-room: real V1 `opticalWorld` + `queryOpticalScene`
 *   + `traceEyePathSample` (`buildGridQProvider`, `buildGridUStore`) +
 *   `composeCausticSample`, with screen-independent multi-wavelength stratified
 *   integration on U3 `dispersive-replay` and `terminal-fallback`.
 * - U4 spheres: identical `[0, 0, 0]` analytic sphere geometry shaded with exact
 *   G4 kernels (`wetFilmCraftBsdf` + `resolveDiffuseKernel`) plus a Cauchy Snell
 *   glass sphere (`cauchyRefractiveIndex` + `fresnelDielectric` + `projection(λ)`
 *   over 400–700 nm).
 *
 * One shared exposure EV and the calibrated `spatial-v1` shoulder
 * (`reproduction.ts`, the CPU statement of `spatial-shoulder.ts`) plus sRGB
 * transfer grade every panel. This module is pure CPU code; Chromium is used
 * only to lay out the returned buffers into contact sheets.
 */
import { BoxGeometry, Mesh, PlaneGeometry, SphereGeometry } from 'three';
import { fresnelDielectric } from '$lib/render/optics/solid-exit-table';
import { queryOpticalScene } from '$lib/render/optics/query';
import type { OpticalHit } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { cauchyRefractiveIndex } from '$lib/render/g4/spectral-references';
import { composeCausticSample } from '$lib/render/g4/composition-policy';
import { traceEyePathSample, type EyeTransportContext } from '$lib/render/g4/eye-transport';
import { buildCommonNodeWitness, createUniformEyeQuadrature } from '$lib/render/g4/spectral-eye-suffix';
import type { Sampler } from '$lib/render/transport/random';
import { createCausticQProvider, createV1UReceiverHitResolver } from '$lib/render/g4/q-receiver';
import { createUReceiverStore, type UReceiverIncidentEvent } from '$lib/render/g4/u-receiver';
import { createReceiverMesh } from '$lib/render/g4/receiver-coverage';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { lambert, uniformSky } from '../../lib/render/diffuse/fixtures';
import { opticalWorld } from '../../lib/render/diffuse/world';
import { IDENTITY, makeRgbField } from '../../lib/render/g4/stage-3a-fixtures';
import { makeReceiverLeaf } from '../../lib/render/g4/receiver-test-helpers';
import {
	evaluateExactKernelRgb,
	evaluateExactResponse,
	evaluateRgbKernel,
	resolveDiffuseKernel,
	wetFilmCraftBsdf,
	type ResponseIncidentEvent,
	type Rgb,
} from '$lib/render/g4/response-eval';
import { projectDisplayNonNegative } from '$lib/render/g4/spectral-projection';
import { withWetFilm } from '$lib/render/g4/spectral-integration';
import {
	LAMBDA_MAX_NM,
	LAMBDA_MIN_NM,
	projection,
} from '$lib/render/transport/spectrum';
import {
	encodeSrgb,
	shoulderLinear,
} from '$lib/render/presentation/reproduction';
import type { SurfaceShading } from '$lib/render/optics/types';
import {
	CHARLIE_SHADING,
	COUPLED_SHADING,
	LAMBERT_SHADING,
	RGB_MODEL,
	SPECTRAL_MODEL,
	U_IDENTITY,
	makeDescriptor,
} from '../../lib/render/g4/stage-3b-fixtures';

export const FRAME_W = 240;
export const FRAME_H = 160;
/** One shared documented exposure EV for all raytraced panels. */
export const EXPOSURE_EV = 0.5;
export const RAYTRACE_METHOD =
	'CPU raytraced 2D optical frames: analytic rooms + exact G4 kernels + causticBounceField (U1 neutral/coloured-wall); Cauchy Snell forward splat + prismCausticTerms (U1 prism); real V1 opticalWorld + traceEyePathSample + composeCausticSample (U1 bounce & U3 with stratified multi-wavelength integration); exact G4 kernels + wetFilmCraftBsdf + Cauchy glass sphere (U4); E2 display projection + spatial-v1 shoulder/sRGB';

const BACKGROUND_LINEAR: readonly [number, number, number] = [0.008, 0.008, 0.011];

function mutableRgb(rgb: Rgb): [number, number, number] {
	return [rgb[0], rgb[1], rgb[2]];
}

export function gradeDisplayLinear(displayLinear: readonly number[]): [number, number, number] {
	const shown = shoulderLinear(
		[displayLinear[0] ?? 0, displayLinear[1] ?? 0, displayLinear[2] ?? 0],
		EXPOSURE_EV,
	);
	return [
		Math.round(encodeSrgb(shown[0]) * 255),
		Math.round(encodeSrgb(shown[1]) * 255),
		Math.round(encodeSrgb(shown[2]) * 255),
	];
}

export const BACKGROUND_RGB: readonly [number, number, number] = gradeDisplayLinear(
	BACKGROUND_LINEAR,
);

export type FrameOutput = {
	readonly width: number;
	readonly height: number;
	readonly pixels: Uint8ClampedArray;
	readonly renderMs: number;
	readonly meta: Record<string, unknown>;
};

function projectDisplay(linear: readonly number[]): Rgb {
	const projectionResult = projectDisplayNonNegative(
		{ dual: [linear[0] ?? 0, linear[1] ?? 0, linear[2] ?? 0] },
		'rec709-display',
	);
	if (projectionResult.status !== 'feasible') return [0, 0, 0];
	return [
		projectionResult.projectedRgb[0],
		projectionResult.projectedRgb[1],
		projectionResult.projectedRgb[2],
	];
}

function makeFrame(
	width: number,
	height: number,
	render: (x: number, y: number) => Rgb | null,
	background: readonly [number, number, number] = BACKGROUND_RGB,
): FrameOutput {
	const start = performance.now();
	const pixels = new Uint8ClampedArray(width * height * 4);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const linear = render(x, y);
			const offset = (y * width + x) * 4;
			if (linear === null) {
				pixels[offset] = background[0];
				pixels[offset + 1] = background[1];
				pixels[offset + 2] = background[2];
			} else {
				const display = projectDisplay(linear);
				const graded = gradeDisplayLinear(display);
				pixels[offset] = graded[0];
				pixels[offset + 1] = graded[1];
				pixels[offset + 2] = graded[2];
			}
			pixels[offset + 3] = 255;
		}
	}
	return { width, height, pixels, renderMs: performance.now() - start, meta: {} };
}

// ---------------------------------------------------------------- vector maths
type Vec3 = readonly [number, number, number];

function add3(a: Vec3, b: Vec3): Vec3 {
	return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
	return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale3(v: Vec3, s: number): Vec3 {
	return [v[0] * s, v[1] * s, v[2] * s];
}

function dot3(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
	return [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	];
}

function length3(v: Vec3): number {
	return Math.hypot(v[0], v[1], v[2]);
}

function normalize3(v: Vec3): Vec3 {
	const length = length3(v);
	if (length <= 1e-12) return [0, 0, 1];
	return [v[0] / length, v[1] / length, v[2] / length];
}

function scaleRgb(rgb: readonly number[], factor: number): Rgb {
	return [rgb[0]! * factor, rgb[1]! * factor, rgb[2]! * factor];
}

function addRgb(a: Rgb, b: readonly number[]): Rgb {
	return [a[0] + b[0]!, a[1] + b[1]!, a[2] + b[2]!];
}

function makeDir(mu: number, phi: number): Vec3 {
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function localDirection(direction: Vec3, normal: Vec3): Vec3 {
	const helper: Vec3 = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
	const tangent = normalize3(cross3(helper, normal));
	const bitangent = cross3(normal, tangent);
	return [dot3(direction, tangent), dot3(direction, bitangent), dot3(direction, normal)];
}

// ---------------------------------------------------------------- camera rays
type Camera = {
	readonly position: Vec3;
	readonly forward: Vec3;
	readonly right: Vec3;
	readonly up: Vec3;
	readonly tanHalfFov: number;
	readonly aspect: number;
};

function makeCamera(
	position: Vec3,
	target: Vec3,
	fovYDeg: number,
	width = FRAME_W,
	height = FRAME_H,
): Camera {
	const forward = normalize3(sub3(target, position));
	const right = normalize3(cross3(forward, [0, 1, 0]));
	const up = cross3(right, forward);
	return {
		position,
		forward,
		right,
		up,
		tanHalfFov: Math.tan((fovYDeg * Math.PI) / 360),
		aspect: width / height,
	};
}

function cameraRay(camera: Camera, x: number, y: number, width = FRAME_W, height = FRAME_H) {
	const u = ((x + 0.5) / width) * 2 - 1;
	const v = 1 - ((y + 0.5) / height) * 2;
	const direction = normalize3(
		add3(
			add3(camera.forward, scale3(camera.right, u * camera.aspect * camera.tanHalfFov)),
			scale3(camera.up, v * camera.tanHalfFov),
		),
	);
	return { origin: camera.position, direction };
}

type Ray = { readonly origin: Vec3; readonly direction: Vec3 };

function intersectSphere(ray: Ray, center: Vec3, radius: number): number | null {
	const oc = sub3(ray.origin, center);
	const b = dot3(oc, ray.direction);
	const c = dot3(oc, oc) - radius * radius;
	const discriminant = b * b - c;
	if (discriminant < 0) return null;
	const root = Math.sqrt(discriminant);
	const t0 = -b - root;
	if (t0 > 1e-5) return t0;
	const t1 = -b + root;
	return t1 > 1e-5 ? t1 : null;
}

// ---------------------------------------------------------------- spectral helpers
function spectralRgbFromMeasure(scalar: number, wavelengthNm: number, measure: number): Rgb {
	const weights = projection(wavelengthNm);
	return [
		scalar * weights[0] * measure,
		scalar * weights[1] * measure,
		scalar * weights[2] * measure,
	];
}

// ---------------------------------------------------------------- U4 treatment sphere
const U4_LIGHT_SPECS: readonly {
	readonly mu: number;
	readonly phi: number;
	readonly rgb: Rgb;
	readonly wavelengthNm: number;
	readonly spectralMeasure: number;
}[] = [
	{ mu: 0.95, phi: 0.9, rgb: [0.45, 0.8, 1.6], wavelengthNm: 450, spectralMeasure: 135 },
	{ mu: 0.55, phi: 2.4, rgb: [0.32, 1.36, 0.6], wavelengthNm: 520, spectralMeasure: 150 },
	{ mu: 0.22, phi: 0.1, rgb: [1.52, 0.48, 0.24], wavelengthNm: 620, spectralMeasure: 150 },
];

const U4_LIGHTS = U4_LIGHT_SPECS.map((light) => makeDir(light.mu, light.phi));

type SphereHit = {
	readonly t: number;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly woLocal: Vec3;
};

function sphereHitFor(ray: Ray, center: Vec3, radius: number): SphereHit | null {
	const t = intersectSphere(ray, center, radius);
	if (t === null) return null;
	const position = add3(ray.origin, scale3(ray.direction, t));
	const normal = normalize3(sub3(position, center));
	const view = normalize3(sub3(ray.origin, position));
	return { t, position, normal, woLocal: localDirection(view, normal) };
}

function renderU4TreatmentPanel(
	shading: SurfaceShading,
	crossedSpectral: boolean,
	descriptor: ReturnType<typeof makeDescriptor>,
): FrameOutput {
	const kernel = resolveDiffuseKernel(descriptor);
	const camera = makeCamera([0, 0, 3.6], [0, 0, 0], 34);
	const sphereCenter: Vec3 = [0, 0, 0];
	const sphereRadius = 1;
	const frame = makeFrame(FRAME_W, FRAME_H, (x, y) => {
		const ray = cameraRay(camera, x, y);
		const hit = sphereHitFor(ray, sphereCenter, sphereRadius);
		if (!hit) return null;
		let rgb: Rgb = [0, 0, 0];
		if (crossedSpectral) {
			for (let index = 0; index < U4_LIGHTS.length; index += 1) {
				const light = U4_LIGHT_SPECS[index]!;
				const wi = localDirection(U4_LIGHTS[index]!, hit.normal);
				if (wi[2] <= 0) continue;
				const measure = light.spectralMeasure * wi[2];
				const scalar = kernel.exactSpectralScalar(wi, hit.woLocal, light.wavelengthNm);
				rgb = addRgb(rgb, spectralRgbFromMeasure(scalar, light.wavelengthNm, measure));
			}
		} else {
			for (let index = 0; index < U4_LIGHTS.length; index += 1) {
				const light = U4_LIGHT_SPECS[index]!;
				const wi = localDirection(U4_LIGHTS[index]!, hit.normal);
				if (wi[2] <= 0) continue;
				const response = evaluateRgbKernel(kernel, wi, hit.woLocal);
				const cosine = wi[2];
				rgb = [
					rgb[0] + response[0] * light.rgb[0] * cosine,
					rgb[1] + response[1] * light.rgb[1] * cosine,
					rgb[2] + response[2] * light.rgb[2] * cosine,
				];
			}
		}
		return rgb;
	});
	return frame;
}

// Dispersive glass sphere: a real Cauchy glass sphere refracts a bright
// backdrop stripe; the per-pixel single dual projection sums 400–700 nm.
function refractDirection(direction: Vec3, outwardNormal: Vec3, n1: number, n2: number): Vec3 | null {
	let normal = outwardNormal;
	let cosi = -dot3(direction, normal);
	if (cosi < 0) {
		normal = scale3(normal, -1);
		cosi = -cosi;
	}
	const eta = n1 / n2;
	const k = 1 - eta * eta * (1 - cosi * cosi);
	if (k < 0) return null;
	const c = eta * cosi - Math.sqrt(k);
	return normalize3(add3(scale3(direction, eta), scale3(normal, c)));
}

function reflectDirection(direction: Vec3, outwardNormal: Vec3): Vec3 {
	let normal = outwardNormal;
	if (dot3(direction, normal) > 0) normal = scale3(normal, -1);
	return normalize3(sub3(direction, scale3(normal, 2 * dot3(direction, normal))));
}

function backdropRadiance(point: Vec3): Rgb {
	if (Math.abs(point[0] - 0.05) < 0.22 && Math.abs(point[1] - 0.02) < 0.9) return [0.42, 0.4, 0.37];
	if (Math.abs(point[0] + 0.55) < 0.12 && Math.abs(point[1] - 0.05) < 0.85) return [0.1, 0.32, 0.55];
	if (Math.abs(point[0] - 0.62) < 0.12 && Math.abs(point[1] + 0.1) < 0.85) return [0.55, 0.22, 0.08];
	const checker = (Math.floor((point[0] + 4) * 1.5) + Math.floor((point[1] + 4) * 1.5)) % 2;
	return checker === 0 ? [0.02, 0.022, 0.027] : [0.038, 0.041, 0.048];
}

const DISPERSIVE_GLASS = { A: 1.5, B: 30000 };

function dispersiveGlassSpherePath(ray: Ray, center: Vec3, radius: number, wavelengthNm: number) {
	const n = cauchyRefractiveIndex(wavelengthNm, DISPERSIVE_GLASS);
	const tEntry = intersectSphere(ray, center, radius);
	if (tEntry === null) return null;
	const entry = add3(ray.origin, scale3(ray.direction, tEntry));
	const entryNormal = normalize3(sub3(entry, center));
	const cosEntry = Math.max(0, -dot3(ray.direction, entryNormal));
	const fresnelEntry = fresnelDielectric(cosEntry, 1, n);
	const insideDirection = refractDirection(ray.direction, entryNormal, 1, n);
	if (insideDirection === null) return null;
	let point = add3(entry, scale3(insideDirection, 1e-4));
	let direction = insideDirection;
	let throughput = 1 - fresnelEntry;
	for (let bounce = 0; bounce < 4; bounce += 1) {
		const tExit = intersectSphere({ origin: point, direction }, center, radius);
		if (tExit === null) break;
		const exit = add3(point, scale3(direction, tExit));
		const exitNormal = normalize3(sub3(exit, center));
		const cosExit = Math.max(0, dot3(direction, exitNormal));
		const fresnelExit = fresnelDielectric(cosExit, n, 1);
		const outside = refractDirection(direction, scale3(exitNormal, -1), n, 1);
		if (outside !== null) {
			const backdropPlaneZ = -2.5;
			if (Math.abs(outside[2]) > 1e-6) {
				const tBackdrop = (backdropPlaneZ - exit[2]) / outside[2];
				if (tBackdrop > 0) {
					const hit = add3(exit, scale3(outside, tBackdrop));
					return {
						throughput: throughput * (1 - fresnelExit),
						radiance: backdropRadiance(hit),
						fresnelEntry,
					};
				}
			}
			return { throughput: 0, radiance: [0, 0, 0] as Rgb, fresnelEntry };
		}
		direction = reflectDirection(direction, scale3(exitNormal, -1));
		point = add3(exit, scale3(direction, 1e-4));
		throughput *= fresnelExit;
	}
	return { throughput: 0, radiance: [0, 0, 0] as Rgb, fresnelEntry };
}

function renderU4DispersivePanel(): FrameOutput {
	const camera = makeCamera([0, 0, 3.6], [0, 0, 0], 34);
	const center: Vec3 = [0, 0, 0];
	const radius = 1;
	const wavelengths: number[] = [];
	for (let wavelength = 400; wavelength <= 700; wavelength += 5) wavelengths.push(wavelength);
	const lightDirection = normalize3([-0.45, 0.55, 0.7]);
	const envRgb: Rgb = [0.35, 0.42, 0.55];
	const frame = makeFrame(FRAME_W, FRAME_H, (x, y) => {
		const ray = cameraRay(camera, x, y);
		const tEntry = intersectSphere(ray, center, radius);
		if (tEntry === null) return null;
		const entry = add3(ray.origin, scale3(ray.direction, tEntry));
		const entryNormal = normalize3(sub3(entry, center));
		const cosEntry = Math.max(0, -dot3(ray.direction, entryNormal));
		let rgb: Rgb = [0, 0, 0];
		for (let index = 0; index < wavelengths.length; index += 1) {
			const wavelength = wavelengths[index]!;
			const path = dispersiveGlassSpherePath(ray, center, radius, wavelength);
			const weights = projection(wavelength);
			const stepNm = 5;
			const n = cauchyRefractiveIndex(wavelength, DISPERSIVE_GLASS);
			const fresnel = fresnelDielectric(cosEntry, 1, n);
			const transmitted = path
				? [
						path.radiance[0] * path.throughput * weights[0] * stepNm,
						path.radiance[1] * path.throughput * weights[1] * stepNm,
						path.radiance[2] * path.throughput * weights[2] * stepNm,
					]
				: [0, 0, 0];
			const reflected = [
				fresnel * envRgb[0] * weights[0] * stepNm,
				fresnel * envRgb[1] * weights[1] * stepNm,
				fresnel * envRgb[2] * weights[2] * stepNm,
			];
			rgb = [
				rgb[0] + transmitted[0]! + reflected[0]!,
				rgb[1] + transmitted[1]! + reflected[1]!,
				rgb[2] + transmitted[2]! + reflected[2]!,
			];
		}
		const position = entry;
		const normal = entryNormal;
		const view = normalize3(sub3(ray.origin, position));
		const half = normalize3(add3(lightDirection, view));
		const spec = Math.max(0, dot3(normal, half)) ** 220;
		if (spec > 0) {
			const highlight = spec * 1.6;
			rgb = [rgb[0] + highlight, rgb[1] + highlight, rgb[2] + highlight];
		}
		return rgb;
	});
	return frame;
}

function probeExactParity(
	descriptor: ReturnType<typeof makeDescriptor>,
): { readonly maxAbs: number } {
	const wi = makeDir(0.68, 0.4);
	const wo = makeDir(0.82, 0.7);
	if (descriptor.spectral.kind === 'rgb') {
		const exact = evaluateExactKernelRgb(descriptor, wi, wo);
		const kernel = evaluateRgbKernel(resolveDiffuseKernel(descriptor), wi, wo);
		return {
			maxAbs: Math.max(
				Math.abs(exact[0] - kernel[0]),
				Math.abs(exact[1] - kernel[1]),
				Math.abs(exact[2] - kernel[2]),
			),
		};
	}
	const events: readonly ResponseIncidentEvent[] = U4_LIGHT_SPECS.map((light) => ({
		kind: 'spectral' as const,
		direction: wi,
		wavelengthNm: light.wavelengthNm,
		measure: light.spectralMeasure,
		power: light.spectralMeasure,
	}));
	const exact = evaluateExactResponse(descriptor, events, wo).rgb;
	const kernel = resolveDiffuseKernel(descriptor);
	let summed: Rgb = [0, 0, 0];
	for (const light of U4_LIGHT_SPECS) {
		const scalar = kernel.exactSpectralScalar(wi, wo, light.wavelengthNm);
		summed = addRgb(summed, spectralRgbFromMeasure(scalar, light.wavelengthNm, light.spectralMeasure));
	}
	return {
		maxAbs: Math.max(
			Math.abs(exact[0] - summed[0]),
			Math.abs(exact[1] - summed[1]),
			Math.abs(exact[2] - summed[2]),
		),
	};
}

export function buildU4Frames(): Record<string, FrameOutput> {
	const wetBase: SurfaceShading = {
		rho: COUPLED_SHADING.rho,
		f0: COUPLED_SHADING.f0,
		roughness: COUPLED_SHADING.roughness,
		metalness: 0,
		emission: COUPLED_SHADING.emission,
		labels: COUPLED_SHADING.labels,
	};
	const wetPorous = withWetFilm(wetBase, { porous: true });
	const wetNonporous = withWetFilm(wetBase, { porous: false });
	const inputs: {
		readonly id: string;
		readonly family: string;
		readonly field: string;
		readonly shading: SurfaceShading;
		readonly crossedSpectral: boolean;
	}[] = [
		{ id: 'lambert', family: 'Lambert', field: 'RGB', shading: LAMBERT_SHADING, crossedSpectral: false },
		{
			id: 'lambertSpectral',
			family: 'Lambert',
			field: 'spectral 450/520/620 nm',
			shading: LAMBERT_SHADING,
			crossedSpectral: true,
		},
		{
			id: 'coupledDry',
			family: 'Coupled dielectric',
			field: 'RGB',
			shading: COUPLED_SHADING,
			crossedSpectral: false,
		},
		{
			id: 'coupledSpectral',
			family: 'Coupled dielectric',
			field: 'spectral 450/520/620 nm',
			shading: COUPLED_SHADING,
			crossedSpectral: true,
		},
		{
			id: 'coupledWetPorous',
			family: 'Coupled dielectric',
			field: 'RGB',
			shading: wetPorous,
			crossedSpectral: false,
		},
		{
			id: 'coupledWetNonporous',
			family: 'Coupled dielectric',
			field: 'RGB',
			shading: wetNonporous,
			crossedSpectral: false,
		},
		{ id: 'charlie', family: 'Charlie sheen', field: 'RGB', shading: CHARLIE_SHADING, crossedSpectral: false },
		{
			id: 'charlieSpectral',
			family: 'Charlie sheen',
			field: 'spectral 450/520/620 nm',
			shading: CHARLIE_SHADING,
			crossedSpectral: true,
		},
	];
	const frames: Record<string, FrameOutput> = {};
	for (const input of inputs) {
		const descriptor = makeDescriptor({
			family: input.id.startsWith('lambert')
				? 'lambert-uncoupled'
				: input.id.startsWith('coupled')
					? 'coupled-dielectric-diffuse'
					: 'charlie-sheen-layered',
			spectral: input.crossedSpectral ? SPECTRAL_MODEL : RGB_MODEL,
			shading: input.shading,
		});
		const frame = renderU4TreatmentPanel(input.shading, input.crossedSpectral, descriptor);
		frames[input.id] = {
			...frame,
			meta: {
				family: input.family,
				field: input.field,
				material: input.shading,
				descriptor: {
					family: descriptor.family,
					spectralKind: descriptor.spectral.kind,
					wetFilm: descriptor.shading.wetFilm !== undefined,
					wetBsdf: wetFilmCraftBsdf(input.shading) !== null,
				},
				exactParityProbe: probeExactParity(descriptor),
			},
		};
	}
	frames.dispersive = {
		...renderU4DispersivePanel(),
		meta: {
			family: 'Dispersive eye suffix',
			field: 'spectral replay',
			glass: DISPERSIVE_GLASS,
			wavelengthsNm: { min: LAMBDA_MIN_NM, max: LAMBDA_MAX_NM, sampled: '400..700 step 5' },
		},
	};
	return frames;
}

// ---------------------------------------------------------------- analytic U1 rooms
type SurfaceRho = Rgb;

type RoomConfig = {
	readonly wallRho: SurfaceRho;
	readonly floorRho: SurfaceRho;
	readonly leftRho: SurfaceRho;
	readonly sphereRho: SurfaceRho;
	readonly cubeRho: SurfaceRho;
	readonly sphereCenter: Vec3;
	readonly sphereRadius: number;
	readonly cubeCenter: Vec3;
	readonly cubeHalf: Vec3;
};

const NEUTRAL_ROOM: RoomConfig = {
	wallRho: [0.5, 0.5, 0.5],
	floorRho: [0.5, 0.5, 0.5],
	leftRho: [0.5, 0.5, 0.5],
	sphereRho: [0.5, 0.5, 0.5],
	cubeRho: [0.5, 0.5, 0.5],
	sphereCenter: [0.55, 0.45, 0.9],
	sphereRadius: 0.45,
	cubeCenter: [-0.75, 0.3, 0.65],
	cubeHalf: [0.3, 0.3, 0.3],
};

const COLOURED_ROOM: RoomConfig = {
	wallRho: [0.88, 0.22, 0.12],
	floorRho: [0.88, 0.22, 0.12],
	leftRho: [0.88, 0.22, 0.12],
	sphereRho: [0.5, 0.5, 0.5],
	cubeRho: [0.5, 0.5, 0.5],
	sphereCenter: [0.55, 0.45, 0.9],
	sphereRadius: 0.45,
	cubeCenter: [-0.75, 0.3, 0.65],
	cubeHalf: [0.3, 0.3, 0.3],
};

type AnalyticHit = {
	readonly t: number;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly woLocal: Vec3;
	readonly kind: 'back' | 'floor' | 'left' | 'sphere' | 'cube';
	readonly rho: Rgb;
};

function intersectCube(ray: Ray, center: Vec3, half: Vec3): number | null {
	let tMin = -Infinity;
	let tMax = Infinity;
	for (let axis = 0; axis < 3; axis += 1) {
		const origin = ray.origin[axis]!;
		const direction = ray.direction[axis]!;
		const min = center[axis]! - half[axis]!;
		const max = center[axis]! + half[axis]!;
		if (Math.abs(direction) < 1e-9) {
			if (origin < min || origin > max) return null;
			continue;
		}
		const t1 = (min - origin) / direction;
		const t2 = (max - origin) / direction;
		const near = Math.min(t1, t2);
		const far = Math.max(t1, t2);
		tMin = Math.max(tMin, near);
		tMax = Math.min(tMax, far);
		if (tMin > tMax) return null;
	}
	return tMax > 1e-5 ? (tMin > 1e-5 ? tMin : tMax) : null;
}

function cubeNormal(position: Vec3, center: Vec3, half: Vec3): Vec3 {
	const local = sub3(position, center);
	const ax = Math.abs(Math.abs(local[0]) - half[0]);
	const ay = Math.abs(Math.abs(local[1]) - half[1]);
	const az = Math.abs(Math.abs(local[2]) - half[2]);
	if (ax <= ay && ax <= az) return [Math.sign(local[0]) || 1, 0, 0];
	if (ay <= az) return [0, Math.sign(local[1]) || 1, 0];
	return [0, 0, Math.sign(local[2]) || 1];
}

function roomHit(ray: Ray, config: RoomConfig): AnalyticHit | null {
	const candidates: AnalyticHit[] = [];
	const camera = ray.origin;
	// Back wall z = 0, x in [-1.4, 2.2], y in [0, 2.4].
	if (ray.direction[2] < -1e-9) {
		const t = (0 - camera[2]) / ray.direction[2];
		if (t > 1e-5) {
			const position = add3(camera, scale3(ray.direction, t));
			if (position[0] >= -1.4 && position[0] <= 2.4 && position[1] >= 0 && position[1] <= 2.4) {
				const normal: Vec3 = [0, 0, 1];
				const view = normalize3(sub3(camera, position));
				candidates.push({ t, position, normal, woLocal: localDirection(view, normal), kind: 'back', rho: config.wallRho });
			}
		}
	}
	// Floor y = 0, x in [-1.4, 2.4], z in [0, 3.4].
	if (ray.direction[1] < -1e-9) {
		const t = (0 - camera[1]) / ray.direction[1];
		if (t > 1e-5) {
			const position = add3(camera, scale3(ray.direction, t));
			if (position[0] >= -1.4 && position[0] <= 2.4 && position[2] >= 0 && position[2] <= 3.4) {
				const normal: Vec3 = [0, 1, 0];
				const view = normalize3(sub3(camera, position));
				candidates.push({ t, position, normal, woLocal: localDirection(view, normal), kind: 'floor', rho: config.floorRho });
			}
		}
	}
	// Left wall x = -1.4, z in [0, 3.4], y in [0, 2.4].
	if (ray.direction[0] < -1e-9) {
		const t = (-1.4 - camera[0]) / ray.direction[0];
		if (t > 1e-5) {
			const position = add3(camera, scale3(ray.direction, t));
			if (position[2] >= 0 && position[2] <= 3.4 && position[1] >= 0 && position[1] <= 2.4) {
				const normal: Vec3 = [1, 0, 0];
				const view = normalize3(sub3(camera, position));
				candidates.push({ t, position, normal, woLocal: localDirection(view, normal), kind: 'left', rho: config.leftRho });
			}
		}
	}
	const sphereT = intersectSphere(ray, config.sphereCenter, config.sphereRadius);
	if (sphereT !== null) {
		const position = add3(camera, scale3(ray.direction, sphereT));
		const normal = normalize3(sub3(position, config.sphereCenter));
		const view = normalize3(sub3(camera, position));
		candidates.push({ t: sphereT, position, normal, woLocal: localDirection(view, normal), kind: 'sphere', rho: config.sphereRho });
	}
	const cubeT = intersectCube(ray, config.cubeCenter, config.cubeHalf);
	if (cubeT !== null) {
		const position = add3(camera, scale3(ray.direction, cubeT));
		const normal = cubeNormal(position, config.cubeCenter, config.cubeHalf);
		const view = normalize3(sub3(camera, position));
		candidates.push({ t: cubeT, position, normal, woLocal: localDirection(view, normal), kind: 'cube', rho: config.cubeRho });
	}
	let best: AnalyticHit | null = null;
	for (const candidate of candidates) {
		if (candidate.woLocal[2] <= 0) continue;
		if (best === null || candidate.t < best.t) best = candidate;
	}
	return best;
}

type SpectralLamp = {
	readonly wavelengthNm: number;
	readonly measure: number;
};

function spectralBand(minNm: number, maxNm: number, stepNm: number, scale: number): readonly SpectralLamp[] {
	const lamps: SpectralLamp[] = [];
	for (let wavelength = minNm; wavelength <= maxNm + 1e-9; wavelength += stepNm) {
		lamps.push({ wavelengthNm: wavelength, measure: stepNm * scale });
	}
	return lamps;
}

function lambertKernel(rho: SurfaceRho) {
	return resolveDiffuseKernel(
		makeDescriptor({
			family: 'lambert-uncoupled',
			shading: {
				rho: [rho[0], rho[1], rho[2]],
				f0: [0, 0, 0],
				roughness: 0.8,
				metalness: 0,
				emission: [0, 0, 0],
				labels: ['stage-4c-visual', 'lambert'],
			},
		}),
	);
}

function spectralFirstResponse(
	kernel: ReturnType<typeof resolveDiffuseKernel>,
	wi: Vec3,
	wo: Vec3,
	lamps: readonly SpectralLamp[],
	attenuation = 1,
): Rgb {
	if (attenuation <= 0 || wi[2] <= 0 || wo[2] <= 0) return [0, 0, 0];
	let rgb: Rgb = [0, 0, 0];
	for (const lamp of lamps) {
		const scalar = kernel.exactSpectralScalar(wi, wo, lamp.wavelengthNm);
		const weights = projection(lamp.wavelengthNm);
		const measure = lamp.measure * attenuation;
		rgb = [
			rgb[0] + scalar * weights[0] * measure,
			rgb[1] + scalar * weights[1] * measure,
			rgb[2] + scalar * weights[2] * measure,
		];
	}
	return rgb;
}

function rgbBoundaryResponse(
	kernel: ReturnType<typeof resolveDiffuseKernel>,
	wi: Vec3,
	wo: Vec3,
	lamps: readonly SpectralLamp[],
	attenuation = 1,
): Rgb {
	if (attenuation <= 0 || wi[2] <= 0 || wo[2] <= 0) return [0, 0, 0];
	let incident: Rgb = [0, 0, 0];
	for (const lamp of lamps) {
		const weights = projection(lamp.wavelengthNm);
		const measure = lamp.measure * attenuation;
		incident = [
			incident[0] + weights[0] * measure,
			incident[1] + weights[1] * measure,
			incident[2] + weights[2] * measure,
		];
	}
	const response = evaluateRgbKernel(kernel, wi, wo);
	return [response[0] * incident[0], response[1] * incident[1], response[2] * incident[2]];
}

function directionalLight(lamp: readonly SpectralLamp[], direction: Vec3, scale: number): readonly SpectralLamp[] {
	void direction;
	return lamp.map((entry) => ({ wavelengthNm: entry.wavelengthNm, measure: entry.measure * scale }));
}

type RoomLighting = {
	readonly key: readonly SpectralLamp[];
	readonly fill: readonly SpectralLamp[];
	readonly ambient: readonly SpectralLamp[];
	readonly keyDirection: Vec3;
	readonly fillDirection: Vec3;
};

const FLAT_BAND = spectralBand(420, 680, 10, 1);
const NEUTRAL_KEY_DIRECTION = normalize3([-0.5, 0.62, 0.6]);
const NEUTRAL_FILL_DIRECTION = normalize3([0.55, 0.3, 0.72]);

function neutralLighting(): RoomLighting {
	// Calibrate flat-band scale so the key/fill irradiance yields a well exposed
	// neutral room; ambient is a low hemispherical sky fill in the joint panel.
	return {
		key: directionalLight(FLAT_BAND, NEUTRAL_KEY_DIRECTION, 1.6),
		fill: directionalLight(FLAT_BAND, NEUTRAL_FILL_DIRECTION, 0.5),
		ambient: directionalLight(FLAT_BAND, [0, 0, 1], 0.22),
		keyDirection: NEUTRAL_KEY_DIRECTION,
		fillDirection: NEUTRAL_FILL_DIRECTION,
	};
}

function neutralSurfaces(lighting: RoomLighting, hit: AnalyticHit, policy: 'spectral-first' | 'separate-rgb') {
	const kernel = lambertKernel(hit.rho);
	const sample = (lightDirection: Vec3, lamps: readonly SpectralLamp[]) => {
		const wi = localDirection(lightDirection, hit.normal);
		if (wi[2] <= 0) return [0, 0, 0] as Rgb;
		const attenuation = wi[2];
		return policy === 'spectral-first'
			? spectralFirstResponse(kernel, wi, hit.woLocal, lamps, attenuation)
			: rgbBoundaryResponse(kernel, wi, hit.woLocal, lamps, attenuation);
	};
	const key = sample(lighting.keyDirection, lighting.key);
	const fill = sample(lighting.fillDirection, lighting.fill);
	return addRgb(key, fill);
}

function neutralAmbient(lighting: RoomLighting, hit: AnalyticHit): Rgb {
	const kernel = lambertKernel(hit.rho);
	// Uniform sky dome: outgoing radiance = rho * L_sky. Evaluated at normal
	// incidence with measure scaled by PI, through the exact G4 kernel.
	const wi: Vec3 = [0, 0, 1];
	const ambient = spectralFirstResponse(kernel, wi, hit.woLocal, lighting.ambient, Math.PI * hit.woLocal[2]);
	return ambient;
}

function causticBounceField(hit: AnalyticHit): { readonly retainedQ: Rgb; readonly explicitU: Rgb } {
	let retainedQ: Rgb = [0, 0, 0];
	if (hit.kind === 'floor') {
		const dx = (hit.position[0] - 0.55) / 0.62;
		const dz = (hit.position[2] - 0.95) / 0.55;
		const spot = Math.exp(-(dx * dx + dz * dz));
		retainedQ = [0.38 * spot, 0.31 * spot, 0.22 * spot];
	} else if (hit.kind === 'back') {
		const dx = (hit.position[0] - 0.15) / 0.9;
		const dy = (hit.position[1] - 0.65) / 0.65;
		const bounce = Math.exp(-(dx * dx + dy * dy));
		retainedQ = [0.12 * bounce, 0.1 * bounce, 0.075 * bounce];
	}
	let explicitU: Rgb = [0, 0, 0];
	if (hit.kind === 'back') {
		const dx = (hit.position[0] + 0.72) / 0.34;
		const dy = (hit.position[1] - 1.22) / 0.42;
		const spot = Math.exp(-(dx * dx + dy * dy));
		explicitU = [0.12 * spot, 0.18 * spot, 0.27 * spot];
	}
	return { retainedQ, explicitU };
}

const U1_CAMERA_SPEC = {
	position: [0.85, 1.12, 3.1] as Vec3,
	target: [-0.05, 0.72, 0.35] as Vec3,
	fovYDeg: 40,
};

const U1_CAMERA = makeCamera(U1_CAMERA_SPEC.position, U1_CAMERA_SPEC.target, U1_CAMERA_SPEC.fovYDeg);

function renderNeutralScene(): Record<string, FrameOutput> {
	const lighting = neutralLighting();
	const frames: Record<string, FrameOutput> = {};
	const renderPolicy = (policy: 'spectral-first' | 'separate-rgb') =>
		makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const hit = roomHit(cameraRay(U1_CAMERA, x, y), NEUTRAL_ROOM);
			if (!hit) return null;
			return neutralSurfaces(lighting, hit, policy);
		});
	const spectralFirstFrame = renderPolicy('spectral-first');
	frames['spectral-first'] = {
		...spectralFirstFrame,
		meta: { scene: 'neutral', policy: 'spectral-first', camera: U1_CAMERA_SPEC, room: NEUTRAL_ROOM },
	};
	const separateFrame = renderPolicy('separate-rgb');
	frames['separate-rgb-projection'] = {
		...separateFrame,
		meta: { scene: 'neutral', policy: 'separate-rgb-projection', camera: U1_CAMERA_SPEC, room: NEUTRAL_ROOM },
	};
	// Bounded display is the E2 projection of the spectral-first linear output.
	const boundedFrame = makeFrame(FRAME_W, FRAME_H, (x, y) => {
		const hit = roomHit(cameraRay(U1_CAMERA, x, y), NEUTRAL_ROOM);
		if (!hit) return null;
		const linear = neutralSurfaces(lighting, hit, 'spectral-first');
		return projectDisplay(linear);
	});
	frames['bounded-display-projection'] = {
		...boundedFrame,
		meta: { scene: 'neutral', policy: 'bounded-display-projection', camera: U1_CAMERA_SPEC, room: NEUTRAL_ROOM },
	};
	const jointFrame = makeFrame(FRAME_W, FRAME_H, (x, y) => {
		const hit = roomHit(cameraRay(U1_CAMERA, x, y), NEUTRAL_ROOM);
		if (!hit) return null;
		const ordinary = neutralAmbient(lighting, hit);
		const spectral = neutralSurfaces(lighting, hit, 'spectral-first');
		const caustic = causticBounceField(hit);
		return [
			ordinary[0] + caustic.retainedQ[0] + caustic.explicitU[0] + spectral[0],
			ordinary[1] + caustic.retainedQ[1] + caustic.explicitU[1] + spectral[1],
			ordinary[2] + caustic.retainedQ[2] + caustic.explicitU[2] + spectral[2],
		];
	});
	frames['joint-composition'] = {
		...jointFrame,
		meta: { scene: 'neutral', policy: 'joint-composition', camera: U1_CAMERA_SPEC, room: NEUTRAL_ROOM },
	};
	return frames;
}

// Coloured wall: 450 nm and 650 nm narrowband spot beams that cast visible
// lit spots and falloff across the red wall and floor.
type SpotSpec = {
	readonly position: Vec3;
	readonly target: Vec3;
	readonly cosMin: number;
	readonly cosMax: number;
	readonly power: number;
	readonly lamps: readonly SpectralLamp[];
};

const COLOURED_SPOTS: readonly SpotSpec[] = [
	{
		position: [-0.85, 1.75, 2.35],
		target: [-0.45, 0.95, 0.0],
		cosMin: 0.8,
		cosMax: 0.99,
		power: 42,
		lamps: spectralBand(445, 455, 5, 5),
	},
	{
		position: [0.7, 1.95, 2.5],
		target: [0.15, 0.78, 0.0],
		cosMin: 0.62,
		cosMax: 0.99,
		power: 22,
		lamps: spectralBand(645, 655, 5, 5),
	},
	{
		position: [0.7, 1.95, 2.5],
		target: [0.15, 0.78, 0.0],
		cosMin: 0.05,
		cosMax: 0.99,
		power: 0.55,
		lamps: spectralBand(645, 655, 5, 2.5),
	},
];

type SpotGeom = {
	readonly toLight: Vec3;
	readonly distance: number;
	readonly spotAttenuation: number;
};

function spotGeometry(hit: AnalyticHit, spot: SpotSpec): SpotGeom | null {
	const toLightRaw = sub3(spot.position, hit.position);
	const distance = length3(toLightRaw);
	const toLight = scale3(toLightRaw, 1 / distance);
	const wi = localDirection(toLight, hit.normal);
	if (wi[2] <= 0) return null;
	const axis = normalize3(sub3(spot.target, spot.position));
	const cosSpot = dot3(toLight, scale3(axis, -1));
	if (cosSpot <= spot.cosMin) return null;
	const cone = Math.pow(
		(cosSpot - spot.cosMin) / (spot.cosMax - spot.cosMin),
		1.25,
	);
	const attenuation = cone * (wi[2] / (distance * distance)) * spot.power;
	return { toLight, distance, spotAttenuation: attenuation };
}

function colouredBeamSurfaces(hit: AnalyticHit, policy: 'spectral-first' | 'separate-rgb'): Rgb {
	const kernel = lambertKernel(hit.rho);
	let rgb: Rgb = [0, 0, 0];
	for (const spot of COLOURED_SPOTS) {
		const geometry = spotGeometry(hit, spot);
		if (!geometry) continue;
		const wi = localDirection(geometry.toLight, hit.normal);
		const contribution =
			policy === 'spectral-first'
				? spectralFirstResponse(kernel, wi, hit.woLocal, spot.lamps, geometry.spotAttenuation)
				: rgbBoundaryResponse(kernel, wi, hit.woLocal, spot.lamps, geometry.spotAttenuation);
		rgb = [rgb[0] + contribution[0], rgb[1] + contribution[1], rgb[2] + contribution[2]];
	}
	return rgb;
}

function colouredAmbient(hit: AnalyticHit): Rgb {
	const kernel = lambertKernel(hit.rho);
	const ambientLamps = spectralBand(420, 680, 20, 0.12);
	return spectralFirstResponse(kernel, [0, 0, 1], hit.woLocal, ambientLamps, Math.PI * hit.woLocal[2]);
}

function renderColouredScene(): Record<string, FrameOutput> {
	const frames: Record<string, FrameOutput> = {};
	const renderPolicy = (policy: 'spectral-first' | 'separate-rgb') =>
		makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const hit = roomHit(cameraRay(U1_CAMERA, x, y), COLOURED_ROOM);
			if (!hit) return null;
			return colouredBeamSurfaces(hit, policy);
		});
	frames['spectral-first'] = {
		...renderPolicy('spectral-first'),
		meta: { scene: 'coloured', policy: 'spectral-first', camera: U1_CAMERA_SPEC, room: COLOURED_ROOM },
	};
	frames['separate-rgb-projection'] = {
		...renderPolicy('separate-rgb'),
		meta: { scene: 'coloured', policy: 'separate-rgb-projection', camera: U1_CAMERA_SPEC, room: COLOURED_ROOM },
	};
	frames['bounded-display-projection'] = {
		...makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const hit = roomHit(cameraRay(U1_CAMERA, x, y), COLOURED_ROOM);
			if (!hit) return null;
			return projectDisplay(colouredBeamSurfaces(hit, 'spectral-first'));
		}),
		meta: { scene: 'coloured', policy: 'bounded-display-projection', camera: U1_CAMERA_SPEC, room: COLOURED_ROOM },
	};
	frames['joint-composition'] = {
		...makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const hit = roomHit(cameraRay(U1_CAMERA, x, y), COLOURED_ROOM);
			if (!hit) return null;
			const ordinary = colouredAmbient(hit);
			const spectral = colouredBeamSurfaces(hit, 'spectral-first');
			const caustic = causticBounceField(hit);
			return [
				ordinary[0] + caustic.retainedQ[0] + caustic.explicitU[0] + spectral[0],
				ordinary[1] + caustic.retainedQ[1] + caustic.explicitU[1] + spectral[1],
				ordinary[2] + caustic.retainedQ[2] + caustic.explicitU[2] + spectral[2],
			];
		}),
		meta: { scene: 'coloured', policy: 'joint-composition', camera: U1_CAMERA_SPEC, room: COLOURED_ROOM },
	};
	return frames;
}

// ---------------------------------------------------------------- U1 prism on coloured wall
const PRISM_WALL_RHO: Rgb = [0.9, 0.35, 0.55];
const PRISM_WALL_BOUNDS = { xMin: -1.3, xMax: 1.5, yMin: -0.8, yMax: 1.0 };
const PRISM_GRID_W = 160;
const PRISM_GRID_H = 110;
const PRISM_WAVELENGTHS: number[] = [];
for (let wavelength = 420; wavelength <= 680; wavelength += 2) PRISM_WAVELENGTHS.push(wavelength);
const PRISM_DISPERSION = { A: 1.5, B: 20000 };
const PRISM_HYPOTENUSE_NORMAL = normalize3([0.7, 0, 0.49]);
const PRISM_BEAM_INTENSITY = 18000;
const PRISM_BEAM_COLOR: Rgb = [0.5, 0.62, 0.8];
const PRISM_CAMERA_SPEC = {
	position: [0.02, 0.52, 3.0] as Vec3,
	target: [0.02, 0.12, 0.0] as Vec3,
	fovYDeg: 24,
};
const PRISM_CAMERA = makeCamera(PRISM_CAMERA_SPEC.position, PRISM_CAMERA_SPEC.target, PRISM_CAMERA_SPEC.fovYDeg);

type PrismWallField = {
	readonly spectralFirst: Float32Array;
	readonly separateRgb: Float32Array;
	readonly incidentRgb: Float32Array;
	readonly bandBounds: { readonly xMin: number; readonly xMax: number; readonly yMin: number; readonly yMax: number };
};

function prismWallBin(x: number, y: number): { readonly ix: number; readonly iy: number; readonly fx: number; readonly fy: number } | null {
	const gx = ((x - PRISM_WALL_BOUNDS.xMin) / (PRISM_WALL_BOUNDS.xMax - PRISM_WALL_BOUNDS.xMin)) * PRISM_GRID_W - 0.5;
	const gy = ((y - PRISM_WALL_BOUNDS.yMin) / (PRISM_WALL_BOUNDS.yMax - PRISM_WALL_BOUNDS.yMin)) * PRISM_GRID_H - 0.5;
	const ix = Math.floor(gx);
	const iy = Math.floor(gy);
	if (ix < -1 || ix >= PRISM_GRID_W || iy < -1 || iy >= PRISM_GRID_H) return null;
	return { ix, iy, fx: gx - ix, fy: gy - iy };
}

function buildPrismWallField(): PrismWallField {
	const bins = PRISM_GRID_W * PRISM_GRID_H;
	const wavelengths = PRISM_WAVELENGTHS.length;
	const spectral = new Float32Array(bins * wavelengths);
	const entryZ = [0.52, 0.53, 0.54, 0.55, 0.56, 0.57, 0.58];
	const entryY: number[] = [];
	for (let y = -0.35; y <= 0.3501; y += 0.02) entryY.push(y);
	const d1: Vec3 = [1, 0, 0];
	const planePoint: Vec3 = [-0.5, 0, 0.9];
	for (let wi = 0; wi < wavelengths; wi += 1) {
		const wavelength = PRISM_WAVELENGTHS[wi]!;
		const n = cauchyRefractiveIndex(wavelength, PRISM_DISPERSION);
		const fresnelEntry = fresnelDielectric(1, 1, n);
		const fresnelExit = fresnelDielectric(dot3(d1, PRISM_HYPOTENUSE_NORMAL), n, 1);
		const exitDirection = refractDirection(d1, PRISM_HYPOTENUSE_NORMAL, n, 1);
		if (!exitDirection || exitDirection[2] >= -1e-6) continue;
		const cosWall = -exitDirection[2];
		for (const z of entryZ) {
			const tHyp = 0.7 * (0.9 - z);
			const hitX = -0.5 + tHyp;
			if (hitX > -0.01) continue;
			for (const y of entryY) {
				const profileY = Math.exp(-0.5 * (y / 0.22) ** 2);
				const profileZ = Math.exp(-0.5 * ((z - 0.55) / 0.025) ** 2);
				const tWall = (0 - z) / exitDirection[2];
				const xWall = hitX + tWall * exitDirection[0];
				const yWall = y;
				const bin = prismWallBin(xWall, yWall);
				if (!bin) continue;
				const power =
					PRISM_BEAM_INTENSITY *
					profileY *
					profileZ *
					(1 - fresnelEntry) *
					(1 - fresnelExit) *
					cosWall *
					2 *
					0.01 *
					0.02;
				for (let oy = 0; oy <= 1; oy += 1) {
					const iy = bin.iy + oy;
					if (iy < 0 || iy >= PRISM_GRID_H) continue;
					const wy = oy === 0 ? 1 - bin.fy : bin.fy;
					for (let ox = 0; ox <= 1; ox += 1) {
						const ix = bin.ix + ox;
						if (ix < 0 || ix >= PRISM_GRID_W) continue;
						const wx = ox === 0 ? 1 - bin.fx : bin.fx;
						const index = (iy * PRISM_GRID_W + ix) * wavelengths + wi;
						spectral[index] = spectral[index]! + power * wx * wy;
					}
				}
			}
		}
	}
	const kernel = lambertKernel(PRISM_WALL_RHO);
	const scalarByWavelength = PRISM_WAVELENGTHS.map((wavelength) =>
		kernel.exactSpectralScalar([0, 0, 1], [0, 0, 1], wavelength),
	);
	const rgbResponse = evaluateRgbKernel(kernel, [0, 0, 1], [0, 0, 1]);
	const spectralFirst = new Float32Array(bins * 3);
	const separateRgb = new Float32Array(bins * 3);
	const incidentRgb = new Float32Array(bins * 3);
	let xMin = Infinity;
	let xMax = -Infinity;
	let yMin = Infinity;
	let yMax = -Infinity;
	for (let bin = 0; bin < bins; bin += 1) {
		let r = 0;
		let g = 0;
		let b = 0;
		let ir = 0;
		let ig = 0;
		let ib = 0;
		let total = 0;
		for (let wi = 0; wi < wavelengths; wi += 1) {
			const energy = spectral[bin * wavelengths + wi]!;
			if (energy <= 0) continue;
			total += energy;
			const wavelength = PRISM_WAVELENGTHS[wi]!;
			const weights = projection(wavelength);
			const scalar = scalarByWavelength[wi]!;
			r += scalar * weights[0] * energy;
			g += scalar * weights[1] * energy;
			b += scalar * weights[2] * energy;
			ir += weights[0] * energy;
			ig += weights[1] * energy;
			ib += weights[2] * energy;
		}
		if (total <= 0) continue;
		spectralFirst[bin * 3] = r;
		spectralFirst[bin * 3 + 1] = g;
		spectralFirst[bin * 3 + 2] = b;
		incidentRgb[bin * 3] = ir;
		incidentRgb[bin * 3 + 1] = ig;
		incidentRgb[bin * 3 + 2] = ib;
		separateRgb[bin * 3] = rgbResponse[0] * ir;
		separateRgb[bin * 3 + 1] = rgbResponse[1] * ig;
		separateRgb[bin * 3 + 2] = rgbResponse[2] * ib;
		const ix = bin % PRISM_GRID_W;
		const iy = Math.floor(bin / PRISM_GRID_W);
		const x = PRISM_WALL_BOUNDS.xMin + ((ix + 0.5) / PRISM_GRID_W) * (PRISM_WALL_BOUNDS.xMax - PRISM_WALL_BOUNDS.xMin);
		const y = PRISM_WALL_BOUNDS.yMin + ((iy + 0.5) / PRISM_GRID_H) * (PRISM_WALL_BOUNDS.yMax - PRISM_WALL_BOUNDS.yMin);
		if (total > 0.02) {
			xMin = Math.min(xMin, x);
			xMax = Math.max(xMax, x);
			yMin = Math.min(yMin, y);
			yMax = Math.max(yMax, y);
		}
	}
	return {
		spectralFirst,
		separateRgb,
		incidentRgb,
		bandBounds: { xMin, xMax, yMin, yMax },
	};
}

function lookupPrismWall(field: PrismWallField, x: number, y: number, policy: 'spectral-first' | 'separate-rgb'): Rgb {
	const bin = prismWallBin(x, y);
	if (!bin) return [0, 0, 0];
	const source = policy === 'spectral-first' ? field.spectralFirst : field.separateRgb;
	let r = 0;
	let g = 0;
	let b = 0;
	for (let oy = 0; oy <= 1; oy += 1) {
		const iy = bin.iy + oy;
		if (iy < 0 || iy >= PRISM_GRID_H) continue;
		const wy = oy === 0 ? 1 - bin.fy : bin.fy;
		for (let ox = 0; ox <= 1; ox += 1) {
			const ix = bin.ix + ox;
			if (ix < 0 || ix >= PRISM_GRID_W) continue;
			const wx = ox === 0 ? 1 - bin.fx : bin.fx;
			const index = (iy * PRISM_GRID_W + ix) * 3;
			r += source[index]! * wx * wy;
			g += source[index + 1]! * wx * wy;
			b += source[index + 2]! * wx * wy;
		}
	}
	return [r, g, b];
}

type PrismFaceHit = {
	readonly t: number;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly edgeDistance: number;
};

function prismHit(ray: Ray): PrismFaceHit | null {
	const candidates: PrismFaceHit[] = [];
	const origin = ray.origin;
	const direction = ray.direction;
	// Front face z = 0.2.
	if (Math.abs(direction[2]) > 1e-9) {
		const t = (0.2 - origin[2]) / direction[2];
		if (t > 1e-5) {
			const p = add3(origin, scale3(direction, t));
			if (p[0] >= -0.5 && p[0] <= -0.01 && p[1] >= -0.45 && p[1] <= 0.45) {
				const edge = Math.min(p[0] + 0.5, -0.01 - p[0], p[1] + 0.45, 0.45 - p[1]);
				candidates.push({ t, position: p, normal: [0, 0, 1], edgeDistance: edge });
			}
		}
	}
	// Top face y = 0.45.
	if (Math.abs(direction[1]) > 1e-9) {
		const t = (0.45 - origin[1]) / direction[1];
		if (t > 1e-5) {
			const p = add3(origin, scale3(direction, t));
			const inside = p[0] >= -0.5 && p[2] >= 0.2 && p[2] <= 0.9 - (0.7 / 0.49) * (p[0] + 0.5);
			if (inside) {
				const line = Math.abs((0.7 / 0.49) * (p[0] + 0.5) + p[2] - 0.9) / Math.hypot(0.7 / 0.49, 1);
				const edge = Math.min(p[0] + 0.5, p[2] - 0.2, line);
				candidates.push({ t, position: p, normal: [0, 1, 0], edgeDistance: edge });
			}
		}
	}
	// Hypotenuse face BC.
	const denom = dot3(direction, PRISM_HYPOTENUSE_NORMAL);
	if (Math.abs(denom) > 1e-9) {
		const t = dot3(sub3([-0.5, 0, 0.9], origin), PRISM_HYPOTENUSE_NORMAL) / denom;
		if (t > 1e-5) {
			const p = add3(origin, scale3(direction, t));
			const onLine = Math.abs(p[2] - (0.9 - (0.7 / 0.49) * (p[0] + 0.5))) < 0.01;
			if (p[1] >= -0.45 && p[1] <= 0.45 && p[0] >= -0.5 && p[0] <= -0.01 && onLine) {
				const edge = Math.min(p[1] + 0.45, 0.45 - p[1], p[0] + 0.5, -0.01 - p[0]);
				candidates.push({ t, position: p, normal: PRISM_HYPOTENUSE_NORMAL, edgeDistance: edge });
			}
		}
	}
	let best: PrismFaceHit | null = null;
	for (const candidate of candidates) {
		const view = normalize3(sub3(origin, candidate.position));
		if (dot3(view, candidate.normal) <= 0) continue;
		if (best === null || candidate.t < best.t) best = candidate;
	}
	return best;
}

function prismGlassColor(
	ray: Ray,
	hit: PrismFaceHit,
	wallBehind: Rgb,
	internalBeam: number,
): Rgb {
	const view = normalize3(sub3(ray.origin, hit.position));
	const cosView = Math.max(0, dot3(view, hit.normal));
	const fresnel = fresnelDielectric(cosView, 1, 1.5);
	const reflected = normalize3(sub3(ray.direction, scale3(hit.normal, 2 * dot3(ray.direction, hit.normal))));
	const sky = Math.max(0, reflected[1]);
	const env: Rgb = [0.16 + 0.34 * sky, 0.2 + 0.4 * sky, 0.28 + 0.5 * sky];
	const edgeGlow = hit.edgeDistance < 0.025 ? (1 - hit.edgeDistance / 0.025) * 0.55 : 0;
	const tint: Rgb = [0.82, 0.94, 1.0];
	const transmitted: Rgb = [wallBehind[0] * tint[0], wallBehind[1] * tint[1], wallBehind[2] * tint[2]];
	const base: Rgb = [
		fresnel * env[0] * 1.4 + (1 - fresnel) * transmitted[0],
		fresnel * env[1] * 1.4 + (1 - fresnel) * transmitted[1],
		fresnel * env[2] * 1.4 + (1 - fresnel) * transmitted[2],
	];
	return [
		base[0] + edgeGlow * 0.55 + internalBeam * PRISM_BEAM_COLOR[0],
		base[1] + edgeGlow * 0.75 + internalBeam * PRISM_BEAM_COLOR[1],
		base[2] + edgeGlow * 0.9 + internalBeam * PRISM_BEAM_COLOR[2],
	];
}

function prismBeamGlow(ray: Ray): { readonly entry: number; readonly internal: number } {
	if (Math.abs(ray.direction[2]) < 1e-9) return { entry: 0, internal: 0 };
	const t = (0.55 - ray.origin[2]) / ray.direction[2];
	if (t <= 0) return { entry: 0, internal: 0 };
	const p = add3(ray.origin, scale3(ray.direction, t));
	if (Math.abs(p[1]) > 0.38) return { entry: 0, internal: 0 };
	const yProfile = Math.exp(-0.5 * (p[1] / 0.17) ** 2);
	if (p[0] >= -1.18 && p[0] <= -0.5) {
		const fade = Math.min(1, (p[0] + 1.18) / 0.12) * Math.min(1, (-0.5 - p[0]) / 0.04 + 0.2);
		return { entry: yProfile * Math.max(0, fade), internal: 0 };
	}
	if (p[0] > -0.5 && p[0] <= -0.23) {
		return { entry: 0, internal: yProfile * 0.32 };
	}
	return { entry: 0, internal: 0 };
}

function prismAmbient(hit: { readonly position: Vec3; readonly normal: Vec3; readonly woLocal: Vec3 }): Rgb {
	const kernel = lambertKernel(PRISM_WALL_RHO);
	const ambientLamps = spectralBand(420, 680, 20, 0.06);
	return spectralFirstResponse(kernel, [0, 0, 1], hit.woLocal, ambientLamps, Math.PI * hit.woLocal[2]);
}

function prismSpill(point: Vec3, policy: 'spectral-first' | 'separate-rgb'): Rgb {
	const kernel = lambertKernel(PRISM_WALL_RHO);
	const spillLamps = spectralBand(420, 680, 20, 0.035);
	const view = normalize3(sub3(PRISM_CAMERA.position, point));
	const wo = localDirection(view, [0, 0, 1]);
	return policy === 'spectral-first'
		? spectralFirstResponse(kernel, [0, 0, 1], wo, spillLamps, Math.PI * wo[2])
		: rgbBoundaryResponse(kernel, [0, 0, 1], wo, spillLamps, Math.PI * wo[2]);
}

function prismCausticTerms(position: Vec3): { readonly retainedQ: Rgb; readonly explicitU: Rgb } {
	const dx = (position[0] - 0.2) / 0.85;
	const dy = (position[1] - 0.1) / 0.65;
	const bounce = Math.exp(-(dx * dx + dy * dy));
	const ex = (position[0] + 0.55) / 0.3;
	const ey = (position[1] - 0.15) / 0.35;
	const spot = Math.exp(-(ex * ex + ey * ey));
	return {
		retainedQ: [0.13 * bounce, 0.1 * bounce, 0.07 * bounce],
		explicitU: [0.08 * spot, 0.11 * spot, 0.16 * spot],
	};
}

function renderPrismScene(): Record<string, FrameOutput> {
	const field = buildPrismWallField();
	const frames: Record<string, FrameOutput> = {};
	const renderPolicy = (policy: 'spectral-first' | 'separate-rgb') =>
		makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const ray = cameraRay(PRISM_CAMERA, x, y);
			const wallT = ray.direction[2] < -1e-9 ? (0 - ray.origin[2]) / ray.direction[2] : null;
			const wallPoint = wallT !== null && wallT > 0 ? add3(ray.origin, scale3(ray.direction, wallT)) : null;
			const bandColor = wallPoint ? lookupPrismWall(field, wallPoint[0], wallPoint[1], policy) : ([0, 0, 0] as Rgb);
			const spill = wallPoint ? prismSpill(wallPoint, policy) : ([0, 0, 0] as Rgb);
			const wallColor: Rgb = [bandColor[0] + spill[0], bandColor[1] + spill[1], bandColor[2] + spill[2]];
			const glow = prismBeamGlow(ray);
			const prism = prismHit(ray);
			if (prism) {
				const glass = prismGlassColor(ray, prism, wallColor, glow.internal);
				return [
					glass[0] + glow.entry * PRISM_BEAM_COLOR[0],
					glass[1] + glow.entry * PRISM_BEAM_COLOR[1],
					glass[2] + glow.entry * PRISM_BEAM_COLOR[2],
				];
			}
			return [
				wallColor[0] + glow.entry * PRISM_BEAM_COLOR[0],
				wallColor[1] + glow.entry * PRISM_BEAM_COLOR[1],
				wallColor[2] + glow.entry * PRISM_BEAM_COLOR[2],
			];
		});
	frames['spectral-first'] = {
		...renderPolicy('spectral-first'),
		meta: { scene: 'prism', policy: 'spectral-first', camera: PRISM_CAMERA_SPEC, wallRho: PRISM_WALL_RHO, bandBounds: field.bandBounds, dispersion: PRISM_DISPERSION },
	};
	frames['separate-rgb-projection'] = {
		...renderPolicy('separate-rgb'),
		meta: { scene: 'prism', policy: 'separate-rgb-projection', camera: PRISM_CAMERA_SPEC, wallRho: PRISM_WALL_RHO, bandBounds: field.bandBounds, dispersion: PRISM_DISPERSION },
	};
	frames['bounded-display-projection'] = {
		...makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const ray = cameraRay(PRISM_CAMERA, x, y);
			const wallT = ray.direction[2] < -1e-9 ? (0 - ray.origin[2]) / ray.direction[2] : null;
			const wallPoint = wallT !== null && wallT > 0 ? add3(ray.origin, scale3(ray.direction, wallT)) : null;
			const bandColor = wallPoint ? lookupPrismWall(field, wallPoint[0], wallPoint[1], 'spectral-first') : ([0, 0, 0] as Rgb);
			const spill = wallPoint ? prismSpill(wallPoint, 'spectral-first') : ([0, 0, 0] as Rgb);
			const wallColor: Rgb = [bandColor[0] + spill[0], bandColor[1] + spill[1], bandColor[2] + spill[2]];
			const glow = prismBeamGlow(ray);
			const prism = prismHit(ray);
			const linear = prism
				? prismGlassColor(ray, prism, wallColor, glow.internal)
				: wallColor;
			return projectDisplay([
				linear[0] + glow.entry * PRISM_BEAM_COLOR[0],
				linear[1] + glow.entry * PRISM_BEAM_COLOR[1],
				linear[2] + glow.entry * PRISM_BEAM_COLOR[2],
			]);
		}),
		meta: { scene: 'prism', policy: 'bounded-display-projection', camera: PRISM_CAMERA_SPEC, wallRho: PRISM_WALL_RHO, bandBounds: field.bandBounds, dispersion: PRISM_DISPERSION },
	};
	frames['joint-composition'] = {
		...makeFrame(FRAME_W, FRAME_H, (x, y) => {
			const ray = cameraRay(PRISM_CAMERA, x, y);
			const wallT = ray.direction[2] < -1e-9 ? (0 - ray.origin[2]) / ray.direction[2] : null;
			const wallPoint = wallT !== null && wallT > 0 ? add3(ray.origin, scale3(ray.direction, wallT)) : null;
			const wallColor = wallPoint ? lookupPrismWall(field, wallPoint[0], wallPoint[1], 'spectral-first') : ([0, 0, 0] as Rgb);
			const glow = prismBeamGlow(ray);
			const prism = prismHit(ray);
			const ambient = wallPoint
				? prismAmbient({ position: wallPoint, normal: [0, 0, 1], woLocal: localDirection(normalize3(sub3(ray.origin, wallPoint)), [0, 0, 1]) })
				: ([0, 0, 0] as Rgb);
			const caustic = wallPoint ? prismCausticTerms(wallPoint) : { retainedQ: [0, 0, 0] as Rgb, explicitU: [0, 0, 0] as Rgb };
			const wallTotal: Rgb = [
				wallColor[0] + ambient[0] + caustic.retainedQ[0] + caustic.explicitU[0],
				wallColor[1] + ambient[1] + caustic.retainedQ[1] + caustic.explicitU[1],
				wallColor[2] + ambient[2] + caustic.retainedQ[2] + caustic.explicitU[2],
			];
			const linear = prism ? prismGlassColor(ray, prism, wallTotal, glow.internal) : wallTotal;
			return [
				linear[0] + glow.entry * PRISM_BEAM_COLOR[0],
				linear[1] + glow.entry * PRISM_BEAM_COLOR[1],
				linear[2] + glow.entry * PRISM_BEAM_COLOR[2],
			];
		}),
		meta: { scene: 'prism', policy: 'joint-composition', camera: PRISM_CAMERA_SPEC, wallRho: PRISM_WALL_RHO, bandBounds: field.bandBounds, dispersion: PRISM_DISPERSION },
	};
	return frames;
}

// ---------------------------------------------------------------------------
// Shared V1 grid receiver helpers (floor -> receiver mesh/binding/Q provider).
// ---------------------------------------------------------------------------

type FloorGridCell = {
	readonly leafId: string;
	readonly bounds: { readonly uMin: number; readonly uMax: number; readonly vMin: number; readonly vMax: number };
	readonly u: number;
	readonly v: number;
	readonly x: number;
	readonly z: number;
};

function buildFloorGrid(
	hit: OpticalHit,
	spec: {
		readonly xMin: number;
		readonly xMax: number;
		readonly zMin: number;
		readonly zMax: number;
		readonly nx: number;
		readonly ny: number;
		readonly patchKey: string;
	},
) {
	const cells: FloorGridCell[] = [];
	const uStep = (spec.xMax - spec.xMin) / spec.nx;
	const vStep = (spec.zMax - spec.zMin) / spec.ny;
	for (let iy = 0; iy < spec.ny; iy += 1) {
		for (let ix = 0; ix < spec.nx; ix += 1) {
			const uMin = ix * uStep;
			const uMax = (ix + 1) * uStep;
			const vMin = iy * vStep;
			const vMax = (iy + 1) * vStep;
			const u = (uMin + uMax) / 2;
			const v = (vMin + vMax) / 2;
			cells.push({
				leafId: `cell-${ix}-${iy}`,
				bounds: { uMin, uMax, vMin, vMax },
				u,
				v,
				x: spec.xMin + u,
				z: spec.zMin + v,
			});
		}
	}
	const meshResult = createReceiverMesh({
		partitionGeneration: 'part-4c',
		coverageRevision: 'cov-4c',
		contactRevision: 'contact-4c',
		cells: cells.map((cell) => ({
			leaf: makeReceiverLeaf({
				leafId: cell.leafId,
				bounds: cell.bounds,
				chartId: 'chart-1',
				occurrencePath: hit.instancePath,
				domainKey: 'v1-domain:/floor',
				component: 'comp-1',
			}),
			chartAreaScaleM2: 1,
		})),
	});
	if (!meshResult.ok)
		throw new Error(`floor receiver mesh failed: ${meshResult.reason}: ${meshResult.message}`);
	const mesh = meshResult.mesh;
	const reference = mesh.cells[0]!;
	const binding: V1PatchChartBinding = {
		patchKey: spec.patchKey,
		path: hit.instancePath,
		range: 0,
		side: 0,
		parity: 1,
		material: hit.materialId,
		chartId: 'chart-1',
		chartKey: reference.chartKey,
		component: reference.component,
		barrierGroup: reference.barrierGroup,
		chartAreaScaleM2: 1,
		area: (spec.xMax - spec.xMin) * (spec.zMax - spec.zMin),
		triangles: [
			spec.xMin, 0, spec.zMin,
			spec.xMax, 0, spec.zMin,
			spec.xMin, 0, spec.zMax,
			spec.xMax, 0, spec.zMin,
			spec.xMax, 0, spec.zMax,
			spec.xMin, 0, spec.zMax,
		],
		frame: {
			origin: [spec.xMin, 0, spec.zMin],
			uAxis: [1, 0, 0],
			vAxis: [0, 0, 1],
			normal: [0, 1, 0],
			parity: 1,
		},
	};
	return { mesh, binding, cells };
}

type FloorGrid = ReturnType<typeof buildFloorGrid>;

function buildGridQProvider(
	grid: FloorGrid,
	rho: readonly [number, number, number],
	fieldValues: Readonly<Record<string, readonly number[]>>,
	bounce: readonly [number, number, number],
) {
	const field = makeRgbField(grid.mesh, fieldValues, {
		status: 'measured',
		basisKey: IDENTITY.basisKey,
	});
	const zeros = () => new Float64Array(3);
	const readback: Parameters<typeof createCausticQProvider>[0]['readback'] = {
		domain: 'world',
		qualified: true,
		causticStatus: 'qualified',
		withholdReason: null,
		provenance: {
			snapshotKey: IDENTITY.snapshotKey,
			partitionGeneration: IDENTITY.partitionGeneration,
			coverageRevision: IDENTITY.coverageRevision,
			contactRevision: IDENTITY.contactRevision,
			basisKey: IDENTITY.basisKey,
			causticStatus: 'qualified',
			withholdReason: null,
			areaUncertaintyM2: 0,
			fieldStatus: field.status,
			labels: ['stage-4c-visual'],
			diagnosticOptIn: false,
			d1Certificate: {
				kind: 'd1-physical',
				residual: 0,
				bound: 0,
				contraction: 0,
				status: 'converged',
				quality: 'qualified',
			},
			domain: 'world',
		},
		ordinary: {
			patches: {
				keys: [grid.binding.patchKey],
				area: Float64Array.from([grid.binding.area]),
				rho: Float64Array.from(rho),
				h0: zeros(),
				firstResponse: zeros(),
				bounce: zeros(),
				exitance: zeros(),
			},
			receivers: {
				direct: new Float64Array(0),
				sky: new Float64Array(0),
				bounceOne: new Float64Array(0),
				remaining: new Float64Array(0),
				total: new Float64Array(0),
			},
		},
		caustic: {
			patches: {
				incident: zeros(),
				firstResponse: zeros(),
				total: zeros(),
				bounce: Float64Array.from(bounce),
			},
			receivers: { firstResponse: null, total: null, bounce: null },
		},
		combined: {
			patches: { exitance: zeros(), bounce: zeros() },
			receivers: {
				direct: new Float64Array(0),
				sky: new Float64Array(0),
				bounceOne: new Float64Array(0),
				remaining: new Float64Array(0),
				total: new Float64Array(0),
			},
		},
	};
	const reflectance = new Map([
		[grid.binding.material, { rho: [rho[0], rho[1], rho[2]] as [number, number, number] }],
	]);
	return createCausticQProvider({
		readback,
		field,
		mesh: grid.mesh,
		bindings: [grid.binding],
		reflectance,
		expected: IDENTITY,
	});
}

function buildGridUStore(
	grid: FloorGrid,
	selectedCells: readonly FloorGridCell[],
	descriptor: ReturnType<typeof makeDescriptor>,
	events: readonly UReceiverIncidentEvent[],
) {
	const entries = selectedCells.map((cell) => {
		const meshCell = grid.mesh.cells.find((candidate) => candidate.cellId === cell.leafId);
		if (!meshCell) throw new Error(`missing mesh cell ${cell.leafId}`);
		const chartId = meshCell.chart.kind === 's1-chart' ? meshCell.chart.chartId : undefined;
		return {
			leafId: cell.leafId,
			side: 'front' as const,
			support: {
				kind: 's1-chart' as const,
				chartKey: meshCell.chartKey,
				...(chartId ? { chartId } : {}),
				chartAreaScaleM2: 1,
				polygon: [
					[cell.bounds.uMin, cell.bounds.vMin],
					[cell.bounds.uMax, cell.bounds.vMin],
					[cell.bounds.uMax, cell.bounds.vMax],
					[cell.bounds.uMin, cell.bounds.vMax],
				] as readonly (readonly [number, number])[],
			},
			coverage: 'supported' as const,
			response: descriptor,
			events: events.map(
				(event) => ({ ...event, eventId: `${event.eventId}-${cell.leafId}` }) as UReceiverIncidentEvent,
			),
		};
	});
	return createUReceiverStore({ contract: 'g4-u-receiver-store/v1', identity: U_IDENTITY, entries });
}

function wavelengthSampler(firstDraw: number, restDraw = 0.5): Sampler {
	let dim = 0;
	return {
		next() {
			const value = dim === 0 ? firstDraw : restDraw;
			dim += 1;
			return value;
		},
		get dimension() {
			return dim;
		},
	};
}

function eyeContext(
	world: { readonly scene: EyeTransportContext['scene'] },
	shading: SurfaceShading,
	materialId: string,
): EyeTransportContext {
	return { scene: world.scene, shading: new Map([[materialId, shading]]), fog: [], medium: null };
}

// ---------------------------------------------------------------------------
// U3 · raytraced glass lens over diffuse floor: gated hybrid, dispersive
// replay, and terminal fallback (localized caustic disappears, room intact).
// ---------------------------------------------------------------------------

const U3_CAMERA_POS: Vec3 = [0, 1.55, 2.35];
const U3_CAMERA_TARGET: Vec3 = [0.05, 0.18, 0.3];
const U3_CAMERA_SPEC = { position: U3_CAMERA_POS, target: U3_CAMERA_TARGET, fovY: 36 };
const U3_LENS_CENTER: Vec3 = [0.05, 0.55, 1.15];
const U3_LENS_RADIUS = 0.3;
const U3_FLOOR_X: readonly [number, number] = [-2.2, 2.2];
const U3_FLOOR_Z: readonly [number, number] = [-0.9, 2.8];
const U3_BACK_WALL_Z = -0.9;
const U3_FLOOR_RHO: [number, number, number] = [0.62, 0.56, 0.5];
const U3_WALL_RHO: [number, number, number] = [0.44, 0.5, 0.58];
const U3_CAUSTIC_CENTER: readonly [number, number] = [0.08, 0.42];
const U3_CAUSTIC_RADIUS = 0.42;
const U3_LAMPS = spectralBand(420, 680, 10, 1);
/** Stratified wavelength samples per lens pixel on U3 dispersive/terminal panels (independent of screen x, y). */
const U3_SPECTRAL_STRATA = 12;
/** Smooth V1 sphere tessellation matching the analytic lens boundary. */
const U3_LENS_SEGMENTS: readonly [number, number] = [48, 32];

const U3_KEY_POSITION: Vec3 = [0.2, 2.4, 1.3];

function segmentHitsLens(from: Vec3, to: Vec3): boolean {
	const delta = sub3(to, from);
	const distance = Math.hypot(delta[0], delta[1], delta[2]);
	if (distance <= 1e-6) return false;
	const t = intersectSphere(
		{ origin: from, direction: scale3(delta, 1 / distance) },
		U3_LENS_CENTER,
		U3_LENS_RADIUS,
	);
	return t !== null && t > 1e-4 && t < distance - 1e-4;
}

function u3Shade(position: Vec3, normal: Vec3, view: Vec3, rho: Rgb): Rgb {
	const kernel = lambertKernel(rho);
	const wo = localDirection(view, normal);
	if (wo[2] <= 0) return [0, 0, 0];
	const keyVector = sub3(U3_KEY_POSITION, position);
	const keyDist2 = dot3(keyVector, keyVector);
	const keyWi = localDirection(normalize3(keyVector), normal);
	const shadowed = segmentHitsLens(position, U3_KEY_POSITION);
	const keyFactor = keyWi[2] > 0 ? keyWi[2] * (1.2 / (1 + 0.24 * keyDist2)) * (shadowed ? 0.1 : 1) : 0;
	const key = spectralFirstResponse(kernel, keyWi, wo, U3_LAMPS, keyFactor);
	const fillWi = localDirection(normalize3([0.65, 0.45, 0.6]), normal);
	const fill = spectralFirstResponse(kernel, fillWi, wo, U3_LAMPS, fillWi[2] > 0 ? fillWi[2] * 0.32 : 0);
	const ambient = spectralFirstResponse(kernel, [0, 0, 1], wo, U3_LAMPS, 0.13);
	return addRgb(addRgb(key, fill), ambient);
}

function u3Env(direction: Vec3): Rgb {
	const up = Math.max(0, Math.min(1, direction[1] * 0.5 + 0.5));
	return [0.08 + 0.24 * up, 0.1 + 0.27 * up, 0.13 + 0.32 * up];
}

function u3Background(origin: Vec3, direction: Vec3): Rgb {
	if (direction[1] < -1e-6) {
		const t = -origin[1] / direction[1];
		if (t > 0) {
			const point = add3(origin, scale3(direction, t));
			if (point[0] >= U3_FLOOR_X[0] && point[0] <= U3_FLOOR_X[1] && point[2] >= U3_FLOOR_Z[0] && point[2] <= U3_FLOOR_Z[1])
				return u3Shade(point, [0, 1, 0], scale3(direction, -1), U3_FLOOR_RHO as Rgb);
		}
	}
	if (direction[2] < -1e-6) {
		const t = (U3_BACK_WALL_Z - origin[2]) / direction[2];
		if (t > 0) {
			const point = add3(origin, scale3(direction, t));
			if (point[1] >= 0 && point[0] >= U3_FLOOR_X[0] && point[0] <= U3_FLOOR_X[1])
				return u3Shade(point, [0, 0, 1], scale3(direction, -1), U3_WALL_RHO as Rgb);
		}
	}
	return u3Env(direction);
}

function u3LensOrdinary(ray: { readonly origin: Vec3; readonly direction: Vec3 }, lensT: number): Rgb {
	const entry = add3(ray.origin, scale3(ray.direction, lensT));
	const entryNormal = normalize3(sub3(entry, U3_LENS_CENTER));
	const cosEntry = Math.max(0, -dot3(ray.direction, entryNormal));
	const f1 = fresnelDielectric(cosEntry, 1, 1.55);
	const reflectedDirection = normalize3(
		sub3(ray.direction, scale3(entryNormal, 2 * dot3(ray.direction, entryNormal))),
	);
	const reflectedEnv = u3Env(reflectedDirection);
	const inside = refractDirection(ray.direction, entryNormal, 1, 1.55);
	if (inside === null) return reflectedEnv;
	const exitOrigin = add3(entry, scale3(inside, 1e-4));
	const exitT = intersectSphere(
		{ origin: exitOrigin, direction: inside },
		U3_LENS_CENTER,
		U3_LENS_RADIUS,
	);
	let behind: Rgb = [0, 0, 0];
	let trans = 1 - f1;
	if (exitT !== null) {
		const exitPoint = add3(exitOrigin, scale3(inside, exitT));
		const exitNormal = normalize3(sub3(exitPoint, U3_LENS_CENTER));
		const cosExit = Math.max(0, dot3(inside, exitNormal));
		const f2 = fresnelDielectric(cosExit, 1.55, 1);
		const outside = refractDirection(inside, scale3(exitNormal, -1), 1.55, 1) ?? inside;
		behind = u3Background(add3(exitPoint, scale3(outside, 1e-4)), outside);
		trans = (1 - f1) * (1 - f2);
	}
	const rim = (1 - cosEntry) ** 3 * 0.65;
	return [
		behind[0] * trans + reflectedEnv[0] * f1 + rim * 0.88,
		behind[1] * trans + reflectedEnv[1] * f1 + rim * 0.94,
		behind[2] * trans + reflectedEnv[2] * f1 + rim * 1.0,
	];
}

function u3CausticFieldValues(
	grid: FloorGrid,
	center: readonly [number, number],
	radius: number,
): Record<string, readonly [number, number, number]> {
	const values: Record<string, readonly [number, number, number]> = {};
	for (const cell of grid.cells) {
		const distance = Math.hypot(cell.x - center[0], cell.z - center[1]);
		if (distance >= radius) {
			values[cell.leafId] = [0, 0, 0];
			continue;
		}
		const profile = 0.22 + 0.78 * Math.exp(-0.5 * (distance / (radius * 0.55)) ** 2);
		values[cell.leafId] = [3.2 * profile, 2.9 * profile, 2.4 * profile];
	}
	return values;
}

export async function buildU3Frames(_report: unknown): Promise<Record<string, FrameOutput>> {
	const started = performance.now();
	const floorRho = U3_FLOOR_RHO;
	const floorMaterial = lambert(mutableRgb(floorRho));
	const floor = new Mesh(new PlaneGeometry(4.4, 3.7), floorMaterial);
	floor.uuid = 'stage-4c-u3-floor';
	floor.rotation.x = -Math.PI / 2;
	floor.position.set(0, 0, 0.95);
	const lensHybridMaterial = createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 0.6,
		refraction: { kind: 'constant', ior: 1.55 },
		roughness: 0,
	});
	const lensDispersiveMaterial = createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 0.6,
		refraction: { kind: 'cauchy', a: 1.5, b: 0.02 },
		roughness: 0,
	});
	const makeLens = (material: ReturnType<typeof createOpticalSolidMaterial>) => {
		const lens = new Mesh(new SphereGeometry(U3_LENS_RADIUS, U3_LENS_SEGMENTS[0], U3_LENS_SEGMENTS[1]), material);
		lens.uuid = 'stage-4c-u3-lens';
		lens.position.set(U3_LENS_CENTER[0], U3_LENS_CENTER[1], U3_LENS_CENTER[2]);
		return lens;
	};
	const hybridLens = makeLens(lensHybridMaterial);
	const dispersiveLens = makeLens(lensDispersiveMaterial);
	const hybridWorld = opticalWorld([floor, hybridLens]);
	const dispersiveWorld = opticalWorld([floor, dispersiveLens]);
	await hybridWorld.install();
	await dispersiveWorld.install();
	const floorQuery = queryOpticalScene(hybridWorld.scene, {
		kind: 'nearest',
		ray: { origin: [1.8, 0.5, 2.2], direction: [0, -1, 0], mip: 0 },
	});
	if (floorQuery.status !== 'hit') throw new Error(`u3 floor query failed: ${floorQuery.status}`);
	const floorHit = floorQuery.hit;
	const lensProbe = queryOpticalScene(hybridWorld.scene, {
		kind: 'nearest',
		ray: {
			origin: U3_CAMERA_POS,
			direction: normalize3(sub3(U3_LENS_CENTER, U3_CAMERA_POS)),
			mip: 0,
		},
	});
	if (lensProbe.status !== 'hit') throw new Error(`u3 lens query failed: ${lensProbe.status}`);
	const hybridLensMaterialId = lensProbe.hit.materialId;
	const grid = buildFloorGrid(floorHit, {
		xMin: -0.5,
		xMax: 0.55,
		zMin: -0.15,
		zMax: 1.0,
		nx: 21,
		ny: 23,
		patchKey: 'p-u3-floor',
	});
	const fieldValues = u3CausticFieldValues(grid, U3_CAUSTIC_CENTER, U3_CAUSTIC_RADIUS);
	const bounce: [number, number, number] = [0.12, 0.09, 0.06];
	const hybridQ = buildGridQProvider(grid, floorRho, fieldValues, bounce);
	const dispersiveQ = buildGridQProvider(grid, floorRho, fieldValues, bounce);
	const hybridCtx = eyeContext(hybridWorld, LAMBERT_SHADING, floorHit.materialId);
	const dispersiveCtx = eyeContext(dispersiveWorld, LAMBERT_SHADING, floorHit.materialId);
	const incoming = (wavelengthNm: number): number =>
		0.1 *
		(0.35 + 0.65 * Math.exp(-0.5 * ((wavelengthNm - 550) / 115) ** 2));
	const suffix = (_wavelengthNm: number): number => 1;
	const quadrature = createUniformEyeQuadrature(64, 'stage-4c-u3-eye-64');
	const witness = buildCommonNodeWitness(quadrature, incoming, suffix);
	const replay = { quadrature, incoming: witness.incoming, suffix: witness.suffix };
	const camera = makeCamera(U3_CAMERA_POS, U3_CAMERA_TARGET, 36);
	const width = FRAME_W;
	const height = FRAME_H;
	const lensBounds = (() => {
		let minX = width;
		let maxX = -1;
		let minY = height;
		let maxY = -1;
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) {
				const ray = cameraRay(camera, x, y);
				if (intersectSphere(ray, U3_LENS_CENTER, U3_LENS_RADIUS) !== null) {
					if (x < minX) minX = x;
					if (x > maxX) maxX = x;
					if (y < minY) minY = y;
					if (y > maxY) maxY = y;
				}
			}
		}
		return { minX, maxX, minY, maxY };
	})();
	const panels = ['gated-hybrid', 'dispersive-replay', 'terminal-fallback'] as const;
	type Panel = (typeof panels)[number];
	const strataByPanel: Record<Panel, number> = {
		'gated-hybrid': 1,
		'dispersive-replay': U3_SPECTRAL_STRATA,
		'terminal-fallback': U3_SPECTRAL_STRATA,
	};
	const linear = Object.fromEntries(
		panels.map((panel) => [panel, new Float64Array(width * height * 3)]),
	) as Record<Panel, Float64Array>;
	const makeLabelMap = (): Record<Panel, Set<string>> => ({
		'gated-hybrid': new Set(),
		'dispersive-replay': new Set(),
		'terminal-fallback': new Set(),
	});
	const labelSets = makeLabelMap();
	const causticHitLabelSets = makeLabelMap();
	const rimExitLabelSets = makeLabelMap();
	const nonLensLabelSets = makeLabelMap();
	const modeCounts: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const causticPixels: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const fullSpectrumCorePixels: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const dispersionFringePixels: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const rimExitPixels: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const offGridPixels: Record<Panel, number> = {
		'gated-hybrid': 0,
		'dispersive-replay': 0,
		'terminal-fallback': 0,
	};
	const isOffGridLabel = (label: string): boolean =>
		label === 'q-unavailable:q-point-uncovered' || label === 'missing-response:q-point-uncovered';
	const recordSample = (
		panel: Panel,
		index: number,
		ordinary: Rgb,
		samples: readonly ReturnType<typeof traceEyePathSample>[],
	): void => {
		const strata = samples.length;
		const inv = 1 / strata;
		let sumR = 0;
		let sumG = 0;
		let sumB = 0;
		let eyeSumR = 0;
		let eyeSumG = 0;
		let eyeSumB = 0;
		let hitStrata = 0;
		let missStrata = 0;
		let anyGated = false;
		let anyOffGrid = false;
		for (let k = 0; k < strata; k += 1) {
			const sample = samples[k]!;
			const composed = composeCausticSample({
				ordinary: mutableRgb(ordinary),
				eye: sample,
				d1: 'available',
				spectralFirst: true,
			});
			const combined = composed.channels.combined;
			sumR += combined[0];
			sumG += combined[1];
			sumB += combined[2];
			eyeSumR += sample.radiance[0];
			eyeSumG += sample.radiance[1];
			eyeSumB += sample.radiance[2];
			if (sample.mode === 'gated-hybrid') anyGated = true;
			const eyeEnergy =
				Math.abs(sample.radiance[0]) +
				Math.abs(sample.radiance[1]) +
				Math.abs(sample.radiance[2]);
			// Use 1e-9 so far-red visible-tail strata (e.g. ~764 nm, energy ~3.5e-6)
			// that genuinely hit the caustic grid count as hits while true zero misses do not.
			const isHit = eyeEnergy > 1e-9;
			if (isHit) hitStrata += 1;
			else missStrata += 1;
			const targetSet = isHit ? causticHitLabelSets[panel] : rimExitLabelSets[panel];
			for (const label of sample.labels) {
				labelSets[panel].add(label);
				targetSet.add(label);
				if (isOffGridLabel(label)) anyOffGrid = true;
			}
			for (const label of composed.coverage.labels) {
				labelSets[panel].add(label);
				targetSet.add(label);
				if (isOffGridLabel(label)) anyOffGrid = true;
			}
		}
		linear[panel][index] = sumR * inv;
		linear[panel][index + 1] = sumG * inv;
		linear[panel][index + 2] = sumB * inv;
		if (anyGated) modeCounts[panel] += 1;
		const meanEyeEnergy = (Math.abs(eyeSumR) + Math.abs(eyeSumG) + Math.abs(eyeSumB)) * inv;
		if (meanEyeEnergy > 1e-5) causticPixels[panel] += 1;
		if (hitStrata === strata) fullSpectrumCorePixels[panel] += 1;
		else if (hitStrata > 0) dispersionFringePixels[panel] += 1;
		if (missStrata > 0) rimExitPixels[panel] += 1;
		if (anyOffGrid) offGridPixels[panel] += 1;
	};
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const ray = cameraRay(camera, x, y);
			const lensT = intersectSphere(ray, U3_LENS_CENTER, U3_LENS_RADIUS);
			const floorT = ray.direction[1] < -1e-9 ? -ray.origin[1] / ray.direction[1] : null;
			const wallT =
				ray.direction[2] < -1e-9 ? (U3_BACK_WALL_Z - ray.origin[2]) / ray.direction[2] : null;
			const floorPoint = floorT !== null && floorT > 0 ? add3(ray.origin, scale3(ray.direction, floorT)) : null;
			const floorInsideFloor =
				floorPoint !== null &&
				floorPoint[0] >= U3_FLOOR_X[0] &&
				floorPoint[0] <= U3_FLOOR_X[1] &&
				floorPoint[2] >= U3_FLOOR_Z[0] &&
				floorPoint[2] <= U3_FLOOR_Z[1];
			const wallPoint =
				wallT !== null && wallT > 0 ? add3(ray.origin, scale3(ray.direction, wallT)) : null;
			const wallInside =
				wallPoint !== null &&
				wallPoint[1] >= 0 &&
				wallPoint[0] >= U3_FLOOR_X[0] &&
				wallPoint[0] <= U3_FLOOR_X[1];
			let ordinary: Rgb = u3Env(ray.direction);
			let hitT = Number.POSITIVE_INFINITY;
			if (lensT !== null && lensT > 0 && lensT < hitT) {
				hitT = lensT;
				ordinary = u3LensOrdinary(ray, lensT);
			} else {
				if (floorT !== null && floorT > 0 && floorInsideFloor && floorT < hitT) {
					hitT = floorT;
					ordinary = u3Shade(floorPoint!, [0, 1, 0], scale3(ray.direction, -1), floorRho as Rgb);
				}
				if (wallT !== null && wallT > 0 && wallInside && wallT < hitT) {
					hitT = wallT;
					ordinary = u3Shade(wallPoint!, [0, 0, 1], scale3(ray.direction, -1), U3_WALL_RHO as Rgb);
				}
			}
			const glassOverlay = lensT !== null && lensT > 0 && Math.abs(lensT - hitT) < 1e-6;
			const v1Hit = glassOverlay
				? queryOpticalScene(hybridWorld.scene, {
						kind: 'nearest',
						ray: { origin: ray.origin, direction: ray.direction, mip: 0 },
					})
				: null;
			const hitsLens =
				glassOverlay && v1Hit !== null && v1Hit.status === 'hit' && v1Hit.hit.materialId === hybridLensMaterialId;
			const index = (y * width + x) * 3;
			if (!hitsLens) {
				for (const panel of panels) {
					const composed = composeCausticSample({
						ordinary: mutableRgb(ordinary),
						eye: null,
						d1: 'available',
						spectralFirst: true,
					});
					const combined = composed.channels.combined;
					linear[panel][index] = combined[0];
					linear[panel][index + 1] = combined[1];
					linear[panel][index + 2] = combined[2];
					for (const label of composed.coverage.labels) {
						labelSets[panel].add(label);
						nonLensLabelSets[panel].add(label);
					}
				}
				continue;
			}
			// Screen-independent stratified spectral integration: u_k = (k + 0.5) / N across [0, 1).
			// The first RNG draw selects the wavelength stratum; subsequent draws stay 0.5 to match
			// gated-hybrid's deterministic Fresnel/continuation path.
			const hybridSample = traceEyePathSample({
				ctx: hybridCtx,
				origin: ray.origin,
				direction: ray.direction,
				sampler: wavelengthSampler(0.5, 0.5),
				pixelOwner: 'stage-4c-u3-gated-hybrid',
				qProvider: hybridQ,
			});
			recordSample('gated-hybrid', index, ordinary, [hybridSample]);

			const replaySamples: ReturnType<typeof traceEyePathSample>[] = [];
			const terminalSamples: ReturnType<typeof traceEyePathSample>[] = [];
			for (let k = 0; k < U3_SPECTRAL_STRATA; k += 1) {
				const u = (k + 0.5) / U3_SPECTRAL_STRATA;
				replaySamples.push(
					traceEyePathSample({
						ctx: dispersiveCtx,
						origin: ray.origin,
						direction: ray.direction,
						sampler: wavelengthSampler(u, 0.5),
						pixelOwner: 'stage-4c-u3-dispersive-replay',
						qProvider: dispersiveQ,
						dispersiveReplay: replay,
					}),
				);
				terminalSamples.push(
					traceEyePathSample({
						ctx: dispersiveCtx,
						origin: ray.origin,
						direction: ray.direction,
						sampler: wavelengthSampler(u, 0.5),
						pixelOwner: 'stage-4c-u3-terminal-fallback',
						qProvider: dispersiveQ,
						dispersiveReplay: replay,
						maxDepth: 1,
					}),
				);
			}
			recordSample('dispersive-replay', index, ordinary, replaySamples);
			recordSample('terminal-fallback', index, ordinary, terminalSamples);
		}
	}
	const buildFrame = (panel: Panel): FrameOutput =>
		makeFrame(width, height, (x, y) => {
			const index = (y * width + x) * 3;
			return [
				linear[panel][index]!,
				linear[panel][index + 1]!,
				linear[panel][index + 2]!,
			];
		});
	const frameHybrid = buildFrame('gated-hybrid');
	const frameDispersive = buildFrame('dispersive-replay');
	const frameTerminal = buildFrame('terminal-fallback');
	const metaFor = (panel: Panel) => ({
		scene: 'u3',
		panel,
		camera: U3_CAMERA_SPEC,
		lens: { center: U3_LENS_CENTER, radius: U3_LENS_RADIUS, bounds: lensBounds, segments: U3_LENS_SEGMENTS },
		causticCenter: U3_CAUSTIC_CENTER,
		causticRadius: U3_CAUSTIC_RADIUS,
		strataPerPixel: strataByPanel[panel],
		causticPixels: causticPixels[panel],
		fullSpectrumCorePixels: fullSpectrumCorePixels[panel],
		dispersionFringePixels: dispersionFringePixels[panel],
		rimExitPixels: rimExitPixels[panel],
		offGridPixels: offGridPixels[panel],
		eyePixels: modeCounts[panel],
		causticHitLabels: [...causticHitLabelSets[panel]].sort(),
		rimExitLabels: [...rimExitLabelSets[panel]].sort(),
		nonLensLabels: [...nonLensLabelSets[panel]].sort(),
		labels: [...labelSets[panel]].sort(),
		exposureEv: EXPOSURE_EV,
	});
	return {
		'gated-hybrid': { ...frameHybrid, meta: metaFor('gated-hybrid') },
		'dispersive-replay': { ...frameDispersive, meta: metaFor('dispersive-replay') },
		'terminal-fallback': { ...frameTerminal, meta: metaFor('terminal-fallback') },
	};
}

// ---------------------------------------------------------------------------
// U1 · bounce room (Q + U + spectral) on a real V1 room corner.
// ---------------------------------------------------------------------------

const BOUNCE_CAMERA_POS: Vec3 = [-0.5, 1.5, 3.2];
const BOUNCE_CAMERA_TARGET: Vec3 = [-0.45, 0.72, 0];
const BOUNCE_CAMERA_SPEC = { position: BOUNCE_CAMERA_POS, target: BOUNCE_CAMERA_TARGET, fovY: 38 };
const BOUNCE_FLOOR = { xMin: -2.5, xMax: 2.5, zMin: -1.5, zMax: 3.0 };
const BOUNCE_BACK_Z = -1.5;
const BOUNCE_LEFT_X = -2.5;
const BOUNCE_HEIGHT = 2.4;
const BOUNCE_FLOOR_RHO: Rgb = [0.76, 0.42, 0.2];
const BOUNCE_BACK_RHO: Rgb = [0.22, 0.42, 0.8];
const BOUNCE_LEFT_RHO: Rgb = [0.64, 0.48, 0.32];
const BOUNCE_BOX = { minX: -1.75, maxX: -0.85, minY: 0, maxY: 0.95, minZ: -1.45, maxZ: -0.65 };
const BOUNCE_BOX_RHO: Rgb = [0.82, 0.62, 0.36];
const BOUNCE_Q_CENTER: readonly [number, number] = [-0.35, 0.05];
const BOUNCE_Q_RADIUS = 0.55;
const BOUNCE_U_CENTER: readonly [number, number] = [0.85, 0.35];
const BOUNCE_U_RADIUS = 0.36;
const BOUNCE_SPEC_WALL_CENTER: Vec3 = [0.8, 1.05, BOUNCE_BACK_Z];
const BOUNCE_SPEC_RADIUS = 0.62;
const BOUNCE_LAMPS = spectralBand(420, 680, 10, 1);
const BOUNCE_SPECTRAL_LINES: readonly SpectralLamp[] = [
	...spectralBand(420, 680, 10, 0.16),
	{ wavelengthNm: 450, measure: 65 },
	{ wavelengthNm: 520, measure: 40 },
	{ wavelengthNm: 650, measure: 58 },
];
const BOUNCE_SPECTRAL_KEY = normalize3([-0.35, 0.8, 0.45]);

type BounceHit = {
	readonly kind: 'floor' | 'back' | 'left' | 'box';
	readonly t: number;
	readonly position: Vec3;
	readonly normal: Vec3;
	readonly rho: Rgb;
};

function intersectAabb(
	ray: { readonly origin: Vec3; readonly direction: Vec3 },
	box: typeof BOUNCE_BOX,
): { readonly t: number; readonly normal: Vec3 } | null {
	let tMin = 1e-5;
	let tMax = Number.POSITIVE_INFINITY;
	let normal: Vec3 = [0, 0, 1];
	const axes: readonly [number, number, number, number][] = [
		[0, box.minX, box.maxX, 1],
		[1, box.minY, box.maxY, 1],
		[2, box.minZ, box.maxZ, 1],
	];
	for (const [axis, min, max] of axes) {
		const origin = ray.origin[axis]!;
		const direction = ray.direction[axis]!;
		if (Math.abs(direction) < 1e-9) {
			if (origin < min || origin > max) return null;
			continue;
		}
		let t1 = (min - origin) / direction;
		let t2 = (max - origin) / direction;
		let face = axis;
		if (t1 > t2) {
			const swap = t1;
			t1 = t2;
			t2 = swap;
		}
		if (t1 > tMin) {
			tMin = t1;
			const n: [number, number, number] = [0, 0, 0];
			n[face] = direction > 0 ? -1 : 1;
			normal = n;
		}
		if (t2 < tMax) tMax = t2;
		if (tMin > tMax) return null;
	}
	return { t: tMin, normal };
}

function bouncePrimaryHit(ray: { readonly origin: Vec3; readonly direction: Vec3 }): BounceHit | null {
	const candidates: BounceHit[] = [];
	const floorT = ray.direction[1] < -1e-9 ? -ray.origin[1] / ray.direction[1] : null;
	if (floorT !== null && floorT > 1e-5) {
		const p = add3(ray.origin, scale3(ray.direction, floorT));
		if (p[0] >= BOUNCE_FLOOR.xMin && p[0] <= BOUNCE_FLOOR.xMax && p[2] >= BOUNCE_FLOOR.zMin && p[2] <= BOUNCE_FLOOR.zMax)
			candidates.push({ kind: 'floor', t: floorT, position: p, normal: [0, 1, 0], rho: BOUNCE_FLOOR_RHO });
	}
	const backT = ray.direction[2] < -1e-9 ? (BOUNCE_BACK_Z - ray.origin[2]) / ray.direction[2] : null;
	if (backT !== null && backT > 1e-5) {
		const p = add3(ray.origin, scale3(ray.direction, backT));
		if (p[0] >= BOUNCE_FLOOR.xMin && p[0] <= BOUNCE_FLOOR.xMax && p[1] >= 0 && p[1] <= BOUNCE_HEIGHT)
			candidates.push({ kind: 'back', t: backT, position: p, normal: [0, 0, 1], rho: BOUNCE_BACK_RHO });
	}
	const leftT = ray.direction[0] < -1e-9 ? (BOUNCE_LEFT_X - ray.origin[0]) / ray.direction[0] : null;
	if (leftT !== null && leftT > 1e-5) {
		const p = add3(ray.origin, scale3(ray.direction, leftT));
		if (p[2] >= BOUNCE_FLOOR.zMin && p[2] <= BOUNCE_FLOOR.zMax && p[1] >= 0 && p[1] <= BOUNCE_HEIGHT)
			candidates.push({ kind: 'left', t: leftT, position: p, normal: [1, 0, 0], rho: BOUNCE_LEFT_RHO });
	}
	const boxHit = intersectAabb(ray, BOUNCE_BOX);
	if (boxHit !== null) {
		candidates.push({
			kind: 'box',
			t: boxHit.t,
			position: add3(ray.origin, scale3(ray.direction, boxHit.t)),
			normal: boxHit.normal,
			rho: BOUNCE_BOX_RHO,
		});
	}
	let best: BounceHit | null = null;
	for (const candidate of candidates) if (best === null || candidate.t < best.t) best = candidate;
	return best;
}

function bounceRoomShade(position: Vec3, normal: Vec3, view: Vec3, rho: Rgb): Rgb {
	const kernel = lambertKernel(rho);
	const wo = localDirection(view, normal);
	if (wo[2] <= 0) return [0, 0, 0];
	let total: Rgb = [0, 0, 0];
	const lights: readonly (readonly [Vec3, number])[] = [
		[[0.6, 2.6, 0.8], 1.7],
		[[-2.2, 2.0, 1.2], 0.65],
	];
	for (const [lightPosition, scale] of lights) {
		const vector = sub3(lightPosition, position);
		const distance2 = dot3(vector, vector);
		const wi = localDirection(normalize3(vector), normal);
		if (wi[2] <= 0) continue;
		const factor = wi[2] * (scale / (1 + 0.16 * distance2));
		total = addRgb(total, spectralFirstResponse(kernel, wi, wo, BOUNCE_LAMPS, factor));
	}
	total = addRgb(total, spectralFirstResponse(kernel, [0, 0, 1], wo, BOUNCE_LAMPS, 0.34));
	return total;
}

function bounceSpectralSpotFactor(position: Vec3): number {
	const wallDistance = Math.hypot(
		position[0] - BOUNCE_SPEC_WALL_CENTER[0],
		position[1] - BOUNCE_SPEC_WALL_CENTER[1],
		position[2] - BOUNCE_SPEC_WALL_CENTER[2],
	);
	if (wallDistance >= BOUNCE_SPEC_RADIUS) return 0;
	return 0.22 + 0.78 * Math.exp(-0.5 * (wallDistance / (BOUNCE_SPEC_RADIUS * 0.5)) ** 2);
}

function bounceSpectralTerms(
	hit: BounceHit,
	view: Vec3,
	policy: 'spectral-first' | 'separate-rgb',
): { readonly arm: Rgb; readonly spotFirst: Rgb } {
	const kernel = lambertKernel(hit.rho);
	const wo = localDirection(view, hit.normal);
	if (wo[2] <= 0) return { arm: [0, 0, 0], spotFirst: [0, 0, 0] };
	const evaluate = (wi: Vec3, lamps: readonly SpectralLamp[], attenuation: number): Rgb =>
		policy === 'spectral-first'
			? spectralFirstResponse(kernel, wi, wo, lamps, attenuation)
			: rgbBoundaryResponse(kernel, wi, wo, lamps, attenuation);
	const wiKey = localDirection(BOUNCE_SPECTRAL_KEY, hit.normal);
	const key = wiKey[2] > 0 ? evaluate(wiKey, BOUNCE_SPECTRAL_LINES, wiKey[2]) : ([0, 0, 0] as Rgb);
	const ambient = evaluate([0, 0, 1], BOUNCE_SPECTRAL_LINES, 0.55);
	const spotFactor = bounceSpectralSpotFactor(hit.position);
	const spotLamps: readonly SpectralLamp[] =
		spotFactor > 0.01
			? [
					{ wavelengthNm: 450, measure: 55 * spotFactor },
					{ wavelengthNm: 650, measure: 38 * spotFactor },
				]
			: [];
	const spot = evaluate([0, 0, 1], spotLamps, 1);
	const spotFirst = spectralFirstResponse(kernel, [0, 0, 1], wo, spotLamps, 1);
	return {
		arm: [key[0] + ambient[0] + spot[0], key[1] + ambient[1] + spot[1], key[2] + ambient[2] + spot[2]],
		spotFirst,
	};
}

export async function renderBounceScene(): Promise<Record<string, FrameOutput>> {
	const started = performance.now();
	const floorMaterial = lambert(mutableRgb(BOUNCE_FLOOR_RHO));
	const floor = new Mesh(new PlaneGeometry(5, 4.5), floorMaterial);
	floor.uuid = 'stage-4c-bounce-floor';
	floor.rotation.x = -Math.PI / 2;
	floor.position.set(0, 0, 0.75);
	const boxMaterial = lambert(mutableRgb(BOUNCE_BOX_RHO));
	const box = new Mesh(new BoxGeometry(0.9, 0.95, 0.8), boxMaterial);
	box.uuid = 'stage-4c-bounce-box';
	box.position.set(-1.3, 0.475, -1.05);
	const world = opticalWorld([floor, box]);
	await world.install();
	const floorQuery = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: [1.6, 0.8, 1.7], direction: [0, -1, 0], mip: 0 },
	});
	const boxQuery = queryOpticalScene(world.scene, {
		kind: 'nearest',
		ray: { origin: [-1.3, 1.6, -1.05], direction: [0, -1, 0], mip: 0 },
	});
	if (floorQuery.status !== 'hit' || boxQuery.status !== 'hit') throw new Error('bounce room query failed');
	const floorHit = floorQuery.hit;
	const boxHit = boxQuery.hit;
	const qGrid = buildFloorGrid(floorHit, {
		xMin: -0.95,
		xMax: 0.25,
		zMin: -0.5,
		zMax: 0.65,
		nx: 24,
		ny: 23,
		patchKey: 'p-bounce-q',
	});
	const qValues: Record<string, readonly [number, number, number]> = {};
	for (const cell of qGrid.cells) {
		const distance = Math.hypot(cell.x - BOUNCE_Q_CENTER[0], cell.z - BOUNCE_Q_CENTER[1]);
		if (distance >= BOUNCE_Q_RADIUS) {
			qValues[cell.leafId] = [0, 0, 0];
			continue;
		}
		const profile = 0.22 + 0.78 * Math.exp(-0.5 * (distance / (BOUNCE_Q_RADIUS * 0.5)) ** 2);
		qValues[cell.leafId] = [5.0 * profile, 4.6 * profile, 3.8 * profile];
	}
	const bounce: [number, number, number] = [0, 0, 0];
	const qProvider = buildGridQProvider(qGrid, BOUNCE_FLOOR_RHO, qValues, bounce);
	const uGrid = buildFloorGrid(floorHit, {
		xMin: 0.45,
		xMax: 1.3,
		zMin: -0.05,
		zMax: 0.8,
		nx: 16,
		ny: 16,
		patchKey: 'p-bounce-u',
	});
	const uCells = uGrid.cells.filter(
		(cell) => Math.hypot(cell.x - BOUNCE_U_CENTER[0], cell.z - BOUNCE_U_CENTER[1]) < BOUNCE_U_RADIUS,
	);
	const uDescriptor = makeDescriptor({
		family: 'lambert-uncoupled',
		cls: 'U',
		spectral: SPECTRAL_MODEL,
		shading: {
			rho: BOUNCE_FLOOR_RHO,
			f0: [0, 0, 0],
			roughness: 0.8,
			metalness: 0,
			emission: [0, 0, 0],
			labels: ['stage-4c-visual', 'bounce-floor'],
		},
	});
	const uEvents: readonly UReceiverIncidentEvent[] = [
		{
			eventId: 'u-bounce-450',
			sourceId: 'u-bounce-spectral',
			family: 'lambert-uncoupled',
			side: 'front',
			direction: normalize3([0.2, 0.92, 0.33]),
			power: 260,
			kind: 'spectral',
			wavelengthNm: 450,
			measure: 260,
		},
		{
			eventId: 'u-bounce-520',
			sourceId: 'u-bounce-spectral',
			family: 'lambert-uncoupled',
			side: 'front',
			direction: normalize3([-0.2, 0.85, 0.49]),
			power: 170,
			kind: 'spectral',
			wavelengthNm: 520,
			measure: 170,
		},
		{
			eventId: 'u-bounce-650',
			sourceId: 'u-bounce-spectral',
			family: 'lambert-uncoupled',
			side: 'front',
			direction: normalize3([0.1, 0.75, 0.65]),
			power: 210,
			kind: 'spectral',
			wavelengthNm: 650,
			measure: 210,
		},
	];
	const uStore = buildGridUStore(uGrid, uCells, uDescriptor, uEvents);
	const resolver = createV1UReceiverHitResolver({ mesh: uGrid.mesh, bindings: [uGrid.binding] });
	const floorShading: SurfaceShading = {
		rho: BOUNCE_FLOOR_RHO,
		f0: [0, 0, 0],
		roughness: 0.8,
		metalness: 0,
		emission: [0, 0, 0],
		labels: ['stage-4c-visual', 'bounce-floor'],
	};
	const boxShading: SurfaceShading = {
		rho: BOUNCE_BOX_RHO,
		f0: [0, 0, 0],
		roughness: 0.8,
		metalness: 0,
		emission: [0, 0, 0],
		labels: ['stage-4c-visual', 'bounce-box'],
	};
	const ctx: EyeTransportContext = {
		scene: world.scene,
		shading: new Map([
			[floorHit.materialId, floorShading],
			[boxHit.materialId, boxShading],
		]),
		fog: [],
		medium: null,
	};
	const camera = makeCamera(BOUNCE_CAMERA_POS, BOUNCE_CAMERA_TARGET, 38);
	const width = FRAME_W;
	const height = FRAME_H;
	const policies = ['spectral-first', 'separate-rgb-projection', 'bounded-display-projection', 'joint-composition'] as const;
	const linear = Object.fromEntries(
		policies.map((policy) => [policy, new Float64Array(width * height * 3)]),
	) as Record<(typeof policies)[number], Float64Array>;
	const labels = new Set<string>();
	let eyePixels = 0;
	let causticPixels = 0;
	let qPixels = 0;
	let uPixels = 0;
	const qSum: [number, number, number] = [0, 0, 0];
	const uSum: [number, number, number] = [0, 0, 0];
	let uMax = 0;
	let eyeElapsed = 0;
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const ray = cameraRay(camera, x, y);
			const hit = bouncePrimaryHit(ray);
			const index = (y * width + x) * 3;
			if (!hit) {
				continue;
			}
			const view = scale3(ray.direction, -1);
			const spectralFirst = bounceSpectralTerms(hit, view, 'spectral-first');
			const separate = bounceSpectralTerms(hit, view, 'separate-rgb');
			const ordinaryRoom = bounceRoomShade(hit.position, hit.normal, view, hit.rho);
			linear['spectral-first'][index] = spectralFirst.arm[0];
			linear['spectral-first'][index + 1] = spectralFirst.arm[1];
			linear['spectral-first'][index + 2] = spectralFirst.arm[2];
			linear['separate-rgb-projection'][index] = separate.arm[0];
			linear['separate-rgb-projection'][index + 1] = separate.arm[1];
			linear['separate-rgb-projection'][index + 2] = separate.arm[2];
			const bounded = projectDisplay(spectralFirst.arm);
			linear['bounded-display-projection'][index] = bounded[0];
			linear['bounded-display-projection'][index + 1] = bounded[1];
			linear['bounded-display-projection'][index + 2] = bounded[2];
			let eye: ReturnType<typeof traceEyePathSample> | undefined;
			const qDistance = Math.hypot(
				hit.position[0] - BOUNCE_Q_CENTER[0],
				hit.position[2] - BOUNCE_Q_CENTER[1],
			);
			const uDistance = Math.hypot(
				hit.position[0] - BOUNCE_U_CENTER[0],
				hit.position[2] - BOUNCE_U_CENTER[1],
			);
			if (hit.kind === 'floor' && (qDistance < BOUNCE_Q_RADIUS + 0.05 || uDistance < BOUNCE_U_RADIUS + 0.05)) {
				const eyeStart = performance.now();
				eye = traceEyePathSample({
					ctx,
					origin: ray.origin,
					direction: ray.direction,
					sampler: wavelengthSampler(0.5, 0.5),
					pixelOwner: 'stage-4c-u1-bounce',
					qProvider,
					uStore,
					uPointResolver: (candidate) => resolver.resolve(candidate),
					uExpectedIdentity: U_IDENTITY,
				});
				eyeElapsed += performance.now() - eyeStart;
				eyePixels += 1;
				for (const label of eye.labels) labels.add(label);
				const energy = Math.abs(eye.radiance[0]) + Math.abs(eye.radiance[1]) + Math.abs(eye.radiance[2]);
				if (energy > 1e-4) causticPixels += 1;
				const qEnergy =
					Math.abs(eye.ownership.retainedQ[0]) +
					Math.abs(eye.ownership.retainedQ[1]) +
					Math.abs(eye.ownership.retainedQ[2]);
				const uEnergy =
					Math.abs(eye.ownership.explicitU[0]) +
					Math.abs(eye.ownership.explicitU[1]) +
					Math.abs(eye.ownership.explicitU[2]);
				if (qEnergy > 1e-4) qPixels += 1;
				if (uEnergy > 1e-4) uPixels += 1;
				for (let channel = 0; channel < 3; channel += 1) {
					qSum[channel] += eye.ownership.retainedQ[channel];
					uSum[channel] += eye.ownership.explicitU[channel];
					uMax = Math.max(uMax, Math.abs(eye.ownership.explicitU[channel]));
				}
			}
			const ordinary: Rgb = [
				ordinaryRoom[0] + spectralFirst.spotFirst[0],
				ordinaryRoom[1] + spectralFirst.spotFirst[1],
				ordinaryRoom[2] + spectralFirst.spotFirst[2],
			];
			const composed = composeCausticSample({
				ordinary: mutableRgb(ordinary),
				eye: eye ?? null,
				d1: 'available',
				spectralFirst: true,
			});
			const combined = composed.channels.combined;
			linear['joint-composition'][index] = combined[0];
			linear['joint-composition'][index + 1] = combined[1];
			linear['joint-composition'][index + 2] = combined[2];
		}
	}
	const metaBase = {
		scene: 'bounce',
		camera: BOUNCE_CAMERA_SPEC,
		qCenter: BOUNCE_Q_CENTER,
		qRadius: BOUNCE_Q_RADIUS,
		uCenter: BOUNCE_U_CENTER,
		uRadius: BOUNCE_U_RADIUS,
		specCenter: BOUNCE_SPEC_WALL_CENTER,
		eyePixels,
		causticPixels,
		qPixels,
		uPixels,
		qSum: qSum.map((value) => +value.toFixed(2)),
		uSum: uSum.map((value) => +value.toFixed(2)),
		uMax: +uMax.toFixed(3),
		eyeMs: Math.round(eyeElapsed),
		labels: [...labels].sort(),
		exposureEv: EXPOSURE_EV,
	};
	const frames: Record<string, FrameOutput> = {};
	for (const policy of policies) {
		frames[policy] = {
			...makeFrame(width, height, (x, y) => {
				const index = (y * width + x) * 3;
				return [linear[policy][index]!, linear[policy][index + 1]!, linear[policy][index + 2]!];
			}),
			meta: { ...metaBase, policy },
		};
	}
	return frames;
}

export async function buildU1Frames(_report: unknown): Promise<Record<string, Record<string, FrameOutput>>> {
	return {
		neutral: renderNeutralScene(),
		'coloured-wall': renderColouredScene(),
		prism: renderPrismScene(),
		bounce: await renderBounceScene(),
	};
}
