/**
 * LF1 · the Study's source says where light should go.
 *
 * These checks fix the expectation before any frame is read: the Shutter really
 * covers the Window, the Sky's Sun does physically reach an interior receiver
 * through it, the separate Doorway cannot admit that beam, and the receiver is
 * inside the Doorway View. The linked Glow follows the emitter's intensity, and
 * each disposable variant differs from the Study by exactly its one change.
 */
import { describe, expect, it } from 'vitest';
import { linkedGlowEmission } from '../../../src/lib/render/materials/finish-glow';
import { buildStudyProject, STUDY_IDS, STUDY_SHUTTER, type StudyVariant } from './study-recipe';
import { CANVAS, openingAperture, polygonInFrame, studyOpticsFacts } from './study-optics';

const ARTWORK = '11111111-1111-4111-8111-111111111111';

function diff(a: unknown, b: unknown, path = '$', acc: string[] = []): string[] {
	if (JSON.stringify(a) === JSON.stringify(b)) return acc;
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
			diff((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`, acc);
		}
	} else acc.push(path);
	return acc;
}

async function sceneOf(variant?: StudyVariant) {
	const recipe = await buildStudyProject({ projectId: 'p', artworkAssetId: ARTWORK, ...(variant ? { variant } : {}) });
	return { recipe, scene: recipe.project.units.scene.data, layout: recipe.project.units.layout.data };
}

describe('LF1 Study optics from source', () => {
	it('places the Window aperture from the Layout wall, thickness and offset', async () => {
		const { layout } = await sceneOf();
		const window = openingAperture(layout, STUDY_IDS.window);
		expect(window.thickness).toBe(0.2);
		// Wall x = 6 runs z = 0 .. 5; the Opening's near edge is 1 m from the start.
		expect(window.span).toEqual([1, 2.4]);
		expect(window.heightSpan[0]).toBeCloseTo(0.55);
		expect(window.heightSpan[1]).toBeCloseTo(2.45);
		expect(-window.innerFace).toBeCloseTo(5.9);
		expect(-window.outerFace).toBeCloseTo(6.1);
	});

	it('the closed Shutter covers the Window with margin and clears the Wall; the open one clears the frame', async () => {
		const { layout } = await sceneOf();
		const facts = studyOpticsFacts(layout);
		const closed = facts.shutter.closedCoverage;
		expect(closed.covers).toBe(true);
		expect(Math.min(...closed.alongMargin, ...closed.heightMargin)).toBeGreaterThanOrEqual(0.09);
		expect(closed.clearanceFromInnerFace).toBeGreaterThan(0.05);
		expect(facts.shutter.closedInsideRoom).toBe(true);
		expect(STUDY_SHUTTER.closed[0]).toBe(STUDY_SHUTTER.open[0]);
		// Parked: no overlap with the aperture along the Wall, and inside the Room.
		expect(facts.shutter.openCoverage.covers).toBe(false);
		// The parked panel's near edge is at least 0.5 m beyond the aperture's far edge.
		const window = facts.window;
		expect(window.span[0] - facts.shutter.openCoverage.alongMargin[0] - window.span[1]).toBeGreaterThanOrEqual(0.5);
		expect(facts.shutter.openInsideRoom).toBe(true);
	});

	it('the selected Sun physically lights an interior floor receiver through the Window', async () => {
		const { layout } = await sceneOf();
		const facts = studyOpticsFacts(layout);
		expect(facts.sun.azimuth).toBeCloseTo(90);
		expect(facts.sun.elevation).toBeCloseTo(62);
		// The Window faces the Sun; the beam lands on the parquet 0.3 .. 1.1 m inside the interior face.
		expect(facts.sunPatchFloor.x[0]).toBeCloseTo(4.797, 2);
		expect(facts.sunPatchFloor.x[1]).toBeCloseTo(5.608, 2);
		expect(facts.sunPatchFloor.z[0]).toBeCloseTo(1.0, 2);
		expect(facts.sunPatchFloor.z[1]).toBeCloseTo(2.4, 2);
		expect(facts.sunPatchFloor.x[1]).toBeLessThan(5.9);
		// A sealed Window removes that beam entirely: the closed panel spans the whole aperture.
	});

	it('the separate Doorway cannot admit the Sun beam', async () => {
		const { layout } = await sceneOf();
		const facts = studyOpticsFacts(layout);
		// Sun azimuth 90 travels along -x; the Doorway wall faces +z, so there is no direct entry.
		expect(facts.doorwayAdmitsSunBeam).toBe(false);
		// It is a real open Opening: sealing the Window does not enclose the Room from the sky.
		expect(facts.door.span[1] - facts.door.span[0]).toBeCloseTo(0.95);
	});

	it('the Doorway View frames the sunlit receiver and a shaded control', async () => {
		const { layout } = await sceneOf();
		const facts = studyOpticsFacts(layout);
		expect(facts.view1.patch).not.toBeNull();
		expect(polygonInFrame(facts.view1.patch!)).toBe(true);
		expect(facts.controlFloor.z[1]).toBeLessThan(facts.sunPatchFloor.z[0]);
		expect(facts.view1.control).not.toBeNull();
		expect(polygonInFrame(facts.view1.control!)).toBe(true);
		expect(polygonInFrame(facts.view1.window!)).toBe(true);
		expect(polygonInFrame(facts.view3.lamp!)).toBe(true);
		expect(CANVAS.frameHeight).toBeLessThan(CANVAS.height);
	});

	it('the linked Glow follows the emitter: zero intensity emits nothing, authored intensity does', async () => {
		const base = await sceneOf();
		const zero = await sceneOf('practical-zero');
		const emitter = (scene: typeof base.scene) => scene.entities.find((e) => e.id === STUDY_IDS.lampEmitter)!;
		const model = (scene: typeof base.scene) => scene.entities.find((e) => e.id === STUDY_IDS.lamp)!;
		expect(emitter(base.scene)).toMatchObject({ kind: 'light', light: 'point' });
		const authored = (emitter(base.scene) as { intensity: number; color: string });
		expect(authored.intensity).toBeGreaterThan(0);
		expect(linkedGlowEmission(authored.color, authored.intensity).some((v) => v > 0)).toBe(true);
		const dark = emitter(zero.scene) as { intensity: number; color: string };
		expect(dark.intensity).toBe(0);
		expect(linkedGlowEmission(dark.color, dark.intensity)).toEqual([0, 0, 0]);
		// The link and the group are intact in the zero variant: only the emitter's intensity moved.
		expect(model(zero.scene)).toEqual(model(base.scene));
		expect(zero.scene.clusters).toEqual(base.scene.clusters);
	});

	it('each diagnostic variant differs from the Study by exactly its one admitted change', async () => {
		const base = await sceneOf();
		const closed = await sceneOf('shutter-closed');
		const zero = await sceneOf('practical-zero');
		const entityIndex = (id: string) => base.scene.entities.findIndex((e) => e.id === id);
		expect(diff(base.scene, closed.scene)).toEqual([
			`$.entities.${entityIndex(STUDY_IDS.shutter)}.position.2`,
		]);
		expect(diff(base.scene, zero.scene)).toEqual([`$.entities.${entityIndex(STUDY_IDS.lampEmitter)}.intensity`]);
		expect(diff(base.layout, closed.layout)).toEqual([]);
		expect(diff(base.layout, zero.layout)).toEqual([]);
		expect(diff(base.recipe.project.units.camera.data, zero.recipe.project.units.camera.data)).toEqual([]);
	});
});
