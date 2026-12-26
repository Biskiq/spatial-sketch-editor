/**
 * Light that glass and polished metal throw, frame by frame.
 *
 * `look_` finds what each pixel sees. `throw_` sends photons at each body that throws light, by the
 * laws of the settled photons, and drops them where they land into the pixel that sees that place.
 * `carry_` takes what was found before over to another view or another World. `spread_` and `show_`
 * look around each pixel as far as it takes to know its light, and no further. What comes out is
 * light that arrives, so a surface reads it as it reads any light.
 */
import { SHEET_WGSL } from '../gpu-photons/wgsl/sheet';
import { INTERSECT_WGSL } from '../gpu-view/wgsl/intersect';
import { PATCH_AT_WGSL } from '../gpu-view/wgsl/patch-at';
import { MATERIALS_WGSL } from '../gpu-view/wgsl/materials';
import { HASH_WGSL } from '../gpu-view/wgsl/random';
import { SCATTER_WGSL } from '../gpu-view/wgsl/scatter';
import { SKY_RADIANCE_WGSL } from '../gpu-view/wgsl/world';
import { LAMP, MOST_MOVES } from './wgsl';

/** The fourth kind of a source, after those of `LAMP`. */
export const SKY_JOB = 3;
/** One lamp or the sky at one body. */
export const JOB_WORDS = 24;
/** Of each body that was moved: its number, and three rows of the way back. */
export const MOVED_WORDS = 16;
/** Jobs at most; the bodies that were moved follow them. */
export const MOST_JOBS = 96;
/** Parts of the sky each way, alike in size: between heights, and around. */
export const SKY_BANDS = 32;
export const SKY_TURNS = 32;
/** Where the first table of a sky starts among the jobs, in words: behind the bodies that were moved. */
export const SKY_TABLES = MOST_JOBS * JOB_WORDS + MOST_MOVES * MOVED_WORDS;
/** Of each patch: light in three colours, from panes and from bodies. */
export const FLUX_WORDS = 8;
export const FRAME_WORDS = 80;
export const THROW_GROUP = 64;
/** Twice light in three colours and the sum of its squares: from panes, and from bodies. */
export const CELL_WORDS = 8;
/** What squares are divided by, so that they fit. */
const SQUARES = 64;
/** A photon fainter than this may leave no square behind, by chance: its light is no better known for it. */
const FAINT = Math.sqrt(SQUARES);
/** Times that light is spread around, each time twice as far. */
export const SPREADS = 5;
const BOUNCES = 16;
/**
 * Light goes almost straight on through a pane that is smoother than this. What it meets next then
 * decides whose light it is, so that a body behind a window is aimed at and not found by chance.
 */
export const THIN = 0.1;

const FRAME = /* wgsl */ `
struct Uniforms {
	entries: u32, triangles: u32, normals: u32, seed: u32,
	skyImage: u32, skyWidth: u32, skyHeight: u32, jobs: u32,
	width: u32, height: u32, photons: u32, groups: u32,
	/** The eye, and what turns light into the numbers that are added up. */
	eye: vec4f,
	/** Area of a pixel one metre ahead, how far away far light starts, and what turns sums into the picture. */
	pixel: vec4f,
	/** What turns light on patches into numbers, patches, and bodies that were moved. */
	flux: vec4f,
	/** What earlier light counts for, frames since it was found, and whether glass parts colours. */
	share: vec4f,
	/** Frames that light from panes and from bodies is taken along for, at most. */
	taken: vec4f,
	view: mat4x4f,
	/** The view that earlier light was found for. */
	before: mat4x4f, eyeBefore: vec4f,
	/** The way to the middle of the first pixel, and on to the next ones. */
	corner: vec4f, right: vec4f, down: vec4f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
`;
/** What a pixel sees: the place, and the side of the surface that faces the eye. */
const SEEN = /* wgsl */ `
struct Seen { position: vec3f, normal: u32 }
fn normalOf(s: Seen) -> vec3f {
	let e = unpack2x16snorm(s.normal);
	let n = vec3f(e, 1. - abs(e.x) - abs(e.y));
	let t = max(-n.z, 0.);
	return normalize(vec3f(n.xy - select(vec2f(-t), vec2f(t), n.xy >= vec2f(0.)), n.z));
}
fn pack(n: vec3f) -> u32 {
	let p = n / (abs(n.x) + abs(n.y) + abs(n.z));
	let folded = (1. - abs(p.yx)) * select(vec2f(-1.), vec2f(1.), p.xy >= vec2f(0.));
	// No normal is packed as nothing, which stands for a pixel that sees no surface.
	return pack2x16snorm(select(folded, p.xy, p.z >= 0.)) | 1u;
}
`;
export const LOOK_PROGRAM = [
	FRAME,
	SEEN,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> seen: array<Seen>;
@group(0) @binding(3) var<storage, read> world: array<vec4f>;
`,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	/* wgsl */ `
@compute @workgroup_size(8, 8)
fn look_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.width || id.y >= u.height) { return; }
	let d = normalize(u.corner.xyz + f32(id.x) * u.right.xyz + f32(id.y) * u.down.xyz);
	backsBlock = false;
	var from_ = Start(u.eye.xyz, vec3f(0.), NONE, 0u);
	var found = Seen(vec3f(0.), 0u);
	for (var k = 0u; k < 8u; k++) {
		let h = nearestHit(from_, d);
		if (overflowed || !(h.t < FAR)) { break; }
		let s = surfacePoint(h, from_, d);
		if ((entryInfo(h.entry).w & F_SHEET) == 0u) {
			found = Seen(s.position, pack(select(-s.normal, s.normal, dot(s.normal, d) < 0.)));
			break;
		}
		from_ = Start(s.position, s.normal, h.entry, h.slot);
	}
	seen[id.y * u.width + id.x] = found;
}
`,
].join('\n');

export const THROW_PROGRAM = [
	FRAME,
	SEEN,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> geometry: array<vec4u>;
@group(0) @binding(2) var<storage, read> world: array<vec4f>;
@group(0) @binding(3) var<storage, read> jobs: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> cells: array<atomic<u32>>;
/** How many photons of each job landed anywhere; then the light that landed on each patch. */
@group(0) @binding(5) var<storage, read_write> landed: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> seen: array<Seen>;
@group(0) @binding(7) var<storage, read> patches: array<vec4u>;
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`,
	INTERSECT_WGSL,
	MATERIALS_WGSL,
	HASH_WGSL,
	SCATTER_WGSL,
	SKY_RADIANCE_WGSL,
	SHEET_WGSL,
	PATCH_AT_WGSL,
	/* wgsl */ `
var<private> stream: u32;
var<private> drawn: u32;
fn next() -> f32 {
	drawn++;
	return unit(hashed(stream ^ hashed(drawn * 0x9e3779b9u + 0x2545f491u)));
}
fn spareDraw() -> f32 { return next(); }
/** A cone from \`from_\` that holds a ball: a direction in it and the angle it covers. */
fn toBall(from_: vec3f, center: vec3f, radius: f32) -> vec4f {
	let way = center - from_;
	let far = length(way);
	if (far <= radius * 1.0001) {
		let z = 1. - 2. * next();
		let s = sqrt(max(0., 1. - z * z));
		let phi = 2. * PI * next();
		return vec4f(s * cos(phi), z, s * sin(phi), 4. * PI);
	}
	let q = radius / far;
	let angle = 2. * PI * q * q / (1. + sqrt(1. - q * q));
	return vec4f(coneOf(way / far, angle, next(), next()), angle);
}
struct Photon { origin: vec3f, direction: vec3f, light: vec3f }
/** Where light from afar comes in, over the whole side of a body that faces it: a place, and the area. */
fn acrossBody(row: u32, toward: vec3f) -> vec4f {
	let ball = jobs[row];
	let half_ = jobs[row + 4u].xyz;
	if (all(half_ == vec3f(0.))) {
		let f = frameOf(toward);
		let r = ball.w * sqrt(next());
		let phi = 2. * PI * next();
		return vec4f(ball.xyz + r * cos(phi) * f.t + r * sin(phi) * f.b, PI * ball.w * ball.w);
	}
	let sides = abs(toward) * half_.yzx * half_.zxy;
	let all_ = sides.x + sides.y + sides.z;
	let which = next() * all_;
	let axis = select(select(2u, 1u, which < sides.x + sides.y), 0u, which < sides.x);
	var p = vec3f(2. * next() - 1., 2. * next() - 1., 2. * next() - 1.);
	p[axis] = select(-1., 1., toward[axis] >= 0.);
	return vec4f(ball.xyz + p * half_, 4. * all_);
}
fn tableAt(table: u32, i: u32) -> f32 {
	let at = ${SKY_TABLES}u + ${SKY_BANDS * SKY_TURNS}u * table + i;
	return jobs[at / 4u][at % 4u];
}
/** A way to the sky, more often to where it is bright and the body shows a large side; and one over how often. */
fn towardSky(table: u32) -> vec4f {
	let x = next();
	var low = 0u;
	var high = ${SKY_BANDS * SKY_TURNS - 1}u;
	while (low < high) {
		let middle = (low + high) / 2u;
		if (x < tableAt(table, middle)) { high = middle; } else { low = middle + 1u; }
	}
	var before_ = 0.;
	if (low > 0u) { before_ = tableAt(table, low - 1u); }
	let z = (f32(low / ${SKY_TURNS}u) + next()) * f32(${2 / SKY_BANDS}) - 1.;
	let phi = (f32(low % ${SKY_TURNS}u) + next()) * 2. * PI / ${SKY_TURNS}.;
	let s = sqrt(max(0., 1. - z * z));
	return vec4f(s * cos(phi), z, s * sin(phi), f32(${4 / (SKY_BANDS * SKY_TURNS)}) * PI / max(1e-9, tableAt(table, low) - before_));
}
fn leave(row: u32) -> Photon {
	let ball = jobs[row];
	let light = jobs[row + 1u];
	let at = jobs[row + 2u];
	let a = jobs[row + 3u];
	let b = jobs[row + 4u];
	let kind = u32(light.w);
	if (kind == ${LAMP.distant}u || kind == ${SKY_JOB}u) {
		var toward: vec3f;
		var value = light.xyz;
		if (kind == ${SKY_JOB}u) {
			let way = towardSky(bitcast<u32>(jobs[row + 5u].w));
			toward = way.xyz;
			value *= way.w * skyRadiance(toward);
		} else { toward = coneOf(at.xyz, a.w, next(), next()); }
		let p = acrossBody(row, toward);
		return Photon(p.xyz + u.pixel.y * toward, -toward, value * p.w);
	}
	if (kind == ${LAMP.point}u) {
		let d = toBall(at.xyz, ball.xyz, ball.w);
		var value = light.xyz * d.w;
		if (b.x != 0.) {
			let c = dot(d.xyz, a.xyz);
			value *= select(select(0., 1., c >= a.w), smoothstep(a.w, max(b.y, a.w + 1e-6), c), b.y > a.w);
		}
		return Photon(at.xyz, d.xyz, value);
	}
	let p = at.xyz + (2. * next() - 1.) * a.xyz + (2. * next() - 1.) * b.xyz;
	let d = toBall(p, ball.xyz, ball.w);
	// Four times the cross product of the half axes is the area, along its normal.
	let value = light.xyz * d.w * max(0., 4. * dot(cross(a.xyz, b.xyz), d.xyz));
	return Photon(p + 1e-5 * d.xyz, d.xyz, value);
}
/** What a near lamp gives at a distance, against the square of it. */
fn fades(row: u32, t: f32) -> f32 {
	let decay = jobs[row + 4u].w;
	let range = jobs[row + 2u].w;
	var v = t * t / max(select(pow(t, decay), t * t, decay == 2.), 0.01);
	if (range > 0.) {
		let q = t / range;
		let left = clamp(1. - q * q * q * q, 0., 1.);
		v *= left * left;
	}
	return v;
}
fn indexOf(m: u32, channel: u32) -> f32 {
	const UM = vec3f(0.61, 0.55, 0.465);
	let r = materialRow(m, 5u);
	return r.x + r.y / (UM[channel] * UM[channel]);
}

struct Sent { direction: vec3f, weight: vec3f }
/** Where the mirror of a surface sends light, and how much of it. */
fn mirrored(m: u32, s: SurfacePoint, d: vec3f) -> Sent {
	let f = frameOf(s.shading);
	let wo = toLocal(f, -d);
	let alpha = alphaOf(materialRow(m, 0u).w);
	var out = Sent(d, vec3f(0.));
	if (!(wo.z > 0.)) { return out; }
	let half_ = sampleVisible(wo, alpha, next(), next());
	let wi = 2. * dot(wo, half_) * half_ - wo;
	if (!(wi.z > 0.)) { return out; }
	out.direction = normalize(toWorld(f, wi));
	let ng = select(-s.normal, s.normal, dot(s.normal, s.shading) > 0.);
	if (!(dot(out.direction, ng) > 0.)) { return out; }
	let lo = ggxLambda(wo, alpha);
	out.weight = schlick(materialRow(m, 1u).xyz, dot(wo, half_)) * (1. + lo) / (1. + lo + ggxLambda(wi, alpha));
	return out;
}
/** Drops light into the pixel that sees where it landed, if one does. */
fn land(s: SurfacePoint, d: vec3f, light: vec3f, body: u32) {
	let clip = u.view * vec4f(s.position, 1.);
	if (!(clip.w > 0.)) { return; }
	let at = vec2f(0.5 + 0.5 * clip.x / clip.w, 0.5 - 0.5 * clip.y / clip.w) * vec2f(f32(u.width), f32(u.height));
	if (!(at.x >= 0. && at.y >= 0. && at.x < f32(u.width) && at.y < f32(u.height))) { return; }
	let i = u32(at.y) * u.width + u32(at.x);
	let own = seen[i];
	if (own.normal == 0u) { return; }
	let n = normalOf(own);
	let way = u.eye.xyz - s.position;
	let far = length(way);
	// The pixel sees this surface, and the side of it that the light arrived on.
	if (abs(dot(s.position - own.position, n)) > 0.004 * far || abs(dot(n, s.normal)) < 0.7 || dot(d, n) >= 0.) { return; }
	if (distance(s.position, own.position) > 0.1 * far) { return; }
	// One pixel looks at this much of the surface.
	let area = u.pixel.x * clip.w * clip.w * clip.w / (far * max(0.02, abs(dot(way / far, n))));
	let value = light / area * u.eye.w;
	let cell = ${CELL_WORDS}u * i + 4u * body;
	for (var c = 0u; c < 3u; c++) {
		// Rounded by chance, so that light too faint to count alone is not lost.
		atomicAdd(&cells[cell + c], u32(min(value[c], 1048576.) + next()));
	}
	let size = min(luminance(value), 131072.);
	atomicAdd(&cells[cell + 3u], u32(size * size / ${SQUARES}. + next()));
}

/** Gives light to the patch that it landed on. */
fn lie(s: SurfacePoint, h: Hit, light: vec3f, body: u32) {
	var x = s.position;
	let occurrence = entryInfo(h.entry).z;
	for (var m = 0u; m < u32(u.flux.z); m++) {
		let k = ${(MOST_JOBS * JOB_WORDS) / 4}u + ${MOVED_WORDS / 4}u * m;
		if (bitcast<u32>(jobs[k].x) != occurrence) { continue; }
		// Patches are known by where they were solved.
		let p = vec4f(x, 1.);
		x = vec3f(dot(jobs[k + 1u], p), dot(jobs[k + 2u], p), dot(jobs[k + 3u], p));
		break;
	}
	let patch_ = patchAt(h, x);
	if (patch_ == NONE) { return; }
	let at = ${MOST_JOBS}u + ${FLUX_WORDS}u * patch_ + 4u * body;
	for (var c = 0u; c < 3u; c++) { atomicAdd(&landed[at + c], u32(min(light[c] * u.flux.x, 1048576.) + next())); }
}

@compute @workgroup_size(${THROW_GROUP})
fn throw_(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
	let i = (group.y * u.groups + group.x) * ${THROW_GROUP}u + local;
	if (i >= u.photons) { return; }
	var job = 0u;
	while (job + 1u < u.jobs && i >= bitcast<u32>(jobs[6u * (job + 1u) + 5u].x)) { job++; }
	let row = 6u * job;
	let caster = bitcast<u32>(jobs[row + 5u].y);
	stream = hashed(i ^ hashed(u.seed));
	backsBlock = true;
	let start = leave(row);
	var light = start.light;
	if (!any(light > vec3f(0.))) { return; }
	var from_ = Start(start.origin, vec3f(0.), NONE, 0u);
	var d = start.direction;
	var focused = false;
	/** So far it has only gone through panes that hardly turn it. */
	var straight = true;
	var counted = false;
	/** Whether this job is light at a pane, and not at a body. */
	let pane = bitcast<u32>(jobs[row + 5u].z) != 0u;
	/** The solid that the photon is in. */
	var solid = NONE;
	var medium = 0u;
	/** The one colour it still carries, once colours went their own ways. */
	var channel = 3u;
	for (var k = 0u; k < ${BOUNCES}u; k++) {
		let h = nearestHit(from_, d);
		if (overflowed || !(h.t < FAR)) { return; }
		let s = surfacePoint(h, from_, d);
		let info = entryInfo(h.entry);
		if ((info.w & F_UNSUPPORTED) != 0u) { return; }
		if (k == 0u && u32(jobs[row + 1u].w) == ${LAMP.point}u) { light *= fades(row, h.t); }
		if (solid != NONE) {
			light *= pow(max(materialRow(medium, 4u).xyz, vec3f(1e-30)), vec3f(h.t / materialRow(medium, 5u).z));
		}
		if ((info.w & F_SHEET) != 0u) {
			let rough = sheetRoughness(info.y);
			if (rough == 0.) { light *= sheetTransmission(info.y, min(1., abs(dot(d, s.normal)))); }
			else {
				if (!focused && select(rough > ${THIN}, info.z != caster, pane)) { return; }
				let filter_ = select(vec3f(1.), materialRow(info.y, 3u).xyz, (materialFlags(info.y) & M_FILTERED) != 0u);
				let crossed = crossRough(info.y, s.normal, d, next(), filter_);
				if (crossed.kind == S_LOST || (!pane && !focused && crossed.kind == S_BACK)) { return; }
				light *= crossed.weight;
				d = crossed.direction;
				straight = straight && rough <= ${THIN} && crossed.kind == S_THROUGH;
				focused = focused || pane;
			}
			from_ = Start(s.position, s.normal, h.entry, h.slot);
			continue;
		}
		let glass = (info.w & F_DIELECTRIC) != 0u;
		let mirror = materialRow(info.y, 1u);
		let metal = !glass && mirror.w > 0.75;
		if (select(!focused, straight, pane)) {
			// Light that meets another body first is that body's, and none that a pane threw is.
			if (select(info.z != caster || !(glass || metal), glass || metal, pane)) { return; }
			if (!pane) { straight = false; }
		}
		if (glass) {
			// A solid within a solid is left to the settled light.
			if (h.front != (solid == NONE) || (!h.front && solid != info.z)) { return; }
			if (channel == 3u && u.share.z != 0. && (materialFlags(info.y) & M_DISPERSIVE) != 0u) {
				channel = min(2u, u32(3. * next()));
				var one = vec3f(0.);
				one[channel] = 3.;
				light *= one;
			}
			let n = indexOf(info.y, select(channel, 1u, channel == 3u));
			let f = frameOf(s.shading);
			let wo = toLocal(f, -d);
			// The normal is on the side that light comes from, and the index is that beyond it.
			let sample = sampleGlass(Glass(select(1. / n, n, h.front), materialRow(info.y, 4u).w), wo, next(), next(), next());
			if (!sample.valid) { return; }
			let wi = normalize(toWorld(f, sample.wi));
			if ((dot(wi, s.normal) * dot(d, s.normal) > 0.) != sample.transmitted) { return; }
			light *= sample.weight * sample.etap * sample.etap;
			if (sample.transmitted) {
				solid = select(NONE, info.z, h.front);
				medium = info.y;
			}
			d = wi;
		} else if (metal) {
			if (!h.front && !h.receives) { return; }
			let sent = mirrored(info.y, s, d);
			if (!any(sent.weight > vec3f(0.))) { return; }
			light *= sent.weight;
			d = sent.direction;
		} else {
			if (!h.receives) { return; }
			if (!counted) { atomicAdd(&landed[job], 1u); }
			counted = true;
			land(s, d, light, select(1u, 0u, pane));
			lie(s, h, light, select(1u, 0u, pane));
			// The thin coat of a surface sends some of it on.
			if (mirror.w == 0.) { return; }
			let sent = mirrored(info.y, s, d);
			let chance = clamp(4. * luminance(sent.weight), 0., 0.5);
			if (!(next() < chance)) { return; }
			light *= sent.weight / chance;
			d = sent.direction;
		}
		focused = true;
		from_ = Start(s.position, s.normal, h.entry, h.slot);
	}
}
`,
].join('\n');

/** Light and squares of a frame, on average over what was carried over and what came since. */
const AVERAGED = /* wgsl */ `
struct Known { light: vec3f, squares: f32, frames: f32 }
fn averaged(old: vec4u, cell: u32) -> Known {
	let was = unpack2x16float(old.w);
	let own = was.y * u.share.x;
	let frames = own + u.share.y;
	if (!(frames > 0.)) { return Known(vec3f(0.), 0., 0.); }
	let light = vec3f(f32(cells[cell]), f32(cells[cell + 1u]), f32(cells[cell + 2u]));
	return Known(
		(bitcast<vec3f>(old.xyz) * own + light) / frames,
		(was.x * was.x * own + f32(cells[cell + 3u])) / frames, frames);
}
`;
export const CARRY_PROGRAM = [
	FRAME,
	SEEN,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> seen: array<Seen>;
@group(0) @binding(2) var<storage, read> seenBefore: array<Seen>;
@group(0) @binding(3) var<storage, read> cells: array<u32>;
@group(0) @binding(4) var<storage, read> carriedBefore: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> carried: array<vec4u>;

${AVERAGED}
@compute @workgroup_size(8, 8)
fn carry_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.width || id.y >= u.height) { return; }
	let i = id.y * u.width + id.x;
	carried[2u * i] = vec4u(0u);
	carried[2u * i + 1u] = vec4u(0u);
	let own = seen[i];
	if (own.normal == 0u || all(u.taken.xy == vec2f(0.))) { return; }
	let clip = u.before * vec4f(own.position, 1.);
	if (!(clip.w > 0.)) { return; }
	let at = vec2f(0.5 + 0.5 * clip.x / clip.w, 0.5 - 0.5 * clip.y / clip.w) * vec2f(f32(u.width), f32(u.height));
	if (!(at.x >= 0. && at.y >= 0. && at.x < f32(u.width) && at.y < f32(u.height))) { return; }
	let j = u32(at.y) * u.width + u32(at.x);
	let was = seenBefore[j];
	if (was.normal == 0u) { return; }
	let n = normalOf(own);
	let far = distance(own.position, u.eyeBefore.xyz);
	if (dot(n, normalOf(was)) < 0.95 || abs(dot(own.position - was.position, n)) > 0.004 * far) { return; }
	for (var b = 0u; b < 2u; b++) {
		let known = averaged(carriedBefore[2u * j + b], ${CELL_WORDS}u * j + 4u * b);
		let frames = min(known.frames, u.taken[b]);
		if (frames > 0.) {
			carried[2u * i + b] = vec4u(bitcast<vec3u>(known.light), pack2x16float(vec2f(sqrt(known.squares), frames)));
		}
	}
}
`,
].join('\n');

/** Light on patches: `store_` takes along what is known when photons start anew, `pool_` adds it up. */
export const POOL_PROGRAM = [
	FRAME,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> landed: array<u32>;
/** Light of a frame on average, and for how many frames it counts. */
@group(0) @binding(2) var<storage, read_write> stored: array<vec4f>;
@group(0) @binding(3) var<storage, read> areas: array<f32>;
@group(0) @binding(4) var<storage, read_write> thrown: array<vec4f>;
fn onPatch(i: u32, b: u32) -> vec4f {
	let at = ${MOST_JOBS}u + ${FLUX_WORDS}u * i + 4u * b;
	let own = stored[2u * i + b].w * u.share.x;
	let frames = own + u.share.y;
	if (!(frames > 0.)) { return vec4f(0.); }
	let new_ = vec3f(f32(landed[at]), f32(landed[at + 1u]), f32(landed[at + 2u]));
	return vec4f((stored[2u * i + b].xyz * own + new_) / frames, frames);
}
@compute @workgroup_size(64)
fn store_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u32(u.flux.y)) { return; }
	for (var b = 0u; b < 2u; b++) {
		let known = onPatch(id.x, b);
		// The unit may be another one from now on.
		stored[2u * id.x + b] = vec4f(known.xyz * u.flux.w, min(known.w, u.taken[b]));
	}
}
@compute @workgroup_size(64)
fn pool_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u32(u.flux.y)) { return; }
	let light = onPatch(id.x, 0u).xyz + onPatch(id.x, 1u).xyz;
	thrown[id.x] = vec4f(light / (u.flux.x * max(1e-9, areas[id.x])), 0.);
}
`,
].join('\n');

/** Photons of one strength that a pixel wants to know its light from. */
const ENOUGH = 1024;

const LEVELS = /* wgsl */ `
/**
 * The light around a pixel, how far that of one pixel strays from it, squared, and how much of what
 * is around belongs to the same surface. The first two are divided by the last only when they are
 * read: dividing on the way would make a photon next to an edge many times brighter.
 */
struct Level { light: vec3f, variance: f32, cover: f32 }
fn levelAt(level: u32, i: u32) -> Level {
	let v = levels[level * u.width * u.height + i];
	return Level(vec3f(unpack2x16float(v.x), bitcast<f32>(v.y)), bitcast<f32>(v.z), bitcast<f32>(v.w));
}
fn keep(level: u32, i: u32, v: Level) {
	levels[level * u.width * u.height + i] = vec4u(
		pack2x16float(min(v.light.xy, vec2f(65504.))), bitcast<u32>(v.light.z), bitcast<u32>(v.variance), bitcast<u32>(v.cover));
}
`;
export const SUM_PROGRAM = [
	FRAME,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> cells: array<u32>;
@group(0) @binding(2) var<storage, read> carried: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> levels: array<vec4u>;
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`,
	AVERAGED,
	LEVELS,
	/* wgsl */ `
@compute @workgroup_size(8, 8)
fn sum_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.width || id.y >= u.height) { return; }
	let i = id.y * u.width + id.x;
	var light = vec3f(0.);
	var variance = 0.;
	for (var b = 0u; b < 2u; b++) {
		let known = averaged(carried[2u * i + b], ${CELL_WORDS}u * i + 4u * b);
		light += known.light;
		variance += max(known.squares * ${SQUARES}., luminance(known.light) * ${FAINT}.) / max(1., known.frames);
	}
	keep(0u, i, Level(light * u.pixel.z, variance * u.pixel.z * u.pixel.z, 1.));
}
`,
].join('\n');
export const SPREAD_PROGRAM = [
	FRAME,
	SEEN,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> seen: array<Seen>;
@group(0) @binding(2) var<storage, read_write> levels: array<vec4u>;
override level: u32;
`,
	LEVELS,
	/* wgsl */ `
@compute @workgroup_size(8, 8)
fn spread_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.width || id.y >= u.height) { return; }
	let i = id.y * u.width + id.x;
	let own = seen[i];
	if (own.normal == 0u) { keep(level, i, Level(vec3f(0.), 0., 0.)); return; }
	let n = normalOf(own);
	let near = 0.004 * distance(own.position, u.eye.xyz);
	let step = i32(1u << (level - 1u));
	var sum = Level(vec3f(0.), 0., 0.);
	for (var y = -1; y <= 1; y++) {
		for (var x = -1; x <= 1; x++) {
			let p = vec2i(id.xy) + step * vec2i(x, y);
			if (any(p < vec2i(0)) || p.x >= i32(u.width) || p.y >= i32(u.height)) { continue; }
			let j = u32(p.y) * u.width + u32(p.x);
			let other = seen[j];
			if (other.normal == 0u || abs(dot(other.position - own.position, n)) > near || dot(n, normalOf(other)) < 0.9) { continue; }
			let weight = f32((2 - abs(x)) * (2 - abs(y))) / 16.;
			let value = levelAt(level - 1u, j);
			sum.light += weight * value.light;
			sum.variance += weight * value.variance;
			sum.cover += weight * value.cover;
		}
	}
	keep(level, i, sum);
}
`,
].join('\n');
export const SHOW_PROGRAM = [
	FRAME,
	SEEN,
	/* wgsl */ `
@group(0) @binding(1) var<storage, read> seen: array<Seen>;
@group(0) @binding(2) var<storage, read_write> levels: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> shown: array<vec2u>;
fn luminance(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`,
	LEVELS,
	/* wgsl */ `
/** How many photons of one strength would tell the light as well. */
fn knownBy(v: Level, pixels: f32) -> f32 {
	let light = luminance(v.light);
	return select(0., light * light * pixels / v.variance, v.variance > 0.);
}

@compute @workgroup_size(8, 8)
fn show_(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= u.width || id.y >= u.height) { return; }
	let i = id.y * u.width + id.x;
	let own = seen[i];
	if (own.normal == 0u) { shown[i] = vec2u(0u); return; }
	/** Pixels that each level is as good as. */
	const PIXELS = array<f32, ${SPREADS + 1}>(1., 6., 31., 132., 534., 2142.);
	let first = levelAt(0u, i);
	var light = first.light;
	var known = knownBy(first, 1.);
	for (var k = 1u; k <= ${SPREADS}u && known < ${ENOUGH}.; k++) {
		let wider = levelAt(k, i);
		let more = knownBy(wider, PIXELS[k]);
		let part = select(1., clamp((${ENOUGH}. - known) / (more - known), 0., 1.), more > known);
		light = mix(light, wider.light / wider.cover, part);
		known = mix(known, more, part);
	}
	// Colour is noisier than light, because glass that parts colours sends each its own way.
	let widest = levelAt(${SPREADS}u, i);
	let around = widest.light / widest.cover;
	let calm = clamp(1. - known / ${ENOUGH * 2}., 0., 1.);
	let even = around * (luminance(light) / max(1e-6, luminance(around)));
	light = min(mix(light, even, calm), vec3f(65504.));
	shown[i] = vec2u(pack2x16float(light.xy), pack2x16float(vec2f(light.z, distance(own.position, u.eye.xyz))));
}
`,
].join('\n');
