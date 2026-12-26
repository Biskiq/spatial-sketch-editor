// Private Vitest module graph. No files are staged into the editor.
import { svelteTestSetup } from '../../../../apps/editor/vitest.shared';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const editor = resolve('apps/editor');
const fixture = editor + '/tests/lib/render/g4/ws5-inventory/lab-fixture.ts';
const filter = editor + '/src/lib/render/transport/bounce-filter.ts';
const old = process.env.HISTORIC === '1';
export default {
	...svelteTestSetup,
	plugins: [
		{
			name: 'ws8-research',
			enforce: 'pre',
			resolveId(id: string, importer?: string) {
				if (id === 'previous-walk')
					return editor + '/src/lib/render/g4/forward-transport.ts?previous';
				if (
					importer?.endsWith('?previous') &&
					['./forward-surface-address', './forward-walk-handlers', './wavelength-lanes'].includes(
						id,
					)
				)
					return editor + '/src/lib/render/g4/' + id.slice(2) + '.ts?previous';
				if (id === 'lab-fixture') return fixture;
				if (id === 'lab-filter') return filter + '?lab';
			},
			load(id: string) {
				if (id.endsWith('?previous'))
					return execFileSync(
						'git',
						['show', '9b073a498:' + id.slice(process.cwd().length + 1, -9)],
						{ encoding: 'utf8' },
					);
				if (id === fixture)
					return readFileSync(process.env.DEV_DIR + '/bench/zz-fixtures.ts', 'utf8');
				if (old && /\/render\/transport\/(vertex|context)\.ts$/.test(id))
					return execFileSync('git', ['show', 'fcbf65c22:' + id.slice(process.cwd().length + 1)], {
						encoding: 'utf8',
					});
				if (id === filter + '?lab')
					return readFileSync(filter, 'utf8')
						.replace('MIN_SPREAD_PIXELS * apart', '(globalThis.labPx ?? 2) * apart')
						.replace('MIN_SPREAD,', 'globalThis.labM ?? MIN_SPREAD,')
						.replace('REACH_SHARE * n', '(globalThis.labReach ?? REACH_SHARE) * n');
			},
		},
		...svelteTestSetup.plugins,
	],
	test: {
		include: [
			'broad-research/constructive-optics/g4-transport-experiments/ws8-integrals/*.probe.ts',
		],
		testTimeout: 1200000,
		pool: 'forks',
		fileParallelism: false,
	},
};
