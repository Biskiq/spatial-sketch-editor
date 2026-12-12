/**
 * C2 · CPU mirror of Three r187's `PhysicalLightingModel.direct` + `finish`
 * for one punctual light, as the craft material configures it.
 *
 * It exists to prove the production TSL wiring (fabrication tangent, signed
 * anisotropy, weave, coat, sheen) independently of the GPU, and to measure the
 * raster approximation against the physical CPU reference (`craft-bsdf.ts`).
 * It mirrors r187 term by term: Epic's spherical-Gaussian Schlick, KHR
 * anisotropic GGX with height-correlated visibility, Turquin multiscatter from
 * the shipped 16×16 DFG table (looked up at the craft model's RMS-equivalent
 * anisotropic width), glTF fresnel-mix diffuse, Charlie + Neubelt sheen
 * with its exponential albedo fit, and the isotropic F0 = 0.04 clearcoat.
 */
import dfgSource from 'three/src/nodes/functions/BSDF/DFGLUT.js?raw';

export type V3 = readonly [number, number, number];

export type MirrorPoint = {
	/** Unit shaded normal, unit fabrication tangent (pre Gram–Schmidt). */
	readonly normal: V3;
	readonly tangent: V3;
	/** Signed anisotropy; negative widens across the tangent. */
	readonly anisotropy: number;
	readonly color: V3;
	readonly roughness: number;
	readonly metalness: 0 | 1;
	readonly ior: number;
	readonly specularIntensity: number;
	readonly coat?: { readonly weight: number; readonly roughness: number };
	readonly sheen?: { readonly color: V3; readonly roughness: number };
};

function halfToFloat(h: number): number {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 0x1f;
	const f = h & 0x3ff;
	if (e === 0) return s * 2 ** -14 * (f / 1024);
	if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
	return s * 2 ** (e - 15) * (1 + f / 1024);
}

const DFG = (() => {
	const body = dfgSource.slice(dfgSource.indexOf('new Uint16Array('));
	const words = body.slice(0, body.indexOf(']')).match(/0x[0-9a-fA-F]{4}/g)!;
	if (words.length !== 16 * 16 * 2) throw new Error(`DFG table has ${words.length} words`);
	return Float32Array.from(words, (w) => halfToFloat(Number.parseInt(w, 16)));
})();

/** Bilinear clamp-to-edge lookup at uv = (roughness, dotNV), as `texture(lut, uv).rg`. */
export function dfgLookup(roughness: number, dotNV: number): readonly [number, number] {
	const fx = Math.min(15, Math.max(0, roughness * 16 - 0.5));
	const fy = Math.min(15, Math.max(0, dotNV * 16 - 0.5));
	const x0 = Math.floor(fx);
	const y0 = Math.floor(fy);
	const x1 = Math.min(15, x0 + 1);
	const y1 = Math.min(15, y0 + 1);
	const tx = fx - x0;
	const ty = fy - y0;
	const at = (x: number, y: number, c: number) => DFG[(y * 16 + x) * 2 + c]!;
	const lerp = (c: number) =>
		(at(x0, y0, c) * (1 - tx) + at(x1, y0, c) * tx) * (1 - ty) +
		(at(x0, y1, c) * (1 - tx) + at(x1, y1, c) * tx) * ty;
	return [lerp(0), lerp(1)];
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sat = (x: number) => Math.min(1, Math.max(0, x));
const norm = (a: V3): V3 => {
	const l = Math.hypot(a[0], a[1], a[2]) || 1;
	return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a: V3, b: V3): V3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];

function schlickSg(f0: number, f90: number, vh: number): number {
	const fresnel = 2 ** ((-5.55473 * vh - 6.98316) * vh);
	return f0 * (1 - fresnel) + f90 * fresnel;
}

/** r187 `getRoughness` on a flat face (geometry roughness 0). */
const getRoughness = (r: number) => Math.min(Math.max(r, 0.045), 1);

function ggxIsotropic(alpha: number, nl: number, nv: number, nh: number): number {
	const a2 = alpha * alpha;
	const gv = nl * Math.sqrt(a2 + (1 - a2) * nv * nv);
	const gl = nv * Math.sqrt(a2 + (1 - a2) * nl * nl);
	const v = 0.5 / Math.max(gv + gl, 1e-6);
	const d = a2 / (Math.PI * (nh * nh * (a2 - 1) + 1) ** 2);
	return v * d;
}

function charlieD(roughness: number, nh: number): number {
	const alpha = roughness * roughness;
	const inv = 1 / alpha;
	const sin2h = Math.max(1 - nh * nh, 0.0078125);
	return ((2 + inv) * sin2h ** (inv * 0.5)) / (2 * Math.PI);
}

const neubeltV = (nv: number, nl: number) => sat(1 / (4 * (nl + nv - nl * nv)));

function sheenAlbedoFit(nv: number, roughness: number): number {
	const r2 = roughness * roughness;
	const rInv = 1 / (roughness + 0.1);
	const a = -1.9362 + roughness * 1.0678 + r2 * 0.4573 - rInv * 0.8469;
	const b = -0.6014 + roughness * 0.5538 - r2 * 0.467 - rInv * 0.1255;
	return sat(Math.exp(a * sat(nv) + b));
}

/** Outgoing radiance toward `v` for a light of unit colour from `l`. */
export function mirrorRadiance(p: MirrorPoint, l: V3, v: V3): V3 {
	const n = p.normal;
	const nl = sat(dot(n, l));
	const nv = sat(dot(n, v));
	const h = norm([l[0] + v[0], l[1] + v[1], l[2] + v[2]]);
	const nh = sat(dot(n, h));
	const vh = sat(dot(v, h));
	const roughness = getRoughness(p.roughness);
	const alpha = Math.max(roughness, 0.045) ** 2;
	const a = sat(Math.abs(p.anisotropy));
	const alphaT = Math.max(roughness * roughness * (1 - a * a) + a * a, alpha);
	const t0 = norm([
		p.tangent[0] - n[0] * dot(n, p.tangent),
		p.tangent[1] - n[1] * dot(n, p.tangent),
		p.tangent[2] - n[2] * dot(n, p.tangent),
	]);
	const b0 = cross(n, t0);
	const swap = p.anisotropy < 0;
	const T = swap ? b0 : t0;
	const B: V3 = swap ? [-t0[0], -t0[1], -t0[2]] : b0;
	let vd: number;
	if (a > 0) {
		const a2 = alphaT * alpha;
		const vv: V3 = [alpha * dot(T, h), alphaT * dot(B, h), a2 * nh];
		const w2 = a2 / dot(vv, vv);
		const d = (a2 * w2 * w2) / Math.PI;
		const gv = nl * Math.hypot(alphaT * dot(T, v), alpha * dot(B, v), nv);
		const gl = nv * Math.hypot(alphaT * dot(T, l), alpha * dot(B, l), nl);
		vd = d * (0.5 / Math.max(gv + gl, 1e-6));
	} else {
		vd = ggxIsotropic(alpha, nl, nv, nh);
	}
	// The craft lighting model's Ess at the RMS-equivalent anisotropic width.
	const dfg = dfgLookup(a > 0 ? Math.sqrt(Math.sqrt((alphaT * alphaT + alpha * alpha) / 2)) : roughness, nv);
	const ess = dfg[0] + dfg[1];
	const dielectricF0 = Math.min(((p.ior - 1) / (p.ior + 1)) ** 2, 1) * p.specularIntensity;
	const f90 = p.metalness === 1 ? 1 : p.specularIntensity;
	let sheenComp = 1;
	const sheenColor: V3 = p.sheen?.color ?? [0, 0, 0];
	if (p.sheen !== undefined) {
		const e = Math.max(sheenAlbedoFit(nv, p.sheen.roughness), sheenAlbedoFit(nl, p.sheen.roughness));
		sheenComp = 1 - Math.max(...sheenColor) * e;
	}
	const sheenLobe = p.sheen === undefined ? 0 : charlieD(p.sheen.roughness, nh) * neubeltV(nv, nl);
	let coatSpec = 0;
	let coatKeep = 1;
	if (p.coat !== undefined) {
		const cr = getRoughness(p.coat.roughness);
		coatSpec = nl * schlickSg(0.04, 1, vh) * ggxIsotropic(Math.max(cr, 0.045) ** 2, nl, nv, nh);
		coatKeep = 1 - p.coat.weight * schlickSg(0.04, 1, nv);
	}
	const out = [0, 1, 2].map((c) => {
		const albedo = p.color[c]!;
		const f0Blend = p.metalness === 1 ? albedo : dielectricF0;
		const diffuse = p.metalness === 1 ? 0 : albedo / Math.PI;
		const fMix = schlickSg(dielectricF0, p.specularIntensity, vh);
		const msc = 1 + f0Blend * (1 / ess - 1);
		const irradiance = nl * sheenComp;
		const base = irradiance * (diffuse * (1 - fMix) + schlickSg(f0Blend, f90, vh) * vd * msc);
		const coated = base * coatKeep + (p.coat?.weight ?? 0) * coatSpec;
		return coated + nl * sheenColor[c]! * sheenLobe;
	});
	return [out[0]!, out[1]!, out[2]!];
}
