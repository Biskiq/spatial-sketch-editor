/**
 * WS8 · one sample of each pixel of a batch, added to the pixel's sums: its light, what it looks at,
 * and the light of its first broad bounce for each surface it saw (`transport/tile-block.ts`).
 *
 * A pixel with a sample that these kernels cannot settle is left to the CPU, all of it. A pixel that
 * sees more surfaces than there is room for keeps the light and only forgets how it bounced.
 */
export const SUMS = {
	/**
	 * Rows of four: light + samples; two kinds of caustic light + undecided, + forgotten; guides, the
	 * second one + samples whose caustic light came as one wavelength.
	 */
	head: 5,
	/** Surfaces of one pixel. */
	surfaces: 4,
	/** Rows of a surface: position + its number, normal + reach, weight + samples, light. */
	ordinary: 4,
	caustic: 5,
} as const;

/** Rows of one pixel. */
export const SUM_ROWS = SUMS.head + SUMS.surfaces * (SUMS.ordinary + SUMS.caustic);

/**
 * Whether a batch settled its pixel: every sample counts, none was left to the CPU, and all of its rows
 * are finite, also those of how the light bounced, which would spread to neighbours. Bits tell, since a
 * compiler may take it that no number is NaN.
 */
export const SOUND_WGSL = /* wgsl */ `
fn sound(at: u32, samples: u32) -> bool {
	if (batch[at + 1u].w != 0. || u32(batch[at].w + 0.5) != samples) { return false; }
	for (var i = 0u; i < ${SUM_ROWS}u; i++) {
		if (any((bitcast<vec4u>(batch[at + i]) & vec4u(0x7f800000u)) == vec4u(0x7f800000u))) { return false; }
	}
	return true;
}
`;

export const SUMS_WGSL = /* wgsl */ `
@group(0) @binding(6) var<storage, read> pixels: array<u32>;
@group(0) @binding(7) var<storage, read_write> sums: array<vec4f>;

/** The rows of the surface of this bounce, or \`NONE\`. */
fn surfaceRows(first: u32, rows: u32) -> u32 {
	let info = entryInfo(p.bounceSurface);
	for (var i = 0u; i < ${SUMS.surfaces}u; i++) {
		let at = first + rows * i;
		let held = u32(sums[at].w);
		if (held == 0u) {
			sums[at].w = f32(2u * p.bounceSurface + select(1u, 2u, p.bounceMirror));
			return at;
		}
		let other = entryInfo((held - 1u) >> 1u);
		if (other.z == info.z && other.y == info.y && ((held - 1u) & 1u) == select(0u, 1u, p.bounceMirror)) { return at; }
	}
	return NONE;
}
/** False when there is no room for its surface. */
fn addBounce(first: u32, rows: u32) -> u32 {
	let at = surfaceRows(first, rows);
	if (at == NONE) { return at; }
	sums[at] += vec4f(p.bouncePosition, 0.);
	sums[at + 1u] += vec4f(p.bounceNormal, p.inverseReach);
	sums[at + 2u] += vec4f(p.bounceWeight, 1.);
	return at;
}
/** Colour and normal of the surface of this bounce, for the denoiser. */
fn addGuide(at: u32) {
	let m = entryInfo(p.bounceSurface).y;
	let r1 = materialRow(m, 1u);
	sums[at + 3u] += vec4f(min(vec3f(1.), materialRow(m, 0u).xyz * (1. - r1.w) + r1.xyz), 0.);
	sums[at + 4u] += vec4f(p.bounceNormal, 0.);
}

@compute @workgroup_size(64) fn addSample(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	let pixel = pixels[g.x];
	let x = pixel % u.width;
	let y = pixel / u.width;
	let at = ${SUM_ROWS}u * g.x;
	if (sums[at + 1u].w > 0.) { return; }
	beginPath(x, y, u.sample);
	var depth = 0u;
	for (; step(depth); depth++) {}
	if (!p.qualified || p.leaked || overflowed || depth + 1u >= MAX_DEPTH) { sums[at + 1u].w = 1.; return; }
	let light = p.out_;
	var guided = p.hasBounce;
	if (guided) {
		addGuide(at);
		let rows = addBounce(at + ${SUMS.head}u, ${SUMS.ordinary}u);
		if (rows == NONE) { sums[at + 2u].w += 1.; }
		else { sums[rows + 3u] += vec4f(light - p.before, 0.); }
	}
	if (u.eyeSeed != 0u) {
		beginEye(x, y, u.sample);
		depth = 0u;
		for (; eyeStep(depth); depth++) {}
		endEye();
		if (e.refused || e.coarse || overflowed || depth + 1u >= EYE_DEPTH) { sums[at + 1u].w = 1.; return; }
		if (p.hasBounce) {
			if (!guided) { addGuide(at); }
			guided = true;
			let rows = addBounce(at + ${SUMS.head + SUMS.surfaces * SUMS.ordinary}u, ${SUMS.caustic}u);
			if (rows == NONE) { sums[at + 2u].w += 1.; }
			else {
				sums[rows + 3u] += vec4f(e.q - e.qBefore, 0.);
				sums[rows + 4u] += vec4f(e.c - e.cBefore, 0.);
			}
		}
		if (p.band != 0. && any(e.q + e.c != vec3f(0.))) { sums[at + 4u].w += 1.; }
		sums[at + 1u] += vec4f(e.q, 0.);
		sums[at + 2u] += vec4f(e.c, 0.);
	}
	// Nothing to tell the surfaces apart: plain white.
	if (!guided) { sums[at + 3u] += vec4f(1., 1., 1., 0.); }
	sums[at] += vec4f(light, 1.);
}
`;
