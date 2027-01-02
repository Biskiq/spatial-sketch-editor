"""Check archived CC0 packs. Fetch missing files only on an explicit --fetch."""
from pathlib import Path
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile
import argparse, json, subprocess

HERE = Path(__file__).resolve().parent
packs = json.loads((HERE / 'archives.json').read_text())
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('directory', type=Path)
parser.add_argument('--fetch', action='store_true')
parser.add_argument('--extract', action='store_true')
parser.add_argument('--measure', action='store_true', help='Optional frequency check with Pillow and NumPy')
args = parser.parse_args()

def require(ok, path):
    if not ok:
        raise ValueError(f'Check failed for {path}')

def retain(file, data):
    if file.exists():
        require(file.read_bytes() == data, file)
    else:
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open('xb') as out:
            out.write(data)

def measure(data, name):
    from PIL import Image
    import numpy as np
    a = np.array(Image.open(BytesIO(data)), dtype=float)
    if a.ndim == 3:
        a = a.mean(axis=2)
    for axis, field in zip('UV', (a, a.T)):
        signal = field.mean(axis=0)
        power = abs(np.fft.rfft(signal - signal.mean())) ** 2
        print(name, axis, [(int(k), round(float(power[k]/power.sum()), 3))
                           for k in power.argsort()[-4:][::-1]])

count = 0
for filename, record in packs.items():
    stem = filename.split('_')[0]
    require(stem.isalnum() and filename == stem+'_1K-JPG.zip', filename)
    file = args.directory / filename
    if not file.exists() and args.fetch:
        url = 'https://ambientcg.com/get?file='+filename
        require(record['url'] == url, filename)
        blob = subprocess.check_output(['curl','-fsSL','--proto','=https','--max-time','120',
                                        '--max-filesize',str(record['bytes']),url])
        require(sha256(blob).hexdigest() == record['sha256'], filename)
        retain(file, blob)
    require(sha256(file.read_bytes()).hexdigest() == record['sha256'], filename)
    with ZipFile(file) as archive:
        require(archive.read(stem+'.png') == (HERE/'samples'/(stem+'.png')).read_bytes(), stem)
        for name, info in record['maps'].items():
            require(name == Path(name).name and name.endswith('.jpg'), name)
            image = archive.read(name)
            require(sha256(image).hexdigest() == info['sha256'], name)
            if args.extract:
                retain(args.directory/stem/name, image)
            if args.measure and name.endswith('Displacement.jpg'):
                measure(image, stem)
            count += 1
if args.measure:
    for name in ['tile-ceramic-white','masonry-brick-red']:
        measure((HERE.parents[3]/'apps/editor/static/textures'/name/'color.webp').read_bytes(), name)
print(len(packs), 'archives verified,', count, 'maps')
