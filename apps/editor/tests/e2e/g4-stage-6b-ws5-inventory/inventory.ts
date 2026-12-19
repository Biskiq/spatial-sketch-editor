/**
 * G4 Stage 6b · WS5-inventory runner.
 *
 * Usage (from apps/editor):
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
 *     ../../node_modules/.bin/vite-node --config vitest.config.ts \
 *     tests/e2e/g4-stage-6b-ws5-inventory/inventory.ts <out.json> \
 *     [--scenes=cabinet,hall,grand-hall,exhibition-full,exhibition-no-dielectric] \
 *     [--cycles=5] [--skip-production]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as os from 'node:os';
import {
	measureProduction,
	measureReceiverBuild,
	measureRepeatedBuilds,
	requireGc,
	settleHeap,
	type ReceiverBuildConfig,
	type ReceiverBuildMeasurement,
	type ProductionMeasurement,
} from '../../lib/render/g4/ws5-inventory/measure';
import {
	buildCabinet,
	buildExhibitionFull,
	buildExhibitionNoDielectric,
	buildGrandHall,
	buildHall,
	type InventoryScene,
	type ProductionFixture,
} from '../../lib/render/g4/ws5-inventory/fixtures';

const ALL_SCENES: readonly InventoryScene[] = [
	'cabinet',
	'hall',
	'grand-hall',
	'exhibition-full',
	'exhibition-no-dielectric',
];

const PATCH = 0.5;
const MAX_LEAVES = 8192;

function config(
	label: string,
	cellSizeM: number,
	options: { maxLeaves?: number | null; production?: boolean } = {},
): ReceiverBuildConfig {
	return {
		label,
		patchSizeM: PATCH,
		cellSizeM,
		maxLeaves: options.maxLeaves === undefined ? MAX_LEAVES : options.maxLeaves,
		production: options.production ?? true,
	};
}

const RECEIVER_CONFIGS: Record<InventoryScene, readonly ReceiverBuildConfig[]> = {
	cabinet: [
		config('cabinet-production-0.125m', 0.125, { production: true }),
		config('cabinet-ws6-0.03125m', 0.03125, { maxLeaves: null, production: false }),
	],
	hall: [
		config('hall-budget-0.125m', 0.125),
		config('hall-production-0.25m', 0.25, { production: true }),
		config('hall-unconstrained-0.125m', 0.125, { maxLeaves: null, production: false }),
	],
	'grand-hall': [
		config('grand-hall-budget-0.125m', 0.125),
		config('grand-hall-budget-0.25m', 0.25),
		config('grand-hall-budget-0.5m', 0.5),
		config('grand-hall-unconstrained-0.5m', 0.5, { maxLeaves: null, production: false }),
		config('grand-hall-unconstrained-0.25m', 0.25, { maxLeaves: null, production: false }),
	],
	'exhibition-full': [
		config('exhibition-budget-0.125m', 0.125),
		config('exhibition-budget-0.25m', 0.25),
		config('exhibition-production-0.5m', 0.5, { production: true }),
		config('exhibition-unconstrained-0.125m', 0.125, { maxLeaves: null, production: false }),
	],
	'exhibition-no-dielectric': [
		config('exhibition-nd-budget-0.125m', 0.125),
		config('exhibition-nd-budget-0.25m', 0.25),
		config('exhibition-nd-production-0.5m', 0.5, { production: true }),
		config('exhibition-nd-unconstrained-0.125m', 0.125, { maxLeaves: null, production: false }),
	],
};

const REPEAT_CONFIG: Record<InventoryScene, ReceiverBuildConfig> = {
	cabinet: config('cabinet-production-0.125m', 0.125, { production: true }),
	hall: config('hall-production-0.25m', 0.25, { production: true }),
	'grand-hall': config('grand-hall-unconstrained-0.5m', 0.5, { maxLeaves: null, production: false }),
	'exhibition-full': config('exhibition-production-0.5m', 0.5, { production: true }),
	'exhibition-no-dielectric': config('exhibition-nd-production-0.5m', 0.5, { production: true }),
};

async function buildFixture(scene: InventoryScene): Promise<ProductionFixture> {
	switch (scene) {
		case 'cabinet':
			return buildCabinet();
		case 'hall':
			return buildHall(3);
		case 'grand-hall':
			return buildGrandHall();
		case 'exhibition-full':
			return buildExhibitionFull();
		case 'exhibition-no-dielectric':
			return buildExhibitionNoDielectric();
	}
}

function git(args: readonly string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

function parseArgs(argv: readonly string[]): {
	outFile: string;
	scenes: readonly InventoryScene[];
	cycles: number;
	skipProduction: boolean;
} {
	const positional = argv.filter((arg) => !arg.startsWith('--'));
	const flag = (name: string): string | undefined =>
		argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
	const scenesArg = flag('scenes');
	const scenes = scenesArg
		? scenesArg.split(',').map((entry) => entry.trim() as InventoryScene)
		: [...ALL_SCENES];
	for (const scene of scenes) {
		if (!ALL_SCENES.includes(scene)) throw new Error(`Unknown inventory scene: ${scene}`);
	}
	const outFile = resolve(positional[0] ?? 'docs/qa/g4-stage-6b/ws5-inventory/inventory.json');
	const cycles = Number(flag('cycles') ?? 5);
	if (!Number.isInteger(cycles) || cycles < 1 || cycles > 20) throw new Error('Invalid --cycles');
	return { outFile, scenes, cycles, skipProduction: argv.includes('--skip-production') };
}

async function main(): Promise<void> {
	const args = parseArgs(process.argv.slice(2));
	const gc = requireGc();
	const commit = process.env.WS5_GIT_COMMIT ?? git(['rev-parse', 'HEAD']);
	const branch = process.env.WS5_GIT_BRANCH ?? git(['branch', '--show-current']);
	const dirty = git(['status', '--porcelain', '--untracked-files=no']);
	const report: Record<string, unknown> = {
		contract: 'g4-stage-6b-ws5-inventory/v1',
		generatedAt: new Date().toISOString(),
		provenance: {
			commit,
			branch,
			trackedSourceDirty: dirty === null ? null : dirty.length > 0,
			command: 'NODE_OPTIONS=--expose-gc --max-old-space-size=6144 vite-node --config vitest.config.ts tests/e2e/g4-stage-6b-ws5-inventory/inventory.ts',
		},
		runtime: {
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			cpu: os.cpus()[0]?.model ?? null,
			cpus: os.cpus().length,
			totalMemoryBytes: os.totalmem(),
		},
		measurementNotes: {
			physical:
				'Forced-GC heapUsed deltas around named allocations. D1 and G4 production stages also report ArrayBuffer storage separately because typed-array storage is not part of V8 heapUsed. postBuildNoGc/postRunNoGc are heap immediately after an operation before GC (uncollected garbage included), not RSS or V8 heap peak.',
			accounted:
				'Mesh estimatedBytes is the production estimator. D1 and G4 ledger figures come from the production memory reports; per-leaf figures are observed heap deltas.',
			serialization:
				'v8.serialize byte lengths and structuredClone timings measure the payload form; traceTransfer reproduces the producer modeled transfer count (typed bytes + JSON text).',
			fixtures:
				'Headless production CPU path (OpticalScene, D1 host, caustic producer) on the four qualification scenes. Grand Hall/Exhibition use a 45 degree distant sun for headless isolation; mounted WS0 Exhibition telemetry is a separate evidence file.',
		},
		scenes: {},
	};

	for (const scene of args.scenes) {
		process.stderr.write(`[ws5-inventory] ${scene}: fixture\n`);
		let fixture = await buildFixture(scene);
		settleHeap(gc);
		const receivers: ReceiverBuildMeasurement[] = [];
		for (const receiverConfig of RECEIVER_CONFIGS[scene]) {
			process.stderr.write(`[ws5-inventory] ${scene}: receiver ${receiverConfig.label}\n`);
			const before = settleHeap(gc);
			const measured = measureReceiverBuild(fixture.scene, receiverConfig, gc);
			const releaseDeltaBytes = settleHeap(gc) - before;
			const measuredWithRelease = { ...measured, releaseDeltaBytes };
			receivers.push(measuredWithRelease);
			process.stderr.write(
				`[ws5-inventory] ${scene}: receiver ${receiverConfig.label} ${measured.ok ? `${measured.leaves} leaves, ${(Number(measured.retainedAllBytes) / 1048576).toFixed(2)} MiB` : measured.reason} (release delta ${(releaseDeltaBytes / 1048576).toFixed(2)} MiB)\n`,
			);
		}
		process.stderr.write(`[ws5-inventory] ${scene}: repeated receiver builds ×${args.cycles}\n`);
		const repeated = measureRepeatedBuilds(fixture.scene, REPEAT_CONFIG[scene], args.cycles, gc);
		let production: ProductionMeasurement | null = null;
		if (!args.skipProduction) {
			process.stderr.write(`[ws5-inventory] ${scene}: production D1 + caustic\n`);
			production = await measureProduction(fixture);
			process.stderr.write(
				`[ws5-inventory] ${scene}: production caustic=${production.caustic.status}${production.caustic.reason ? `/${production.caustic.reason}` : ''} (${production.caustic.ms.toFixed(0)} ms), D1 ${production.d1.ms.toFixed(0)} ms\n`,
			);
		}
		(report.scenes as Record<string, unknown>)[scene] = {
			note: fixture.note,
			receivers,
			repeatedBuilds: repeated,
			production,
		};
		fixture = null as unknown as ProductionFixture;
		settleHeap(gc);
	}

	mkdirSync(dirname(args.outFile), { recursive: true });
	writeFileSync(args.outFile, `${JSON.stringify(report, null, 2)}\n`);
	process.stderr.write(`[ws5-inventory] wrote ${args.outFile}\n`);
}

await main();
