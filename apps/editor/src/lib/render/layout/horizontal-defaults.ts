import { getMaterial } from '$lib/content/materials';
import { DEFAULT_FLOOR_COLOR } from '$lib/visitor/room-presentation';
import { applyTreatment } from '$lib/render/materials/treatment';
import type {
	MaterialDescriptor,
	MaterialTreatment,
} from '$lib/render/resources/material-descriptor';

/** Shared defaults for a Room ref, whether its material is membrane or carrier. */
export function roomSurfaceDescriptors(treatment: MaterialTreatment | undefined): {
	floor: MaterialDescriptor;
	ceiling: MaterialDescriptor;
} {
	const plaster = getMaterial('plaster-warm');
	const floor = applyTreatment(treatment, {
		color: DEFAULT_FLOOR_COLOR,
		roughness: 1,
		metalness: 0,
		slotUris: {},
		normalScale: null,
	});
	const ceiling = applyTreatment(treatment, {
		color: '#111018',
		roughness: plaster.roughness,
		metalness: plaster.metalness,
		slotUris: {},
		normalScale: null,
	});
	return {
		floor: {
			kind: 'standard',
			color: floor.color,
			roughness: floor.roughness,
			metalness: floor.metalness,
			toneMapped: true,
		},
		ceiling: {
			kind: 'standard',
			color: ceiling.color,
			roughness: ceiling.roughness,
			metalness: ceiling.metalness,
			toneMapped: true,
		},
	};
}
