/**
 * The Section sheet's Three resources (SL3c, D.1).
 *
 * One group in the sheet's own frame: an **opaque vellum** quad over the Face
 * rect, the Section's Paper ink over it, and Paper's selection/hover marks.
 *
 * The vellum writes depth, so it occludes the slab behind the cut. The ink uses
 * `createPaperScene(..., { depth: 'world' })`: main layer, depth-tested against
 * the vellum, no depth write and no giant Plan sheet of its own. A nearer Scene
 * body therefore stays in front of the sheet, which is A-S1's whole point.
 *
 * The sheet is **one-sided**: it is read from the removed side. A back-side ray
 * passes through (B.9), and the vellum face is not drawn from behind.
 */
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import {
	createPaperMarkScene,
	type PaperMarkSceneResources,
	type PaperMarkSet,
} from '../paper-marks';
import { PAPER_GROUND_INK, type PaperPlanDrawing } from '../paper-plan';
import { createPaperScene, type PaperSceneResources } from '../paper-scene';
import { type SectionFaceRect, type SectionFrame, sectionMatrixElements } from './section-frame';

/** The vellum sits this far behind the ink, so the ink always wins the depth test. */
const SECTION_VELLUM_BEHIND_METERS = 0.01;
/** Marks sit this far toward the eye; they are an overlay pass, never a fill. */
const SECTION_MARK_IN_FRONT_METERS = 0.001;

export type SectionSheetSceneResources = {
	readonly group: Group;
	readonly paper: PaperSceneResources;
	readonly marks: PaperMarkSceneResources;
	/** Swap only the selection/hover marks; the vellum and Paper ink stay mounted. */
	replaceMarks(marks: PaperMarkSet): void;
	dispose(): void;
};

export function createSectionSheetScene(input: {
	readonly drawing: PaperPlanDrawing;
	readonly marks: PaperMarkSet;
	readonly frame: SectionFrame;
	readonly face: SectionFaceRect;
	/** CSS pixels, for the fat lines' and marks' own widths. */
	readonly width: number;
	readonly height: number;
}): SectionSheetSceneResources {
	const group = new Group();
	group.name = 'StageSectionSheet';
	group.matrixAutoUpdate = false;
	group.matrix.fromArray([...sectionMatrixElements(input.frame)]);
	group.updateMatrixWorld(true);

	const uSpan = Math.max(1e-6, input.face.uMax - input.face.uMin);
	const vSpan = Math.max(1e-6, input.face.vMax - input.face.vMin);
	const centerU = (input.face.uMin + input.face.uMax) / 2;
	const centerV = (input.face.vMin + input.face.vMax) / 2;

	const vellumGeometry = new PlaneGeometry(uSpan, vSpan);
	// PlaneGeometry is in local XY with normal +Z. This maps it to local XZ with
	// normal +Y (toward the eye) and +y to −z, which is local `(u, 0, −v)`.
	vellumGeometry.rotateX(-Math.PI / 2);
	const vellumMaterial = new MeshBasicMaterial({
		fog: false,
		color: PAPER_GROUND_INK,
		side: 0, // FrontSide: the removed side only.
		depthTest: true,
		depthWrite: true,
		toneMapped: false,
	});
	const vellum = new Mesh(vellumGeometry, vellumMaterial);
	vellum.name = 'StageSectionVellum';
	vellum.position.set(centerU, -SECTION_VELLUM_BEHIND_METERS, -centerV);
	vellum.renderOrder = 1;
	vellum.frustumCulled = false;
	group.add(vellum);

	const paper = createPaperScene(input.drawing, [input.width, input.height], 0, {
		depth: 'world',
	});
	group.add(paper.group);

	const buildMarks = (marks: PaperMarkSet): PaperMarkSceneResources => {
		// The Section is mounted in the world: its marks obey foreground occlusion.
		const resources = createPaperMarkScene(marks, [input.width, input.height], {
			depthTest: true,
		});
		resources.group.position.y = SECTION_MARK_IN_FRONT_METERS;
		return resources;
	};
	let marks = buildMarks(input.marks);
	group.add(marks.group);

	return {
		group,
		paper,
		get marks(): PaperMarkSceneResources {
			return marks;
		},
		replaceMarks(next: PaperMarkSet): void {
			group.remove(marks.group);
			marks.dispose();
			marks = buildMarks(next);
			group.add(marks.group);
		},
		dispose(): void {
			group.clear();
			vellumGeometry.dispose();
			vellumMaterial.dispose();
			paper.dispose();
			marks.dispose();
			group.removeFromParent();
		},
	};
}
