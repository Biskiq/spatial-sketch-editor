/**
 * G3 navigation · the raster material that consumes an object-local exit table.
 *
 * The settled G3 tile remains the reference. This material is the continuous
 * navigation derivative: it reconstructs the exit point, exit normal, internal
 * path length and outgoing direction from the table, then samples the same
 * local directional radiance the rest of the World uses. It never substitutes
 * a generic reflection capture for transmission: the transmitted branch is
 * the refracted exit direction, attenuated by the real internal path.
 *
 * The material is deliberately a `MeshBasicNodeMaterial`: the optical response
 * is already the radiance, so the standard lighting graph must not add a second
 * diffuse or specular lobe. Tone mapping, exposure and output colour space stay
 * with the renderer.
 *
 * Lookup contract (mirrored by `sampleSolidExitTable` on the CPU):
 * - lookup: R32F `patchRes × (6 * patchRes)`, texel `(ix, face*patchRes+iy)`,
 *   value = patch id (0..383) or −1 for an uncovered cell.
 * - support: R8 `patchCount × (6 * intervals²)`, texel
 *   `(patch, face*intervals² + iy*intervals + ix)`, nonzero = supported.
 * - records: RGBA32F `(patchCount*5) × (directionCount+1)`, five texels per
 *   (patch, direction node) at x = patch*5+0..4, y = direction row:
 *   t0 offset+distance; t1 normal oct + internal-exit oct; t2 offset d/dA +
 *   dB.x; t3 dB.y,z + normal tangent d/dA,d/dB; t4 normal tangent d/dA,d/dB +
 *   flags (1 + 2*tir) + branch tag. The last row holds patch representative
 *   entry positions. Outgoing direction and exit Fresnel are analytic.
 */
import {
	CubeReflectionMapping,
	CubeTexture,
	DataTexture,
	DoubleSide,
	FloatType,
	LinearSRGBColorSpace,
	NearestFilter,
	NoColorSpace,
	RGBAFormat,
	RedFormat,
	UnsignedByteType,
	Vector3,
	type Material,
	type Texture,
} from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
	cameraPosition,
	cameraProjectionMatrix,
	cameraViewMatrix,
	cameraWorldMatrix,
	dot,
	exp,
	float,
	floor,
	frontFacing,
	int,
	ivec2,
	mat3,
	max,
	min,
	mix,
	modelWorldMatrix,
	modelWorldMatrixInverse,
	normalGeometry,
	normalWorld,
	normalWorldGeometry,
	pmremTexture,
	positionWorld,
	screenUV,
	select,
	sqrt,
	step,
	texture,
	textureLoad,
	uniform,
	vec2,
	vec3,
	vec4,
	viewportOpaqueMipTexture,
} from 'three/tsl';
import type { SolidExitTable } from '../optics/solid-exit-table';
import { mediumIndex, type SolidMedium } from '../optical/solid-medium';
import { applyExactSurface, exactSurfaceOf } from './exact-surface-material';
import type { ReflectionBinding, ReflectionPlacement } from './reflection-store';

type TslNode = any;

const EPSILON = 1e-4;

/** A valid black PMREM-shaped cube, so the shader compiles before a product exists. */
function placeholderPmrem(): Texture {
	const face = () => new DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, RGBAFormat, FloatType);
	const texture = new CubeTexture([face(), face(), face(), face(), face(), face()]);
	texture.mapping = CubeReflectionMapping;
	texture.colorSpace = LinearSRGBColorSpace;
	(texture as unknown as { mipmaps: { width: number; height: number }[] }).mipmaps = [
		{ width: 1, height: 1 },
	];
	texture.isPMREMTexture = true;
	texture.pmremVersion = 0;
	return texture;
}

/**
 * Cube-face direction index with dominant-axis normalization. Must match the
 * CPU `cubeDirection()` exactly, including tie-breaking (x before y before z,
 * positive before negative) and clamping.
 */
function cubeDirectionNode(direction: TslNode, faceRes: number): TslNode {
	const absD = direction.abs();
	const ax = absD.x;
	const ay = absD.y;
	const az = absD.z;
	const safeAx = max(ax, 1e-9);
	const safeAy = max(ay, 1e-9);
	const safeAz = max(az, 1e-9);
	const useX = ax.greaterThanEqual(ay).and(ax.greaterThanEqual(az));
	const useY = ay.greaterThanEqual(az);
	const faceX = select(direction.x.greaterThanEqual(0), int(0), int(1));
	const faceY = select(direction.y.greaterThanEqual(0), int(2), int(3));
	const faceZ = select(direction.z.greaterThanEqual(0), int(4), int(5));
	const face: TslNode = select(useX, faceX, select(useY, faceY, faceZ));
	const sx = select(direction.x.greaterThanEqual(0), 1, -1);
	const sy = select(direction.y.greaterThanEqual(0), 1, -1);
	const sz = select(direction.z.greaterThanEqual(0), 1, -1);
	const x: TslNode = select(
		useX,
		direction.z.mul(sx).div(safeAx),
		select(useY, direction.x.div(safeAy), direction.x.mul(sz).negate().div(safeAz)),
	);
	const y: TslNode = select(
		useX,
		direction.y.div(safeAx),
		select(useY, direction.z.mul(sy).negate().div(safeAy), direction.y.div(safeAz)),
	);
	const uv: TslNode = vec2(x, y).mul(0.5).add(0.5).clamp(0, 1);
	const intervals = faceRes - 1;
	const gx = uv.x.mul(intervals);
	const gy = uv.y.mul(intervals);
	const ixf = floor(gx).clamp(0, intervals - 1);
	const iyf = floor(gy).clamp(0, intervals - 1);
	const ix = int(ixf);
	const iy = int(iyf);
	return {
		face,
		ix,
		iy,
		fx: gx.sub(ixf),
		fy: gy.sub(iyf),
	};
}

function octDecodeNode(u: TslNode, v: TslNode): TslNode {
	const f = vec2(u, v).mul(2).sub(1);
	const nz = float(1).sub(f.x.abs()).sub(f.y.abs());
	const t = nz.negate().max(0);
	const nx = f.x.add(select(f.x.greaterThanEqual(0), t.negate(), t));
	const ny = f.y.add(select(f.y.greaterThanEqual(0), t.negate(), t));
	return vec3(nx, ny, nz).normalize();
}

function crossNode(a: TslNode, b: TslNode): TslNode {
	return vec3(
		a.y.mul(b.z).sub(a.z.mul(b.y)),
		a.z.mul(b.x).sub(a.x.mul(b.z)),
		a.x.mul(b.y).sub(a.y.mul(b.x)),
	);
}

function fresnelNode(cosI: TslNode, n1: TslNode, n2: TslNode): TslNode {
	const eta = n1.div(n2);
	const sinT2 = eta.mul(eta).mul(float(1).sub(cosI.mul(cosI)));
	const cosT = sqrt(float(1).sub(sinT2).max(0));
	const rs = n1
		.mul(cosI)
		.sub(n2.mul(cosT))
		.div(n1.mul(cosI).add(n2.mul(cosT)));
	const rp = n2
		.mul(cosI)
		.sub(n1.mul(cosT))
		.div(n2.mul(cosI).add(n1.mul(cosT)));
	return select(sinT2.greaterThanEqual(1), 1, rs.mul(rs).add(rp.mul(rp)).mul(0.5));
}

export type SolidNavigationTableTextures = {
	readonly lookup: DataTexture;
	readonly support: DataTexture;
	readonly table: DataTexture;
	dispose(): void;
};

/**
 * GPU textures per table, shared by every compatible occurrence. The stage
 * owns them; a material never disposes a table it does not own.
 */
export function createSolidNavigationTableTextures(
	table: SolidExitTable,
): SolidNavigationTableTextures {
	if (table.analytic) {
		// Analytic tables allocate no lookup/support/record arrays. Keep tiny
		// 1×1 placeholders so material setup and disposal have one contract.
		const lookup = new DataTexture(new Float32Array([-1]), 1, 1, RedFormat, FloatType);
		const support = new DataTexture(new Uint8Array([0]), 1, 1, RedFormat, UnsignedByteType);
		const values = new DataTexture(new Float32Array([0, 0, 0, 1]), 1, 1, RGBAFormat, FloatType);
		for (const texture of [lookup, support, values]) {
			texture.minFilter = texture.magFilter = NearestFilter;
			texture.colorSpace = NoColorSpace;
			texture.needsUpdate = true;
		}
		support.unpackAlignment = 1;
		return {
			lookup,
			support,
			table: values,
			dispose() {
				lookup.dispose();
				support.dispose();
				values.dispose();
			},
		};
	}
	const lookup = new DataTexture(
		table.lookup,
		table.patchRes,
		6 * table.patchRes,
		RedFormat,
		FloatType,
	);
	lookup.minFilter = lookup.magFilter = NearestFilter;
	lookup.colorSpace = NoColorSpace;
	lookup.needsUpdate = true;
	const support = new DataTexture(
		table.support,
		table.patchCount,
		6 * (table.directionFaceRes - 1) ** 2,
		RedFormat,
		UnsignedByteType,
	);
	support.minFilter = support.magFilter = NearestFilter;
	support.colorSpace = NoColorSpace;
	support.unpackAlignment = 1;
	support.needsUpdate = true;
	const values = new DataTexture(
		table.table,
		table.patchCount * 5,
		table.directionCount + 1,
		RGBAFormat,
		FloatType,
	);
	values.minFilter = values.magFilter = NearestFilter;
	values.colorSpace = NoColorSpace;
	values.needsUpdate = true;
	return {
		lookup,
		support,
		table: values,
		dispose() {
			lookup.dispose();
			support.dispose();
			values.dispose();
		},
	};
}

export type SolidNavigationMaterialOptions = {
	readonly table: SolidExitTable;
	readonly textures: SolidNavigationTableTextures;
	readonly medium: SolidMedium;
	/** The store's optical-solid material; its clip masks and planes are inherited. */
	readonly original: Material;
};

export type SolidNavigationMaterial = {
	readonly material: MeshBasicNodeMaterial;
	readonly labels: readonly string[];
	/** Exact TSL table sampler used by this material; exported for GPU decode verification. */
	readonly sampleTable: (
		entryLocal: TslNode,
		normalLocal: TslNode,
		directionLocal: TslNode,
	) => TslNode;
	setReflection(binding: ReflectionBinding | null): void;
	dispose(): void;
};

/**
 * Build the navigation material for one table. The table textures are owned by
 * the caller's table cache; this material owns only its uniforms and PMREM
 * placeholder.
 */
export function createSolidNavigationMaterial(
	options: SolidNavigationMaterialOptions,
): SolidNavigationMaterial {
	const { table, textures, medium, original } = options;
	const lookupNode = texture(textures.lookup);
	const supportNode = texture(textures.support);
	const tableNode = texture(textures.table);
	const center = uniform(new Vector3(...table.center));
	const half = uniform(new Vector3(...table.half));
	const sphereCenter = uniform(new Vector3(...(table.analytic?.center ?? table.center)));
	const sphereRadius = uniform(table.analytic?.radius ?? 1);
	const ior = uniform(mediumIndex(medium));
	const sigma = uniform(
		new Vector3(
			...medium.transmittance.map((t) =>
				t <= 0 ? 1e6 : t >= 1 ? 0 : -Math.log(t) / medium.distance,
			),
		),
	);
	const roughness = uniform(medium.roughness);
	const nominalThickness = uniform(0.05);
	const reflectionActive = uniform(0);
	const localActive = uniform(0);
	const localCenter = uniform(new Vector3(0, 0, 0));
	const localHalf = uniform(new Vector3(0.5, 0.5, 0.5));
	const localAxisX = uniform(new Vector3(1, 0, 0));
	const localAxisZ = uniform(new Vector3(0, 0, 1));
	const localOrigin = uniform(new Vector3(0, 0, 0));
	const placeholder = placeholderPmrem();

	const boxProjectedDirection = (point: TslNode, direction: TslNode): TslNode => {
		const rel = point.sub(localCenter);
		const localPoint = vec3(dot(rel, localAxisX), rel.y, dot(rel, localAxisZ));
		const localDirection = vec3(
			dot(direction, localAxisX),
			direction.y,
			dot(direction, localAxisZ),
		);
		const sign = step(0, localDirection).mul(2).sub(1);
		const face = localHalf.mul(sign);
		const safe = localDirection.abs().max(EPSILON).mul(sign);
		const distances = face.sub(localPoint).div(safe);
		const t = min(distances.x, min(distances.y, distances.z)).max(0);
		const exitLocal = localPoint.add(localDirection.mul(t));
		const offset = exitLocal.sub(localOrigin);
		const projected = localAxisX
			.mul(offset.x)
			.add(vec3(0, offset.y, 0))
			.add(localAxisZ.mul(offset.z))
			.normalize();
		return mix(direction, projected, localActive);
	};

	const pmremNodes: any[] = [];
	const makePmrem = (direction: TslNode): TslNode => {
		const node = pmremTexture(placeholder, direction, roughness);
		pmremNodes.push(node);
		return node;
	};

	const screenSample = (point: TslNode): { sample: TslNode; valid: TslNode } => {
		const exitClip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(point, 1));
		const exitNdc = exitClip.xy.div(exitClip.w);
		const exitUv = exitNdc.mul(0.5).add(0.5);
		const fragClip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(positionWorld, 1));
		const fragUv = fragClip.xy.div(fragClip.w).mul(0.5).add(0.5);
		const uv = screenUV.add(exitUv.sub(fragUv));
		const valid = exitClip.w
			.greaterThan(0)
			.and(exitUv.x.greaterThanEqual(0))
			.and(exitUv.x.lessThanEqual(1))
			.and(exitUv.y.greaterThanEqual(0))
			.and(exitUv.y.lessThanEqual(1));
		return {
			sample: (viewportOpaqueMipTexture(uv, roughness.mul(5)) as TslNode).rgb,
			valid,
		};
	};

	const radiance = (point: TslNode, direction: TslNode, preferPmrem: boolean): TslNode => {
		const screen = screenSample(point);
		const local = localActive.mul(reflectionActive).greaterThan(0.5);
		const analytic = reflectionActive.greaterThan(0.5);
		// `pmremTexture` with a placeholder is cheap; the active texture is
		// installed on every node by `setReflection` without a shader rebuild.
		const pmremValue = makePmrem(boxProjectedDirection(point, direction));
		if (preferPmrem) {
			return select(
				local,
				pmremValue,
				select(analytic, pmremValue, select(screen.valid, screen.sample, vec3(0.04))),
			);
		}
		return select(
			local,
			pmremValue,
			select(screen.valid, screen.sample, select(analytic, pmremValue, vec3(0.04))),
		);
	};

	/**
	 * Mirror of `sampleSolidExitTable`. All texture reads are clamped to a
	 * safe patch and gated by explicit validity: an uncovered lookup cell, an
	 * unsupported interval, an invalid node or a branch/TIR disagreement
	 * returns `valid = false`. No neighbouring patch or node is borrowed.
	 */
	const sampleTable = (
		entryLocal: TslNode,
		normalLocal: TslNode,
		directionLocal: TslNode,
	): TslNode => {
		if (table.analytic) {
			// Exact analytic sphere exit. A trapped TIR ray in an ideal sphere
			// never exits, so it returns valid = false explicitly.
			const o = entryLocal.sub(sphereCenter);
			const d = directionLocal.normalize();
			const a = dot(d, d);
			const b = dot(o, d).mul(2);
			const r2 = sphereRadius.mul(sphereRadius);
			const c = dot(o, o).sub(r2);
			const disc = b.mul(b).sub(a.mul(4).mul(c));
			const t = b
				.negate()
				.add(sqrt(disc.max(0)))
				.div(a.mul(2));
			const exit = entryLocal.add(d.mul(t));
			const normalOut = exit.sub(sphereCenter).normalize();
			const cosI = dot(d, normalOut).max(0).min(1);
			const sinT2 = ior.mul(ior).mul(float(1).sub(cosI.mul(cosI)));
			const radialOk = o.length().sub(sphereRadius).abs().lessThan(sphereRadius.mul(0.05));
			const valid = radialOk
				.and(dot(o, d).lessThan(0))
				.and(disc.greaterThanEqual(0))
				.and(c.lessThanEqual(r2.mul(0.02)))
				.and(t.greaterThan(0))
				.and(cosI.greaterThan(0))
				.and(sinT2.lessThan(1));
			const cosT = sqrt(float(1).sub(sinT2).max(0));
			const tangential = d.sub(normalOut.mul(cosI));
			const direction = tangential.mul(ior).add(normalOut.mul(cosT)).normalize();
			const transmission = float(1).sub(fresnelNode(cosI, ior, float(1)));
			return {
				offset: exit.sub(entryLocal),
				distance: t,
				normal: normalOut,
				direction,
				transmission,
				tir: float(0),
				valid,
			};
		}
		const absN = normalLocal.abs();
		const useX = absN.x.greaterThanEqual(absN.y).and(absN.x.greaterThanEqual(absN.z));
		const useY = absN.y.greaterThanEqual(absN.z);
		const faceX = select(normalLocal.x.greaterThanEqual(0), int(0), int(1));
		const faceY = select(normalLocal.y.greaterThanEqual(0), int(2), int(3));
		const faceZ = select(normalLocal.z.greaterThanEqual(0), int(4), int(5));
		const face: TslNode = select(useX, faceX, select(useY, faceY, faceZ));
		const rel = entryLocal.sub(center);
		const sx = select(normalLocal.x.greaterThanEqual(0), 1, -1);
		const sy = select(normalLocal.y.greaterThanEqual(0), 1, -1);
		const sz = select(normalLocal.z.greaterThanEqual(0), 1, -1);
		const u = select(
			useX,
			rel.z.div(half.z).mul(sx),
			select(useY, rel.x.div(half.x), rel.x.div(half.x).mul(sz).negate()),
		);
		const v = select(
			useX,
			rel.y.div(half.y),
			select(useY, rel.z.div(half.z).mul(sy).negate(), rel.y.div(half.y)),
		);
		const uv = vec2(u, v).mul(0.5).add(0.5).clamp(0, 1);
		const patchRes = table.patchRes;
		const cellX = int(floor(uv.x.mul(patchRes)).clamp(0, patchRes - 1));
		const cellY = int(floor(uv.y.mul(patchRes)).clamp(0, patchRes - 1));
		const lookupValue = textureLoad(
			lookupNode,
			ivec2(cellX, int(face.mul(patchRes)).add(cellY)),
			int(0),
		).x;
		const patchFloat = floor(lookupValue.add(0.5));
		const lookupValid = patchFloat.greaterThanEqual(0).and(patchFloat.lessThan(table.patchCount));
		const patch = int(patchFloat.clamp(0, table.patchCount - 1));

		const res = table.directionFaceRes;
		const intervals = res - 1;
		const dir = cubeDirectionNode(directionLocal, res);
		const r00 = dir.face
			.mul(res * res)
			.add(dir.iy.mul(res))
			.add(dir.ix);
		const r10 = r00.add(1);
		const r01 = r00.add(res);
		const r11 = r01.add(1);
		const nodeBase = patch.mul(5);
		const loadNode = (row: TslNode) => ({
			t0: textureLoad(tableNode, ivec2(nodeBase, row), int(0)),
			t1: textureLoad(tableNode, ivec2(nodeBase.add(1), row), int(0)),
			t2: textureLoad(tableNode, ivec2(nodeBase.add(2), row), int(0)),
			t3: textureLoad(tableNode, ivec2(nodeBase.add(3), row), int(0)),
			t4: textureLoad(tableNode, ivec2(nodeBase.add(4), row), int(0)),
		});
		const k00 = loadNode(r00);
		const k10 = loadNode(r10);
		const k01 = loadNode(r01);
		const k11 = loadNode(r11);

		const supportRow = dir.face
			.mul(intervals * intervals)
			.add(dir.iy.mul(intervals))
			.add(dir.ix);
		const supportValue = textureLoad(supportNode, ivec2(patch, supportRow), int(0)).x;
		const supportValid = supportValue.greaterThan(0.0);

		const f00 = k00.t4.z;
		const f10 = k10.t4.z;
		const f01 = k01.t4.z;
		const f11 = k11.t4.z;
		const nodesValid = f00
			.greaterThan(0.5)
			.and(f10.greaterThan(0.5))
			.and(f01.greaterThan(0.5))
			.and(f11.greaterThan(0.5));
		const branchesEqual = k00.t4.w
			.sub(k10.t4.w)
			.abs()
			.lessThan(0.5)
			.and(k00.t4.w.sub(k01.t4.w).abs().lessThan(0.5))
			.and(k00.t4.w.sub(k11.t4.w).abs().lessThan(0.5));
		const tirsEqual = f00
			.sub(f10)
			.abs()
			.lessThan(0.5)
			.and(f00.sub(f01).abs().lessThan(0.5))
			.and(f00.sub(f11).abs().lessThan(0.5));
		const baseValid = lookupValid
			.and(supportValid)
			.and(nodesValid)
			.and(branchesEqual)
			.and(tirsEqual);

		// Affine entry-position model: metadata row stores each patch representative.
		const meta = textureLoad(tableNode, ivec2(nodeBase, int(table.directionCount)), int(0));
		// The affine entry model is expressed in the ENTRY patch face plane,
		// not the direction cube face used for directional interpolation.
		const faceF = float(face);
		const useXFace = faceF.lessThan(1.5);
		const useYFace = faceF.greaterThan(1.5).and(faceF.lessThan(3.5));
		const pA = select(useXFace, entryLocal.z, entryLocal.x);
		const pB = select(useXFace, entryLocal.y, select(useYFace, entryLocal.z, entryLocal.y));
		const rA = select(useXFace, meta.z, meta.x);
		const rB = select(useXFace, meta.y, select(useYFace, meta.z, meta.y));
		const da = pA.sub(rA);
		const db = pB.sub(rB);

		const evalNode = (node: ReturnType<typeof loadNode>) => {
			const offset = node.t0.xyz
				.add(node.t2.xyz.mul(da))
				.add(vec3(node.t2.w, node.t3.x, node.t3.y).mul(db));
			const baseNormal = octDecodeNode(node.t1.x, node.t1.y);
			const up = select(baseNormal.z.abs().lessThan(0.9), vec3(0, 0, 1), vec3(1, 0, 0));
			const tangent = crossNode(up, baseNormal).normalize();
			const bitangent = crossNode(baseNormal, tangent);
			const alpha = node.t3.z.mul(da).add(node.t3.w.mul(db));
			const beta = node.t4.x.mul(da).add(node.t4.y.mul(db));
			const normal = baseNormal.add(tangent.mul(alpha)).add(bitangent.mul(beta)).normalize();
			return {
				offset,
				normal,
				internal: octDecodeNode(node.t1.z, node.t1.w),
			};
		};
		const e00 = evalNode(k00);
		const e10 = evalNode(k10);
		const e01 = evalNode(k01);
		const e11 = evalNode(k11);

		const w00 = float(1).sub(dir.fx).mul(float(1).sub(dir.fy));
		const w10 = dir.fx.mul(float(1).sub(dir.fy));
		const w01 = float(1).sub(dir.fx).mul(dir.fy);
		const w11 = dir.fx.mul(dir.fy);
		const offset = e00.offset
			.mul(w00)
			.add(e10.offset.mul(w10))
			.add(e01.offset.mul(w01))
			.add(e11.offset.mul(w11));
		const normal = e00.normal
			.mul(w00)
			.add(e10.normal.mul(w10))
			.add(e01.normal.mul(w01))
			.add(e11.normal.mul(w11))
			.normalize();
		const blendedInternal = e00.internal
			.mul(w00)
			.add(e10.internal.mul(w10))
			.add(e01.internal.mul(w01))
			.add(e11.internal.mul(w11));
		const tir = floor(f00.mul(0.5));
		const blendedDistance = k00.t0.w
			.mul(w00)
			.add(k10.t0.w.mul(w10))
			.add(k01.t0.w.mul(w01))
			.add(k11.t0.w.mul(w11));
		const distance = select(tir.lessThan(0.5), offset.length(), blendedDistance);
		// Straight paths keep the exact query direction inside the solid;
		// only TIR chains blend the final internal exit direction.
		const queryInternal: TslNode = directionLocal.normalize();
		const internal: TslNode = select(
			tir.lessThan(0.5),
			queryInternal,
			blendedInternal.normalize(),
		) as TslNode;
		const cosI = dot(internal, normal).max(0).min(1);
		const sinT2 = ior.mul(ior).mul(float(1).sub(cosI.mul(cosI)));
		const exitValid = sinT2.lessThan(1);
		const valid = baseValid.and(exitValid);
		const cosT = sqrt(float(1).sub(sinT2).max(0));
		const tangential = internal.sub(normal.mul(cosI));
		const direction = tangential.mul(ior).add(normal.mul(cosT)).normalize();
		const transmission = float(1).sub(fresnelNode(cosI, ior, float(1)));
		return {
			offset,
			distance,
			normal,
			direction,
			transmission,
			tir,
			valid,
		};
	};

	// Orthographic cameras have no finite eye point: use the camera forward
	// direction for every ray and the along-forward depth for path length.
	const ortho = (cameraProjectionMatrix as TslNode).element(3).element(3).equal(1.0);
	const cameraForward = (mat3(cameraWorldMatrix).mul(vec3(0, 0, -1)) as TslNode).normalize();
	const perspectiveWi = positionWorld.sub(cameraPosition).normalize();
	const wi: TslNode = select(ortho, cameraForward, perspectiveWi);
	const insideDistance: TslNode = select(
		ortho,
		dot(positionWorld.sub(cameraPosition), cameraForward).max(0),
		cameraPosition.sub(positionWorld).length(),
	);

	const pLocal = modelWorldMatrixInverse.mul(vec4(positionWorld, 1)).xyz;
	const nLocal = normalGeometry.normalize();
	const nGeomWorld = normalWorldGeometry.normalize();
	const nEntry = normalWorld.normalize();
	const cosI = dot(wi.negate(), nEntry).max(0).min(1);
	const entryFresnel = fresnelNode(cosI, float(1), ior);
	const etaIn = float(1).div(ior);
	const sinT2In = etaIn.mul(etaIn).mul(float(1).sub(cosI.mul(cosI)));
	const cosTIn = sqrt(float(1).sub(sinT2In).max(0));
	const dInWorld = wi
		.mul(etaIn)
		.add(nEntry.mul(etaIn.mul(cosI).sub(cosTIn)))
		.normalize();
	const dInLocal = (mat3(modelWorldMatrixInverse).mul(dInWorld) as TslNode).normalize();
	const frontTable = sampleTable(pLocal, nLocal, dInLocal);
	const exitLocalFront = pLocal.add(frontTable.offset);
	const exitWorldFront = modelWorldMatrix.mul(vec4(exitLocalFront, 1)).xyz;
	const exitDirWorldFront = (
		mat3(modelWorldMatrix).mul(frontTable.direction) as TslNode
	).normalize();
	const distanceScaleFront = (mat3(modelWorldMatrix).mul(dInLocal) as TslNode).length();
	const attenuationFront = exp(sigma.negate().mul(frontTable.distance.mul(distanceScaleFront)));
	const transmittedFront = radiance(exitWorldFront, exitDirWorldFront, false)
		.mul(frontTable.transmission)
		.mul(attenuationFront)
		.mul(float(1).sub(entryFresnel));
	const reflectedFront = radiance(positionWorld, wi.reflect(nEntry), true).mul(entryFresnel);
	const frontColor = reflectedFront.add(transmittedFront);

	const cosIOut = dot(wi, nGeomWorld).max(0).min(1);
	const etaOut = ior;
	const sinT2Out = etaOut.mul(etaOut).mul(float(1).sub(cosIOut.mul(cosIOut)));
	const tir = sinT2Out.greaterThanEqual(1);
	const cosTOut = sqrt(float(1).sub(sinT2Out).max(0));
	const dOutWorld = wi
		.mul(etaOut)
		.add(nGeomWorld.negate().mul(etaOut.mul(cosIOut).sub(cosTOut)))
		.normalize();
	const exitFresnel = fresnelNode(cosIOut, ior, float(1));
	const attenuationInside = exp(sigma.negate().mul(insideDistance));
	const transmittedBack = radiance(positionWorld, dOutWorld, false)
		.mul(attenuationInside)
		.mul(float(1).sub(exitFresnel));
	const dReflectWorld = wi.reflect(nGeomWorld).normalize();
	const reflectedBack = radiance(positionWorld, dReflectWorld, true)
		.mul(attenuationInside)
		.mul(exitFresnel);
	const dReflectLocal = (mat3(modelWorldMatrixInverse).mul(dReflectWorld) as TslNode).normalize();
	const tirTable = sampleTable(pLocal, nLocal, dReflectLocal);
	const exitWorldTir = modelWorldMatrix.mul(vec4(pLocal.add(tirTable.offset), 1)).xyz;
	const exitDirWorldTir = (mat3(modelWorldMatrix).mul(tirTable.direction) as TslNode).normalize();
	const distanceScaleTir = (mat3(modelWorldMatrix).mul(dReflectLocal) as TslNode).length();
	const attenuationTir = exp(sigma.negate().mul(tirTable.distance.mul(distanceScaleTir)));
	const transmittedTir = radiance(exitWorldTir, exitDirWorldTir, false)
		.mul(tirTable.transmission)
		.mul(attenuationTir)
		.mul(attenuationInside);
	const tirFallback = radiance(
		positionWorld.add(dReflectWorld.mul(nominalThickness)),
		dReflectWorld,
		false,
	).mul(attenuationInside);
	const tirResolved = select(tirTable.valid, transmittedTir, tirFallback);
	const backColor = select(tir, tirResolved, transmittedBack.add(reflectedBack));

	const fallbackPoint = positionWorld.add(dInWorld.mul(nominalThickness));
	const fallback = radiance(fallbackPoint, dInWorld, false)
		.mul(exp(sigma.negate().mul(nominalThickness)))
		.mul(float(1).sub(entryFresnel));
	const frontResolved = select(frontTable.valid, frontColor, fallback);
	const color = select(frontFacing, frontResolved, backColor);

	const material = new MeshBasicNodeMaterial();
	material.name = 'biskiq.optical-solid.navigation';
	material.side = DoubleSide;
	// The screen-space fallback samples the opaque scene. Draw in the
	// transparent pass so the glass itself is not in that texture, while still
	// writing depth for the settled G3 tile's ownership test.
	material.transparent = true;
	material.depthWrite = original.depthWrite;
	material.depthTest = original.depthTest;
	material.toneMapped = original.toneMapped;
	material.fog = (original as Material & { fog?: boolean }).fog ?? true;
	material.clippingPlanes = original.clippingPlanes;
	const source = original as Material & { maskNode?: unknown; maskShadowNode?: unknown };
	const target = material as Material & { maskNode?: unknown; maskShadowNode?: unknown };
	target.maskNode = source.maskNode;
	target.maskShadowNode = source.maskShadowNode;
	material.colorNode = color;
	const exact = exactSurfaceOf(original);
	if (exact !== null) {
		// The exact surface draws one layer with its own facing; two passes would repeat it.
		material.forceSinglePass = true;
		applyExactSurface(material, exact);
	}
	material.userData.biskiqOpticalSolid = medium;
	material.userData.biskiqCaptureQuiet = { kind: 'hide', authored: original };
	const labels = [...table.labels, 'solid-navigation-raster', 'solid-navigation-transparent-pass'];
	if (table.stats.refusedNodes > 0 || table.stats.refusedIntervals > 0)
		labels.push('solid-navigation-cell-fallback');
	material.userData.biskiqSolidNavigation = {
		table: table.key,
		labels,
		patchCount: table.patchCount,
		patchRes: table.patchRes,
		directionFaceRes: table.directionFaceRes,
		directionCount: table.directionCount,
		analytic: table.analytic?.kind ?? null,
		lookupWidth: table.patchRes,
		lookupHeight: 6 * table.patchRes,
		supportWidth: table.patchCount,
		supportHeight: 6 * (table.directionFaceRes - 1) ** 2,
		tableWidth: table.patchCount * 5,
		tableHeight: table.directionCount + 1,
		bytes: table.bytes,
		cpuBytes: table.cpuBytes,
		gpuBytes: table.gpuBytes,
		scratchBytes: table.scratchBytes,
		transferBytes: table.transferBytes,
	};

	let unsubscribe: (() => void) | null = null;
	let disposed = false;
	const applyPlacement = (placement: ReflectionPlacement | null): void => {
		if (placement === null) {
			localActive.value = 0;
			return;
		}
		const box = placement.box;
		localCenter.value.set(box.center[0], box.center[1], box.center[2]);
		localHalf.value.set(box.halfExtents[0], box.halfExtents[1], box.halfExtents[2]);
		localAxisX.value.set(box.axisX[0], 0, box.axisX[1]);
		localAxisZ.value.set(box.axisZ[0], 0, box.axisZ[1]);
		const ox = placement.origin[0] - box.center[0];
		const oy = placement.origin[1] - box.center[1];
		const oz = placement.origin[2] - box.center[2];
		localOrigin.value.set(
			ox * box.axisX[0] + oz * box.axisX[1],
			oy,
			ox * box.axisZ[0] + oz * box.axisZ[1],
		);
		localActive.value = 1;
	};

	return {
		material,
		labels,
		sampleTable,
		setReflection(binding) {
			unsubscribe?.();
			unsubscribe = null;
			if (binding === null) {
				reflectionActive.value = 0;
				localActive.value = 0;
				return;
			}
			unsubscribe = binding.subscribe((installed) => {
				if (installed === null) {
					reflectionActive.value = 0;
					localActive.value = 0;
					return;
				}
				for (const node of pmremNodes) node.value = installed.texture;
				reflectionActive.value = 1;
				applyPlacement(installed.local ?? null);
			});
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			unsubscribe?.();
			unsubscribe = null;
			for (const face of placeholder.image as DataTexture[]) face.dispose();
			placeholder.dispose();
			material.dispose();
		},
	};
}
