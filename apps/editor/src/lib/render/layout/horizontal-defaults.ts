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
	floorShadow: MaterialDescriptor;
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
		floor: { kind: 'basic', color: floor.color, toneMapped: false },
		floorShadow: {
			kind: 'shadow',
			opacity: 0.3,
			depthWrite: false,
			polygonOffset: true,
			polygonOffsetFactor: -1,
			polygonOffsetUnits: -1,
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
