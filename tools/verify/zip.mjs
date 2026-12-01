/**
 * Minimal ZIP reader for GitHub Actions artifacts.
 *
 * Actions artifacts are ZIPs. The initiative adds no npm dependency, so the
 * central directory is parsed here and entries are inflated with Node's zlib.
 * Stored and deflated entries are the only methods Actions emits.
 */
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function fail(message) {
	throw new Error(`zip: ${message}`);
}

export function readZip(buffer) {
	if (!Buffer.isBuffer(buffer)) fail('input is not a Buffer');
	let eocd = -1;
	for (
		let offset = buffer.length - 22;
		offset >= Math.max(0, buffer.length - 65_557);
		offset -= 1
	) {
		if (buffer.readUInt32LE(offset) === EOCD) {
			eocd = offset;
			break;
		}
	}
	if (eocd < 0) fail('no end-of-central-directory record');
	const count = buffer.readUInt16LE(eocd + 10);
	const size = buffer.readUInt32LE(eocd + 12);
	const offset = buffer.readUInt32LE(eocd + 16);
	if (offset + size > buffer.length) fail('central directory lies outside the buffer');
	const files = new Map();
	let cursor = offset;
	for (let index = 0; index < count; index += 1) {
		if (buffer.readUInt32LE(cursor) !== CENTRAL) fail('invalid central directory entry');
		const method = buffer.readUInt16LE(cursor + 10);
		const compressedSize = buffer.readUInt32LE(cursor + 20);
		const uncompressedSize = buffer.readUInt32LE(cursor + 24);
		const nameLength = buffer.readUInt16LE(cursor + 28);
		const extraLength = buffer.readUInt16LE(cursor + 30);
		const commentLength = buffer.readUInt16LE(cursor + 32);
		const localOffset = buffer.readUInt32LE(cursor + 42);
		const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
		cursor += 46 + nameLength + extraLength + commentLength;
		if (buffer.readUInt32LE(localOffset) !== LOCAL) fail(`invalid local header for ${name}`);
		const localNameLength = buffer.readUInt16LE(localOffset + 26);
		const localExtraLength = buffer.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + localNameLength + localExtraLength;
		const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
		let content;
		if (method === 0) content = Buffer.from(compressed);
		else if (method === 8) content = inflateRawSync(compressed);
		else fail(`unsupported compression method ${method} for ${name}`);
		if (content.length !== uncompressedSize) fail(`size mismatch for ${name}`);
		files.set(name, content);
	}
	return files;
}
