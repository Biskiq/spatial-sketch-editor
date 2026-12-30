import { FOLDED, PLACE } from '../folding';
import { BOUNCE_KERNEL as K } from '../../transport/bounce-filter';

/**
 * WS8 · the average over neighbours of `transport/bounce-filter.ts`, on the GPU: the same weights
 * from the same sums. Its programs: the weights and lights that the levels average, the shape of each layer, one level of the kernel, and what to
 * add to each pixel. A layer is one surface that one pixel sees.
 */
export const FILTER_WGSL = /* wgsl */ `
struct Size { width: u32, height: u32, layers: u32, channels: u32, gap: u32 }
struct Layer { next: i32, owner: i32, pixel: i32, spare: i32 }
@group(0) @binding(0) var<uniform> u: Size;
@group(0) @binding(1) var<storage, read> chain: array<Layer>;
@group(0) @binding(2) var<storage, read> first: array<i32>;
@group(0) @binding(3) var<storage, read> sums: array<f32>;
/** Position + spread, normal. */
@group(0) @binding(4) var<storage, read_write> shape: array<array<vec4f, 2>>;
@group(0) @binding(5) var<storage, read> before: array<f32>;
@group(0) @binding(6) var<storage, read_write> after: array<f32>;
const LIGHT = ${K.light}u;

fn stride() -> u32 { return LIGHT + u.channels; }
fn three(at: u32) -> vec3f { return vec3f(sums[at], sums[at + 1u], sums[at + 2u]); }

/** The weights and lights, which the levels average. */
@compute @workgroup_size(64) fn begin(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.layers) { return; }
	let values = 3u + u.channels;
	for (var c = 0u; c < values; c++) { after[g.x * values + c] = sums[g.x * stride() + 8u + c]; }
}

@compute @workgroup_size(64) fn place(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.layers) { return; }
	let at = g.x * stride();
	let n = three(at + 3u);
	let l = length(n);
	shape[g.x][0] = vec4f(three(at) / sums[at + 7u], 0.);
	shape[g.x][1] = vec4f(n / select(1., l, l > 0.), 0.);
}

/** A single near hit moves one pixel's mean way a lot, so neighbours share theirs. */
@compute @workgroup_size(64) fn spread(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.layers) { return; }
	let me = chain[g.x];
	let p = vec2i(me.pixel % i32(u.width), me.pixel / i32(u.width));
	let here = shape[g.x][0].xyz;
	var reach = 0.;
	var n = 0.;
	var apart = 0.;
	var beside = 0.;
	for (var j = -2; j <= 2; j++) {
		for (var i = -2; i <= 2; i++) {
			let q = p + vec2i(i, j);
			if (any(q < vec2i(0)) || q.x >= i32(u.width) || q.y >= i32(u.height)) { continue; }
			for (var o = first[q.y * i32(u.width) + q.x]; o >= 0; o = chain[o].next) {
				if (chain[o].owner != me.owner) { continue; }
				reach += sums[u32(o) * stride() + 6u];
				n += sums[u32(o) * stride() + 7u];
				if (abs(i) + abs(j) != 1) { continue; }
				apart += distance(shape[o][0].xyz, here);
				beside += 1.;
			}
		}
	}
	var s = max(${K.minSpread}, ${K.reachShare} * n / max(1e-9, reach));
	if (beside > 0.) { s = max(s, ${K.minSpreadPixels.toFixed(1)} * apart / beside); }
	shape[g.x][0].w = s;
}

@compute @workgroup_size(64) fn level(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.layers) { return; }
	var taps = array<f32, 5>(${K.taps.join(', ')});
	let me = chain[g.x];
	let p = vec2i(me.pixel % i32(u.width), me.pixel / i32(u.width));
	let a = shape[g.x][0];
	let normal = shape[g.x][1].xyz;
	let values = 3u + u.channels;
	var out: array<f32, 9>;
	var total = 0.;
	for (var j = -2; j <= 2; j++) {
		for (var i = -2; i <= 2; i++) {
			let q = p + vec2i(i, j) * i32(u.gap);
			if (any(q < vec2i(0)) || q.x >= i32(u.width) || q.y >= i32(u.height)) { continue; }
			for (var o = first[q.y * i32(u.width) + q.x]; o >= 0; o = chain[o].next) {
				if (chain[o].owner != me.owner) { continue; }
				let b = shape[o][0];
				let facing = dot(normal, shape[o][1].xyz);
				if (!(facing > 0.)) { continue; }
				// Both ways alike: light from a tight corner stays in it.
				let s = min(a.w, b.w);
				let d = b.xyz - a.xyz;
				let off = dot(d, normal) / (${K.planeShare} * s);
				let exponent = dot(d, d) / (2. * s * s) + off * off;
				if (exponent > 12.) { continue; }
				// To the 32nd: five squares.
				var turned = facing * facing;
				turned *= turned; turned *= turned; turned *= turned; turned *= turned;
				let k = taps[i + 2] * taps[j + 2] * exp(-exponent) * turned;
				total += k;
				for (var c = 0u; c < values; c++) { out[c] += k * before[u32(o) * values + c]; }
			}
		}
	}
	for (var c = 0u; c < values; c++) { after[g.x * values + c] = out[c] / total; }
}

/** What to add to the sums of each pixel. */
@compute @workgroup_size(64) fn settle(${FOLDED}) {
	let g = vec2u(${PLACE}, 0u);
	if (g.x >= u.width * u.height) { return; }
	let values = 3u + u.channels;
	for (var c = 0u; c < u.channels; c++) {
		var sum = 0.;
		for (var o = first[g.x]; o >= 0; o = chain[o].next) {
			let raw = u32(o) * stride();
			let mean = u32(o) * values;
			let own = sums[raw + 8u + c % 3u];
			let weight = before[mean + c % 3u];
			// Light that did not come through the bounce cannot be shared by its weight.
			if (own > ${K.leastWeight} && weight > ${K.leastWeight}) {
				sum += own / weight * before[mean + 3u + c] - sums[raw + LIGHT + c];
			}
		}
		after[g.x * u.channels + c] = sum;
	}
}
`;
