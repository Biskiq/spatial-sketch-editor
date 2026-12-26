import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	BoxGeometry,
	CubeCamera,
	Group,
	type Layers,
	Mesh,
	MeshBasicMaterial,
	MeshStandardMaterial,
	PointLight,
	Scene,
	Vector3,
	WebGLCoordinateSystem,
	WebGLCubeRenderTarget,
	WebGPUCoordinateSystem,
} from 'three';
import { describe, expect, it } from 'vitest';
import { buildStudyProject } from '../../fixtures/study-recipe';
import {
	localBoxContains,
	localBoxContainsBounds,
	localCaptureOrigin,
	localReflectionExit,
	qualifiedLocalRooms,
	selectedLocalRoom,
	type LocalBounds3,
	type LocalReflectionBox,
	type LocalReflectionRoom,
} from '$lib/render/reflection/local-reflection-geometry';
import { scanReceivers } from '$lib/render/reflection/receiver-scan';
import { tagCaptureQuiet } from '$lib/render/resources/capture-fallback';
import {
	admitsLocalReflection,
	localDielectricWeight,
	reflectionAdmission,
} from '$lib/render/resources/reflection-material';
import {
	localCaptureFace,
	localCaptureFar,
} from '$lib/render/resources/local-reflection-capture';
import { captureCamera } from '$lib/render/resources/local-reflection-capture-basis';
import { beginCaptureScene } from '$lib/render/resources/local-reflection-capture-scene';
import {
	reflectionRoomAt,
	reflectionRoomForSurface,
} from '$lib/render/world-reflection';

async function studyGeometry() {
	const recipe = await buildStudyProject({
		projectId: 'lf3-geometry',
		artworkAssetId: '11111111-1111-4111-8111-111111111111',
	});
	const compiled = compileWallFirstLayoutGeometry(recipe.project.units.layout.data);
	expect(compiled.issues).toEqual([]);
	return compiled.geometry;
}

function boxOf(room: ReturnType<typeof qualifiedLocalRooms>[number]): LocalReflectionBox {
	return room.box;
}

/**
 * The shader's projection formula, evaluated in CPU numbers. It is deliberately
 * a second implementation: the test compares it with `localReflectionExit` so a
 * room-local origin or a plan-axis vertical component cannot silently return.
 */
function shaderTwinDirection(
	box: LocalReflectionBox,
	origin: readonly [number, number, number],
	receiver: readonly [number, number, number],
	reflected: readonly [number, number, number],
) {
	const rel = [
		receiver[0] - box.center[0],
		receiver[1] - box.center[1],
		receiver[2] - box.center[2],
	];
	const localPoint = [
		rel[0] * box.axisX[0] + rel[2] * box.axisX[1],
		rel[1],
		rel[0] * box.axisZ[0] + rel[2] * box.axisZ[1],
	];
	const localDirection = [
		reflected[0] * box.axisX[0] + reflected[2] * box.axisX[1],
		reflected[1],
		reflected[0] * box.axisZ[0] + reflected[2] * box.axisZ[1],
	];
	let nearest = Number.POSITIVE_INFINITY;
	for (let axis = 0; axis < 3; axis += 1) {
		const component = localDirection[axis]!;
		if (Math.abs(component) <= 1e-8) continue;
		const face = component > 0 ? box.halfExtents[axis]! : -box.halfExtents[axis]!;
		const distance = (face - localPoint[axis]!) / component;
		if (distance > 0 && distance < nearest) nearest = distance;
	}
	const exitLocal = [
		localPoint[0]! + localDirection[0]! * nearest,
		localPoint[1]! + localDirection[1]! * nearest,
		localPoint[2]! + localDirection[2]! * nearest,
	];
	const originOffset = [
		origin[0] - box.center[0],
		origin[1] - box.center[1],
		origin[2] - box.center[2],
	];
	const originLocal = [
		originOffset[0]! * box.axisX[0] + originOffset[2]! * box.axisX[1],
		originOffset[1]!,
		originOffset[0]! * box.axisZ[0] + originOffset[2]! * box.axisZ[1],
	];
	const sx = exitLocal[0]! - originLocal[0]!;
	const sy = exitLocal[1]! - originLocal[1]!;
	const sz = exitLocal[2]! - originLocal[2]!;
	const length = Math.hypot(sx, sy, sz);
	return [
		(box.axisX[0] * sx + box.axisZ[0] * sz) / length,
		sy / length,
		(box.axisX[1] * sx + box.axisZ[1] * sz) / length,
	] as const;
}


describe('LF3 qualified local reflection geometry', () => {
	it('qualifies the Study as one closed rectangular 6 × 5 × 3 m box', async () => {
		const geometry = await studyGeometry();
		const rooms = qualifiedLocalRooms(geometry);
		expect(rooms).toHaveLength(1);
		const box = boxOf(rooms[0]!);
		expect(rooms[0]!.roomId).toBe(geometry.rooms[0]!.roomId);
		expect(box.halfExtents[0]).toBeCloseTo(3);
		expect(box.halfExtents[2]).toBeCloseTo(2.5);
		expect(box.halfExtents[1]).toBeCloseTo(1.5);
		expect(box.planArea).toBeCloseTo(30);
		expect(box.floorElevation).toBeCloseTo(0);
		expect(box.ceilingElevation).toBeCloseTo(3);
		expect(Math.hypot(...box.axisX)).toBeCloseTo(1);
		expect(Math.hypot(...box.axisZ)).toBeCloseTo(1);
		expect(box.axisX[0] * box.axisZ[0] + box.axisX[1] * box.axisZ[1]).toBeCloseTo(0);
		// The receiver test is the whole extent, not its anchor.
		expect(localBoxContains(box, box.center)).toBe(true);
		expect(
			localBoxContainsBounds(box, {
				min: [box.center[0] - 3.01, 0, box.center[2]],
				max: [box.center[0] + 0.1, 1, box.center[2] + 0.1],
			}),
		).toBe(false);
	});

	it('refuses open, non-rectangular and vertically ambiguous Rooms', async () => {
		const geometry = await studyGeometry();
		const room = geometry.rooms[0]!;
		expect(qualifiedLocalRooms({ ...geometry, rooms: [{ ...room, overhead: 'open-to-sky' }] })).toEqual([]);
		expect(
			qualifiedLocalRooms({
				...geometry,
				rooms: [{ ...room, openSides: ['left'] as never }],
			}),
		).toEqual([]);
		// Two storeys over the same plan are not one unambiguous volume: both
		// Rooms are refused rather than capturing a mixed cube.
		expect(
			qualifiedLocalRooms({
				...geometry,
				rooms: [
					room,
					{
						...room,
						roomId: 'upstairs',
						floorElevation: 1.5,
						ceilingElevation: 4.5,
					},
				],
			}),
		).toEqual([]);
		// A meeting-room plan with a notch is not one classical box.
		expect(
			qualifiedLocalRooms({
				...geometry,
				rooms: [
					{
						...room,
						floorPolygon: [
							[0, 0],
							[6, 0],
							[6, 5],
							[4, 5],
							[4, 3],
							[0, 3],
						],
					},
				],
			}),
		).toEqual([]);
	});

	it('selects only a Room with accepted receiver area and breaks ties by Room id', async () => {
		const geometry = await studyGeometry();
		const rooms = qualifiedLocalRooms(geometry);
		expect(selectedLocalRoom(rooms, [])).toBeNull();
		expect(selectedLocalRoom(rooms, [{ roomId: 'other', area: 9 }])).toBeNull();
		const selected = selectedLocalRoom(rooms, [{ roomId: rooms[0]!.roomId, area: 0.25 }]);
		expect(selected?.roomId).toBe(rooms[0]!.roomId);
		const tied = [
			{ roomId: rooms[0]!.roomId, box: rooms[0]!.box, key: 'b' },
			{ roomId: 'aaa', box: rooms[0]!.box, key: 'a' },
		];
		expect(
			selectedLocalRoom(tied, [
				{ roomId: 'aaa', area: 2 },
				{ roomId: rooms[0]!.roomId, area: 2 },
			])?.roomId,
		).toBe('aaa');
	});

	it('keeps the capture origin clear of occupied content and picks a quarter candidate', async () => {
		const geometry = await studyGeometry();
		const box = boxOf(qualifiedLocalRooms(geometry)[0]!);
		expect(localCaptureOrigin(box, [], 0.02)?.choice).toBe('centre');
		const centreObstacle: LocalBounds3 = {
			min: [box.center[0] - 0.5, 0.2, box.center[2] - 0.5],
			max: [box.center[0] + 0.5, 2.4, box.center[2] + 0.5],
		};
		const chosen = localCaptureOrigin(box, [centreObstacle], 0.02);
		expect(chosen?.choice).not.toBe('centre');
		expect(chosen).not.toBeNull();
		expect(localBoxContains(box, chosen!.origin)).toBe(true);
		expect(localCaptureFar(chosen!.origin, [centreObstacle])).toBeGreaterThan(2);
	});

	it('does not let a 45-degree rotated shell wall AABB block localCaptureOrigin when role is shell', () => {
		const room: LocalReflectionRoom = {
			roomId: 'rotated-room',
			key: 'rotated-room',
			box: {
				roomId: 'rotated-room',
				center: [0, 1.5, 0],
				halfExtents: [3, 1.5, 2.5],
				axisX: [Math.SQRT1_2, Math.SQRT1_2],
				axisZ: [-Math.SQRT1_2, Math.SQRT1_2],
				planArea: 30,
				floorElevation: 0,
				ceilingElevation: 3,
			},
		};
		const shellWall = new Mesh(
			new BoxGeometry(6, 3, 0.2),
			new MeshStandardMaterial({ metalness: 0.1, roughness: 0.3 }),
		);
		shellWall.position.set(0, 1.5, 0);
		shellWall.rotation.y = Math.PI / 4;
		shellWall.updateMatrixWorld(true);

		const scan = scanReceivers([{ object: shellWall, role: 'shell' }], [room]);
		expect(scan.bounds).toHaveLength(1);
		expect(scan.occupiedBounds).toEqual([]);
		expect(localCaptureOrigin(room.box, scan.occupiedBounds, 0.02)?.choice).toBe('centre');
		expect(localCaptureOrigin(room.box, scan.bounds, 0.02)?.choice).not.toBe('centre');
	});

	it('leaves glass out of what a capture draws, and in the shadow maps that stay on screen', () => {
		const glass = new MeshBasicMaterial();
		tagCaptureQuiet(glass, { kind: 'hide' });
		const orb = new Mesh(new BoxGeometry(1, 1, 1), glass);
		const wall = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
		const lamp = new PointLight();
		const root = new Group().add(orb, wall);
		const scene = new Scene().add(root, lamp);
		const camera = captureCamera(0.1, 10, 0, [0, 0, 0], WebGPUCoordinateSystem);
		/** As the renderer chooses what it draws, on screen and in a shadow map. */
		const draws = (mesh: Mesh, by: { layers: Layers }) => mesh.visible && mesh.layers.test(by.layers);

		const restore = beginCaptureScene(scene, [root]);
		expect([draws(orb, camera), draws(wall, camera)]).toEqual([false, true]);
		expect([orb, wall].map((mesh) => draws(mesh, lamp.shadow.camera))).toEqual([true, true]);
		restore();
		expect([orb.visible, orb.layers.mask, wall.layers.mask]).toEqual([true, 1, 1]);

		// Light that is worked out from what a capture sees passes through glass by itself.
		const end = beginCaptureScene(scene, [root], { shadowless: true });
		expect(draws(orb, lamp.shadow.camera)).toBe(false);
		end();
		expect([orb.visible, orb.layers.mask]).toEqual([true, 1]);
	});

	it('counts a surface that a stand-in shows for the moment as what it is', () => {
		const room = {
			roomId: 'room',
			key: 'room',
			box: {
				roomId: 'room',
				center: [0, 1.5, 0],
				halfExtents: [3, 1.5, 3],
				axisX: [1, 0],
				axisZ: [0, 1],
				planArea: 36,
				floorElevation: 0,
				ceilingElevation: 3,
			},
		} as Parameters<typeof scanReceivers>[1][number];
		const authored = new MeshStandardMaterial({ metalness: 0, roughness: 0.04 });
		const pane = new Mesh(new BoxGeometry(1, 1, 0.02), authored);
		pane.position.y = 1.5;
		pane.updateMatrixWorld(true);
		const areas = () => scanReceivers([{ object: pane, role: 'content' }], [room]).areas;
		const before = areas();
		expect(before).toHaveLength(1);
		const shown = new MeshBasicMaterial();
		tagCaptureQuiet(shown, { kind: 'hide', authored });
		pane.material = shown as unknown as MeshStandardMaterial;
		expect(areas()).toEqual(before);
	});

	it('projects a reflected ray to the nearest forward face and samples from the capture origin', async () => {
		const geometry = await studyGeometry();
		const box = boxOf(qualifiedLocalRooms(geometry)[0]!);
		const centre: LocalBounds3 = {
			min: [box.center[0] - 0.01, box.center[1] - 0.01, box.center[2] - 0.01],
			max: [box.center[0] + 0.01, box.center[1] + 0.01, box.center[2] + 0.01],
		};
		const origin = localCaptureOrigin(box, [centre], 0.02)!.origin;
		const receiver = box.center;
		// A ray along the Room's own +X leaves at the +X wall, three metres away.
		const exit = localReflectionExit(box, origin, receiver, [box.axisX[0], 0, box.axisX[1]]);
		expect(exit).not.toBeNull();
		expect(exit!.distance).toBeCloseTo(box.halfExtents[0]);
		expect(Math.hypot(...exit!.direction)).toBeCloseTo(1);
		const outward = exit!.exit[0] * box.axisX[0] + exit!.exit[2] * box.axisX[1];
		const inward = receiver[0] * box.axisX[0] + receiver[2] * box.axisX[1];
		expect(outward).toBeGreaterThan(inward);
		// A point outside the prism still has a forward exit along an infinite ray;
		// a degenerate direction does not invent one.
		expect(localReflectionExit(box, origin, receiver, [0, 0, 0])).toBeNull();
	});

	it('projects the shader formula from the room-local origin for translated receivers', async () => {
		const geometry = await studyGeometry();
		const box = boxOf(qualifiedLocalRooms(geometry)[0]!);
		// A clear quarter-plan candidate, not the centre: a world/local mix-up
		// changes the sample direction only when the two frames differ.
		const origin: [number, number, number] = [
			box.center[0] + box.halfExtents[0] * 0.25,
			box.center[1],
			box.center[2] - box.halfExtents[2] * 0.25,
		];
		const receivers: readonly [number, number, number][] = [
			[box.center[0] - 1.2, box.center[1] - 1.4, box.center[2] + 0.4],
			[box.center[0] + 0.8, box.center[1] - 1.2, box.center[2] - 0.9],
		];
		for (const receiver of receivers) {
			const reflected: [number, number, number] = [0.15, 0.92, -0.36];
			const length = Math.hypot(...reflected);
			const unit: [number, number, number] = [
				reflected[0] / length,
				reflected[1] / length,
				reflected[2] / length,
			];
			const expected = localReflectionExit(box, origin, receiver, unit);
			expect(expected).not.toBeNull();
			const twin = shaderTwinDirection(box, origin, receiver, unit);
			expect(twin[0]).toBeCloseTo(expected!.direction[0], 6);
			expect(twin[1]).toBeCloseTo(expected!.direction[1], 6);
			expect(twin[2]).toBeCloseTo(expected!.direction[2], 6);
		}
	});

	it('locates one planar wall marker from two translated poses by independent ray/box intersection', async () => {
		const geometry = await studyGeometry();
		const box = boxOf(qualifiedLocalRooms(geometry)[0]!);
		const origin: [number, number, number] = [box.center[0], box.center[1], box.center[2]];
		const floor = box.center[1] - box.halfExtents[1] + 0.01;
		const at = (x: number, y: number, z: number): [number, number, number] => [
			box.center[0] + x,
			y,
			box.center[2] + z,
		];
		const poses: readonly [[number, number, number], [number, number, number]][] = [
			[at(-1.8, floor + 0.14, 0), at(-1, floor, 0)],
			[at(0, floor + 0.14, 0), at(1, floor, 0)],
		];
		const exits = poses.map(([camera, receiver]) => {
			const view = [receiver[0] - camera[0], receiver[1] - camera[1], receiver[2] - camera[2]];
			// A mirror floor reflects the view direction across +Y.
			const reflected: [number, number, number] = [view[0], -view[1], view[2]];
			const length = Math.hypot(...reflected);
			const direction: [number, number, number] = [
				reflected[0] / length,
				reflected[1] / length,
				reflected[2] / length,
			];
			const exit = localReflectionExit(box, origin, receiver, direction);
			expect(exit).not.toBeNull();
			// Independent slab intersection, in Room-local metres, against the +X wall.
			const t = (box.halfExtents[0] - (receiver[0] - box.center[0])) / direction[0];
			expect(exit!.exit[0] - box.center[0]).toBeCloseTo(box.halfExtents[0], 6);
			expect(exit!.exit[1]).toBeCloseTo(receiver[1] + direction[1] * t, 6);
			expect(exit!.exit[2]).toBeCloseTo(receiver[2] + direction[2] * t, 6);
			// The sampled direction is from the actual capture origin to the exit.
			const sampled = [
				exit!.exit[0] - origin[0],
				exit!.exit[1] - origin[1],
				exit!.exit[2] - origin[2],
			];
			const sampledLength = Math.hypot(...sampled);
			expect(exit!.direction[0]).toBeCloseTo(sampled[0] / sampledLength, 6);
			expect(exit!.direction[1]).toBeCloseTo(sampled[1] / sampledLength, 6);
			expect(exit!.direction[2]).toBeCloseTo(sampled[2] / sampledLength, 6);
			return exit!;
		});
		// One planar marker is seen at two distinct heights; the box correction
		// moves the apparent marker with the receiver, not with the camera.
		expect(Math.abs(exits[0]!.exit[1] - exits[1]!.exit[1])).toBeGreaterThan(0.2);
		expect(exits[0]!.direction[1]).not.toBeCloseTo(exits[1]!.direction[1], 3);
	});

	it('reads surface and point ownership from the compiled Room identity', async () => {
		const geometry = await studyGeometry();
		const room = geometry.rooms[0]!;
		expect(reflectionRoomForSurface(geometry, { kind: 'room-floor', roomId: room.roomId })).toEqual({
			roomId: room.roomId,
			category: 'interior',
		});
		// A wall-chain Room can compile with no per-Room wall use; the wall-side
		// reading then stays analytic. Every reading that does resolve must be an
		// interior owner, never a local reading on an outside face.
		const readings = geometry.walls.flatMap((wall) =>
			(['left', 'right'] as const).map((side) =>
				reflectionRoomForSurface(geometry, { kind: 'wall-side', wallId: wall.wallId, side }),
			),
		);
		expect(
			readings.every(
				(reading) => reading === null || (reading.category === 'interior' && reading.roomId.length > 0),
			),
		).toBe(true);
		const [x, y, z] = boxOf(qualifiedLocalRooms(geometry)[0]!).center;
		expect(reflectionRoomAt(geometry, [x, y, z])).toBe(room.roomId);
		expect(reflectionRoomAt(geometry, [x, y + 4, z])).toBeNull();
	});
});

describe('LF3 capture faces', () => {
	it('matches the CubeCamera face orientation in both coordinate systems', () => {
		for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
			const cube = new CubeCamera(0.1, 10, new WebGLCubeRenderTarget(4));
			cube.coordinateSystem = coordinateSystem;
			cube.updateCoordinateSystem();
			for (let face = 0; face < 6; face += 1) {
				const camera = cube.children[face]!;
				const direction = camera.getWorldDirection(new Vector3());
				const basis = localCaptureFace(face, coordinateSystem);
				expect(direction.x).toBeCloseTo(basis.direction[0], 5);
				expect(direction.y).toBeCloseTo(basis.direction[1], 5);
				expect(direction.z).toBeCloseTo(basis.direction[2], 5);
				expect(camera.up.x).toBeCloseTo(basis.up[0], 5);
				expect(camera.up.y).toBeCloseTo(basis.up[1], 5);
				expect(camera.up.z).toBeCloseTo(basis.up[2], 5);
			}
		}
	});

	it('captureCamera uses fov = -90 and matches CubeCamera basis on WebGL2 and WebGPU', () => {
		for (const coordinateSystem of [WebGLCoordinateSystem, WebGPUCoordinateSystem]) {
			const cube = new CubeCamera(0.1, 10, new WebGLCubeRenderTarget(4));
			cube.coordinateSystem = coordinateSystem;
			cube.updateCoordinateSystem();
			for (let face = 0; face < 6; face += 1) {
				const cubeFaceCamera = cube.children[face]! as typeof cube.children[number] & {
					fov: number;
				};
				const camera = captureCamera(0.1, 10, face, [0, 0, 0], coordinateSystem);
				expect(camera.fov).toBe(-90);
				expect(camera.fov).toBe(cubeFaceCamera.fov);
				const direction = camera.getWorldDirection(new Vector3());
				const expectedDirection = cubeFaceCamera.getWorldDirection(new Vector3());
				expect(direction.x).toBeCloseTo(expectedDirection.x, 5);
				expect(direction.y).toBeCloseTo(expectedDirection.y, 5);
				expect(direction.z).toBeCloseTo(expectedDirection.z, 5);
				expect(camera.up.x).toBeCloseTo(cubeFaceCamera.up.x, 5);
				expect(camera.up.y).toBeCloseTo(cubeFaceCamera.up.y, 5);
				expect(camera.up.z).toBeCloseTo(cubeFaceCamera.up.z, 5);
			}
		}
	});
});

describe('LF3 receiver eligibility and dielectric taper', () => {
	it('is the reversed smoothstep from 0.40 to 0.50', () => {
		expect(localDielectricWeight(0.2)).toBe(1);
		expect(localDielectricWeight(0.4)).toBe(1);
		expect(localDielectricWeight(0.45)).toBeCloseTo(0.5, 6);
		expect(localDielectricWeight(0.5)).toBe(0);
		expect(localDielectricWeight(0.8)).toBe(0);
	});


	it('admits metals, polished dielectrics and mapped roughness only', () => {
		expect(admitsLocalReflection({ metalness: 0.6, roughness: 0.9 })).toBe(true);
		expect(admitsLocalReflection({ metalness: 0.1, roughness: 0.49 })).toBe(true);
		expect(admitsLocalReflection({ metalness: 0.1, roughness: 0.5 })).toBe(false);
		expect(admitsLocalReflection({ metalness: 0.1, roughness: 0.8 })).toBe(false);
		expect(admitsLocalReflection({ metalness: 0.1, roughness: 0.8, roughnessMapped: true })).toBe(true);
		expect(admitsLocalReflection({ metalness: 0.9, roughness: 0.2, wireframe: true })).toBe(false);
		expect(admitsLocalReflection({ metalness: 0.9, roughness: 0.2, transparent: true })).toBe(false);
		expect(admitsLocalReflection({ metalness: 0.1, roughness: 0.2, transmission: 0.8 })).toBe(false);
		expect(
			reflectionAdmission('analytic', { metalness: 0.55, roughness: 0.3 }),
		).toBe('analytic');
		expect(reflectionAdmission('analytic', { metalness: 0.2, roughness: 0.3 })).toBeNull();
		expect(reflectionAdmission('local', { metalness: 0.2, roughness: 0.45 })).toBe('local');
		expect(reflectionAdmission(null, { metalness: 0.9, roughness: 0.1 })).toBeNull();
	});
});
