import { Box3, BoxGeometry, DoubleSide, InstancedMesh, Mesh, Scene, type Object3D } from 'three';
import { frontFacing, positionView, uniform, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { OccupiedBounds } from './sampling';
import { applyExactSphere, exactSphereScale } from '../resources/exact-sphere-surface';
import { participants, type SourceMaterial } from './participants';

/** Only the registered LF3 as-built geometry enters this pass. This scene borrows
 * geometry and settled coverage textures, and owns just the visibility materials. */
export function createVisibilityScene(roots: readonly Object3D[]) {
	const world = new Scene();
	const materials = new Map<SourceMaterial, MeshBasicNodeMaterial>();
	const bounds = new Box3();
	const range = uniform(1);
	const hit = vec4(positionView.length().div(range), frontFacing.toFloat(), 1, 1);
	const uncertainBoxes: BoxGeometry[] = [];
	const surfaceCandidates = new WeakSet<Object3D>();
	const conservative = new MeshBasicNodeMaterial({ side: DoubleSide });
	conservative.outputNode = hit;
	conservative.toneMapped = false;

	function materialFor(source: SourceMaterial): MeshBasicNodeMaterial {
		const existing = materials.get(source);
		if (existing !== undefined) return existing;
		const material = new MeshBasicNodeMaterial({
			side: DoubleSide,
			forceSinglePass: true,
			map: source.map,
			alphaMap: source.alphaMap,
			alphaTest: source.alphaTest,
			opacity: source.opacity,
			vertexColors: source.vertexColors,
		});
		material.visible = source.visible && !source.isShadowMaterial;
		material.colorNode = source.colorNode ?? null;
		material.opacityNode = source.opacityNode ?? null;
		material.alphaTestNode = source.alphaTestNode ?? null;
		material.outputNode = hit;
		material.toneMapped = false;
		const sphere = exactSphereScale(source);
		if (sphere !== null) applyExactSphere(material, sphere);
		materials.set(source, material);
		return material;
	}

	for (const { mesh, source, uncertain } of participants(roots)) {
		const box = new Box3().setFromObject(mesh);
		if (box.isEmpty()) continue;
		bounds.union(box);
		if (!(mesh as InstancedMesh).isInstancedMesh) surfaceCandidates.add(mesh);
		if (uncertain) {
			// Affects only directions through the unqualified participant's
			// bounds. The proxy never certifies an escape through unknown alpha.
			const bounds = box.clone().expandByScalar(0.002);
			const extent = bounds.max.clone().sub(bounds.min);
			const geometry = new BoxGeometry(extent.x, extent.y, extent.z);
			uncertainBoxes.push(geometry);
			const proxy = new Mesh(geometry, conservative);
			proxy.position.copy(bounds.min).addScaledVector(extent, 0.5);
			world.add(proxy);
			continue;
		}
		const converted = source.map(materialFor);
		const instanced = mesh as InstancedMesh;
		const drawMaterials = Array.isArray(mesh.material) ? converted : converted[0]!;
		const proxy = instanced.isInstancedMesh
			? new InstancedMesh(mesh.geometry, drawMaterials, instanced.count)
			: new Mesh(mesh.geometry, drawMaterials);
		if (proxy instanceof InstancedMesh) {
			proxy.instanceMatrix = instanced.instanceMatrix;
			proxy.instanceColor = instanced.instanceColor;
		}
		proxy.matrix.copy(mesh.matrixWorld);
		proxy.matrixAutoUpdate = false;
		proxy.frustumCulled = false;
		world.add(proxy);
	}

	const occupied: OccupiedBounds | null = bounds.isEmpty()
		? null
		: {
				min: [bounds.min.x, bounds.min.y, bounds.min.z],
				max: [bounds.max.x, bounds.max.y, bounds.max.z],
			};
	return {
		world,
		occupied,
		uncertainParticipants: uncertainBoxes.length,
		surfaceCandidates,
		setRange(far: number) {
			range.value = far;
		},
		dispose() {
			world.clear();
			conservative.dispose();
			for (const geometry of uncertainBoxes) geometry.dispose();
			for (const material of materials.values()) material.dispose();
			materials.clear();
		},
	};
}
