<script module lang="ts">
	/** The rail's height in CSS px (13 rem at the root size); labels use it only to skip a stack. */
	export const RAIL_PX = 208;
	/** The smallest gap, in CSS px, between two tick labels that are both shown. */
	export const TICK_LABEL_GAP_PX = 16;
	/** How near a detent a release must be, in CSS px, to rest on it. */
	export const DETENT_CSS_PX = 8;
</script>

<script lang="ts">
	import './StageHeightSheet.css';
	/**
	 * The working horizon: a signed height above the working Level's floor, its
	 * Level and surface detents, and the reading that names both. Session-only
	 * state — no source, history or selection writes.
	 */
	import { onMount } from 'svelte';
	import ShellIcon from './ShellIcon.svelte';
	import {
		horizonChip,
		horizonDetentAt,
		resolveHorizonNavigation,
		resolveHorizonRelease,
		type StageHeightCause,
		type StageHorizonLevel,
		type StageHorizonTarget,
		type StageHorizonTick,
		type StageHorizonTickOwner
	} from '../stage-height-sheet';

	let {
		heightMeters,
		minMeters,
		maxMeters,
		levelId,
		levels,
		ticks,
		pins,
		reducedMotion = false,
		side = 'right',
		/** A Level removal is announced politely, without moving the rail. */
		notice = null,
		/**
		 * While an authored drawing task owns the Stage, the Sheet's lane must not
		 * intercept presses aimed at the canvas beneath it. It stays visible and
		 * keyboard-operable; only its pointer surface yields.
		 */
		drawing = false,
		laneRef = $bindable(null),
		onSetHorizon,
		onNavigate,
		onLevelStep,
		onAddPin,
		onActiveChange,
		onResetSubscribe
	}: {
		heightMeters: number;
		minMeters: number;
		maxMeters: number;
		levelId: string;
		levels: readonly StageHorizonLevel[];
		ticks: readonly StageHorizonTick[];
		pins: readonly number[];
		reducedMotion?: boolean;
		side?: 'left' | 'right';
		notice?: string | null;
		drawing?: boolean;
		/** The Sheet's own lane box, so the host can publish its measured width. */
		laneRef?: HTMLElement | null;
		/** A drag or a Level detent release: ownership and height in one step. */
		onSetHorizon: (
			next: { readonly levelId: string; readonly heightMeters: number },
			cause: StageHeightCause
		) => void;
		/** A tick click is navigation, not a scrub. */
		onNavigate: (target: StageHorizonTarget, kind: 'level' | 'surface') => void;
		/** PageUp/PageDown: a Level step, when the control's guards allow it. */
		onLevelStep: (direction: 1 | -1) => void;
		/** Creates a session pin at the current working height. Removal stays unexposed. */
		onAddPin: () => void;
		onActiveChange: (active: boolean) => void;
		onResetSubscribe: (onReset: () => void) => () => void;
	} = $props();

	let railHeight = $state(RAIL_PX);
	function measureRail(node: HTMLElement) {
		if (typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver((entries) => {
			railHeight = entries[0]?.contentRect.height ?? RAIL_PX;
		});
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}
	let active = false;
	let dragging = $state(false);
	let hovered = $state(false);
	let focused = $state(false);
	/** A finger is on the rail: the value shows for a tap as well as a drag. */
	let touching = $state(false);
	let dragPointerId: number | null = null;
	let snapName = $state<string | null>(null);
	let track = $state<HTMLDivElement | undefined>(undefined);
	/** The merged surface whose owners the creator is choosing. */
	let ownerMenu = $state<StageHorizonTick | null>(null);
	let ownerMenuNode = $state<HTMLDivElement | undefined>(undefined);
	/** Focus is on a tick name, so the names, not the chip, are the reading. */
	let labelFocused = $state(false);

	const workingLevel = $derived(levels.find((level) => level.id === levelId) ?? levels[0] ?? null);
	const span = $derived(Math.max(maxMeters - minMeters, 1e-9));
	/** The band of the working Level: its datum up to the next datum (the top of the rail). */
	const bandBottom = $derived(percentOf(0));
	const bandTop = $derived(
		workingLevel === null || workingLevel.nextElevationMeters === null
			? 100
			: Math.min(100, percentOf(workingLevel.nextElevationMeters - workingLevel.elevationMeters))
	);
	const chip = $derived(horizonChip({ levels, levelId, heightMeters }));
	/** The value is stated while the Slider is focused, dragged or touched. A
	 * tick name claiming focus is navigation, not a value read, so it keeps the
	 * names up and the chip away. */
	const valueShown = $derived((focused && !labelFocused) || dragging || touching);
	/**
	 * The tick names show while the pointer rests on the Sheet or the Sheet has
	 * focus: a name is a jump target, so it must be reachable by keyboard too.
	 * While the chip states the value, the names within a label's gap of the
	 * handle step aside instead of stacking under it.
	 */
	const labelsShown = $derived((hovered || focused) && !dragging && !touching);

	function percentOf(height: number): number {
		return Math.min(100, Math.max(0, ((height - minMeters) / span) * 100));
	}

	/**
	 * The tick names that fit on the rail. Ticks are taken from the bottom
	 * upward, and a name that would sit within `TICK_LABEL_GAP_PX` of the one
	 * below it is left out, so the labels never stack. Level ticks win a crowded
	 * pair: their names are the ownership the creator needs.
	 */
	const labelledTicks = $derived.by(() => {
		const shown: StageHorizonTick[] = [];
		const knobPx = ((heightMeters - minMeters) / span) * railHeight;
		let lastPx = Number.NEGATIVE_INFINITY;
		const ordered = [...ticks].sort((a, b) => {
			if (a.heightMeters !== b.heightMeters) return a.heightMeters - b.heightMeters;
			return a.kind === b.kind ? 0 : a.kind === 'level' ? -1 : 1;
		});
		for (const tick of ordered) {
			const px = ((tick.heightMeters - minMeters) / span) * railHeight;
			if (px - lastPx < TICK_LABEL_GAP_PX) continue;
			if (focused && !labelFocused && Math.abs(px - knobPx) < TICK_LABEL_GAP_PX + 10) continue;
			shown.push(tick);
			lastPx = px;
		}
		return shown;
	});

	/**
	 * The plane is shown while the Sheet is hovered, focused **or** dragged. They
	 * are separate reasons: releasing a drag while the slider is still focused
	 * must not start the hide tail, and leaving the pointer during a drag must
	 * keep the plane up until the gesture ends.
	 */
	function syncActive(): void {
		const next = dragging || hovered || focused;
		if (active === next) return;
		active = next;
		onActiveChange(next);
	}

	function clamp(value: number): number {
		return Math.min(maxMeters, Math.max(minMeters, Math.round(value * 1000) / 1000));
	}

	function heightFromPointer(clientY: number): number {
		const rect = track?.getBoundingClientRect();
		if (rect === undefined || rect.height <= 0) return heightMeters;
		return clamp(minMeters + ((rect.bottom - clientY) / rect.height) * span);
	}

	/** The detent under a pointer, including pins, or null. Alt suspends every detent. */
	function detentAtPointer(clientY: number): { tick: StageHorizonTick; pin: number | null } | null {
		const rect = track?.getBoundingClientRect();
		if (rect === undefined || rect.height <= 0) return null;
		const thresholdPx =
			typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
				? 12
				: DETENT_CSS_PX;
		const height = heightFromPointer(clientY);
		const tolerance = (thresholdPx / rect.height) * span;
		const tick = horizonDetentAt({ ticks, heightMeters: height, toleranceMeters: tolerance, workingLevelId: levelId });
		let pin: number | null = null;
		let pinDistance = Number.POSITIVE_INFINITY;
		for (const candidate of pins) {
			const distance = Math.abs(candidate - height);
			if (distance <= tolerance && distance < pinDistance) {
				pin = candidate;
				pinDistance = distance;
			}
		}
		if (pin !== null) {
			const pinTick: StageHorizonTick = {
				kind: 'surface',
				heightMeters: pin,
				worldElevationMeters: (workingLevel?.elevationMeters ?? 0) + pin,
				label: 'Pin',
				levelId,
				owners: [{ levelId, name: workingLevel?.name ?? '', heightMeters: pin }]
			};
			if (tick === null || pinDistance <= Math.abs(tick.heightMeters - height)) {
				return { tick: pinTick, pin };
			}
		}
		return tick === null ? null : { tick, pin: null };
	}

	function applyDrag(clientY: number, suspendSnap: boolean): void {
		const detent = suspendSnap ? null : detentAtPointer(clientY);
		snapName = detent === null ? null : `Resting on ${detent.tick.label}`;
		onSetHorizon(
			{ levelId, heightMeters: detent?.tick.heightMeters ?? heightFromPointer(clientY) },
			'drag'
		);
	}

	/**
	 * Releasing on a detent settles ownership: a Level tick moves work to that
	 * Level's floor, a surface tick keeps the working Level even when another
	 * Level owns it. Ambiguity is resolved by the shared rule, so the release and
	 * a later click cannot disagree about ties.
	 */
	function releaseAtPointer(event: PointerEvent): void {
		const detent = event.altKey ? null : detentAtPointer(event.clientY);
		if (detent === null) return;
		const release = resolveHorizonRelease({
			tick: detent.tick,
			workingLevelId: levelId,
			heightMeters: detent.tick.heightMeters
		});
		onSetHorizon(release, 'tick');
	}

	function onPointerDown(event: PointerEvent): void {
		// One press owns the Sheet until its matching terminal event. A secondary
		// contact must not take over capture or end the active drag.
		if (dragPointerId !== null) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const element = event.currentTarget as HTMLElement;
		if (typeof element.setPointerCapture === 'function') {
			// A synthetic pointer (a test, a browser without capture) still scrubs:
			// capture is a convenience, not the gesture's authority.
			element.setPointerCapture(event.pointerId);
		}
		dragPointerId = event.pointerId;
		dragging = true;
		touching = event.pointerType === 'touch';
		syncActive();
		applyDrag(event.clientY, event.altKey);
	}

	function onPointerMove(event: PointerEvent): void {
		if (!dragging || event.pointerId !== dragPointerId) return;
		event.preventDefault();
		applyDrag(event.clientY, event.altKey);
	}

	function onPointerEnd(event: PointerEvent): void {
		if (event.pointerId !== dragPointerId) return;
		releaseAtPointer(event);
		finishDrag();
	}

	/**
	 * End the drag without applying anything. The height only ever changes from
	 * applyDrag, so an interrupted press leaves the fact exactly where it was.
	 * Set `dragging` before releasing capture: releasing dispatches
	 * lostpointercapture synchronously, and the re-entrant call must be a no-op.
	 */
	function finishDrag(): void {
		if (!dragging) return;
		dragging = false;
		touching = false;
		snapName = null;
		const pointerId = dragPointerId;
		dragPointerId = null;
		if (pointerId !== null && typeof track?.releasePointerCapture === 'function') {
			try {
				track.releasePointerCapture(pointerId);
			} catch {
				// Capture may already have been lost; the gesture still ends here.
			}
		}
		syncActive();
	}
	onMount(() => {
		const onBlur = (): void => finishDrag();
		const onVisibility = (): void => {
			if (document.visibilityState === 'hidden') finishDrag();
		};
		const unsubscribeReset = onResetSubscribe(() => {
			finishDrag();
			ownerMenu = null;
		});
		window.addEventListener('blur', onBlur);
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			window.removeEventListener('blur', onBlur);
			document.removeEventListener('visibilitychange', onVisibility);
			unsubscribeReset();
			// The lens switch unmounts the Sheet; no active tail may survive it.
			dragging = false; dragPointerId = null; snapName = null; ownerMenu = null; touching = false;
			if (active) {
				active = false;
				onActiveChange(false);
			}
		};
	});

	/** Arrows are a scrub, never a Project step: 0.05 m, or 0.5 m with Shift. */
	function stepBy(delta: number): void {
		const step = Math.abs(delta) >= 10 ? 0.5 : 0.05;
		const direction = Math.sign(delta);
		onSetHorizon({ levelId, heightMeters: clamp(heightMeters + direction * step) }, 'key');
	}

	function onKeydown(event: KeyboardEvent): void {
		switch (event.key) {
			case 'ArrowUp':
			case 'ArrowRight':
				event.preventDefault();
				event.stopPropagation();
				stepBy(event.shiftKey ? 10 : 1);
				return;
			case 'ArrowDown':
			case 'ArrowLeft':
				event.preventDefault();
				event.stopPropagation();
				stepBy(event.shiftKey ? -10 : -1);
				return;
			case 'PageUp':
				// The Sheet's PageUp/PageDown are Level steps (§6.5); stopping the
				// event keeps the Stage map from handling the same key twice.
				event.preventDefault();
				event.stopPropagation();
				onLevelStep(1);
				return;
			case 'PageDown':
				event.preventDefault();
				event.stopPropagation();
				onLevelStep(-1);
				return;
			case 'Home':
				event.preventDefault();
				event.stopPropagation();
				onSetHorizon({ levelId, heightMeters: 0 }, 'key');
				return;
			case 'Escape':
				if (ownerMenu !== null) {
					event.preventDefault();
					event.stopPropagation();
					ownerMenu = null;
				}
				return;
			default:
				return;
		}
	}

	function stopPointer(event: PointerEvent): void {
		event.stopPropagation();
	}

	// A menu that opens over the stage closes as soon as the press lands anywhere
	// else, and moves focus into itself so a keyboard creator can choose an owner.
	$effect(() => {
		if (ownerMenu === null) {
			return;
		}
		const node = ownerMenuNode;
		node?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
		const onOutside = (event: PointerEvent): void => {
			const target = event.target as Element | null;
			if (target === null) return;
			if (target.closest('.owner-menu') !== null || target.closest('.tick-label') !== null) return;
			ownerMenu = null;
		};
		window.addEventListener('pointerdown', onOutside, true);
		return () => window.removeEventListener('pointerdown', onOutside, true);
	});

	function targetOf({ levelId, heightMeters, bounds }: StageHorizonTarget): StageHorizonTarget {
		return { levelId, heightMeters, ...(bounds === undefined ? {} : { bounds }) };
	}

	function chooseTick(tick: StageHorizonTick): void {
		const navigation = resolveHorizonNavigation({ tick, workingLevelId: levelId });
		if (navigation.kind === 'choose-owner') {
			ownerMenu = tick;
			return;
		}
		onNavigate(targetOf(navigation), tick.kind === 'level' ? 'level' : 'surface');
	}

	function chooseOwner(owner: StageHorizonTickOwner): void {
		ownerMenu = null;
		onNavigate(targetOf(owner), 'surface');
	}

	const ownerMenuStyle = $derived.by(() => {
		if (ownerMenu === null) return '';
		const y = percentOf(ownerMenu.heightMeters);
		const flip = y > 60 ? 'translateY(-100%)' : 'translateY(0)';
		return `bottom: ${y}%; transform: ${flip};`;
	});
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key !== 'Escape' || ownerMenu === null) return;
		event.preventDefault();
		event.stopPropagation();
		ownerMenu = null;
	}}
/>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="sheet stage-height-sheet"
	class:left={side === 'left'}
	class:instant={reducedMotion}
	class:drawing
	data-stage-height-sheet
	bind:this={laneRef}
	onpointerenter={() => {
		hovered = true;
		syncActive();
	}}
	onpointermove={() => {
		// `pointerenter` does not bubble and some synthetic pointers only send a
		// move; both mean the pointer is resting on the Sheet.
		if (hovered) return;
		hovered = true;
		syncActive();
	}}
	onpointerleave={() => {
		hovered = false;
		syncActive();
	}}
	onfocusin={(event) => {
		focused = true;
		// A tick name is a jump target, not the value control: focusing it must not
		// swap the names out for the chip, or the next name would vanish under the
		// pointer that just chose it.
		const target = event.target as HTMLElement | null;
		labelFocused = target !== null && target.closest('.tick-label') !== null;
		syncActive();
	}}
	onfocusout={(event) => {
		if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
			focused = false;
			labelFocused = false;
			syncActive();
			return;
		}
		const next = event.relatedTarget as HTMLElement | null;
		labelFocused = next !== null && next.closest('.tick-label') !== null;
	}}
>
	<div class="rail-wrap" use:measureRail>
		<!-- The working Level's storey, tinted behind the rail. -->
		<span
			class="level-band"
			aria-hidden="true"
			style={`bottom: ${bandBottom}%; height: ${Math.max(0, bandTop - bandBottom)}%;`}
		></span>
		{#if labelsShown}
			<span class="labels">
				{#each labelledTicks as tick (`${tick.kind}:${tick.levelId}:${tick.heightMeters}:${tick.label}`)}
					{@const owners = tick.owners.length}
					<button
						type="button"
						class="tick-label"
						class:level={tick.kind === 'level'}
						class:merged={owners > 1}
						style={`bottom: ${percentOf(tick.heightMeters)}%`}
						title={tick.owners.map((owner) => `${owner.name}${owner.surfaces?.length ? ` · ${owner.surfaces.join(' · ')}` : ''} at ${owner.heightMeters.toFixed(2)} m`).join(' · ')}
						aria-haspopup={owners > 1 ? 'menu' : undefined}
						onpointerdown={stopPointer}
						onclick={() => chooseTick(tick)}
					>
						{tick.label}
						{#if owners > 1}<span class="owners-mark" aria-hidden="true">{owners}</span>{/if}
					</button>
				{/each}
			</span>
		{/if}
		<!-- The chip replaces the labels while the value is being stated. -->
		{#if valueShown && !drawing}
			<span class="chip" data-horizon-chip style={`bottom: ${percentOf(heightMeters)}%`}>
				<span class="chip-line">{chip.primary}</span>
				<span class="chip-detail">{chip.detail}</span>
			</span>
		{/if}
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<div
			class="track"
			bind:this={track}
			role="slider"
			tabindex="0"
			aria-label="Working horizon above the level floor"
			aria-orientation="vertical"
			aria-valuemin={minMeters}
			aria-valuemax={maxMeters}
			aria-valuenow={heightMeters}
			aria-valuetext={chip.text}
			onpointerdown={onPointerDown}
			onpointermove={onPointerMove}
			onpointerup={onPointerEnd}
			onpointercancel={onPointerEnd}
			onlostpointercapture={onPointerEnd}
			onkeydown={onKeydown}
			title="Working horizon · drag"
		>
			<span class="rail" aria-hidden="true"></span>
			<!-- The Level datum is the one hard line: negative horizon is real, but it is not the datum. -->
			<span class="datum-line" aria-hidden="true" style={`bottom: ${percentOf(0)}%`}></span>
			{#each ticks as tick (`${tick.kind}:${tick.levelId}:${tick.heightMeters}:${tick.label}`)}
				<span
					class="tick"
					class:level={tick.kind === 'level'}
					class:merged={tick.owners.length > 1}
					style={`bottom: ${percentOf(tick.heightMeters)}%`}
					title={`${tick.owners.map((owner) => `${owner.name}${owner.surfaces?.length ? ` · ${owner.surfaces.join(' · ')}` : ''} at ${owner.heightMeters.toFixed(2)} m`).join(' · ')}`}
					aria-hidden="true"
				></span>
			{/each}
			{#each pins as pin (pin)}
				<button
					type="button"
					class="pin"
					style={`bottom: ${percentOf(pin)}%`}
					aria-label={`Jump to pin at ${pin.toFixed(2)} metres`}
					title={`Jump to pin at ${pin.toFixed(2)} m`}
					onpointerdown={stopPointer}
					onclick={() => onSetHorizon({ levelId, heightMeters: pin }, 'tick')}
				>
					<span class="pin-dot"></span>
				</button>
			{/each}
			<span class="knob" style={`bottom: ${percentOf(heightMeters)}%`} aria-hidden="true"></span>
		</div>
		<button
			type="button"
			class="add"
			style={`bottom: ${percentOf(heightMeters)}%`}
			aria-label={`Pin the horizon at ${chip.heightLabel}`}
			title="Pin this horizon for the session"
			onpointerdown={stopPointer}
			onclick={() => onAddPin()}
		>
			<ShellIcon name="pin" size={12} />
		</button>
		{#if ownerMenu !== null}
			<div
				class="owner-menu"
				role="menu"
				tabindex="-1"
				aria-label={`Surfaces at ${ownerMenu.label}`}
				style={ownerMenuStyle}
				bind:this={ownerMenuNode}
				onkeydown={(event) => {
					if (event.key !== 'Escape') return;
					event.preventDefault();
					event.stopPropagation();
					ownerMenu = null;
				}}
			>
				{#each ownerMenu.owners as owner (owner.levelId)}
					<button type="button" role="menuitem" onpointerdown={stopPointer} onclick={() => chooseOwner(owner)}>
						<span>{owner.name}{owner.surfaces?.length ? ` · ${owner.surfaces.join(' · ')}` : ''}</span>
						<span class="owner-height">{owner.heightMeters > 0 ? '+' : ''}{owner.heightMeters.toFixed(2)} m</span>
					</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if snapName !== null}
		<p class="snap" role="status">{snapName}</p>
	{/if}
	<p class="level-notice" role="status">{notice ?? ''}</p>
</div>
