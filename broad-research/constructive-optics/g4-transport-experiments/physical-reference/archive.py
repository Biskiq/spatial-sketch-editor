"""The raw evidence, packed and hashed.
archive.py pack <work folder> <store>   raw/batches.tar.xz under a new store (batches, histories, surface sums), captures and cells in the
                                        store, which is not in Git, and raw/manifest.txt with the sha256 of every file of both
archive.py check <folder>               require all files, or only bundled files with --git-only
A pack is the same bytes for the same files."""
import hashlib, lzma, os, sys, tarfile
HERE = os.path.dirname(os.path.abspath(__file__))
# where a file lies in the work folder -> its name in the archive
KEEP = [('r', 'first', ('.batches', '.modes')), ('scored', 'scored', ('.batches', '.modes')), ('m', 'mechanisms', ('.npz',))]
STORE = [('cap', 'captures', None), ('r', 'first', ('.cells',))]
INPUTS = ['g.cells', 'gallery.gloss', 'gallery.patches', 'h.cells', 'hall.gloss', 'hall.patches']
def files(work, rules):
    for source, name, ends in rules:
        for base, _, names in os.walk(f'{work}/{source}', followlinks=True):
            for n in names:
                if ends is None or n.endswith(ends): p = os.path.join(base, n); yield f'{name}/' + os.path.relpath(p, f'{work}/{source}'), p
def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        while b := f.read(1 << 22): h.update(b)
    return h.hexdigest()
def tar(path, members, preset):
    with lzma.open(path, 'wb', preset=preset) as out, tarfile.open(fileobj=out, mode='w') as t:
        for name, p in members:
            i = tarfile.TarInfo(name); i.size = os.path.getsize(p); i.mode = 0o644
            with open(p, 'rb') as f: t.addfile(i, f)
def pack(work, store):
    os.makedirs(f'{store}/raw', exist_ok=False)
    here, there = sorted(files(work, KEEP)), sorted([*files(work, STORE), *((f"inputs/{n}", f"{work}/{n}") for n in INPUTS)])
    tar(f'{store}/raw/batches.tar.xz', here, 9)
    with open(f'{store}/raw/manifest.txt', 'w') as m:
        print('# sha256, bytes, where, name. `git` is in raw/batches.tar.xz; `store` is kept outside Git', file=m)
        for where, all_ in ('git', here), ('store', there):
            for name, p in all_: print(sha(p), os.path.getsize(p), where, name, file=m)
    for name, p in there:
        q = f'{store}/{name}'; os.makedirs(os.path.dirname(q), exist_ok=True)
        if not os.path.exists(q) or sha(q) != sha(p):
            with open(p, 'rb') as a, open(q, 'wb') as b:
                while c := a.read(1 << 22): b.write(c)
def check(folder, git_only=False):
    bad = gone = good = 0
    manifest = f'{HERE}/raw/manifest.txt'
    if sha(manifest) != 'b7a3ef0f5e737140825e8b665085f21df90bb3d698781bf2233644dd37e60076':
        sys.exit('unexpected g4-cp05-v1 manifest')
    for line in open(manifest):
        if line[0] == '#': continue
        h, _, where, name = line.rstrip('\n').split(' ', 3); p = f'{folder}/{name}'
        if git_only and where == 'store': continue
        if not os.path.exists(p): gone += 1
        elif sha(p) != h: bad += 1; print('CHANGED', where, name)
        else: good += 1
    print(f'{good} as recorded, {bad} changed, {gone} not in this folder'); sys.exit(bool(bad or gone or not good))
if __name__ == '__main__': pack(*sys.argv[2:4]) if sys.argv[1] == 'pack' else check(sys.argv[2], sys.argv[3:] == ['--git-only'])
