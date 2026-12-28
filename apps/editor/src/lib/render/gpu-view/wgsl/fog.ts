/**
 * G4 · light that fog scatters on its way to the eye: `march` and `incidentSource` of
 * `weather/media.ts`, with the steps of `airSegment` and the grid of eight points on each area light.
 */
import { EMITTER_OFFSET } from '../../emitters/sampling';
import { FOG_STEPS } from '../../transport/context';
import { AIR_ROWS } from './air';

/** As many boxes as `ordered` admits. */
const MOST_FOG = 32;

export const FOG_WGSL = /* wgsl */ `
struct Foggy { light: vec3f, through: f32 }
/** Where a way is in each box of fog. */
var<private> fogFrom: array<f32, ${MOST_FOG}>;
var<private> fogTo: array<f32, ${MOST_FOG}>;

fn scatterRow() -> u32 {
	let words = airWords();
	return airRow() + select(${AIR_ROWS.header}u + ${AIR_ROWS.fog}u * words.x, words.y + ${AIR_ROWS.cloud}u, words.y != 0u);
}
/** What the boxes that hold this stretch scatter from \`to\` into the way \`d\`; evenly if \`even\`. */
fn fogTurn(from_: f32, until_: f32, to: vec3f, d: vec3f, even: bool) -> vec3f {
	let boxes = airWords().x;
	var sum = vec3f(0.);
	for (var i = 0u; i < boxes; i++) {
		if (!(fogFrom[i] <= from_ && fogTo[i] >= until_)) { continue; }
		let row = sources[scatterRow() + 1u + i];
		var lobe = 1.;
		if (!even) { lobe = (1. - row.w * row.w) / (4. * PI * pow(max(1e-8, 1. + row.w * row.w - 2. * row.w * dot(to, d)), 1.5)); }
		sum += sources[airRow() + ${AIR_ROWS.header}u + ${AIR_ROWS.fog}u * i].w * lobe * row.xyz;
	}
	return sum;
}
/** Light that comes to a point in the air from one direction, through glass and fog. */
fn reachesAir(x: vec3f, to: vec3f, far: f32, casts: bool) -> vec3f {
	var passes = vec3f(1.);
	if (casts) {
		let q = passage(Start(x, vec3f(0.), NONE, 0u), to, far);
		if (!q.open || q.dielectric || q.uncertain) { return vec3f(0.); }
		passes = q.transmission;
	}
	return passes * throughFog(x, to, far);
}
fn fogLight(x: vec3f, d: vec3f, from_: f32, until_: f32) -> vec3f {
	var sum = vec3f(0.);
	let even = sources[scatterRow()].xyz;
	if (any(even > vec3f(0.))) {
		var open_ = vec3f(0.);
		for (var i = 0u; i < 6u; i++) {
			var axis = vec3f(0.);
			axis[i >> 1u] = select(1., -1., (i & 1u) == 1u);
			open_ += reachesAir(x, axis, FAR, true);
		}
		sum += even * open_ / 6. * fogTurn(from_, until_, d, d, true);
	}
	for (var l = 0u; l < u.far; l++) {
		if (lightKind(l) != L_DISTANT) { continue; }
		let to = lightRow(l, 1u).xyz;
		// Here every distant light has the clouds before it.
		sum += lightRow(l, 2u).xyz * DISC * throughCloud(x, to) * reachesAir(x, to, FAR, true) * fogTurn(from_, until_, to, d, false);
	}
	for (var l = u.far; l < u.far + u.near; l++) {
		let casts = lightRow(l, 0u).z != 0.;
		let light = lightRow(l, 2u).xyz;
		if (lightKind(l) == L_POINT) {
			let way = lightRow(l, 1u).xyz - x;
			let far = length(way);
			if (!(far > 0.)) { continue; }
			let to = way / far;
			let falls = pointFalloff(l, far, to);
			if (falls > 0.) { sum += light * falls * reachesAir(x, to, far, casts) * fogTurn(from_, until_, to, d, false); }
			continue;
		}
		let a = lightRow(l, 3u).xyz;
		let b = lightRow(l, 4u).xyz;
		let n = normalize(cross(a, b));
		let area = 4. * length(a) * length(b);
		for (var i = 0u; i < 8u; i++) {
			let way = lightRow(l, 1u).xyz + (f32(i & 1u) - 0.5) * a + (0.5 * f32(i >> 1u) - 0.75) * b - x;
			let far = length(way);
			let to = way / far;
			let c = -dot(n, to);
			if (!(far > 0.) || !(c > 0.)) { continue; }
			sum += light * (c * area / (8. * far * far)) * reachesAir(x, to, max(0., far - ${EMITTER_OFFSET}), casts) * fogTurn(from_, until_, to, d, false);
		}
	}
	return sum;
}
/** What fog adds on a way and what it leaves of the light behind it. */
fn fogOnWay(o: vec3f, d: vec3f, far: f32) -> Foggy {
	let boxes = min(airWords().x, ${MOST_FOG}u);
	var out = Foggy(vec3f(0.), 1.);
	var at = FAR;
	for (var i = 0u; i < boxes; i++) {
		let span = fogSpan(i, o, d, far);
		fogFrom[i] = span.x;
		fogTo[i] = span.y;
		if (span.x < span.y) { at = min(at, span.x); }
	}
	// From one border of a box to the next.
	for (var piece = 0u; piece < 2u * boxes && at < FAR; piece++) {
		var next_ = FAR;
		var thick = 0.;
		for (var i = 0u; i < boxes; i++) {
			if (!(fogFrom[i] < fogTo[i])) { continue; }
			if (fogFrom[i] > at) { next_ = min(next_, fogFrom[i]); }
			if (fogTo[i] > at) { next_ = min(next_, fogTo[i]); }
			if (fogFrom[i] <= at && fogTo[i] > at) { thick += sources[airRow() + ${AIR_ROWS.header}u + ${AIR_ROWS.fog}u * i].w; }
		}
		if (thick > 0. && next_ < FAR) {
			let ds = (next_ - at) / ${FOG_STEPS}.;
			let left = exp(-thick * ds);
			for (var j = 0u; j < ${FOG_STEPS}u; j++) {
				let light = fogLight(o + (at + (f32(j) + 0.5) * ds) * d, d, at, next_);
				out.light += out.through * light * (1. - left) / thick;
				out.through *= left;
			}
		}
		at = next_;
	}
	return out;
}
`;
