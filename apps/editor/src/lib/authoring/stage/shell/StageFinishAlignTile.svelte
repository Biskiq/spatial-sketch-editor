<script lang="ts">
	import { scaleAlignmentAbout, type AlignSampling, type Vec2 } from '$lib/authoring/look/align-chart';
	import type { MetricAlignment } from '@portfolio/project-model/materials';

	let {
		value,
		base,
		alignment,
		handle,
		onCommit
	}: {
		value: string;
		base: AlignSampling;
		alignment: MetricAlignment;
		handle: { readonly k: Vec2; readonly uv: Vec2 } | null;
		onCommit: (alignment: MetricAlignment) => void;
	} = $props();

	/** Numeric size: the effective tile length in metres, keeping the handle latched. */
	function commit(event: Event): void {
		const raw = Number((event.currentTarget as HTMLInputElement | null)?.value);
		if (!Number.isFinite(raw) || raw <= 0 || handle === null) return;
		const next = scaleAlignmentAbout({
			base,
			alignment,
			lattice: handle.k,
			handleUv: handle.uv,
			tileMeters: raw
		});
		if (next !== null) onCommit(next);
	}
</script>

<label class="al-size">
	<span>Tile</span>
	<input
		type="number"
		min="0.05"
		max="20"
		step="0.01"
		{value}
		disabled={handle === null}
		data-align-size
		onchange={commit}
	/>
	<span class="mono">m</span>
</label>

<style>
	.al-size {
		display: flex;
		align-items: center;
		gap: 4px;
		font-size: 11px;
		color: var(--shell-ink-2);
	}
	.al-size input {
		width: 58px;
		height: 24px;
		padding: 0 6px;
		border: 1px solid var(--shell-hairline-strong);
		border-radius: 6px;
		background: var(--shell-field);
		color: var(--shell-ink);
		font: inherit;
		font-family: var(--shell-mono);
	}
	.mono {
		font-family: var(--shell-mono);
	}
</style>
