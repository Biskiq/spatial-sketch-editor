/** WS8 · what a pixel looks at, for `transport/ownership.ts`: the nearest surface at five points of it. */

/** Rows of four of one pixel, one for each point: `PROBE`, surface, whether it has caustic light, distance. */
export const PROBE_ROWS = 5;
/** The points in their order: the middle, then the middles of the quarters, row by row. */
/** Zero is what a kernel leaves that never ran. */
export const PROBE = { nothing: 1, surface: 2, uncertain: 3 } as const;

export const PROBES_WGSL = /* wgsl */ `
const PROBES = array<vec2f, ${PROBE_ROWS}>(vec2f(.5), vec2f(.25), vec2f(.75, .25), vec2f(.25, .75), vec2f(.75));

/** The pixels from \`u.first\` on. */
@compute @workgroup_size(64) fn probePixel(@builtin(global_invocation_id) g: vec3u) {
	if (g.x >= u.count) { return; }
	let pixel = u.first + g.x;
	let corner = vec2f(f32(pixel % u.width), f32(pixel / u.width));
	let start = Start(u.eye.xyz, vec3f(0.), NONE, 0u);
	for (var k = 0u; k < ${PROBE_ROWS}u; k++) {
		let at = corner + PROBES[k];
		let ndc = vec2f(at.x / f32(u.width) * 2. - 1., 1. - at.y / f32(u.height) * 2.);
		let way = normalize(u.forward.xyz + ndc.x * u.right.xyz + ndc.y * u.up.xyz);
		let h = nearestHit(start, way);
		var row = vec4f(f32(${PROBE.nothing}), 0., 0., 0.);
		if (overflowed) { row.x = f32(${PROBE.uncertain}); }
		else if (h.t < FAR) {
			row = vec4f(f32(${PROBE.surface}), f32(h.entry), 0., h.t);
			if ((entryInfo(h.entry).w & F_UNSUPPORTED) != 0u) { row.x = f32(${PROBE.uncertain}); }
			else if (u.eyeSeed != 0u) {
				let x = surfacePoint(h, start, way).position;
				let cell = cellAt(patchAt(h, x), h, x);
				if (cell != NONE && patchLight[u.cells + cell].w != 0.) { row.z = 1.; }
			}
		}
		sums[${PROBE_ROWS}u * g.x + k] = row;
	}
}
`;
