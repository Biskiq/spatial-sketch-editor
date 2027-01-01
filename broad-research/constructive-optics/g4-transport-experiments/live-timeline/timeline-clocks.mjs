// Harness-only observation. The controller can publish a new generation while an older
// tile is still visible. Even the version stays the same across refinement passes.
// Associate the actual overlay draw with the pass that was installed on this Canvas.
export function observeDraws(code) {
	const insert = (after, text) => {
		if (code.split(after).length !== 2) throw new Error('Missing or ambiguous Stage probe: ' + after);
		code = code.replace(after, () => after + text);
	};
	insert('const stats = initialStageStats();', `
		const scope = globalThis as any;
		const probeStats = stats as any;
		probeStats.canvasId = scope.__timelineCanvas = (scope.__timelineCanvas ?? 0) + 1;
	`);
	insert('stats.last = rest;', `
		probeStats.passGeneration = (activeCaustic?.trace as any)?.generationId ?? null;
		const loss = rest.labels?.find((label) => /^gpu-view-(?:refused|lost)/.test(label));
		if (loss && (activeCaustic || loss.includes('gpu-error')))
			probeStats.viewFailure = { pass: stats.published, reason: loss };
	`);
	insert('stats.lastPresentedAt = probe.lastPresentedAt;', `
		if (draw.visible && !wrong && shown && boundEpoch === current && boundEpoch === epochKey(shown.epoch) && shown.caustic &&
			shown.caustic === activeCaustic?.version && probeStats.presented?.pass !== stats.published) {
			probeStats.presented = {
				pass: stats.published, version: shown.caustic, epoch: boundEpoch,
				generation: probeStats.passGeneration, interim: shown.interim,
				final: stats.last?.final === true, spp: stats.last?.spp
			};
		}
	`);
	return code;
}

/** One observation, relative to the surface BEFORE the request. A remount resets counters. */
export function measureStep(name, before, s) {
	const remounted = s.canvasId != null && s.canvasId !== before?.canvasId;
	const prior = remounted ? 0 : before?.published ?? 0;
	const changesWorld = ['relight', 'sky', 'hour', 'move', 'moveglass', 'movedim', 'undo', 'replace', 'supersede', 'supersedelook'].includes(name);
	const recovering = name === 'lose' || name === 'losemid';
	const changed = remounted || (recovering ? s.epoch !== before?.epoch :
		!changesWorld || s.generation !== before?.generation);
	const first = changed && s.status === 'published' && !!s.generation;
	const p = s.presented;
	const traced = first && s.shown && !!p && !!s.version && p.pass === s.published && p.pass > prior &&
		p.epoch === s.epoch && p.version === s.version && p.generation === s.generation;
	const lit = traced && !s.running && p.interim === false;
	// A final draw of light that never said how accurate it is proves nothing about the finished solve.
	const settled = lit && p.final && s.terminal === true && s.finals > (remounted ? 0 : before?.finals ?? 0);
	const failure = s.wrong > (remounted ? 0 : before?.wrong ?? 0) ? 'wrong-epoch'
		: s.viewFailure?.pass > prior ? s.viewFailure.reason
		// The worker broke: what is still shown is the look before, however often it is drawn.
		: changed && !s.running && /^worker-/.test(s.reason ?? '') ? s.reason : null;
	return { first, traced, lit, settled, failure };
}
