<script lang="ts">
	import {
		SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX,
		SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN,
		SCENE_GEOGRAPHIC_UTC_MAX,
		SCENE_GEOGRAPHIC_UTC_MIN,
		SCENE_SKY_DEFAULT,
		aerosolOpticalDepthOfHaze,
		hazeOfAerosolOpticalDepth,
		isGeographicSky,
		type SceneSky,
	} from '@portfolio/project-model/units';
	import type { SceneSkyUpdatePayload } from '@portfolio/project-model/units/planning';
	import { WORLD_ENVIRONMENT_CHOICES, WORLD_ENVIRONMENT_PRESENTATIONS } from '$lib/render/world-environment';
	import { atmosphereValidityLabel } from '$lib/render/atmosphere';
	import {
		attachGeographicPresentation,
		cachedGeographicOpticalProduct,
		onGeographicProductInstalled,
		resolveGeographicBodies,
	} from '$lib/render/geographic-environment';
	import { adjacentPhaseStart, hhmm, phaseName, skyBodyAt, snapTime, wrap360, SUNRISE, SUNSET } from '$lib/render/sky-time';
	import type { LookAuthoring } from '../look/look-authoring.svelte';
	import { compassSVG, skyGlyph, timeDialSVG } from './sky-glyphs';
	import LooksPanel from './LooksPanel.svelte';
	import GeographicSkyDial from './GeographicSkyDial.svelte';

	let { look, fading = false }: { look: LookAuthoring; fading?: boolean } = $props();
	const id = $props.id();
	const skySource = $derived(look.shownSky);
	const geographic = $derived(isGeographicSky(skySource));
	// Existing preset controls continue to operate on a concrete stylized Sky.
	const sky = $derived((isGeographicSky(skySource) ? SCENE_SKY_DEFAULT : skySource) as SceneSky);
	let geographicProductRevision = $state(0);
	$effect(() =>
		onGeographicProductInstalled(() => {
			geographicProductRevision += 1;
		}),
	);
	const geographicBodies = $derived(
		isGeographicSky(skySource) ? resolveGeographicBodies(skySource) : null,
	);
	const geographicReading = $derived.by(() => {
		void geographicProductRevision;
		if (!isGeographicSky(skySource) || look.geographicPreviewing) return null;
		const product = cachedGeographicOpticalProduct(skySource, 'full');
		return product === undefined
			? null
			: attachGeographicPresentation(product, look.scene?.environment?.exposureHold);
	});
	const body = $derived(skyBodyAt(sky.time, sky.heading, sky.arcHeight));
	const gesture = $derived(look.gesture);
	const presentation = $derived(WORLD_ENVIRONMENT_PRESENTATIONS[sky.preset]);
	const geo = $derived(isGeographicSky(skySource) ? skySource : null);
	const acceptedGeo = $derived(isGeographicSky(look.sky) ? look.sky : null);
	const localParts = $derived.by(() => {
		if (geo === null) return { date: '', time: '' };
		const shifted = new Date((geo.instant.utcSeconds + geo.instant.offsetMinutes * 60) * 1000);
		const pad = (value: number) => String(value).padStart(2, '0');
		return {
			date: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
			time: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
		};
	});

	function localToUtc(date: string, time: string, offsetMinutes: number): number {
		const [year, month, day] = date.split('-').map(Number);
		const [hour, minute] = time.split(':').map(Number);
		const utc = Date.UTC(year!, (month ?? 1) - 1, day ?? 1, hour ?? 0, minute ?? 0) / 1000;
		return Math.min(
			SCENE_GEOGRAPHIC_UTC_MAX,
			Math.max(SCENE_GEOGRAPHIC_UTC_MIN, Math.round(utc - offsetMinutes * 60)),
		);
	}

	function enterGeographic(): void {
		const now = Math.min(
			SCENE_GEOGRAPHIC_UTC_MAX,
			Math.max(SCENE_GEOGRAPHIC_UTC_MIN, Math.floor(Date.now() / 1000)),
		);
		void look.setGeographic({
			site: { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 },
			instant: { utcSeconds: now, offsetMinutes: 0 },
		});
	}

	function siteNumber(key: 'latitude' | 'longitude' | 'elevation' | 'northBearing', value: string): void {
		if (geo === null) return;
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) return;
		void look.updateGeographic({ site: { [key]: parsed } });
	}

	function instantChange(patch: { date?: string; time?: string; offsetMinutes?: number }): void {
		if (geo === null) return;
		const offsetMinutes = patch.offsetMinutes ?? geo.instant.offsetMinutes;
		const shifted = new Date((geo.instant.utcSeconds + offsetMinutes * 60) * 1000);
		const pad = (value: number) => String(value).padStart(2, '0');
		const fallbackDate = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
		const fallbackTime = `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
		const utcSeconds = localToUtc(patch.date ?? fallbackDate, patch.time ?? fallbackTime, offsetMinutes);
		void look.updateGeographic({ instant: { utcSeconds, offsetMinutes } });
	}

	function pinSun(): void {
		const bodies = geographicBodies;
		if (bodies === null) return;
		const [x, y, z] = bodies.sun.direction;
		void look.updateGeographic({ artistic: { sunDirection: [x, y, z] } });
	}

	function formatLux(value: number): string {
		if (value >= 1000) return `${(value / 1000).toFixed(1)} klx`;
		if (value >= 1) return `${value.toFixed(1)} lx`;
		return `${value.toFixed(3)} lx`;
	}

	function holdBaseline(held: boolean): void {
		if (!held) {
			void look.setExposureHold({ mode: 'metered' });
			return;
		}
		const reading = geographicReading;
		if (reading === null) return;
		const baselineEV = Math.max(-40, Math.min(0, Math.log2(reading.gain)));
		void look.setExposureHold({ mode: 'held', baselineEV: Math.round(baselineEV * 1000) / 1000 });
	}
	const keys = new Set<string>();
	let colorFrame: number | undefined;
	let more = $state(readMore());
	const reproduction = $derived(look.display.shown);
	const displayEv = $derived(reproduction?.exposureEV ?? 0);

	/** Calibrated removes only the display recipe; Spatial opts in at the last EV (or 0). */
	function chooseDisplay(spatial: boolean) {
		if (look.busy) return;
		void look.display.commit(spatial ? { kind: 'spatial-v1', exposureEV: 0 } : undefined);
	}

	function displayInput(input: HTMLInputElement) {
		look.display.preview({ kind: 'spatial-v1', exposureEV: input.valueAsNumber });
	}

	function displayCommit() {
		void look.display.commit();
	}

	function readMore() {
		try { return localStorage.getItem('biskiq:sky-more') === 'true'; }
		catch { return false; }
	}

	function saveMore(event: ToggleEvent) {
		const open = (event.currentTarget as HTMLDetailsElement).open;
		more = open;
		try { localStorage.setItem('biskiq:sky-more', String(open)); } catch { /* Session only. */ }
	}

	function cancel() {
		keys.clear();
		gesture.cancel();
	}

	// Focus moves on the next control's pointerdown, after that control has begun
	// its own gesture, so a blur or pointercancel ends only the gesture it owns.
	function cancelOwn(owner: string) {
		if (gesture.owner === owner) cancel();
	}

	function dialMove(event: PointerEvent, owner: 'time' | 'heading') {
		if (gesture.owner !== owner) return;
		const rect = (event.currentTarget as SVGElement).getBoundingClientRect();
		const x = event.clientX - rect.left - rect.width / 2;
		const y = event.clientY - rect.top - rect.height / 2;
		if (x === 0 && y === 0) return;
		if (owner === 'time') {
			gesture.move(owner, { time: snapTime(Math.atan2(-x, y) * 12 / Math.PI) });
		} else {
			const degrees = Math.atan2(x, -y) * 180 / Math.PI;
			gesture.move(owner, { heading: wrap360(event.altKey ? degrees : Math.round(degrees / 15) * 15) });
		}
	}

	function dialPress(event: PointerEvent, owner: 'time' | 'heading') {
		if (event.button !== 0) return;
		const dial = event.currentTarget as SVGElement;
		dial.focus();
		if (!gesture.begin(owner)) return;
		dial.setPointerCapture(event.pointerId);
		dialMove(event, owner);
	}

	function dialRelease(event: PointerEvent, owner: 'time' | 'heading') {
		dialMove(event, owner);
		void gesture.commit(owner);
	}

	function dialKey(event: KeyboardEvent, owner: 'time' | 'heading') {
		const step = ['ArrowUp', 'ArrowRight'].includes(event.key) ? 1
			: ['ArrowDown', 'ArrowLeft'].includes(event.key) ? -1 : null;
		const time = gesture.value.time;
		let change: SceneSkyUpdatePayload;
		if (owner === 'heading') {
			if (step === null) return;
			change = { heading: wrap360(gesture.value.heading + step * (event.shiftKey ? 45 : 15)) };
		} else if (step !== null) {
			change = { time: snapTime(time + step * (event.shiftKey ? 1 : 0.25)) };
		} else {
			switch (event.key) {
				case 'PageUp': change = { time: adjacentPhaseStart(time, 1) }; break;
				case 'PageDown': change = { time: adjacentPhaseStart(time, -1) }; break;
				case 'Home': change = { time: SUNRISE }; break;
				case 'End': change = { time: SUNSET }; break;
				default: return;
			}
		}
		event.preventDefault();
		event.stopPropagation();
		if (!gesture.begin(owner)) return;
		keys.add(event.key);
		gesture.move(owner, change);
	}

	function keyRelease(event: KeyboardEvent, owner: string) {
		if (!keys.delete(event.key)) return;
		event.stopPropagation();
		if (keys.size === 0) void gesture.commit(owner);
	}

	function rangeKey(event: KeyboardEvent, owner: string) {
		if (!['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
		event.stopPropagation();
		if (gesture.begin(owner)) keys.add(event.key);
		else event.preventDefault();
	}

	function rangeInput(input: HTMLInputElement, owner: string, accepted: number, patch: SceneSkyUpdatePayload) {
		if (gesture.owner === owner) gesture.move(owner, patch);
		// Svelte sets `value` as a property, so the default value is empty and would
		// sanitize to the midpoint; a refused input restores the accepted value.
		else input.value = String(accepted);
	}

	$effect(() => () => {
		if (colorFrame !== undefined) cancelAnimationFrame(colorFrame);
	});

	function colorOpen(event: MouseEvent & { currentTarget: HTMLInputElement }, owner: string) {
		if (!gesture.begin(owner)) {
			event.preventDefault();
			return;
		}
		if (typeof CSS === 'undefined' || !CSS.supports?.('selector(input:open)')) return;
		const input = event.currentTarget;
		if (colorFrame !== undefined) cancelAnimationFrame(colorFrame);
		const check = () => {
			colorFrame = undefined;
			if (!input.isConnected || gesture.owner !== owner) return;
			// A native chooser can restore the original value and close without firing change.
			if (!input.matches(':open')) cancel();
			else colorFrame = requestAnimationFrame(check);
		};
		colorFrame = requestAnimationFrame(check);
	}

	function colorChange(owner: string, patch: SceneSkyUpdatePayload) {
		if (gesture.owner !== owner) return;
		gesture.move(owner, patch);
		void gesture.commit(owner);
	}

	/** Two tabs, one tab stop: arrows and Home/End move between Sky and Looks. */
	function tabKey(event: KeyboardEvent) {
		if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
		event.preventDefault();
		const next = event.key === 'Home'
			? 'sky'
			: event.key === 'End'
				? 'looks'
				: look.panelTab === 'sky' ? 'looks' : 'sky';
		look.setPanelTab(next);
		const tablist = (event.currentTarget as HTMLElement).closest('[role=tablist]');
		queueMicrotask(() => tablist?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus());
	}
</script>

{#snippet range(label: string, value: number, min: number, max: number, step: number, readout: string, change: (value: number) => SceneSkyUpdatePayload)}
	<label class="range">
		<span>{label}<output>{readout}</output></span>
		<input type="range" {min} {max} {step} {value} disabled={look.busy}
			onpointerdown={() => gesture.begin(label)}
			onpointerup={() => void gesture.commit(label)}
			onpointercancel={() => cancelOwn(label)} onblur={() => cancelOwn(label)}
			onkeydown={(event) => rangeKey(event, label)} onkeyup={(event) => keyRelease(event, label)}
			oninput={(event) => rangeInput(event.currentTarget, label, value, change(event.currentTarget.valueAsNumber))}
			{@attach (input) => {
				// A cancelled native drag keeps its thumb where the pointer left it;
				// outside its own gesture the thumb follows the Sky value.
				const accepted = String(value);
				if (gesture.owner !== label && input.value !== accepted) input.value = accepted;
			}}
		/>
	</label>
{/snippet}

{#snippet color(label: string, value: string, change: (value: string) => SceneSkyUpdatePayload)}
	<label class="color">
		<span>{label}</span>
			<input type="color" {value} disabled={look.busy}
				onclick={(event) => colorOpen(event, label)}
				oninput={(event) => { if (gesture.owner === label) gesture.move(label, change(event.currentTarget.value)); }}
				onchange={(event) => colorChange(label, change(event.currentTarget.value))}
				onblur={() => cancelOwn(label)}
			/>
	</label>
{/snippet}

<div class="sky">
	<div class="tabs" role="tablist" aria-label="Environment">
		<button type="button" role="tab" data-tab="sky" aria-selected={look.panelTab === 'sky'}
			tabindex={look.panelTab === 'sky' ? 0 : -1}
			onclick={() => look.setPanelTab('sky')} onkeydown={tabKey}>Sky</button>
		<button type="button" role="tab" data-tab="looks" aria-selected={look.panelTab === 'looks'}
			tabindex={look.panelTab === 'looks' ? 0 : -1}
			onclick={() => look.setPanelTab('looks')} onkeydown={tabKey}>Looks</button>
	</div>
	{#if look.panelTab === 'sky'}
	<div class="panel" role="tabpanel" aria-label="Sky">
	<header><strong>Sky</strong><span>{geographic ? 'Geographic' : presentation.label}</span>
		{#if look.edited}<span class="edited">edited · <button type="button" class="link" disabled={look.busy} onclick={look.resetSky}>Reset</button></span>{/if}
	</header>
	{#if !geographic && sky.preset !== 'studio'}
		<div class="readings">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<svg width="120" height="120" viewBox="0 0 120 120" role="slider" tabindex="0"
				data-sky-initial-focus aria-label="Time of day" aria-valuemin="0" aria-valuemax="24" aria-valuenow={sky.time}
				aria-valuetext={`${hhmm(sky.time)}, ${phaseName(sky.time)}`}
				class:dim={fading && gesture.owner !== 'dial-time'}
				onpointerdown={(event) => dialPress(event, 'time')} onpointermove={(event) => dialMove(event, 'time')}
				onpointerup={(event) => dialRelease(event, 'time')} onpointercancel={() => cancelOwn('time')} onblur={() => cancelOwn('time')}
				onkeydown={(event) => dialKey(event, 'time')} onkeyup={(event) => keyRelease(event, 'time')}
			>{@html timeDialSVG(sky, gesture.owner === 'time', id)}</svg>
			<div>
				<div class="hour" class:dim={fading && gesture.owner !== 'dial-time'}>{hhmm(sky.time)}</div>
				<div class="phase" class:dim={fading && gesture.owner !== 'dial-time'}>
					{phaseName(sky.time)}
					{#if body.body !== 'none'}<br />{body.body === 'sun' ? 'Sun' : 'Moon'} bearing {Math.round(body.az)}° · {Math.round(body.el)}° high{/if}
				</div>
				<div class="direction" class:dim={fading && gesture.owner !== 'dial-heading'}>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<svg width="28" height="28" viewBox="0 0 28 28" role="slider" tabindex="0"
						aria-label="Sun direction at noon" aria-valuemin="0" aria-valuemax="360" aria-valuenow={sky.heading}
						aria-valuetext={`${Math.round(sky.heading)} degrees`}
						onpointerdown={(event) => dialPress(event, 'heading')} onpointermove={(event) => dialMove(event, 'heading')}
						onpointerup={(event) => dialRelease(event, 'heading')} onpointercancel={() => cancelOwn('heading')} onblur={() => cancelOwn('heading')}
						onkeydown={(event) => dialKey(event, 'heading')} onkeyup={(event) => keyRelease(event, 'heading')}
					>{@html compassSVG(sky.heading)}</svg>
					<span>Noon {Math.round(sky.heading)}°<br /><button type="button" class="link" disabled={look.busy} onclick={look.aimThroughWindows}>Aim through windows</button></span>
				</div>
			</div>
		</div>
	{/if}
	{#if geo !== null}
	<div class="geo" data-geographic-sky data-accepted-utc={acceptedGeo?.instant.utcSeconds ?? ''}>
		<div class="geo-head"><strong>Place and instant</strong>
			<span>{geo.artistic === undefined ? 'Natural' : 'Artistic'}</span>
			<button type="button" class="link" disabled={look.busy} onclick={() => void look.setEnvironment('daylight')}>Presets</button>
		</div>
		<GeographicSkyDial {look} onPinSun={pinSun} />
		<div class="geo-grid">
			<label>Latitude<input type="number" min="-90" max="90" step="0.0001" value={geo.site.latitude} disabled={look.busy}
				onchange={(event) => siteNumber('latitude', event.currentTarget.value)} /></label>
			<label>Longitude<input type="number" min="-180" max="180" step="0.0001" value={geo.site.longitude} disabled={look.busy}
				onchange={(event) => siteNumber('longitude', event.currentTarget.value)} /></label>
			<label>Elevation m<input type="number" min="-400" max="8000" step="1" value={geo.site.elevation} disabled={look.busy}
				onchange={(event) => siteNumber('elevation', event.currentTarget.value)} /></label>
			<label>North °<input type="number" min="0" max="359.99" step="0.1" value={geo.site.northBearing} disabled={look.busy}
				onchange={(event) => siteNumber('northBearing', event.currentTarget.value)} /></label>
		</div>
		<label class="range">Date<input type="date" value={localParts.date} disabled={look.busy}
			onchange={(event) => instantChange({ date: event.currentTarget.value })} /></label>
		<label class="range">Local time<input type="time" step="60" value={localParts.time} disabled={look.busy}
			onchange={(event) => instantChange({ time: event.currentTarget.value })} /></label>
		<label class="range">UTC offset minutes<input type="number" min={SCENE_GEOGRAPHIC_OFFSET_MINUTES_MIN} max={SCENE_GEOGRAPHIC_OFFSET_MINUTES_MAX} step="15"
			value={geo.instant.offsetMinutes} disabled={look.busy}
			onchange={(event) => instantChange({ offsetMinutes: event.currentTarget.valueAsNumber })} /></label>
		<p class="geo-readout">
			Sun {geographicBodies ? geographicBodies.sun.azimuthDegrees.toFixed(1) : '—'}° / {geographicBodies ? geographicBodies.sun.altitudeDegrees.toFixed(1) : '—'}° ·
			Moon {geographicBodies ? geographicBodies.moon.azimuthDegrees.toFixed(1) : '—'}° / {geographicBodies ? geographicBodies.moon.altitudeDegrees.toFixed(1) : '—'}°
			{#if geographicReading}<br />Meter {formatLux(geographicReading.meterIlluminance)} · baseline {geographicReading.baselineEV.toFixed(2)} EV
				<br /><span data-atmosphere-validity={geographicReading.validity.physicallyBased ? 'physical' : 'not-physical'} data-atmosphere-accuracy={geographicReading.validity.accuracy}>{atmosphereValidityLabel(geographicReading.validity)}</span>{/if}
		</p>
		<!-- Haze is a logarithmic view of the physical aerosol optical depth (E1). -->
		<label class="range">Haze<input type="range" min="0" max="1" step="0.01"
			value={hazeOfAerosolOpticalDepth(geo.atmosphere.aerosolOpticalDepth)} disabled={look.busy}
			onchange={(event) => void look.updateGeographic({ atmosphere: { aerosolOpticalDepth: aerosolOpticalDepthOfHaze(event.currentTarget.valueAsNumber) } })} /></label>
		<label class="range">Aerosol optical depth<input type="number" min="0" max="3" step="0.001"
			value={geo.atmosphere.aerosolOpticalDepth} disabled={look.busy}
			onchange={(event) => {
				const value = event.currentTarget.valueAsNumber;
				if (Number.isFinite(value)) void look.updateGeographic({ atmosphere: { aerosolOpticalDepth: Math.min(3, Math.max(0, value)) } });
			}} /></label>
		<label class="color"><span>Hold display baseline</span>
			<input type="checkbox" role="switch" checked={geographicReading?.held ?? false} disabled={look.busy}
				onchange={(event) => holdBaseline(event.currentTarget.checked)} />
		</label>
		<div class="geo-artistic">
			<label class="range">Sun gain<input type="range" min="0" max="2" step="0.05" value={geo.artistic?.sunGain ?? 1} disabled={look.busy}
				onchange={(event) => void look.updateGeographic({ artistic: { sunGain: event.currentTarget.valueAsNumber } })} /></label>
			<div class="choice">
				<button type="button" disabled={look.busy} onclick={pinSun}>Pin Sun</button>
				<button type="button" disabled={look.busy} onclick={() => void look.updateGeographic({ artistic: { skyTint: [1.12, 1, 0.92] } })}>Warm sky</button>
				<button type="button" disabled={look.busy} onclick={() => void look.updateGeographic({ artistic: { skyTint: [0.92, 1, 1.12] } })}>Cool sky</button>
				<button type="button" disabled={look.busy} onclick={() => void look.updateGeographic({ artistic: null })}>Natural</button>
			</div>
		</div>
	</div>
	{:else}
	<div class:dim={fading}>
		<div class="tiles">
			{#each WORLD_ENVIRONMENT_CHOICES as preset (preset.preset)}
				<button type="button" data-sky-initial-focus={sky.preset === 'studio' && preset.preset === 'studio' ? '' : undefined}
					aria-label={preset.label} title={preset.label} aria-pressed={preset.preset === sky.preset} disabled={look.busy}
					onclick={() => look.setEnvironment(preset.preset)}>
					<i style:background={`linear-gradient(${preset.swatch.join(',')})`}>
						{#if preset.glyph}<svg viewBox="0 0 24 24" aria-hidden="true">{@html skyGlyph(12, 13, 4.2, preset.glyph)}</svg>{/if}
					</i>
					{preset.short}
				</button>
			{/each}
		</div>
		<button type="button" class="geo-enter" disabled={look.busy} onclick={enterGeographic}>Place and instant…</button>
		{#if sky.preset === 'studio'}
			<p>Studio light is even and fixed. Pick a sky to set the time.</p>
		{:else}
			{@render range('Haze', sky.haze, 0, 100, 1, `${sky.haze}%`, (haze) => ({ haze }))}
			<details open={more} ontoggle={saveMore}>
				<summary>More</summary>
				<label class="color"><span>Sun shadows <small>Also applies to Moon at night</small></span>
					<input type="checkbox" role="switch" checked={sky.sunShadows} disabled={look.busy}
						onchange={(event) => void look.updateSky({ sunShadows: event.currentTarget.checked })} />
				</label>
				{@render range('Noon height', sky.arcHeight, 20, 80, 1, `${sky.arcHeight}°`, (arcHeight) => ({ arcHeight }))}
				{@render range('Exposure', sky.exposure, -2, 2, 0.1, `${sky.exposure > 0 ? '+' : ''}${sky.exposure.toFixed(1)} EV`, (exposure) => ({ exposure }))}
				{@render color('Sky colour', sky.skyColor, (skyColor) => ({ skyColor }))}
				{@render color('Ground colour', sky.groundColor, (groundColor) => ({ groundColor }))}
				{@render color('Moon colour', sky.moon.color, (color) => ({ moon: { color } }))}
				{@render range('Moon strength', sky.moon.strength, 0, 1, 0.05, `${Math.round(sky.moon.strength * 100)}%`, (strength) => ({ moon: { strength } }))}
				{@render range('Sun shadow softness', sky.softness, 0, 1, 0.05, sky.softness.toFixed(2), (softness) => ({ softness }))}
			</details>
			<div class="display" data-display-response={reproduction?.kind ?? 'calibrated'}>
				<span class="label">Display response</span>
				<div class="choice" role="group" aria-label="Display response">
					<button type="button" aria-pressed={reproduction === undefined} disabled={look.busy}
						onclick={() => chooseDisplay(false)}>Calibrated</button>
					<button type="button" aria-pressed={reproduction !== undefined} disabled={look.busy}
						onclick={() => chooseDisplay(true)}>Spatial</button>
				</div>
				{#if reproduction !== undefined}
					<label class="range">
						<span>Display exposure<output data-display-exposure>{displayEv > 0 ? '+' : ''}{displayEv.toFixed(1)} EV</output></span>
						<input type="range" min="-12" max="12" step="0.5" value={displayEv} disabled={look.busy}
							aria-describedby="{id}-display-note"
							oninput={(event) => displayInput(event.currentTarget)}
							onchange={displayCommit} onblur={() => look.display.cancel()} />
					</label>
					<small id="{id}-display-note">Highlights roll off smoothly. This is how the World is shown, not the Sky's light.</small>
				{:else}
					<small>Spatial reproduction opts this World in to a highlight shoulder.</small>
				{/if}
			</div>
		{/if}
	</div>
	{/if}
	</div>
	{:else}
	<div class="panel" role="tabpanel" aria-label="Looks"><LooksPanel {look} /></div>
	{/if}
</div>

<style>
	.sky { padding: 12px; display: grid; gap: 8px; }
	header { display: flex; gap: 8px; align-items: baseline; color: var(--shell-ink); }
	header strong { font-size: 15px; }
	header span, p, .phase, small { color: var(--shell-ink-2); font-size: 12px; }
	.edited { margin-left: auto; }
	.link { padding: 0; border: 0; background: none; color: var(--shell-forest); text-decoration: underline; cursor: pointer; }
	.readings { display: grid; grid-template-columns: 120px 1fr; align-items: center; gap: 12px; }
	.hour { font: 26px/1.1 var(--shell-mono); }
	.phase { line-height: 1.4; }
	.direction { display: flex; align-items: center; gap: 6px; margin-top: 5px; font-size: 11px; }
	svg[role=slider] { touch-action: none; cursor: grab; }
	svg[role=slider]:active { cursor: grabbing; }
	.tiles { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 6px; }
	.tiles button { display: grid; gap: 2px; justify-items: center; padding: 3px 0; min-width: 0; font: 10px var(--shell-sans); color: inherit; background: transparent; border: 1px solid var(--shell-hairline); border-radius: 5px; }
	.tiles button[aria-pressed=true] { border-color: var(--shell-forest); box-shadow: inset 0 0 0 1px var(--shell-forest); }
	.tiles i { width: calc(100% - 6px); height: 24px; border-radius: 3px; display: grid; place-items: center; }
	.tiles svg { height: 24px; width: 24px; }
	.range { display: grid; gap: 2px; margin-top: 8px; }
	.range > span, .color { display: flex; align-items: center; justify-content: space-between; }
	input[type=range] { width: 100%; margin: 0; accent-color: var(--shell-forest); }
	output { font: 11px var(--shell-mono); }
	details { border-top: 1px solid var(--shell-hairline); margin-top: 8px; padding-top: 6px; }
	summary { cursor: pointer; }
	.color { margin-top: 8px; }
	.color small { display: block; }
	.color input[type=color] { width: 42px; height: 26px; }
	.dim { opacity: .2; }
	.display { display: grid; gap: 4px; border-top: 1px solid var(--shell-hairline); margin-top: 8px; padding-top: 6px; }
	.display .label { font-size: 12px; color: var(--shell-ink); }
	.choice { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
	.choice button { padding: 4px 0; font: 11px var(--shell-sans); color: inherit; background: transparent; border: 1px solid var(--shell-hairline); border-radius: 5px; cursor: pointer; }
	.choice button[aria-pressed=true] { border-color: var(--shell-forest); box-shadow: inset 0 0 0 1px var(--shell-forest); }
	p { margin: 8px 0 0; }
	.tabs { display: flex; gap: 2px; margin: -4px 0 2px; border-bottom: 1px solid var(--shell-hairline); }
	.tabs button { padding: 4px 8px; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--shell-ink-2); font: 11px var(--shell-sans); cursor: pointer; }
	.tabs button[aria-selected=true] { color: var(--shell-ink); border-bottom-color: var(--shell-forest); }
	.panel { display: grid; gap: 8px; }
	.geo { display: grid; gap: 6px; }
	.geo-head { display: flex; align-items: baseline; gap: 8px; }
	.geo-head span { color: var(--shell-ink-2); font-size: 11px; }
	.geo-head .link { margin-left: auto; }
	.geo-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 6px; }
	.geo-grid label { display: grid; font-size: 11px; color: var(--shell-ink-2); }
	.geo-grid input { width: 100%; min-width: 0; }
	.geo-readout { font: 10px var(--shell-mono); color: var(--shell-ink-2); margin: 0; line-height: 1.4; }
	.geo-enter { margin-top: 6px; padding: 4px 0; font: 11px var(--shell-sans); color: inherit; background: transparent; border: 1px solid var(--shell-hairline); border-radius: 5px; cursor: pointer; }
	.geo-artistic { display: grid; gap: 4px; border-top: 1px solid var(--shell-hairline); padding-top: 6px; }
	.geo-artistic .choice { grid-template-columns: 1fr 1fr; }
</style>
