/**
 * L0 · Light Laboratory command.
 *
 *   npm run lab:l0 -- run --fixture sealed-room --edits none --revision last --variant none \
 *       --budget 1024 --max-rays 65536 --seed 11,23,37,51 --backend node-cpu --out <dir>
 *   npm run lab:l0 -- reference --out <dir> [--reference python|mitsuba]
 *   npm run lab:l0 -- compare --out <dir> [--reference python|mitsuba]
 *   npm run lab:l0 -- read --fixture lf1-study --position 5.2,0,1.7 --normal 0,1,0 [--reader raw-atlas]
 *   npm run lab:l0 -- qualify --out <dir>            # every control, deliberate error and witness
 *
 * `--revision` selects the replayed revision (ordinal, default the last) whose
 * export, candidate and reference artifacts are matched. `--budget` is the
 * reference's starting sample count per point per seed and `--max-rays` its
 * adaptive ceiling. `--backend` names the candidate backend; only `node-cpu`
 * (the production LF5 CPU kernels in Node) exists. The optional Mitsuba
 * reference runs when `L0_MITSUBA_PYTHON` names its isolated interpreter.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVISION } from 'three';
import { compareReadings, gate, pointLuminance, type Comparison, type PointValues } from './compare';
import { EXPORT_FAULTS, exportWorld, type ExportFault } from './export';
import { buildFixture, FIXTURE_IDS, type Fixture, type FixtureId } from './fixtures';
import {
	admitSkyDirect,
	CANDIDATE_PRODUCER,
	candidateFields,
	readingIdentity,
	readQuery,
	readRawAtlas,
	readReceiver,
	refusedReading,
	type CandidateFault,
} from './producer';
import { footprintPoints, LUMINANCE, validateQuery, type OpticalQuery, type OpticalReading, type Rgb, type Vec3 } from './query';
import { beautyPng, csv, DISPLAY_RECIPE, encodeRaw } from './raw';
import { EDIT_SEQUENCES, replay, replayIdentityIssues, type RevisionRecord } from './replay';
import { evaluateWorld, type WorldFault } from './world';

const here = path.dirname(fileURLToPath(import.meta.url));

export const REFERENCES = {
	python: { script: path.join(here, 'reference', 'l0_reference.py'), interpreter: () => process.env.L0_PYTHON ?? 'python3' },
	mitsuba: { script: path.join(here, 'reference', 'l0_mitsuba.py'), interpreter: () => process.env.L0_MITSUBA_PYTHON },
} as const;
export type ReferenceName = keyof typeof REFERENCES;

export const QUERY_VARIANTS = ['query-incoming-radiance', 'query-integral-flux', 'query-unknown-source'] as const;
export const VARIANTS = [
	'none',
	// world placement
	'world-z-up',
	'world-centimetres',
	// candidate
	'candidate-duplicate-source',
	'candidate-radiometric-scale-pi',
	// export
	...EXPORT_FAULTS.map((fault) => `export-${fault}`),
	// reading
	'reading-relabel-lux',
	'reading-malformed-sentinel',
	// query admission
	...QUERY_VARIANTS,
] as const;
export type Variant = (typeof VARIANTS)[number];

type Options = {
	fixture: FixtureId;
	edits: string;
	revision: number | 'last';
	variant: Variant;
	budget: number;
	maxRays: number;
	seeds: number[];
	backend: string;
	out: string;
};

function parse(argv: readonly string[]): { command: string; flags: Record<string, string> } {
	const [command = 'help', ...rest] = argv.filter((a) => a !== '--');
	const flags: Record<string, string> = {};
	for (let i = 0; i < rest.length; i++) {
		const key = rest[i]!;
		if (!key.startsWith('--')) throw new Error(`unexpected argument ${key}`);
		flags[key.slice(2)] = rest[i + 1] ?? '';
		i++;
	}
	return { command, flags };
}

/** Parse `--seed`: at least four distinct integers. */
export function parseSeeds(text: string): number[] {
	const seeds = text.split(',').map(Number);
	if (seeds.length < 4 || seeds.some((s) => !Number.isInteger(s))) throw new Error('--seed: at least four integer seeds');
	if (new Set(seeds).size !== seeds.length) throw new Error(`--seed: replicate seeds must be distinct (${text})`);
	return seeds;
}

function options(flags: Record<string, string>): Options {
	const fixture = (flags.fixture ?? 'sealed-room') as FixtureId;
	if (!FIXTURE_IDS.includes(fixture)) throw new Error(`--fixture: one of ${FIXTURE_IDS.join(', ')}`);
	const edits = flags.edits ?? 'none';
	if (!(edits in EDIT_SEQUENCES)) throw new Error(`--edits: one of ${Object.keys(EDIT_SEQUENCES).join(', ')}`);
	const variant = (flags.variant ?? 'none') as Variant;
	if (!VARIANTS.includes(variant)) throw new Error(`--variant: one of ${VARIANTS.join(', ')}`);
	const backend = flags.backend ?? 'node-cpu';
	if (backend !== 'node-cpu') throw new Error(`--backend ${backend}: only node-cpu is implemented; later producers attach their own`);
	const seeds = parseSeeds(flags.seed ?? '11,23,37,51');
	const budget = Number(flags.budget ?? 1024);
	if (!Number.isInteger(budget) || budget < 16) throw new Error('--budget: an integer ≥ 16');
	const maxRays = Number(flags['max-rays'] ?? 65536);
	if (!Number.isInteger(maxRays) || maxRays < budget) throw new Error('--max-rays: an integer ≥ --budget');
	const revisionText = flags.revision ?? 'last';
	const revision = revisionText === 'last' ? 'last' : Number(revisionText);
	if (revision !== 'last' && !(Number.isInteger(revision) && revision >= 0)) throw new Error('--revision: an ordinal ≥ 0 or `last`');
	const label = `${fixture}-${variant}${revision === 'last' ? '' : `-r${revision}`}`;
	return { fixture, edits, revision, variant, budget, maxRays, seeds, backend, out: path.resolve(flags.out ?? path.join(here, 'out', label)) };
}

const worldFault = (v: Variant): WorldFault => (v === 'world-z-up' ? 'z-up' : v === 'world-centimetres' ? 'centimetres' : 'none');
const candidateFault = (v: Variant): CandidateFault =>
	v === 'candidate-duplicate-source' ? 'duplicate-source' : v === 'candidate-radiometric-scale-pi' ? 'radiometric-scale-pi' : 'none';
const exportFault = (v: Variant): ExportFault => (v.startsWith('export-') ? (v.slice(7) as ExportFault) : 'none');

/** Query-admission variants rewrite the first exposed query into a combination no current producer answers. */
function queryVariant(fixture: Fixture, variant: Variant): Fixture {
	if (!(QUERY_VARIANTS as readonly string[]).includes(variant)) return fixture;
	const index = fixture.queries.findIndex((q) => q.role === 'exposed');
	const original = fixture.queries[index]!;
	const changed: OpticalQuery =
		variant === 'query-incoming-radiance'
			? { ...original, quantity: 'incoming-radiance', direction: original.side }
			: variant === 'query-integral-flux'
				? { ...original, quantity: 'integral-flux' }
				: { ...original, sourceGroup: ['l0-absent-sky'] };
	const issues = validateQuery(changed);
	if (issues.length > 0) throw new Error(`query variant ${variant} is not a valid query: ${JSON.stringify(issues)}`);
	return { ...fixture, queries: fixture.queries.map((q, i) => (i === index ? changed : q)) };
}

const json = (value: unknown) => JSON.stringify(value, null, 1) + '\n';
const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const readBytes = (file: string) => new Uint8Array(readFileSync(file));
const fileSha = (file: string) => sha256(readBytes(file));
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

function git(args: string[]): string {
	try {
		return execFileSync('git', args, { cwd: here, encoding: 'utf8' }).trim();
	} catch {
		return 'unknown';
	}
}

/** Closed-form readings as an independent reference with zero uncertainty, for admitted queries only. */
export function analyticReadings(fixture: Fixture, epoch: OpticalReading['epoch']): OpticalReading[] {
	return fixture.queries.flatMap((query) => {
		const expectation = fixture.expectations[query.id];
		if (!expectation) return [];
		const admission = admitSkyDirect(query, fixture.sources);
		if (admission.reasons.length > 0) return [refusedReading(query, admission.sources, epoch, 'l0-closed-form', admission.reasons)];
		const v = expectation.value;
		return [
			{
				...readingIdentity(query, admission.sources, epoch),
				producer: 'l0-closed-form',
				status: 'measured',
				reasons: [],
				units: {
					quantity:
						query.quantity === 'outgoing-radiance'
							? 'relative radiance (W·sr⁻¹·m⁻² per unit source)'
							: 'relative irradiance (W·m⁻² per unit source radiance)',
					calibration: 'relative',
					sourceScale: 1,
				},
				coverage: { supported: 1, unsupportedParticipants: [] },
				estimator: { name: 'closed-form', version: expectation.derivation, deterministic: true, samplesPerPoint: 1, replicates: 1, seeds: [], halfWidth95: 0, precision: 'exact' },
				rgb: [v, v, v] as Rgb,
				mean: v,
				median: v,
				p95: v,
				min: v,
				max: v,
				labels: ['closed form'],
			} satisfies OpticalReading,
		];
	});
}

/** Run artifacts that a later run in the same directory must never inherit. */
const STALE = /^(reference-[a-z]+\.json|reference-[a-z]+\.json\.partial|comparison-[a-z-]+\.json|references\.json)$/;

export type RunResult = Awaited<ReturnType<typeof runOnce>>;

async function runOnce(o: Options) {
	const started = performance.now();
	mkdirSync(o.out, { recursive: true });
	for (const name of readdirSync(o.out)) if (STALE.test(name)) rmSync(path.join(o.out, name));
	const runId = randomUUID();
	const fixture = queryVariant(await buildFixture(o.fixture), o.variant);
	const records = await replay(fixture.project, EDIT_SEQUENCES[o.edits]!);
	const identity = replayIdentityIssues(records);
	const selected = o.revision === 'last' ? records.at(-1)! : records[o.revision];
	if (!selected) throw new Error(`--revision ${o.revision}: the ${o.edits} replay has revisions 0..${records.length - 1}`);
	const wf = worldFault(o.variant);
	const cf = candidateFault(o.variant);
	const series: Record<string, string | number | boolean | null>[] = [];
	type Evaluated = { world: Awaited<ReturnType<typeof evaluateWorld>>; fields: ReturnType<typeof candidateFields> };
	const evaluated = new Map<string, Evaluated>();
	for (const record of records) {
		// Revisions with equal content share one evaluation (cold first, then warm).
		const cached = evaluated.has(record.sourceContentId);
		let entry = evaluated.get(record.sourceContentId);
		if (entry === undefined) {
			const world = await evaluateWorld(record.envelope, wf);
			entry = { world, fields: candidateFields(world, cf) };
			evaluated.set(record.sourceContentId, entry);
		}
		const epoch = { sourceContentId: record.sourceContentId, revisionId: record.revisionId };
		for (const query of fixture.queries) {
			const { reading } = readQuery(entry.fields, fixture.sources, query, epoch, cf);
			const field = reading.status === 'refused' ? undefined : entry.fields(admitSkyDirect(query, fixture.sources).sources);
			series.push({
				ordinal: record.ordinal,
				step: record.step,
				revisionId: record.revisionId,
				sourceContentId: record.sourceContentId,
				state: cached ? 'warm' : 'cold',
				queryId: query.id,
				role: query.role,
				status: reading.status,
				mean: reading.mean,
				median: reading.median,
				p95: reading.p95,
				coverage: reading.coverage.supported,
				visibilitySeconds: cached || !field ? 0 : field.seconds.visibility,
				integrationSeconds: cached || !field ? 0 : field.seconds.integration,
			});
		}
	}
	const { world, fields } = evaluated.get(selected.sourceContentId)!;
	const epoch = { sourceContentId: selected.sourceContentId, revisionId: selected.revisionId };
	const readings: OpticalReading[] = [];
	const rawAtlas: OpticalReading[] = [];
	const points: Record<string, (number | null)[]> = {};
	const rawPoints: Record<string, (number | null)[]> = {};
	const raw: number[] = [];
	for (const [qi, query] of fixture.queries.entries()) {
		const production = readQuery(fields, fixture.sources, query, epoch, cf);
		const diagnostic = readQuery(fields, fixture.sources, query, epoch, cf, 'raw-atlas');
		let reading = production.reading;
		if (o.variant === 'reading-relabel-lux') reading = { ...reading, units: { ...reading.units, quantity: 'lx' } };
		if (o.variant === 'reading-malformed-sentinel' && query.role === 'sentinel' && !readings.some((r) => r.labels.includes('deliberately malformed')))
			reading = { ...reading, mean: null, labels: [...reading.labels, 'deliberately malformed'] };
		readings.push(reading);
		rawAtlas.push(diagnostic.reading);
		points[query.id] = pointLuminance(production.points);
		rawPoints[query.id] = pointLuminance(diagnostic.points);
		for (const [pi, position] of footprintPoints(query.footprint).entries()) {
			const v = production.points;
			raw.push(qi, pi, ...position, ...query.side, v[3 * pi]!, v[3 * pi + 1]!, v[3 * pi + 2]!);
		}
	}
	const ef = exportFault(o.variant);
	const exported = exportWorld({
		fixture,
		envelope: selected.envelope,
		world,
		epoch,
		revision: { ordinal: selected.ordinal, step: selected.step },
		runId,
		file: 'world.f32',
		fault: ef,
	});
	writeFileSync(path.join(o.out, 'world.f32'), exported.triangles);
	writeFileSync(path.join(o.out, 'world.json'), json(exported.header));
	writeFileSync(
		path.join(o.out, 'candidate.json'),
		json({
			version: 'l0-candidate-artifact@1',
			runId,
			producer: CANDIDATE_PRODUCER,
			epoch,
			revision: { ordinal: selected.ordinal, step: selected.step },
			readings,
			points,
			rawAtlas: { note: 'diagnostic only: plain bilinear atlas lookup without LF5 chart cuts', readings: rawAtlas, points: rawPoints },
		}),
	);
	writeFileSync(
		path.join(o.out, 'candidate-points.f32'),
		encodeRaw(
			{
				version: 'l0-raw-f32@1',
				shape: [raw.length / 11, 11],
				components: ['query', 'point', 'x', 'y', 'z', 'nx', 'ny', 'nz', 'r', 'g', 'b'],
				quantity: 'per query (see candidate.json); NaN where LF5 has no receiver',
				units: 'relative',
				frame: 'world-m-y-up-right-handed',
				stage: 'incident-before-albedo',
				queries: fixture.queries.map((q) => q.id),
			},
			Float32Array.from(raw),
		),
	);
	writeFileSync(path.join(o.out, 'timeseries.csv'), csv(series));
	writeFileSync(
		path.join(o.out, 'revisions.json'),
		json({ version: 'l0-replay@1', edits: o.edits, selected: selected.ordinal, identityIssues: identity, revisions: records.map(({ envelope: _e, ...r }) => r) }),
	);
	const analyticFixture = { queries: fixture.queries.filter((q) => fixture.expectations[q.id]), normalizers: fixture.normalizers };
	const analyticComparison = compareReadings({ fixture: analyticFixture, epoch, candidate: readings, reference: analyticReadings(fixture, epoch) });
	writeFileSync(path.join(o.out, 'comparison-closed-form.json'), json({ version: 'l0-comparison@2', runId, reference: 'l0-closed-form', gate: gate(analyticComparison), comparisons: analyticComparison }));
	// Presentation only: a plan map of up-facing irradiance at the first up-facing query's height.
	const floor = fixture.queries.find((q) => q.side[1] > 0.999)!;
	const y = floor.footprint.kind === 'point' ? floor.footprint.position[1] : floor.footprint.center[1];
	const boxes = fixture.control.boxes;
	const [x0, z0] = [Math.min(...boxes.map((b) => b.min[0])), Math.min(...boxes.map((b) => b.min[2]))];
	const [x1, z1] = [Math.max(...boxes.map((b) => b.max[0])), Math.max(...boxes.map((b) => b.max[2]))];
	const W = 160;
	const H = Math.max(16, Math.round((W * (z1 - z0)) / Math.max(1e-6, x1 - x0)));
	const image = new Float32Array(3 * W * H);
	const field = fields(fixture.sources);
	for (let j = 0; j < H; j++)
		for (let i = 0; i < W; i++) {
			const p: Vec3 = [x0 + ((i + 0.5) / W) * (x1 - x0), y, z0 + ((j + 0.5) / H) * (z1 - z0)];
			const hit = readReceiver(field, p, [0, 1, 0]);
			if (hit) image.set(hit.rgb, 3 * (j * W + i));
		}
	writeFileSync(path.join(o.out, 'beauty.png'), beautyPng(W, H, image));
	writeFileSync(path.join(o.out, 'display-recipe.json'), json({ ...DISPLAY_RECIPE, view: `plan, production receiver read of up-facing irradiance at y = ${y} m, x ${x0}..${x1}, z ${z0}..${z1}, ${W} × ${H}; black = no receiver or dark` }));
	const artifacts = Object.fromEntries(
		['world.json', 'world.f32', 'candidate.json', 'candidate-points.f32', 'revisions.json', 'timeseries.csv', 'comparison-closed-form.json'].map((name) => [
			name,
			fileSha(path.join(o.out, name)),
		]),
	);
	const manifest = {
		version: 'l0-run@2',
		runId,
		command: ['run', '--fixture', o.fixture, '--edits', o.edits, '--revision', String(o.revision), '--variant', o.variant, '--budget', String(o.budget), '--max-rays', String(o.maxRays), '--seed', o.seeds.join(','), '--backend', o.backend],
		fixture: { id: fixture.id, recipe: fixture.recipe, description: fixture.description, licenses: fixture.licenses },
		edits: o.edits,
		revision: { ordinal: selected.ordinal, step: selected.step, of: records.length },
		variant: o.variant,
		faults: { world: wf, candidate: cf, export: ef },
		budget: o.budget,
		maxRays: o.maxRays,
		seeds: o.seeds,
		uncertainty: fixture.uncertainty,
		backend: o.backend,
		candidate: { producer: CANDIDATE_PRODUCER, modules: ['surface-meshes', 'surface-layout', 'surface-field'], reader: 'CPU mirror of surface-receiver chartRead + surface-taps chartTapWeights', state: 'cold per distinct content, warm reuse for repeated content' },
		renderer: { three: REVISION, node: process.version, platform: `${process.platform}-${process.arch}` },
		repository: { head: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain', '--', '.']) !== '' },
		sources: fixture.sources,
		cameras: exported.header.cameras,
		unsupported: world.unsupported,
		substitutions: world.substitutions,
		epoch,
		artifacts,
		seconds: (performance.now() - started) / 1000,
	};
	writeFileSync(path.join(o.out, 'manifest.json'), json(manifest));
	return { fixture, identity, analyticComparison, readings, runId, records };
}

function runReference(name: ReferenceName, o: Pick<Options, 'out' | 'budget' | 'maxRays' | 'seeds'>): number {
	const interpreter = REFERENCES[name].interpreter();
	if (!interpreter) throw new Error(`reference ${name}: set L0_MITSUBA_PYTHON to the isolated Mitsuba interpreter (reference/mitsuba/README.md)`);
	const result = spawnSync(
		interpreter,
		['-I', '-B', REFERENCES[name].script, path.join(o.out, 'world.json'), '--out', o.out, '--name', name, '--rays', String(o.budget), '--max-rays', String(o.maxRays), '--seeds', o.seeds.join(',')],
		{ encoding: 'utf8' },
	);
	if (result.error) throw new Error(`reference ${name}: ${result.error.message} (set L0_PYTHON to a Python ≥ 3.9)`);
	process.stdout.write(result.stdout.split('\n').filter((l) => !l.startsWith('jitc_llvm_init')).join('\n'));
	process.stderr.write(result.stderr.split('\n').filter((l) => !l.startsWith('jitc_llvm_init')).join('\n'));
	return result.status ?? 1;
}

export type RunDiagnostic = { readonly code: string; readonly message: string };

/**
 * Compare the run's candidate with one reference artifact, after proving both
 * answer this run: the same run id, export bytes and triangle sidecar, a clean
 * reference audit, and the run's epoch.
 */
export function compareRun(out: string, name: ReferenceName) {
	const manifest = readJson(path.join(out, 'manifest.json'));
	const header = readJson(path.join(out, 'world.json'));
	const candidate = readJson(path.join(out, 'candidate.json'));
	const run: RunDiagnostic[] = [];
	if (header.runId !== manifest.runId) run.push({ code: 'stale-artifact', message: 'world.json belongs to another run' });
	if (candidate.runId !== manifest.runId) run.push({ code: 'stale-artifact', message: 'candidate.json belongs to another run' });
	if (fileSha(path.join(out, 'world.f32')) !== header.triangles.sha256) run.push({ code: 'stale-artifact', message: 'world.f32 is not the sidecar world.json declares' });
	const referencePath = path.join(out, `reference-${name}.json`);
	let reference: { input: Record<string, unknown>; audit: { verdict: string; issues: { code: string; message: string }[] }; readings: OpticalReading[]; points: PointValues; producer: string; environment: unknown } | null = null;
	if (!existsSync(referencePath)) run.push({ code: 'reference-missing', message: `no reference-${name}.json for this run` });
	else {
		reference = readJson(referencePath);
		const input = reference!.input;
		if (input.runId !== manifest.runId) run.push({ code: 'stale-artifact', message: `reference-${name}.json answered run ${String(input.runId)}, not ${manifest.runId}` });
		if (input.worldJsonSha256 !== fileSha(path.join(out, 'world.json'))) run.push({ code: 'stale-artifact', message: `reference-${name}.json read a different world.json` });
		if (input.trianglesSha256 !== fileSha(path.join(out, 'world.f32'))) run.push({ code: 'stale-artifact', message: `reference-${name}.json read a different world.f32` });
		if (reference!.audit.verdict !== 'pass') for (const issue of reference!.audit.issues) run.push({ code: `audit:${issue.code}`, message: issue.message });
	}
	const comparisons: Comparison[] = reference
		? compareReadings({
				fixture: { queries: header.queries, normalizers: header.normalizers },
				epoch: manifest.epoch,
				candidate: candidate.readings,
				reference: reference.readings,
				candidatePoints: candidate.points,
				referencePoints: reference.points,
			})
		: [];
	const rawAtlas = reference
		? compareReadings({
				fixture: { queries: header.queries, normalizers: header.normalizers },
				epoch: manifest.epoch,
				candidate: candidate.rawAtlas.readings,
				reference: reference.readings,
				candidatePoints: candidate.rawAtlas.points,
				referencePoints: reference.points,
			})
		: [];
	const comparisonGate = run.length > 0 ? 'fail' : reference ? gate(comparisons) : 'fail';
	const result = {
		version: 'l0-comparison@2',
		runId: manifest.runId,
		reference: reference?.producer ?? name,
		referenceEnvironment: reference?.environment ?? null,
		gate: comparisonGate,
		run,
		comparisons,
		rawAtlasDiagnostic: { note: 'not a production reading; shows what a plain atlas lookup would report', gate: reference ? gate(rawAtlas) : 'fail', comparisons: rawAtlas },
	};
	writeFileSync(path.join(out, `comparison-${name}.json`), json(result));
	return result;
}

/** Every diagnostic code a comparison file reports, run-level first. */
export const codesOf = (result: { run?: readonly RunDiagnostic[]; comparisons: readonly Comparison[] }) =>
	new Set([...(result.run ?? []).map((d) => d.code), ...result.comparisons.flatMap((c) => c.diagnostics.map((d) => d.code))]);

/** Cross-reference agreement: closed form, own integrator and Mitsuba, query by query. */
function crossReferences(out: string, names: readonly ReferenceName[]) {
	const header = readJson(path.join(out, 'world.json'));
	const sets = Object.fromEntries(
		names.filter((n) => existsSync(path.join(out, `reference-${n}.json`))).map((n) => [n, new Map((readJson(path.join(out, `reference-${n}.json`)).readings as OpticalReading[]).map((r) => [r.queryId, r]))]),
	);
	const rows = (header.queries as OpticalQuery[]).map((q) => {
		const values = Object.fromEntries(Object.entries(sets).map(([n, map]) => [n, { mean: map.get(q.id)?.mean ?? null, halfWidth95: map.get(q.id)?.estimator.halfWidth95 ?? null, status: map.get(q.id)?.status ?? 'missing' }]));
		const closed = header.expectations[q.id]?.value ?? null;
		const pairs: { a: string; b: string; difference: number; z: number | null; agree: boolean }[] = [];
		const list = Object.entries(values).filter(([, v]) => v.mean !== null) as [string, { mean: number; halfWidth95: number }][];
		for (let i = 0; i < list.length; i++)
			for (let j = i + 1; j < list.length; j++) {
				const [a, va] = list[i]!;
				const [b, vb] = list[j]!;
				const sigma = Math.hypot(va.halfWidth95, vb.halfWidth95) / 1.96;
				const difference = va.mean - vb.mean;
				const z = sigma > 0 ? Math.abs(difference) / sigma : null;
				// Meaningful disagreement: statistically significant (z > 4, or exact values) and above 1%.
				const material = Math.abs(difference) > 0.01 * Math.max(Math.abs(va.mean), Math.abs(vb.mean));
				pairs.push({ a, b, difference, z, agree: !material || (z !== null && z <= 4) });
			}
		return { queryId: q.id, role: q.role, closedForm: closed, references: values, pairs };
	});
	const disagreements = rows.flatMap((r) => r.pairs.filter((p) => !p.agree).map((p) => `${r.queryId}: ${p.a} − ${p.b} = ${p.difference.toPrecision(3)} (z ${p.z?.toFixed(1)})`));
	const result = { version: 'l0-cross-reference@1', runId: readJson(path.join(out, 'manifest.json')).runId, agree: disagreements.length === 0, disagreements, rows };
	writeFileSync(path.join(out, 'references.json'), json(result));
	return result;
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));

type Control = 'mismatched-epoch' | 'mismatched-quantity' | 'stale-reference';
type Plan = {
	readonly fixture: FixtureId;
	readonly edits?: string;
	readonly revision?: number;
	readonly variant?: Variant;
	readonly control?: Control;
	/** `pass`, `inconclusive`, or the diagnostic codes the deliberate error must raise. */
	readonly expect: 'pass' | 'inconclusive' | readonly string[];
	/** Codes Mitsuba's own comparison must raise for corrupted physical inputs; `pass` for a qualification case. */
	readonly mitsuba?: 'pass' | readonly string[];
	readonly budget?: { readonly rays: number; readonly maxRays: number };
};

/** Codes that indicate a broken artifact rather than a detected physical or identity error. */
const INCIDENTAL = new Set(['invalid-reading', 'stale-artifact', 'reference-missing']);

export const QUALIFICATION: readonly Plan[] = [
	{ fixture: 'furnace-plane', expect: 'pass', mitsuba: 'pass' },
	{ fixture: 'sealed-room', expect: 'pass', mitsuba: 'pass' },
	{ fixture: 'lf1-study', edits: 'study-l0', expect: 'pass', mitsuba: 'pass' },
	{ fixture: 'lf1-study', edits: 'study-l0', revision: 2, expect: 'pass', mitsuba: 'pass' },
	{ fixture: 'partition-plane', expect: 'pass', mitsuba: 'pass' },
	{ fixture: 'sealed-room', variant: 'world-z-up', expect: ['audit:control-bounds'] },
	{ fixture: 'sealed-room', variant: 'world-centimetres', expect: ['audit:control-bounds'] },
	{ fixture: 'sealed-room', variant: 'candidate-duplicate-source', expect: ['exposed-error'] },
	{ fixture: 'sealed-room', variant: 'candidate-radiometric-scale-pi', expect: ['exposed-error'] },
	{ fixture: 'sealed-room', variant: 'reading-relabel-lux', expect: ['invalid-reading'] },
	{ fixture: 'sealed-room', variant: 'export-units-centimetres', expect: ['audit:control-bounds'] },
	{ fixture: 'sealed-room', variant: 'export-axis-swap-yz', expect: ['audit:control-bounds'] },
	{ fixture: 'sealed-room', variant: 'export-mirror-x', expect: ['audit:control-bounds'] },
	{ fixture: 'sealed-room', variant: 'export-duplicate-source', expect: ['source-mismatch', 'exposed-error'], mitsuba: ['source-mismatch', 'exposed-error'] },
	{ fixture: 'sealed-room', variant: 'export-drop-lid', expect: ['reference-not-sealed'], mitsuba: ['reference-not-sealed'] },
	{ fixture: 'furnace-plane', variant: 'candidate-duplicate-source', expect: ['exposed-error'] },
	{ fixture: 'furnace-plane', variant: 'export-duplicate-source', expect: ['source-mismatch', 'exposed-error'], mitsuba: ['source-mismatch', 'exposed-error'] },
	{ fixture: 'furnace-plane', variant: 'query-incoming-radiance', expect: ['refused'] },
	{ fixture: 'furnace-plane', variant: 'query-integral-flux', expect: ['refused'] },
	{ fixture: 'furnace-plane', variant: 'query-unknown-source', expect: ['refused'] },
	{ fixture: 'partition-plane', variant: 'reading-malformed-sentinel', expect: ['invalid-reading'] },
	{ fixture: 'lf1-study', edits: 'study-l0', control: 'mismatched-epoch', expect: ['epoch-mismatch'] },
	{ fixture: 'furnace-plane', control: 'mismatched-quantity', expect: ['quantity-mismatch'] },
	{ fixture: 'sealed-room', control: 'stale-reference', expect: ['stale-artifact'] },
	{ fixture: 'partition-plane', expect: 'inconclusive', budget: { rays: 32, maxRays: 32 } },
];

/** The cut-boundary witness: production read within band beside the wall where the raw atlas is not. */
function partitionWitness(compared: ReturnType<typeof compareRun>) {
	const pick = (list: readonly Comparison[], id: string) => list.find((c) => c.queryId === id);
	const strips = ['porch-face-strip', 'open-face-strip'].map((id) => {
		const production = pick(compared.comparisons, id);
		const raw = pick(compared.rawAtlasDiagnostic.comparisons, id);
		return { queryId: id, reference: production?.reference.mean, production: production?.candidate.mean, rawAtlas: raw?.candidate.mean, productionError: production?.relativeError, rawAtlasError: raw?.relativeError };
	});
	const porch = strips[0]!;
	const ok = porch.productionError != null && porch.rawAtlasError != null && porch.productionError <= 0.1 && porch.rawAtlasError > 2 * porch.productionError;
	return { ok, strips };
}

async function qualify(root: string, flags: Record<string, string>) {
	const rows: Record<string, string | number | boolean | null>[] = [];
	const mitsuba = Boolean(REFERENCES.mitsuba.interpreter());
	const passDirs = new Map<string, string>();
	for (const entry of QUALIFICATION) {
		const variant = entry.variant ?? 'none';
		const tag = `${entry.fixture}--${entry.control ?? variant}${entry.revision === undefined ? '' : `--r${entry.revision}`}${entry.budget ? '--low-budget' : ''}`;
		const out = path.join(root, tag);
		const o = options({
			...flags,
			fixture: entry.fixture,
			edits: entry.edits ?? 'none',
			variant,
			...(entry.revision === undefined ? {} : { revision: String(entry.revision) }),
			...(entry.budget ? { budget: String(entry.budget.rays), 'max-rays': String(entry.budget.maxRays) } : {}),
			out,
		});
		const references: ReferenceName[] = ['python', ...(mitsuba && entry.mitsuba ? (['mitsuba'] as const) : [])];
		const notes: string[] = [];
		if (entry.control) {
			// Controls reuse a qualified run and change exactly one identity.
			const source = passDirs.get(`${entry.fixture}:${entry.edits ?? 'none'}`);
			if (!source) throw new Error(`control ${entry.control} needs a clean ${entry.fixture} run earlier in the plan`);
			rmSync(out, { recursive: true, force: true });
			cpSync(source, out, { recursive: true });
			const candidatePath = path.join(out, 'candidate.json');
			const candidate = readJson(candidatePath);
			if (entry.control === 'mismatched-epoch') {
				const other = readJson(path.join(out, 'revisions.json')).revisions.find((r: RevisionRecord) => r.sourceContentId !== candidate.epoch.sourceContentId);
				const epoch = { sourceContentId: other.sourceContentId, revisionId: other.revisionId };
				candidate.readings = candidate.readings.map((r: OpticalReading) => ({ ...r, epoch }));
				notes.push(`candidate readings relabelled to revision ${other.ordinal} (${other.step}); values unchanged`);
			} else if (entry.control === 'mismatched-quantity') {
				const target = candidate.readings.find((r: OpticalReading) => r.quantity === 'hemispherical-irradiance' && r.status === 'measured');
				candidate.readings = candidate.readings.map((r: OpticalReading) => (r === target ? { ...r, quantity: 'outgoing-radiance' } : r));
				notes.push(`${target.queryId}: hemispherical irradiance labelled outgoing radiance; values unchanged`);
			} else {
				const stale = readBytes(path.join(out, 'reference-python.json'));
				await runOnce({ ...o, out });
				writeFileSync(path.join(out, 'reference-python.json'), stale);
				notes.push('re-ran the candidate in a reused directory, then restored the previous run’s reference artifact');
			}
			if (entry.control !== 'stale-reference') writeFileSync(candidatePath, json(candidate));
		} else {
			const ran = await runOnce(o);
			if (ran.identity.length > 0) notes.push(`replay identity: ${ran.identity.join('; ')}`);
			for (const name of references) runReference(name, o);
		}
		const results = Object.fromEntries(references.map((name) => [name, compareRun(out, name)])) as Partial<Record<ReferenceName, ReturnType<typeof compareRun>>>;
		const closed = readJson(path.join(out, 'comparison-closed-form.json'));
		const cross = crossReferences(out, references);
		const python = results.python!;
		const pythonCodes = new Set([...codesOf(python), ...codesOf(closed)]);
		const gates = [python.gate, closed.gate, ...(results.mitsuba ? [results.mitsuba.gate] : [])];
		const outcome = gates.includes('fail') ? 'fail' : gates.includes('inconclusive') || !cross.agree ? 'inconclusive' : 'pass';
		const witness = entry.fixture === 'partition-plane' && entry.expect === 'pass' ? partitionWitness(python) : null;
		let ok: boolean;
		if (entry.expect === 'pass') ok = outcome === 'pass' && (witness?.ok ?? true);
		else if (entry.expect === 'inconclusive') ok = outcome === 'inconclusive' && python.gate === 'inconclusive' && pythonCodes.has('reference-precision-insufficient');
		else ok = entry.expect.every((code: string) => pythonCodes.has(code));
		// Detection must come from the intended diagnostic, not from a broken artifact on the way.
		const incidental = [...INCIDENTAL].filter((code) => (pythonCodes.has(code) || (results.mitsuba && codesOf(results.mitsuba).has(code))) && (typeof entry.expect === 'string' || !entry.expect.includes(code)));
		if (incidental.length > 0) {
			ok = false;
			notes.push(`incidental ${incidental.join(', ')}`);
		}
		let mitsubaOk: boolean | null = null;
		if (results.mitsuba && entry.mitsuba) {
			const codes = codesOf(results.mitsuba);
			mitsubaOk = entry.mitsuba === 'pass' ? results.mitsuba.gate === 'pass' : entry.mitsuba.every((code: string) => codes.has(code));
			ok &&= mitsubaOk;
		}
		const missing = typeof entry.expect === 'string' ? [] : entry.expect.filter((code) => !pythonCodes.has(code));
		rows.push({
			fixture: entry.fixture,
			edits: entry.edits ?? 'none',
			revision: entry.revision ?? 'last',
			case: entry.control ?? variant,
			expected: typeof entry.expect === 'string' ? entry.expect : `detect ${entry.expect.join('+')}`,
			outcome,
			ok,
			python: python.gate,
			closedForm: closed.gate,
			mitsuba: results.mitsuba?.gate ?? (entry.mitsuba ? 'not installed' : 'not applicable'),
			mitsubaExpected: entry.mitsuba === undefined ? null : typeof entry.mitsuba === 'string' ? entry.mitsuba : entry.mitsuba.join('+'),
			mitsubaOk,
			referencesAgree: cross.agree,
			witness: witness ? `${witness.ok ? 'ok' : 'FAILED'}: ${witness.strips.map((s) => `${s.queryId} ref ${s.reference?.toFixed(4)} production ${s.production?.toFixed(4)} raw-atlas ${s.rawAtlas?.toFixed(4)}`).join('; ')}` : null,
			codes: [...pythonCodes].sort().join(' '),
			missing: missing.join(' '),
			detail: [...notes, ...cross.disagreements.slice(0, 2), ...python.run.slice(0, 2).map((d) => `${d.code}: ${d.message}`), ...python.comparisons.filter((c) => c.verdict === 'fail' || c.verdict === 'inconclusive').slice(0, 2).map((c) => `${c.queryId}: ${c.diagnostics.map((d) => d.code).join(',')}`)].join(' | '),
		});
		const key = `${entry.fixture}:${entry.edits ?? 'none'}`;
		if (!entry.control && !entry.budget && variant === 'none' && !passDirs.has(key)) passDirs.set(key, out);
		console.log(`${pad(tag, 44)} expected ${pad(rows.at(-1)!.expected as string, 36)} → ${pad(outcome, 12)} mitsuba ${pad(String(rows.at(-1)!.mitsuba), 14)} ${ok ? 'OK' : 'UNEXPECTED'}`);
	}
	writeFileSync(path.join(root, 'qualification.csv'), csv(rows));
	writeFileSync(
		path.join(root, 'qualification.json'),
		json({ version: 'l0-qualification@2', head: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain', '--', '.']) !== '', mitsuba, rows }),
	);
	const unexpected = rows.filter((r) => !r.ok);
	console.log(unexpected.length === 0 ? `L0 qualification: all ${rows.length} cases as expected` : `L0 qualification: ${unexpected.length} unexpected`);
	return unexpected.length === 0 ? 0 : 1;
}

async function main(argv: readonly string[]) {
	const { command, flags } = parse(argv);
	const referenceName = (flags.reference ?? 'python') as ReferenceName;
	if (!(referenceName in REFERENCES)) throw new Error(`--reference: one of ${Object.keys(REFERENCES).join(', ')}`);
	if (command === 'run') {
		const o = options(flags);
		const result = await runOnce(o);
		console.log(`${o.fixture} [${o.variant}] → ${o.out}: run ${result.runId}, closed form ${gate(result.analyticComparison)}, replay identity ${result.identity.length === 0 ? 'ok' : result.identity.join('; ')}`);
		return 0;
	}
	if (command === 'reference') return runReference(referenceName, options(flags));
	if (command === 'compare') {
		const o = options(flags);
		const result = compareRun(o.out, referenceName);
		for (const d of result.run) console.log(`run: ${d.code}: ${d.message}`);
		for (const c of result.comparisons)
			console.log(`${pad(c.queryId, 26)} ${pad(c.role, 8)} ${pad(c.verdict, 12)} cand ${c.candidate.mean?.toFixed(4) ?? 'n/a'} ref ${c.reference.mean?.toFixed(4) ?? 'n/a'} ±${c.reference.halfWidth95?.toFixed(4) ?? 'n/a'} ${c.diagnostics.map((d) => d.code).join(', ')}`);
		console.log(`gate: ${result.gate}`);
		return result.gate === 'pass' ? 0 : 1;
	}
	if (command === 'read') {
		const o = options(flags);
		const vector = (name: string, text: string | undefined): Vec3 => {
			const v = (text ?? '').split(',').map(Number);
			if (v.length !== 3 || !v.every(Number.isFinite)) throw new Error(`--${name} needs x,y,z in metres (world frame)`);
			return v as unknown as Vec3;
		};
		const position = vector('position', flags.position);
		const normal = vector('normal', flags.normal ?? '0,1,0');
		const reader = flags.reader ?? 'production';
		if (reader !== 'production' && reader !== 'raw-atlas') throw new Error('--reader: production or raw-atlas');
		const fixture = await buildFixture(o.fixture);
		const records = await replay(fixture.project, EDIT_SEQUENCES[o.edits]!);
		const record = o.revision === 'last' ? records.at(-1)! : records[o.revision];
		if (!record) throw new Error(`--revision ${o.revision}: revisions 0..${records.length - 1}`);
		const world = await evaluateWorld(record.envelope, worldFault(o.variant));
		const field = candidateFields(world, candidateFault(o.variant))(fixture.sources);
		const hit = reader === 'production' ? readReceiver(field, position, normal) : readRawAtlas(field, position, normal);
		console.log(
			json({
				revision: record.ordinal,
				revisionId: record.revisionId,
				sourceContentId: record.sourceContentId,
				position,
				normal,
				reader,
				stage: 'incident-before-albedo',
				units: 'relative irradiance',
				...(hit ? { ...hit, luminance: LUMINANCE(hit.rgb) } : { rgb: null, status: 'unavailable', reason: 'no LF5 receiver at this position and side (not a physical zero)' }),
			}),
		);
		return hit ? 0 : 1;
	}
	if (command === 'qualify') {
		const root = path.resolve(flags.out ?? path.join(here, 'out', 'qualification'));
		mkdirSync(root, { recursive: true });
		const { out: _out, ...rest } = flags;
		return qualify(root, rest);
	}
	console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0]);
	return command === 'help' ? 0 : 1;
}

// Imported by the Laboratory test for its helpers; run only as a command.
if (!process.env.VITEST) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(error: unknown) => {
			console.error(error instanceof Error ? error.stack : error);
			process.exit(2);
		},
	);
}
