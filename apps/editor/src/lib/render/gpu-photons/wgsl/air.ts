/**
 * G4 · what the air takes from light on its way: the boxes of fog that it crosses, and the clouds
 * above. `weather/bounds.ts` and `weather/clouds.ts` define both. Reads the rows after those of the
 * area lights, as `packAir` writes them.
 */
import { CLOUD_STEPS } from '../../weather/clouds';

export const AIR_ROWS = { header: 1, fog: 3, cloud: 2 } as const;

export const AIR_WGSL = /* wgsl */ `
fn airRow() -> u32 { return u.rects + 3u * u.rectCount; }
/** The share of light that is left after \`far\` metres through the fog. */
fn throughFog(o: vec3f, d: vec3f, far: f32) -> f32 {
	let from_ = airRow();
	let count = bitcast<u32>(launch[from_].x);
	var depth = 0.;
	for (var i = 0u; i < count; i++) {
		let row = from_ + ${AIR_ROWS.header}u + ${AIR_ROWS.fog}u * i;
		let centre = launch[row];
		let size = launch[row + 1u];
		let c = size.w;
		let s = launch[row + 2u].x;
		let p = o - centre.xyz;
		let q = vec3f(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
		let v = vec3f(d.x * c - d.z * s, d.y, d.x * s + d.z * c);
		var start = 0.;
		var end = far;
		for (var k = 0u; k < 3u; k++) {
			if (v[k] == 0.) {
				if (abs(q[k]) >= size[k]) { end = 0.; }
				continue;
			}
			let a = (-size[k] - q[k]) / v[k];
			let b = (size[k] - q[k]) / v[k];
			start = max(start, min(a, b));
			end = min(end, max(a, b));
		}
		depth += max(0., end - start) * centre.w;
	}
	return exp(-depth);
}

struct Cloud { base: f32, height: f32, depth: f32, cover: f32, shift: vec2f, turn: f32 }
/** How much cloud there is over a place, on a pattern that repeats every 4096 m. */
fn cloudCover(c: Cloud, at_: vec2f) -> f32 {
	let p = fract((at_ - c.shift) / 4096.) * ${2 * Math.PI};
	let noise = 0.55 * cos(3. * p.x + p.y + c.turn) + 0.3 * sin(2. * p.x - 5. * p.y + 2. * c.turn)
		+ 0.15 * cos(9. * p.x + 7. * p.y - 3. * c.turn);
	return c.cover + min(c.cover, 1. - c.cover) * noise;
}
fn cloudDepth(c: Cloud, o: vec3f, d: vec3f) -> f32 {
	var near = 0.;
	var far = 1e5;
	if (d.y == 0.) {
		if (!(o.y > c.base && o.y < c.base + c.height)) { return 0.; }
	} else {
		let a = (c.base - o.y) / d.y;
		let b = (c.base + c.height - o.y) / d.y;
		near = max(0., min(a, b));
		far = max(0., max(a, b));
	}
	let ds = (far - near) / ${CLOUD_STEPS}.;
	if (!(ds > 0.)) { return 0.; }
	var sum = 0.;
	for (var i = 0u; i < ${CLOUD_STEPS}u; i++) {
		let p = o + d * (near + (f32(i) + 0.5) * ds);
		let h = (p.y - c.base) / c.height;
		if (h > 0. && h < 1.) { sum += 30. * h * h * (1. - h) * (1. - h) * cloudCover(c, p.xz); }
	}
	return sum * ds * c.depth / c.height;
}
/** The share of the light from \`d\` that the clouds let through to a place. */
fn throughCloud(o: vec3f, d: vec3f) -> f32 {
	let header = numbers(airRow());
	if (header.y == 0u) { return 1.; }
	let a = launch[header.y];
	let b = launch[header.y + 1u];
	let c = Cloud(a.x, a.y, a.z, a.w, b.xy, b.z);
	if (d.y <= 0. || o.y > c.base) { return exp(-cloudDepth(c, o, d)); }
	// Below the clouds their shadow is known every 32 m.
	let p = (o.xz + d.xz * ((c.base - o.y) / d.y)) / 32.;
	let cell = floor(p);
	let t = p - cell;
	var depth = 0.;
	for (var k = 0u; k < 4u; k++) {
		let corner = vec2f(f32(k & 1u), f32(k >> 1u));
		let w = mix(1. - t, t, corner);
		let node_ = cell + corner;
		let place = 32. * (node_ - 128. * floor(node_ / 128.));
		depth += w.x * w.y * cloudDepth(c, vec3f(place.x, c.base, place.y), d);
	}
	return exp(-depth);
}
`;
