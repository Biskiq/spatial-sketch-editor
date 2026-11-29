<script lang="ts">
	/**
	 * The Section's mounted sheet (SL3c, D.1).
	 *
	 * Mounted only while Section is presented: the 3d reading, Section on, no
	 * Plan Sheet, no Face frame. It draws the opaque vellum, the Section's Paper
	 * ink and its own selection/hover marks in one group.
	 *
	 * The presented object gains a new projected quad on every Camera update.
	 * The base (vellum + Paper ink) is rebuilt only when its **content** changes
	 * — the memoised evaluation, its x-ray set, or the CSS size — so a Camera-only
	 * orbit or projection change keeps the Paper resources. A selection or hover
	 * change that leaves the evaluation intact swaps only the small mark scene:
	 * the ink is not reconstructed for a pointer move.
	 */
	import { onDestroy } from 'svelte';
	import { T, useThrelte } from '@threlte/core';
	import { Group } from 'three';
	import type { SectionEvaluation } from '@portfolio/layout-core/world';
	import { paperMarkSet } from '../paper-marks';
	import type { PaperPlanDrawing } from '../paper-plan';
	import type { StageSelectionEntry } from '../semantic-selection';
	import { presentedSectionPaperDrawing } from '../section/section-paper-drawing';
	import type { PresentedSection } from '../section/section-resolved';
	import {
		createSectionSheetScene,
		type SectionSheetSceneResources,
	} from '../section/section-sheet-scene';

	let {
		presented,
		selection = null,
		hover = null,
		width = 0,
		height = 0
	}: {
		presented: PresentedSection;
		selection?: StageSelectionEntry | null;
		hover?: StageSelectionEntry | null;
		/** CSS pixels, for the fat ink and mark widths. */
		width?: number;
		height?: number;
	} = $props();

	const { invalidate } = useThrelte();
	const root = new Group();
	root.name = 'StageSectionReading';
	type Built = {
		readonly evaluation: SectionEvaluation;
		readonly xrayIds: ReadonlySet<string>;
		readonly width: number;
		readonly height: number;
		readonly drawing: PaperPlanDrawing;
		readonly selection: StageSelectionEntry | null;
		readonly hover: StageSelectionEntry | null;
		readonly resources: SectionSheetSceneResources;
	};
	let built: Built | null = null;

	$effect(() => {
		const evaluation = presented.evaluation;
		const xrayIds = presented.xrayIds;
		const baseChanged =
			built === null ||
			built.evaluation !== evaluation ||
			built.xrayIds !== xrayIds ||
			built.width !== width ||
			built.height !== height;
		if (!baseChanged && built !== null) {
			if (built.selection === selection && built.hover === hover) return;
			built.resources.replaceMarks(paperMarkSet(built.drawing, selection, hover));
			built = { ...built, selection, hover };
			invalidate();
			return;
		}
		if (built !== null) {
			root.remove(built.resources.group);
			built.resources.dispose();
			built = null;
		}
		const drawing = presentedSectionPaperDrawing(evaluation, xrayIds);
		const marks = paperMarkSet(drawing, selection, hover);
		const resources = createSectionSheetScene({
			drawing,
			marks,
			frame: presented.frame,
			face: presented.face,
			width,
			height
		});
		root.add(resources.group);
		built = {
			evaluation,
			xrayIds,
			width,
			height,
			drawing,
			selection,
			hover,
			resources
		};
		invalidate();
	});

	onDestroy(() => {
		built?.resources.dispose();
		built = null;
	});
</script>

<T is={root} />
