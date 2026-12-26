/** WS8 · one wavelength of a path (\`transport/spectrum.ts\`). A band of zero is the three colours. */
import { SPECTRUM_DUAL } from '../../transport/spectrum';

const row = (k: number) => SPECTRUM_DUAL.map((r) => r[k]!.toExponential(9)).join(', ');

export const SPECTRUM_WGSL = /* wgsl */ `
fn lobeAt(x: f32, mu: f32, s1: f32, s2: f32) -> f32 {
	let t = (x - mu) / select(s2, s1, x < mu);
	return exp(-0.5 * t * t);
}
fn targetWeights(l: f32) -> vec3f {
	let x = 1.056 * lobeAt(l, 599.8, 37.9, 31.) + 0.362 * lobeAt(l, 442., 16., 26.7) - 0.065 * lobeAt(l, 501.1, 20.4, 26.2);
	let y = 0.821 * lobeAt(l, 568.8, 46.9, 40.5) + 0.286 * lobeAt(l, 530.9, 16.3, 31.1);
	let z = 1.217 * lobeAt(l, 437., 11.8, 36.) + 0.681 * lobeAt(l, 459., 26., 13.8);
	return vec3f(
		3.2404542 * x - 1.5371385 * y - 0.4985314 * z,
		-0.969266 * x + 1.8760108 * y + 0.041556 * z,
		0.0556434 * x - 0.2040259 * y + 1.0572252 * z);
}
/** What a single value at this wavelength adds to each colour, over its density. */
fn projectionOver(l: f32) -> vec3f {
	let t = targetWeights(l);
	return 400. * vec3f(
		dot(t, vec3f(${row(0)})),
		dot(t, vec3f(${row(1)})),
		dot(t, vec3f(${row(2)})));
}
fn upsample(c: vec3f, l: f32) -> f32 {
	let blue = 1. - smoothstep(480., 510., l);
	let red = smoothstep(570., 600., l);
	return c.x * red + c.y * (1. - blue - red) + c.z * blue;
}
fn tint(c: vec3f, band: f32) -> vec3f {
	if (band == 0.) { return c; }
	return vec3f(upsample(c, band));
}
fn untint(c: vec3f, band: f32) -> vec3f {
	if (band == 0.) { return c; }
	return c.x * projectionOver(band);
}
fn sampleWavelength(rotation: f32, index: u32) -> f32 {
	return 380. + 400. * fract(f32(reverseBits(index)) * 2.3283064365386963e-10 + rotation);
}
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;
