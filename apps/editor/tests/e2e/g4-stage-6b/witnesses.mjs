/**
 * G4 Stage 6b · mounted qualification phases and witnesses (QEI).
 *
 * Orchestration (phase order, prerequisites, selection, retention) belongs to
 * QEI. Gate semantics belong to the owning workstream named on each witness;
 * a change to a witness's gates is that owner's change.
 *
 * Phases run in the canonical order below. `effect` says whether a phase
 * changes the mounted World ('action'), only waits on a predicate ('wait') or
 * only reads ('read'). A witness's `phases` are the phases whose observations
 * its gates consume; prerequisites are resolved by `planPhases`.
 *
 * `context: 'independent'` means the witness's observations depend only on its
 * phases and their prerequisites, so a focused run is equivalent to the full
 * journey for that witness. `context: 'canonical'` means its acceptance meaning
 * depends on the full journey's action history up to its last phase, so every
 * earlier action phase runs too.
 *
 * Every gate is declared unconditionally with a stable id. A missing
 * observation is `not-observed` (`need`), never a missing gate. `notApplicable`
 * is used only where the original runner documented the exemption.
 */
import { need, notApplicable } from '../../../../../tools/qualification/qei.mjs';

export const PROGRAMME = 'g4-stage-6b-mounted';

export const PHASES = [
	{ id: 'boot', effect: 'action', requires: [] },
	{ id: 'load', effect: 'action', requires: ['boot'] },
	{ id: 'initial-settle', effect: 'wait', requires: ['load'] },
	{ id: 'caustic-terminal-stage', effect: 'wait', requires: ['load'] },
	{ id: 'caustic-terminal-preview', effect: 'wait', requires: ['load'] },
	{ id: 'post-g4-settle', effect: 'wait', requires: ['caustic-terminal-stage', 'caustic-terminal-preview'] },
	{ id: 'preview-post-g4-settle', effect: 'wait', requires: ['caustic-terminal-preview'] },
	{ id: 'collect-full', effect: 'read', requires: ['load'] },
	{ id: 'mounted-epoch-fault', effect: 'action', requires: ['collect-full'] },
	// Off and on are matched only from a settled final pass: earlier, neither the
	// first eye pass nor the indirect light has arrived.
	{ id: 'caustic-toggle-full', effect: 'action', requires: ['post-g4-settle'] },
	{ id: 'journey-noDielectric', effect: 'action', requires: ['load'] },
	{ id: 'journey-skyEdit', effect: 'action', requires: ['load'] },
	{ id: 'journey-skyGain', effect: 'action', requires: ['load'] },
	{ id: 'journey-weatherFog', effect: 'action', requires: ['load'] },
	{ id: 'baseline-telemetry', effect: 'read', requires: ['load'] },
	{ id: 'interaction-burst', effect: 'action', requires: ['load'] },
	// WS8-specific mounted journeys appended after the canonical lifecycle history
	// through `interaction-burst`, so canonical observations keep their meaning.
	{ id: 'journey-ws8-u', effect: 'action', requires: ['load'] },
	{ id: 'journey-ws8-u-gain', effect: 'action', requires: ['journey-ws8-u'] },
	{ id: 'journey-ws8-dielectric', effect: 'action', requires: ['load'] },
	{ id: 'journey-ws8-medium-edit', effect: 'action', requires: ['journey-ws8-dielectric'] },
	{ id: 'matte-court', effect: 'action', requires: ['load'] },
	{ id: 'matte-receiver', effect: 'action', requires: ['load'] },
];

/**
 * Downstream capabilities a witness's acceptance depends on. A capability
 * that has not landed on this tree makes the witness `outstanding`: its gates
 * still run and are recorded, but its result is neither the selecting
 * workstream's pass nor its failure. The owning PR flips `landed` when it
 * merges; retained observations are then re-evaluated without a rerun.
 */
export { default as CAPABILITIES } from './capabilities.json' with { type: 'json' };

/**
 * Dependency groups of every mounted witness (git pathspecs from the repository
 * root). Deliberately coarse: any change in a group invalidates the evidence of
 * every witness, because every witness observes the same mounted product. Gate
 * code (this file) and capability state are not inputs: retained observations
 * are re-evaluated with the current gates.
 */
/**
 * Run configuration (a fingerprint component). Settle and burst limits are
 * timeouts, not sample budgets, but a timeout can change an outcome, so a
 * different value is different evidence.
 */
export function runConfig(env = {}) {
	const settleMs = Math.max(30_000, Number(env.G4_6B_SETTLE_MS ?? 1_200_000));
	return {
		backends: ['webgpu'],
		settleMs,
		burstSettleMs: Math.max(30_000, Number(env.G4_6B_BURST_SETTLE_MS ?? settleMs)),
		burstFrames: Math.max(2, Math.floor(Number(env.G4_6B_BURST_FRAMES ?? 90))),
	};
}

export const FINGERPRINT_GROUPS = {
	production: [
		'apps/editor/src',
		'apps/editor/static',
		'packages',
		'apps/editor/package.json',
		'apps/editor/svelte.config.js',
		'apps/editor/vite.config.ts',
		'apps/editor/tsconfig.json',
		'apps/editor/vite',
	],
	harness: [
		'apps/editor/tests/e2e/g4-stage-6b',
		':(exclude)apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs',
		':(exclude)apps/editor/tests/e2e/g4-stage-6b/capabilities.json',
		':(exclude)apps/editor/tests/e2e/g4-stage-6b/inventory.json',
		':(exclude)apps/editor/tests/e2e/g4-stage-6b/*.md',
		'tools/qualification/qei.mjs',
	],
	toolchain: ['package-lock.json', 'package.json'],
};

const SURFACES = ['stage', 'preview'];
const CHANNELS = ['ordinary', 'retainedQ', 'explicitU', 'combined'];

// ---------------------------------------------------------------- WS1

/** WS1 · Preview initial publication and root history (the Preview regression). */
const previewInitialPublication = {
	id: 'ws1.preview-initial-publication',
	owner: 'WS1',
	lane: 'ws1',
	context: 'independent',
	phases: ['caustic-terminal-preview', 'preview-post-g4-settle', 'collect-full'],
	evaluate(o, gate) {
		const outcome = o.row?.initialPreviewCausticOutcome;
		const state = () => need(outcome?.state, 'Preview caustic controller state was not recorded');
		const g3 = o.row?.full?.g3?.preview;
		const labels = () => {
			const s = state();
			return Array.isArray(s.labels) ? s.labels : [];
		};
		// The refusal gates assert that something did not happen. Only a finished,
		// published job proves that: one that withheld earlier never reached the
		// step, and one still refining can be refused at its final commit.
		const absent = (s, refused) => {
			if (!refused && s.running !== false) need(null, 'Preview job had not finished');
			if (!refused && s.lastStatus !== 'published') {
				need(null, `Preview job withheld before this step (reason=${s.lastReason})`);
			}
			return !refused;
		};
		gate('preview.initial-g4.terminal', () => {
			const r = need(outcome, 'Preview terminal wait did not run');
			return [
				r.settled === true && r.timedOut === false,
				`Preview initial G4 job reaches a terminal outcome (settled=${r.settled}, timedOut=${r.timedOut}, elapsed=${r.elapsedMs} ms)`,
			];
		});
		gate('preview.initial-g4.published', () => {
			const s = state();
			return [
				s.lastStatus === 'published' && s.running === false && (s.published ?? 0) >= 1,
				`Preview initial G4 job publishes (status=${s.lastStatus}, reason=${s.lastReason}, published=${s.published}, running=${s.running})`,
			];
		});
		gate('preview.initial-g4.root-history-valid', () => {
			const s = state();
			const text = `${s.lastReason ?? ''} ${JSON.stringify(s.detail ?? '')}`;
			return [
				absent(s, /invalid-root-history|failed closure validation/.test(text)),
				`Preview root history validates (reason=${s.lastReason}, detail=${String(JSON.stringify(s.detail ?? null)).slice(0, 240)})`,
			];
		});
		gate('preview.initial-g4.forward-commit-accepted', () => {
			const s = state();
			return [
				absent(s, s.lastReason === 'forward-commit-refused'),
				`Preview forward commit is not refused (reason=${s.lastReason})`,
			];
		});
		gate('preview.initial-g4.no-transmission-fallback', () => {
			const s = state();
			return [
				absent(s, s.transmissionFallback !== null || labels().includes('preview-approx-transmission')),
				`Preview settles dielectric casters without preview-approx-transmission fallback (state=${s.transmissionFallback}, labels=${labels().join(', ')})`,
			];
		});
		gate('preview.initial-g4.settled-after-publication', () => {
			const r = need(o.row?.previewPostG4Settle, 'Preview post-G4 settle did not run');
			return [
				r.settled === true,
				`Preview shows a current final G3 pass after the G4 terminal (settled=${r.settled}, elapsed=${r.elapsedMs} ms, requireG4=${r.requireG4})`,
			];
		});
		gate('preview.g3.carries-g4-product', () => {
			const read = need(g3, 'Preview G3 readback was not collected');
			return [
				Boolean(read.g4),
				`Preview G3 pass carries the G4 product (labels=${(read.labels ?? []).join(', ')})`,
			];
		});
		gate('preview.g3.g4-additive', () => {
			const g4 = need(need(g3, 'Preview G3 readback was not collected').g4, 'Preview G4 product withheld');
			return [
				g4.recomputedMaxAdditiveError <= g4.additiveTolerance,
				`Preview G4 additive decomposition holds (${g4.recomputedMaxAdditiveError} <= ${g4.additiveTolerance})`,
			];
		});
		gate('preview.g3.final-current-finite', () => {
			const read = need(g3, 'Preview G3 readback was not collected');
			return [
				read.final === true && read.epochCurrent === true && read.finite === true,
				`Preview G3 pass is final, current and finite (final=${read.final}, epochCurrent=${read.epochCurrent}, finite=${read.finite})`,
			];
		});
		gate('preview.g3.zero-wrong-epoch', () => {
			const snap = need(o.row?.full?.snapshots?.preview, 'Preview snapshot was not collected');
			return [
				snap.g3?.wrongEpochPresentations === 0,
				`Preview made zero wrong-epoch presentations (${snap.g3?.wrongEpochPresentations})`,
			];
		});
	},
};

/** WS1 · full-scene settle and G3/linear/D1 readback on both surfaces. */
const fullSceneReadback = {
	id: 'ws1.full-scene-readback',
	owner: 'WS1',
	lane: 'ws1',
	context: 'independent',
	phases: ['initial-settle', 'post-g4-settle', 'collect-full'],
	evaluate(o, gate) {
		const full = o.row?.full;
		for (const surface of SURFACES) {
			const g3 = full?.g3?.[surface];
			const available = () => {
				const read = need(g3, `${surface} G3 readback was not collected`);
				if (read.available !== true) need(null, `${surface} G3 readback unavailable`);
				return read;
			};
			gate(`${surface}.initial-settle`, () => {
				const settle = need(o.row?.initialSettle, 'initial settle did not run');
				return [settle.settled, `initial D1/G3 settle completed for both surfaces (${surface} checked)`];
			});
			gate(`${surface}.g3.available`, () => [
				need(g3, `${surface} G3 readback was not collected`).available === true,
				`${surface} G3 pass readback is available`,
			]);
			gate(`${surface}.g3.final`, () => [available().final === true, `${surface} G3 pass is final`]);
			gate(`${surface}.g3.epoch-current`, () => [
				available().epochCurrent === true,
				`${surface} G3 pass is in the current epoch`,
			]);
			gate(`${surface}.g3.finite`, () => [available().finite === true, `${surface} G3 radiance is finite`]);
			gate(`${surface}.g3.non-zero`, () => {
				const read = available();
				return [
					read.radianceStats?.meanLuminance > 0,
					`${surface} G3 radiance is non-zero (${read.radianceStats?.meanLuminance})`,
				];
			});
			gate(`${surface}.g3.owns-pixels`, () => {
				const read = available();
				return [read.owned > 0, `${surface} G3 pass owns pixels (${read.owned})`];
			});
			gate(`${surface}.g3.g4-additive`, () => {
				const g4 = need(available().g4, `${surface} G4 product withheld`);
				return [
					g4.recomputedMaxAdditiveError <= g4.additiveTolerance,
					`${surface} G4 additive decomposition holds (${g4.recomputedMaxAdditiveError} <= ${g4.additiveTolerance})`,
				];
			});
			gate(`${surface}.g3.zero-wrong-epoch`, () => {
				const snap = need(full?.snapshots?.[surface], `${surface} snapshot was not collected`);
				return [
					snap.g3?.wrongEpochPresentations === 0,
					`${surface} made zero wrong-epoch presentations`,
				];
			});
			gate(`${surface}.g3.overlay-shown`, () => {
				const snap = need(full?.snapshots?.[surface], `${surface} snapshot was not collected`);
				return [snap.g3?.shown === true, `${surface} G3 overlay is shown after settle`];
			});
			const lin = full?.linear?.[surface];
			const linear = () => need(lin, `${surface} linear capture was not collected`);
			gate(`${surface}.linear.ok`, () => [linear().ok === true, `${surface} linear float capture succeeded`]);
			gate(`${surface}.linear.finite`, () => [linear().finite === true, `${surface} linear capture is finite`]);
			gate(`${surface}.linear.non-zero`, () => [
				linear().nonZeroPixels > 0,
				`${surface} linear capture has non-zero pixels (${linear().nonZeroPixels})`,
			]);
			gate(`${surface}.linear.mean-positive`, () => [
				linear().meanLuminance > 0,
				`${surface} linear mean luminance is positive`,
			]);
			const inside = () => (linear().points ?? []).filter((point) => Array.isArray(point.linear));
			gate(`${surface}.linear.receivers-inside`, () => [
				inside().length >= 3,
				`${surface} linear capture samples at least 3 receivers inside the view (${inside().length})`,
			]);
			gate(`${surface}.linear.points-finite`, () => [
				inside().every((point) => point.linear.every((value) => Number.isFinite(value))),
				`${surface} linear point samples are finite`,
			]);
			const d1 = full?.illumination?.[surface];
			const field = () => {
				const read = need(d1, `${surface} D1 illumination was not collected`);
				return need(read.field ? read : null, `${surface} D1 illumination field absent`);
			};
			gate(`${surface}.d1.field`, () => [
				Boolean(need(d1, `${surface} D1 illumination was not collected`).field),
				`${surface} D1 illumination field is present`,
			]);
			gate(`${surface}.d1.terms-non-zero`, () => [
				Object.values(field().totals ?? {}).some((sum) => sum > 0),
				`${surface} D1 illumination terms are non-zero`,
			]);
			gate(`${surface}.d1.per-term-samples`, () => {
				const sample = field().samples?.[0];
				return [
					Array.isArray(sample?.sky) &&
						Array.isArray(sample?.direct) &&
						Array.isArray(sample?.firstDiffuse) &&
						Array.isArray(sample?.higherDiffuse),
					`${surface} D1 per-term samples have sky/direct/firstDiffuse/higherDiffuse`,
				];
			});
			gate(`${surface}.d1.totals-finite`, () => {
				const sample = field().samples?.[0];
				return [
					Array.isArray(sample?.total) && sample.total.every((value) => Number.isFinite(value)),
					`${surface} D1 receiver totals are finite`,
				];
			});
		}
		gate('linear.positive-at-receivers', () => {
			const lin = need(full?.linear, 'linear captures were not collected');
			return [
				Boolean(
					lin.stage?.points?.some((point) => point.linear?.some((v) => v > 0)) &&
						lin.preview?.points?.some((point) => point.linear?.some((v) => v > 0)),
				),
				'Stage and Preview linear samples contain positive radiance at visible receivers',
			];
		});
	},
};

/** What the full scene asks for: six sources, each traced this often in independent parts. */
const FULL_SOURCES = 7;
const FULL_REPLICATES = 8;
const FULL_ROOTS_PER_REPLICATE = 32_768;

/** Source and replicate whose committed ranges leave a root out, repeat one or go past the last. */
function brokenRootRanges(ranges, sources) {
	const broken = [];
	for (const sourceId of sources)
		for (let replicate = 0; replicate < FULL_REPLICATES; replicate++) {
			let next = 0;
			const own = ranges
				.filter((range) => range.sourceId === sourceId && range.replicateIndex === replicate)
				.sort((a, b) => a.firstOrdinal - b.firstOrdinal);
			const whole = own.every(({ firstOrdinal, count }) => {
				const follows = firstOrdinal === next && count > 0;
				next += count;
				return follows;
			});
			if (!whole || next !== FULL_ROOTS_PER_REPLICATE) broken.push(`${sourceId} ${replicate}`);
		}
	return broken;
}

/** The luminance of a flux, as the variability report of a source gives it. */
const lumaOf = ([r = 0, g = 0, b = 0] = []) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** A pure metal has no diffuse light to keep. */
const isPureMetal = ({ transport, metalness }) => transport === 'no-diffuse' && metalness === 1;

/** Nor has a body of glass, when the same report admits it as one that light passes through. */
const isGlassBody = ({ transport, materialId }, casters) =>
	transport === 'no-diffuse' &&
	typeof materialId === 'string' &&
	casters.some(
		({ kind, admitted, materials }) =>
			kind === 'dielectric' &&
			admitted === true &&
			(materials ?? []).some(
				(name) => name.startsWith(`["${materialId}",`) && !name.includes(']:rough-sheet:'),
			),
	);

const isAmount = (value) => Number.isFinite(value) && value > 0;

/** Work left out, done with less, or done without its guide. */
const REFUSED_LABEL =
	/refus|non-passive|invalid|untrusted|withheld|failed|unresolved|allocation-frozen|guide-unavailable|coarsened|capacity-limited/;

/** WS1 · full-scene Stage G4 publication, dielectric admission and budget shape. */
const fullSceneG4Publication = {
	id: 'ws1.full-scene-g4-publication',
	owner: 'WS1',
	lane: 'ws1',
	context: 'independent',
	phases: ['caustic-terminal-stage', 'post-g4-settle', 'collect-full'],
	evaluate(o, gate) {
		const outcome = o.row?.initialCausticOutcome;
		const caustic = o.row?.full?.snapshots?.stage?.caustic;
		const stageCaustic = () => need(caustic, 'full Stage caustic state was not collected');
		const report = () => need(stageCaustic().lastReport, 'full Stage caustic report absent');
		const labels = () => (Array.isArray(report().labels) ? report().labels : []);
		const admission = () => (Array.isArray(report().casterAdmission) ? report().casterAdmission : []);
		const sources = () => (Array.isArray(report().sources) ? report().sources : []);
		const variability = () => report().variability ?? null;
		const memory = () => report().memory ?? null;
		const g3 = o.row?.full?.g3?.stage;
		gate('stage.initial-g4.terminal', () => {
			const r = need(outcome, 'Stage terminal wait did not run');
			return [
				r.settled === true && r.timedOut === false,
				`full-scene initial G4 job reaches a terminal outcome (settled=${r.settled}, timedOut=${r.timedOut}, elapsed=${r.elapsedMs} ms)`,
			];
		});
		gate('stage.initial-g4.published', () => {
			const s = need(outcome?.state, 'Stage caustic state was not recorded');
			return [
				s.lastStatus === 'published' && s.running === false,
				`full-scene initial G4 job publishes (status=${s.lastStatus}, reason=${s.lastReason})`,
			];
		});
		gate('stage.caustic.published', () => {
			const c = stageCaustic();
			return [
				c.lastStatus === 'published' && c.running === false,
				`full-scene Stage caustic status is published (status=${c.lastStatus}, reason=${c.lastReason})`,
			];
		});
		gate('stage.caustic.no-transmission-fallback', () => {
			const c = stageCaustic();
			return [
				c.transmissionFallback === null && report().transmissionFallback === null,
				`full-scene G4 settles every admitted dielectric caster without preview fallback (state=${c.transmissionFallback}, report=${report().transmissionFallback})`,
			];
		});
		gate('stage.labels.dielectric-caster-active', () => [
			labels().includes('dielectric-caster-active'),
			`full-scene G4 report carries dielectric-caster-active (${labels().join(', ')})`,
		]);
		gate('stage.labels.sky-caster-guided', () => {
			// The sky reaches the scene two ways: roots aimed by the launch guide, and samples that
			// receivers take of it. Labels alone show neither, and the flux of a source is both together.
			const sky = sources().filter((id) => id === 'sky').length;
			// A source without a guide adds the second label, whatever the others have.
			const aimed =
				labels().includes('ws6-launch-guide') &&
				!labels().includes('ws6-launch-guide-unavailable') &&
				Boolean(report().guideKey);
			const { flux = 0 } = variability()?.perSource?.sky ?? {};
			const gathered = (report().gathered ?? []).filter((entry) => entry.sourceId === 'sky');
			const arrives = gathered[0]?.flux?.some((value) => value > 0) === true;
			const traced = flux - lumaOf(gathered[0]?.flux);
			return [
				sky === 1 &&
					aimed &&
					traced > 1e-6 * flux &&
					gathered.length === 1 &&
					gathered[0].samplesPerCell > 0 &&
					arrives,
				`full-scene G4 aims at the casters for the sky and gathers it on the receivers (sources=${sky}, guide=${aimed}, traced flux=${traced} of ${flux}, samples per cell=${gathered[0]?.samplesPerCell})`,
			];
		});
		gate('stage.admission.mixed-casters', () => {
			const dielectric = admission().filter((entry) => entry.kind === 'dielectric' && entry.admitted);
			const specular = admission().filter((entry) => entry.kind === 'specular' && entry.admitted);
			return [
				dielectric.length >= 2 && specular.length >= 1,
				`full-scene G4 mixes admitted dielectric (${dielectric.length}) and specular (${specular.length}) casters`,
			];
		});
		gate('stage.admission.no-refusal', () => [
			Array.isArray(report().casterAdmission) && admission().every((entry) => entry.admitted === true),
			`full-scene G4 admits every participant caster without refusal (${admission().length} entries)`,
		]);
		gate('stage.labels.no-preview-fallback', () => [
			!labels().includes('preview-approx-transmission'),
			'full-scene G4 report carries no preview-approx-transmission fallback label',
		]);
		gate('stage.labels.no-refusal', () => {
			const allocation = report().allocation;
			const refused = labels().filter((label) => REFUSED_LABEL.test(label));
			const families = report().receiverFamilies ?? [];
			const judged = new Set(
				(report().terminal?.casters ?? []).map((entry) => `${entry.sourceId} ${entry.casterId}`),
			);
			const checks = {
				labels: refused.length === 0,
				detail: report().detail === null,
				allocated:
					allocation?.status === 'allocated' &&
					Boolean(allocation.planKey) &&
					allocation.pilotReplicates > 0,
				transported: Array.isArray(report().untransported) && report().untransported.length === 0,
				receivers:
					families.some((family) => family.qualified === true) &&
					families.every(
						(family) =>
							family.qualified === true ||
							isPureMetal(family) ||
							isGlassBody(family, admission()),
					),
				explicitU: memory()?.uStoreWithheldReason === null && memory().uStoreWithheldLeaves === 0,
				// Sparse support is allowed, but every source has to be judged on every caster.
				casters: judged.size > 0 && judged.size === sources().length * admission().length,
			};
			const groups = report().terminal?.groups ?? [];
			const missed = groups.map(({ group, missed: n, objectives }) => `${group} ${n}/${objectives}`);
			return [
				Object.values(checks).every(Boolean),
				`full-scene G4 refuses nothing and leaves no work out (${Object.entries(checks)
					.filter(([, ok]) => !ok)
					.map(([name]) => name)
					.join(
						', ',
					)}; ${refused.join(', ')}; D1 between patches: ${labels().includes('d1-provisional') ? 'provisional' : 'qualified'}; flags: ${(allocation?.unresolvedFlags ?? []).filter((flag) => !flag.includes(':')).join(', ')}; accuracy goals missed: ${missed.join(', ')})`,
			];
		});
		gate('stage.sources.six', () => [
			sources().length === FULL_SOURCES,
			`full-scene G4 report covers all ${FULL_SOURCES} D1 sources (${sources().length})`,
		]);
		gate('stage.sources.sky', () => [
			sources().includes('sky'),
			`full-scene G4 report transports the sky source through casters (${sources().join(', ')})`,
		]);
		gate('stage.variability.replicates', () => [
			variability()?.replicates === 8,
			`full-scene G4 report uses 8 IID replicates per source (${variability()?.replicates})`,
		]);
		gate('stage.variability.roots-per-replicate', () => {
			const planned = report().allocation?.sources ?? [];
			const counts = planned.map((entry) => entry.actualRootsPerReplicate);
			return [
				variability()?.rootsPerReplicate === FULL_ROOTS_PER_REPLICATE &&
					counts.length === FULL_SOURCES &&
					counts.every((count) => count === FULL_ROOTS_PER_REPLICATE),
				`full-scene G4 plans and reports ${FULL_ROOTS_PER_REPLICATE} roots per replicate of every source (${variability()?.rootsPerReplicate}; ${counts.join(', ')})`,
			];
		});
		gate('stage.roots.complete', () => {
			const expected = FULL_SOURCES * FULL_REPLICATES * FULL_ROOTS_PER_REPLICATE;
			const broken = brokenRootRanges(report().rootRanges ?? [], sources());
			return [
				sources().length === FULL_SOURCES && broken.length === 0 && report().roots === expected,
				`full-scene G4 commits every root once (${report().roots}/${expected}; not whole: ${broken.join(', ')})`,
			];
		});
		gate('stage.variability.per-source', () => {
			const keys = Object.keys(variability()?.perSource ?? {}).sort();
			return [
				JSON.stringify(keys) === JSON.stringify([...sources()].sort()),
				`full-scene G4 variability reports every source (${keys.length}/${sources().length})`,
			];
		});
		gate('stage.slices', () => [
			(report().slices ?? 0) > 0,
			`full-scene G4 report commits slices (${report().slices})`,
		]);
		gate('stage.memory.ledger-peak-recorded', () => [
			Number.isFinite(memory()?.ledgerPeakLiveCpuBytes) && memory().ledgerPeakLiveCpuBytes > 0,
			`full-scene G4 report records ledger peak live CPU bytes (${memory()?.ledgerPeakLiveCpuBytes})`,
		]);
		gate('stage.memory.ledger-within-ceiling', () => [
			isAmount(memory()?.ledgerCeilingCpuBytes) &&
				memory().ledgerPeakLiveCpuBytes <= memory().ledgerCeilingCpuBytes,
			`full-scene G4 ledger peak live CPU stays within the ledger's own ceiling (${memory()?.ledgerPeakLiveCpuBytes} <= ${memory()?.ledgerCeilingCpuBytes})`,
		]);
		gate('stage.memory.capacity-within-ceiling', () => [
			// The limit is what this machine was given. 1 GiB is where the M2 starts, not a cap.
			isAmount(memory()?.capacityPeakCpuBytes) &&
				isAmount(memory().capacityCeilingCpuBytes) &&
				memory().capacityPeakCpuBytes <= memory().capacityCeilingCpuBytes,
			`full-scene G4 worker capacity peak stays within the ceiling (${memory()?.capacityPeakCpuBytes} <= ${memory()?.capacityCeilingCpuBytes})`,
		]);
		gate('stage.memory.views-within-budget', () => {
			// What the page holds itself, CPU and GPU. The sum may pass its normal limit for a while, up
			// to the peak it was given; how often it did is told, not judged.
			const views = ['stage', 'preview'].map((view) => {
				const { limits, peak, unified, overruns, lastRefusal } = need(
					o.row?.full?.snapshots?.[view]?.capacity,
					`${view} capacity was not collected`,
				);
				const together = Math.max(unified?.peak, lastRefusal?.requiredBytes ?? 0);
				return {
					ok:
						[peak?.cpu, peak?.gpu, unified?.peak, limits?.cpu, limits?.gpu, limits?.unified].every(
							isAmount,
						) &&
						peak.cpu <= limits.cpu &&
						peak.gpu <= limits.gpu &&
						together <= (limits.peak ?? limits.unified),
					text: `${view} cpu ${peak?.cpu}/${limits?.cpu}, gpu ${peak?.gpu}/${limits?.gpu}, together ${together}/${limits?.unified} (peak ${limits?.peak}), over the normal limit ${overruns} times`,
				};
			});
			return [
				views.every(({ ok }) => ok),
				`both views stay within the memory this machine was given (${views.map(({ text }) => text).join('; ')})`,
			];
		});
		gate('stage.memory.no-dense-matrix', () => [
			memory()?.denseQualificationMatrixBytes === 0,
			'full-scene G4 report forms no dense qualification matrix',
		]);
		gate('stage.g3.final-current-finite', () => {
			const read = need(g3, 'full Stage G3 readback was not collected');
			return [
				read.final === true && read.epochCurrent === true && read.finite === true,
				`full Stage G3 pass is final, current and finite with G4 on (final=${read.final}, epochCurrent=${read.epochCurrent}, finite=${read.finite})`,
			];
		});
		gate('stage.g3.zero-unresolved', () => {
			const read = need(g3, 'full Stage G3 readback was not collected');
			return [
				read.unresolved === 0,
				`full Stage G3 visual convergence leaves zero unresolved pixels with G4 on (${read.unresolved})`,
			];
		});
		gate('stage.g3.zero-withheld', () => {
			const read = need(g3, 'full Stage G3 readback was not collected');
			return [
				read.withheldRatio === 0,
				`full Stage G3 withheld ratio is zero with G4 on (${read.withheldRatio})`,
			];
		});
	},
};

/**
 * The qualified G4 product checks shared by the full-scene and matched G4 ON
 * witnesses. `requireQualified` adds the per-pixel qualification gates.
 */
function g4ProductGates(gate, prefix, label, product, requireQualified) {
	const g4 = () => need(product(), `${label} G4 product absent`);
	gate(`${prefix}.present`, () => [Boolean(product()), `${label} G4 product is present`]);
	if (requireQualified) {
		gate(`${prefix}.qualified`, () => [
			g4().qualified === true,
			`${label} G4 product is qualified (qualified=${g4().qualified}, diagnostic=${g4().diagnostic})`,
		]);
	}
	gate(`${prefix}.not-diagnostic`, () => [g4().diagnostic === false, `${label} G4 product is not diagnostic`]);
	gate(`${prefix}.additive`, () => [
		g4().additiveOk === true && g4().recomputedMaxAdditiveError <= g4().additiveTolerance,
		`${label} G4 additive decomposition holds (ok=${g4().additiveOk}, error=${g4().recomputedMaxAdditiveError} <= ${g4().additiveTolerance})`,
	]);
	gate(`${prefix}.channels-finite`, () => {
		const channels = g4().channels ?? null;
		return [
			CHANNELS.every((name) => channels?.[name] && channels[name].nonFinite === 0),
			`${label} G4 channels are finite (${CHANNELS.map((name) => `${name}=${channels?.[name]?.nonFinite}`).join(', ')})`,
		];
	});
	for (const name of ['ordinary', 'retainedQ', 'combined']) {
		gate(`${prefix}.${name}-non-zero`, () => [
			(g4().channels?.[name]?.nonzero ?? 0) > 0,
			`${label} G4 ${name} channel is non-zero (${g4().channels?.[name]?.nonzero})`,
		]);
	}
	gate(`${prefix}.channel-sums-additive`, () => {
		const channels = g4().channels ?? null;
		const parts =
			(channels?.ordinary?.sum ?? Number.NaN) +
			(channels?.retainedQ?.sum ?? Number.NaN) +
			(channels?.explicitU?.sum ?? Number.NaN);
		const combined = channels?.combined?.sum ?? Number.NaN;
		const error = Math.abs(combined - parts);
		const scale = Math.max(1, Math.abs(combined));
		return [
			Number.isFinite(error) && error <= Math.max(1e-6, g4().additiveTolerance * scale),
			`${label} G4 channel sums are additive (combined=${combined}, parts=${parts}, error=${error})`,
		];
	});
	if (requireQualified) {
		gate(`${prefix}.owns-pixels`, () => [g4().ownedPixels > 0, `${label} G4 owns receiver pixels (${g4().ownedPixels})`]);
		gate(`${prefix}.qualifies-owned`, () => [
			g4().qualifiedPixels === g4().ownedPixels,
			`${label} G4 qualifies every owned pixel (${g4().qualifiedPixels}/${g4().ownedPixels})`,
		]);
		gate(`${prefix}.no-provisional-or-refused`, () => [
			g4().provisionalPixels === 0 && g4().refusedPixels === 0,
			`${label} G4 has no provisional or refused pixels (provisional=${g4().provisionalPixels}, refused=${g4().refusedPixels})`,
		]);
		gate(`${prefix}.coverage`, () => [Boolean(g4().coverage), `${label} G4 coverage report is present`]);
	}
}

/**
 * Full-scene qualified G4 product: receiver cell size and per-pixel
 * qualification. Its acceptance depends on WS6-correct's adaptive leaves and
 * reconstruction and on WS8's explicit-U receivers: the exhibition's glossy
 * dielectrics own pixels that only the U path can qualify. WS8 owns it as a
 * merge-blocking obligation; the id, gates and thresholds are WS6's, unchanged.
 */
const fullSceneG4Qualification = {
	id: 'ws6.full-scene-g4-qualification',
	owner: 'WS8',
	lane: 'integrated',
	context: 'independent',
	capabilities: ['ws6-correct', 'ws8-explicit-u'],
	phases: ['caustic-terminal-stage', 'post-g4-settle', 'collect-full'],
	evaluate(o, gate) {
		gate('stage.cell-size', () => {
			const report = need(o.row?.full?.snapshots?.stage?.caustic?.lastReport, 'full Stage caustic report absent');
			return [
				report.cellSizeM === 0.125,
				`full-scene G4 report keeps the 0.125 m receiver cell size (${report.cellSizeM})`,
			];
		});
		g4ProductGates(gate, 'stage.g4', 'full-scene', () => {
			const g3 = need(o.row?.full?.g3?.stage, 'full Stage G3 readback was not collected');
			return g3.g4 ?? null;
		}, true);
	},
};

/** The per-pixel gates of a view that holds only matte receivers. */
function matteViewGates(gate, view) {
	const matte = () => need(view(), 'matte view phase did not run');
	const g3 = () => need(matte().g3, 'matte Stage G3 readback was not collected');
	gate('stage.published', () => {
		const outcome = matte().outcome;
		return [
			outcome.settled === true && outcome.state?.lastStatus === 'published',
			`matte-view G4 job settles published (settled=${outcome.settled}, status=${outcome.state?.lastStatus}, reason=${outcome.state?.lastReason})`,
		];
	});
	gate('stage.cell-size', () => {
		const caustic = need(matte().snapshot?.caustic, 'matte Stage caustic state absent');
		const report = need(caustic.lastReport, 'matte Stage caustic report absent');
		// A coarser base is resolved only if refinement ran and got every cell it asked for.
		const refined =
			(report.labels ?? []).includes('ws6-adaptive-replayed') &&
			!need(caustic.ws6Progress?.reason, 'matte progress reasons absent').includes('partition-cell-limit');
		return [
			report.cellSizeM === 0.125 || refined,
			`matte-view G4 cells are 0.125 m, or refined from ${report.cellSizeM} m without reaching the cell limit (refined=${refined})`,
		];
	});
	gate('stage.g3.final-current-finite', () => [
		g3().final === true && g3().epochCurrent === true && g3().finite === true,
		`matte Stage G3 pass is final, current and finite (final=${g3().final}, epochCurrent=${g3().epochCurrent}, finite=${g3().finite})`,
	]);
	gate('stage.g3.zero-unresolved', () => [
		g3().unresolved === 0,
		`matte Stage G3 pass leaves zero unresolved pixels (${g3().unresolved})`,
	]);
	g4ProductGates(gate, 'stage.g4', 'matte-view', () => g3().g4 ?? null, true);
}

/**
 * WS6 · standalone qualification of the adaptive retained-Q field on the
 * production WebGPU path. In the matte court every diffuse surface is Lambert,
 * so every path from the view stays with the Q field and needs nothing from
 * WS8. It does not stand in for the transferred exhibition witnesses: it says
 * nothing about light on, or arriving by way of, glossy receivers.
 */
const matteReceiverQualification = {
	id: 'ws6.matte-receiver-qualification',
	owner: 'WS6',
	lane: 'ws6',
	context: 'independent',
	phases: ['matte-court'],
	evaluate(o, gate) {
		const court = () => o.row?.matteCourt;
		const g3 = () => need(court()?.g3, 'matte Stage G3 readback was not collected');
		matteViewGates(gate, court);
		gate('stage.g4.explicitU-zero', () => {
			const channel = need(g3().g4?.channels?.explicitU, 'matte-view explicit-U channel absent');
			return [
				channel.nonzero === 0,
				`matte-view light comes only from the retained-Q field (explicitU non-zero pixels ${channel.nonzero})`,
			];
		});
	},
};

/**
 * The same gates on the exhibition's own matte Artwork. Its light also arrives
 * from glossy walls and floors, whose caustic reflection only the explicit-U
 * store holds, so without WS8 the walk truthfully refuses these pixels. WS8 owns
 * it as a merge-blocking obligation with the full-scene witnesses.
 */
const exhibitionArtworkQualification = {
	id: 'ws6.exhibition-artwork-qualification',
	owner: 'WS8',
	lane: 'integrated',
	context: 'independent',
	capabilities: ['ws6-correct', 'ws8-explicit-u'],
	phases: ['matte-receiver'],
	evaluate(o, gate) {
		matteViewGates(gate, () => o.row?.matteReceiver);
	},
};

// ---------------------------------------------------------------- WS0 / integrated

/** WS0 · backend and device identity, bindings and matched cameras. */
const identity = {
	id: 'ws0.identity',
	owner: 'WS0',
	lane: 'ws1',
	context: 'independent',
	phases: ['collect-full'],
	evaluate(o, gate) {
		for (const surface of SURFACES) {
			const read = () => need(o.row?.identity?.[surface], `${surface} identity was not collected`);
			gate(`${surface}.backend`, () => [read().backend === 'webgpu', `${surface} reported backend ${read().backend} is webgpu`]);
			gate(`${surface}.observed-backend`, () => [
				read().observedBackend === 'webgpu' && read().backendMatches === true,
				`${surface} observed backend ${read().observedBackend} matches reported (${read().backendMatches})`,
			]);
			gate(`${surface}.renderer-backend-flag`, () => [
				read().rendererBackendFlag === true,
				`${surface} renderer backend flag ${read().rendererBackendFlag} is a WebGPU backend`,
			]);
			gate(`${surface}.backend-class`, () => [
				/webgpu/i.test(String(read().backendClass)),
				`${surface} backend class ${read().backendClass} is WebGPU`,
			]);
			gate(`${surface}.host-ready`, () => [read().hostPhase === 'ready', `${surface} CanvasHost phase is ready (${read().hostPhase})`]);
			gate(`${surface}.drawing-buffer`, () => [
				read().canvas?.width === 960 && read().canvas?.height === 600,
				`${surface} drawing buffer is 960x600 (${read().canvas?.width}x${read().canvas?.height})`,
			]);
			gate(`${surface}.navigator-gpu`, () => [read().navigatorGpu === true, `${surface} navigator.gpu is available`]);
			gate(`${surface}.adapter`, () => [Boolean(read().webgpuAdapter), `${surface} reports a WebGPU adapter`]);
		}
		gate('navigator-gpu-before-boot', () => [
			need(o.row?.requestedGpuPresent, 'boot did not record navigator.gpu') === true,
			'navigator.gpu was available before boot',
		]);
		const info = () => need(o.row?.full?.info, 'exhibition info was not collected');
		gate('exhibition.rooms', () => [info().geometry?.rooms === 3, `exhibition has 3 rooms (${info().geometry?.rooms})`]);
		gate('exhibition.glass-orb', () => [
			Boolean(info().entityIds?.includes('exhibit-glass-orb')),
			'full scene includes the optical glass orb',
		]);
		gate('exhibition.mirror-sphere', () => [
			Boolean(info().entityIds?.includes('exhibit-mirror-sphere')),
			'full scene includes the polished mirror sphere',
		]);
		for (const surface of SURFACES) {
			const probe = () => need(o.row?.cameraProjection?.[surface], `${surface} projection probe was not recorded`);
			gate(`${surface}.projection.rejects-behind`, () => [
				probe().behind?.inFront === false && probe().behind?.inside === false,
				`${surface} projection rejects a point behind the camera (inFront ${probe().behind?.inFront}, inside ${probe().behind?.inside})`,
			]);
			gate(`${surface}.projection.accepts-front`, () => [
				probe().front?.inFront === true && probe().front?.inside === true,
				`${surface} projection accepts a point in front of the camera (inFront ${probe().front?.inFront}, inside ${probe().front?.inside})`,
			]);
		}
		const views = () => need(o.row?.full?.views, 'camera views were not collected');
		const close = (a, b, tolerance = 0.02) =>
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === 3 &&
			b.length === 3 &&
			Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tolerance;
		gate('camera.stage-matches-evaluation', () => [
			close(views().stage?.position, info().pose?.eye),
			'Stage camera matches the ViewportEvaluation eye',
		]);
		gate('camera.preview-position', () => [
			close(views().preview?.position, views().stage?.position, 0.005),
			'Preview camera matches the Stage camera position',
		]);
		gate('camera.preview-direction', () => {
			const v = views();
			const dot =
				v.preview?.direction && v.stage?.direction
					? v.preview.direction.reduce((sum, value, index) => sum + value * v.stage.direction[index], 0)
					: 0;
			return [dot > 0.9999, `Preview camera direction matches Stage (dot ${dot.toFixed(5)})`];
		});
		gate('camera.preview-fov', () => [
			views().preview?.fov === views().stage?.fov,
			`Preview fov ${views().preview?.fov} matches Stage fov ${views().stage?.fov}`,
		]);
		gate('camera.preview-projection', () => {
			const a = views().stage?.projection;
			const b = views().preview?.projection;
			let diff = null;
			if (Array.isArray(a) && Array.isArray(b) && a.length === 16 && b.length === 16) {
				diff = 0;
				for (let i = 0; i < 16; i += 1) diff = Math.max(diff, Math.abs(a[i] - b[i]));
			}
			return [
				typeof diff === 'number' && diff <= 1e-6,
				`Preview projection matches the Stage evaluated projection (max abs diff ${diff})`,
			];
		});
		gate('renderer-generation', () => {
			const hosts = need(o.row?.full?.hosts, 'host records were not collected');
			const s = hosts.stage?.generation;
			const p = hosts.preview?.generation;
			return [
				Number.isInteger(s) &&
					s >= 0 &&
					hosts.stage?.host?.generation === s &&
					Number.isInteger(p) &&
					p >= 0 &&
					hosts.preview?.host?.generation === p,
				`both surfaces report a consistent renderer generation (Stage ${s}, Preview ${p})`,
			];
		});
	},
};

/** WS0 · mounted draw-path epoch fault injection (negative control). */
const epochFault = {
	id: 'ws0.epoch-fault',
	owner: 'WS0',
	lane: 'integrated',
	context: 'canonical',
	phases: ['mounted-epoch-fault'],
	evaluate(o, gate) {
		for (const surface of SURFACES) {
			const fault = () => need(o.row?.mountedEpochFault?.[surface], `${surface} fault injection was not recorded`);
			gate(`${surface}.armed`, () => [
				fault().armed?.armed === true,
				`${surface} mounted epoch fault injection armed on the visible overlay`,
			]);
			gate(`${surface}.caught-once`, () => [
				fault().wrongEpochDelta === 1,
				`${surface} draw-path probe caught the injected stale epoch on exactly one affected draw (${fault().wrongEpochDelta})`,
			]);
			gate(`${surface}.one-draw`, () => [
				fault().presentedFramesDelta === 1,
				`${surface} mounted fault injection reached exactly one real overlay draw (${fault().presentedFramesDelta})`,
			]);
			gate(`${surface}.stale-recorded`, () => [
				fault().staleEpochRecorded === true,
				`${surface} draw-path probe recorded the injected stale epoch against the current epoch`,
			]);
			gate(`${surface}.hidden`, () => [
				fault().overlayHiddenAfter === true,
				`${surface} stale injected overlay was suppressed and hidden fail-closed`,
			]);
		}
	},
};

/** WS0/WS4 · full-scene G4 ON/OFF toggle mechanics and Preview isolation. */
const fullToggle = {
	id: 'ws0.full-g4-toggle',
	owner: 'WS0',
	lane: 'integrated',
	context: 'canonical',
	phases: ['caustic-toggle-full'],
	evaluate(o, gate) {
		const toggle = () => need(o.row?.fullCausticToggle, 'full-scene toggle did not run');
		const off = () => need(toggle().off, 'G4 OFF toggle was not recorded');
		const on = () => need(toggle().on, 'G4 ON toggle was not recorded');
		const matched = () => need(o.row?.g4Matched, 'matched captures were not collected');
		gate('matched.off-disabled', () => [
			matched().off?.snapshots?.stage?.causticQualificationEnabled === false,
			`matched G4 OFF capture records qualification disabled (${matched().off?.snapshots?.stage?.causticQualificationEnabled})`,
		]);
		gate('matched.on-enabled', () => [
			matched().on?.snapshots?.stage?.causticQualificationEnabled === true,
			`matched G4 ON capture records qualification enabled (${matched().on?.snapshots?.stage?.causticQualificationEnabled})`,
		]);
		gate('matched.off-no-channels', () => [
			need(matched().off?.g3?.stage, 'matched OFF Stage G3 absent').g4 === null ||
				matched().off.g3.stage.g4 === undefined,
			'matched G4 OFF Stage pass carries no G4 channels',
		]);
		gate('matched.on-channels', () => [
			Boolean(need(matched().on?.g3?.stage, 'matched ON Stage G3 absent').g4),
			'matched G4 ON Stage pass carries G4 channels',
		]);
		gate('toggle.off-set', () => [off().set?.causticQualificationEnabled === false, 'G4 gate turns OFF on the full scene']);
		gate('toggle.on-set', () => [on().set?.causticQualificationEnabled === true, 'G4 gate turns ON again on the full scene']);
		gate('toggle.off-preview-isolated', () => [
			off().previewIsolation?.unchanged === true,
			'G4 OFF on Stage leaves Preview pass state unchanged (requested/published/lastPass/caustic)',
		]);
		gate('toggle.on-preview-isolated', () => [
			on().previewIsolation?.unchanged === true,
			'G4 ON on Stage leaves Preview pass state unchanged (requested/published/lastPass/caustic)',
		]);
		gate('toggle.off-schedules', () => [
			off().changed === true && off().settled === true,
			'G4 OFF on the full scene schedules and settles a new Stage pass',
		]);
		gate('toggle.on-schedules', () => [
			on().changed === true && on().settled === true,
			'G4 ON on the full scene schedules and settles a new Stage pass',
		]);
		gate('toggle.off-no-labels', () => [
			off().final?.lastPass?.g4Labels === null,
			'G4 OFF full-scene pass has no G4 channels/labels',
		]);
		gate('toggle.on-labels', () => [
			Array.isArray(on().final?.lastPass?.g4Labels),
			'G4 ON full-scene pass carries G4 labels',
		]);
		gate('toggle.reenabled-published', () => {
			const r = need(toggle().onOutcome, 're-enabled G4 terminal wait did not run');
			return [
				r.settled === true && r.state?.lastStatus === 'published' && r.state?.running === false,
				`re-enabled full-scene G4 job settles published (settled=${r.settled}, status=${r.state?.lastStatus}, running=${r.state?.running}, reason=${r.state?.lastReason})`,
			];
		});
		gate('toggle.reenabled-labels', () => {
			const r = need(toggle().onOutcome, 're-enabled G4 terminal wait did not run');
			const labels = r.state?.labels ?? [];
			return [
				labels.includes('dielectric-caster-active') &&
					labels.includes('ws6-launch-guide') &&
					!labels.some((label) => REFUSED_LABEL.test(label)),
				`re-enabled full-scene G4 report keeps its dielectric casters and the guides of every source (${labels.join(', ')})`,
			];
		});
	},
};

/** Weight error, and share of unexplained light, allowed in the matched comparison. */
const MATCHED_TOLERANCE = 0.01;
/**
 * Weight error of one channel in the denoised picture. The denoiser moves light between pixels, so
 * the fit is looser than as traced; a channel that it removes, doubles or washes out is far beyond.
 */
const DENOISED_WEIGHT_TOLERANCE = 0.05;

/**
 * Matched G4 ON qualified product, composed once over the same ordinary light as G4 OFF. Owned
 * by WS8 as a merge-blocking obligation on the same terms as the full-scene witness.
 *
 * Mean picture luminance, on against off, cannot decide this: off shows raster light that the
 * traced pass blocks. `matched-composition.ts` compares ordinary light with ordinary light and
 * then accounts for the displayed picture channel by channel.
 */
const matchedOnQualification = {
	id: 'ws6.matched-g4-on-qualification',
	owner: 'WS8',
	lane: 'integrated',
	context: 'canonical',
	capabilities: ['ws6-correct', 'ws8-explicit-u'],
	phases: ['caustic-toggle-full'],
	evaluate(o, gate) {
		const matched = () => need(o.row?.g4Matched, 'matched captures were not collected');
		const composed = () => {
			const c = need(matched().composition, 'matched pictures were not compared');
			need(c.ordinary && c.composition, c.reason ?? 'matched pictures were not compared');
			return c;
		};
		const near = (value, target) => Math.abs(value - target) <= MATCHED_TOLERANCE;
		g4ProductGates(gate, 'matched-on.g4', 'matched G4 ON Stage', () => matched().on?.g3?.stage?.g4 ?? null, true);
		gate('matched-on.same-view', () => {
			const { off, on } = matched();
			const a = need(off?.linear?.stage?.camera, 'matched OFF camera absent');
			const b = need(on?.linear?.stage?.camera, 'matched ON camera absent');
			const passes = [off?.g3?.stage, on?.g3?.stage];
			const same =
				JSON.stringify(a) === JSON.stringify(b) &&
				off.info?.sourceContentId === on.info?.sourceContentId &&
				passes.every((pass) => pass?.available && pass.final && pass.epochCurrent) &&
				passes[0].epoch === passes[1].epoch &&
				passes[0].spp === passes[1].spp &&
				passes[0].g4 === null &&
				passes[1].g4 !== null;
			return [same, 'G4 OFF and ON are final passes of one scene, camera and epoch, and only ON carries G4'];
		});
		gate('matched-on.ordinary-equivalent', () => {
			const { pixels, offMean, onMean, relativeL1 } = composed().ordinary;
			return [
				pixels > 0 && relativeL1 <= MATCHED_TOLERANCE,
				`ordinary light with G4 ON equals the G4 OFF pass on the ${pixels} pixels both own (${offMean} -> ${onMean}, L1 ${relativeL1})`,
			];
		});
		gate('matched-on.linear-adds-radiance', () => {
			const { weights, relativeL1, meanOrdinary, meanAttributable, meanDisplayed } = composed().composition;
			const { asTraced, samePass } = matched().composition;
			return [
				// The display denoiser moves light between pixels, so channels are fitted without it.
				typeof asTraced === 'string' &&
					samePass?.relativeL1 <= MATCHED_TOLERANCE &&
					weights !== null &&
					near(weights.ordinary, 1) &&
					near(weights.retainedQ, 1) &&
					near(weights.explicitU, 1) &&
					relativeL1 <= MATCHED_TOLERANCE &&
					meanAttributable > 0,
				`the picture shown as traced (${asTraced}; pass differs by ${samePass?.relativeL1} from the denoised one's) holds ordinary, retained Q and explicit U light once each (weights ${JSON.stringify(weights)}, L1 ${relativeL1}; ordinary ${meanOrdinary} + G4 ${meanAttributable} = ${meanDisplayed})`,
			];
		});
		gate('matched-on.denoised-keeps-light', () => {
			const { cleaned, denoised } = need(matched().composition, 'matched pictures were not compared');
			const { weights, relativeL1, meanOrdinary, meanAttributable, meanDisplayed } = need(
				denoised,
				'the denoised picture was not compared',
			);
			const total = meanDisplayed / (meanOrdinary + meanAttributable);
			return [
				cleaned === true &&
					near(total, 1) &&
					relativeL1 <= MATCHED_TOLERANCE &&
					weights !== null &&
					['ordinary', 'retainedQ', 'explicitU'].every(
						(channel) => Math.abs(weights[channel] - 1) <= DENOISED_WEIGHT_TOLERANCE,
					),
				`the denoised picture shows the light of its pass, each channel within ${DENOISED_WEIGHT_TOLERANCE} (cleaned=${cleaned}, total ${total}, L1 ${relativeL1}, weights ${JSON.stringify(weights)})`,
			];
		});
		gate('matched-on.linear-finite-non-zero', () => {
			const lin = need(matched().on?.linear?.stage, 'matched ON linear capture absent');
			return [
				lin.finite === true && lin.nonZeroPixels > 0,
				`matched G4 ON Stage linear capture is finite and non-zero (${lin.nonZeroPixels})`,
			];
		});
	},
};

const JOURNEY_GATES = (gate, name, journey) => {
	const j = () => need(journey(), `${name} journey did not run`);
	gate(`${name}.settled`, () => [j().settled === true, `${name} journey settled on both surfaces (${j().timedOut ? 'timed out' : 'ok'})`]);
	gate(`${name}.stage-epoch-changed`, () => [j().epochChanged?.stage === true, `${name} journey changed the Stage epoch`]);
	gate(`${name}.preview-epoch-changed`, () => [j().epochChanged?.preview === true, `${name} journey changed the Preview epoch`]);
	gate(`${name}.stage-hidden`, () => [j().hideSeen?.stage === true, `${name} journey hid the stale Stage overlay during the change`]);
	gate(`${name}.preview-hidden`, () => [j().hideSeen?.preview === true, `${name} journey hid the stale Preview overlay during the change`]);
	gate(`${name}.zero-wrong-epoch`, () => [j().wrongEpochPresentationDelta === 0, `${name} journey made zero wrong-epoch presentations`]);
	gate(`${name}.no-stale-overlay`, () => [j().staleOverlayShownSamples === 0, `${name} journey never showed a stale overlay`]);
	gate(`${name}.stage-recovered`, () => [
		j().after?.stage?.g3?.shown === true && j().after?.stage?.g3?.shownEpoch === j().after?.stage?.epochKey,
		`${name} journey recovered Stage overlay on the new epoch`,
	]);
	gate(`${name}.preview-recovered`, () => [
		j().after?.preview?.g3?.shown === true && j().after?.preview?.g3?.shownEpoch === j().after?.preview?.epochKey,
		`${name} journey recovered Preview overlay on the new epoch`,
	]);
};

/** WS4a · accepted-source epoch journeys and the noDielectric matched control. */
const epochJourneys = {
	id: 'ws4.epoch-journeys',
	owner: 'WS4',
	lane: 'integrated',
	context: 'canonical',
	phases: ['collect-full', 'journey-noDielectric', 'journey-skyEdit'],
	evaluate(o, gate) {
		const row = o.row;
		JOURNEY_GATES(gate, 'noDielectric', () => row?.noDielectricJourney);
		JOURNEY_GATES(gate, 'skyEdit', () => row?.skyEditJourney);
		const control = () => need(row?.noDielectric, 'noDielectric capture was not collected');
		gate('noDielectric.epoch-key-changed', () => [
			need(row?.noDielectricJourney?.after?.stage, 'noDielectric journey did not run').epochKey !==
				need(row?.full?.snapshots?.stage, 'full Stage snapshot absent').epochKey,
			'noDielectric replacement changed the Stage epoch key',
		]);
		gate('noDielectric.g3-current', () => [
			control().g3?.stage?.available === true && control().g3?.stage?.epochCurrent === true,
			'noDielectric G3 readback is current after the epoch change',
		]);
		gate('noDielectric.removes-glass-orb', () => [
			!control().info?.entityIds?.includes('exhibit-glass-orb'),
			'noDielectric control removes the optical glass orb',
		]);
		gate('noDielectric.keeps-mirror', () => [
			Boolean(control().info?.entityIds?.includes('exhibit-mirror-sphere')),
			'noDielectric control keeps the polished mirror sphere',
		]);
		gate('noDielectric.source-identity', () => [
			control().info?.sourceContentId !== need(row?.full?.info, 'full info absent').sourceContentId,
			'noDielectric source content identity differs from full',
		]);
		// The original runner gated the noDielectric G4 product only when the
		// capture carried one: a dependency-keyed update still running at
		// capture is the documented exemption; a withheld product is not.
		const g4 = () => {
			const product = control().g3?.stage?.g4;
			if (product) return product;
			const caustic = control().snapshots?.stage?.caustic;
			if (caustic?.running === true) {
				notApplicable('noDielectric was captured while its dependency-keyed G4 update was running');
			}
			return need(null, `noDielectric G4 product absent (status=${caustic?.lastStatus}, reason=${caustic?.lastReason})`);
		};
		gate('noDielectric.g4.labels', () => [
			g4().qualified === true || g4().labels?.length > 0,
			'noDielectric G4 pass carries qualification labels',
		]);
		gate('noDielectric.g4.additive', () => [
			g4().recomputedMaxAdditiveError <= g4().additiveTolerance,
			`noDielectric G4 additive decomposition holds (${g4().recomputedMaxAdditiveError} <= ${g4().additiveTolerance})`,
		]);
		gate('noDielectric.g4.combined-non-zero', () => [
			g4().channels?.combined?.nonzero > 0,
			'noDielectric G4 combined channel is non-zero',
		]);
		// noDielectric toggle: the original runner documents that when the
		// noDielectric capture carries no G4 product (its update was running),
		// the full-scene toggle gates cover ON/OFF.
		const toggle = () => {
			if (row?.noDielectricG4 === false && control().snapshots?.stage?.caustic?.running === true) {
				notApplicable(
					'noDielectric was captured while its dependency-keyed G4 update was running; the full-scene G4 toggle covers ON/OFF',
				);
			}
			return need(row?.noDielectricCausticToggle, 'noDielectric toggle was not run (no noDielectric G4 product)');
		};
		gate('noDielectric.toggle.off-schedules', () => [
			toggle().off?.changed === true && toggle().off?.settled === true,
			'G4 OFF on noDielectric schedules and settles a new Stage pass',
		]);
		gate('noDielectric.toggle.off-no-labels', () => [
			toggle().off?.final?.lastPass?.g4Labels === null,
			'G4 OFF pass has no G4 channels/labels',
		]);
		gate('noDielectric.toggle.on-schedules', () => [
			toggle().on?.changed === true && toggle().on?.settled === true,
			'G4 ON on noDielectric schedules and settles a new Stage pass',
		]);
		gate('noDielectric.toggle.on-labels', () => [
			Array.isArray(toggle().on?.final?.lastPass?.g4Labels),
			'G4 ON pass carries G4 labels',
		]);
		gate('noDielectric.toggle.preview-isolated', () => [
			toggle().off?.previewIsolation?.unchanged === true && toggle().on?.previewIsolation?.unchanged === true,
			'nonDielectric G4 toggles on Stage leave Preview pass state unchanged',
		]);
	},
};

/** WS5 · coordinator, capacity and caustic telemetry over the baseline and burst windows. */
const telemetry = {
	id: 'ws5.telemetry',
	owner: 'WS5',
	lane: 'integrated',
	context: 'canonical',
	phases: ['baseline-telemetry', 'interaction-burst'],
	evaluate(o, gate) {
		const base = () => need(o.row?.baselineTelemetry, 'baseline telemetry was not read');
		const stage = () => need(base().stage, 'Stage baseline telemetry absent');
		const preview = () => need(base().preview, 'Preview baseline telemetry absent');
		const burst = () => need(o.row?.telemetry?.stage, 'burst telemetry was not read');
		gate('stage.coordinator-events', () => [(stage().coordinator?.count ?? 0) > 0, 'Stage coordinator telemetry has events']);
		gate('stage.capacity-events', () => [(stage().capacity?.count ?? 0) > 0, 'Stage capacity telemetry has events']);
		gate('stage.caustic-events', () => [(stage().caustic?.count ?? 0) > 0, 'Stage caustic telemetry has events']);
		gate('preview.coordinator-events', () => [(preview().coordinator?.count ?? 0) > 0, 'Preview coordinator telemetry has events']);
		gate('burst.coordinator-events', () => [(burst().coordinator?.count ?? 0) > 0, 'Stage burst telemetry has events']);
		gate('stage.coordinator-started-completed', () => [
			(stage().coordinator?.kinds?.completed ?? 0) > 0 && (stage().coordinator?.kinds?.started ?? 0) > 0,
			'Stage coordinator telemetry records started and completed events',
		]);
		gate('stage.capacity-ledger', () => [
			['reserve', 'commit', 'release'].some((kind) => (stage().capacity?.kinds?.[kind] ?? 0) > 0),
			'Stage capacity telemetry records residency ledger events',
		]);
		gate('stage.caustic-start-and-outcome', () => {
			const kinds = stage().caustic?.kinds ?? {};
			return [
				(kinds.start ?? 0) > 0 && ((kinds.withheld ?? 0) > 0 || (kinds.published ?? 0) > 0 || (kinds.absent ?? 0) > 0),
				'Stage caustic telemetry records start and an outcome',
			];
		});
		gate('stage.no-dropped-events', () => {
			const dropped = (t) =>
				(t.dropped?.capacity ?? 0) === 0 && (t.dropped?.coordinator ?? 0) === 0 && (t.dropped?.caustic ?? 0) === 0;
			return [dropped(stage()) && dropped(burst()), 'Stage telemetry recorded without dropping events'];
		});
		gate('stage.coordinator-attribution', () => [
			stage().coordinator?.first?.every((event) => event.producer && event.purpose && event.workKind && event.epoch) ?? false,
			'Stage coordinator events carry producer/purpose/workKind/epoch attribution',
		]);
	},
};

/** WS5/WS4 · interaction bursts, recovery and camera-rest G4 reuse. */
const interaction = {
	id: 'ws5.interaction-burst',
	owner: 'WS5',
	lane: 'integrated',
	context: 'canonical',
	phases: ['interaction-burst'],
	evaluate(o, gate) {
		const i = () => need(o.row?.interaction, 'interaction burst did not run');
		const off = () => need(i().telemetryOff, 'telemetry-off burst absent');
		const on = () => need(i().telemetryOn, 'telemetry-on burst absent');
		const final = () => need(o.row?.finalState, 'final state was not read');
		gate('bursts.all-frames', () => [
			off().frames === o.burstFrames && on().frames === o.burstFrames,
			'both interaction bursts ran all frames',
		]);
		gate('burst-off.presented', () => [
			off().presented?.stage > 0 && off().presented?.preview > 0,
			'telemetry-off burst presented frames on both surfaces',
		]);
		gate('burst-on.presented', () => [
			on().presented?.stage > 0 && on().presented?.preview > 0,
			'telemetry-on burst presented frames on both surfaces',
		]);
		gate('settled-after-burst', () => [
			i().settle?.settled === true && final().stage?.lastPass?.at >= on().endedAt,
			'a new final G3 pass settled after the burst',
		]);
		gate('stage.overlay-shown', () => [final().stage?.g3?.shown === true, 'Stage overlay is shown after the interaction settle']);
		gate('stage.zero-wrong-epoch', () => [
			final().stage?.g3?.wrongEpochPresentations === 0,
			'Stage made zero wrong-epoch presentations after interaction',
		]);
		gate('preview.zero-wrong-epoch', () => [
			final().preview?.g3?.wrongEpochPresentations === 0,
			'Preview made zero wrong-epoch presentations after interaction',
		]);
		gate('stage.hidden-at-burst-end', () => [
			i().hiddenAtBurstEnd?.shown === false,
			'Stage overlay is hidden at the end of the interaction burst',
		]);
		gate('camera-rest.no-g4-start', () => [
			i().causticLifecycle?.startsDelta === 0,
			`camera rest/interaction burst started no new G4 caustic updates (delta ${i().causticLifecycle?.startsDelta})`,
		]);
	},
};

/** WS4a · lifecycle observations and dependency-keyed G4 update counts. */
const lifecycle = {
	id: 'ws4.lifecycle',
	owner: 'WS4',
	lane: 'integrated',
	context: 'canonical',
	phases: ['collect-full', 'journey-noDielectric', 'journey-skyEdit', 'journey-skyGain', 'journey-weatherFog', 'interaction-burst'],
	evaluate(o, gate) {
		const obs = o.row?.lifecycleObservations;
		for (const name of ['initial', 'noDielectric', 'skyEdit', 'interactionSettled']) {
			for (const surface of SURFACES) {
				const g3 = () => need(obs?.[name], `lifecycle ${name} was not observed`).g3?.[surface];
				const available = () => {
					const read = g3();
					if (read?.available !== true) need(null, `lifecycle ${name} ${surface} G3 readback unavailable`);
					return read;
				};
				gate(`${name}.${surface}.available`, () => [
					g3()?.available === true,
					`WS4a lifecycle ${name} ${surface} G3 readback is available`,
				]);
				gate(`${name}.${surface}.records-coverage`, () => [
					Number.isFinite(available().owned) && Number.isFinite(available().unresolved) && Number.isFinite(available().withheldRatio),
					`WS4a lifecycle ${name} ${surface} records owned/unresolved/withheldRatio`,
				]);
				gate(`${name}.${surface}.epoch-current`, () => [
					available().epochCurrent === true,
					`WS4a lifecycle ${name} ${surface} G3 observation is in the current epoch`,
				]);
				gate(`${name}.${surface}.labels`, () => [
					Array.isArray(available().labels),
					`WS4a lifecycle ${name} ${surface} carries explicit coverage labels`,
				]);
			}
			gate(`${name}.stage-caustic`, () => {
				const sample = need(obs?.[name], `lifecycle ${name} was not observed`);
				return [
					sample.caustic?.stage !== null && sample.caustic?.stage !== undefined,
					`WS4a lifecycle ${name} records Stage caustic controller state`,
				];
			});
		}
		gate('interaction-hidden.recorded', () => {
			const sample = need(obs?.interactionHidden, 'lifecycle interactionHidden was not observed');
			return [
				sample.g3?.stage !== null && sample.g3?.stage !== undefined,
				'WS4a interaction-hidden G3 observation is recorded',
			];
		});
		const settled = () => need(obs?.interactionSettled, 'lifecycle interactionSettled was not observed').g3?.stage;
		gate('post-burst.final-current', () => [
			settled()?.final === true && settled()?.epochCurrent === true,
			'WS4a post-burst G3 observation is final and current',
		]);
		gate('post-burst.owned', () => [
			(settled()?.owned ?? 0) > 0,
			`WS4a post-burst G3 owned pixels are reported (${settled()?.owned})`,
		]);
		gate('post-burst.withheld-ratio', () => [
			typeof settled()?.withheldRatio === 'number',
			`WS4a post-burst G3 withheld ratio is reported (${settled()?.withheldRatio})`,
		]);
		const starts = (name) => obs?.[name]?.caustic?.stage?.starts ?? null;
		const chain = [
			['noDielectric', 'initial', 'accepted noDielectric source change'],
			['skyEdit', 'noDielectric', 'accepted sky edit'],
			['skyGain', 'skyEdit', 'accepted sky-gain edit'],
			['weatherFog', 'skyGain', 'accepted weather/fog edit'],
		];
		for (const [name, before, text] of chain) {
			gate(`${name}.one-g4-update`, () => {
				need(obs?.[before], `lifecycle ${before} was not observed`);
				need(obs?.[name], `lifecycle ${name} was not observed`);
				return [
					starts(before) !== null && starts(name) === starts(before) + 1,
					`${text} starts one dependency-keyed G4 update (${starts(before)} -> ${starts(name)})`,
				];
			});
		}
		for (const [name, key] of [
			['noDielectric', 'noDielectricJourney'],
			['skyEdit', 'skyEditJourney'],
			['skyGain', 'skyGainJourney'],
			['weatherFog', 'weatherFogJourney'],
		]) {
			gate(`${name}.g4-update-started`, () => {
				const outcome = need(o.row?.[key], `${name} journey did not run`).causticOutcome;
				return [
					outcome?.started === true && outcome?.timedOut === false,
					`${name} accepted source change starts its dependency-keyed G4 update (started=${outcome?.started})`,
				];
			});
		}
	},
};

// ---------------------------------------------------------------- WS8

/** What `journey-ws8-u-gain` sets the sky to. */
const WS8_SKY_GAIN = 1.5;
const ws8Observation = (o, key) => o.row?.[key] ?? null;
const ws8Report = (obs) =>
	need(
		need(obs?.caustic?.stage, 'WS8 caustic state was not recorded').lastReport,
		'WS8 caustic report is absent',
	);
const ws8Binding = (obs) =>
	need(obs?.binding?.stage, 'WS8 Stage publication binding was not recorded');
const ws8G4 = (obs) =>
	need(
		need(obs?.g3?.stage, 'WS8 Stage G3 readback was not recorded').g4,
		'WS8 Stage G4 product is absent',
	);
const ws8ChannelSum = (channels, name) => {
	const sum = channels?.[name]?.sum;
	return typeof sum === 'number' && Number.isFinite(sum) ? sum : Number.NaN;
};
/** Caustic light a scene's receivers return, whichever channel their finish belongs to. */
const ws8ReceiverLight = (channels) =>
	ws8ChannelSum(channels, 'retainedQ') + ws8ChannelSum(channels, 'explicitU');

/** WS8 · spectral-first canonical contract, with qualified light behind dispersive glass. */
const ws8SpectralFirstPublication = {
	id: 'ws8.spectral-first-publication',
	owner: 'WS8',
	lane: 'ws8',
	context: 'independent',
	phases: ['caustic-terminal-stage', 'post-g4-settle', 'collect-full'],
	capabilities: ['ws8-spectral'],
	evaluate(o, gate) {
		const outcome = o.row?.initialCausticOutcome;
		const postG4 = o.row?.initialPostG4Settle;
		const stageCaustic = () =>
			need(o.row?.full?.snapshots?.stage?.caustic, 'full Stage caustic state was not collected');
		const report = () =>
			need(stageCaustic().lastReport, 'full Stage caustic report is absent');
		const generation = () =>
			need(stageCaustic().lastGeneration, 'full Stage caustic generation summary is absent');
		const labels = () => (Array.isArray(report().labels) ? report().labels : []);
		const binding = () =>
			need(o.row?.full?.snapshots?.stage?.g3?.caustic, 'full Stage publication binding was not collected');
		const g4 = () =>
			need(need(o.row?.full?.g3?.stage, 'full Stage G3 readback was not collected').g4, 'full Stage G4 product is absent');
		gate('ws8.spectral.g4.terminal', () => {
			const r = need(outcome, 'Stage terminal wait did not run');
			const s = need(outcome?.state, 'Stage caustic state was not recorded');
			return [
				r.settled === true && r.timedOut === false && s.lastStatus === 'published' && s.running === false,
				`full-scene G4 reaches a published terminal outcome (settled=${r.settled}, status=${s.lastStatus}, reason=${s.lastReason})`,
			];
		});
		gate('ws8.spectral.g3.current-after-g4', () => {
			const settled = need(postG4, 'post-G4 settle did not run');
			return [
				settled.settled === true && settled.timedOut === false,
				`Stage shows a current final G3 pass after G4 (settled=${settled.settled}, elapsed=${settled.elapsedMs} ms)`,
			];
		});
		gate('ws8.spectral.preview.published', () => {
			const preview = need(o.row?.full?.snapshots?.preview?.caustic, 'Preview caustic state was not collected');
			const g3 = need(o.row?.full?.g3?.preview, 'Preview G3 readback was not collected');
			const { qualified, ownedPixels, qualifiedPixels, publicationVersion } = g3.g4 ?? {};
			const shown = o.row.full.snapshots.preview.g3;
			return [
				preview.lastStatus === 'published' &&
					preview.running === false &&
					preview.transmissionFallback === null &&
					g3.final === true &&
					g3.epochCurrent === true &&
					qualified === true &&
					ownedPixels > 0 &&
					qualifiedPixels === ownedPixels &&
					Boolean(publicationVersion) &&
					publicationVersion === shown?.caustic?.version &&
					shown.denoiser?.cleaned > 0 &&
					shown.denoiser.skipped === null,
				`visitor Preview shows its own published, qualified G4 light, denoised (status=${preview.lastStatus}, reason=${preview.lastReason}, final=${g3.final}, qualified=${qualifiedPixels}/${ownedPixels}, version ${publicationVersion} of ${shown?.caustic?.version}, denoiser ${JSON.stringify(shown?.denoiser)})`,
			];
		});
		gate('ws8.spectral.report.contract', () => {
			const spectral = report().spectral ?? null;
			return [
				spectral?.mode === 'spectral-first' &&
					spectral.basisId === 'g3-dual-rec709-v1' &&
					typeof spectral.basisKey === 'string' &&
					spectral.basisKey.length > 0 &&
					spectral.dimension === 3 &&
					spectral.measureTag === 'radiometric-extensive' &&
					typeof spectral.samplingKey === 'string' &&
					spectral.samplingKey.length > 0 &&
					spectral.responsePolicy === 'spectral-first-display-projection',
				`G4 report publishes the canonical spectral-first contract (${JSON.stringify(spectral)})`,
			];
		});
		gate('ws8.spectral.report.labels', () => [
			labels().includes('spectral-first') &&
				labels().includes('linear-spectral-first') &&
				labels().includes('display-projection-e2') &&
				!labels().includes('rgb-control') &&
				!labels().includes('linear-rgb-comparison-control'),
			`G4 report labels spectral-first linear publication without rgb-control (${labels().join(', ')})`,
		]);
		gate('ws8.spectral.generation', () => {
			const g = generation();
			return [
				g.spectralFirst === true && g.hasDispersiveReplay === false && g.replayDigest === null,
				`full-scene generation is spectral-first without an admitted replay (spectralFirst=${g.spectralFirst}, hasDispersiveReplay=${g.hasDispersiveReplay})`,
			];
		});
		gate('ws8.spectral.report.receivers-keep-spectrum', () => {
			const replay = report().dispersiveReplay ?? null;
			return [
				replay?.required === true &&
					replay.admitted === false &&
					replay.reason === null &&
					labels().includes('dispersive-eye-suffix-banded') &&
					!labels().includes('dispersive-eye-suffix-replay-required') &&
					replay.quadratureId === null &&
					replay.replayManifestKey === null &&
					replay.nodeCount === null &&
					replay.identityKey === null &&
					typeof replay.dielectricKey === 'string' &&
					replay.dielectricKey.length > 0 &&
					typeof replay.casterKey === 'string' &&
					replay.casterKey.length > 0,
				`receivers keep their spectrum for the dispersive production caster, so no replay is needed (${JSON.stringify(replay)})`,
			];
		});
		gate('ws8.spectral.report.no-invalid-replay', () => [
			!labels().includes('dispersive-replay-invalid') &&
				!labels().includes('dispersive-replay-without-dispersive-caster') &&
				!labels().some((label) => /^refus|invalid-root|unresolved/.test(label)),
			`G4 report carries no invalid replay or refused root label (${labels().join(', ')})`,
		]);
		gate('ws8.spectral.binding.valid', () => {
			const b = binding();
			return [
				b.state === 'valid' &&
					typeof b.version === 'string' &&
					b.version.length > 0 &&
					Array.isArray(b.labels) &&
					b.labels.includes('linear-spectral-first'),
				`Stage publication binding is valid and linear-spectral-first (state=${b.state}, version=${b.version}, labels=${(b.labels ?? []).join(', ')})`,
			];
		});
		gate('ws8.spectral.g4.dispersive-qualified', () => {
			const product = g4();
			const g4Labels = Array.isArray(product.labels) ? product.labels : [];
			return [
				product.dispersivePixels === 0 &&
					product.qualified === true &&
					product.diagnostic === false &&
					product.refusedPixels === 0 &&
					product.provisionalPixels === 0 &&
					product.ownedPixels > 0 &&
					product.qualifiedPixels === product.ownedPixels &&
					g4Labels.includes('dispersive-eye-suffix-banded') &&
					g4Labels.includes('single-dual-projection') &&
					!g4Labels.includes('dispersive-eye-suffix-replayed') &&
					!g4Labels.includes('refused-path'),
				`light behind dispersive glass is qualified G4 transport (dispersivePixels=${product.dispersivePixels}, qualified=${product.qualifiedPixels}/${product.ownedPixels}, refused=${product.refusedPixels})`,
			];
		});
		g4ProductGates(gate, 'ws8.spectral.g4', 'WS8 spectral-first', g4, true);
		gate('ws8.spectral.g4.labels', () => {
			const g4Labels = Array.isArray(g4().labels) ? g4().labels : [];
			return [
				g4Labels.includes('linear-spectral-first') &&
					g4Labels.includes('display-projection-e2') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-required') &&
					!g4Labels.includes('spectral-eye-suffix-rgb-boundary') &&
					!g4Labels.includes('dispersive-rgb-boundary-unqualified'),
				`G4 labels carry spectral-first display labels and no unqualified boundary (${g4Labels.join(', ')})`,
			];
		});
	},
};

/** WS8 · explicit-U publication through the accepted U receiver fixture. */
const ws8ExplicitUPublication = {
	id: 'ws8.explicit-u-publication',
	owner: 'WS8',
	lane: 'ws8',
	context: 'independent',
	phases: ['journey-ws8-u'],
	capabilities: ['ws8-spectral'],
	evaluate(o, gate) {
		const obs = ws8Observation(o, 'ws8U');
		const journey = () => need(o.row?.ws8UJourney, 'WS8 U journey did not run');
		const report = () => ws8Report(obs);
		const labels = () => (Array.isArray(report().labels) ? report().labels : []);
		const memory = () => report().memory ?? {};
		const generation = () =>
			need(need(obs.caustic?.stage, 'WS8 U caustic state was not recorded').lastGeneration, 'WS8 U generation summary is absent');
		const binding = () => ws8Binding(obs);
		const g4 = () => ws8G4(obs);
		gate('ws8.u.terminal', () => {
			const j = journey();
			const outcome = need(j.causticOutcome, 'WS8 U caustic outcome was not recorded');
			const terminal = need(j.terminal, 'WS8 U terminal wait did not run');
			const s = need(terminal.state, 'WS8 U terminal state was not recorded');
			return [
				outcome.started === true &&
					outcome.timedOut === false &&
					terminal.settled === true &&
					terminal.timedOut === false &&
					s.lastStatus === 'published' &&
					s.running === false &&
					j.settle?.settled === true,
				`WS8 U scene reaches a published terminal G4 job and current final G3 pass (starts=${s.starts}, status=${s.lastStatus})`,
			];
		});
		gate('ws8.u.report.spectral', () => {
			const spectral = report().spectral ?? null;
			return [
				spectral?.mode === 'spectral-first' &&
					spectral.basisId === 'g3-dual-rec709-v1' &&
					spectral.measureTag === 'radiometric-extensive' &&
					spectral.responsePolicy === 'spectral-first-display-projection',
				`WS8 U scene publishes spectral-first transport (${JSON.stringify(spectral)})`,
			];
		});
		gate('ws8.u.receiver-family', () => {
			const families = Array.isArray(report().receiverFamilies) ? report().receiverFamilies : [];
			// The report keys materials by drawable, so the gate covers every material: the ceramic
			// receiver must be present, and whatever is not a pure metal must be exact U.
			const receivers = families.filter((item) => !isPureMetal(item));
			return [
				(obs.info?.entityIds ?? []).includes('exhibit-ws8-u-floor-receiver') &&
					receivers.length > 0 &&
					receivers.every(
						(entry) =>
							entry.family === 'coupled-dielectric-diffuse' &&
							entry.class === 'U' &&
							entry.query === 'coupled-dielectric-diffuse' &&
							entry.qualified === true &&
							entry.descriptorValid === true &&
							// Coupled dielectrics keep exact moments per lit cell; only layered sheen keeps deposits.
							entry.transport === 'exact-u-moments' &&
							entry.reason === null,
					) &&
					!labels().some((label) => label.startsWith('receiver-family-withheld')),
				`every diffuse receiver, the accepted ceramic included, is a qualified coupled-dielectric-diffuse exact-U family (${JSON.stringify(receivers)})`,
			];
		});
		gate('ws8.u.store-built', () => {
			const m = memory();
			return [
				labels().includes('u-store-built') &&
					m.uStoreEntries > 0 &&
					m.uStoreEvents > 0 &&
					m.uStoreBytes > 0 &&
					m.uStoreWithheldReason === null &&
					m.uStoreWithheldLeaves === 0,
				`forward transport builds the exact U store with no withheld leaves (cells=${m.uStoreEntries}, deposits=${m.uStoreEvents}, bytes=${m.uStoreBytes})`,
			];
		});
		gate('ws8.u.generation-identity', () => {
			const g = generation();
			return [
				g.spectralFirst === true &&
					g.hasDispersiveReplay === false &&
					g.replayDigest === null &&
					g.uExpectedIdentity !== null &&
					typeof g.uExpectedIdentity === 'object',
				'WS8 U generation carries a non-null expected U store identity',
			];
		});
		gate('ws8.u.binding', () => {
			const b = binding();
			return [
				b.state === 'valid' &&
					Array.isArray(b.labels) &&
					b.labels.includes('u-store-bound') &&
					b.labels.includes('linear-spectral-first'),
				`Stage publication binds the U store and linear spectral-first labels (state=${b.state}, labels=${(b.labels ?? []).join(', ')})`,
			];
		});
		gate('ws8.u.g4-receivers', () => {
			const product = g4();
			return [
				product.qualified === true &&
					product.diagnostic === false &&
					product.additiveOk === true &&
					product.ownedPixels > 0 &&
					product.qualifiedPixels === product.ownedPixels &&
					product.provisionalPixels === 0 &&
					product.refusedPixels === 0,
				`WS8 U G4 product is qualified with no provisional/refused pixels (owned=${product.ownedPixels}, qualified=${product.qualifiedPixels})`,
			];
		});
		gate('ws8.u.g4.explicit-u-numeric', () => {
			const product = g4();
			const channels = product.channels ?? null;
			const parts =
				ws8ChannelSum(channels, 'ordinary') +
				ws8ChannelSum(channels, 'retainedQ') +
				ws8ChannelSum(channels, 'explicitU');
			const combined = ws8ChannelSum(channels, 'combined');
			return [
				(channels?.explicitU?.nonzero ?? 0) > 0 &&
					ws8ChannelSum(channels, 'explicitU') > 0 &&
					ws8ChannelSum(channels, 'combined') > 0 &&
					Number.isFinite(Math.abs(combined - parts)) &&
					Math.abs(combined - parts) <= Math.max(1e-6, product.additiveTolerance * Math.max(1, Math.abs(combined))) &&
					channels &&
					CHANNELS.every((name) => channels[name] && channels[name].nonFinite === 0),
				`explicit-U applies positive finite receiver radiance and channels add (explicitU=${ws8ChannelSum(channels, 'explicitU')}, combined=${combined})`,
			];
		});
		gate('ws8.u.g4.labels', () => {
			const g4Labels = Array.isArray(g4().labels) ? g4().labels : [];
			return [
				g4Labels.includes('linear-spectral-first') &&
					g4Labels.includes('display-projection-e2') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-required') &&
					!g4Labels.includes('spectral-eye-suffix-rgb-boundary') &&
					!g4Labels.includes('refused-path'),
				`WS8 U G4 labels linear spectral-first without a dispersive boundary (${g4Labels.join(', ')})`,
			];
		});
	},
};

/** Equal but for the rounding of a gain that is found from the light itself. */
const sameBut = (value, expected) => Math.abs(value - expected) <= 1e-6 * Math.abs(expected);

/** WS8 · A sky-gain edit that arrives as a new revision relights the kept light and its explicit U. */
const ws8UGainReplay = {
	id: 'ws8.u-gain-replay',
	owner: 'WS8',
	lane: 'ws8',
	context: 'independent',
	phases: ['journey-ws8-u', 'journey-ws8-u-gain'],
	capabilities: ['ws8-spectral'],
	evaluate(o, gate) {
		const before = ws8Observation(o, 'ws8U');
		const after = ws8Observation(o, 'ws8UGain');
		const gainJourney = () => need(o.row?.ws8UGainJourney, 'WS8 U gain journey did not run');
		const beforeReport = () => ws8Report(before);
		const afterReport = () => ws8Report(after);
		const afterLabels = () => (Array.isArray(afterReport().labels) ? afterReport().labels : []);
		const beforeG4 = () => ws8G4(before);
		const afterG4 = () => ws8G4(after);
		const beforeGen = () =>
			need(need(before?.caustic?.stage, 'WS8 U caustic state was missing').lastGeneration, 'WS8 U generation summary was absent');
		const afterGen = () =>
			need(need(after?.caustic?.stage, 'WS8 U gain caustic state was missing').lastGeneration, 'WS8 U gain generation summary was absent');
		gate('ws8.gain.epoch-changed', () => {
			const j = gainJourney();
			return [
				j.epochChanged?.stage === true &&
					j.epochChanged.preview === true &&
					typeof j.info?.revisionId === 'string' &&
					j.info.revisionId !== before?.info?.revisionId &&
					after?.epochKey !== before?.epochKey,
				`U gain edit accepts a new scene revision and epoch (${before?.info?.revisionId} -> ${j.info?.revisionId})`,
			];
		});
		gate('ws8.gain.terminal', () => {
			const j = gainJourney();
			const outcome = need(j.causticOutcome, 'WS8 U gain caustic outcome was not recorded');
			const terminal = need(j.terminal, 'WS8 U gain terminal wait did not run');
			const s = need(terminal.state, 'WS8 U gain terminal state was not recorded');
			return [
				outcome.started === true &&
					outcome.timedOut === false &&
					terminal.settled === true &&
					terminal.timedOut === false &&
					s.lastStatus === 'published' &&
					s.running === false &&
					j.settle?.settled === true &&
					after?.caustic?.stage?.starts > before?.caustic?.stage?.starts,
				`U gain edit starts and publishes a new G4 job (${before?.caustic?.stage?.starts} -> ${after?.caustic?.stage?.starts}, status=${s.lastStatus})`,
			];
		});
		gate('ws8.gain.relight-report', () => {
			const relight = afterReport().lifecycle?.relight ?? null;
			const gains = relight?.gains ?? {};
			return [
				relight?.mode === 'recombined' &&
					relight.outcome === 'recombined' &&
					relight.forwardSkipped === true &&
					relight.statisticsRecomputed === true &&
					relight.missReason === null &&
					Object.keys(gains).includes('sky') &&
					Object.entries(gains).every(([id, gain]) => sameBut(gain, id === 'sky' ? WS8_SKY_GAIN : 1)) &&
					afterLabels().includes('relight-reused'),
				`a sky gain that arrives as a new project revision recombines the kept light by 1.5 and leaves every other source at 1 (${JSON.stringify(relight)})`,
			];
		});
		gate('ws8.gain.store-relit', () => {
			const m0 = beforeReport().memory ?? {};
			const m = afterReport().memory ?? {};
			return [
				afterLabels().includes('u-store-relit') &&
					!afterLabels().includes('u-store-built') &&
					m.uStoreEntries > 0 &&
					m.uStoreEntries === m0.uStoreEntries &&
					m.uStoreEvents === m0.uStoreEvents &&
					m.uStoreWithheldReason === null &&
					m.uStoreWithheldLeaves === 0,
				`the kept U table is relit row for row (cells=${m0.uStoreEntries} -> ${m.uStoreEntries}, deposits=${m0.uStoreEvents} -> ${m.uStoreEvents})`,
			];
		});
		gate('ws8.gain.identity-authority', () => {
			const g0 = beforeGen();
			const g1 = afterGen();
			const b0 = ws8Binding(before);
			const b1 = ws8Binding(after);
			return [
				g0.uExpectedIdentity !== null &&
					g1.uExpectedIdentity !== null &&
					JSON.stringify(g0.uExpectedIdentity) !== JSON.stringify(g1.uExpectedIdentity) &&
					b0.state === 'valid' &&
					b1.state === 'valid' &&
					typeof b0.version === 'string' &&
					typeof b1.version === 'string' &&
					b0.version !== b1.version &&
					Array.isArray(b1.labels) &&
					b1.labels.includes('u-store-bound'),
				`relit U identity replaces the stale store and issues a new valid publication binding (${b0.version} -> ${b1.version})`,
			];
		});
		gate('ws8.gain.explicit-u-scales', () => {
			const c0 = beforeG4().channels ?? null;
			const c1 = afterG4().channels ?? null;
			const u0 = ws8ChannelSum(c0, 'explicitU');
			const u1 = ws8ChannelSum(c1, 'explicitU');
			const combined0 = ws8ChannelSum(c0, 'combined');
			const combined1 = ws8ChannelSum(c1, 'combined');
			// The same draws: every source brings its gain times what it brought, and its noise too.
			const [b, a] = [before, after].map((obs) => ws8Report(obs).variability?.perSource ?? {});
			const ids = Object.keys(b);
			const scaled = ids.map((id) => {
				const gain = id === 'sky' ? WS8_SKY_GAIN : 1;
				return (
					sameBut(a[id]?.flux, gain * b[id].flux) &&
					sameBut(a[id]?.standardError ** 2, gain ** 2 * b[id].standardError ** 2)
				);
			});
			return [
				ids.includes('sky') &&
					ids.length === Object.keys(a).length &&
					scaled.every(Boolean) &&
					b.sky.standardError > 0 &&
					u0 > 0 &&
					Number.isFinite(u1) &&
					u1 > u0 &&
					(c1?.explicitU?.nonzero ?? 0) > 0 &&
					Number.isFinite(combined0) &&
					combined1 > combined0 &&
					Math.abs(combined1 - combined0) > Math.max(1e-9, combined0 * 1e-6),
				`sky gain 1.5 increases the explicit-U contribution and the combined radiance (explicitU ${u0} -> ${u1}, combined ${combined0} -> ${combined1}; flux by its gain and variance by its square: ${ids.map((id, i) => `${id} ${scaled[i]}`).join(', ')})`,
			];
		});
		gate('ws8.gain.g4-current-additive', () => {
			const product = afterG4();
			const channels = product.channels ?? null;
			const parts =
				ws8ChannelSum(channels, 'ordinary') +
				ws8ChannelSum(channels, 'retainedQ') +
				ws8ChannelSum(channels, 'explicitU');
			const combined = ws8ChannelSum(channels, 'combined');
			return [
				product.qualified === true &&
					product.diagnostic === false &&
					product.additiveOk === true &&
					product.ownedPixels > 0 &&
					product.qualifiedPixels === product.ownedPixels &&
					product.refusedPixels === 0 &&
					product.provisionalPixels === 0 &&
					channels &&
					CHANNELS.every((name) => channels[name] && channels[name].nonFinite === 0) &&
					Number.isFinite(Math.abs(combined - parts)) &&
					Math.abs(combined - parts) <= Math.max(1e-6, product.additiveTolerance * Math.max(1, Math.abs(combined))),
				`post-gain G4 product stays qualified, finite and additive (owned=${product.ownedPixels}, qualified=${product.qualifiedPixels})`,
			];
		});
	},
};

/** WS8 · dielectric admission with explicit dispersive replay and medium-edit republish. */
const ws8DispersiveAdmissionReplay = {
	id: 'ws8.dispersive-admission-replay',
	owner: 'WS8',
	lane: 'ws8',
	context: 'independent',
	phases: ['journey-ws8-dielectric', 'journey-ws8-medium-edit'],
	capabilities: ['ws8-spectral', 'ws1-dielectric'],
	evaluate(o, gate) {
		const before = ws8Observation(o, 'ws8Dielectric');
		const after = ws8Observation(o, 'ws8MediumEdit');
		const beforeJourney = () => need(o.row?.ws8DielectricJourney, 'WS8 dielectric journey did not run');
		const editJourney = () => need(o.row?.ws8MediumEditJourney, 'WS8 medium-edit journey did not run');
		const beforeReport = () => ws8Report(before);
		const afterReport = () => ws8Report(after);
		const beforeLabels = () => (Array.isArray(beforeReport().labels) ? beforeReport().labels : []);
		const afterLabels = () => (Array.isArray(afterReport().labels) ? afterReport().labels : []);
		const beforeG4 = () => ws8G4(before);
		const afterG4 = () => ws8G4(after);
		const beforeGen = () =>
			need(need(before?.caustic?.stage, 'WS8 dielectric caustic state was missing').lastGeneration, 'WS8 dielectric generation summary was absent');
		const afterGen = () =>
			need(need(after?.caustic?.stage, 'WS8 medium-edit caustic state was missing').lastGeneration, 'WS8 medium-edit generation summary was absent');
		const admitted = (report, labels) => {
			const replay = report.dispersiveReplay ?? null;
			const admission = Array.isArray(report.casterAdmission) ? report.casterAdmission : [];
			return (
				replay?.required === true &&
				replay.admitted === true &&
				replay.reason === null &&
				replay.quadratureId === 'ws8-mounted-quadrature' &&
				replay.replayManifestKey === 'replay-ws8-mounted-quadrature' &&
				replay.nodeCount === 32 &&
				typeof replay.identityKey === 'string' &&
				replay.identityKey.length > 0 &&
				typeof replay.dielectricKey === 'string' &&
				replay.dielectricKey.length > 0 &&
				labels.includes('dispersive-replay-admitted') &&
				!labels.includes('dispersive-replay-invalid') &&
				!labels.includes('dispersive-eye-suffix-replay-required') &&
				!labels.includes('dispersive-replay-without-dispersive-caster') &&
				!labels.includes('dispersive-caster-ws1-admission-unavailable') &&
				!labels.includes('ordinary-partition-unqualified') &&
				admission.length > 0 &&
				admission.some((entry) => entry.kind === 'dielectric' && entry.admitted === true) &&
				admission.every((entry) => entry.admitted === true) &&
				report.transmissionFallback === null
			);
		};
		gate('ws8.replay.armed', () => {
			const armed = need(o.row?.ws8ReplayArmed, 'WS8 replay payload was not armed');
			const editReplay = editJourney().replay;
			return [
				armed.armed === true &&
					armed.quadratureId === 'ws8-mounted-quadrature' &&
					armed.replayManifestKey === 'replay-ws8-mounted-quadrature' &&
					armed.nodeCount === 32 &&
					editReplay?.armed === true &&
					editReplay.quadratureId === 'ws8-mounted-quadrature' &&
					editReplay.replayManifestKey === 'replay-ws8-mounted-quadrature',
				`explicit 32-node replay remains armed across the medium edit (${JSON.stringify(armed)})`,
			];
		});
		gate('ws8.replay.before.terminal', () => {
			const j = beforeJourney();
			const outcome = need(j.causticOutcome, 'WS8 dielectric caustic outcome was not recorded');
			const terminal = need(j.terminal, 'WS8 dielectric terminal wait did not run');
			const s = need(terminal.state, 'WS8 dielectric terminal state was not recorded');
			return [
				outcome.started === true &&
					outcome.timedOut === false &&
					terminal.settled === true &&
					terminal.timedOut === false &&
					s.lastStatus === 'published' &&
					s.running === false &&
					j.settle?.settled === true &&
					before?.caustic?.stage?.lastStatus === 'published',
				`dielectric scene publishes its terminal G4 job with replay (starts=${s.starts}, status=${s.lastStatus})`,
			];
		});
		gate('ws8.replay.before.admission', () => {
			const report = beforeReport();
			const labels = beforeLabels();
			return [
				admitted(report, labels) &&
					labels.includes('dielectric-caster-active') &&
					labels.includes('spectral-first') &&
					labels.includes('linear-spectral-first'),
				`dielectric Cauchy caster is admitted and the validated replay is admitted (${labels.join(', ')})`,
			];
		});
		gate('ws8.replay.before.identity', () => {
			const g = beforeGen();
			const relight = beforeG4();
			return [
				g.hasDispersiveReplay === true &&
					g.spectralFirst === true &&
					typeof g.replayDigest === 'string' &&
					g.replayDigest.length > 0 &&
					relight.qualified === true,
				`dielectric generation carries a non-empty admitted replay digest (${g.replayDigest}) and qualifies`,
			];
		});
		gate('ws8.replay.before.g4', () => {
			const product = beforeG4();
			const g4Labels = Array.isArray(product.labels) ? product.labels : [];
			const channels = product.channels ?? null;
			return [
				product.qualified === true &&
					product.diagnostic === false &&
					product.additiveOk === true &&
					product.ownedPixels > 0 &&
					product.qualifiedPixels === product.ownedPixels &&
					product.provisionalPixels === 0 &&
					product.refusedPixels === 0 &&
					product.dispersivePixels === 0 &&
					ws8ReceiverLight(channels) > 0 &&
					ws8ChannelSum(channels, 'combined') > 0 &&
					g4Labels.includes('dispersive-eye-suffix-replayed') &&
					g4Labels.includes('single-dual-projection') &&
					g4Labels.includes('linear-spectral-first') &&
					g4Labels.includes('display-projection-e2') &&
					!g4Labels.includes('spectral-eye-suffix-rgb-boundary') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-required') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-invalid') &&
					!g4Labels.includes('refused-path'),
				`replayed eye transport removes boundary pixels and composes a qualified additive G4 product (dispersivePixels=${product.dispersivePixels}, receiver light=${ws8ReceiverLight(channels)})`,
			];
		});
		gate('ws8.replay.medium-edit.invalidates', () => {
			const j = editJourney();
			const outcome = need(j.causticOutcome, 'WS8 medium-edit caustic outcome was not recorded');
			const terminal = need(j.terminal, 'WS8 medium-edit terminal wait did not run');
			const s = need(terminal.state, 'WS8 medium-edit terminal state was not recorded');
			const r0 = beforeReport().dispersiveReplay ?? null;
			const r1 = afterReport().dispersiveReplay ?? null;
			const g0 = beforeGen();
			const g1 = afterGen();
			return [
				j.epochChanged?.stage === true &&
					j.epochChanged.preview === true &&
					j.replay?.armed === true &&
					outcome.started === true &&
					outcome.timedOut === false &&
					terminal.settled === true &&
					terminal.timedOut === false &&
					s.lastStatus === 'published' &&
					s.running === false &&
					j.settle?.settled === true &&
					after?.epochKey !== before?.epochKey &&
					after?.caustic?.stage?.starts > before?.caustic?.stage?.starts &&
					admitted(afterReport(), afterLabels()) &&
					r0?.dielectricKey !== r1?.dielectricKey &&
					r0?.identityKey !== r1?.identityKey &&
					r0?.replayManifestKey === r1?.replayManifestKey &&
					// The digest names the armed quadrature, which the edit keeps; the identity names the glass.
					g1.replayDigest === g0.replayDigest &&
					g1.hasDispersiveReplay === true,
				`medium edit invalidates the dielectric/replay identity and republishes with the same quadrature manifest (dielectric ${r0?.dielectricKey} -> ${r1?.dielectricKey}, digest ${g0.replayDigest} -> ${g1.replayDigest})`,
			];
		});
		gate('ws8.replay.after.binding', () => {
			const b0 = ws8Binding(before);
			const b1 = ws8Binding(after);
			return [
				b0.state === 'valid' &&
					b1.state === 'valid' &&
					typeof b0.version === 'string' &&
					typeof b1.version === 'string' &&
					b0.version !== b1.version &&
					Array.isArray(b1.labels) &&
					b1.labels.includes('linear-spectral-first'),
				`medium edit issues a new valid publication binding version (${b0.version} -> ${b1.version})`,
			];
		});
		gate('ws8.replay.after.g4', () => {
			const product = afterG4();
			const previous = beforeG4();
			const g4Labels = Array.isArray(product.labels) ? product.labels : [];
			const channels = product.channels ?? null;
			const previousChannels = previous.channels ?? null;
			const afterLight = ws8ReceiverLight(channels);
			const beforeLight = ws8ReceiverLight(previousChannels);
			const afterCombined = ws8ChannelSum(channels, 'combined');
			const beforeCombined = ws8ChannelSum(previousChannels, 'combined');
			return [
				product.qualified === true &&
					product.diagnostic === false &&
					product.additiveOk === true &&
					product.ownedPixels > 0 &&
					product.qualifiedPixels === product.ownedPixels &&
					product.provisionalPixels === 0 &&
					product.refusedPixels === 0 &&
					product.dispersivePixels === 0 &&
					channels &&
					CHANNELS.every((name) => channels[name] && channels[name].nonFinite === 0) &&
					afterLight > 0 &&
					beforeLight > 0 &&
					Math.abs(afterLight - beforeLight) > Math.max(1e-9, beforeLight * 1e-4) &&
					Number.isFinite(afterCombined) &&
					Math.abs(afterCombined - beforeCombined) > Math.max(1e-9, Math.abs(beforeCombined) * 1e-5) &&
					g4Labels.includes('dispersive-eye-suffix-replayed') &&
					g4Labels.includes('single-dual-projection') &&
					!g4Labels.includes('spectral-eye-suffix-rgb-boundary') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-required') &&
					!g4Labels.includes('dispersive-eye-suffix-replay-invalid') &&
					!g4Labels.includes('refused-path'),
				`medium edit changes the replayed G4 radiance while keeping it qualified and boundary-free (receiver light ${beforeLight} -> ${afterLight}, combined ${beforeCombined} -> ${afterCombined})`,
			];
		});
	},
};

// ---------------------------------------------------------------- run

/** WS0 · run-level gates, evaluated on every run whatever was selected. */
const runHealth = {
	id: 'run.health',
	owner: 'WS0',
	lane: 'always',
	context: 'independent',
	phases: [],
	evaluate(o, gate) {
		gate('page-errors', () => {
			const errors = need(o.row?.errors, 'page error log was not recorded');
			return [errors.length === 0, `no page errors were raised (${errors.length})`];
		});
		gate('floor-tier', () => [
			o.run?.hardwareTier === 'floor-m2-16gb',
			`host is the floor M2 16 GiB tier (tier ${o.run?.hardwareTier})`,
		]);
		gate('clean-source', () => {
			const git = need(o.run?.gitEnd, 'end provenance was not recorded');
			return [
				git.trackedSourceDirty === false,
				`recorded run has clean tracked source files (${git.trackedSourceDirtyPaths?.length} source paths dirty; evidence outputs may be dirty)`,
			];
		});
		gate('no-phase-exception', () => {
			const failed = (o.run?.phases ?? []).filter((phase) => phase.status === 'failed');
			return [
				failed.length === 0,
				failed.length === 0 ? 'no phase raised an exception' : `phase exception: ${failed.map((p) => `${p.id}: ${p.error}`).join('; ').slice(0, 400)}`,
			];
		});
	},
};

export const WITNESSES = [
	previewInitialPublication,
	fullSceneReadback,
	fullSceneG4Publication,
	identity,
	fullSceneG4Qualification,
	epochFault,
	fullToggle,
	matchedOnQualification,
	epochJourneys,
	telemetry,
	interaction,
	matteReceiverQualification,
	exhibitionArtworkQualification,
	lifecycle,
	ws8SpectralFirstPublication,
	ws8ExplicitUPublication,
	ws8UGainReplay,
	ws8DispersiveAdmissionReplay,
	runHealth,
];

/**
 * Programme obligations this runner does not produce. They stay outstanding,
 * so programme acceptance cannot be reported from mounted evidence alone, until
 * the owner records the evidence that satisfies them (`status: 'satisfied'`
 * with an `evidence` reference) in the PR that delivers it.
 */
export const OBLIGATIONS = [
	{
		id: 'ws7.final-tree-integrated-journeys',
		owner: 'WS7',
		status: 'outstanding',
		note: 'integrated lane at acceptance tier on the final merged tree (WS1, WS4, WS5, WS6-correct and WS8 landed)',
	},
	{
		id: 'ws7.m2-capacity-responsiveness-watchdog',
		owner: 'WS7',
		status: 'outstanding',
		note: 'physical floor-M2 capacity and responsiveness on the integrated tree: zero worker units over 32 ms (16 ms is diagnostic), frame p95 <=33.3 ms and <=10% over G4 off, cancellation p95 <=50 ms (not produced by the mounted runner)',
	},
];

/**
 * Named selections. `ws1` is WS1's focused requalification: its own witnesses
 * plus the WS0 identity checks they rely on, nothing that waits on WS6/WS8.
 * `integrated` is the full journey (every witness), the default.
 */
export const LANES = {
	'ws1-preview': ['ws1.preview-initial-publication'],
	ws1: WITNESSES.filter((w) => w.lane === 'ws1').map((w) => w.id),
	ws8: WITNESSES.filter((w) => w.lane === 'ws8').map((w) => w.id),
	ws6: WITNESSES.filter((w) => w.lane === 'ws6').map((w) => w.id),
	integrated: WITNESSES.filter((w) => w.lane !== 'always').map((w) => w.id),
};
