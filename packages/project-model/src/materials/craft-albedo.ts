/**
 * C2 · Directional-albedo tables for the energy couplings of `craft-surface/v1`.
 *
 * Each table holds the single-scattering albedo `E(ωo) = ∫ f_ss(ωi, ωo) cosθi dωi`
 * of one specular lobe on a grid over `μ = cosθo` and the azimuth in one
 * quadrant (anisotropic GGX is symmetric under `x → -x` and `y → -y`), and its
 * cosine-weighted hemispherical mean `E_avg = (1/π) ∫ E cosθ dω`.
 *
 * The azimuth axis is the log projected width `ψ = ln(α_φ/α_y) / ln(α_x/α_y)`,
 * `α_φ² = α_x² cos²φ + α_y² sin²φ`, rather than φ. Masking depends on `α_φ tanθ`,
 * and at a 400:1 aspect E changes within ~α_y/α_x of the narrow axis: a uniform
 * φ grid under-estimated E there by up to 0.22, and the coupling `E + (1 − E_tab)`
 * created that much energy. The roughness lattice starts at the r187 floor and
 * clusters toward it, so `r = 0.045` is a node rather than a blend, and each
 * roughness node spaces anisotropy by its normalised log aspect (see
 * `anisotropyCoordinate`).
 *
 * They are integrated numerically from the same GGX functions the evaluator
 * uses (visible-normal importance sampling on a Hammersley set), never fitted,
 * and computed lazily: only the parameter cells a material touches are built.
 * Continuous roughness/anisotropy fields (timber) interpolate between the
 * neighbouring cells, so a coupling factor is continuous in its parameters.
 *
 * The couplings that read these tables are reciprocal by construction:
 * `(1 − E(ωi))(1 − E(ωo)) / (1 − E_avg)` integrates against `cosθi/π` to
 * `1 − E(ωo)` up to the tables' own quadrature, so energy conservation of a
 * layered lobe reduces to the accuracy of `E` itself. Near the floor, where
 * `1 − E_avg ≈ 3e-5`, that ratio is measured at 0.93 – 1.0: a small loss, not a
 * gain.
 */
import {
	CRAFT_ROUGHNESS_FLOOR,
	charlieSheen,
	fresnelDielectric,
	ggxAlpha,
	ggxG1,
	ggxG2,
	reflect,
	sampleGgxVndf,
	type Dir,
} from './craft-microfacet';

const MU_CELLS = 48;
const PHI_CELLS = 12;
const SAMPLES = 384;
/** Roughness/anisotropy lattice (roughness √-clustered at the floor, anisotropy by log aspect). */
const R_STEPS = 32;
const A_STEPS = 16;
const AVG_MU = 96;
const AVG_PSI = 48;
const MU_MIN = 1e-5;
const LOG_MU_SPAN = Math.log(1 / MU_MIN);

/** The lobe widths a table's azimuth axis is measured in (`null` for an azimuth-free lobe). */
type TableAxis = { readonly x: number; readonly y: number; readonly logAspect: number } | null;

export type AlbedoTable = {
	readonly values: Float64Array;
	readonly average: number;
	readonly axis: TableAxis;
};

function axisOf(alpha: { x: number; y: number }): TableAxis {
	const logAspect = Math.log(alpha.x / alpha.y);
	return logAspect > 1e-9 ? { x: alpha.x, y: alpha.y, logAspect } : null;
}

function radicalInverse(i: number): number {
	let bits = i >>> 0;
	bits = ((bits << 16) | (bits >>> 16)) >>> 0;
	bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
	bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
	bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
	bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
	return bits / 4294967296;
}

/**
 * `μ` log-spaced from `MU_MIN` to 1. Masking depends on `α_φ tanθ ≈ α_φ/μ`, so a
 * narrow lobe changes E between `μ ≈ α_φ/20` and `μ ≈ α_φ`: a log grid resolves
 * that ratio equally for every width (a `μ = s²` grid left ~3 nodes below
 * `μ = 0.01` and under-estimated E by 0.07 on the narrow axis of `α_y = 0.002`).
 */
function muAt(i: number): number {
	return MU_MIN * Math.exp((i / (MU_CELLS - 1)) * LOG_MU_SPAN);
}

/** ψ ∈ [0, 1] (0 on the narrow `y` axis) → φ ∈ [0, π/2]. */
function phiOfPsi(axis: TableAxis, psi: number): number {
	if (axis === null) return (Math.PI / 2) * (1 - psi);
	const ratio = Math.exp(psi * axis.logAspect) * axis.y;
	const cos2 = (ratio * ratio - axis.y * axis.y) / (axis.x * axis.x - axis.y * axis.y);
	return Math.acos(Math.sqrt(Math.min(1, Math.max(0, cos2))));
}

function psiOf(axis: TableAxis, wo: Dir): number {
	const x2 = wo[0] * wo[0];
	const y2 = wo[1] * wo[1];
	const planar = x2 + y2;
	if (planar <= 0) return 1;
	if (axis === null) return 1 - Math.atan2(Math.sqrt(y2), Math.sqrt(x2)) / (Math.PI / 2);
	const width = Math.sqrt((axis.x * axis.x * x2 + axis.y * axis.y * y2) / planar);
	return Math.min(1, Math.max(0, Math.log(width / axis.y) / axis.logAspect));
}

function directionOf(mu: number, phi: number): Dir {
	const s = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [s * Math.cos(phi), s * Math.sin(phi), mu];
}

/** Bilinear lookup of a table at an outgoing direction (quadrant-folded). */
export function albedoAt(table: AlbedoTable, wo: Dir): number {
	const mu = Math.min(1, Math.max(MU_MIN, wo[2]));
	const fi = (Math.log(mu / MU_MIN) / LOG_MU_SPAN) * (MU_CELLS - 1);
	const fj = psiOf(table.axis, wo) * (PHI_CELLS - 1);
	const i0 = Math.min(MU_CELLS - 2, Math.floor(fi));
	const j0 = Math.min(PHI_CELLS - 2, Math.floor(fj));
	const ti = fi - i0;
	const tj = fj - j0;
	const v = table.values;
	const at = (i: number, j: number) => v[i * PHI_CELLS + j]!;
	return (
		(1 - ti) * ((1 - tj) * at(i0, j0) + tj * at(i0, j0 + 1)) +
		ti * ((1 - tj) * at(i0 + 1, j0) + tj * at(i0 + 1, j0 + 1))
	);
}

function finish(values: Float64Array, axis: TableAxis): AlbedoTable {
	const partial: AlbedoTable = { values, average: 0, axis };
	// E_avg = (1/π)∫E cosθ dω = (4/π)∫_0^{π/2}∫_0^1 E μ dμ dφ, by midpoint
	// quadrature of the interpolated table: μ uniform, and ψ bins weighted by
	// the exact azimuth they span, so the narrow-axis layer is measured.
	let sum = 0;
	for (let b = 0; b < AVG_PSI; b += 1) {
		const span = phiOfPsi(axis, b / AVG_PSI) - phiOfPsi(axis, (b + 1) / AVG_PSI);
		const phi = phiOfPsi(axis, (b + 0.5) / AVG_PSI);
		let row = 0;
		for (let a = 0; a < AVG_MU; a += 1) {
			const mu = (a + 0.5) / AVG_MU;
			row += albedoAt(partial, directionOf(mu, phi)) * mu;
		}
		sum += (row / AVG_MU) * span;
	}
	return { values, average: (4 / Math.PI) * sum, axis };
}

/** A table build that pauses after each row of `μ`: a whole table takes many milliseconds. */
type AlbedoSteps = Generator<void, AlbedoTable, void>;

/** Albedo of a GGX reflection lobe with a per-half-vector Fresnel weight. */
function* ggxTableSteps(
	alpha: { x: number; y: number },
	fresnel: (cosVH: number) => number,
): AlbedoSteps {
	const values = new Float64Array(MU_CELLS * PHI_CELLS);
	const axis = axisOf(alpha);
	// A lobe without an axis looks the same from every azimuth: one, sampled twice as finely, is
	// faster and closer than all of them.
	const azimuths = axis === null ? 1 : PHI_CELLS;
	const samples = axis === null ? 2 * SAMPLES : SAMPLES;
	for (let i = 0; i < MU_CELLS; i += 1) {
		for (let j = 0; j < azimuths; j += 1) {
			const wo = directionOf(muAt(i), phiOfPsi(axis, j / (PHI_CELLS - 1)));
			const g1 = ggxG1(wo, alpha);
			let sum = 0;
			for (let s = 0; s < samples; s += 1) {
				const h = sampleGgxVndf(wo, alpha, (s + 0.5) / samples, radicalInverse(s));
				const wi = reflect(wo, h);
				if (wi[2] <= 0) continue;
				const cosVH = wo[0] * h[0] + wo[1] * h[1] + wo[2] * h[2];
				// f·cos/pdf for VNDF sampling = F · G2 / G1(wo).
				sum += (fresnel(cosVH) * ggxG2(wi, wo, alpha)) / g1;
			}
			values.fill(sum / samples, i * PHI_CELLS + j, (i + 1) * PHI_CELLS);
		}
		yield;
	}
	return finish(values, axis);
}

// Per realm, including arbitrary authored dielectric IORs and sheen
// roughness. One fixed-size values array per entry, at most 4.5 MiB.
export const CRAFT_TABLE_LIMIT = 1024;
const cache = new Map<string, AlbedoTable>();

/** Tables between which one lobe is interpolated, by response, then roughness, then anisotropy. */
type Blend = readonly { readonly table: AlbedoTable; readonly w: number }[];
/** A scene has few lobes and asks for each again and again. Textured ones do not pile up here. */
const BLEND_LIMIT = 256;
const blends = new Map<LobeFresnel, Map<number, Map<number, Blend>>>();
let blendCount = 0;

function blendOf(roughness: number, anisotropy: number, eta: LobeFresnel): Blend {
	const known = blends.get(eta)?.get(roughness)?.get(anisotropy);
	if (known !== undefined) return known;
	// Making the tables may drop others, and with them every blend: so they come first.
	const blend = latticeNodes(roughness, anisotropy).map(({ ri, aj, w }) => ({
		table: latticeTable(ri, aj, eta),
		w,
	}));
	if (blendCount >= BLEND_LIMIT || blends.size === 0) {
		blends.clear();
		blendCount = 0;
	}
	let byRoughness = blends.get(eta);
	if (!byRoughness) blends.set(eta, (byRoughness = new Map()));
	let byAnisotropy = byRoughness.get(roughness);
	if (!byAnisotropy) byRoughness.set(roughness, (byAnisotropy = new Map()));
	byAnisotropy.set(anisotropy, blend);
	blendCount += 1;
	return blend;
}

function* cachedSteps(key: string, build: () => AlbedoSteps): AlbedoSteps {
	const known = cache.get(key);
	if (known !== undefined) return known;
	const table = yield* build();
	if (cache.size >= CRAFT_TABLE_LIMIT) {
		cache.delete(cache.keys().next().value!);
		blends.clear();
	}
	cache.set(key, table);
	return table;
}

function cached(key: string, build: () => AlbedoSteps): AlbedoTable {
	const known = cache.get(key);
	if (known !== undefined) return known;
	const steps = cachedSteps(key, build);
	for (;;) {
		const step = steps.next();
		if (step.done) return step.value;
	}
}

/** Roughness lattice node `ri`: `r = F + (1 − F)(ri/R)²` from the floor `F`. */
function roughnessAt(ri: number): number {
	const t = ri / R_STEPS;
	return CRAFT_ROUGHNESS_FLOOR + (1 - CRAFT_ROUGHNESS_FLOOR) * t * t;
}

/**
 * The anisotropy lattice coordinate: the log aspect `ln(α_x/α_y)` normalised by
 * its `a = 1` value, `t = ln(1 + a²(1/α − 1)) / ln(1/α)`. E follows the log aspect,
 * which near the floor (α = 0.002) rises steeply at small `a` (aspect 1.5 at
 * a = 0.031): a lattice uniform in `a` put that rise inside its first bin and
 * under-estimated E by up to 0.024 there. Tends to `a²` as α → 1.
 */
function anisotropyCoordinate(alpha: number, anisotropy: number): number {
	const span = 1 / alpha - 1;
	if (span < 1e-9) return anisotropy * anisotropy;
	return Math.log1p(anisotropy * anisotropy * span) / Math.log1p(span);
}

/** The inverse of `anisotropyCoordinate`. */
function anisotropyAt(alpha: number, t: number): number {
	const span = 1 / alpha - 1;
	if (span < 1e-9) return Math.sqrt(t);
	return Math.sqrt(Math.min(1, Math.expm1(t * Math.log1p(span)) / span));
}

/**
 * What each half-vector reflects: a dielectric interface of this index, everything (`null`, the
 * white lobe used by Kulla–Conty), or the share `(1 − cosθ)⁵` by which Schlick's rule rises.
 */
export type LobeFresnel = number | 'schlick-rise' | null;

const latticeKey = (ri: number, aj: number, eta: LobeFresnel): string =>
	`ggx|${ri}|${aj}|${eta ?? 'white'}`;

function latticeSteps(ri: number, aj: number, eta: LobeFresnel): AlbedoSteps {
	const r = roughnessAt(ri);
	const alpha = ggxAlpha(r, anisotropyAt(r * r, aj / A_STEPS));
	return ggxTableSteps(
		alpha,
		eta === null
			? () => 1
			: eta === 'schlick-rise'
				? (cosVH) => (1 - Math.min(1, Math.max(0, cosVH))) ** 5
				: (cosVH) => fresnelDielectric(cosVH, eta),
	);
}

function latticeTable(ri: number, aj: number, eta: LobeFresnel): AlbedoTable {
	return cached(latticeKey(ri, aj, eta), () => latticeSteps(ri, aj, eta));
}

/**
 * The albedo of one GGX lobe at `wo` and its hemispherical mean, interpolated
 * over the roughness/anisotropy lattice. `wo` is in the lobe's own frame (its
 * widened axis is `x`).
 */
export function ggxLobeAlbedo(
	roughness: number,
	anisotropy: number,
	eta: LobeFresnel,
	wo: Dir,
): { readonly e: number; readonly average: number } {
	let e = 0;
	let average = 0;
	for (const { table, w } of blendOf(roughness, anisotropy, eta)) {
		e += w * albedoAt(table, wo);
		average += w * table.average;
	}
	return { e, average };
}

/**
 * The two numbers that give the albedo of a Schlick lobe for every colour at once. Schlick's
 * `F0 + (1 − F0)(1 − cosθ)⁵` is linear in `F0`, so the integral is `F0·scale + bias`.
 */
export function ggxSchlickAlbedo(
	roughness: number,
	anisotropy: number,
	wo: Dir,
): { readonly scale: number; readonly bias: number } {
	const bias = ggxLobeAlbedo(roughness, anisotropy, 'schlick-rise', wo).e;
	return { scale: ggxLobeAlbedo(roughness, anisotropy, null, wo).e - bias, bias };
}

/** Build every table `ggxLobeAlbedo` reads for this lobe, in small steps. */
export function* prepareGgxLobeAlbedoSteps(
	roughness: number,
	anisotropy: number,
	eta: LobeFresnel,
): Generator<void, void, void> {
	for (const { ri, aj } of latticeNodes(roughness, anisotropy))
		yield* cachedSteps(latticeKey(ri, aj, eta), () => latticeSteps(ri, aj, eta));
}

/** The lattice cells a lobe interpolates between, with their nonzero weights. */
function latticeNodes(
	roughness: number,
	anisotropy: number,
): { readonly ri: number; readonly aj: number; readonly w: number }[] {
	const nodes: { ri: number; aj: number; w: number }[] = [];
	const r = Math.min(1, Math.max(CRAFT_ROUGHNESS_FLOOR, roughness));
	const fr = Math.sqrt((r - CRAFT_ROUGHNESS_FLOOR) / (1 - CRAFT_ROUGHNESS_FLOOR)) * R_STEPS;
	const a = Math.min(1, Math.max(0, anisotropy));
	const r0 = Math.min(R_STEPS - 1, Math.floor(fr));
	const tr = fr - r0;
	for (const [ri, wr] of [
		[r0, 1 - tr],
		[r0 + 1, tr],
	] as const) {
		// Each roughness node interpolates in its own log-aspect coordinate.
		const node = roughnessAt(ri);
		const fa = anisotropyCoordinate(node * node, a) * A_STEPS;
		const a0 = Math.min(A_STEPS - 1, Math.floor(fa));
		const ta = fa - a0;
		for (const [aj, wa] of [
			[a0, 1 - ta],
			[a0 + 1, ta],
		] as const) {
			const w = wr * wa;
			if (w === 0) continue;
			nodes.push({ ri, aj, w });
		}
	}
	return nodes;
}

/** Albedo of the physical Charlie sheen lobe (white), isotropic in azimuth. */
export function sheenAlbedo(sheenRoughness: number, wo: Dir): number {
	const r = Math.min(1, Math.max(0, sheenRoughness));
	const table = cached(`sheen|${r}`, () => sheenTableSteps(r));
	return albedoAt(table, wo);
}

function* sheenTableSteps(r: number): AlbedoSteps {
	const values = new Float64Array(MU_CELLS * PHI_CELLS);
	const n = 128;
	for (let i = 0; i < MU_CELLS; i += 1) {
		const wo2 = directionOf(muAt(i), 0);
		// Midpoint quadrature in θi clustered toward the horizon, where the
		// Charlie lobe concentrates at grazing (θ = (π/2)(1 − (1 − u)²)), and
		// uniform in φi.
		let sum = 0;
		for (let a = 0; a < n; a += 1) {
			const u = (a + 0.5) / n;
			const theta = (Math.PI / 2) * (1 - (1 - u) * (1 - u));
			const dTheta = Math.PI * (1 - u);
			const sinT = Math.sin(theta);
			const cosT = Math.cos(theta);
			for (let b = 0; b < n; b += 1) {
				const phi = ((b + 0.5) / n) * 2 * Math.PI;
				const hx = sinT * Math.cos(phi) + wo2[0];
				const hy = sinT * Math.sin(phi) + wo2[1];
				const hz = cosT + wo2[2];
				const cosH = hz / Math.hypot(hx, hy, hz);
				sum += charlieSheen(cosT, wo2[2], cosH, r) * cosT * sinT * dTheta;
			}
		}
		const e = (sum * 2 * Math.PI) / (n * n);
		for (let j = 0; j < PHI_CELLS; j += 1) values[i * PHI_CELLS + j] = e;
		yield;
	}
	return finish(values, null);
}

/** Build the table `sheenAlbedo` reads at this roughness, in small steps. */
export function* prepareSheenAlbedoSteps(sheenRoughness: number): Generator<void, void, void> {
	const r = Math.min(1, Math.max(0, sheenRoughness));
	yield* cachedSteps(`sheen|${r}`, () => sheenTableSteps(r));
}

/** Drop every lazily built table (tests measure cold build cost with this). */
export function clearCraftAlbedoTables(): void {
	cache.clear();
	blends.clear();
}

export function craftAlbedoTableCount(): number {
	return cache.size;
}
