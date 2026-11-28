<script lang="ts">
	/**
	 * The Section's mounted sheet (SL3c, D.1).
	 *
	 * Mounted only while Section is presented: the 3d reading, Section on, no
	 * Plan Sheet, no Face frame. It draws the opaque vellum, the Section's Paper
	 * ink and its own selection/hover marks in one group; a selection change
	 * rebuilds the group (≤1 per change) because marks always match the ink.
	 */
	import { T, useThrelte } from '@threlte/core';
	import { Group } from 'three';
	import { paperMarkSet } from '../paper-marks';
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
	let resources: SectionSheetSceneResources | null = null;

	$effect(() => {
		const drawing = presentedSectionPaperDrawing(presented);
		const marks = paperMarkSet(drawing, selection, hover);
		const built = createSectionSheetScene({
			drawing,
			marks,
			frame: presented.frame,
			face: presented.face,
			width,
			height
		});
		root.add(built.group);
		resources = built;
		invalidate();
		return () => {
			resources?.dispose();
			resources = null;
			invalidate();
		};
	});
</script>

<T is={root} />
