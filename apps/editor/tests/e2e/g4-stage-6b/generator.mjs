/** What a kept CPU reference is made by: a change of any of it makes the reference anew. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../../../../tools/qualification/qei.mjs';

const editor = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const repo = resolve(editor, '../..');
const req = createRequire(join(editor, 'package.json'));

/** Everything the reference is built from, by content: its modules, the engine and the packages. */
export async function generatorOf(entry) {
	const esbuild = createRequire(req.resolve('vite'))('esbuild');
	const { metafile } = await esbuild.build({
		entryPoints: [entry],
		absWorkingDir: repo,
		bundle: true,
		write: false,
		metafile: true,
		platform: 'node',
		format: 'esm',
		alias: { $lib: join(editor, 'src/lib') },
		loader: { '.wasm': 'file', '.bin': 'file' },
		outdir: tmpdir(),
		logLevel: 'error',
	});
	const files = Object.keys(metafile.inputs)
		.map((file) => file.replace(/\?.*$/, ''))
		.filter((file) => !file.includes('node_modules/'))
		.sort();
	return {
		files: Object.fromEntries(files.map((file) => [file, sha256(readFileSync(join(repo, file)))])),
		packages: sha256(readFileSync(join(repo, 'package-lock.json'))),
		node: process.version,
		arch: process.arch,
	};
}
