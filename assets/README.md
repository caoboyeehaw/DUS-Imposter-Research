# Assets

`town-bakhmut.bin`: 1,000 buildings of Dusk Unto Shadows' Bakhmut map. The game's tile-worker generator built them from
building footprints and tags. Each building has its near level (L1) and far level (L2), flattened to y = 0.

The footprints come from OpenStreetMap: © OpenStreetMap contributors, available under the Open Database License
(ODbL 1.0, https://opendatacommons.org/licenses/odbl/). This file is a derived database and is shared under the ODbL.

Layout: a `u32` header length, then the JSON header `{count, lods, buildings: [{id, cx, cz, L, W, ang, h, roof, rh, wc, rc, v: [[first vertex, count] per level]}]}`.
After that, for each level: a `u32` vertex count, Float32 xyz, Int8 normal xyz + pad, Uint8 RGBA colour (sRGB) and
Uint8 kind (padded to 4 bytes). The vertices are not indexed: three per triangle.
