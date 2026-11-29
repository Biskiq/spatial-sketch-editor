<script lang="ts">
	/**
	 * The Section's dimension marks, painted in the Stage overlay (SL3c, D.4).
	 *
	 * The host projects each mark's two `(u, v)` points through the same
	 * `ViewportEvaluation` the sheet was drawn with, so a mark can never disagree
	 * with the ink. This component paints: lines with end ticks, and one mono tag
	 * per mark. Labels are placed in priority order and a later label whose box
	 * overlaps an earlier one is dropped, so six marks cannot pile up.
	 */
	import type { SectionDimensionCssMark } from '../section/section-dimensions';

	let { marks = [] }: { marks?: readonly SectionDimensionCssMark[] } = $props();

	function tagWidth(text: string): number {
		return Math.max(34, Math.round(text.length * 6.9 + 12));
	}

	function ticks(mark: SectionDimensionCssMark): string {
		const dx = mark.b[0] - mark.a[0];
		const dy = mark.b[1] - mark.a[1];
		const length = Math.hypot(dx, dy) || 1;
		const nx = (-dy / length) * 4;
		const ny = (dx / length) * 4;
		return [
			`M${mark.a[0] - nx},${mark.a[1] - ny}L${mark.a[0] + nx},${mark.a[1] + ny}`,
			`M${mark.b[0] - nx},${mark.b[1] - ny}L${mark.b[0] + nx},${mark.b[1] + ny}`,
		].join('');
	}

	type Placed = { readonly mark: SectionDimensionCssMark; readonly label: boolean };

	/** Deterministic label culling: priority order, midpoint boxes, no later overlap. */
	function placed(marks: readonly SectionDimensionCssMark[]): Placed[] {
		const boxes: { x: number; y: number; width: number; height: number }[] = [];
		const out: Placed[] = [];
		for (const mark of [...marks].sort((a, b) => a.priority - b.priority)) {
			const width = tagWidth(mark.label);
			const height = 20;
			const middle: readonly [number, number] = [
				(mark.a[0] + mark.b[0]) / 2,
				(mark.a[1] + mark.b[1]) / 2,
			];
			const box =
				mark.axis === 'horizontal'
					? { x: middle[0] - width / 2, y: middle[1] - 26, width, height }
					: { x: middle[0] + 8, y: middle[1] - height / 2, width, height };
			const collides = boxes.some(
				(other) =>
					box.x < other.x + other.width &&
					box.x + box.width > other.x &&
					box.y < other.y + other.height &&
					box.y + box.height > other.y,
			);
			if (!collides) boxes.push(box);
			out.push({ mark, label: !collides });
		}
		return out;
	}
</script>

<g class="section-dimensions" data-section-dimensions={marks.length}>
	{#each placed(marks) as entry (entry.mark.priority + entry.mark.label)}
		{@const mark = entry.mark}
		{#if mark.axis !== 'level'}
			<g class="mark section-dimension">
				<line
					class="dimension-line section-dimension-line"
					x1={mark.a[0]}
					y1={mark.a[1]}
					x2={mark.b[0]}
					y2={mark.b[1]}
				/>
				<path class="dimension-line section-dimension-line" d={ticks(mark)} />
			</g>
		{/if}
		{#if entry.label}
			{@const width = tagWidth(mark.label)}
			{@const middle = [(mark.a[0] + mark.b[0]) / 2, (mark.a[1] + mark.b[1]) / 2]}
			<g
				class="tag section-dimension-tag"
				transform={mark.axis === 'horizontal'
					? `translate(${middle[0] - width / 2} ${middle[1] - 26})`
					: `translate(${middle[0] + 8} ${middle[1] - 10})`}
				data-section-dimension-label={mark.label}
			>
				<rect {width} height="20" rx="5" />
				<text x="5" y="12">{mark.label}</text>
			</g>
		{/if}
	{/each}
</g>

<style>
	.section-dimension-line {
		fill: none;
		stroke: var(--overlay-draft);
		stroke-width: 1;
		stroke-linecap: round;
	}
	.section-dimension-tag rect {
		fill: var(--overlay-ink);
		stroke: none;
	}
	.section-dimension-tag text {
		fill: var(--shell-white);
		font-family: var(--shell-mono);
		font-size: 11px;
		letter-spacing: 0.02em;
	}
</style>
