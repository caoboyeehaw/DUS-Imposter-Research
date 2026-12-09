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

## Run it

Needs Node 18+ and a browser with WebGPU (Chrome or Edge).

```
npm install
npm start            # http://127.0.0.1:8875/
```

| Page | What it does |
|---|---|
| `/` | The lab: one tree and the impostor variants side by side, with look, colour error, silhouette, shadow and GPU cost |
| `/lod-chain/` | A 32 x 32 forest with the two LOD chains. Press **T** to toggle between them; **WASD** to move, Q/E to go down/up, Shift to go faster, drag to look; the cursor shows each tree's distance and tier; **Measure** times every chain |
| `/lod-chain/similarity.html` | The distance sweep (table 1) and the per-kind cost (table 2), saved to `results/` |
| `/findings.html` | The full write-up with charts, including the in-game numbers |

`window.__ab()` on `/lod-chain/` runs the interleaved Huang / Claude timing.

**The tree.** By default the pages draw a procedural broadleaf generated in `tree-source.js` (LOD0 and LOD1, no
outside assets), so your numbers will differ from the tables above. To use your own tree, add
`?tree=<url to a .glb>&tree1=<its LOD1 .glb>`. On `/`, `&chain=<Florasynth "Export all LODs" .glb>` adds Florasynth's
own impostor sheet as panels. The game's Florasynth tree is not included, because its licence covers the game, not
redistribution.

## Files

- `app.js`: tree loader, the octahedral baker (hemi-octahedral N x N views, colour + normal + depth), the impostor
  material (snap / 2-view / 3-view, depth parallax, star and strip cards) and the look metrics
- `lod-chain/chain.js`: the forest and the chain switching
- `lod-chain/similarity.js`: the distance sweep
- `tree-source.js`: the procedural tree
- `results/`: the JSON results of the runs above

Code: MIT. Screenshots in `findings/` are from Dusk Unto Shadows.
