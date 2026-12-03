<script lang="ts">
	/**
	 * The `Level ▾` control (§6.5), extracted from the viewing bar.
	 *
	 * It names the working Level and its nonzero height, lists every Level
	 * top-down for explicit navigation, closes on a press outside and comes
	 * first in Escape. A null control hides the button.
	 */
	import type { StageLevelControl as StageLevelControlState } from './stage-level-control';

	let { control }: { control: StageLevelControlState } = $props();

	/** The working Level's own label, truncated at the plan's 14 characters. */
	function levelLabel(reading: StageLevelControlState): string {
		const label = reading.chip.replace(' · ', ' ');
		return label.length <= 14 ? label : `${label.slice(0, 13)}…`;
	}

	/** Levels top-down with their elevations, exactly as the plan states them. */
	function levelsTopDown(reading: StageLevelControlState): readonly StageLevelControlState['levels'][number][] {
		return [...reading.levels].sort((a, b) => b.elevationMeters - a.elevationMeters);
	}

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	/** A press outside the Level menu closes it, exactly as the reading menu does. */
	function onWindowPointerDown(event: PointerEvent): void {
		const target = event.target;
		if (!(target instanceof Element) || !open) return;
		if (target.closest('.level-control') === null) open = false;
	}

	function close(returnFocus = false): void {
		open = false;
		if (returnFocus) button?.focus();
	}

	function toggle(): void {
		if (open) {
			close(true);
			return;
		}
		open = true;
	}

	/** Escape closes the Level menu first and stops there. */
	function onKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !open) return;
		event.preventDefault();
		event.stopPropagation();
		close(true);
	}

	function choose(levelId: string): void {
		close(true);
		control.onNavigate(levelId);
	}
</script>

<svelte:window onpointerdowncapture={onWindowPointerDown} />

<div class="level-control">
	<button
		type="button"
		class="level"
		data-stage-level-control
		bind:this={button}
		aria-haspopup="menu"
		aria-expanded={open}
		aria-label={`Level: ${control.chip}${control.qualifier === null ? '' : ` ${control.qualifier}`}`}
		title={`Working level: ${control.chip}${control.qualifier === null ? '' : ` ${control.qualifier}`}`}
		onclick={toggle}
		onkeydown={onKeydown}
	>
		<span class="long" aria-hidden="true">{levelLabel(control)}</span>
		<span class="short" aria-hidden="true">L{control.index}</span>
		<span aria-hidden="true">▾</span>
	</button>
	<div
		class="level-menu"
		role="menu"
		tabindex="-1"
		aria-label="Levels"
		hidden={!open}
		onkeydown={onKeydown}
	>
		{#each levelsTopDown(control) as entry (entry.id)}
			<button
				type="button"
				role="menuitemradio"
				aria-checked={entry.id === control.levelId}
				onclick={() => choose(entry.id)}
			>
				<span>{entry.name}</span>
				<span class="level-elevation">{entry.elevationMeters.toFixed(2)} m</span>
				{#if entry.id === control.levelId}<span class="check" aria-hidden="true">✓</span>{/if}
			</button>
		{/each}
	</div>
</div>

<style>
	.level-control {
		position: relative;
		display: flex;
	}
	.level-control .level {
		display: flex;
		align-items: center;
		gap: 4px;
		max-width: 132px;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.level-menu {
		position: absolute;
		z-index: 41;
		top: 36px;
		right: 0;
		min-width: 168px;
		padding: 4px;
		border: 1px solid var(--shell-hairline);
		border-radius: 10px;
		background: var(--shell-popover);
		color: var(--shell-ink);
		box-shadow: var(--shell-shadow);
	}
	.level-menu[hidden] {
		display: none;
	}
	.level-menu button {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		width: 100%;
		color: var(--shell-ink);
	}
	.level-menu button:hover:not(:disabled) {
		background: var(--shell-hover);
	}
	.level-menu .level-elevation {
		color: var(--shell-ink-quiet);
		font-family: var(--shell-mono);
	}
	.level-menu .check {
		color: var(--shell-leaf);
	}
	.long {
		display: inline;
	}
	.short {
		display: none;
	}
	@media (max-width: 820px) {
		.long {
			display: none;
		}
		.short {
			display: inline;
		}
	}
</style>
