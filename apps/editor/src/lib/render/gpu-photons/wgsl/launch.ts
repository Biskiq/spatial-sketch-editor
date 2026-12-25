/**
 * WS9 · where a budgeted path starts, on the GPU: `forward-emission.ts` and the launch guide, with
 * the same draws. A box is entered through exactly one of its faces that look at the light, so each
 * box adds one term to the density.
 */
export const SOURCE_KIND = { distant: 0, sky: 1, point: 2, rect: 3, disc: 4 } as const;
/** Rows of four words of one source, of one of its boxes, and of the tables of a box. */
export const SOURCE_ROWS = 9;
export const BOX_ROWS = 2;
export const FACE_TABLE_WORDS = 68;

export const LAUNCH_WGSL = /* wgsl */ `
fn numbers(row: u32) -> vec4u { return bitcast<vec4u>(launch[row]); }
fn launchFloat(row: u32, i: u32) -> f32 { return launch[row + (i >> 2u)][i & 3u]; }

var<private> drawA: u32;
var<private> drawB: u32;
fn wordOf(dimension: u32, lane: u32) -> u32 {
	var word = hashed(drawA ^ hashed(drawB ^ hashed(dimension + 0x2545f491u)));
	if (lane != 0u) {
		word = hashed(word ^ hashed(lane + 0x632be5abu));
		word = hashed(word ^ hashed(0x632be5abu));
	}
	return word;
}
fn launchDraw(slot: u32) -> f32 { return unit(wordOf(slot, 0u)); }

struct Launched { origin: vec3f, direction: vec3f, score: vec3f }

struct Source {
	kind: u32, boxCount: u32, boxes: u32,
	center: vec3f, radius: f32,
	axis: vec3f, reach: f32,
	light: vec3f, size: f32,
	general: f32,
	/** How a near light fades beyond the square of the distance. */
	decay: f32, range: f32,
}
var<private> source: Source;

fn facesOf(lo: vec3f, hi: vec3f, far: bool, v: vec3f) -> array<f32, 6> {
	var weights = array<f32, 6>();
	for (var f = 0u; f < 6u; f++) {
		let axis = f >> 1u;
		let s = select(-1., 1., (f & 1u) == 1u);
		let i = (axis + 1u) % 3u;
		let j = (axis + 2u) % 3u;
		let a = hi[i] - lo[i];
		let b = hi[j] - lo[j];
		if (!(a > 0.) || !(b > 0.)) { continue; }
		if (far) {
			let c = s * v[axis];
			if (c > 1e-4) { weights[f] = a * b * c; }
			continue;
		}
		var middle = 0.5 * (lo + hi);
		middle[axis] = select(lo[axis], hi[axis], s > 0.);
		let away = v - middle;
		let h = s * away[axis];
		let d = length(away);
		if (h > 1e-9 && h > 1e-4 * (d + 0.5 * (a + b))) { weights[f] = a * b * h / (d * d * d); }
	}
	return weights;
}
fn totalOf(w: array<f32, 6>) -> f32 { return w[0] + w[1] + w[2] + w[3] + w[4] + w[5]; }

/** How much more often than evenly a fitted face is hit in this bin. */
fn binGain(tables: u32, f: u32, bin: u32) -> f32 {
	if (tables == NONE) { return 1.; }
	let at = ${FACE_TABLE_WORDS}u * f;
	if (launchFloat(tables, at + 65u) == 0.) { return 1.; }
	return 64. * (launchFloat(tables, at + bin + 1u) - launchFloat(tables, at + bin));
}
/** Density of a box at a line through \`x\` along \`d\`, over area or over angle; \`base\` when it has no face. */
fn boxDensity(row: u32, far: bool, x: vec3f, d: vec3f, base: f32) -> f32 {
	let r0 = launch[row];
	let r1 = launch[row + 1u];
	let lo = r0.xyz;
	let hi = r1.xyz;
	let toward = select(x, -d, far);
	var weights = facesOf(lo, hi, far, toward);
	let total = totalOf(weights);
	if (!(total > 0.)) { return base; }
	let tolerance = 1e-6 * max(vec3f(1.), max(abs(lo), abs(hi)));
	for (var f = 0u; f < 6u; f++) {
		if (!(weights[f] > 0.)) { continue; }
		let axis = f >> 1u;
		let i = (axis + 1u) % 3u;
		let j = (axis + 2u) % 3u;
		let c = select(1., -1., (f & 1u) == 1u) * d[axis];
		if (!(c > 0.)) { continue; }
		let t = (select(lo[axis], hi[axis], (f & 1u) == 1u) - x[axis]) / d[axis];
		if (!far && !(t > 0.)) { continue; }
		let at = x + t * d;
		if (at[i] < lo[i] - tolerance[i] || at[i] > hi[i] + tolerance[i]) { continue; }
		if (at[j] < lo[j] - tolerance[j] || at[j] > hi[j] + tolerance[j]) { continue; }
		let a = hi[i] - lo[i];
		let b = hi[j] - lo[j];
		let bin = 8u * u32(clamp(floor(8. * (at[i] - lo[i]) / a), 0., 7.)) + u32(clamp(floor(8. * (at[j] - lo[j]) / b), 0., 7.));
		let density = weights[f] / total * binGain(bitcast<u32>(r1.w), f, bin) / (a * b * c);
		return select(density * t * t, density, far);
	}
	return 0.;
}
struct Aimed { point: vec3f, density: f32, axis: u32, valid: bool }
/** A point on a face of the box, drawn as the guide draws it; \`density\` lacks the way to it. */
fn aimAt(row: u32, far: bool, toward: vec3f, u1: f32, u2: f32, choice: f32) -> Aimed {
	let r0 = launch[row];
	let r1 = launch[row + 1u];
	let lo = r0.xyz;
	let hi = r1.xyz;
	var weights = facesOf(lo, hi, far, toward);
	let total = totalOf(weights);
	if (!(total > 0.)) { return Aimed(vec3f(0.), 0., 0u, false); }
	var f = 0u;
	var sum = 0.;
	for (var k = 0u; k < 6u; k++) {
		if (!(weights[k] > 0.)) { continue; }
		f = k;
		sum += weights[k] / total;
		if (choice < sum) { break; }
	}
	let tables = bitcast<u32>(r1.w);
	var s = u1;
	var t = u2;
	if (tables != NONE && launchFloat(tables, ${FACE_TABLE_WORDS}u * f + 65u) != 0.) {
		let at = ${FACE_TABLE_WORDS}u * f;
		var low = 0u;
		var high = 63u;
		while (low < high) {
			let mid = (low + high + 1u) >> 1u;
			if (launchFloat(tables, at + mid) <= u1) { low = mid; } else { high = mid - 1u; }
		}
		let from_ = launchFloat(tables, at + low);
		let within = clamp((u1 - from_) / (launchFloat(tables, at + low + 1u) - from_), 0., 0.99999994);
		s = (f32(low >> 3u) + within) / 8.;
		t = (f32(low & 7u) + u2) / 8.;
	}
	let bin = 8u * min(7u, u32(8. * s)) + min(7u, u32(8. * t));
	let axis = f >> 1u;
	let i = (axis + 1u) % 3u;
	let j = (axis + 2u) % 3u;
	let a = hi[i] - lo[i];
	let b = hi[j] - lo[j];
	var point = vec3f(0.);
	point[axis] = select(lo[axis], hi[axis], (f & 1u) == 1u);
	point[i] = lo[i] + s * a;
	point[j] = lo[j] + t * b;
	return Aimed(point, weights[f] / total * binGain(tables, f, bin) / (a * b), axis, true);
}
/** Density of the whole mixture; \`own\` is that of the box it aimed at. */
fn mixture(aim: u32, own: f32, far: bool, x: vec3f, d: vec3f, base: f32) -> f32 {
	var sum = source.general * base;
	for (var b = 0u; b < source.boxCount; b++) {
		let row = source.boxes + ${BOX_ROWS}u * b;
		let share = launch[row].w;
		if (share == 0.) { continue; }
		if (b + 1u == aim) { sum += share * own; }
		else { sum += share * boxDensity(row, far, x, d, base); }
	}
	return sum;
}

fn onDisc(u1: f32, u2: f32) -> vec2f {
	let a = 2. * u1 - 1.;
	let b = 2. * u2 - 1.;
	if (a == 0. && b == 0.) { return vec2f(0.); }
	if (abs(a) > abs(b)) {
		let phi = PI / 4. * (b / a);
		return a * vec2f(cos(phi), sin(phi));
	}
	let phi = PI / 2. - PI / 4. * (a / b);
	return b * vec2f(cos(phi), sin(phi));
}
fn alongSphere(z: f32, phi: f32) -> vec3f {
	let s = sqrt(max(0., 1. - z * z));
	return vec3f(s * cos(phi), z, s * sin(phi));
}
fn cellOfSky(d: vec3f, columns: u32, rows: u32) -> u32 {
	let theta = atan2(length(d.xz), d.y);
	var phi = atan2(d.z, d.x);
	if (phi < 0.) { phi += 2. * PI; }
	let j = min(rows - 1u, u32(theta / PI * f32(rows)));
	return j * columns + min(columns - 1u, u32(phi / (2. * PI) * f32(columns)));
}
fn skyPair(table: u32, i: u32) -> vec2f {
	let r = launch[table + (i >> 1u)];
	return select(r.xy, r.zw, (i & 1u) == 1u);
}
struct SkyDraw { direction: vec3f, pdf: f32 }
fn drawSky(table: u32, share: f32, choice: f32, u1: f32, u2: f32) -> SkyDraw {
	let even = (1. - share) / (4. * PI);
	if (choice >= share) {
		let d = alongSphere(1. - 2. * u1, 2. * PI * u2);
		return SkyDraw(d, share * skyPair(table, cellOfSky(d, 64u, 32u)).y + even);
	}
	let v = choice / share;
	var low = 0u;
	var high = 2047u;
	while (low < high) {
		let mid = (low + high) >> 1u;
		if (skyPair(table, mid).x <= v) { low = mid + 1u; } else { high = mid; }
	}
	let j = f32(low >> 6u);
	let c0 = cos(j * PI / 32.);
	let c1 = cos((j + 1.) * PI / 32.);
	let d = alongSphere(c0 + u1 * (c1 - c0), (f32(low & 63u) + u2) * 2. * PI / 64.);
	return SkyDraw(d, share * skyPair(table, low).y + even);
}

/** \`aim\` is zero for a path that starts anywhere, and one more than its box otherwise. */
fn launchPath(at: u32, aim: u32) -> Launched {
	let n0 = numbers(at);
	let r2 = launch[at + 2u];
	let r3 = launch[at + 3u];
	let r4 = launch[at + 4u];
	let r7 = launch[at + 7u];
	source = Source(n0.x, n0.z, n0.w, r2.xyz, r2.w, r3.xyz, r3.w, r4.xyz, r4.w, r7.z, r7.x, r7.y);
	let row = source.boxes + ${BOX_ROWS}u * (aim - 1u);
	let pos1 = launchDraw(0u);
	let pos2 = launchDraw(1u);
	let dir1 = launchDraw(2u);
	let dir2 = launchDraw(3u);
	let choice = launchDraw(5u);
	let fallback = launchDraw(7u);
	if (source.kind == ${SOURCE_KIND.distant}u || source.kind == ${SOURCE_KIND.sky}u) {
		var toward = source.axis;
		var light = source.light;
		if (source.kind == ${SOURCE_KIND.sky}u) {
			let n8 = numbers(at + 8u);
			let sky = drawSky(n8.w, r7.w, choice, dir1, dir2);
			toward = sky.direction;
			light *= launch[n8.z + cellOfSky(toward, n8.x, n8.y)].xyz / sky.pdf;
		} else if (source.size > 0.) { toward = coneOf(source.axis, source.size, dir1, dir2); }
		let base = 1. / (PI * source.radius * source.radius);
		let f = frameOf(toward);
		let disc = source.radius * onDisc(pos1, pos2);
		// The density depends on the line alone, so it is found near the scene, not at its far start.
		var x = source.center + disc.x * f.t + disc.y * f.b;
		var own = base;
		if (aim != 0u) {
			let target_ = aimAt(row, true, toward, pos1, pos2, fallback);
			if (target_.valid) {
				x = target_.point;
				own = target_.density / abs(toward[target_.axis]);
			}
		}
		let pdf = mixture(aim, own, true, x, -toward, base);
		return Launched(x + (source.reach - dot(x - source.center, toward)) * toward, -toward, light / pdf);
	}
	var origin = source.center;
	var direction: vec3f;
	var base: f32;
	let r5 = launch[at + 5u];
	let r6 = launch[at + 6u];
	if (source.kind == ${SOURCE_KIND.point}u) {
		if (r5.w > -2.) {
			let z = 1. - dir1 * (1. - r5.w);
			let s = sqrt(max(0., 1. - z * z));
			let f = frameOf(source.axis);
			direction = s * cos(2. * PI * dir2) * f.t + s * sin(2. * PI * dir2) * f.b + z * source.axis;
			base = 1. / (2. * PI * (1. - r5.w));
		} else {
			direction = alongSphere(1. - 2. * dir1, 2. * PI * dir2);
			base = 1. / (4. * PI);
		}
	} else {
		if (source.kind == ${SOURCE_KIND.rect}u) {
			origin += (2. * pos1 - 1.) * r5.xyz + (2. * pos2 - 1.) * r6.xyz;
		} else {
			let f = frameOf(source.axis);
			let disc = source.radius * onDisc(pos1, pos2);
			origin += disc.x * f.t + disc.y * f.b;
		}
		origin += 1e-5 * source.axis;
		let local = sampleCosine(dir1, dir2);
		direction = toWorld(frameOf(source.axis), local);
		base = local.z / PI;
	}
	var own = base;
	if (aim != 0u) {
		let target_ = aimAt(row, false, origin, dir1, dir2, fallback);
		if (target_.valid) {
			let way = target_.point - origin;
			direction = normalize(way);
			base = baseToward(r5.w, direction, base);
			own = target_.density * dot(way, way) / abs(direction[target_.axis]);
		}
	}
	let pdf = mixture(aim, own, false, origin, direction, base);
	if (!(pdf > 0.)) { return Launched(origin, direction, vec3f(0.)); }
	var factor = 1.;
	if (source.kind == ${SOURCE_KIND.point}u) {
		if (r5.w > -2.) {
			let c = dot(direction, source.axis);
			factor = select(select(0., 1., c >= r5.w), smoothstep(r5.w, max(r6.w, r5.w + 1e-7), c), r6.w > r5.w);
		}
	} else { factor = max(0., dot(direction, source.axis)) * source.size; }
	return Launched(origin, direction, source.light * factor / pdf);
}
/** What a near light's own draw gives a direction. */
fn baseToward(cosOuter: f32, direction: vec3f, sphere: f32) -> f32 {
	let c = dot(direction, source.axis);
	if (source.kind != ${SOURCE_KIND.point}u) { return max(0., c) / PI; }
	if (cosOuter > -2.) { return select(0., 1. / (2. * PI * (1. - cosOuter)), c >= cosOuter); }
	return sphere;
}
`;
