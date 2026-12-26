/**
 * LF3 · Accepted receiver scan.
 *
 * The producer scores only receivers that are actually admitted on the canvas:
 * visible standard materials with a local-eligible resolved surface. The scan
 * uses the runtime material, not the authored descriptor, because a texture
 * plan or a mapped roughness can change eligibility. Bounds of every visible
 * participant are returned for capture-origin clearance and far-plane choice.
 */
import { Box3, Mesh, type Material, type Object3D } from 'three';

import { MeshStandardNodeMaterial } from 'three/webgpu';
import { physicalMaterial, type SourceMaterial } from '../skylight/participants';
import {
	admitsLocalReflection,
	type LocalReflectionSurface,
} from '../resources/reflection-material';
import {
	localBoxContainsBounds,
	type LocalBounds3,
	type LocalReflectionRoom,
} from './local-reflection-geometry';

export type ReceiverScan = {
	readonly areas: readonly { readonly roomId: string; readonly area: number }[];
	readonly bounds: readonly LocalBounds3[];
	readonly occupiedBounds: readonly LocalBounds3[];
};

/** Visible through every ancestor, so a hidden host contributes nothing. */
function visibleInWorld(object: Object3D): boolean {
	let current: Object3D | null = object;
	while (current !== null) {
		if (!current.visible) return false;
		current = current.parent;
	}
	return true;
}

/** The runtime surface the material shades with, or null when it has no PBR lobes. */
function runtimeSurfaceOf(material: Material): LocalReflectionSurface | null {
	const candidate = material as Material & {
		metalness?: number;
		roughness?: number;
		roughnessMap?: unknown;
		roughnessNode?: unknown;
		wireframe?: boolean;
		transparent?: boolean;
		transmission?: number;
	};
	if (typeof candidate.metalness !== 'number' || typeof candidate.roughness !== 'number')
		return null;
	const node = material instanceof MeshStandardNodeMaterial;
	const standard =
		material.type === 'MeshStandardMaterial' || material.type === 'MeshPhysicalMaterial';
	if (!node && !standard) return null;
	if (candidate.transparent === true) return null;
	if (candidate.transmission !== undefined && candidate.transmission > 0) return null;
	return {
		metalness: candidate.metalness,
		roughness: candidate.roughness,
		roughnessMapped:
			candidate.roughnessMap !== undefined && candidate.roughnessMap !== null
				? true
				: candidate.roughnessNode !== undefined && candidate.roughnessNode !== null,
		wireframe: candidate.wireframe === true,
	};
}

function aabbSurfaceArea(box: Box3): number {
	const dx = box.max.x - box.min.x;
	const dy = box.max.y - box.min.y;
	const dz = box.max.z - box.min.z;
	return 2 * (dx * dy + dy * dz + dx * dz);
}

function boundsOf(box: Box3): LocalBounds3 {
	return {
		min: [box.min.x, box.min.y, box.min.z],
		max: [box.max.x, box.max.y, box.max.z],
	};
}

export function scanReceivers(
	registrations: readonly { readonly object: Object3D; readonly role?: 'shell' | 'content' }[],
	rooms: readonly LocalReflectionRoom[],
): ReceiverScan {
	const totals = new Map<string, number>();
	const bounds: LocalBounds3[] = [];
	const occupiedBounds: LocalBounds3[] = [];
	for (const registration of registrations) {
		const isContent = registration.role === 'content';
		registration.object.traverse((object) => {
			const mesh = object as Mesh & {
				material?: Material | Material[];
				geometry?: { boundingBox?: Box3 | null; computeBoundingBox?: () => void };
			};
			if (!(mesh as { isMesh?: boolean }).isMesh || !visibleInWorld(mesh)) return;
			const geometry = mesh.geometry;
			if (geometry === undefined) return;
			if (geometry.boundingBox === undefined || geometry.boundingBox === null) {
				geometry.computeBoundingBox?.();
			}
			const box = new Box3().setFromObject(mesh);
			if (box.isEmpty()) return;
			const meshBounds = boundsOf(box);
			bounds.push(meshBounds);
			if (isContent) occupiedBounds.push(meshBounds);
			const materials = Array.isArray(mesh.material)
				? mesh.material
				: mesh.material === undefined
					? []
					: [mesh.material];
			for (const material of materials) {
				// A pane or solid may be shown by a stand-in just now. Were its area to come and
				// go with that, the chosen Room would, and with it every material bound to it.
				const surface = runtimeSurfaceOf(physicalMaterial(material as SourceMaterial));
				if (surface === null || !admitsLocalReflection(surface)) continue;
				// A receiver belongs to a Room only when its whole extent does. A
				// spanning object (a stair through a floor, a counter across a
				// threshold) has no one capture origin that is correct for its pixels.
				const room = rooms.find((candidate) =>
					localBoxContainsBounds(candidate.box, meshBounds, 0.05),
				);
				if (room === undefined) continue;
				totals.set(room.roomId, (totals.get(room.roomId) ?? 0) + aabbSurfaceArea(box));
				break;
			}
		});
	}
	return {
		areas: [...totals].map(([roomId, area]) => ({ roomId, area })),
		bounds,
		occupiedBounds,
	};
}
