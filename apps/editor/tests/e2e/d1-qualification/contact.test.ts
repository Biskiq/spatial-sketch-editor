/**
 * Contact cuts (diffuse/contact.ts) against exact exposed areas: a 4 × 4 m floor
 * receives everywhere except under a closed front-sided solid resting on it.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	BufferGeometry,
	ExtrudeGeometry,
	Float32BufferAttribute,
	Mesh,
	Shape,
} from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { card, group, lambert, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const FLOOR = 16;
const FLOOR_RHO = 0.5;

async function exposedFloor(solid: Mesh) {
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(FLOOR_RHO));
	const world = opticalWorld([group(floor, solid)]);
	await world.install();
	const result = await new DiffuseEngine({ rays: 16, maxRays: 16 }).update(world.scene, {
		reflectance: world.reflectance(),
		sources: { sky: null, lights: [], key: 'none' },
		receivers: [],
		changes: world.take(),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	let area = 0;
	result.patches.area.forEach((a, i) => {
		if (result.patches.rho[i * 3] === FLOOR_RHO) area += a;
	});
	return { area, contact: result.work.contact, labels: result.labels };
}

function resting(geometry: BufferGeometry, place: (mesh: Mesh) => void = () => {}) {
	const mesh = new Mesh(geometry, lambert(0.7));
	place(mesh);
	mesh.updateMatrixWorld(true);
	return mesh;
}

/** An L-shaped prism (non-convex, closed), footprint 3 m² in x–z, 1 m tall. */
function lPrism() {
	const shape = new Shape();
	shape.moveTo(0, 0);
	shape.lineTo(2, 0);
	shape.lineTo(2, 1);
	shape.lineTo(1, 1);
	shape.lineTo(1, 2);
	shape.lineTo(0, 2);
	shape.closePath();
	const geometry = new ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
	// Shape lies in x–y and extrudes along +z: lay it on the floor (y up).
	geometry.rotateX(Math.PI / 2);
	geometry.translate(-1, 1, -1);
	// One material over caps and sides (ExtrudeGeometry groups them as 0 and 1).
	geometry.clearGroups();
	return geometry;
}

describe('D1 contact cuts', () => {
	it('removes exactly the footprint of an axis-aligned box', async () => {
		const box = resting(new BoxGeometry(1, 1, 1), (m) => m.position.set(0.3, 0.5, -0.2));
		const { area, contact } = await exposedFloor(box);
		// Within the coordinate tolerance band along the footprint's perimeter.
		expect(area).toBeCloseTo(FLOOR - 1, 4);
		expect(contact.uncertainArea).toBe(0);
	});

	it('removes the footprint of an angled box', async () => {
		const box = resting(new BoxGeometry(1, 1, 1.5), (m) => {
			m.position.set(-0.4, 0.5, 0.3);
			m.rotation.y = Math.PI / 7;
		});
		const { area, contact } = await exposedFloor(box);
		expect(area).toBeCloseTo(FLOOR - 1.5, 4);
		expect(contact.uncertainArea).toBe(0);
	});

	it('removes only the overlap of a box hanging past the edge', async () => {
		// x ∈ [1.5, 2.5], floor ends at 2: 0.5 × 1 m overlaps.
		const box = resting(new BoxGeometry(1, 1, 1), (m) => m.position.set(2, 0.5, 0));
		const { area } = await exposedFloor(box);
		expect(area).toBeCloseTo(FLOOR - 0.5, 4);
	});

	it('removes a thin wall leaf far below the patch size', async () => {
		const leaf = resting(new BoxGeometry(3, 2, 0.01), (m) => m.position.set(0, 1, 0.37));
		const { area } = await exposedFloor(leaf);
		expect(area).toBeCloseTo(FLOOR - 0.03, 4);
	});

	it('removes the footprint of a mirrored (negative scale) box', async () => {
		const box = resting(new BoxGeometry(1, 1, 2), (m) => {
			m.position.set(0.1, 0.5, 0.2);
			m.scale.set(-1, 1, 1);
		});
		const { area, contact } = await exposedFloor(box);
		expect(area).toBeCloseTo(FLOOR - 2, 4);
		expect(contact.uncertainArea).toBe(0);
	});

	it('removes a non-convex footprint adaptively and reports what it could not resolve', {
		timeout: 60_000,
	}, async () => {
		const { area, contact, labels } = await exposedFloor(resting(lPrism()));
		const resolved = FLOOR - area - contact.uncertainArea;
		expect(contact.adaptive).toBeGreaterThan(0);
		// Mixed cells at the finest level are dropped, never bridged: the exposed area
		// lies between the exact value less the unresolved area and the exact value.
		expect(area).toBeLessThanOrEqual(FLOOR - 3 + 1e-6);
		expect(area).toBeGreaterThanOrEqual(FLOOR - 3 - contact.uncertainArea - 1e-6);
		expect(resolved).toBeGreaterThan(3 - 0.05);
		if (contact.uncertainArea > 0) expect(labels).toContain('approximate-contact');
	});

	it('cuts nothing under an open (non-closed) shell and leaks no light under it', async () => {
		// A box without its bottom is no closed solid: the floor keeps its area, and every
		// ray from under it meets the shell's non-receiving inner side and is absorbed.
		const box = new BoxGeometry(1, 1, 1).toNonIndexed();
		const position = box.getAttribute('position');
		const keep: number[] = [];
		for (let v = 0; v < position.count; v += 3) {
			const bottom = [0, 1, 2].every((k) => position.getY(v + k) === -0.5);
			if (!bottom)
				for (let k = 0; k < 3; k++)
					keep.push(position.getX(v + k), position.getY(v + k), position.getZ(v + k));
		}
		const open = new BufferGeometry();
		open.setAttribute('position', new Float32BufferAttribute(keep, 3));
		open.computeVertexNormals();
		const shell = resting(open, (m) => m.position.set(0, 0.5, 0));
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(FLOOR_RHO));
		const wall = card([0, 1, -1.5], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall, shell)]);
		await world.install();
		const result = await new DiffuseEngine({ rays: 64, maxRays: 64 }).update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: uniformSky(100), lights: [], key: 'sky' },
			receivers: [
				{ position: [0.1, 0.001, 0.2], normal: [0, 1, 0] },
				{ position: [1.5, 0.001, 0.5], normal: [0, 1, 0] },
			],
			changes: world.take(),
			gatherRays: 1024,
		});
		if (result === 'cancelled') throw new Error('cancelled');
		expect(result.work.contact.clipped).toBe(0);
		const { sky, bounceOne, remaining } = result.receivers;
		expect([sky[0], bounceOne[0], remaining[0]]).toEqual([0, 0, 0]);
		expect(sky[3]! + bounceOne[3]!).toBeGreaterThan(0);
	});
});
