const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildSync } = require('esbuild');

const root = path.resolve(__dirname, '../../../..');
const text = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const bundle = (entry, platform = 'browser') =>
	buildSync({
		absWorkingDir: __dirname,
		entryPoints: [entry],
		bundle: true,
		write: false,
		minify: true,
        // The optical BVH entry also has a lazy GPU import. Keep the CPU
        // constructors initialized in this single-file worker bundle.
        ignoreAnnotations: entry === 'worker.js' || entry === 'check.js',
		// Emit escaped strings for multiline shader sources in the offline file.
		supported: { 'template-literal': false },
		platform,
		legalComments: 'inline',
		alias: { $lib: path.join(root, 'apps/editor/src/lib') },
		define: { 'import.meta.env.DEV': 'false' },
		format: 'iife',
	}).outputFiles[0].text;

function run(entry) {
	return execFileSync(process.execPath, ['--input-type=commonjs', '-'], {
		input: bundle(entry, 'node'),
		encoding: 'utf8',
	});
}

const html = fs.readFileSync(path.join(__dirname, 'frame.html'), 'utf8')
	.replace('STYLE', () => fs.readFileSync(path.join(__dirname, 'skin.css'), 'utf8'))
	.replace('SPRITE', () => text('docs/design-system/icons/icons.svg'))
	.replace('LF_WORKER', () => bundle('worker.js').replaceAll('</script', '<\\/script'))
    .replace('BUNDLE', () => bundle('app.js').replaceAll('</script', '<\\/script'))
	.replace('LICENSES', () => ['three','biskiq-optics-bvh','earcut','robust-predicates'].map(pkg => text('node_modules/'+pkg+'/LICENSE')).join('\n') +
		text('node_modules/astronomy-engine/esm/astronomy.js').split('*/')[0].slice(2));

for (const [file, content] of [['index.html', html], ['comparison.svg', run('comparison.js')]]) {
	const target = path.join(__dirname, '..', file);
	if (process.argv.includes('--check')) {
		if (content !== fs.readFileSync(target, 'utf8')) throw new Error('Rebuild ' + file);
	} else {
		fs.writeFileSync(target, content);
	}
}
process.stdout.write(run('check.js'));
