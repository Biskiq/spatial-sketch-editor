/**
 * G4 Stage 6b WS8 · an exhibition in the Grand Hall of I2.
 *
 * The second World: two storeys joined by an atrium, a glazed corridor, a clerestory and a dark
 * alcove, 24 by 16 m. Three metal and glass exhibits stand on both storeys. No limit or budget was
 * chosen on it.
 */
import type { CameraFreeSceneDocument } from '@portfolio/project-model/units';
import { HALL, HALL_POSES, HALL_SCENE_IDS, HALL_SUNLIT_HOUR, hallScene } from '../i2-qualification/hall';

type Vec3 = [number, number, number];

export const HALL_EXHIBITION_POSES = {
	/** Both storeys from the balcony. */
	hall: { eye: HALL_POSES.both.position, target: HALL_POSES.both.target, fov: HALL_POSES.both.fov },
	/** The lower storey, below the bridge. */
	hallLower: { eye: HALL_POSES.lower.position, target: HALL_POSES.lower.target, fov: HALL_POSES.lower.fov },
} as const;

type Materials = {
	readonly glazing: string;
	readonly mirror: string;
	readonly brass: string;
	readonly opticalClear: string;
	readonly opticalAmber: string;
};

export function hallExhibitionScene(
	materials: Materials,
	options: { readonly localHour?: number; readonly lampGain?: number; readonly skyGain?: number } = {},
): CameraFreeSceneDocument {
	const scene = hallScene(options.localHour ?? HALL_SUNLIT_HOUR, options.skyGain);
	const still: Vec3 = [0, 0, 0];
	const pane = (id: string, position: Vec3, width: number, height: number, turn = 0) => ({
		kind: 'primitive' as const,
		primitive: 'plane' as const,
		id,
		name: id,
		position,
		rotation: [0, turn, 0] as Vec3,
		dimensions: { width, height },
		materialId: 'tile-ceramic-white' as const,
		materialInstanceId: 'glazing',
		castShadow: false,
		receiveShadow: false,
	});
	const exhibit = (
		id: string,
		shape:
			| { readonly primitive: 'sphere'; readonly dimensions: { readonly radius: number } }
			| {
					readonly primitive: 'cylinder';
					readonly dimensions: { readonly radius: number; readonly height: number };
			  }
			| {
					readonly primitive: 'box';
					readonly dimensions: { readonly width: number; readonly height: number; readonly depth: number };
			  },
		position: Vec3,
		material?: string,
	) => ({
		kind: 'primitive' as const,
		...shape,
		id,
		name: id,
		position,
		rotation: still,
		materialId: 'stone-travertine' as const,
		...(material ? { materialInstanceId: material } : {}),
		castShadow: true,
		receiveShadow: true,
	});
	const plinth = { primitive: 'box', dimensions: { width: 0.95, height: 0.84, depth: 0.95 } } as const;
	const floor = HALL.upper;
	return {
		...scene,
		materials: Object.entries(materials).map(([id, material]) => ({ id, name: id, base: { material } })),
		entities: [
			// The imported screen needs an asset that this page does not serve.
			...scene.entities
				.filter(({ id }) => id !== HALL_SCENE_IDS.screen)
				.map((entity) =>
					entity.kind === 'light' && entity.id === HALL_SCENE_IDS.fixture
						? { ...entity, intensity: 160 * (options.lampGain ?? 1) }
						: entity,
				),
			...(
				[
					['hall-lamp-west', [9, 3.9, 11]],
					['hall-lamp-east', [16, 3.9, 11]],
					['hall-lamp-gallery', [12.5, floor + 3.4, 12]],
				] as const
			).map(([id, position]) => ({
				kind: 'light' as const,
				light: 'point' as const,
				id,
				name: id,
				color: '#ffd9a8',
				intensity: 300,
				range: 16,
				castShadow: false,
				position: [...position] as Vec3,
				rotation: still,
			})),
			...[0, 1, 2, 3].map((i) => pane(`hall-pane-corridor-${i}`, [3 + 6 * i, 1.9, 0], 2.4, 2.6)),
			...[0, 1, 2].map((i) =>
				pane(`hall-pane-clerestory-${i}`, [6 + 6 * i, floor + 2.2, HALL.depth], 3.6, 2.4),
			),
			pane('hall-pane-east', [HALL.width, floor + 2, 6], 2, 2, Math.PI / 2),
			exhibit('hall-plinth-orb', plinth, [9, 0.42, 8.5]),
			exhibit('hall-orb', { primitive: 'sphere', dimensions: { radius: 0.34 } }, [9, 1.2, 8.5], 'opticalClear'),
			exhibit('hall-plinth-mirror', plinth, [20.5, floor + 0.42, 6]),
			exhibit('hall-mirror', { primitive: 'sphere', dimensions: { radius: 0.38 } }, [20.5, floor + 1.23, 6], 'mirror'),
			exhibit('hall-plinth-brass', plinth, [16, 0.42, 8]),
			exhibit('hall-brass', { primitive: 'cylinder', dimensions: { radius: 0.28, height: 0.72 } }, [16, 1.21, 8], 'brass'),
			exhibit('hall-plinth-amber', plinth, [9, 0.42, 1.3]),
			exhibit('hall-amber', { primitive: 'box', dimensions: { width: 0.5, height: 0.8, depth: 0.42 } }, [9, 1.25, 1.3], 'opticalAmber'),
		],
	} as CameraFreeSceneDocument;
}
