#!/usr/bin/env node
/**
 * M7 mount and emitter record for the Stage C finalists.
 *
 *   node mounts.mjs <stage-c-dir> > mount-emitter.json
 *
 * For each finalist × World, the nominal-stop close capture's ray-measured mount
 * audit and realized-light audit (both backends must agree; any disagreement is
 * listed under `mismatch`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir] = process.argv.slice(2);
const NOMINAL = { hanging: 1, lantern: 0.5, sconce: 1, modern: 1, modernsrc: 1 };
const rows = readFileSync(join(dir, 'results.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const out = [];
for (const [tag, stop] of Object.entries(NOMINAL)) {
	for (const world of ['salon', 'gallery']) {
		const id = `C-${tag}-base-x${stop}-${world}-close`;
		const pair = rows.filter((r) => r.id === id && r.status === 'ready');
		if (pair.length === 0) continue;
		const [first] = pair;
		const pick = (r) => JSON.stringify({ m: r.mountAudit, e: { ...r.emitterAudit, type: undefined } });
		out.push({
			finalist: tag,
			world,
			variant: first.params.variant,
			light: { kind: first.params.kind, anchor: first.params.anchor, angle: first.params.angle ?? null, penumbra: first.params.penumbra ?? null, intensity: first.emitterAudit.intensity, range: first.emitterAudit.distance },
			mount: first.mountAudit,
			emitter: first.emitterAudit,
			backends: pair.map((r) => r.backend),
			mismatch: pair.some((r) => pick(r) !== pick(first))
		});
	}
}
console.log(JSON.stringify(out, null, 1));
