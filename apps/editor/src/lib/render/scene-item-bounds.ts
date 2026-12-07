import { Box3, Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { CompiledLayoutGeometry } from '@portfolio/layout-core/geometry';
import type { EntityReflection, LocalBounds3 } from './reflection-bindings';
import type { SceneModelItem, SceneRenderItem } from './resources/scene-render-item';

/** A conservative world AABB for a retained item, or undefined when it has no PBR lobe. */
export function itemBounds(item: SceneRenderItem): LocalBounds3 | undefined {
	if (item.material.kind !== 'standard') return undefined;
	const local = new Box3();
	switch (item.geometry.kind) {
		case 'unit':
			if (item.geometry.shape === 'plane') local.min.set(-0.5, -0.5, 0), local.max.set(0.5, 0.5, 0);
			else if (item.geometry.shape === 'cylinder')
				local.min.set(-0.5, -0.5, -0.5), local.max.set(0.5, 0.5, 0.5);
			else local.min.set(-0.5, -0.5, -0.5), local.max.set(0.5, 0.5, 0.5);
			break;
		case 'frustum': {
			const radius = Math.max(item.geometry.radiusTop, item.geometry.radiusBottom);
			local.min.set(-radius, -item.geometry.height / 2, -radius);
			local.max.set(radius, item.geometry.height / 2, radius);
			break;
		}
		case 'form': {
			const positions = item.geometry.mesh.positions;
			if (positions.length < 3) return undefined;
			local.makeEmpty();
			for (let index = 0; index < positions.length; index += 3) {
				local.expandByPoint(
					new Vector3(positions[index]!, positions[index + 1]!, positions[index + 2]!),
				);
			}
			break;
		}
		default:
			return undefined;
	}
	const [sx, sy, sz] = item.geometryScale;
	const scale = new Vector3(
		item.transform.scale[0] * sx,
		item.transform.scale[1] * sy,
		item.transform.scale[2] * sz,
	);
	const matrix = new Matrix4().compose(
		new Vector3(...item.transform.position),
		new Quaternion().setFromEuler(new Euler(...item.transform.rotation)),
		scale,
	);
	local.applyMatrix4(matrix);
	return {
		min: [local.min.x, local.min.y, local.min.z],
		max: [local.max.x, local.max.y, local.max.z],
	};
}

/**
 * A conservative whole-extent AABB for a model item before its asset has loaded.
 *
 * The fallback dimensions are the item's authored envelope in metres. Applying
 * the placement, presentation rotation and both scales gives one box that spans
 * the model; a model crossing a Room boundary therefore cannot be admitted by
 * its anchor alone. A loaded asset whose real bounds exceed that envelope is a
 * fixture-authoring error, not a second admission policy.
 */
export function modelItemBounds(item: SceneModelItem): LocalBounds3 {
	const [width, height, depth] = item.fallback.dimensions;
	const local = new Box3(
		new Vector3(-width / 2, -height / 2, -depth / 2),
		new Vector3(width / 2, height / 2, depth / 2),
	);
	const rotation = new Quaternion()
		.setFromEuler(new Euler(...item.transform.rotation))
		.multiply(new Quaternion().setFromEuler(new Euler(...item.presentation.rotation)));
	const scale = new Vector3(
		item.transform.scale[0] * item.presentation.scale,
		item.transform.scale[1] * item.presentation.scale,
		item.transform.scale[2] * item.presentation.scale,
	);
	const matrix = new Matrix4().compose(new Vector3(...item.transform.position), rotation, scale);
	local.applyMatrix4(matrix);
	return {
		min: [local.min.x, local.min.y, local.min.z],
		max: [local.max.x, local.max.y, local.max.z],
	};
}

/**
 * A loaded template's whole extent in world space.
 *
 * `inspectModel` measures the template in its own frame. The presentation group
 * applies the catalogue's orientation correction and scale, then the placement
 * applies the authored transform. This is the actual drawn extent that replaces
 * the pre-arrival envelope once those bytes are here.
 */
export function loadedModelBounds(item: SceneModelItem, bounds: Box3): LocalBounds3 | null {
	if (bounds.isEmpty()) return null;
	const rotation = new Quaternion()
		.setFromEuler(new Euler(...item.transform.rotation))
		.multiply(new Quaternion().setFromEuler(new Euler(...item.presentation.rotation)));
	const scale = new Vector3(
		item.transform.scale[0] * item.presentation.scale,
		item.transform.scale[1] * item.presentation.scale,
		item.transform.scale[2] * item.presentation.scale,
	);
	const local = bounds.clone().applyMatrix4(
		new Matrix4().compose(new Vector3(...item.transform.position), rotation, scale),
	);
	return {
		min: [local.min.x, local.min.y, local.min.z],
		max: [local.max.x, local.max.y, local.max.z],
	};
}

/**
 * The reflection binding for a model. Before the bytes arrive the authored
 * envelope is the conservative whole extent; once they arrive the measured
 * template bounds replace it. A model whose loaded geometry leaves the Room
 * therefore loses the local binding instead of keeping admission by its anchor.
 */
export function modelReflection(
	context: {
		readonly reflectionAt?: EntityReflection;
		readonly reflectionLayout?: CompiledLayoutGeometry;
	},
	item: SceneModelItem,
	loaded?: Box3 | null,
) {
	const measured = loaded === null || loaded === undefined ? null : loadedModelBounds(item, loaded);
	return context.reflectionAt?.(
		item.transform.position,
		context.reflectionLayout,
		measured ?? modelItemBounds(item),
	);
}
