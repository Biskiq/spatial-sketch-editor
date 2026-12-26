/** WS8 · reading a material record on the GPU (\`material-pack.ts\` writes it). */
export const MATERIALS_WGSL = /* wgsl */ `
fn worldFloat(row: u32, i: u32) -> f32 { return world[row + (i >> 2u)][i & 3u]; }
const M_FILTERED = 1u; const M_DISPERSIVE = 2u;
fn materialRow(m: u32, row: u32) -> vec4f { return world[8u * m + row]; }
fn materialFlags(m: u32) -> u32 { return u32(world[8u * m + 2u].w); }

/** One interface between air (n1) and a medium (n2), or the other way round. */
fn fresnelInterface(cosine: f32, n1: f32, n2: f32) -> f32 {
	let c = clamp(abs(cosine), 0., 1.);
	let eta = n1 / n2;
	let sin2 = eta * eta * (1. - c * c);
	if (sin2 >= 1.) { return 1.; }
	let ct = sqrt(1. - sin2);
	let rs = (n1 * c - n2 * ct) / (n1 * c + n2 * ct);
	let rp = (n2 * c - n1 * ct) / (n2 * c + n1 * ct);
	return clamp((rs * rs + rp * rp) / 2., 0., 1.);
}
/** Light that crosses a pane (\`optical/sheet-optics.ts\`). */
fn sheetTransmission(m: u32, cosine: f32) -> vec3f {
	let row = materialRow(m, 3u).xyz;
	if ((materialFlags(m) & M_FILTERED) == 0u) { return row; }
	let f = fresnelInterface(cosine, 1., 1.5);
	return row * (1. - f) / (1. + f);
}
fn sheetRoughness(m: u32) -> f32 { return materialRow(m, 3u).w; }
`;
