import { TYPE_C_COLS, TYPE_C_ROWS } from '../../g4/forward-emission';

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
	/** Of a light with a measured profile: its table, and the ways that its paths choose. */
	shape: u32, ways: u32, share: f32,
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
	for (var f = 0u; f < 6u; f++) {
		if (!(weights[f] > 0.)) { continue; }
		let axis = f >> 1u;
		let i = (axis + 1u) % 3u;
		let j = (axis + 2u) % 3u;
		let c = select(1., -1., (f & 1u) == 1u) * d[axis];
		if (!(c > 0.)) { continue; }
		let t = (select(lo[axis], hi[axis], (f & 1u) == 1u) - x[axis]) / d[axis];
		if (!far && !(t > 0.)) { continue; }
		// Along the face and as a share of it, so that no part of it is as coarse as the World's own
		// coordinates. A point is drawn on the face and never beyond, so nothing beyond has a density.
		let a = hi[i] - lo[i];
		let b = hi[j] - lo[j];
		let u = ((x[i] - lo[i]) + t * d[i]) / a;
		let v = ((x[j] - lo[j]) + t * d[j]) / b;
		if (!(u >= 0. && u <= 1. && v >= 0. && v <= 1.)) { continue; }
		let bin = 8u * min(7u, u32(8. * u)) + min(7u, u32(8. * v));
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

/** Ways about the axis, in ${TYPE_C_ROWS} rings of ${TYPE_C_COLS}, by the light that each one gets. */
fn wayOf(z: f32, turn: f32) -> vec3f {
	let s = sqrt(max(0., 1. - z * z));
	let f = frameOf(source.axis);
	return s * cos(turn) * f.t + s * sin(turn) * f.b + z * source.axis;
}
fn profilePdf(least: f32, d: vec3f) -> f32 {
	let z = dot(d, source.axis);
	if (z < least) { return 0.; }
	let f = frameOf(source.axis);
	var turn = atan2(dot(d, f.b), dot(d, f.t));
	if (turn < 0.) { turn += 2. * PI; }
	let ring = min(${TYPE_C_ROWS - 1}u, u32(max(0., (1. - z) / (1. - least) * ${TYPE_C_ROWS}.)));
	let place = min(${TYPE_C_COLS - 1}u, u32(turn / (2. * PI) * ${TYPE_C_COLS}.));
	return source.share * skyPair(source.ways, ring * ${TYPE_C_COLS}u + place).y + (1. - source.share) / (2. * PI * (1. - least));
}
fn drawProfile(least: f32, choice: f32, u1: f32, u2: f32) -> vec3f {
	if (choice >= source.share) { return wayOf(1. - u1 * (1. - least), 2. * PI * u2); }
	let wanted = choice / source.share;
	var low = 0u;
	var high = ${TYPE_C_ROWS * TYPE_C_COLS - 1}u;
	while (low < high) {
		let mid = (low + high) >> 1u;
		if (skyPair(source.ways, mid).x <= wanted) { low = mid + 1u; } else { high = mid; }
	}
	let ring = f32(low / ${TYPE_C_COLS}u) + u1;
	return wayOf(1. - ring * (1. - least) / ${TYPE_C_ROWS}., (f32(low % ${TYPE_C_COLS}u) + u2) * 2. * PI / ${TYPE_C_COLS}.);
}

/** \`aim\` is zero for a path that starts anywhere, and one more than its box otherwise. */
fn launchPath(at: u32, aim: u32) -> Launched {
	let n0 = numbers(at);
	let r2 = launch[at + 2u];
	let r3 = launch[at + 3u];
	let r4 = launch[at + 4u];
	let r7 = launch[at + 7u];
	source = Source(n0.x, n0.z, n0.w, r2.xyz, r2.w, r3.xyz, r3.w, r4.xyz, r4.w, r7.z, r7.x, r7.y, 0u, 0u, r7.w);
	if (source.kind == ${SOURCE_KIND.point}u) { let n8 = numbers(at + 8u); source.shape = n8.x; source.ways = n8.y; }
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
		if (source.shape != 0u) {
			direction = drawProfile(max(-1., r5.w), choice, dir1, dir2);
			base = profilePdf(max(-1., r5.w), direction);
		} else if (r5.w > -2.) {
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
		if (source.shape != 0u) { factor *= profileFactor(source.shape, direction); }
	} else { factor = max(0., dot(direction, source.axis)) * source.size; }
	return Launched(origin, direction, source.light * factor / pdf);
}
/** What a near light's own draw gives a direction. */
fn baseToward(cosOuter: f32, direction: vec3f, sphere: f32) -> f32 {
	let c = dot(direction, source.axis);
	if (source.kind != ${SOURCE_KIND.point}u) { return max(0., c) / PI; }
	if (source.shape != 0u) { return profilePdf(max(-1., cosOuter), direction); }
	if (cosOuter > -2.) { return select(0., 1. / (2. * PI * (1. - cosOuter)), c >= cosOuter); }
	return sphere;
}
`;
