/**
 * L0 · Light Laboratory command.
 *
 *   npm run lab:l0 -- run --fixture sealed-room --edits none --variant none \
 *       --budget 1024 --seed 11,23,37,51 --backend node-cpu --out <dir>
 *   npm run lab:l0 -- reference --out <dir>          # offline Python reference on <dir>/world.json
 *   npm run lab:l0 -- compare --out <dir>            # LF5 rules: candidate vs reference
 *   npm run lab:l0 -- read --fixture lf1-study --position 5.2,0,1.7 --normal 0,1,0
 *   npm run lab:l0 -- qualify --out <dir>            # every control and deliberate error
 *
 * `--budget` is the reference ray count per point per seed; the candidate's
 * quadrature is fixed by LF5. `--backend` names the candidate backend; only
 * `node-cpu` (the production LF5 CPU kernels in Node) exists today.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVISION } from 'three';
import { compareReadings, gate, type Comparison } from './compare';
import { EXPORT_FAULTS, exportWorld, type ExportFault } from './export';
import { buildFixture, FIXTURE_IDS, sha256, type Fixture, type FixtureId } from './fixtures';
import { readQuery, readReceiver, runCandidate, type CandidateFault } from './producer';
import { footprintPoints, OPTICAL_READING_VERSION, validateReading, type OpticalReading, type Rgb, type Vec3 } from './query';
import { beautyPng, csv, DISPLAY_RECIPE, encodeRaw } from './raw';
import { EDIT_SEQUENCES, replay, replayIdentityIssues, type RevisionRecord } from './replay';
import { evaluateWorld, type WorldFault } from './world';

const here = path.dirname(fileURLToPath(import.meta.url));
const REFERENCE = path.join(here, 'reference', 'l0_reference.py');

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
] as const;
export type Variant = (typeof VARIANTS)[number];

type Options = {
	fixture: FixtureId;
	edits: string;
	variant: Variant;
	budget: number;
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

function options(flags: Record<string, string>): Options {
	const fixture = (flags.fixture ?? 'sealed-room') as FixtureId;
	if (!FIXTURE_IDS.includes(fixture)) throw new Error(`--fixture: one of ${FIXTURE_IDS.join(', ')}`);
	const edits = flags.edits ?? 'none';
	if (!(edits in EDIT_SEQUENCES)) throw new Error(`--edits: one of ${Object.keys(EDIT_SEQUENCES).join(', ')}`);
	const variant = (flags.variant ?? 'none') as Variant;
	if (!VARIANTS.includes(variant)) throw new Error(`--variant: one of ${VARIANTS.join(', ')}`);
	const backend = flags.backend ?? 'node-cpu';
	if (backend !== 'node-cpu') throw new Error(`--backend ${backend}: only node-cpu is implemented; later producers attach their own`);
	const seeds = (flags.seed ?? '11,23,37,51').split(',').map(Number);
	if (seeds.length < 4 || seeds.some((s) => !Number.isInteger(s))) throw new Error('--seed: at least four integer seeds');
	const budget = Number(flags.budget ?? 1024);
	if (!Number.isInteger(budget) || budget < 64) throw new Error('--budget: an integer ≥ 64');
	return { fixture, edits, variant, budget, seeds, backend, out: path.resolve(flags.out ?? path.join(here, 'out', `${fixture}-${variant}`)) };
}

const worldFault = (v: Variant): WorldFault => (v === 'world-z-up' ? 'z-up' : v === 'world-centimetres' ? 'centimetres' : 'none');
const candidateFault = (v: Variant): CandidateFault =>
	v === 'candidate-duplicate-source' ? 'duplicate-source' : v === 'candidate-radiometric-scale-pi' ? 'radiometric-scale-pi' : 'none';
const exportFault = (v: Variant): ExportFault => (v.startsWith('export-') ? (v.slice(7) as ExportFault) : 'none');

const json = (value: unknown) => JSON.stringify(value, null, 1) + '\n';

function git(args: string[]): string {
	try {
		return execFileSync('git', args, { cwd: here, encoding: 'utf8' }).trim();
	} catch {
		return 'unknown';
	}
}

/** Closed-form readings as an independent reference with zero uncertainty. */
export function analyticReadings(fixture: Fixture, epoch: OpticalReading['epoch']): OpticalReading[] {
	return fixture.queries.flatMap((query) => {
		const expectation = fixture.expectations[query.id];
		if (!expectation) return [];
		const v = expectation.value;
		return [
			{
				version: OPTICAL_READING_VERSION,
				queryId: query.id,
				producer: 'l0-closed-form',
				epoch,
				units: { quantity: 'relative', calibration: 'relative', sourceScale: 1 },
				stage: query.quantity === 'outgoing-radiance' ? 'outgoing-after-declared-albedo' : 'incident-before-albedo',
				footprint: { kind: query.footprint.kind, areaM2: 0, points: footprintPoints(query.footprint).length, angular: 'hemisphere', time: 'static' },
				pathClasses: query.pathClasses,
				coverage: { supported: 1, unsupportedParticipants: [] },
				estimator: { name: 'closed-form', version: expectation.derivation, deterministic: true, samplesPerPoint: 1, replicates: 1, seeds: [], halfWidth95: 0 },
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

async function runOnce(o: Options) {
	const started = performance.now();
	mkdirSync(o.out, { recursive: true });
	const fixture = await buildFixture(o.fixture);
	const records = await replay(fixture.project, EDIT_SEQUENCES[o.edits]!);
	const identity = replayIdentityIssues(records);
	const wf = worldFault(o.variant);
	const cf = candidateFault(o.variant);
	const series: Record<string, string | number | boolean | null>[] = [];
	type Evaluated = { record: RevisionRecord; readings: OpticalReading[]; points: Record<string, number[]>; raw: number[]; world: Awaited<ReturnType<typeof evaluateWorld>>; field: ReturnType<typeof runCandidate> };
	let last = null as Evaluated | null;
	const evaluated = new Map<string, Evaluated>();
	for (const record of records) {
		// Revisions with equal content share one evaluation (cold first, then warm).
		const cached = evaluated.get(record.sourceContentId);
		const world = cached?.world ?? (await evaluateWorld(record.envelope, wf));
		const field = cached?.field ?? runCandidate(world, fixture.sources, cf);
		const epoch = { sourceContentId: record.sourceContentId, revisionId: record.revisionId };
		const readings: OpticalReading[] = [];
		const points: Record<string, number[]> = {};
		const raw: number[] = [];
		for (const [qi, query] of fixture.queries.entries()) {
			const { reading, points: values } = readQuery(field, world, query, epoch, cf);
			const relabelled: OpticalReading =
				o.variant === 'reading-relabel-lux' ? { ...reading, units: { ...reading.units, quantity: 'lx' } } : reading;
			readings.push(relabelled);
			const positions = footprintPoints(query.footprint);
			points[query.id] = positions.map((_, i) => 0.2126 * values[3 * i]! + 0.7152 * values[3 * i + 1]! + 0.0722 * values[3 * i + 2]!);
			for (const [pi, position] of positions.entries()) raw.push(qi, pi, ...position, ...query.side, values[3 * pi]!, values[3 * pi + 1]!, values[3 * pi + 2]!);
			series.push({
				ordinal: record.ordinal,
				step: record.step,
				revisionId: record.revisionId,
				sourceContentId: record.sourceContentId,
				state: cached ? 'warm' : 'cold',
				queryId: query.id,
				role: query.role,
				mean: relabelled.mean,
				median: relabelled.median,
				p95: relabelled.p95,
				coverage: relabelled.coverage.supported,
				visibilitySeconds: cached ? 0 : field.seconds.visibility,
				integrationSeconds: cached ? 0 : field.seconds.integration,
			});
		}
		last = { record, readings, points, raw, world, field };
		if (!cached) evaluated.set(record.sourceContentId, last);
	}
	if (last === null) throw new Error('no revision');
	const epoch = { sourceContentId: last.record.sourceContentId, revisionId: last.record.revisionId };
	const ef = exportFault(o.variant);
	const exported = exportWorld({ fixture, envelope: last.record.envelope, world: last.world, epoch, file: 'world.f32', fault: ef });
	writeFileSync(path.join(o.out, 'world.json'), json(exported.header));
	writeFileSync(path.join(o.out, 'world.f32'), exported.triangles);
	writeFileSync(path.join(o.out, 'candidate-readings.json'), json(last.readings));
	writeFileSync(path.join(o.out, 'candidate-points.json'), JSON.stringify(last.points) + '\n');
	writeFileSync(
		path.join(o.out, 'candidate-points.f32'),
		encodeRaw(
			{
				version: 'l0-raw-f32@1',
				shape: [last.raw.length / 11, 11],
				components: ['query', 'point', 'x', 'y', 'z', 'nx', 'ny', 'nz', 'r', 'g', 'b'],
				quantity: 'hemispherical-irradiance (outgoing-radiance rows follow their query)',
				units: 'relative',
				frame: 'world-m-y-up-right-handed',
				stage: 'incident-before-albedo',
				queries: fixture.queries.map((q) => q.id),
			},
			Float32Array.from(last.raw),
		),
	);
	writeFileSync(path.join(o.out, 'timeseries.csv'), csv(series));
	writeFileSync(
		path.join(o.out, 'revisions.json'),
		json({ version: 'l0-replay@1', edits: o.edits, identityIssues: identity, revisions: records.map(({ envelope: _e, ...r }) => r) }),
	);
	const analytic = analyticReadings(fixture, epoch);
	const analyticComparison = compareReadings({ fixture: { queries: fixture.queries.filter((q) => fixture.expectations[q.id]), normalizers: fixture.normalizers }, candidate: last.readings, reference: analytic });
	writeFileSync(path.join(o.out, 'analytic-comparison.json'), json({ gate: gate(analyticComparison), comparisons: analyticComparison }));
	// Presentation only: a plan map of up-facing irradiance at the first up-facing query's height.
	const floor = fixture.queries.find((q) => q.side[1] > 0.999)!;
	const y = floor.footprint.kind === 'point' ? floor.footprint.position[1] : floor.footprint.center[1];
	const boxes = fixture.control.boxes;
	const [x0, z0] = [Math.min(...boxes.map((b) => b.min[0])), Math.min(...boxes.map((b) => b.min[2]))];
	const [x1, z1] = [Math.max(...boxes.map((b) => b.max[0])), Math.max(...boxes.map((b) => b.max[2]))];
	const W = 160;
	const H = Math.max(16, Math.round((W * (z1 - z0)) / Math.max(1e-6, x1 - x0)));
	const image = new Float32Array(3 * W * H);
	for (let j = 0; j < H; j++)
		for (let i = 0; i < W; i++) {
			const p: Vec3 = [x0 + ((i + 0.5) / W) * (x1 - x0), y, z0 + ((j + 0.5) / H) * (z1 - z0)];
			const hit = readReceiver(last.field, p, [0, 1, 0]);
			if (hit) image.set(hit.rgb, 3 * (j * W + i));
		}
	writeFileSync(path.join(o.out, 'beauty.png'), beautyPng(W, H, image));
	writeFileSync(path.join(o.out, 'display-recipe.json'), json({ ...DISPLAY_RECIPE, view: `plan, up-facing irradiance at y = ${y} m, x ${x0}..${x1}, z ${z0}..${z1}, ${W} × ${H}` }));
	const manifest = {
		version: 'l0-run@1',
		command: ['run', '--fixture', o.fixture, '--edits', o.edits, '--variant', o.variant, '--budget', String(o.budget), '--seed', o.seeds.join(','), '--backend', o.backend],
		fixture: { id: fixture.id, recipe: fixture.recipe, description: fixture.description, licenses: fixture.licenses },
		edits: o.edits,
		variant: o.variant,
		faults: { world: wf, candidate: cf, export: ef },
		budget: o.budget,
		seeds: o.seeds,
		backend: o.backend,
		candidate: { producer: 'lf5-surface-skylight', modules: ['surface-meshes', 'surface-layout', 'surface-field'], state: 'cold per distinct content, warm reuse for repeated content' },
		renderer: { three: REVISION, node: process.version, platform: `${process.platform}-${process.arch}` },
		repository: { head: git(['rev-parse', 'HEAD']), dirty: git(['status', '--porcelain']) !== '' },
		sources: fixture.sources,
		cameras: exported.header.cameras,
		unsupported: last.world.unsupported,
		substitutions: last.world.substitutions,
		finalEpoch: epoch,
		worldSha256: sha256(exported.triangles),
		seconds: (performance.now() - started) / 1000,
	};
	writeFileSync(path.join(o.out, 'manifest.json'), json(manifest));
	return { fixture, identity, analyticComparison, readings: last.readings };
}

function runReference(out: string, budget: number, seeds: readonly number[]): number {
	const python = process.env.L0_PYTHON ?? 'python3';
	const result = spawnSync(python, ['-I', REFERENCE, path.join(out, 'world.json'), '--out', out, '--rays', String(budget), '--seeds', seeds.join(',')], { encoding: 'utf8' });
	if (result.error) throw new Error(`reference: ${result.error.message} (set L0_PYTHON to a Python ≥ 3.9)`);
	process.stdout.write(result.stdout);
	process.stderr.write(result.stderr);
	return result.status ?? 1;
}

function compareRun(out: string): { gate: string; comparisons: Comparison[] } {
	const read = (name: string) => JSON.parse(readFileSync(path.join(out, name), 'utf8'));
	const header = read('world.json');
	const comparisons = compareReadings({
		fixture: { queries: header.queries, normalizers: header.normalizers },
		candidate: read('candidate-readings.json'),
		reference: read('reference-readings.json'),
		candidatePoints: read('candidate-points.json'),
		referencePoints: read('reference-points.json'),
	});
	const result = { version: 'l0-comparison@1', gate: gate(comparisons), comparisons };
	writeFileSync(path.join(out, 'comparison.json'), json(result));
	return result;
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));

async function qualify(root: string, flags: Record<string, string>) {
	const rows: Record<string, string | number | boolean | null>[] = [];
	const plan: { fixture: FixtureId; edits: string; variant: Variant; expect: 'pass' | 'detect' }[] = [
		{ fixture: 'furnace-plane', edits: 'none', variant: 'none', expect: 'pass' },
		{ fixture: 'sealed-room', edits: 'none', variant: 'none', expect: 'pass' },
		{ fixture: 'lf1-study', edits: 'study-l0', variant: 'none', expect: 'pass' },
		...(['world-z-up', 'world-centimetres', 'candidate-duplicate-source', 'candidate-radiometric-scale-pi', 'reading-relabel-lux'] as const).map(
			(variant) => ({ fixture: 'sealed-room' as const, edits: 'none', variant, expect: 'detect' as const }),
		),
		...EXPORT_FAULTS.map((fault) => ({ fixture: 'sealed-room' as const, edits: 'none', variant: `export-${fault}` as Variant, expect: 'detect' as const })),
		{ fixture: 'furnace-plane', edits: 'none', variant: 'candidate-duplicate-source', expect: 'detect' },
		{ fixture: 'furnace-plane', edits: 'none', variant: 'export-duplicate-source', expect: 'detect' },
	];
	for (const entry of plan) {
		const o = options({ ...flags, fixture: entry.fixture, edits: entry.edits, variant: entry.variant, out: path.join(root, `${entry.fixture}--${entry.variant}`) });
		const ran = await runOnce(o);
		const referenceStatus = runReference(o.out, o.budget, o.seeds);
		const compared = compareRun(o.out);
		const audit = JSON.parse(readFileSync(path.join(o.out, 'audit.json'), 'utf8'));
		const analyticGate = gate(ran.analyticComparison);
		const invalid = ran.readings.flatMap((r) => validateReading(r).map((i) => `${r.queryId}: ${i.message}`));
		const failures = [
			...(compared.gate === 'pass' ? [] : [`candidate vs reference: ${compared.gate}`]),
			...(analyticGate === 'pass' ? [] : [`candidate vs closed form: ${analyticGate}`]),
			...(referenceStatus === 0 ? [] : ['reference audit/closed form failed']),
			...(ran.identity.length === 0 ? [] : ['replay identity']),
			...(invalid.length === 0 ? [] : ['reading refused']),
		];
		const outcome = failures.length === 0 ? 'pass' : 'detected';
		const ok = entry.expect === 'pass' ? outcome === 'pass' : outcome === 'detected';
		rows.push({
			fixture: entry.fixture,
			edits: entry.edits,
			variant: entry.variant,
			expected: entry.expect,
			outcome,
			ok,
			candidateVsReference: compared.gate,
			candidateVsClosedForm: analyticGate,
			referenceAudit: audit.verdict,
			replayIdentity: ran.identity.length === 0,
			readingValidation: invalid.length === 0 ? 'valid' : invalid[0]!,
			detail: [...failures, ...audit.issues.slice(0, 2), ...compared.comparisons.filter((c) => c.verdict === 'fail').slice(0, 2).map((c) => `${c.queryId}: ${c.reasons[0]}`)].join(' | '),
		});
		console.log(`${pad(entry.fixture, 14)} ${pad(entry.variant, 32)} expected ${pad(entry.expect, 6)} → ${pad(outcome, 8)} ${ok ? 'OK' : 'UNEXPECTED'}`);
	}
	writeFileSync(path.join(root, 'qualification.csv'), csv(rows));
	writeFileSync(path.join(root, 'qualification.json'), json({ version: 'l0-qualification@1', head: git(['rev-parse', 'HEAD']), rows }));
	const unexpected = rows.filter((r) => !r.ok);
	console.log(unexpected.length === 0 ? `L0 qualification: all ${rows.length} cases as expected` : `L0 qualification: ${unexpected.length} unexpected`);
	return unexpected.length === 0 ? 0 : 1;
}

async function main(argv: readonly string[]) {
	const { command, flags } = parse(argv);
	if (command === 'run') {
		const o = options(flags);
		const result = await runOnce(o);
		console.log(`${o.fixture} [${o.variant}] → ${o.out}: closed form ${gate(result.analyticComparison)}, replay identity ${result.identity.length === 0 ? 'ok' : result.identity.join('; ')}`);
		return 0;
	}
	if (command === 'reference') {
		const o = options(flags);
		return runReference(o.out, o.budget, o.seeds);
	}
	if (command === 'compare') {
		const o = options(flags);
		const result = compareRun(o.out);
		for (const c of result.comparisons) console.log(`${pad(c.queryId, 26)} ${pad(c.role, 8)} ${pad(c.verdict, 12)} cand ${c.candidate.mean.toFixed(4)} ref ${c.reference.mean.toFixed(4)} ±${c.reference.halfWidth95.toFixed(4)} ${c.reasons.join('; ')}`);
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
		const fixture = await buildFixture(o.fixture);
		const records = await replay(fixture.project, EDIT_SEQUENCES[o.edits]!);
		const record = records.at(-1)!;
		const world = await evaluateWorld(record.envelope, worldFault(o.variant));
		const field = runCandidate(world, fixture.sources, candidateFault(o.variant));
		const hit = readReceiver(field, position, normal);
		console.log(json({ revisionId: record.revisionId, sourceContentId: record.sourceContentId, position, normal, stage: 'incident-before-albedo', units: 'relative irradiance', ...(hit ?? { rgb: null, chart: null, coverage: 'no receiving chart at this position and side' }) }));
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
