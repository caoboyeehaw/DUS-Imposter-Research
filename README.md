# DUS Imposter Research

Tree level-of-detail research for **Dusk Unto Shadows** (WebGPU, three.js r186). The question: for a forest of
thousands of trees, what should each tree be drawn as at each distance? The options are the full mesh, a cheaper
mesh, or an octahedral impostor (a card showing the tree pre-rendered from many views). The goal is to cut GPU cost
without the forest visibly changing.

Everything here runs in a browser with no game attached.

![Claude method v2, tiers coloured](docs/lod-chain-claude-tiers.jpg)
*The Claude method v2 forest with tier colours on: red = LOD0 mesh, orange = LOD1 mesh, blue = 256 px impostor,
green = 128 px single-view impostor.*

## Results

The numbers below were measured on the game's own Florasynth tree (fl_plane: LOD0 28,636 triangles, LOD1 10,387). The
measurements were taken at 1080p pixel density with 4x MSAA, using GPU timestamp queries. To keep machine drift out of
the comparison, the methods took turns and the median is reported.

### 1. Up close, a sharper impostor doesn't help, but a cheaper mesh does

"Look" is block SSIM of luminance against LOD0, averaged over 8 sides, with the eye at 2 m (100 % = identical).

| Distance | LOD1 mesh | Impostor 12x12 views, 512 px | 8x8, 1024 px | 8x8, 256 px | 8x8, 128 px, 1 view |
|---|---|---|---|---|---|
| 20 m  | **99.7** | 65.9 | 65.0 | 65.7 | 57.7 |
| 50 m  | **99.7** | 81.4 | 79.9 | 80.3 | 70.1 |
| 100 m | **99.6** | 87.2 | 87.2 | 86.4 | 78.9 |
| 200 m | 99.2 | 82.1 | 82.9 | 80.7 | 77.8 |
| 300 m | 98.9 | 78.3 | 79.3 | 75.9 | **74.8** |
| 600 m | 96.6 | 57.5 | 58.6 | 57.2 | **57.0** |

- Doubling or quadrupling an impostor's texels changes its look by 1–2 points. Up close the limit is the method itself
  (a flat card with depth parallax), not resolution.
- LOD1 has the same leaves as LOD0 and simpler bark, and it is indistinguishable from LOD0.
- Past about 300 m, the cheapest impostor looks the same as the best one: it reads one view, with no depth parallax.

### 2. Cost: a 1,024-tree forest drawn entirely as one kind

GPU ms per frame at 1920 x 1080.

| Drawn as | Ground camera | RTS camera (120 m up) |
|---|---|---|
| LOD0 mesh | 12.4 | 20.7 |
| LOD1 mesh | 7.7 | 14.0 |
| Impostor 12x12 512 px (3-view blend + parallax) | 5.3 | 2.7 |
| Impostor 8x8 256 px | 4.6 | 2.8 |
| Impostor 8x8 128 px | 4.2 | 2.7 |
| **Impostor 8x8 128 px, 1 view, no parallax** | **1.9** | **1.6** |

### 3. Two LOD chains compared

- **Huang's method:**

  | Distance | Drawn as |
  |---|---|
  | 0–30 m | LOD0 mesh |
  | 30–200 m | 12x12 512 px impostor |
  | 200–500 m | 8x8 256 px impostor |
  | 500 m+ | 8x8 128 px impostor |

- **Claude method v2**, built from the sweep above:

  | Distance | Drawn as |
  |---|---|
  | 0–20 m | LOD0 mesh |
  | 20–100 m | LOD1 mesh |
  | 100–250 m | 8x8 256 px impostor, 3-view blend |
  | 250 m+ | 8x8 128 px impostor, 1 view |

  Both impostor tiers use the star card.

| GPU ms (interleaved, 2 runs) | Ground | 30 m up | RTS |
|---|---|---|---|
| Huang's method | 9.42 / 5.11 | 11.05 / 4.54 | 5.27 / 2.60 |
| Claude method v2 | **5.42 / 3.02** | **7.75 / 3.05** | **2.86 / 1.53** |
| Change | −42 % / −41 % | −30 % / −33 % | −46 % / −41 % |

Texture memory per species: 441 MB for Huang's method, about 58 MB for Claude v2.

### 4. Smaller findings

- **Star card:** a 16-triangle fan cut to the tree's outline, instead of a 2-triangle square. It shades 55–80 % of
  the square's pixels, about 20 % less impostor GPU time in the lab. In the game the frame was main-thread bound, so
  fps didn't change.
- **Alpha-to-coverage under 4x MSAA:** it smooths leaf edges and reduces leaf crawl, but costs about 7–17 % more
  tree GPU time.
- **Close range:** under about 25 m every impostor fails. The card either streaks (it was picked by a parallel ray) or
  squashes (the card faced the camera plane while the views faced the eye line). The fix is to make the card face the
  views' own line. Even then a mesh is needed close up, which is what chain v2 does.
- **In game** (Florasynth LOD chain, 28 m / 120 m): LOD1 matched LOD0 at 99.8 % / 99.4 %. LOD2 and LOD3 matched at
  60 % / 32 %, no better than the impostor, while costing 31–33 draws against the impostor's 1.

![In-game LOD compare at 28 m](findings/tree-lod-compare-28m.png)
*The game at 28 m. LOD1 is identical to LOD0. LOD2, LOD3 and the impostor all fall to about 60 %.*

![Lab panels](findings/tree-test-panels-12.png)
*The lab: one tree and the impostor variants side by side, with look %, colour difference and GPU cost per method.*

## Grass and shrubs (`/foliage/`)

The same question for ground cover. The game's conventional method is compared with impostor-style options on one
660 m field: 5,437 shrubs and grass to the game's 309 m reach. All runs are 1920 x 1080 with 4x MSAA, 7 interleaved
rounds, median GPU ms. "Look" is frame block SSIM against the reference.

**How the game draws them today**
- **Grass:** 8 m patches, each 440 crossed cards, all in one instanced draw. A patch keeps a share of its cards that
  falls from 1 at about 98 m to 0 at 309 m. The dropped cards still run their vertices and collapse to a point.
- **Shrubs:** instanced meshes at three levels, chosen by on-screen height: full ≥ 24 px, mid ≥ 7 px, far ≥ 2 px.

**Grass, GPU ms** (look vs the game's cards)

| Method | Ground eye 1.7 m | 30 m up | RTS 120 m |
|---|---|---|---|
| Game: 440 cards / patch, thinned cards collapse | 14.29 | 14.73 | 7.81 |
| Kept cards only (thinned cards never drawn) | 14.19 (100 %) | 14.79 (100 %) | 7.43 (100 %) |
| Cards to 40 m, clump impostors past it | **9.53** (99.8 %) | **3.04** (95.7 %) | **1.93** (97.5 %) |
| Cards to 80 m, clump impostors past it | 10.09 (100 %) | 6.08 (97.8 %) | 1.93 (97.5 %) |

- **Thinned cards cost almost nothing.** Drawing only the kept cards halves the triangles (1.74 M → 0.90 M) but saves
  1–5 % GPU. Grass is bound by overdraw of cut-out pixels, not by vertices.
- **Clump impostors are the win.** Each far patch becomes 16 impostors of a baked 2 m clump of 28 cards, so a far
  patch is 32 triangles instead of 440 cards. This cuts 30–79 % of grass GPU time.
  - With cards to 80 m, the look stays at 97.5 % or better from every height.
  - Mean colour shift is under dE 0.8, well below the dE 2 that is visible.

**Shrubs, GPU ms** (look vs every shrub at full detail)

| Method | Ground | 30 m up | RTS |
|---|---|---|---|
| All full detail (reference) | 7.56 | 10.17 | 9.05 |
| Game: full / mid / far meshes | 2.25 (99.9 %) | 2.98 (98.8 %) | 2.22 (99.3 %) |
| Full and mid meshes, impostor instead of far | 2.12 (99.9 %) | 2.64 (97.4 %) | 1.99 (97.1 %) |
| Full mesh, impostor past 24 px (3-view), nearest view past 7 px | **1.49** (99.9 %) | **1.32** (95.3 %) | **1.08** (94.6 %) |

- **The game's three shrub levels already do most of the work:** 70–78 % less GPU than full detail, at 99 % look.
- **Impostors save another 34–56 %, but the look changes from above.** A far mesh loses leaves as its alpha-tested
  cards shrink into the mipmaps, so it fades into the grass. The impostor keeps the whole crown, so far shrubs look
  fuller and brighter.
  - Baked crown shading (`ao`) helps a little: 94.8 → 95.3 %.
- **Verdict:** port clump impostors for far grass. Keep the game's shrub levels unless the GPU is the limit.

| Game method | Clump grass + shrub impostors | Every shrub full detail |
|---|---|---|
| ![game](docs/foliage-game.jpg) | ![impostors](docs/foliage-clumps-impostor.jpg) | ![reference](docs/foliage-lod0-reference.jpg) |

These are procedural stand-ins. The game's grass uses a Megascans card atlas, and its shrubs are its own species, so
the costs carry over but the exact look numbers will move.

## Buildings and baked shadows (`/town/`)

1,000 real buildings: the part of the game's Bakhmut map nearest its centre (798 m across). They come out of the game's
own tile-worker generator with their near level (L1, 362k triangles in all) and far level (L2, 83k). Measured like
the trees: 1920 x 1080 at 4x MSAA, 7 interleaved rounds, medians. Look is compared against every building at L1 under a
whole-town baked shadow.

**Buildings: why not impostors.** Every building is unique, so a tree-style octahedral impostor would need its own
64-view atlas per building, about 1 MB each. The candidate tested instead is a **baked box**: each building's four
walls and roof photographed once into a shared 4096 px atlas (3.2 px a metre), drawn as a 10-triangle box, cut out by
alpha and lit by baked normals. It bakes in about 1.5 s on the device.

| GPU ms | Ground | 30 m up | RTS (160 m) | Far (900 m out) |
|---|---|---|---|---|
| All at L1 | 1.49 | 1.63 | 1.61 | 1.48 |
| Game levels (L1 < 0.35 m/px, L2 < 0.6, plain box past that) | 1.46 | 1.50 | 1.15 | **0.52** |
| Baked box past 0.35 m/px | 1.55 | 1.42 | 1.36 | 0.70 |
| Baked box everywhere | 2.96 | 2.83 | 1.91 | 0.70 |

- Building meshes are cheap: 362k triangles is nothing to a GPU. A cut-out, textured box costs more per pixel than the
  triangles it saves, so the baked box is slower at every distance. Up close it also looks worse (84 % look).
- The game's own chain is already the right one. The baked box only wins on look at the far view (99.3 % against
  97.6 % for the plain box), for +0.1 ms.
- **Verdict:** no building impostors. Keep the game's L1 / L2 / plain-box chain.

**Shadows.** The game uses 3 cascaded shadow maps of 2048 px, reaching at least 600 m. On the revamp maps the sun is
fixed, so the static world's shadow can be baked once. Tested: one live 2048 px map over the 300 m around the camera,
and past it every building's shadow from an 8192 px depth map baked once (12 cm a texel, a 16-bit map read with one
hardware compare, which filters 2 x 2), crossfaded over 120-150 m.

| Shadows (game building levels) | Ground | 30 m up | RTS | Far | Look, RTS |
|---|---|---|---|---|---|
| None | 0.96 | 0.99 | 0.80 | 0.37 | 95.0 % |
| 3 cascades to 1,000 m (the game's way) | 1.46 | 1.50 | 1.15 | 0.52 | 97.4 % |
| **Live 150 m + baked beyond** | **1.28** | **1.26** | **1.09** | 0.53 | **99.8 %** |
| Baked only | 1.34 | 1.31 | 1.15 | 0.52 | 99.8 % |

- Live near + baked far is 5-16 % cheaper than the cascades and looks better. The cascades leave out whatever is
  past their reach and between their splits (2 % of the RTS frame); the bake covers the whole map.
- The CPU saving is larger than the GPU one: static casters stop being drawn into shadow maps every frame. Only what
  is within 150 m is drawn live.
- The bake's read must be cheap. With 9 plain reads of a 32-bit map it cost as much as the cascades; one compare read
  of a 16-bit map fixed that.
- Fixed bands that work: live shadow to 150 m, crossfade 120-150 m, bake beyond.

| RTS, 3 cascades | RTS, live 150 m + bake | Baked box everywhere (30 m up) | L1 everywhere (30 m up) |
|---|---|---|---|
| ![csm](docs/town-rts-csm.jpg) | ![near+bake](docs/town-rts-nearbake.jpg) | ![baked box](docs/town-low-allbaked.jpg) | ![L1](docs/town-low-L1.jpg) |

The buildings are drawn with their vertex colours only. The game's facade shader (windows, materials) is not ported,
so costs carry over and exact look numbers will move.

### Building impostor light, and impostors only past the map's edge (9 Dec)

**Why the baked boxes looked darker than the houses.** A box face sits on the building's outer box, not on its walls
and roof. Light and shadow were worked out on that plane: a side face showing a pitched roof took the roof's own
shadow, and the faces' normal attribute was empty, so shadow lookups had no normal offset. Measured as mean luminance
over the buildings against L1 (no ground, no sky), the box came out at 76-84 % of L1's brightness.

The fix uses the revamp maps' fixed sun. Each face is photographed once **fully lit** with the town's sky, sun and
baked shadow, into a half-float atlas, and the box draws that picture unlit. Its light is the model's by
construction, and an unlit material is cheaper too. `?boxlight=relit` keeps the old live-lit box (it now also takes
its shadow at the real surface, from a depth channel baked with the normals).

| Mean luminance vs L1 | Low (30 m up) | RTS | Far |
|---|---|---|---|
| Box lit live (before) | 84 % | 76 % | 78 % |
| **Box lit once** | **91 %** | **90 %** | **91 %** |

The per-pixel error (gamma space) falls from 0.058-0.062 to 0.038-0.042. The rest is shape, not light: the box shows
the roof's side on its upper walls.

**A lab bug that hid the real houses (fixed 9 Dec).** three r186 culls a BatchedMesh's draw list per camera into one
indirect texture, and under WebGPU the main pass drew the *near shadow camera's* list, a 300 m square. From the RTS
pose the L1 houses beyond it were not drawn at all (584 marked visible, 26 drawn), so "the model" on screen was partly
missing and partly the game's plain box with its record colours. The batches now draw the set `apply()` culls.
Measured again after the fix, L1 against every building as its lit box (`allbaked`, `?texgate=0`), with no ground or sky:

| Lit box vs L1 | Low | RTS | Far |
|---|---|---|---|
| Mean R / G / B | 98 / 97 / 97 % | 101 / 102 / 101 % | 94 / 94 / 95 % |
| Mean OKLab colour difference (x100) | 3.0 | 3.1 | 3.9 |
| Of which hue and saturation | 0.5 | 0.5 | 0.7 |

**The box's shape: walls to the eaves and the roof's two slopes** (`?shape=box` the old box). A pitched building's
picture was taken on 4 full-height walls and a flat lid, so its roof was painted on the upper walls. The pictures are
now taken on the game's own plain-box shape (TileCoarseGeometry): the long walls stop at the eaves, the roof gets its
two slopes, and the gable ends stay full height with the triangle's corners transparent. That is 6 faces instead of 5,
about two more triangles a building, and the atlas size does not change.

| L1 against | Brightness (low / RTS / far) | Pixel error | Outline overlap with L1 |
|---|---|---|---|
| Box | 0.91 / 0.90 / 0.92 | 0.037-0.039 | 0.86 / 0.80 / 0.92 |
| **Walls + roof slopes** | **0.95 / 0.99 / 0.94** | **0.027-0.035** | **0.91 / 0.87 / 0.94** |

**Where a picture may be drawn at all: its texel against the pixel.** The 1,000 buildings share one 4,096 px atlas at
4 px a metre, so a texel is 25 cm. A picture drawn where a pixel covers less than that is magnified and looks soft,
and that is only true past 352 m at 1080p. Every picture is now gated by it (`?texgate=0` off): nearer, the building
keeps L1 or L2.

**Impostors past the map's edge only** (building method `mapedge`, `?map=<m>`, default a 500 m square). Inside the
map every building keeps the game's geometry chain (L1, L2, plain box). Outside it is drawn only as its lit box,
which casts no live shadow; its shadow is the bake's, which still holds every building's L1. A red line marks the
edge, and the `edge` pose stands inside it looking out.

| GPU ms (8 samples, medians; the machine was busy, so spreads are wide) | Edge, looking out | RTS, the middle |
|---|---|---|
| Game chain everywhere | 2.10 (1.83-4.54) | 3.78 (2.93-7.07) |
| **Geometry inside, lit boxes outside** | **1.61** (1.28-2.13) | 3.90 (3.52-5.33) |

Looking out over the edge it saved about a quarter, but that run drew boxes right at the edge. With the texel gate,
every outside building within 352 m keeps geometry, and in this 800 m town that is all of them from the edge pose: the
saving goes (3.35 against 3.38 ms, the machine busy). To draw boxes nearer the edge, the outside buildings need their
own denser atlas: 8 px a metre (12.5 cm) is sharp from 176 m and costs four times the memory for those buildings.

### Props and the JLTV

The game's own world props and a vehicle, placed at random spots clear of the buildings with random turns: 1,950 props
of 12 kinds (cars, sedans, SUVs, pickups, vans, trucks, buses, bus stops, street lights, fence panels, power pylons,
20-foot containers) and 40 JLTVs. These models are **not in this repository**: the page loads them from `local/` (git
ignored) when they are there and runs without them otherwise. Each kind also gets an octahedral impostor (8 x 8 views
of 128 px, baked from its near model in about 0.5 s) that turns with the instance.

Distances below are for this camera (42 degree view, 1,111 px tall): 0.035 m a pixel is about 51 m, 0.18 is 260 m,
0.35 is 506 m and 0.6 is 868 m. Measured with a 60-frame warm-up before each timing (`?warm=60`; the GPU idles at
180 MHz between short bursts, so a cold timing can read 2-3 x high), 5 interleaved rounds, medians.

| GPU ms (buildings at game levels, 3 cascades) | Ground | 30 m up | RTS | Far |
|---|---|---|---|---|
| Props: none | 1.63 | 1.56 | 1.33 | 0.54 |
| **Props: the game's rule** (near model < 51 m, far model to 506 m, big kinds to 868 m; cast < 260 m) | 1.91 | 1.82 | 1.53 | 0.61 |
| Props: near model everywhere, all casting | 1.89 | 1.92 | 2.44 | 0.64 |
| Props: impostor (3 views) past 51 m | 1.80 | 2.31 | 1.65 | 0.64 |
| Props: nearest-view impostor past 51 m | 1.92 | 2.08 | 1.63 | 0.58 |
| JLTV: LOD0 always | 2.16 | 2.27 | 1.87 | 0.79 |
| **JLTV: the game's rule** (LOD0 while >= 20 px, LOD2 below) | 1.91 | 1.82 | 1.53 | 0.61 |
| JLTV: LOD0 / LOD1 at 60 px / LOD2 at 20 px | 1.97 | 2.05 | 1.63 | 0.63 |
| JLTV: impostor below 20 px | 1.80 | 1.93 | 1.65 | 0.60 |
| JLTV: none | 1.86 | 1.94 | 1.52 | 0.58 |

- The props' far models are 60-800 triangles. An impostor card costs more per pixel than that, so impostors do not pay
  for props: they are equal or slower at every pose. **Keep the game's near / far model chain.**
- The casting rule matters more than the models. With every prop casting, the RTS view costs 0.9 ms more.
- The JLTV's LOD0 is 11,878 triangles. The game's 20 px switch to LOD2 (956 triangles) leaves 40 JLTVs within noise
  of none at all. A middle LOD1 step or an impostor below 20 px gains nothing measurable. **Keep the game's rule.**
- Units move, so they are never baked: they always cast live, into the near map.
- With props in and the GPU warmed, the cascades and the live 150 m + bake band are within noise of each other on
  the GPU (about +-0.3 ms here). The look gain and the CPU gain (static casters past 150 m leave the per-frame shadow
  pass) stand.

**Fixed distances, matched to the shadow bands** (this camera; the game's rules are in metres a pixel):

| Kind | Near model | Far model | Hidden past | Live shadow | Baked shadow |
|---|---|---|---|---|---|
| Buildings | < 506 m (L1) | L2 to 868 m, plain box past | 3.4-7 km (by size) | < 150 m | past 120-150 m |
| Props | < 51 m | to 506 m (big kinds 868 m) | 506 / 868 m | < 150 m | past 120-150 m |
| Units (JLTV) | while >= 20 px (about 217 m) | LOD2 below | never | always | never |

The props' own cast limit (260 m in the game) sits past the 150 m live band, so on the revamp maps it can be dropped to
150 m with no visible change: past the band their shadow comes from the bake.

### Impostor resolution: the switch must wait for the texel (9 Dec)

The props' impostors switched in at a fixed 0.035 m a pixel (51 m), whatever their size. An impostor view covers
the object's bounding sphere, so a texel is 2R / view px. The 34 m pylon used 128 px views, 26 cm a texel, and was
shown from 51 m, where a pixel is 3.6 cm: **magnified about 7x**, the pop you see when it switches. The rule now, for
every impostor in the lab: draw it only where one texel is no bigger than one pixel, and give kinds over 12 m across
256 px views. The page logs the table at load.

| Kind | Across | View | Texel | Impostor sharp from (1080p) |
|---|---|---|---|---|
| Car | 5.1 m | 128 px | 4.0 cm | 56 m |
| Truck | 9.4 m | 128 px | 7.4 cm | 104 m |
| Bus | 13.0 m | 256 px | 5.1 cm | 71 m |
| Street light | 8.3 m | 128 px | 6.5 cm | 91 m |
| Power pylon | 33.6 m | 256 px (was 128) | 13.1 cm | 185 m (was used from 51 m) |
| Tree (lab) | | 256 / 128 px | | the chain's 100 m / 250 m, held back where they come too early |
| Soldier's weapon | 0.9-1.3 m | 128 px | 0.7-1.0 cm | 15 m |
| Building box | | atlas, 4 px a metre | 25 cm | 352 m |

**The look by distance** (the tree method on one prop, 8 sides at 5 and 30 degrees up, against the near model; at a
quarter, the gate itself, and 2 and 4 times it):

| Kind | 3-view impostor: 0.25x / 1x / 2x / 4x | The game's far model at the same distances |
|---|---|---|
| Car | 95 / 97 / 92 / 86 | 92 / 92 / 92 / 92 |
| Van | 96 / 96 / 91 / 83 | 84 |
| Bus | 93 / 95 / 94 / 86 | 65-78 |
| Truck | 94 / 94 / 89 / 81 | 87 |
| Street light | 95 / 96 / 85 / 61 | 98 |
| Fence | 86 / 80 / 74 / 60 | 95-98 |
| Power pylon | 76 / 77 / 59 / 44 | 52-65 |

- At its gate an impostor is as good as it gets (94-97 for solid props). Past 2x it loses contrast: it is a filtered
  picture filtered again, where a multisampled mesh is filtered once. The game's far models hold steady, so for most
  props they stay the better far level. The impostor wins only where the far model is poor (van, bus) and only up to 2x.
- **Thin, open things** (pylon lattice, lamp post, fence wire) do badly as pictures at every distance. They now keep
  their near model in the impostor methods, which is cheap for them (1,724 / 216 / 240 triangles).
- **Coverage-preserving mips** (`app.js`, `?covmips=0` off): averaged alpha falls under the 0.5 cut where a part is
  thinner than a texel, so lattices and wires vanished a few mip levels down. Each view's alpha is now rescaled per
  level to keep the full picture's coverage (Castaño 2010): street light at 4x 53 to 60, fence 50 to 60.
- Tried and dropped: alpha to coverage (street light at 4x fell to 51) and a negative mip bias (thin parts up, solid
  ones down).

### Impostors in the sun: shadows at the picture's surface, and the houses' atlas gutter (9 Dec)

The user saw impostor cars and houses that "don't become lighted" next to their models.

- **Self-shadow on the card.** An impostor card passes through the middle of its object, and three looked its shadow
  up on the card: the half of the object behind the shadow card (its own, facing the sun) went dark. A car seen with
  the sun behind the camera was 0.65 of its model's brightness. The shadow is now looked up at the picture's surface,
  along the view ray at the baked depth (`receivedShadowPositionNode`), and the same point's depth is written
  (`depthNode`, which three also uses for the shadow map, so the caster is the surface too; `?surfdepth=0` the old
  card depth). With the sun casting: van, bus and truck 0.97-1.01 of the model's brightness on all 8 sides, the car
  0.98-0.99 on 7 (`town.litPairs(key, el, shadow)` draws the pairs and gives the ratios).
- **The houses: the lab's default was the game's plain box.** `building: game` is the game's own far level - a grey
  box past ~350 m - so that is what the town showed by default. The default is now `bakedbox` (the model near, the
  baked box past its texel gate).
- **Gutter.** The baked box atlas had a 2 px empty border per face; its coarser mips averaged in the neighbouring
  tiles - shaded walls into lit ones. Each tile now has an 8 px gutter the face's picture is painted into too
  (`?gutter=`); the density falls from 4 to 2.9 px a metre (sharp from 482 m).

`town.houseLook()`: the building pixels' mean colour over the model's (L1), inner pixels only, baked shadows on both:

| Pose | Before (2 px border) | Gutter |
| --- | --- | --- |
| Low (30 m up) | 0.984 | 0.990, dE 0.30 |
| RTS (160 m up) | 0.974 | 0.978, dE 0.71 |
| Far, 5 degrees up | 0.929 | 0.927, dE 1.84 |
| Far distance, 35 degrees up | | 0.956, dE 1.48 |

The far houses are still 4-7 % darker: partly distance (the coarsest mips) and partly the grazing view, where a
model's roof shows a sheen a head-on picture cannot hold. Lit live from the baked normals (`?boxlight=relit`) is
worse (0.81 far).

### The ground's truth: every grass card, and a bake of it for the far field (9 Dec)

The game's far ground is not the near ground seen from far away. Its grass cards thin out from 0.07 m a pixel and are
gone by 0.22 (about 310 m), and past them the ground is bare soil colour, so from an RTS height the field turns from
green to brown with distance. The lab now defines the ground's truth and bakes it:

- **`grass: truth`** draws every patch at LOD0 (all 440 cards a patch, no thinning) out to the horizon. It is the
  reference only: 48-109 ms of GPU at the low and RTS poses.
- **`grass: baked`** keeps the game's patch walk and photographs the grass layer once: the cards drawn unlit from
  straight above but sheared along a 30 degree view, so the picture holds the card colour and how much of the ground
  the cards cover from that elevation. One 4,096 px half-float picture covers the 928 m field (22.7 cm a texel, sharp
  from 319 m), made once at load. Its mips are the coarser layers, so no level meets another at an edge.
- The ground lays that colour over its soil by the coverage for its own view. The cards stand near-vertical, so gaps
  close with the path through the layer: `1 - (1 - c)^(cot view / cot 30)`. It is added only as far as the live
  cards have faded there (the cards' own fade, `1 - smoothstep(0.15, 0.6, share)`), so the live and baked grass add
  up to one field and there is no line where one hands over to the other. One texture read in the ground's shader.

`town.groundCompare()` (on `window.__t`) draws each pose with the three methods, bins every pixel by the distance at
which its ray meets the ground and gives the OKLab difference from the truth per band (x100: the mean colour, then
the mean over 8 x 8 px blocks). `results/ground-truth.json`:

| RTS pose, band | 200-300 m | 300-450 m | 450-700 m | 700 m on |
| --- | --- | --- | --- | --- |
| Game (soil past the cards) | 2.45 / 3.04 | 3.10 / 3.56 | 2.56 / 2.73 | 1.03 / 1.04 |
| Baked | 0.14 / 1.09 | 0.52 / 1.32 | 0.70 / 1.08 | 0.41 / 0.45 |

| GPU ms, whole frame | Truth | Game | Baked |
| --- | --- | --- | --- |
| Ground (1.7 m) | 77.4 | 22.6 | 20.2 |
| Low (30 m) | 48.3 | 7.8 | 8.2 |
| RTS (160 m) | 109.2 | 3.0 | 3.5 |

- From the RTS height the far field's colour error falls 3-15x, and it changes smoothly across the bands, which is
  what a seamless handover looks like here. At the low pose both are under 0.7, the baked under 0.4 past 300 m.
- The cost is within noise of the game's (the browser pane was hidden, so these timings are loose).
- What it does not yet hold: lighting and shadow of the cards (the picture is unlit; the ground's own light is used),
  wind, and shrubs or flowers. In the game the bake belongs with the map's other baked layers, made with the same
  card generator as the live grass, so both always come from one source.

## Infantry and what it carries (`/infantry/`)

The game's soldier (inf_desert_marine: 15 rigid pieces, LOD0 6,899 / LOD1 3,300 / LOD2 1,094 triangles) with a
rifle (M4: 944 / 392 / 100), a launcher (AT4 1,395, RPG-7 1,436, Javelin 1,847) or a machine gun (M240, 1,799). The
game switches the body at 70 m and 260 m (`INF_RIG.lodM`); the rifle follows the body, and the launchers and gun have
one level. These models are **not in this repository**: they load from `local/infantry` and their source is not
recorded, so no pictures of them are published here either.

**How the game draws the weapon, and why an impostor of it costs no sync.** Black Tea's concern: the rig and the
physical logic are tied to where the pieces sit, and syncing an impostor to them could eat the win. In the game (Monolith,
9 Dec) the weapon is the rig's `RIFLE` piece: one welded geometry with one material (`EquipmentInfantryVisual.Mesh`,
`_ugWeld`) in an instanced batch per rig, level and kit (`InfantryRigInstances.ts`). Every frame `infRigWriteMan` writes
each man's pieces, the weapon's 4 x 4 matrix among them, from his presented pose (aim pitch about the pelvis, torso
turn) into the batch of his level. The combat side never reads the drawn weapon: the muzzle and the hit capsules come
from the simulation's accepted pose (`InfantryPhysicalPose`, `WORLD_INFANTRY_RIGS.Muzzle`).

So the weapon impostor is **one more batch of the `RIFLE` piece**. Past the switch, the man's weapon matrix, already
written once a frame, goes into the impostor batch instead of the mesh batch. The impostor reads its whole rotation
from those 16 floats, so it turns, pitches and rolls with the rig. Its views cover the **full sphere**: a 10 x 10
octahedral grid of 128 px views, because a pitched weapon is seen from below. The page does exactly this: every
weapon is welded into one draw like the game's, every man raises and lowers his weapon, and the CPU column times the
cull and the writes.

**Look** (the tree method: one soldier, 8 sides at eye height and 8 at 35 degrees, 1080p pixel density, block SSIM
against LOD0 body + LOD0 weapon; the weapon aimed level, 0.3 up and 0.3 down in turn, reference and candidates from
the same matrix; mean of the five kits):

| Distance (soldier px tall) | LOD1 body + weapon | LOD2 body + weapon | **LOD0 body + weapon impostor** | Kit impostor, 3 views | Kit impostor, nearest view |
|---|---|---|---|---|---|
| 5 m (472) | 91.1 | 86.9 | **98.3** | 83.9 | 60.6 |
| 15 m (165) | 90.3 | 86.0 | **98.8** | 87.3 | 69.3 |
| 40 m (61) | 87.3 | 83.2 | **97.8** | 82.3 | 69.1 |
| 80 m (30) | 85.8 | 84.0 | **97.0** | 72.3 | 65.2 |
| 120 m (20) | 82.9 | 82.0 | **96.5** | 68.9 | 63.8 |
| 180 m (13) | 78.5 | 77.3 | **95.3** | 66.4 | 63.3 |

**Cost**: 600 soldiers (120 of each kit) over a 500 m square, 1920 x 1080 at 4x MSAA, sun shadows within 350 m,
5 interleaved rounds after a 60-frame warm-up, medians. The machine was busy during these runs: the LOD0 row is
1.5x the earlier run's, so read the rows against each other, not against older numbers.

| GPU ms / CPU ms (cull + matrix writes) | Close | Squad (12 m up) | RTS | Far |
|---|---|---|---|---|
| LOD0 everything | 10.1 / 0.2 | 9.6 / 0.2 | 12.1 / 0.3 | 12.2 / 0.3 |
| The game (body 70 / 260 m, weapon meshes) | 5.9 / 0.2 | 7.8 / 0.2 | 6.4 / 0.3 | 4.9 / 0.3 |
| **The game's levels, weapon impostor from 15 m** | **3.3 / 0.2** | **3.2 / 0.2** | **3.1 / 0.3** | **2.3 / 0.3** |
| LOD0 < 70 m, whole-kit impostor beyond | 2.4 / 0.1 | 2.4 / 0.1 | 2.0 / 0.1 | 1.2 / 0.1 |

- **Weapon impostors follow the rig for free.** The CPU work is identical: one matrix a man a frame either way, into a
  different batch. The look holds at 95-99 with the weapon moving. The crowd's GPU time is 44-56 % of the game's in
  both runs of this build.
- **Whole-kit impostors cannot follow the rig.** The weapon is baked in at one pose, so once he aims the kit impostor
  is wrong even at 5 m (84). Together with its loss to LOD2 from 40 m, it only belongs past 260 m, where a soldier is
  a few pixels tall.
- **Porting.** The game's batches are built and written on the page's render thread; the simulation worker owns the
  accepted pose. A port adds an impostor batch beside the RIFLE mesh batches and a full-sphere impostor material that
  reads the instance matrix. Nothing new crosses threads.

## Run it

Needs Node 18+ and a browser with WebGPU (Chrome or Edge).

```
npm install
npm start            # http://127.0.0.1:8875/
```

| Page | What it does |
|---|---|
| `/` | The hub: a card per element type (tree, forest, grass and shrubs, buildings, props, vehicles, shadows) that opens its own world, and one world with everything together |
| `/tree.html` | One tree and the impostor variants side by side, with look, colour error, silhouette, shadow and GPU cost |
| `/lod-chain/` | A 32 x 32 forest with the two LOD chains. Press **T** to toggle between them; the cursor shows each tree's distance and tier; **Measure** times every chain |
| `/lod-chain/similarity.html` | The distance sweep (table 1) and the per-kind cost (table 2), saved to `results/` |
| `/foliage/` | Grass and shrubs: the game's method against impostor options (pick with the drop-downs; **Measure** times and scores them all) |
| `/town/` | 1,000 game buildings: building levels and baked boxes, cascaded against near + baked shadows (drop-downs; **Measure**). `?layers=` picks what the world holds: `buildings`, `props`, `units`, `trees`, `shrubs`, `grass` (comma list) or `all`; `?pose=`, `?building=`, `?shadow=`, `?prop=`, `?unit=` set the starting view and methods |
| `/infantry/` | 600 soldiers with rifles, launchers and machine guns aiming up and down: the game's levels, rig-driven weapon impostors, whole-kit impostors (**Similarity sweep**, **Measure cost**; needs `local/infantry`) |
| `/findings.html` | The full write-up with charts, including the in-game numbers |

`window.__ab()` on `/lod-chain/` runs the interleaved Huang / Claude timing.

**The camera** (`fly.js`, the same in every world): drag to look; **W / S** fly along the view, so looking down and
pressing W lowers the camera; **A / D** sideways; **Space / E** up, **Q / C** down; **Shift** x5, **Alt** x0.2; the
**wheel**, the keys **1-6** (2 / 10 / 40 / 150 / 500 / 1,500 m/s) or the **speed box** at the bottom right (presets
and a slider to 3,000 m/s) set the base speed; **G** switches to level walk (W / S keep the height). The pose list still
jumps to a fixed view. Every page shows its frames a second, mean and worst frame time at the top right (`fps.js`).

**The tree.** By default the pages draw a procedural broadleaf generated in `tree-source.js` (LOD0 and LOD1, no
outside assets), so your numbers will differ from the tables above. To use your own tree, add
`?tree=<url to a .glb>&tree1=<its LOD1 .glb>`. On `/`, `&chain=<Florasynth "Export all LODs" .glb>` adds Florasynth's
own impostor sheet as panels. The game's Florasynth tree is not included, because its licence covers the game, not
redistribution.

## Files

- `app.js`: tree loader, the octahedral baker (hemi-octahedral N x N views (or full octahedral, for objects that turn every way), coverage-preserving alpha mips, colour + normal + depth), the impostor
  material (snap / 2-view / 3-view, depth parallax, star and strip cards) and the look metrics
- `lod-chain/chain.js`: the forest and the chain switching
- `lod-chain/similarity.js`: the distance sweep
- `foliage/foliage.js`: the grass (the game's patch walk and card shader, kept-card blocks, clump impostors) and the
  shrubs (three mesh levels, instanced impostors)
- `town/town.js`: the town (the game's building levels, the baked box atlas, the baked sun shadow and the near live map)
- `index.html`: the hub; `fly.js`: the free camera every world uses; `fps.js`: the frame counter
- `foliage/cover.js`: the grass cards, shrub mesh levels and instanced impostor cards (the foliage page and the town)
- `infantry/infantry.js`: the soldiers, their weapons, the look sweep and the crowd cost
- `town/kinds.js`: props and vehicles (GLB and the game's `.btx` textures, near / far levels, turned impostors)
- `assets/town-bakhmut.bin`: the 1,000 buildings (see `assets/README.md` for its licence)
- `tree-source.js`: the procedural tree and shrub
- `results/`: the JSON results of the runs above

Code: MIT. Screenshots in `findings/` are from Dusk Unto Shadows.
