/**
 * G4 · how a light with a measured profile shines each way: `profileFactor` of `emitters/profile.ts`,
 * from the angles and the values of its table. `profile-pack.ts` writes the rows.
 */

/** Its counts and its fold, then its axes; angles and values follow, four to a row. */
export const PROFILE_HEAD = 4;

/** `table` holds the rows. */
export const profileWgsl = (table: string) => /* wgsl */ `
fn profileValue(at: u32, i: u32) -> f32 { return ${table}[at + ${PROFILE_HEAD}u + (i >> 2u)][i & 3u]; }
/** The angles on both sides of one, and how far it is from the first to the second. */
fn profileBetween(at: u32, first: u32, count: u32, x: f32) -> vec2f {
	let last = count - 1u;
	if (last == 0u || x <= profileValue(at, first)) { return vec2f(0.); }
	if (x >= profileValue(at, first + last)) { return vec2f(f32(last - 1u), 1.); }
	var low = 0u;
	var high = last;
	while (high - low > 1u) {
		let mid = (low + high) >> 1u;
		if (profileValue(at, first + mid) <= x) { low = mid; } else { high = mid; }
	}
	let from_ = profileValue(at, first + low);
	return vec2f(f32(low), (x - from_) / (profileValue(at, first + low + 1u) - from_));
}
/** The share of its peak that a light sends along \`d\`, which leaves it. */
fn profileFactor(at: u32, d: vec3f) -> f32 {
	let head = bitcast<vec4u>(${table}[at]);
	let p = vec3f(dot(d, ${table}[at + 1u].xyz), dot(d, ${table}[at + 2u].xyz), dot(d, ${table}[at + 3u].xyz));
	let around = length(p.xy);
	let down = degrees(atan2(around, -p.z));
	// Straight up is 180 degrees but for rounding.
	if (down < profileValue(at, 0u) - 1e-4 || down > profileValue(at, head.x - 1u) + 1e-4) { return 0.; }
	var c = 0.;
	if (head.z != 0u && around > 0.) {
		c = degrees(atan2(p.y, p.x));
		if (c < 0.) { c += 360.; }
		if (head.z >= 2u && c > 180.) { c = 360. - c; }
		if (head.z == 3u && c > 90.) { c = 180. - c; }
	}
	let v = profileBetween(at, 0u, head.x, down);
	let h = profileBetween(at, head.x, head.y, c);
	let one = head.x + head.y + u32(h.x) * head.x + u32(v.x);
	let step_ = select(0u, 1u, head.x > 1u);
	var value = mix(profileValue(at, one), profileValue(at, one + step_), v.y);
	if (head.y > 1u) { value = mix(value, mix(profileValue(at, one + head.x), profileValue(at, one + head.x + step_), v.y), h.y); }
	return max(0., value);
}
`;
