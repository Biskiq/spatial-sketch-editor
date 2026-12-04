import type { ViewportEvaluation } from '@portfolio/camera-core/viewport';
import type { SectionEvaluation } from '@portfolio/layout-core/world';
import type { WallFaceFrame } from '$lib/layout/wall-face';
import type { StageSelectionEntry } from '../semantic-selection';
import { sectionSelectionIds } from '../section/paper-section';
import { createSectionEvaluator } from '../section/section-evaluation';
import { sectionFaceOf, sectionFrameOf, sectionWorldPoint } from '../section/section-frame';
import {
	sectionOccluderDepthAtCss,
	setPresentedSection,
	type PresentedSection,
} from '../section/section-resolved';
import {
	sectionDimensionMarks,
	sectionSourceBaseMeters,
	type SectionDimensionCssMark,
} from '../section/section-dimensions';
import type { WallFaceReadingPort } from '../../layout/wall-face-store';
import { contribution } from '../../workspace/region-ownership';
import type { StageReadSnapshot } from '../accepted-read';
import type { StageLens } from '../stage-session';
import type { StageShellState } from '../route/stage-shell-state.svelte';
import {
	resolveSlice,
	sectionParametersOf,
	sliceDepthItems,
	type ResolvedSlice,
} from '../slice/slice-cut';
import { createSliceDraw } from '../slice/slice-draw.svelte';
import { SLICE_FACE_KEY, sliceFaceFrame, sliceVerticalRange } from '../slice/slice-face';
import { sliceReading } from '../slice/slice-reading.svelte';
import { setResolvedSlice } from '../slice/slice-resolved';
import { stagePlanCut } from '../stage-plan-cut';
import { nextStoreySlabUndersides } from '../stage-reveal-interior';

/** Face's one refusal: the cut has nothing the Camera can square to. */
const SLICE_FACE_REFUSAL = "This cut can't be faced from here.";
/** Put back's refusal: the Slice still ends, and says so. */
const SLICE_PUT_BACK_REFUSAL = 'The view could not return. The Slice is put away.';

export function createSliceHost(input: {
	readonly draw: Parameters<typeof createSliceDraw>[0];
	readonly shell: Pick<
		StageShellState,
		'heightMeters' | 'heightLevelId' | 'heightTicks' | 'activeWorldTool' | 'setActiveWorldTool'
	>;
	readonly snapshot: () => StageReadSnapshot | null;
	readonly lens: () => StageLens;
	readonly previewing: () => boolean;
	/** A6's one Face reading, owned by its host; the Slice faces through this port. */
	readonly face: WallFaceReadingPort;
	readonly evaluation: () => ViewportEvaluation | null;
	/** The canonical primary selection: Section's x-ray and dimensions read it. */
	readonly selection: () => StageSelectionEntry | null;
}) {
	// The Slice's refusals go back through the same Stage notice the gesture uses.
	const notice = input.draw.notice;
	const { shell } = input;
	const sliceDraw = createSliceDraw(input.draw);
	const sectionEvaluator = createSectionEvaluator();
	/**
	 * The live Slice, resolved against the Sheet. World only: Preview is the visitor's
	 * as-built world and never receives a cut.
	 */
	const resolvedSlice = $derived.by((): ResolvedSlice | null => {
		const reading = sliceReading.reading;
		if (reading === null) return null;
		if (input.lens() !== 'world') return null;
		const snapshot = input.snapshot();
		if (snapshot === null) return null;
		return resolveSlice(reading, {
			sheetHeight: cutHeightMeters(),
			datumMeters: snapshot.domain.datumMeters,
		});
	});

	/**
	 * The Level reading's plane above the working datum. A Sheet-anchored Level
	 * cuts at the Sheet; `Reveal interior` cuts at the Plan cut the same horizon
	 * implies (§6.4), with the next storey's slab undersides, so the two can never
	 * disagree about where a storey is opened.
	 */
	function cutHeightMeters(): number {
		const reading = sliceReading.reading;
		const snapshot = input.snapshot();
		if (reading?.kind !== 'level' || reading.anchor !== 'plan-cut' || snapshot === null) {
			return shell.heightMeters;
		}
		const levels = snapshot.domain.levels;
		const levelId = shell.heightLevelId ?? snapshot.domain.layoutLevelId;
		const datum = levels.find((level) => level.id === levelId)?.elevationMeters ?? 0;
		const cut = stagePlanCut({
			levels,
			levelId,
			heightMeters: shell.heightMeters,
			nextStoreySlabUndersidesMeters: nextStoreySlabUndersides({
				geometry: snapshot.domain.geometry,
				levels,
				horizonMeters: datum + shell.heightMeters,
			}),
		});
		return cut.cutWorldMeters - snapshot.domain.datumMeters;
	}

	/**
	 * The Section's evaluation (SL3c). One evaluation per accepted change: the memo
	 * keys geometry identity, compile generation and value-equal parameters, reveal
	 * included, so a drag step or an Undo re-admission never evaluates twice.
	 */
	const sectionParameters = $derived.by(() => {
		if (!sliceReading.section || input.lens() !== 'world') return null;
		const resolved = resolvedSlice;
		if (resolved === null || resolved.kind !== 'drawn') return null;
		const base = sectionParametersOf(resolved);
		if (base === null) return null;
		return { ...base, reveal: [...sectionSelectionIds(input.selection())] };
	});
	const sectionEvaluation = $derived.by((): SectionEvaluation | null => {
		const parameters = sectionParameters;
		if (parameters === null) return null;
		const snapshot = input.snapshot();
		if (snapshot === null) return null;
		const result = sectionEvaluator.evaluate({
			geometry: snapshot.domain.geometry,
			generationId: snapshot.compileGeneration,
			parameters,
		});
		return result.kind === 'evaluated' ? result.section : null;
	});

	/**
	 * The selection's x-ray set. It deliberately reads no Camera value: an orbit
	 * or a projection change must not mint a new set, or the sheet's Paper
	 * resources would be rebuilt for a view-only change.
	 */
	const sectionXrayIds = $derived.by(() => sectionSelectionIds(input.selection()));

	/** The presented Section, only in the 3d reading: Plan never mounts a sheet. */
	const presentedSection = $derived.by((): PresentedSection | null => {
		const evaluation = sectionEvaluation;
		if (evaluation === null) return null;
		if (input.evaluation()?.renderedReading !== '3d') return null;
		const frame = sectionFrameOf(evaluation.parameters);
		const range = sliceVerticalRange(
			input.snapshot()?.domain.geometry ?? null,
			evaluation.parameters.datumMeters,
		);
		const face = sectionFaceOf(evaluation.parameters, range);
		const xrayIds = sectionXrayIds;
		const stage = input.draw.facade();
		const id = stage?.evaluationId() ?? null;
		const rect = input.evaluation()?.rect ?? null;
		if (stage === null || stage === undefined || id === null || rect === null) {
			return { evaluation, frame, face, css: null, xrayIds };
		}
		const corners: (readonly [number, number])[] = [];
		for (const [u, v] of [
			[face.uMin, face.vMin],
			[face.uMax, face.vMin],
			[face.uMax, face.vMax],
			[face.uMin, face.vMax],
		] as const) {
			const projected = stage.projectWorld(sectionWorldPoint(frame, u, v), id);
			if (projected.kind !== 'projected') return { evaluation, frame, face, css: null, xrayIds };
			corners.push([projected.css[0] - rect.left, projected.css[1] - rect.top]);
		}
		return { evaluation, frame, face, css: corners, xrayIds };
	});

	/**
	 * Publish the resolved reading to the plain-module pick providers.
	 *
	 * `layout.adapter.ts` is created by an adapter factory, not by a component, so it
	 * reads the same value through this mirror (the shape `liftedSourcesNow` already
	 * uses). Written here — the one place the value is derived — so no consumer can
	 * hold a cut the Canvas is not drawing. The Section mirror follows the same rule.
	 */
	function attachMirror(): void {
		$effect(() => {
			setResolvedSlice(resolvedSlice);
		});
		$effect(() => {
			setPresentedSection(presentedSection);
		});
	}

	/**
	 * The Slice pill: **Cut at {h} m · depth ▾ · Put back**. Its depth rows are the
	 * Sheet's own ticks strictly below the cut, labelled as the Sheet labels them,
	 * and there are no disabled rows: an item that could not be below the cut is not
	 * offered at all.
	 */
	const slicePill = $derived.by(() => {
		const reading = sliceReading.reading;
		if (reading === null) return null;
		if (reading.kind === 'drawn') {
			return {
				mode: 'drawn' as const,
				cutLabel: 'Drawn cut',
				depthLabel: `${reading.depthMeters.toFixed(2)} m`,
				items: [],
				onDepth: () => {},
				onFlip: () => flipSlice(),
				onFace: () => faceSlice(),
				sectionOn: sliceReading.section,
				onSection: () => toggleSection(),
				onPutBack: () => putBackSlice(),
			};
		}
		const items = sliceDepthItems({
			reading,
			sheetHeightMeters: cutHeightMeters(),
			ticks: shell.heightTicks,
		});
		const depth = reading.depth;
		const current =
			depth.kind === 'below'
				? items.find(
						(item) => item.kind === 'below' && Math.abs(item.meters - depth.meters) <= 1e-3,
					)
				: undefined;
		const depthLabel =
			depth.kind === 'below'
				? (current?.label ?? `${depth.meters.toFixed(2)} m below`)
				: 'To the floor';
		return {
			cutLabel: cutHeightMeters().toFixed(2),
			depthLabel,
			items: items.map((item) =>
				item.kind === 'below'
					? { kind: item.kind, label: item.label, checked: item.checked, meters: item.meters }
					: { kind: item.kind, label: item.label, checked: item.checked },
			),
			onDepth: (item: { readonly kind: 'to-floor' | 'below'; readonly meters?: number }) => {
				sliceReading.setDepth(
					item.kind === 'below' && item.meters !== undefined
						? { kind: 'below', meters: item.meters }
						: { kind: 'to-floor' },
				);
			},
			onPutBack: () => putBackSlice(),
		};
	});

	/**
	 * The drawn cut's own Face frame: the cut's extent and the direction into the
	 * slab, over the compiled Layout's vertical range. It never reads the eye, so
	 * the same cut frames identically before and after an orbit or a Flip.
	 */
	function faceFrame(): WallFaceFrame | null {
		const resolved = resolvedSlice;
		if (resolved === null || resolved.kind !== 'drawn') return null;
		const geometry = input.snapshot()?.domain.geometry ?? null;
		return sliceFaceFrame(resolved, sliceVerticalRange(geometry, resolved.origin[1]));
	}

	/**
	 * Face squares the one Camera to the cut. The first press captures the entry
	 * standpoint; every later press **reframes**, so repeated Face, an orbit, Flip
	 * and a replaced cut all still Put back to where Face first started.
	 */
	function faceSlice(): void {
		const frame = faceFrame();
		if (frame === null) {
			notice(SLICE_FACE_REFUSAL);
			return;
		}
		const outcome = input.face.isActive(SLICE_FACE_KEY)
			? input.face.reframe({ frame })
			: input.face.face({ wallId: SLICE_FACE_KEY, frame });
		if (outcome.kind === 'refused') {
			notice(SLICE_FACE_REFUSAL);
			return;
		}
		notice('');
	}

	/** Section squares the cut's face, then mounts the reading on it. */
	function toggleSection(): void {
		if (sliceReading.section) {
			sliceReading.setSection(false);
			return;
		}
		const frame = faceFrame();
		if (frame === null) {
			notice(SLICE_FACE_REFUSAL);
			return;
		}
		if (!input.face.isActive(SLICE_FACE_KEY)) {
			if (input.face.face({ wallId: SLICE_FACE_KEY, frame }).kind === 'refused') {
				notice(SLICE_FACE_REFUSAL);
				return;
			}
		}
		sliceReading.setSection(true);
		notice('');
	}

	/** Flip reverses the removed side, and re-faces when the cut is faced. */
	function flipSlice(): void {
		sliceDraw.flip();
		if (!input.face.isActive(SLICE_FACE_KEY)) return;
		const frame = faceFrame();
		if (frame === null) return;
		if (input.face.reframe({ frame }).kind === 'refused') notice(SLICE_FACE_REFUSAL);
	}

	/**
	 * Put back restores the exact entry standpoint, then ends the Slice. A refused
	 * return still ends it: the reading is dropped without moving the Camera, and
	 * the notice says so.
	 */
	function putBackSlice(): void {
		sliceDraw.disarm();
		if (input.face.isActive(SLICE_FACE_KEY)) {
			if (input.face.putBack(SLICE_FACE_KEY).kind === 'refused') {
				input.face.clear();
				notice(SLICE_PUT_BACK_REFUSAL);
			}
		}
		sliceReading.putBack();
		shell.setActiveWorldTool('select');
	}

	const sliceDraftWorld = $derived.by(() => {
		const draft = sliceDraw.view().draft;
		return draft === null ? null : { start: draft.start, end: draft.end };
	});
	const sliceDraftOverlay = $derived.by(() => {
		const draft = sliceDraw.view().draft;
		const stage = input.draw.facade();
		const id = stage?.evaluationId() ?? null;
		const rect = input.evaluation()?.rect ?? null;
		if (draft === null || stage === null || id === null || rect === null) return null;
		const project = (
			point: readonly [number, number, number],
		): readonly [number, number] | null => {
			const projected = stage.projectWorld(point, id);
			return projected.kind === 'projected'
				? [projected.css[0] - rect.left, projected.css[1] - rect.top]
				: null;
		};
		const from = project(draft.start);
		const to = project(draft.end);
		return from === null || to === null ? null : { from, to, label: draft.label };
	});

	function clear(): void {
		sliceDraw.disarm();
		// The Slice's Face reading ends with the Slice, without a Camera move. A
		// Wall, floor or Region Section that replaced it belongs to its own owner
		// and is left alone.
		if (input.face.isActive(SLICE_FACE_KEY)) input.face.clear();
		sliceReading.clear();
		setResolvedSlice(null);
		setPresentedSection(null);
	}

	function level(): void {
		sliceDraw.disarm();
		// Level replaces the drawn reading, and the Face standpoint belonged to the cut
		// that owned it: it ends here, without a Camera move, so Level's Put back can
		// never return to a cut that is no longer there. A Wall, floor or Region
		// Section that replaced the reading keeps its own standpoint.
		if (sliceReading.reading?.kind === 'drawn' && input.face.isActive(SLICE_FACE_KEY)) {
			input.face.clear();
		}
		sliceReading.level();
	}

	/** `Reveal interior` (§6.5): the Level reading at the Plan cut; Put back is unchanged. */
	function revealInterior(): void {
		sliceDraw.disarm();
		if (sliceReading.reading?.kind === 'drawn' && input.face.isActive(SLICE_FACE_KEY)) {
			input.face.clear();
		}
		sliceReading.revealInterior();
	}

	function draw(): void {
		sliceDraw.arm();
		shell.setActiveWorldTool('slice');
	}

	function attachTeardown(): void {
		$effect(() => {
			if (input.lens() === 'world') return;
			// The Slice reads the world Stage: leaving the lens ends it exactly as a replaced
			// project does, or the pill would offer a cut over an uncut Stage.
			if (!sliceReading.isActive()) return;
			clear();
		});
		$effect(() => {
			// Changing the World row away from Slice ends the drawn gesture; the cut
			// itself stays and is edited after Put back or under Select as usual.
			if (shell.activeWorldTool !== 'slice' && sliceDraw.armed) sliceDraw.disarm();
		});
		$effect(() => {
			// Preview is the visitor's as-built world: it never receives a cut or its
			// Face reading, so opening it ends both without moving the Camera.
			if (!input.previewing()) return;
			if (!sliceReading.isActive()) return;
			clear();
		});
	}

	/** The sheet's dimensions, projected through the evaluation it was drawn with. */
	const sectionDimensions = $derived.by((): readonly SectionDimensionCssMark[] => {
		const presented = presentedSection;
		if (presented === null || presented.css === null) return [];
		const stage = input.draw.facade();
		const id = stage?.evaluationId() ?? null;
		const rect = input.evaluation()?.rect ?? null;
		if (stage === null || stage === undefined || id === null || rect === null) return [];
		const selected = presented.xrayIds.size === 1 ? [...presented.xrayIds][0]! : null;
		// A vertical dimension measures from the selected subject's own base, not
		// the Section's working datum: an upper Wall keeps its storey height.
		const membership =
			selected === null
				? undefined
				: presented.evaluation.membership.find((row) => row.sourceId === selected);
		const snapshot = input.snapshot();
		const baseMeters =
			snapshot === null || membership === undefined
				? null
				: sectionSourceBaseMeters(snapshot.domain.geometry, membership.sourceKind, selected!);
		const out: SectionDimensionCssMark[] = [];
		for (const mark of sectionDimensionMarks(presented.evaluation, selected, baseMeters)) {
			const project = (point: readonly [number, number]): readonly [number, number] | null => {
				const projected = stage.projectWorld(
					sectionWorldPoint(presented.frame, point[0], point[1]),
					id,
				);
				return projected.kind === 'projected'
					? [projected.css[0] - rect.left, projected.css[1] - rect.top]
					: null;
			};
			const a = project(mark.a);
			const b = project(mark.b);
			if (a !== null && b !== null) out.push({ ...mark, a, b });
		}
		return out;
	});

	const canvas = contribution<'layout-readings', 'canvas'>()({
		get resolvedSlice() {
			return resolvedSlice;
		},
		get presentedSection() {
			return presentedSection;
		},
		get sliceDraft() {
			return sliceDraftWorld;
		},
	});
	const viewport = contribution<'layout-readings', 'viewport'>()({
		get slice() {
			return slicePill;
		},
	});
	const overlay = contribution<'layout-readings', 'overlay'>()({
		get sliceDraft() {
			return sliceDraftOverlay;
		},
		get sectionDimensions() {
			return sectionDimensions;
		},
	});

	attachTeardown();
	return {
		canvas,
		viewport,
		overlay,
		attachMirror,
		attachTeardown,
		clear,
		level,
		revealInterior,
		draw,
		controller: sliceDraw,
		resolved: () => resolvedSlice,
		active: () => sliceReading.isActive(),
		get mode() {
			return sliceReading.reading?.kind ?? null;
		},
		putBack: putBackSlice,
		sectionOn: () => sliceReading.section,
		toggleSection,
		presentedSection: () => presentedSection,
		sectionOccluder: (css: readonly [number, number], evaluation: ViewportEvaluation) =>
			sectionOccluderDepthAtCss(css, evaluation, evaluation.token),
	};
}
