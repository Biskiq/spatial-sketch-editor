#!/usr/bin/env node
/**
 * Copy the pinned CI service images into this repository's GHCR namespace.
 *
 * `image-mirrors.json` is the only input. Images are addressed by the upstream
 * index digest and copied with digests preserved, so the mirror is byte-identical
 * to upstream: every platform and every upstream attestation manifest included.
 * An image that is already mirrored is verified without contacting upstream.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MANIFEST_URL = new URL('./image-mirrors.json', import.meta.url);
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const REPOSITORY = /^[a-z0-9.-]+\.[a-z]+(?:\/[a-z0-9._-]+)+$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MIRROR_NAMESPACE = 'ghcr.io/biskiq/spatial-sketch-editor/';

export function readImages(text = readFileSync(MANIFEST_URL, 'utf8')) {
	const { images } = JSON.parse(text);
	if (!Array.isArray(images) || images.length === 0) throw new Error('no images are declared');
	for (const image of images) {
		const label = image.name ?? 'unnamed image';
		if (!DIGEST.test(image.digest)) throw new Error(`${label}: digest must be a full sha256`);
		if (!VERSION.test(image.version)) throw new Error(`${label}: invalid version`);
		if (!REPOSITORY.test(image.mirror) || !image.mirror.startsWith(MIRROR_NAMESPACE)) {
			throw new Error(`${label}: mirror must be inside ${MIRROR_NAMESPACE}`);
		}
		if (!Array.isArray(image.upstreams) || image.upstreams.length === 0) {
			throw new Error(`${label}: at least one upstream is required`);
		}
		for (const upstream of image.upstreams) {
			if (!REPOSITORY.test(upstream)) {
				throw new Error(`${label}: upstream ${upstream} must be a repository without a tag`);
			}
		}
	}
	return images;
}

/** The reference workflows must use. */
export function pinnedReference(image) {
	return `${image.mirror}@${image.digest}`;
}

/** Unique per digest, so an update never moves a tag an open branch relies on. */
export function mirrorTag(image) {
	return `${image.version}-${image.digest.slice('sha256:'.length, 'sha256:'.length + 12)}`;
}

function skopeo(args, options = {}) {
	const result = spawnSync('skopeo', args, { maxBuffer: 32 * 1024 * 1024, ...options });
	if (result.error) throw new Error(`skopeo could not run: ${result.error.message}`);
	return result;
}

/** Null when the mirror serves the pinned index and its linux/amd64 image, else why not. */
function mirrorProblem(image, run) {
	const reference = `docker://${pinnedReference(image)}`;
	const reason = (result) => String(result.stderr ?? '').trim() || `skopeo exit ${result.status}`;
	const raw = run(['inspect', '--retry-times=3', '--raw', reference]);
	if (raw.status !== 0) return reason(raw);
	const digest = `sha256:${createHash('sha256').update(raw.stdout).digest('hex')}`;
	if (digest !== image.digest) return `the index hashes to ${digest}`;
	const platform = ['--override-os=linux', '--override-arch=amd64'];
	const config = run(['inspect', '--retry-times=3', '--config', ...platform, reference]);
	return config.status === 0 ? null : reason(config);
}

export function mirrorImage(image, run = skopeo, log = console.log) {
	const missing = mirrorProblem(image, run);
	if (missing === null) {
		log(`${image.name}: already mirrored at ${pinnedReference(image)}`);
		return 'already mirrored';
	}
	log(`${image.name}: not mirrored yet (${missing})`);
	for (const upstream of image.upstreams) {
		log(`${image.name}: copying ${upstream}@${image.digest}`);
		const copy = run(
			[
				'copy',
				'--all',
				'--preserve-digests',
				'--retry-times=3',
				`docker://${upstream}@${image.digest}`,
				`docker://${image.mirror}:${mirrorTag(image)}`,
			],
			{ stdio: 'inherit' },
		);
		if (copy.status !== 0) {
			log(`::warning::${image.name}: copy from ${upstream} failed; trying the next upstream`);
			continue;
		}
		const problem = mirrorProblem(image, run);
		if (problem !== null) {
			throw new Error(`${image.name}: the mirror does not serve ${image.digest}: ${problem}`);
		}
		return `copied from ${upstream}`;
	}
	throw new Error(`${image.name}: no upstream could supply ${image.digest}`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	try {
		const rows = readImages().map((image) => {
			const outcome = mirrorImage(image);
			return `| ${image.name} ${image.version} | \`${pinnedReference(image)}\` | \`${mirrorTag(image)}\` | ${outcome} |`;
		});
		const summary = ['| Image | Reference | Tag | Outcome |', '| --- | --- | --- | --- |', ...rows];
		console.log(summary.join('\n'));
		if (process.env.GITHUB_STEP_SUMMARY) {
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
		}
	} catch (error) {
		console.error(`::error::mirror-images: ${error.message}`);
		process.exit(1);
	}
}
