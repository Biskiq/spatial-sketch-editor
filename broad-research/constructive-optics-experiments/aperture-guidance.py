"""Two parallel planes in metres. Compare estimators to aperture-area quadrature."""
import math
import random
import statistics

HEIGHT = 2.
PRIMARY = (-.3, .3, -.3, .3)
SECONDARY = (.40, .55, -.12, .12)
AREA = .36


def inside(x, y, rect):
    left, right, bottom, top = rect
    return left <= x <= right and bottom <= y <= top


def reference(rect):
    # E / pi for unit sky. Integrate projected solid angle / pi over the opening.
    left, right, bottom, top = rect
    count = 128
    dx, dy = (right - left) / count, (top - bottom) / count
    total = 0.
    for i in range(count):
        for j in range(count):
            x, y = left + (i + .5) * dx, bottom + (j + .5) * dy
            total += HEIGHT**2 / (math.pi * (HEIGHT**2 + x*x + y*y)**2)
    return total * dx * dy


def sample(rng, guide_weight, blocked):
    if rng.random() < guide_weight:
        x = rng.uniform(PRIMARY[0], PRIMARY[1])
        y = rng.uniform(PRIMARY[2], PRIMARY[3])
    else:
        u = rng.random()
        radius = HEIGHT * math.sqrt(u / (1 - u))
        theta = 2 * math.pi * rng.random()
        x, y = radius * math.cos(theta), radius * math.sin(theta)
    # Both PDFs expressed on the plane. One opening is absent from the guide.
    in_primary = inside(x, y, PRIMARY)
    if not ((in_primary and not blocked) or inside(x, y, SECONDARY)):
        return 0.
    pdf_cos = HEIGHT**2 / (math.pi * (HEIGHT**2 + x*x + y*y)**2)
    pdf = (1 - guide_weight) * pdf_cos + guide_weight * int(in_primary) / AREA
    return pdf_cos / pdf


for blocked in (False, True):
    truth = reference(SECONDARY) + (0. if blocked else reference(PRIMARY))
    for weight in (0., .75, 1.):
        values = []
        for seed in range(48):
            rng = random.Random(1024 + seed)
            values.append(statistics.mean(sample(rng, weight, blocked) for _ in range(4096)))
        rmse = math.sqrt(statistics.mean((x - truth)**2 for x in values))
        print(f'blocked={int(blocked)} guide={weight:.2f} ref={truth:.6f} '
              f'mean={statistics.mean(values):.6f} rmse={rmse:.6f}')
