#!/usr/bin/env node
/**
 * D8c.1 acquisition: download each approved Poly Haven glTF set at 1K, verify
 * every published MD5 and size, and record sha256 evidence. Sources stay in the
 * retention store, never in git.
 *
 *   node acquire.mjs <retention>/acquisition
 *
 * `info-<slug>.json` / `files-<slug>.json` are Poly Haven API responses. They are
 * fetched once when absent and then kept, so a rerun verifies against the same
 * listing (the live listing may change). The Lantern's 1K `.blend` (MD5-checked,
 * the source material graph) and its published primary render (sha256 recorded;
 * no MD5 is published) are retained for the alpha-polarity check.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = process.argv[2];
if (!ROOT) throw new Error(`usage: ${process.argv[1]} <retention>/acquisition`);
const SLUGS = [
  'hanging_industrial_lamp',
  'modern_ceiling_lamp_01',
  'lantern_chandelier_01',
  'industrial_wall_sconce',
];
const RES = '1k';

function md5(bytes) {
  return createHash('md5').update(bytes).digest('hex');
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function download(url, destination) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, bytes);
  return {
    bytes,
    headers: {
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
      contentLength: response.headers.get('content-length'),
      contentType: response.headers.get('content-type'),
    },
  };
}

async function apiJson(kind, slug) {
  const path = join(ROOT, `${kind}-${slug}.json`);
  if (!existsSync(path)) {
    const response = await fetch(`https://api.polyhaven.com/${kind}/${slug}`);
    if (!response.ok) throw new Error(`${response.status} ${kind}/${slug}`);
    writeFileSync(path, await response.text());
  }
  return path;
}
for (const slug of SLUGS) for (const kind of ['info', 'files']) await apiJson(kind, slug);

const report = [];
for (const slug of SLUGS) {
  const files = JSON.parse(readFileSync(join(ROOT, `files-${slug}.json`), 'utf8'));
  const info = JSON.parse(readFileSync(join(ROOT, `info-${slug}.json`), 'utf8'));
  const entry = files.gltf?.[RES];
  if (!entry) throw new Error(`${slug}: no gltf ${RES} entry`);
  const gltf = entry.gltf;
  const rows = [];
  const base = join(ROOT, slug, RES);

  const gltfDownload = await download(gltf.url, join(base, `${slug}_${RES}.gltf`));
  if (gltfDownload.bytes.length !== gltf.size) throw new Error(`${slug}: gltf size mismatch`);
  if (md5(gltfDownload.bytes) !== gltf.md5) throw new Error(`${slug}: gltf md5 mismatch`);
  rows.push({
    role: 'scene',
    path: `${slug}_${RES}.gltf`,
    url: gltf.url,
    size: gltf.size,
    md5Published: gltf.md5,
    md5Actual: md5(gltfDownload.bytes),
    sha256: sha256(gltfDownload.bytes),
    headers: gltfDownload.headers,
  });

  const include = gltf.include ?? {};
  for (const [relative, meta] of Object.entries(include)) {
    const destination = join(base, relative);
    if (!existsSync(dirname(destination))) mkdirSync(dirname(destination), { recursive: true });
    const got = await download(meta.url, destination);
    if (got.bytes.length !== meta.size)
      throw new Error(`${slug}/${relative}: size ${got.bytes.length} != ${meta.size}`);
    if (md5(got.bytes) !== meta.md5)
      throw new Error(`${slug}/${relative}: md5 ${md5(got.bytes)} != ${meta.md5}`);
    rows.push({
      role: relative.endsWith('.bin') ? 'buffer' : 'texture',
      path: relative,
      url: meta.url,
      size: meta.size,
      md5Published: meta.md5,
      md5Actual: md5(got.bytes),
      sha256: sha256(got.bytes),
      headers: got.headers,
    });
  }

  // The glTF's own JSON names its buffer and image URIs; prove they are the
  // files just verified (and that the anomalous 4k .bin URL is the one used).
  const gltfJson = JSON.parse(readFileSync(join(base, `${slug}_${RES}.gltf`), 'utf8'));
  const referenced = [
    ...(gltfJson.buffers ?? []).map((buffer) => buffer.uri),
    ...(gltfJson.images ?? []).map((image) => image.uri),
  ].filter(Boolean);
  const downloadedPaths = new Set(rows.map((row) => row.path));
  const missing = referenced.filter(
    (uri) => !downloadedPaths.has(uri.replace(/^\.\//, '')) && !downloadedPaths.has(uri),
  );
  if (missing.length > 0) throw new Error(`${slug}: glTF references missing files: ${missing.join(', ')}`);

  const totalBytes = rows.reduce((sum, row) => sum + row.size, 0);
  report.push({
    slug,
    name: info.name,
    creator: Object.keys(info.authors ?? {}).join(', '),
    sourcePage: `https://polyhaven.com/a/${slug}`,
    resolution: RES,
    reportedDimensionsMm: info.dimensions,
    reportedPolycount: info.polycount,
    filesHash: info.files_hash,
    licence: 'CC0-1.0 (Poly Haven licence page)',
    totalBytes,
    files: rows,
    gltfReferences: referenced,
    bufferUrlAnomaly: rows.find((row) => row.role === 'buffer')?.url ?? null,
  });
  console.log(`${slug}: ${rows.length} files, ${totalBytes} bytes, all MD5s match`);
}

// Lantern source graph and reference render (alpha-polarity check).
{
  const slug = 'lantern_chandelier_01';
  const blend = JSON.parse(readFileSync(join(ROOT, `files-${slug}.json`), 'utf8')).blend[RES].blend;
  const got = await download(blend.url, join(ROOT, slug, 'blend', `${slug}_${RES}.blend`));
  if (got.bytes.length !== blend.size || md5(got.bytes) !== blend.md5) throw new Error(`${slug}: blend md5/size mismatch`);
  const url = `https://cdn.polyhaven.com/asset_img/primary/${slug}.png?height=780`;
  const ref = await download(url, join(ROOT, slug, 'reference', 'primary.png'));
  writeFileSync(join(ROOT, 'lantern-source-graph.json'), JSON.stringify({
    blend: { url: blend.url, size: blend.size, md5Published: blend.md5, md5Actual: md5(got.bytes), sha256: sha256(got.bytes) },
    reference: { url, size: ref.bytes.length, sha256: sha256(ref.bytes), note: 'no published MD5; the CDN may re-render' },
  }, null, 2));
  console.log(`${slug}: blend md5 matches; reference retained`);
}

writeFileSync(join(ROOT, 'acquisition-report.json'), JSON.stringify(report, null, 2));
writeFileSync(
  join(ROOT, 'acquisition-report.sha256'),
  `${sha256(readFileSync(join(ROOT, 'acquisition-report.json')))}  acquisition-report.json\n`,
);
for (const row of report) {
  for (const file of row.files) {
    console.log(`${row.slug}\t${file.role}\t${file.path}\t${file.size}\t${file.md5Actual}\t${file.sha256}`);
  }
}
