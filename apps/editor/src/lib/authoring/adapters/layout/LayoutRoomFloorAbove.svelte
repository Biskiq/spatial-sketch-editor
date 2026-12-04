<script lang="ts">
	/**
	 * The Room Card's `Add a floor above` editor (§6.9). It plans against the
	 * accepted document on every change, so the slab thickness and each overhead
	 * Region's lift/leave choice are previewed before anything is committed.
	 * Adding accepts the one document operation with the previewed capture, then works on the Level it used and selects the new Room; a
	 * refusal leaves the fields showing the accepted values.
	 */
	import {
		FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS,
		formatLevelElevation,
		overheadRegionsOverRoom,
		type OverheadOverRoomChoice,
	} from '@portfolio/layout-core/level';
	import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
	import { stageLayout, type StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';
	import { acceptFloorAbove, planFloorAbove } from './floor-above-accept';

	let { services, roomId }: { services: StageAdapterServices; roomId: string } = $props();

	let thickness = $state(String(FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS));
	let choices = $state<Record<string, OverheadOverRoomChoice>>({});
	let busy = $state(false);
	let refusal = $state<string | null>(null);
	let revision = $state(0);
	/** One capture from preview to install, re-minted after each accepted floor. */
	let capture = $state(mintLayoutIdCapture());
	$effect(() => services.stage.onAdaptersChanged(() => (revision += 1)));

	const model = $derived.by(() => {
		void revision;
		const snapshot = services.stage.snapshot();
		const document = stageLayout(snapshot);
		const parsed = Number(thickness.trim());
		const slabThickness =
			Number.isFinite(parsed) && parsed >= 0 ? parsed : FLOOR_ABOVE_DEFAULT_SLAB_THICKNESS;
		const overhead = overheadRegionsOverRoom(document, snapshot.domain.geometry, roomId).map(
			(entry) => ({ ...entry, choice: choices[entry.regionId] ?? entry.choice }),
		);
		const choiceMap = Object.fromEntries(overhead.map((entry) => [entry.regionId, entry.choice]));
		const plan = planFloorAbove(services, { roomId, slabThickness, overhead: choiceMap }, capture);
		return { document, overhead, slabThickness, choiceMap, plan };
	});

	const line = $derived.by(() => {
		const plan = model.plan;
		if (plan.kind === 'rejected') return plan.message;
		const level = plan.document.levels.find((entry) => entry.id === plan.levelId);
		const floor = plan.floorAbove;
		if (floor === undefined || level === undefined) return 'Adds a storey above this room.';
		const slab =
			floor.slabRegionId === undefined ? 'with no slab' : `with a ${model.slabThickness.toFixed(2)} m slab`;
		const lifted = floor.liftedRegionIds.length;
		return [
			floor.levelCreated
				? `Adds ${level.name} at ${formatLevelElevation(level.elevation)}`
				: `Uses ${level.name} at ${formatLevelElevation(level.elevation)}`,
			slab,
			...(lifted === 0 ? [] : [`lifting ${lifted} overhead ${lifted === 1 ? 'region' : 'regions'}`]),
			"and copies the room's walls as a new room.",
		].join(' ');
	});

	function regionName(regionId: string): string {
		return model.document.regions.find((region) => region.id === regionId)?.name ?? 'Region';
	}

	async function add(): Promise<void> {
		const plan = model.plan;
		if (busy || plan.kind !== 'planned') return;
		busy = true;
		try {
			const outcome = await acceptFloorAbove(
				services,
				{ roomId, slabThickness: model.slabThickness, overhead: model.choiceMap },
				capture,
			);
			refusal = outcome.kind === 'refused' ? (outcome.message ?? null) : null;
			if (outcome.kind !== 'refused') capture = mintLayoutIdCapture();
		} finally {
			busy = false;
		}
	}
</script>

<div class="floor-above" data-layout-room-floor-above>
	<p class="disclosure" data-layout-floor-above-preview>{line}</p>
	<label class="thickness">
		<span>Slab thickness</span>
		<input
			type="text"
			inputmode="decimal"
			aria-label="Slab thickness in metres"
			value={thickness}
			disabled={busy}
			oninput={(event) => {
				thickness = event.currentTarget.value;
				refusal = null;
			}}
		/>
	</label>
	{#if model.overhead.length > 0}
		<fieldset class="overhead" disabled={busy}>
			<legend>Overhead regions</legend>
			{#each model.overhead as entry (entry.regionId)}
				<div class="choice">
					<span>{regionName(entry.regionId)}</span>
					{#each [{ value: 'lift' as const, label: 'Lift it onto the new storey' }, { value: 'leave' as const, label: 'Leave it where it is' }] as option (option.value)}
						<label>
							<input
								type="radio"
								name={`floor-above-${entry.regionId}`}
								value={option.value}
								checked={entry.choice === option.value}
								disabled={busy}
								onchange={() => {
									choices = { ...choices, [entry.regionId]: option.value };
									refusal = null;
								}}
							/>
							{option.label}
						</label>
					{/each}
				</div>
			{/each}
		</fieldset>
	{/if}
	{#if refusal !== null}<p class="refusal" role="alert">{refusal}</p>{/if}
	<button type="button" disabled={busy || model.plan.kind !== 'planned'} onclick={() => void add()}>
		Add a floor above
	</button>
</div>

<style>
	.floor-above {
		display: grid;
		gap: 0.35rem;
		font-size: var(--shell-text-control);
	}
	.disclosure {
		margin: 0;
		color: var(--shell-ink-quiet);
	}
	.thickness {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 8px;
		align-items: center;
	}
	.thickness input {
		width: 100%;
		min-width: 0;
		font-family: var(--shell-mono);
		font-size: var(--shell-text-control);
		color: inherit;
		background: transparent;
		border: 1px solid transparent;
		border-radius: 3px;
		padding: 1px 4px;
	}
	.thickness input:focus {
		border-color: var(--shell-ink);
		outline: none;
	}
	.overhead {
		display: grid;
		gap: 3px;
		margin: 0;
		padding: 4px 0;
		border: none;
	}
	.overhead legend {
		padding: 0;
		color: var(--shell-ink-quiet);
	}
	.choice {
		display: grid;
		grid-template-columns: auto 1fr 1fr;
		gap: 8px;
		align-items: center;
	}
	.choice label {
		display: inline-flex;
		gap: 4px;
		align-items: center;
	}
	.refusal {
		margin: 0;
		color: var(--stage-erase);
	}
	button {
		justify-self: start;
		font: inherit;
		color: inherit;
		background: transparent;
		border: 1px solid var(--shell-ink);
		border-radius: 3px;
		padding: 2px 8px;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
