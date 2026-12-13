/**
 * C2 · TSL realization of `craft-surface/v1` on Three r187's physical model.
 *
 * Raster playback reuses r187's `MeshPhysicalNodeMaterial` lobes (height-
 * correlated GGX with KHR anisotropy, Turquin multiscatter specular, clearcoat,
 * Charlie sheen) and replaces only what r187 cannot know: the anisotropy frame
 * is the fabrication tangent from the C1 stock frame, never the UV tangent, and
 * the direct multiscatter energy of a widened anisotropic lobe.
 * The measured differences from the CPU reference (`craft-bsdf.ts`) are stated
 * in the C2 qualification README; this module adds no second BSDF.
 *
 * Cloth is one specular lobe carrying the slope second moments of the two
 * crossed yarn lobes at their filtered balance, with specular suppressed over
 * the weave gap and colour from the same filtered weights as the CPU weave.
 */
import { DataTexture, FloatType, RedFormat, Vector3, type Material } from 'three';
import { positionWorld, texture, uniform } from 'three/tsl';
import {
	type MeshBasicNodeMaterial,
	MeshPhysicalNodeMaterial,
	PhysicalLightingModel,
} from 'three/webgpu';
import {
	DFGLUT,
	abs,
	alphaT,
	anisotropyB,
	anisotropyT,
	clamp,
	cross,
	dFdx,
	dFdy,
	dot,
	float,
	floor,
	length,
	min,
	normalView,
	positionViewDirection,
	roughness,
	select,
	specularColorBlended,
	vec2,
	vec3,
} from 'three/tsl';
import type { CraftSurfaceMaterialPlan, StandardMaterialDescriptor } from './material-descriptor';
import {
	buildSolidWoodGraph,
	forwardRadialTangential,
	frameEvaluationTsl,
	frameTangentTsl,
} from './solid-wood-tsl';

export const films = new WeakMap<Material, ReturnType<typeof rainFilm>>();
export function rainFilm() {
	const height = texture(new DataTexture(new Float32Array(1), 1, 1, RedFormat, FloatType));
	height.value.needsUpdate = true;
	const amount = uniform(0),
		origin = uniform(new Vector3()),
		extent = uniform(new Vector3(1, 1, 1));
	const uv = positionWorld.sub(origin).div(extent).xz;
	const exposure = positionWorld.y.add(0.005).greaterThanEqual(height.sample(uv).r);
	return {
		node: select(exposure, amount, float(0)),
		set(
			bank:
				| {
						min: readonly number[];
						size: readonly number[];
						data: Float32Array;
						n: number;
						amount: number;
				  }
				| undefined,
		) {
			amount.value = bank?.amount ?? 0;
			if (bank) {
				origin.value.fromArray(bank.min);
				extent.value.fromArray(bank.size);
				const t = new DataTexture(bank.data, bank.n, bank.n, RedFormat, FloatType);
				t.needsUpdate = true;
				height.value.dispose();
				height.value = t;
			}
		},
		dispose() {
			height.value.dispose();
		},
	};
}

// TSL fluent node type is intentionally broad; descriptor types are checked at the boundary.
type TslNode = any;

function v3(c: readonly [number, number, number]): TslNode {
	return vec3(c[0], c[1], c[2]);
}

function safeNormalize(v: TslNode): TslNode {
	return v.div(length(v).max(1e-8));
}

/**
 * r187's direct multiscatter compensation reads Ess from the DFG table at the
 * isotropic roughness, so a widened anisotropic lobe loses its multiple-scatter
 * energy (brushed brass: E_ss 0.75 compensated as 0.99). The craft model looks
 * Ess up at the RMS-equivalent width √((αT² + α²)/2), which reproduces the
 * anisotropic single-scatter albedo within 0.02 at normal incidence (0.05 at
 * grazing; C2 qualification README). Isotropic lobes are unchanged.
 */
class CraftLightingModel extends PhysicalLightingModel {
	private craftCompensation: TslNode = null;

	// r187's `start` evaluates every punctual light before returning, so the
	// compensation is substituted on the first direct light, not after `start`.
	override direct(input: unknown, builder: unknown): void {
		const self = this as unknown as { anisotropy: boolean; multiScatteringCompensation: TslNode };
		if (self.anisotropy) {
			if (this.craftCompensation === null) {
				const a = (roughness as TslNode).max(0.045).pow2();
				const at = (alphaT as TslNode).max(a);
				const rEff = at.pow2().add(a.pow2()).mul(0.5).sqrt().sqrt();
				const dotNV = (normalView as TslNode).dot(positionViewDirection).clamp();
				const dfg = (DFGLUT as TslNode)({ roughness: rEff, dotNV });
				const ess = dfg.x.add(dfg.y);
				// One declared constant: each direct light reads it rather than re-inlining the DFG lookup.
				this.craftCompensation = (specularColorBlended as TslNode)
					.mul(ess.reciprocal().sub(1.0))
					.add(1.0)
					.toConst();
			}
			self.multiScatteringCompensation = this.craftCompensation;
		}
		super.direct(input as never, builder as never);
	}
}

/**
 * A physical node material whose anisotropy frame is an explicit view-space
 * fabrication tangent. `craftTangentView` must be a unit view-space direction;
 * the signed `anisotropyNode.x` selects the widened axis (negative: across it).
 */
export class CraftSurfaceNodeMaterial extends MeshPhysicalNodeMaterial {
	craftTangentView: TslNode = null;
	craftAnisotropySigned: TslNode = null;

	override copy(source: CraftSurfaceNodeMaterial): this {
		super.copy(source);
		// Every variant (capture, cutaway, reflection) keeps the fabrication frame.
		this.craftTangentView = source.craftTangentView;
		this.craftAnisotropySigned = source.craftAnisotropySigned;
		return this;
	}

	override setupLightingModel(): PhysicalLightingModel {
		const m = this as unknown as Record<string, boolean>;
		return new CraftLightingModel(
			m.useClearcoat,
			m.useSheen,
			m.useIridescence,
			m.useAnisotropy,
			m.useTransmission,
			m.useDispersion,
			m.useRetroreflection,
			m.useDiffuseRoughness,
		);
	}

	override setupVariants(builder: unknown): void {
		super.setupVariants(builder as never);
		if (this.anisotropyNode === null || this.craftTangentView === null) return;
		const n = normalView as TslNode;
		const t = safeNormalize(this.craftTangentView.sub(n.mul(dot(n, this.craftTangentView))));
		const b = cross(n, t);
		const along = (this.craftAnisotropySigned as TslNode).greaterThanEqual(0);
		(anisotropyT as TslNode).assign((select as TslNode)(along, t, b));
		(anisotropyB as TslNode).assign((select as TslNode)(along, b, t.negate()));
	}
}

/** Antiderivative of a unit-period band of duty `c` (shift-reduced by the caller). */
function bandIntegral(y: TslNode, c: number): TslNode {
	const m = floor(y);
	return m.mul(c).add(min(y.sub(m), c));
}

/** Antiderivative of the alternating-sign band; periodic with period 2. */
function signedBandIntegral(y: TslNode, c: number): TslNode {
	const m = floor(y);
	const parity = m.sub(floor(m.mul(0.5)).mul(2));
	const sign = float(1).sub(parity.mul(2));
	return float(1)
		.sub(sign)
		.mul(c * 0.5)
		.add(sign.mul(min(y.sub(m), c)));
}

/** Box-filtered yarn band `[coverage, signed]`, as `filteredYarn` on the CPU. */
function filteredYarnTsl(x: TslNode, pitch: number, coverage: number, width: TslNode) {
	const y = x.div(pitch).add(coverage / 2);
	const w = width.div(pitch);
	// Reduce by an even period so float32 differences stay local.
	const base = floor(y.sub(w.mul(0.5)).mul(0.5)).mul(2);
	const yr = y.sub(base);
	const lo = yr.sub(w.mul(0.5));
	const hi = yr.add(w.mul(0.5));
	const wSafe = w.max(1e-6);
	const filteredB = bandIntegral(hi, coverage).sub(bandIntegral(lo, coverage)).div(wSafe);
	const filteredE = signedBandIntegral(hi, coverage)
		.sub(signedBandIntegral(lo, coverage))
		.div(wSafe);
	const m = floor(yr);
	const inside = select(yr.sub(m).lessThan(coverage), float(1), float(0));
	const pointSign = float(1).sub(m.sub(floor(m.mul(0.5)).mul(2)).mul(2));
	const point = w.lessThan(1e-4);
	return {
		b: select(point, inside, clamp(filteredB, 0, 1)),
		e: select(point, inside.mul(pointSign), clamp(filteredE, -1, 1)),
	};
}

function clothWeaveTsl(
	plan: CraftSurfaceMaterialPlan,
	q: TslNode,
	nE: TslNode,
): { readonly warp: TslNode; readonly weft: TslNode; readonly gap: TslNode } {
	const cloth = plan.cloth!;
	const frame = plan.frame!;
	const { radial, tangential } = forwardRadialTangential(frame.invBasis);
	const rU = safeNormalize(vec3(radial[0], radial[1], radial[2]));
	const tU = safeNormalize(vec3(tangential[0], tangential[1], tangential[2]));
	// `weaveCrossAxis`: v follows the stock cross axis that lies in the surface.
	const crossIsTangential = abs(dot(nE, rU)).greaterThanEqual(abs(dot(nE, tU)));
	const u = q.z;
	const v = select(crossIsTangential, q.y, q.x);
	const dqx = dFdx(q) as TslNode;
	const dqy = dFdy(q) as TslNode;
	const widthU = abs(dqx.z).add(abs(dqy.z));
	const widthV = select(crossIsTangential, abs(dqx.y).add(abs(dqy.y)), abs(dqx.x).add(abs(dqy.x)));
	const warpYarn = filteredYarnTsl(v, cloth.pitchMeters[0], cloth.coverage[0], widthV);
	const weftYarn = filteredYarnTsl(u, cloth.pitchMeters[1], cloth.coverage[1], widthU);
	const both = warpYarn.b.mul(weftYarn.b);
	const crossed = warpYarn.e.mul(weftYarn.e);
	const warp = warpYarn.b.sub(both.sub(crossed).mul(0.5)).max(0);
	const weft = weftYarn.b.sub(both.add(crossed).mul(0.5)).max(0);
	return { warp, weft, gap: float(1).sub(warp).sub(weft).max(0) };
}

/** The per-fragment craft response: colour, roughness, normal and the anisotropy frame. */
export function buildCraftSurfaceGraph(plan: CraftSurfaceMaterialPlan): {
	/** `null`: the uniform `plan.color` (read as a scalar by capture and D1). */
	readonly color: TslNode | null;
	/** `null`: the uniform `plan.roughness`. */
	readonly roughness: TslNode | null;
	readonly normalView: TslNode | null;
	readonly tangentView: TslNode;
	readonly anisotropy: TslNode;
	readonly specularIntensity: TslNode | null;
} {
	const magnitude = Math.abs(plan.anisotropy);
	const sign = plan.anisotropy < 0 ? -1 : 1;
	if (plan.solidWood !== undefined) {
		const g = buildSolidWoodGraph(plan.solidWood);
		const weight = g.tangentValidity.mul(magnitude * plan.solidWood.anisotropyStrength);
		return {
			color: g.color,
			roughness: g.roughness,
			normalView: g.normalView,
			tangentView: g.tangentView,
			anisotropy: weight.mul(sign),
			specularIntensity: null,
		};
	}
	const frame = plan.frame!;
	const space = frameEvaluationTsl(frame);
	const { tangentE, validity } = frameTangentTsl(frame, space.nE, space.q);
	const tangentView = safeNormalize(space.directionToView(space.toOutput(tangentE)));
	const anisotropy = validity.mul(plan.anisotropy);
	if (plan.cloth === undefined) {
		return {
			color: null,
			roughness: null,
			normalView: null,
			tangentView,
			anisotropy,
			specularIntensity: null,
		};
	}
	const weave = clothWeaveTsl(plan, space.q, space.nE);
	const yarn = weave.warp.add(weave.weft);
	const color = v3(plan.color)
		.mul(weave.warp)
		.add(v3(plan.cloth.weftColor).mul(weave.weft))
		.add(v3(plan.cloth.gapColor).mul(weave.gap));
	const lobe = clothLobeTsl(
		plan.roughness,
		anisotropy,
		weave.warp.sub(weave.weft).div(yarn.max(1e-4)),
	);
	return { color, normalView: null, tangentView, specularIntensity: yarn, ...lobe };
}

/**
 * The two crossed yarn lobes as one raster lobe with their slope second moments.
 * Per axis the mixture variance is h·αw² + l·α² (h, l the yarn shares); at a
 * filtered balance the lobe widens isotropically instead of collapsing to α.
 */
function clothLobeTsl(r: number, a: TslNode, balance: TslNode) {
	const alpha = float(Math.max(r, 0.045) ** 2);
	const wide = alpha.add(float(1).sub(alpha).mul(a.mul(a)));
	const h = balance.abs().add(1).mul(0.5);
	const l = float(1).sub(h);
	const hi = h
		.mul(wide.mul(wide))
		.add(l.mul(alpha.mul(alpha)))
		.sqrt();
	const lo = l
		.mul(wide.mul(wide))
		.add(h.mul(alpha.mul(alpha)))
		.sqrt();
	const spread = hi.sub(lo).div(float(1).sub(lo).max(1e-6)).max(0).sqrt();
	return { roughness: lo.sqrt(), anisotropy: spread.mul(a.sign()).mul(balance.sign()) };
}

/** Build the playback material for a craft descriptor. */
export function createCraftSurfaceMaterial(
	descriptor: StandardMaterialDescriptor,
): CraftSurfaceNodeMaterial {
	const plan = descriptor.craftSurface!;
	const material = new CraftSurfaceNodeMaterial({
		...(descriptor.toneMapped === undefined ? {} : { toneMapped: descriptor.toneMapped }),
		...(descriptor.wireframe === undefined ? {} : { wireframe: descriptor.wireframe }),
		...(descriptor.polygonOffset === undefined
			? {}
			: {
					polygonOffset: true,
					polygonOffsetFactor: descriptor.polygonOffset[0],
					polygonOffsetUnits: descriptor.polygonOffset[1],
				}),
	});
	const g = buildCraftSurfaceGraph(plan);
	material.color.setRGB(plan.color[0], plan.color[1], plan.color[2]);
	material.roughness = plan.roughness;
	if (g.color !== null) material.colorNode = g.color;
	if (g.roughness !== null) material.roughnessNode = g.roughness;
	if (g.normalView !== null) material.normalNode = g.normalView;
	material.metalness = plan.substrate === 'metal' ? 1 : 0;
	material.ior = plan.ior;
	if (g.specularIntensity !== null) material.specularIntensityNode = g.specularIntensity;
	// Isotropic craft surfaces keep r187's isotropic path (and its compile cost).
	if (plan.anisotropy !== 0) material.anisotropyNode = vec2(abs(g.anisotropy), 0);
	material.craftTangentView = g.tangentView;
	material.craftAnisotropySigned = g.anisotropy;
	if (plan.coat !== undefined) {
		material.clearcoat = plan.coat.weight;
		material.clearcoatRoughness = plan.coat.roughness;
		// One shading frame per point, as the CPU reference: the coat follows the
		// grain relief rather than levelling it (a recorded approximation limit).
		if (g.normalView !== null) material.clearcoatNormalNode = g.normalView;
	}
	if (plan.sheen !== undefined) {
		material.sheen = 1;
		material.sheenColor.setRGB(plan.sheen.color[0], plan.sheen.color[1], plan.sheen.color[2]);
		material.sheenRoughness = plan.sheen.roughness;
	}
	if (plan.wettable) {
		const wet = plan.wettable;
		material.userData.wettable = wet;
		const film = rainFilm();
		films.set(material, film);
		material.addEventListener('dispose', () => film.dispose());
		const s = wet.saturation === undefined ? film.node.mul(wet.uptake) : float(wet.saturation);
		const dry = g.color ?? v3(plan.color);
		if (wet.porous) {
			const body = dry.mul(0.5).div(vec3(1).sub(dry.mul(0.5)));
			material.colorNode = s.mix(dry, body);
			material.roughnessNode = s.mix(g.roughness ?? float(plan.roughness), float(0.12));
			material.iorNode = s.mix(float(plan.ior), float(1.333));
			if (plan.coat) material.clearcoatNode = float(plan.coat.weight).mul(s.oneMinus());
		} else {
			// Static weight 1 only enables the coat node; transport reads the dry weight.
			material.userData.dryClearcoat = plan.coat?.weight ?? 0;
			material.clearcoat = 1;
			material.clearcoatNode = s.mix(float(plan.coat?.weight ?? 0), float(1));
			material.clearcoatRoughnessNode = s.mix(float(plan.coat?.roughness ?? 0.12), float(0.12));
		}
	}
	material.userData.craftSurfaceProfile = plan.profile;
	material.userData.craftSubstrate = plan.substrate;
	return material;
}

export type CraftSurfaceChannel = 'unlit-color' | 'roughness' | 'tangent' | 'normal';

/** A linear inspection channel for a craft descriptor. */
export function applyCraftSurfaceChannelNodes(
	material: MeshBasicNodeMaterial,
	plan: CraftSurfaceMaterialPlan,
	channel: CraftSurfaceChannel,
): void {
	const g = buildCraftSurfaceGraph(plan);
	const normal = g.normalView ?? (normalView as TslNode);
	const roughness = g.roughness ?? float(plan.roughness);
	const byChannel: Record<CraftSurfaceChannel, () => TslNode> = {
		'unlit-color': () => g.color ?? v3(plan.color),
		roughness: () => vec3(roughness, roughness, roughness),
		tangent: () => g.tangentView.mul(0.5).add(0.5),
		normal: () => normal.mul(0.5).add(0.5),
	};
	material.colorNode = byChannel[channel]();
}
