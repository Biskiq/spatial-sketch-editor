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
 */
import { Mesh, type Camera, type Material, type Object3D } from 'three';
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
};

type Candidate = {
	mesh: Mesh;
	surface: OpticalPaneSurface;
	admission: PaneAdmission;
};

type MirrorCandidate = { mesh: Mesh; material: Material; plane: Plane; area: number };

function collectCandidates(
	root: Object3D,
	viewer: Vec3,
	unsupported: string[],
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
	const viewer = camera.position.toArray() as Vec3;
	const { candidates, mirrors, rasterShadow } = collectCandidates(root, viewer, unsupported);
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
	};
}
