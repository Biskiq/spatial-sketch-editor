/**
 * G2 · this frame's optical receivers, read from the actual scene graph.
 *
 * A receiver is a visible mesh whose material carries a pane surface, or a
 * visible single-material metal at or below the mirror roughness floor. Both are
 * judged on their **evaluated** world triangles by the shared admission module;
 * two coplanar overlapping panes are both refused. The mirror is the single
 * largest qualified metal (the deterministic dominant mirror).
 *
 * ## Refusal order
 *
 * 1. Instancing: one `InstancedMesh` has one transform per instance, and the
 *    evaluated geometry below reads the mesh's own matrix only. It is refused
 *    (`instanced`) rather than reflected with one instance's plane.
 * 2. Geometry: `evaluatePaneGeometry` refuses a nonplanar or thick occurrence.
 * 3. Coplanar footprint overlap: both panes are refused (`overlapping`).
 * 4. Projected overlap on distinct planes: the primary camera draws one sheet per
 *    pixel, so both panes are refused (`overlapping`, playback-only). V1 keeps
 *    the physical sheets; G3 owns multi-interface traversal.
 *
 * A refused pane keeps its authored opaque response and a stable reason; it is
 * never silently hidden. `rasterShadow` records whether the scene lights a
 * shadow-casting raster source (anything but an Area, whose settled term D1
 * owns). The raster shadow path cannot transmit a sheet, so the frame stage
 * labels every admitted pane in such a scene instead of claiming transmission.
 *
 * ## Camera visibility (M1)
 *
 * A receiver the camera cannot see is not admitted at all. A wholly off-screen
 * mirror or pane would otherwise take one of the limited playback reflection
 * slots and pay for a surface-sized pass that no pixel samples. The test is a
 * conservative world bounding-sphere test against the camera frustum: a sphere
 * that only touches the frame is still eligible, and a non-finite projection
 * leaves every receiver eligible. Off-screen receivers are counted, not refused:
 * they keep their authored response and report no unsupported-optics reason.
 *
 * The frustum reads the camera's **declared clip convention** — the WebGL
 * `[-w, w]` depth range, the WebGPU `[0, w]` range and the reversed-depth flag —
 * so the near and far planes match the projection the backend actually draws.
 * The side planes are convention-independent. A camera realized for the observed
 * backend carries the matching convention; a camera without one keeps the
 * renderer-neutral WebGL default.
 */
import { Frustum, Mesh, Sphere, type Camera, type Material, type Object3D } from 'three';
import {
	evaluatePaneGeometry,
	findPaneOverlaps,
	projectedPaneOverlap,
	type PaneAdmission,
	type PaneQualified,
} from './pane-admission';
import { worldTriangles } from './pane-geometry';
import { orientToward, type Plane, type Vec3 } from './mirror-geometry';
import { MIRROR_MAX_ROUGHNESS, MIRROR_MIN_METALNESS } from './mirror-geometry';
import type { OpticalPaneSurface } from '../resources/thin-pane-material';
import { paneSurfaceOf } from '../resources/thin-pane-material';

export type PaneReceiver = {
	readonly mesh: Mesh;
	readonly surface: OpticalPaneSurface;
	/** The shared evaluated decision; refused panes stay opaque and labelled. */
	readonly admission: PaneAdmission;
	/** The camera-oriented plane, only for a qualified pane that is not edge-on. */
	readonly plane: Plane | null;
	readonly area: number;
};

export type MirrorReceiver = {
	readonly mesh: Mesh;
	/** The authored material, not the stage's occurrence clone. */
	readonly material: Material;
	readonly plane: Plane;
	readonly area: number;
};

export type OpticalReceivers = {
	/** Every visible pane candidate, admitted or refused. */
	readonly panes: readonly PaneReceiver[];
	readonly mirror: MirrorReceiver | null;
	/** Qualified surfaces this frame cannot draw exactly; never silent. */
	readonly unsupported: readonly string[];
	/** A raster light owns a shadow map this frame; its path cannot transmit. */
	readonly rasterShadow: boolean;
	/** Wholly off-screen receivers this frame; they take no pass slot. */
	readonly offscreen: readonly string[];
};

type Candidate = {
	mesh: Mesh;
	surface: OpticalPaneSurface;
	admission: PaneAdmission;
};

type MirrorCandidate = { mesh: Mesh; material: Material; plane: Plane; area: number };

/**
 * The camera frustum, or null when the projection is not usable. A null frustum
 * keeps every receiver eligible: the test may only remove a receiver it can
 * prove is wholly outside the frame.
 */
function cameraFrustum(camera: Camera): Frustum | null {
	const viewProjection = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
	if (!viewProjection.elements.every(Number.isFinite)) return null;
	return new Frustum().setFromProjectionMatrix(
		viewProjection,
		camera.coordinateSystem,
		camera.reversedDepth === true,
	);
}

/**
 * Whether the camera can see any part of the mesh. The evaluated geometry's
 * bounding sphere is expanded by the object's world matrix; a mesh without a
 * usable sphere stays eligible, because the answer must never hide a visible
 * receiver. `updateWorldMatrix` keeps the test correct when discovery runs
 * before the renderer's own matrix pass.
 */
function cameraVisible(object: Mesh, frustum: Frustum | null): boolean {
	if (frustum === null) return true;
	object.updateWorldMatrix(true, false);
	if (object.geometry.boundingSphere === null) object.geometry.computeBoundingSphere();
	const local = object.geometry.boundingSphere;
	if (local === null) return true;
	const world = new Sphere().copy(local).applyMatrix4(object.matrixWorld);
	if (![world.center.x, world.center.y, world.center.z, world.radius].every(Number.isFinite))
		return true;
	return frustum.intersectsSphere(world);
}

function collectCandidates(
	root: Object3D,
	viewer: Vec3,
	frustum: Frustum | null,
	unsupported: string[],
	offscreen: string[],
): { candidates: Candidate[]; mirrors: MirrorCandidate[]; rasterShadow: boolean } {
	const candidates: Candidate[] = [];
	const mirrors: MirrorCandidate[] = [];
	let rasterShadow = false;
	root.traverseVisible((object) => {
		const light = object as Object3D & {
			isLight?: boolean;
			isRectAreaLight?: boolean;
			castShadow?: boolean;
		};
		// An Area's raster preview is replaced by D1's settled term, which already
		// carries the sheet. Every other shadow-casting raster source is a straight
		// opaque segment and is labelled by the stage.
		if (light.isLight === true && light.castShadow === true && light.isRectAreaLight !== true)
			rasterShadow = true;
		if (!(object instanceof Mesh)) return;
		if (Array.isArray(object.material)) {
			// A pane drawn as one group of a multi-material mesh has no single
			// occurrence surface for the stage to bind. The shared admission names
			// the same reason the producer emits, so V1 and D1 agree.
			if (object.material.some((material) => paneSurfaceOf(material) !== null))
				unsupported.push(`pane-multi-material:${object.uuid}`);
			return;
		}
		const material = object.material as Material;
		const surface = paneSurfaceOf(material);
		if (surface) {
			// Per-instance transforms are not part of the evaluated geometry, so an
			// instanced occurrence would be admitted with the mesh's plane even when
			// its instances are not coplanar. Refuse it with a stable reason.
			if ((object as Mesh & { isInstancedMesh?: boolean }).isInstancedMesh === true) {
				unsupported.push(`pane-instanced:${object.uuid}`);
				return;
			}
			// A wholly off-screen pane cannot contribute a pixel. Skip it before the
			// reflection cap so a visible pane keeps the slot.
			if (!cameraVisible(object, frustum)) {
				offscreen.push(`pane-offscreen:${object.uuid}`);
				return;
			}
			const world = worldTriangles(object);
			const admission = world
				? evaluatePaneGeometry(world.points, world.triangles)
				: ({ status: 'refused', reason: 'nonplanar' } as const);
			if (admission.status === 'refused')
				unsupported.push(`pane-${admission.reason}:${object.uuid}`);
			candidates.push({ mesh: object, surface, admission });
			return;
		}
		// The store builds Three's classic materials; the renderer maps them to its
		// node implementation. Read the authored metal parameters, then convert at
		// bind time with the same `prepareReflectionMaterial` the local reflection
		// path uses. Testing `instanceof MeshStandardNodeMaterial` here would skip
		// every store-built mirror, which is the production case.
		const metal = material as Material & {
			metalness?: number;
			roughness?: number;
			transparent?: boolean;
			wireframe?: boolean;
		};
		if (typeof metal.metalness !== 'number' || metal.metalness < MIRROR_MIN_METALNESS) return;
		if (typeof metal.roughness !== 'number' || metal.roughness > MIRROR_MAX_ROUGHNESS) return;
		if (metal.transparent || metal.wireframe) return;
		// Only a mirror the camera can see may own the one dominant-mirror pass.
		// A smaller on-screen mirror then becomes dominant instead of a larger
		// off-screen one paying for a pass no pixel samples.
		if (!cameraVisible(object, frustum)) {
			offscreen.push(`mirror-offscreen:${object.uuid}`);
			return;
		}
		const world = worldTriangles(object);
		const admission = world
			? evaluatePaneGeometry(world.points, world.triangles)
			: ({ status: 'refused', reason: 'nonplanar' } as const);
		if (admission.status !== 'qualified') {
			unsupported.push(`nonplanar-mirror:${object.uuid}`);
			return;
		}
		const oriented = orientToward(
			{
				normal: [...admission.plane.normal] as Vec3,
				constant: admission.plane.constant,
			},
			viewer,
		);
		if (oriented === null) return;
		mirrors.push({ mesh: object, material, plane: oriented, area: admission.area });
	});
	return { candidates, mirrors, rasterShadow };
}

/** Both panes on one plane with overlapping footprints: no sheet is admitted. */
function refuseCoplanarOverlaps(candidates: Candidate[], unsupported: string[]): void {
	const qualified = candidates
		.map((candidate, index) => ({ candidate, index }))
		.filter((entry) => entry.candidate.admission.status === 'qualified') as {
		candidate: { admission: PaneQualified };
		index: number;
	}[];
	const overlaps = findPaneOverlaps(qualified.map((entry) => entry.candidate.admission));
	for (const [position, entry] of qualified.entries()) {
		if (!overlaps.has(position)) continue;
		const target = candidates[entry.index]!;
		target.admission = { status: 'refused', reason: 'overlapping' };
		unsupported.push(`pane-overlapping:${target.mesh.uuid}`);
	}
}

/**
 * The primary camera sees one sheet per pixel. Two distinct-plane panes whose
 * projections overlap would hide the far pane's attenuation, so playback refuses
 * both: a labelled opaque fallback, never a silent single-sheet transmission
 * where V1 crosses two interfaces. G3 owns the multi-interface path.
 */
function refuseProjectedOverlaps(
	candidates: Candidate[],
	camera: Camera,
	unsupported: string[],
): void {
	camera.updateMatrixWorld();
	const viewProjection = camera.projectionMatrix
		.clone()
		.multiply(camera.matrixWorldInverse).elements;
	const projected = candidates
		.map((candidate, index) => ({ candidate, index }))
		.filter((entry) => entry.candidate.admission.status === 'qualified') as {
		candidate: { admission: PaneQualified };
		index: number;
	}[];
	for (let i = 0; i < projected.length; i += 1) {
		for (let j = i + 1; j < projected.length; j += 1) {
			const left = projected[i]!;
			const right = projected[j]!;
			if (
				!projectedPaneOverlap(viewProjection, left.candidate.admission, right.candidate.admission)
			)
				continue;
			for (const entry of [left, right]) {
				const target = candidates[entry.index]!;
				if (target.admission.status !== 'qualified') continue;
				target.admission = { status: 'refused', reason: 'overlapping' };
				unsupported.push(`pane-overlapping-view:${target.mesh.uuid}`);
			}
		}
	}
}

/** Orient each admitted plane toward the viewer, or report an edge-on pane. */
function orientPanes(candidates: Candidate[], viewer: Vec3, unsupported: string[]): PaneReceiver[] {
	return candidates.map((candidate) => {
		if (candidate.admission.status !== 'qualified') return { ...candidate, plane: null, area: 0 };
		const oriented = orientToward(
			{
				normal: [...candidate.admission.plane.normal] as Vec3,
				constant: candidate.admission.plane.constant,
			},
			viewer,
		);
		if (oriented === null) {
			unsupported.push(`edge-on-pane:${candidate.mesh.uuid}`);
			return { ...candidate, plane: null, area: 0 };
		}
		return { ...candidate, plane: oriented, area: candidate.admission.area };
	});
}

export function discoverOpticalReceivers(root: Object3D, camera: Camera): OpticalReceivers {
	const unsupported: string[] = [];
	const offscreen: string[] = [];
	camera.updateMatrixWorld();
	const viewer = camera.position.toArray() as Vec3;
	const frustum = cameraFrustum(camera);
	const { candidates, mirrors, rasterShadow } = collectCandidates(
		root,
		viewer,
		frustum,
		unsupported,
		offscreen,
	);
	refuseCoplanarOverlaps(candidates, unsupported);
	refuseProjectedOverlaps(candidates, camera, unsupported);
	const panes = orientPanes(candidates, viewer, unsupported);
	panes.sort((a, b) => b.area - a.area);
	mirrors.sort((a, b) => b.area - a.area);
	// A single dominant planar mirror owns the deterministic pass. Every other
	// polished metal keeps the local reflection its material already carries.
	return {
		panes,
		mirror: mirrors[0] ?? null,
		unsupported,
		rasterShadow,
		offscreen,
	};
}
