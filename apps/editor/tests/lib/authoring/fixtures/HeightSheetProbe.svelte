<script lang="ts">
	/** R217.S22 — one Stage session holding the Height Sheet, the way the Stage host does. */
	import StageHeightSheet from '$lib/authoring/stage/shell/StageHeightSheet.svelte';
	import type {
		StageHeightCause,
		StageHorizonLevel,
		StageHorizonTick
	} from '$lib/authoring/stage/stage-height-sheet';

	let {
		heightMeters = 1.2,
		minMeters = -5,
		maxMeters = 6,
		levelId = 'floor',
		levels = [{ id: 'floor', name: 'Floor', elevationMeters: 0, nextElevationMeters: null }],
		pins = [],
		ticks = [],
		notice = null,
		onSetHorizon,
		onNavigate = () => {},
		onLevelStep = () => {},
		onAddPin = () => {}
	}: {
		heightMeters?: number;
		minMeters?: number;
		maxMeters?: number;
		levelId?: string;
		levels?: readonly StageHorizonLevel[];
		pins?: readonly number[];
		ticks?: readonly StageHorizonTick[];
		notice?: string | null;
		onSetHorizon: (
			next: { readonly levelId: string; readonly heightMeters: number },
			cause: StageHeightCause
		) => void;
		onNavigate?: (
			target: { readonly levelId: string; readonly heightMeters: number },
			kind: 'level' | 'surface'
		) => void;
		onLevelStep?: (direction: 1 | -1) => void;
		onAddPin?: () => void;
	} = $props();
</script>

<StageHeightSheet
	{heightMeters}
	{minMeters}
	{maxMeters}
	{levelId}
	{levels}
	{ticks}
	{pins}
	{notice}
	{onSetHorizon}
	{onNavigate}
	{onLevelStep}
	{onAddPin}
	onActiveChange={() => {}}
	onResetSubscribe={() => () => {}}
/>
