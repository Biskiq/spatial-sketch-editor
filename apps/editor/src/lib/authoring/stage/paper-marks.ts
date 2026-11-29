/**
 * Selection and hover ink on Paper**.
 *
 * Paper already owns the Plan drawing (`buildPaperPlan`). This module does not
 * evaluate, project or regroup anything: it filters that drawing's own entries by
 * the selected identity and re-strokes exactly those entries above the sheet.
 *
 * The result is deliberately two small structures rather than a second drawing
 * system:
 *
 * - a **gold** pass for the primary selection: a translucent fill under a solid
 *  contour, so a selected Room, Opening or Scene footprint reads as one identity.
 *  A Scene fill reads from the polygons `buildPaperPlan` already retained,
 *  and keeps the fill under cut ink. A cut Wall's poché keeps its black ink with no
 *  tint is repainted in gold from the same cut polygons;
 * - a **quiet neutral** contour for hover, never gold (gold means selected);
 * - the **erase** treatment: the armed Eraser's winner in red dashes, drawn
 *  above the selection so it reads even on the selected subject.
 *
 * Every mark is depth-test-free. Contours are ordered above
 * `PAPER_LAYER.sceneFootprint`; the selection fill sits
 * above the cut poché and under the cut stroke. Nothing writes `Object3D.visible`;
 * the Paper layer is mounted only when Paper is the visible reading, and the
 * mat's mesh ink is a separate component that is unmounted instead.
 */
import { Color, DoubleSide, Group, Mesh, MeshBasicMaterial, type Material } from 'three';
import {
	createPaperFillGeometry,
	unionPaperFillPolygons,
	type PaperFillPolygons,
} from './paper-fill-geometry';
import { Line2NodeMaterial } from 'three/webgpu';
import { Line2 } from 'three/addons/lines/webgpu/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import { sameReference, type StageSelectionEntry } from './semantic-selection';
import { STAGE_ERASE_INK } from './stage-eraser';
import { SPATIAL_PAINT_ROLES } from '$lib/design/spatial-paint';

/** What a Paint release will change: the cobalt of every proposal. */
const STAGE_PAINT_INK = SPATIAL_PAINT_ROLES.proposal;
import { contourPolylines } from './shell/stage-outline';
import {
	PAPER_LAYER,
	PAPER_LINE_STYLE,
	STAGE_OVERLAY_LAYER,
	unionOutline,
	type PaperPlanDrawing,
	type PaperSegment,
} from './paper-plan';

/** PLATE's selection gold: the translucent fill under a selected subject. */
export const PAPER_SELECTION_INK = '#d4ad45';
/** The dark-gold Paper selection edge, the wireframe's own value. */
export const PAPER_SELECTION_EDGE_INK = '#74560c';
/** The same quiet neutral as the mat's ink: never gold, and legible on a halo. */
export const PAPER_HOVER_INK = '#4f8f6c';
/** The dark halo the mark vocabulary uses to hold a light line over any sheet. */
export const PAPER_MARK_HALO_INK = '#152c26';
/** A cut contour's widths: dark gold holds on Paper, bright gold on the black poché. */
export const PAPER_CUT_SELECTION_EDGE_WIDTH_CSS = 2;
export const PAPER_CUT_SELECTION_CORE_WIDTH_CSS = 2;

/** Contours sit above the drawing; the selection fill sits under cut ink. */
export const PAPER_MARK_LAYER = {
	hoverHalo: PAPER_LAYER.sceneFootprint + 8,
	hover: PAPER_LAYER.sceneFootprint + 9,
	// A fill sits under the cut poché (39), so a Room's tint stops at its Walls'
	// faces and never browns the ink or reveals the per-span strokes on it.
	selectionTint: PAPER_LAYER.cut - 1.5,
	// A Room's boundary is its Walls' centreline, so its contour sits under their
	// poché too, and shows only where no Wall stands.
	roomContourHalo: PAPER_LAYER.cut - 1.4,
	roomContour: PAPER_LAYER.cut - 1.3,
	selectionHalo: PAPER_LAYER.sceneFootprint + 11,
	selectionLine: PAPER_LAYER.sceneFootprint + 12,
	eraseHalo: PAPER_LAYER.sceneFootprint + 13,
	erase: PAPER_LAYER.sceneFootprint + 14,
	paintHalo: PAPER_LAYER.sceneFootprint + 13,
	paint: PAPER_LAYER.sceneFootprint + 14,
} as const;

export type PaperMarkTone = 'selection' | 'hover' | 'erase' | 'paint';

/** One elevation's contour; the union of a filled subject has no internal edges. */
export type PaperMarkContour = {
	readonly elevationMeters: number;
	readonly segments: readonly PaperSegment[];
	/** Preserve a symbol line's own dash semantics through selection ink. */
	readonly dashed?: boolean;
	/** The boundary of cut poché, stroked two-tone when selected. */
	readonly cut?: boolean;
	/** A Room floor's boundary, which runs inside its Walls' poché. */
	readonly roomFloor?: boolean;
};

export type PaperMarkGeometry = {
	/** Filled polygons the selection tints; the contour below is their boundary. */
	readonly fills: readonly PaperFillPolygons[];
	readonly cutFills?: readonly PaperFillPolygons[];
	readonly contours: readonly PaperMarkContour[];
	/** Opening symbols replace their base ink with gold while selected. */
	readonly selectedOpening?: boolean;
};

export type PaperMarkSet = {
	readonly selection: PaperMarkGeometry;
	readonly hover: PaperMarkGeometry;
	/** The armed Eraser's winner; empty unless the hover tone is `erase`. */
	readonly erase: PaperMarkGeometry;
	/** The armed Paint's winner, in the proposal cobalt; empty unless the tone is `paint`. */
	readonly paint: PaperMarkGeometry;
};

const EMPTY_GEOMETRY: PaperMarkGeometry = { fills: [], contours: [] };

/**
 * A selected filled subject is painted as one contiguous region.
 *
 * A curved Wall compiles to many solid spans, and painting those spans as
 * separate gold polygons lets their shared edges show through the translucent
 * mark as a row of dark ticks. Unioning the same fills first removes those
 * internal edges while the union outline supplies the real perimeter.
 */
function unionSelectedFills(
	fills: readonly PaperPlanDrawing['fills'][number][],
): { readonly fill: PaperFillPolygons; readonly cut: boolean }[] {
	const groups = new Map<
		string,
		{ elevationMeters: number; cut: boolean; polygons: (readonly LayoutVec2[])[] }
	>();
	for (const fill of fills) {
		const key = `${fill.treatment}:${fill.elevationMeters}`;
		const group = groups.get(key) ?? {
			elevationMeters: fill.elevationMeters,
			cut: fill.treatment === 'cut',
			polygons: [],
		};
		group.polygons.push(...fill.polygons);
		groups.set(key, group);
	}
	const unioned: { fill: PaperFillPolygons; cut: boolean }[] = [];
	for (const group of groups.values()) {
		const union = group.polygons.length > 1 ? unionPaperFillPolygons(group.polygons) : null;
		unioned.push({
			fill: {
				elevationMeters: group.elevationMeters,
				...(union ?? { polygons: group.polygons }),
			},
			cut: group.cut,
		});
	}
	return unioned;
}

function groupByElevation<T>(
	entries: readonly T[],
	elevationOf: (entry: T) => number,
): Map<number, T[]> {
	const groups = new Map<number, T[]>();
	for (const entry of entries) {
		const elevation = elevationOf(entry);
		const group = groups.get(elevation) ?? [];
		group.push(entry);
		groups.set(elevation, group);
	}
	return groups;
}

/**
 * The drawing entries one selection identity owns.
 *
 * A Layout subject is addressed by its canonical subject id, which is exactly the
 * `sourceId` the Plan representation already publishes for Walls, Openings,
 * Objects and Room floors. A Scene identity is a footprint's `entityId`. No other
 * identity is forced into this vocabulary.
 *
 * A filled subject is stroked from the **union** of its fills. A Wall is emitted as
 * one band per compiled solid span, so stroking the per-span lines would draw a
 * tick at every shared span boundary; `unionOutline` leaves only the real edge.
 *
 * A Scene group is one identity over its member bodies, so its mark is the union
 * of every member's footprint: hovering or selecting any member marks the whole
 * group.
 */
function geometryOf(
	drawing: PaperPlanDrawing,
	entry: StageSelectionEntry,
	clusterMembers: (clusterId: string) => readonly string[],
): PaperMarkGeometry {
	const id = entry.reference.subject.id;
	if (entry.reference.domain === 'layout') {
		const fills = drawing.fills.filter((fill) => fill.sourceId === id);
		const lines = drawing.lines.filter((line) => line.sourceId === id);
		const contours: PaperMarkContour[] = [];
		for (const cut of [true, false]) {
			const group = fills.filter((fill) => (fill.treatment === 'cut') === cut);
			for (const [elevationMeters, level] of groupByElevation(
				group,
				(fill) => fill.elevationMeters,
			)) {
				const segments = unionOutline(level.flatMap((fill) => fill.polygons));
				const roomFloor = !cut && level.some((fill) => fill.treatment === 'room-floor');
				contours.push({
					elevationMeters,
					segments,
					...(cut ? { cut } : {}),
					...(roomFloor ? { roomFloor } : {}),
				});
			}
		}
		// A cut line duplicates the fill boundary (and would draw one tick per
		// compiled Wall span); projected, hidden and symbol lines are extra geometry
		// the subject still owns, so they remain part of its identity.
		const extra =
			fills.length > 0 ? lines.filter((candidate) => candidate.stream !== 'cut') : lines;
		const lineGroups = new Map<
			string,
			{ elevationMeters: number; dashed: boolean; segments: PaperSegment[] }
		>();
		for (const line of extra) {
			const dashed = line.dashed ?? PAPER_LINE_STYLE[line.treatment].dashed;
			const key = `${line.elevationMeters}:${dashed}`;
			const group = lineGroups.get(key) ?? {
				elevationMeters: line.elevationMeters,
				dashed,
				segments: [],
			};
			group.segments.push(...line.segments);
			lineGroups.set(key, group);
		}
		for (const group of lineGroups.values()) {
			contours.push({
				elevationMeters: group.elevationMeters,
				segments: group.segments,
				dashed: group.dashed,
			});
		}
		const painted = unionSelectedFills(fills);
		return {
			fills: painted.map((entry) => entry.fill),
			cutFills: painted.filter((entry) => entry.cut).map((entry) => entry.fill),
			contours,
			...(entry.reference.subject.kind === 'opening' ? { selectedOpening: true } : {}),
		};
	}
	if (entry.reference.domain === 'scene') {
		const ids = new Set(
			entry.reference.subject.kind === 'cluster'
				? clusterMembers(entry.reference.subject.id)
				: [id],
		);
		const footprints = drawing.footprints.filter((footprint) => ids.has(footprint.entityId));
		// Paper already retained the projection's own polygons: a primitive or an
		// approved model's ring, a tilted form's triangles. The mark overlay tints
		// exactly those, and never fabricates a bounding box when a footprint retains
		// no fillable ring. A tilted form's triangles overlap in plan, so an elevation
		// with several polygons tints their union: no part of the subject is tinted
		// twice, and a single retained ring is drawn exactly as Paper kept it.
		const fillable = footprints.filter((footprint) => footprint.polygons.length > 0);
		const fills: PaperFillPolygons[] = [
			...groupByElevation(fillable, (footprint) => footprint.elevationMeters),
		].map(([elevationMeters, group]) => {
			const polygons = group.flatMap((footprint) => footprint.polygons);
			if (polygons.length === 1) return { elevationMeters, polygons };
			const union = unionPaperFillPolygons(polygons);
			return union === null ? { elevationMeters, polygons } : { elevationMeters, ...union };
		});
		const contours = [
			...groupByElevation(footprints, (footprint) => footprint.elevationMeters),
		].map(([elevationMeters, group]) => ({
			elevationMeters,
			segments: group.flatMap((footprint) => footprint.segments),
		}));
		return { fills, contours };
	}
	return EMPTY_GEOMETRY;
}

/** The selected identity, plus hover only when it is a different subject. */
export function paperMarkSet(
	drawing: PaperPlanDrawing,
	selection: StageSelectionEntry | null,
	hover: StageSelectionEntry | null,
	hoverTone: 'hover' | 'erase' | 'paint' = 'hover',
	clusterMembers: (clusterId: string) => readonly string[] = () => [],
	selectionSet: readonly StageSelectionEntry[] = [],
): PaperMarkSet {
	const marks = selectionSet.map((entry) => geometryOf(drawing, entry, clusterMembers));
	const selected =
		selection !== null
			? geometryOf(drawing, selection, clusterMembers)
			: marks.length === 0
				? EMPTY_GEOMETRY
				: {
						fills: marks.flatMap((mark) => mark.fills),
						cutFills: marks.flatMap((mark) => mark.cutFills ?? []),
						contours: marks.flatMap((mark) => mark.contours),
					};
	if (hoverTone === 'erase') {
		return {
			selection: selected,
			hover: EMPTY_GEOMETRY,
			erase: hover === null ? EMPTY_GEOMETRY : geometryOf(drawing, hover, clusterMembers),
			paint: EMPTY_GEOMETRY,
		};
	}
	if (hoverTone === 'paint') {
		return {
			selection: selected,
			hover: EMPTY_GEOMETRY,
			erase: EMPTY_GEOMETRY,
			paint: hover === null ? EMPTY_GEOMETRY : geometryOf(drawing, hover, clusterMembers),
		};
	}
	const hovered =
		hover === null || (selection !== null && sameReference(hover.reference, selection.reference))
			? EMPTY_GEOMETRY
			: geometryOf(drawing, hover, clusterMembers);
	return { selection: selected, hover: hovered, erase: EMPTY_GEOMETRY, paint: EMPTY_GEOMETRY };
}

export type PaperMarkSceneResources = {
	readonly group: Group;
	/** Follow the Paper drawing's settle-in; 0 → 1. */
	setFade(fade: number): void;
	dispose(): void;
};

type FadeEntry = {
	readonly material: Material & { opacity: number };
	readonly baseOpacity: number;
};

function linePositions(geometry: PaperMarkGeometry): number[][] {
	const positions: number[][] = [];
	for (const contour of geometry.contours) {
		const segments: number[] = [];
		for (const [start, end] of contour.segments) {
			segments.push(
				start[0],
				contour.elevationMeters,
				start[1],
				end[0],
				contour.elevationMeters,
				end[1],
			);
		}
		for (const chain of contourPolylines(segments)) positions.push(Array.from(chain));
	}
	return positions;
}

/**
 * Build the overlay group for one mark set.
 *
 * Lines are one fat-line batch per tone, fills one batch at their original elevations. Every object
 * is ordered above the drawing it annotates. Paper's own marks are on
 * `STAGE_OVERLAY_LAYER` with `depthTest: false`, so the re-stroke can never be
 * hidden by the sheet it annotates.
 *
 * A **world** mark set (the Section sheet) instead keeps the default layer and
 * tests depth. The Section is a physical reading mounted in the world: when a
 * Scene body stands between the eye and the vellum, a selection or hover mark
 * on the hidden part of the sheet must be occluded with it, not float over the
 * obstruction. The mark still sits in front of the vellum and the ink, so it is
 * never hidden by the drawing it annotates.
 */
export type PaperMarkSceneOptions = {
	/** Depth-test marks against the world; false (Paper's own default) is the overlay pass. */
	readonly depthTest?: boolean;
};

export function createPaperMarkScene(
	marks: PaperMarkSet,
	_resolution: readonly [number, number],
	options: PaperMarkSceneOptions = {},
): PaperMarkSceneResources {
	const depthTest = options.depthTest === true;
	const group = new Group();
	group.name = 'StagePaperMarks';
	if (!depthTest) group.layers.set(STAGE_OVERLAY_LAYER);
	const disposables: { dispose(): void }[] = [];
	const fades: FadeEntry[] = [];

	const addLine = (
		geometry: PaperMarkGeometry,
		ink: string,
		widthCssPx: number,
		opacity: number,
		renderOrder: number,
		dashed = false,
	): void => {
		for (const positions of linePositions(geometry)) {
			const lineGeometry = new LineGeometry();
			lineGeometry.setPositions(new Float32Array(positions));
			const material = new Line2NodeMaterial({
				fog: false,
				color: new Color(ink).getHex(),
				linewidth: widthCssPx,
				transparent: true,
				opacity,
				depthTest,
				depthWrite: false,
				// PLATE inks are semantic colors; tone mapping would shift the gold.
				toneMapped: false,
				dashed,
				// Dash lengths are world meters on the sheet.
				...(dashed ? { dashSize: 0.12, gapSize: 0.08 } : {}),
			});
			const object = new Line2(lineGeometry, material);
			if (dashed) object.computeLineDistances();
			object.renderOrder = renderOrder;
			object.frustumCulled = false;
			if (!depthTest) object.layers.set(STAGE_OVERLAY_LAYER);
			group.add(object);
			disposables.push(lineGeometry, material);
			fades.push({ material, baseOpacity: material.opacity });
		}
	};

	// Hover: a restrained light contour held by the vocabulary's dark halo, so it
	// reads over vellum and over a cut band without ever borrowing selection gold.
	const hoveredRoom = {
		fills: [],
		contours: marks.hover.contours.filter((contour) => contour.roomFloor),
	};
	const hoverLines = {
		fills: [],
		contours: marks.hover.contours.filter((contour) => !contour.roomFloor),
	};
	addLine(hoverLines, PAPER_HOVER_INK, 2.5, 0.4, PAPER_MARK_LAYER.hoverHalo);
	addLine(hoverLines, PAPER_HOVER_INK, 2.5, 1, PAPER_MARK_LAYER.hover);
	addLine(hoveredRoom, PAPER_MARK_HALO_INK, 2, 0.5, PAPER_MARK_LAYER.roomContour);
	// A Room's contour is under its Walls, so a faint tint is what shows the hover.
	const roomHoverGeometry =
		hoveredRoom.contours.length > 0 ? createPaperFillGeometry(marks.hover.fills) : null;
	if (roomHoverGeometry !== null) {
		const material = new MeshBasicMaterial({
			fog: false,
			color: new Color(PAPER_MARK_HALO_INK).getHex(),
			side: DoubleSide,
			transparent: true,
			opacity: 0.08,
			depthTest,
			depthWrite: false,
			toneMapped: false,
		});
		const mesh = new Mesh(roomHoverGeometry, material);
		mesh.renderOrder = PAPER_MARK_LAYER.selectionTint;
		mesh.frustumCulled = false;
		if (!depthTest) mesh.layers.set(STAGE_OVERLAY_LAYER);
		group.add(mesh);
		disposables.push(roomHoverGeometry, material);
		fades.push({ material, baseOpacity: material.opacity });
	}

	const tintGeometry = createPaperFillGeometry(
		marks.selection.fills.filter((fill) => !marks.selection.cutFills?.includes(fill)),
	);
	if (tintGeometry !== null) {
		const material = new MeshBasicMaterial({
			fog: false,
			color: new Color(PAPER_SELECTION_INK).getHex(),
			side: DoubleSide,
			transparent: true,
			opacity: 0.22,
			depthTest,
			depthWrite: false,
			toneMapped: false,
		});
		const mesh = new Mesh(tintGeometry, material);
		mesh.renderOrder = PAPER_MARK_LAYER.selectionTint;
		mesh.frustumCulled = false;
		if (!depthTest) mesh.layers.set(STAGE_OVERLAY_LAYER);
		group.add(mesh);
		disposables.push(tintGeometry, material);
		fades.push({ material, baseOpacity: material.opacity });
	}

	// Repaint the selected canonical cut polygons, above cut ink and below their perimeter.
	const cutGeometry = createPaperFillGeometry(marks.selection.cutFills ?? []);
	if (cutGeometry !== null) {
		const material = new MeshBasicMaterial({
			fog: false,
			color: new Color(PAPER_SELECTION_INK).getHex(),
			side: DoubleSide,
			transparent: true,
			opacity: 1,
			depthTest,
			depthWrite: false,
			toneMapped: false,
		});
		const mesh = new Mesh(cutGeometry, material);
		mesh.renderOrder = PAPER_MARK_LAYER.selectionHalo - 0.1;
		mesh.frustumCulled = false;
		if (!depthTest) mesh.layers.set(STAGE_OVERLAY_LAYER);
		group.add(mesh);
		disposables.push(cutGeometry, material);
		fades.push({ material, baseOpacity: 1 });
	}

	if (marks.selection.selectedOpening) {
		// Paper hides this Opening's base instance range while selected, so the
		// symbol itself reads as gold; a dark under-stroke would turn it brown.
		for (const dashed of [false, true]) {
			const symbol = {
				fills: [],
				contours: marks.selection.contours.filter((contour) => contour.dashed === dashed),
			};
			addLine(symbol, PAPER_SELECTION_INK, 2, 1, PAPER_MARK_LAYER.selectionLine, dashed);
		}
	} else {
		// Selection: the dark-gold edge over the same dark halo as
		// hover. The tint above sits under the cut poché, so a subject's identity reads
		// without hiding the Plan.
		const room = {
			fills: [],
			contours: marks.selection.contours.filter((contour) => contour.roomFloor),
		};
		addLine(room, PAPER_MARK_HALO_INK, 4.5, 0.9, PAPER_MARK_LAYER.roomContourHalo);
		addLine(room, PAPER_SELECTION_EDGE_INK, 2.5, 1, PAPER_MARK_LAYER.roomContour);
		const plain = {
			fills: [],
			contours: marks.selection.contours.filter((contour) => !contour.cut && !contour.roomFloor),
		};
		addLine(plain, PAPER_MARK_HALO_INK, 4.5, 0.9, PAPER_MARK_LAYER.selectionHalo);
		addLine(plain, PAPER_SELECTION_EDGE_INK, 2.5, 1, PAPER_MARK_LAYER.selectionLine);
		// A cut Wall: no tint, so its poché stays crisp black. Neither gold holds on both
		// Paper and ink, so the contour is both.
		const cut = { fills: [], contours: marks.selection.contours.filter((contour) => contour.cut) };
		addLine(
			cut,
			PAPER_SELECTION_EDGE_INK,
			PAPER_CUT_SELECTION_EDGE_WIDTH_CSS,
			1,
			PAPER_MARK_LAYER.selectionHalo,
		);
	}

	// Erase: red dashes over a dark halo, above the selection it may be naming.
	addLine(marks.erase, PAPER_MARK_HALO_INK, 4, 0.7, PAPER_MARK_LAYER.eraseHalo);
	addLine(marks.erase, STAGE_ERASE_INK, 2.2, 1, PAPER_MARK_LAYER.erase, true);
	// Paint: cobalt dashes, the proposal hue, because the next release will change this.
	addLine(marks.paint, PAPER_MARK_HALO_INK, 4, 0.7, PAPER_MARK_LAYER.paintHalo);
	addLine(marks.paint, STAGE_PAINT_INK, 2.2, 1, PAPER_MARK_LAYER.paint, true);

	return {
		group,
		setFade(fade: number): void {
			const clamped = Math.min(1, Math.max(0, fade));
			for (const entry of fades) entry.material.opacity = entry.baseOpacity * clamped;
		},
		dispose(): void {
			group.clear();
			for (const disposable of disposables) disposable.dispose();
			fades.length = 0;
			disposables.length = 0;
		},
	};
}
