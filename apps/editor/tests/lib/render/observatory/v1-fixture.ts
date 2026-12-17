/**
 * V1 aperture fixtures for the E3 witness set.
 *
 * Each wall, its Opening and its V1 triangles come from the production
 * wall-first compiler and standalone wall mesh. The E3 request receives the
 * compiled `CompiledOpening` and host `CompiledPhysicalWall`, not a private
 * rectangle invented by the test.
 */
import { Mesh, MeshStandardMaterial } from 'three';
import { BoxGeometry } from 'three';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import {
	LAYOUT_WALL_FIRST_FORMAT_VERSION,
	legJoinsByWall,
	type LayoutDocumentFields,
	type LayoutWall,
	type LayoutWallOpening,
} from '@portfolio/layout-core/wall';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import { buildStandaloneWallMesh } from '$lib/layout/wall-mesh-standalone';
import { toWallBufferGeometry } from '$lib/render/wall-geometry-adapter';
import type { EvaluatedAperture } from '$lib/render/observatory/aperture';

export type ApertureFixtureOptions = {
	readonly openingHeight?: number;
	readonly openingWidth?: number;
	readonly sill?: number;
	readonly shutter?: boolean;
	/** Receiver distance from the wall, metres. */
	readonly receiverDistance?: number;
	/** Aperture point height above the receiver, metres. */
	readonly rise?: number;
	readonly label: string;
	/** Install-time unqualified participants for uncertainty tests. */
	readonly unqualified?: readonly string[];
};

export type ApertureFixture = {
	readonly scene: OpticalScene;
	readonly p: Vec3;
	readonly a: Vec3;
	readonly target: Vec3;
	readonly evaluated: EvaluatedAperture;
	readonly opening: {
		readonly height: number;
		readonly width: number;
		readonly sill: number;
	};
};

async function install(
	label: string,
	roots: readonly Mesh[],
	unqualified: readonly string[] = [],
) {
	for (const [index, mesh] of roots.entries()) {
		mesh.uuid = `e3-${label}-${index}`;
		mesh.updateMatrixWorld();
	}
	const captured = await createOpticalCapture()(
		roots,
		{ project: `e3-${label}`, source: 1, assets: 0, acceptance: 1 },
		null,
	);
	if (captured.update.unqualified.length)
		throw new Error(`E3 fixture ${label}: unqualified ${captured.update.unqualified.join(',')}`);
	const scene = new OpticalScene();
	const update =
		unqualified.length > 0 ? { ...captured.update, unqualified: [...unqualified] } : captured.update;
	const result = scene.install(update);
	if (result.status !== 'installed') throw new Error(`E3 fixture ${label}: ${result.status}`);
	return scene;
}

function wallDocument(options: ApertureFixtureOptions): LayoutDocumentFields {
	const width = options.openingWidth ?? 1.4;
	const height = options.openingHeight ?? 1;
	const sill = options.sill ?? 1;
	const opening: LayoutWallOpening = {
		id: 'opening',
		wallId: 'wall',
		kind: 'window',
		offset: 2 - width / 2,
		width,
		height,
		sillHeight: sill,
		profile: 'rectangular',
	};
	const wall: LayoutWall = {
		id: 'wall',
		levelId: 'floor-1',
		startJunctionId: 'start',
		endJunctionId: 'end',
		thickness: 0.2,
		height: 4,
		top: { kind: 'level' },
		centerline: { kind: 'line' },
	};
	return {
		units: 'meters',
		formatVersion: LAYOUT_WALL_FIRST_FORMAT_VERSION,
		levels: [{ id: 'floor-1', name: 'Floor 1', elevation: 0 }],
		junctions: [
			{ id: 'start', point: [0, -2] },
			{ id: 'end', point: [0, 2] },
		],
		walls: [wall],
		rooms: [],
		openings: [opening],
		objects: [],
		voids: [],
		regions: [],
	} as LayoutDocumentFields;
}

function meshOfWall(document: LayoutDocumentFields): { mesh: Mesh; evaluated: EvaluatedAperture } {
	const compiled = compileWallFirstLayoutGeometry(document);
	const blocking = compiled.issues.filter((issue) => issue.severity !== 'warning');
	if (blocking.length > 0)
		throw new Error(`E3 fixture compile: ${blocking.map((issue) => issue.code).join(',')}`);
	const wall = compiled.geometry.walls[0]!;
	const opening = wall.openings[0]!;
	const joins = legJoinsByWall(compiled.geometry.junctions);
	const built = buildStandaloneWallMesh(wall, 0, joins.get(wall.wallId) ?? null);
	if (!built.mesh) throw new Error(`E3 fixture mesh: ${built.issues[0]?.code ?? 'missing'}`);
	const { geometry, materials } = toWallBufferGeometry(built.mesh, () => ({
		material: new MeshStandardMaterial(),
	}));
	const mesh = new Mesh(geometry, materials);
	return {
		mesh,
		evaluated: { opening, wall, datumMeters: 0 },
	};
}

export async function apertureFixture(options: ApertureFixtureOptions): Promise<ApertureFixture> {
	const height = options.openingHeight ?? 1;
	const width = options.openingWidth ?? 1.4;
	const sill = options.sill ?? 1;
	const document = wallDocument(options);
	const { mesh: wallMesh, evaluated } = meshOfWall(document);
	const roots: Mesh[] = [wallMesh];
	if (options.shutter) {
		const shutter = new Mesh(
			new BoxGeometry(0.05, height + 0.2, width + 0.2),
			new MeshStandardMaterial(),
		);
		shutter.position.set(0.13, sill + height / 2, 0);
		roots.push(shutter);
	}
	const scene = await install(options.label, roots, options.unqualified);
	const distance = options.receiverDistance ?? 2;
	const receiverY = sill + height / 2;
	const apertureY = receiverY + (options.rise ?? 0.3);
	const p: Vec3 = [distance, receiverY, 0];
	const a: Vec3 = [0, apertureY, 0];
	const delta = [a[0] - p[0], a[1] - p[1], a[2] - p[2]] as const;
	const length = Math.hypot(...delta);
	const target: Vec3 = [delta[0] / length, delta[1] / length, delta[2] / length];
	return { scene, p, a, target, evaluated, opening: { height, width, sill } };
}

/** A floor-like receiver at the authored point, facing up. */
export function upwardReceiver(p: Vec3, half = 20) {
	return {
		kind: 'plane' as const,
		plane: {
			point: p,
			normal: [0, 1, 0] as Vec3,
			u: [1, 0, 0] as Vec3,
			v: [0, 0, 1] as Vec3,
			halfWidth: half,
			halfHeight: half,
		},
	};
}
