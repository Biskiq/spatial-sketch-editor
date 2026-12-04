/**
 * Agent attribution trailers in commit messages.
 *
 * `AGENTS.md` states the rule. The history shows why a statement alone is not
 * enough: 17 of the repository's first 237 commits carry a
 * `Co-Authored-By: Codebuff <noreply@codebuff.com>` trailer, because no check
 * ever read a commit message. This module reads one.
 *
 * The identity list is deliberate and narrow: a trailer names a person or an
 * agent, and only the agent names fail. A human co-author stays legal.
 */
import { execFileSync } from 'node:child_process';

/** Product identities that write commits. */
const AGENT_IDENTITY =
	/codebuff|claude|anthropic|cursor|copilot|openai|chatgpt|devin|aider|gemini|codex/i;

/** `Co-Authored-By: …`, `Assisted-by: …` and their spellings. */
const TRAILER =
	/^[ \t>]*(?:co-authored-by|assisted-by|generated-by|authored-by)[ \t]*:[ \t]*(.+)$/gim;

/** A sentence that credits generation to a product, with or without a trailer. */
const GENERATED = /^.*\bgenerated (?:with|by)\b[^\n]*$/gim;

/**
 * Attribution findings for one message. Returns the offending lines so a
 * reviewer sees exactly what to remove.
 */
export function attributionFindings(messages) {
	const findings = [];
	for (const message of messages) {
		const seen = new Set();
		for (const match of String(message.body).matchAll(TRAILER)) {
			const value = match[1].trim();
			if (!AGENT_IDENTITY.test(value)) continue;
			const line = match[0].trim();
			if (seen.has(line)) continue;
			seen.add(line);
			findings.push({ sha: message.sha, line, reason: 'agent attribution trailer' });
		}
		for (const match of String(message.body).matchAll(GENERATED)) {
			if (!AGENT_IDENTITY.test(match[0])) continue;
			const line = match[0].trim();
			if (seen.has(line)) continue;
			seen.add(line);
			findings.push({ sha: message.sha, line, reason: 'generated-with attribution' });
		}
	}
	return findings;
}

/** Commit messages for a range, or for `-n limit` when no base is given. */
export function readMessages(base, head = 'HEAD', limit = 100) {
	const args = ['log', '--format=%H%x00%B%x00%x01'];
	args.push(...(base ? [`${base}..${head}`] : [`-n${limit}`, head]));
	let output;
	try {
		output = execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	} catch {
		return [];
	}
	return output
		.split('\x01')
		.map((chunk) => chunk.replace(/^\n/, ''))
		.filter((chunk) => chunk.trim() !== '')
		.map((chunk) => {
			const [sha, body] = chunk.split('\x00');
			return { sha: (sha ?? '').trim(), body: body ?? '' };
		});
}

export function formatFindings(findings) {
	return findings
		.map((finding) => `${finding.sha.slice(0, 12)}  ${finding.reason}: ${finding.line}`)
		.join('\n');
}
