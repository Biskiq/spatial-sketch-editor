/**
 * V1 aperture fixtures for the E3 witness set: a wall with one finite opening,
 * an optional shutter and a narrow slit. The receiver point is authored inside
 * the wall's +X side; the opening is the only path to the sky on the −X side.
 */
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';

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
};

export type ApertureFixture = {
	readonly scene: OpticalScene;
	readonly p: Vec3;
	readonly a: Vec3;
	readonly target: Vec3;
	readonly opening: {
		readonly height: number;
		readonly width: number;
		readonly sill: number;
	};
};

async function install(label: string, boxes: readonly Mesh[]) {
	const roots = boxes.map((mesh, index) => {
		mesh.uuid = `e3-${label}-${index}`;
		mesh.updateMatrixWorld();
		return mesh;
	});
	const captured = await createOpticalCapture()(
		roots,
		{ project: `e3-${label}`, source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const result = scene.install(captured.update);
	if (result.status !== 'installed') throw new Error(`E3 fixture ${label}: ${result.status}`);
	if (captured.update.unqualified.length)
		throw new Error(`E3 fixture ${label}: unqualified ${captured.update.unqualified.join(',')}`);
	return scene;
}

function box(
	size: readonly [number, number, number],
	position: readonly [number, number, number],
): Mesh {
	const mesh = new Mesh(new BoxGeometry(...size), new MeshStandardMaterial());
	mesh.position.set(...position);
	return mesh;
}

export async function apertureFixture(options: ApertureFixtureOptions): Promise<ApertureFixture> {
	const height = options.openingHeight ?? 1;
	const width = options.openingWidth ?? 1.4;
	const sill = options.sill ?? 1;
	const wallHeight = 4;
	const wallWidth = 4;
	const thickness = 0.2;
	const boxes: Mesh[] = [
		// Below and above the opening, spanning the full wall.
		box([thickness, sill, wallWidth], [0, sill / 2, 0]),
		box(
			[thickness, wallHeight - sill - height, wallWidth],
			[0, (wallHeight + sill + height) / 2, 0],
		),
		// The two jambs across the opening band only.
		box(
			[thickness, height, (wallWidth - width) / 2],
			[0, sill + height / 2, -(width / 2 + (wallWidth - width) / 4)],
		),
		box(
			[thickness, height, (wallWidth - width) / 2],
			[0, sill + height / 2, width / 2 + (wallWidth - width) / 4],
		),
	];
	if (options.shutter)
		boxes.push(box([0.05, height + 0.2, width + 0.2], [-0.15, sill + height / 2, 0]));
	const scene = await install(options.label, boxes);
	const distance = options.receiverDistance ?? 2;
	const receiverY = sill + height / 2;
	const apertureY = receiverY + (options.rise ?? 0.3);
	const p: Vec3 = [distance, receiverY, 0];
	const a: Vec3 = [0, apertureY, 0];
	const delta = [a[0] - p[0], a[1] - p[1], a[2] - p[2]] as const;
	const length = Math.hypot(...delta);
	const target: Vec3 = [delta[0] / length, delta[1] / length, delta[2] / length];
	return { scene, p, a, target, opening: { height, width, sill } };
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
