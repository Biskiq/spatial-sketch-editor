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
	mod,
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

function cubeDirectionNode(d: TslNode, faceRes: number): TslNode {
	const absD = d.abs();
	const useX = absD.x.greaterThanEqual(absD.y).and(absD.x.greaterThanEqual(absD.z));
	const useY = absD.y.greaterThanEqual(absD.z);
	const faceX = select(d.x.greaterThanEqual(0), 0, 1);
	const faceY = select(d.y.greaterThanEqual(0), 2, 3);
	const faceZ = select(d.z.greaterThanEqual(0), 4, 5);
	const face: TslNode = select(useX, int(faceX), select(useY, int(faceY), int(faceZ)));
	const sx = select(d.x.greaterThanEqual(0), 1, -1);
	const sy = select(d.y.greaterThanEqual(0), 1, -1);
	const sz = select(d.z.greaterThanEqual(0), 1, -1);
	const u: TslNode = select(
		useX,
		d.z.mul(sx),
		select(useY, d.x, d.x.mul(sz).negate()),
	);
	const v: TslNode = select(useX, d.y, select(useY, d.z.mul(sy).negate(), d.y));
	const uv: TslNode = vec2(u, v).mul(0.5).add(0.5).clamp(0, 1);
	const ix = int((uv.x as TslNode).mul(faceRes).floor().clamp(0, faceRes - 1));
	const iy = int((uv.y as TslNode).mul(faceRes).floor().clamp(0, faceRes - 1));
	return face.mul(faceRes ** 2).add(iy.mul(faceRes)).add(ix);
}

function octDecodeNode(u: TslNode, v: TslNode): TslNode {
	const f = vec2(u, v).mul(2).sub(1);
	const nz = float(1).sub(f.x.abs()).sub(f.y.abs());
	const t = nz.negate().max(0);
	const nx = f.x.add(select(f.x.greaterThanEqual(0), t.negate(), t));
	const ny = f.y.add(select(f.y.greaterThanEqual(0), t.negate(), t));
	return vec3(nx, ny, nz).normalize();
}

function fresnelNode(cosI: TslNode, n1: TslNode, n2: TslNode): TslNode {
	const eta = n1.div(n2);
	const sinT2 = eta.mul(eta).mul(float(1).sub(cosI.mul(cosI)));
	const cosT = sqrt(float(1).sub(sinT2).max(0));
	const rs = n1.mul(cosI).sub(n2.mul(cosT)).div(n1.mul(cosI).add(n2.mul(cosT)));
	const rp = n2.mul(cosI).sub(n1.mul(cosT)).div(n2.mul(cosI).add(n1.mul(cosT)));
	return select(
		sinT2.greaterThanEqual(1),
		1,
		rs.mul(rs).add(rp.mul(rp)).mul(0.5),
	);
}

export type SolidNavigationTableTextures = {
	readonly lookup: DataTexture;
	readonly table: DataTexture;
	dispose(): void;
};

/**
 * One pair of GPU textures per table, shared by every compatible occurrence.
 * The stage owns them; a material never disposes a table it does not own.
 */
export function createSolidNavigationTableTextures(
	table: SolidExitTable,
): SolidNavigationTableTextures {
	const lookup = new DataTexture(
		table.lookup,
		6 * table.patchRes,
		table.patchRes,
		RedFormat,
		UnsignedByteType,
	);
	lookup.minFilter = lookup.magFilter = NearestFilter;
	lookup.colorSpace = NoColorSpace;
	lookup.needsUpdate = true;
	const values = new DataTexture(
		table.table,
		table.patchCount * 3,
		table.directionCount,
		RGBAFormat,
		FloatType,
	);
	values.minFilter = values.magFilter = NearestFilter;
	values.colorSpace = NoColorSpace;
	values.needsUpdate = true;
	return {
		lookup,
		table: values,
		dispose() {
			lookup.dispose();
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
	const tableNode = texture(textures.table);
	const center = uniform(new Vector3(...table.center));
	const half = uniform(new Vector3(...table.half));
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
		const exitClip = cameraProjectionMatrix
			.mul(cameraViewMatrix)
			.mul(vec4(point, 1));
		const exitNdc = exitClip.xy.div(exitClip.w);
		const exitUv = exitNdc.mul(0.5).add(0.5);
		const fragClip = cameraProjectionMatrix
			.mul(cameraViewMatrix)
			.mul(vec4(positionWorld, 1));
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

	const radiance = (
		point: TslNode,
		direction: TslNode,
		preferPmrem: boolean,
	): TslNode => {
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
				select(
					analytic,
					pmremValue,
					select(screen.valid, screen.sample, vec3(0.04)),
				),
			);
		}
		return select(
			local,
			pmremValue,
			select(
				screen.valid,
				screen.sample,
				select(analytic, pmremValue, vec3(0.04)),
			),
		);
	};

	const tableSample = (entryLocal: TslNode, normalLocal: TslNode, directionLocal: TslNode) => {
		const absN = normalLocal.abs();
		const useX = absN.x.greaterThanEqual(absN.y).and(absN.x.greaterThanEqual(absN.z));
		const useY = absN.y.greaterThanEqual(absN.z);
		const faceX = select(normalLocal.x.greaterThanEqual(0), 0, 1);
		const faceY = select(normalLocal.y.greaterThanEqual(0), 2, 3);
		const faceZ = select(normalLocal.z.greaterThanEqual(0), 4, 5);
		const face = select(useX, faceX, select(useY, faceY, faceZ));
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
		const ix = int(uv.x.mul(table.patchRes).floor().clamp(0, table.patchRes - 1));
		const iy = int(uv.y.mul(table.patchRes).floor().clamp(0, table.patchRes - 1));
		const patch = int(
			textureLoad(
				lookupNode,
				ivec2(int(face.mul(table.patchRes).add(ix)), iy),
				int(0),
			)
				.r.mul(255)
				.round(),
		);
		const row = cubeDirectionNode(directionLocal, table.directionFaceRes);
		const a = textureLoad(tableNode, ivec2(patch.mul(3), row), int(0));
		const b = textureLoad(tableNode, ivec2(patch.mul(3).add(1), row), int(0));
		const c = textureLoad(tableNode, ivec2(patch.mul(3).add(2), row), int(0));
		const meta = c.w;
		return {
			offset: a.xyz,
			distance: a.w,
			normal: octDecodeNode(b.x, b.y),
			direction: octDecodeNode(b.z, b.w),
			transmission: c.xyz,
			valid: mod(meta, 2).greaterThan(0.5),
			tir: floor(meta.div(2)).mod(8),
		};
	};

	const pLocal = modelWorldMatrixInverse.mul(vec4(positionWorld, 1)).xyz;
	const nLocal = normalGeometry.normalize();
	const nGeomWorld = normalWorldGeometry.normalize();
	const nEntry = normalWorld.normalize();
	const wi = positionWorld.sub(cameraPosition).normalize();
	const cosI = dot(wi.negate(), nEntry).max(0);
	const etaIn = float(1).div(ior);
	const sinT2In = etaIn.mul(etaIn).mul(float(1).sub(cosI.mul(cosI)));
	const cosTIn = sqrt(float(1).sub(sinT2In).max(0));
	const dInWorld = wi
		.mul(etaIn)
		.add(nEntry.mul(etaIn.mul(cosI).sub(cosTIn)))
		.normalize();
	const dInLocal = mat3(modelWorldMatrixInverse).mul(dInWorld).normalize();
	const frontTable = tableSample(pLocal, nLocal, dInLocal);
	const exitLocalFront = pLocal.add(frontTable.offset);
	const exitWorldFront = modelWorldMatrix.mul(vec4(exitLocalFront, 1)).xyz;
	const exitDirWorldFront = (mat3(modelWorldMatrix).mul(frontTable.direction) as TslNode).normalize();
	const distanceScaleFront = (mat3(modelWorldMatrix).mul(dInLocal) as TslNode).length();
	const attenuationFront = exp(sigma.negate().mul(frontTable.distance.mul(distanceScaleFront)));
	const entryFresnel = fresnelNode(cosI, float(1), ior);
	const transmittedFront = radiance(exitWorldFront, exitDirWorldFront, false)
		.mul(frontTable.transmission)
		.mul(attenuationFront)
		.mul(float(1).sub(entryFresnel));
	const reflectedFront = radiance(
		positionWorld,
		wi.negate().reflect(nEntry),
		true,
	).mul(entryFresnel);
	const frontColor = reflectedFront.add(transmittedFront);

	const cosIOut = dot(wi, nGeomWorld).max(0);
	const etaOut = ior;
	const sinT2Out = etaOut.mul(etaOut).mul(float(1).sub(cosIOut.mul(cosIOut)));
	const tir = sinT2Out.greaterThanEqual(1);
	const cosTOut = sqrt(float(1).sub(sinT2Out).max(0));
	const dOutWorld = wi
		.mul(etaOut)
		.add(nGeomWorld.negate().mul(etaOut.mul(cosIOut).sub(cosTOut)))
		.normalize();
	const exitFresnel = fresnelNode(cosIOut, ior, float(1));
	const insideDistance = cameraPosition.sub(positionWorld).length();
	const attenuationInside = exp(sigma.negate().mul(insideDistance));
	const transmittedBack = radiance(positionWorld, dOutWorld, false)
		.mul(attenuationInside)
		.mul(float(1).sub(exitFresnel));
	const reflectedBack = radiance(
		positionWorld,
		wi.reflect(nGeomWorld.negate()),
		true,
	).mul(exitFresnel);
	const dReflectWorld = wi.reflect(nGeomWorld.negate()).normalize();
	const dReflectLocal = mat3(modelWorldMatrixInverse).mul(dReflectWorld).normalize();
	const tirTable = tableSample(pLocal, nLocal, dReflectLocal);
	const exitWorldTir = modelWorldMatrix.mul(vec4(pLocal.add(tirTable.offset), 1)).xyz;
	const exitDirWorldTir = (mat3(modelWorldMatrix).mul(tirTable.direction) as TslNode).normalize();
	const distanceScaleTir = (mat3(modelWorldMatrix).mul(dReflectLocal) as TslNode).length();
	const attenuationTir = exp(sigma.negate().mul(tirTable.distance.mul(distanceScaleTir)));
	const transmittedTir = radiance(exitWorldTir, exitDirWorldTir, false)
		.mul(tirTable.transmission)
		.mul(attenuationTir);
	const backColor = select(
		tir,
		transmittedTir,
		transmittedBack.add(reflectedBack),
	);

	const fallbackPoint = positionWorld.add(dInWorld.mul(nominalThickness));
	const fallback = radiance(fallbackPoint, dInWorld, false);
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
	material.userData.biskiqOpticalSolid = medium;
	material.userData.biskiqCaptureQuiet = { kind: 'hide' };
	const labels = [...table.labels, 'solid-navigation-raster', 'solid-navigation-transparent-pass'];
	material.userData.biskiqSolidNavigation = {
		table: table.key,
		labels,
		patchCount: table.patchCount,
		directionFaceRes: table.directionFaceRes,
		directionCount: table.directionCount,
		bytes: table.bytes,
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
