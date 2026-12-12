# Ozone absorption cross-section (48 knots) — source and licence record

- Data: `OZONE_CROSS_SECTION_SQUARE_METERS` in
  [`spectral/data.ts`](../../src/lib/render/atmosphere/spectral/data.ts), data version
  `e1-spectral-data/1`: 48 values, m²/molecule, 10 nm bins from 360 to 830 nm.
- Owner authorization: E1 continuation commission, 2026-12-11 ("The 48-point ozone dataset is
  authorized with pinned provenance, applicable license notices and scientific attribution").
- Distributed by: Eric Bruneton, “Precomputed Atmospheric Scattering” reference implementation,
  `atmosphere/demo/demo.cc`, array `kOzoneCrossSection[48]`.
- Pinned source: https://github.com/ebruneton/precomputed_atmospheric_scattering at commit
  `34f14e745cff948f4ca3157d1b62a445ffa7286f` (2025-10-05) — `demo.cc` 21,699 bytes, SHA-256
  `7e3659cdd8c23feca988b49801029e36e201ff0701e693fee2069b441ffa40d2`; `LICENSE` 1,483 bytes, SHA-256
  `530cf0bc2bf96a7e41400683ce6cfb3301ba8cf0166f6528b2f5caf87fa7df38`. Checked 2026-12-11: the
  shipped 48 values equal the pinned array exactly.
- Derivation (as stated in the source): IUP Bremen MolSpec ozone reference spectra (2011 release),
  **233 K**, each value the mean of the original 0.01 nm cross-sections in its 10 nm bin
  (`[λ, λ + 10)` nm). The shipped table interpolates linearly between bin values.
- Licence: BSD-3-Clause, © 2017 Eric Bruneton (notice below), for the table as distributed in that
  repository.
- Primary data: IUP Bremen, MolSpec Lab,
  http://www.iup.uni-bremen.de/gruppen/molspec/databases/referencespectra/o3spectra2011/index.html.
  Fetched 2026-12-11: the page states no licence or redistribution terms and asks no specific
  citation; it lists the publications below.

## Scientific attribution

- Gorshelev, V., Serdyuchenko, A., Weber, M., Chehade, W., and Burrows, J. P.: High spectral
  resolution ozone absorption cross-sections – Part 1: Measurements, data analysis and comparison
  with previous measurements around 293 K, *Atmos. Meas. Tech.*, 7, 609–624, 2014,
  doi:10.5194/amt-7-609-2014.
- Serdyuchenko, A., Gorshelev, V., Weber, M., Chehade, W., and Burrows, J. P.: High spectral
  resolution ozone absorption cross-sections – Part 2: Temperature dependence,
  *Atmos. Meas. Tech.*, 7, 625–636, 2014, doi:10.5194/amt-7-625-2014.

## BSD-3-Clause notice (verbatim from the pinned `LICENSE`)

```
Copyright (c) 2017 Eric Bruneton
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation
and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
may be used to endorse or promote products derived from this software without
specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
