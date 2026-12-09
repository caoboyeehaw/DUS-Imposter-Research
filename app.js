/* TREE TEST (mr-trees, 8 Dec 2026). One Florasynth tree (fl_plane LOD0, the game's own) beside five ways of drawing it
   as an octahedral impostor, all from the same turning camera. The baker and the impostor shader follow the game's
   impostor lab (Monolith tools/trees/impostor/lab.js): views over the upper hemisphere (hemi-octahedral), each an
   albedo + coverage picture and a normal + depth picture, lit by the same sun and sky as the mesh.

   The methods (panels left to right, top to bottom):
     LOD0          the 3D mesh (reference)
     A snap        8 x 8 views of 64 px, the nearest view only, no depth (the old far picture)
     B game now    8 x 8 views of 128 px, the two nearest views weighted ^4 (the game's blend2, which the impostor switch
                   turns on with treeBillboardSharp), depth parallax
     1 3-view      8 x 8 views of 128 px, the three nearest views blended by their plain weights, depth parallax
     2 3-view + AO candidate 1 with a crown occlusion from the baked depth (texels deep in the crown darker)
     3 12 x 12     candidate 1 with 12 x 12 views (more directions, sharper turns; 2.25 x the texture memory)

   Measure: per method, over a full turn (2 degree steps) at the near and far distance:
     gpu us        GPU time of one render of the tree alone (timestamp queries; 40 renders, mean), near and far
     memory        the method's own textures (both pictures, with mips) and geometry; the JS heap
     look %        SSIM of luminance averaged in blocks (32 across the tree's box), 4 x 4 windows, vs LOD0, mean over the turn
     dE            OKLab distance x 100 of the tree's mean colour vs LOD0 (under 2: not visibly different)
     IoU           silhouette overlap with LOD0
     jump %        share of the tree's pixels that flip (luminance up then down by > 8) between three 0.5 degree steps,
                   minus LOD0's own share: how much the picture jumps while the camera turns */
import * as THREE from "three";
import { Fn, uniform, texture, vec2, vec3, vec4, float, positionGeometry, cameraPosition, modelWorldMatrixInverse, modelWorldMatrix, cameraProjectionMatrix, cameraViewMatrix,
    normalize, cross, dot, abs, max, min, floor, clamp, select, mix, attribute, positionWorld, positionLocal,
    transformNormalToView, step, smoothstep, pow, textureLoad, ivec2, int, cos, sin, length, sign } from "three/tsl";
/* (8 Dec, the user: "spawn like 1,000 trees") ?trees=<n> (default 1024): a side x side square over the same ground (the
   copies closer together as n grows) */
const SIDE = Math.max(2, Math.round(Math.sqrt(+(new URLSearchParams(location.search).get("trees") || 1024)))), TREES = SIDE * SIDE, GAP = 25 * 21 / SIDE;

import { loadTree } from "./tree-source.js";
const Q = new URLSearchParams(location.search);
const P = { url: Q.get("tree") || "procedural", near: +(Q.get("dist") || 40), far: +(Q.get("far") || 150),
    el: +(Q.get("el") || 12), secs: +(Q.get("secs") || 90), PW: +(Q.get("panel") || 400), auto: Q.get("auto") === "1" };
const SUN = (() => { const a = 60 * Math.PI / 180, e = 45 * Math.PI / 180; return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)); })();
const logEl = document.getElementById("log"), log = (s) => { logEl.textContent += s + "\n"; console.log(s); };

/* ---- the tree (a Florasynth export: every mesh a part with its picture and alpha cut) ------------------------------ */
/* the game's tree atlas (TreeGeometry.ts ATLAS_CELLS x ATLAS_ROWS; cells drawn top-down, flipY false as
   TreeSpeciesState.ts TREE_ATLAS): only the tree's own cells are drawn, each 512 px from data/textures/trees-v4 */
async function gltfTree(url, atlas) {
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const gl = await new GLTFLoader().loadAsync(url), parts = [];
    gl.scene.updateMatrixWorld(true);
    gl.scene.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.clone(); if (!o.isSkinnedMesh) g.applyMatrix4(o.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv", "color"].includes(k)) g.deleteAttribute(k);
        const m = o.material, map = m.map || (atlas && atlas.t); if (map && !atlas) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4; }
        const leaf = m.side === THREE.DoubleSide || m.alphaTest > 0 || /leaf/i.test(m.name || "");
        let crown = null; if (leaf) { g.computeBoundingBox(); const b = g.boundingBox; crown = { c: b.getCenter(new THREE.Vector3()), h: b.getSize(new THREE.Vector3()).multiplyScalar(0.5) }; }
        /* (the plane's LOD0 carries no pictures: leaves and bark are white; the game tints them per species. Here a fixed
           linear leaf green and the game's bark mean, the same on the mesh and in every bake) */
        const colour = atlas ? new THREE.Color(1, 1, 1) : map ? m.color.clone() : leaf ? new THREE.Color().setRGB(0.10, 0.17, 0.045) : new THREE.Color().setRGB(0.13, 0.106, 0.064);
        /* (atlas) the leaves cut at the game's 0.42 (layout.json gameAlphaCut) and tinted by COLOR_0 (convert.mjs: the
           leaves' health multiplier); the bark its picture */
        parts.push({ g, map, cut: leaf ? (m.alphaTest > 0 ? m.alphaTest : 0.42) : 0, colour, crown, vcol: !!(atlas && leaf && g.attributes.color) });
    });
    const box = new THREE.Box3(); for (const p of parts) { p.g.computeBoundingBox(); box.union(p.g.boundingBox); }
    const centre = box.getCenter(new THREE.Vector3()); let r = 0;
    for (const p of parts) { const a = p.g.attributes.position; for (let i = 0; i < a.count; i++) r = Math.max(r, Math.hypot(a.getX(i) - centre.x, a.getY(i) - centre.y, a.getZ(i) - centre.z)); }
    let geoBytes = 0, texBytes = 0; const seen = new Set();
    for (const p of parts) { for (const a of Object.values(p.g.attributes)) geoBytes += a.array.byteLength; if (p.g.index) geoBytes += p.g.index.array.byteLength;
        if (!atlas && p.map && p.map.image && !seen.has(p.map)) { seen.add(p.map); texBytes += p.map.image.width * p.map.image.height * 4 * 4 / 3; } }
    const tris = parts.reduce((s, p) => s + (p.g.index ? p.g.index.count : p.g.attributes.position.count) / 3, 0);
    if (atlas) texBytes = atlas.bytes;
    return { parts, sphere: new THREE.Sphere(centre, r * 1.01), h: box.max.y - box.min.y, minY: box.min.y, tris, geoBytes, texBytes };
}
/* a leaf's lighting normal bent 0.7 toward "out of the crown" (the lab's rule: the same on the mesh and in the bake) */
const leafNormal = (p, n) => { if (!p.crown) return n;
    const { c, h } = p.crown, out = positionLocal.sub(vec3(c.x, c.y, c.z)).div(vec3(h.x * h.x, h.y * h.y, h.z * h.z));
    return normalize(mix(n, normalize(out), 0.7)); };
/* (a part with no picture - the export's bark here - is its material colour, opaque) */
const partColour = (p) => { if (!p.map) return { rgb: vec3(p.colour.r, p.colour.g, p.colour.b), a: float(1) };
    const t = texture(p.map), k = vec3(p.colour.r, p.colour.g, p.colour.b); return { rgb: p.vcol ? t.rgb.mul(k).mul(attribute("color", "vec3")) : t.rgb.mul(k), a: t.a }; };

/* ---- the hemi-octahedral grid ------------------------------------------------------------------------------------ */
/* (9 Dec) the full octahedral grid, for things that tilt and roll (a weapon in a soldier's hands): the lower half folded
   over the corners, so every direction has a view */
function unfoldFullJS(i, j, N) {
    const ex = i / (N - 1) * 2 - 1, ez = j / (N - 1) * 2 - 1, y = 1 - Math.abs(ex) - Math.abs(ez);
    const x = y < 0 ? (1 - Math.abs(ez)) * Math.sign(ex) : ex, z = y < 0 ? (1 - Math.abs(ex)) * Math.sign(ez) : ez;
    return new THREE.Vector3(x, y, z).normalize();
}
function unfoldJS(i, j, N) {
    const ex = i / (N - 1) * 2 - 1, ey = j / (N - 1) * 2 - 1, px = (ex + ey) * 0.5, pz = (ex - ey) * 0.5;
    return new THREE.Vector3(px, Math.max(1 - Math.abs(px) - Math.abs(pz), 0), pz).normalize();
}
function frameJS(v) { const r = new THREE.Vector3(0, 1, 0).cross(v); if (r.lengthSq() < 1e-8) r.set(1, 0, 0); r.normalize(); return { r, u: v.clone().cross(r).normalize() }; }

/* ---- the baker (two pictures a view; ss x supersampled, averaged down by coverage; holes filled from neighbours) --- */
async function bake(renderer, tree, N, px, ss, { full = false } = {}) {
    const t0 = performance.now(), W = N * px, big = px * ss, centre = tree.sphere.center.clone(), R = tree.sphere.radius;
    const uR = uniform(new THREE.Vector3()), uU = uniform(new THREE.Vector3()), uD = uniform(new THREE.Vector3()), uC = uniform(centre), uRad = uniform(R);
    const n0 = normalize(attribute("normal", "vec3")), nSeen = select(dot(n0, uD).lessThan(0), n0.negate(), n0);
    const depth = dot(positionWorld.sub(uC), uD).div(uRad.mul(2)).add(0.5);
    const normalOut = (p) => { const n = leafNormal(p, nSeen); return vec4(vec3(dot(n, uR), dot(n, uU), dot(n, uD)).mul(0.5).add(0.5), clamp(depth, 0, 1)); };
    const scene = new THREE.Scene(); scene.background = null;
    const meshes = tree.parts.map((p) => {
        const c = partColour(p);
        const mA = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, alphaTest: p.cut }); mA.colorNode = vec4(c.rgb.pow(1 / 2.2), 1); mA.opacityNode = c.a; mA.toneMapped = false;
        const mN = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, alphaTest: p.cut }); mN.colorNode = vec4(0, 0, 0, 1); mN.outputNode = normalOut(p); mN.opacityNode = c.a; mN.toneMapped = false;
        const mesh = new THREE.Mesh(p.g, mA); mesh.frustumCulled = false; mesh.userData.pass = [mA, mN]; scene.add(mesh); return mesh;
    });
    const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0.01, R * 4);
    const rt = new THREE.RenderTarget(big, big, { depthBuffer: true }); rt.texture.minFilter = rt.texture.magFilter = THREE.NearestFilter;
    const albedo = new Uint8Array(W * W * 4), normal = new Uint8Array(W * W * 4), clear = new THREE.Color(0, 0, 0);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const v = (full ? unfoldFullJS : unfoldJS)(i, j, N), { r, u } = frameJS(v);
        uR.value.copy(r); uU.value.copy(u); uD.value.copy(v);
        cam.position.copy(centre).addScaledVector(v, R * 2); cam.up.copy(u); cam.lookAt(centre); cam.updateMatrixWorld();
        const pics = [];
        for (let pass = 0; pass < 2; pass++) {
            for (const mesh of meshes) mesh.material = mesh.userData.pass[pass];
            renderer.setRenderTarget(rt); renderer.setClearColor(clear, 0); renderer.clear(); renderer.render(scene, cam);
            pics.push(await renderer.readRenderTargetPixelsAsync(rt, 0, 0, big, big));
        }
        renderer.setRenderTarget(null);
        writeCell(pics[0], pics[1], big, ss, px, i, j, W, albedo, normal);
    }
    rt.dispose();
    dilate(albedo, normal, W, 6);
    const make = (data, srgb, mips = null) => { const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        if (mips) { t.mipmaps = mips; t.generateMipmaps = false; } else t.generateMipmaps = true;
        t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    log(`baked ${N}x${N} views of ${px} px (x${ss}) = ${W} px atlas in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return { N, px, W, centre, R, full, albedo: make(albedo, true, COVERAGE_MIPS ? coverageMips(albedo, W, px, 0.5) : null), normal: make(normal, false), bytes: W * W * 4 * 2 * 4 / 3 };
}
/* (9 Dec) the albedo's mip chain built here, each view's alpha scaled per level so the share of its texels over the cut
   stays the full-size picture's (I. Castano, "Computing alpha mipmaps", 2010). Averaged alpha falls under the cut where a
   part is thinner than a texel, so a pylon's lattice, a lamp post or a fence's wire went missing a few levels down and the
   impostor lost look with distance (props sweep: street light 95 at its gate, 53 at 4x). ?covmips=0: the GPU's plain mips */
const COVERAGE_MIPS = new URLSearchParams(globalThis.location?.search || "").get("covmips") !== "0";

function coverageMips(src, W, cell, cut) {
    const levels = [{ data: src, width: W, height: W }];
    let prev = Float32Array.from(src), w = W, c = cell;
    const cov0 = new Float32Array((W / cell) ** 2), nc = W / cell, k0 = cut * 255;
    for (let j = 0; j < nc; j++) for (let i = 0; i < nc; i++) { let n = 0;
        for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) if (src[((j * cell + y) * W + i * cell + x) * 4 + 3] > k0) n++;
        cov0[j * nc + i] = n / (cell * cell); }
    while (w > 1) {
        const w2 = w >> 1, raw = new Float32Array(w2 * w2 * 4);
        for (let y = 0; y < w2; y++) for (let x = 0; x < w2; x++) for (let ch = 0; ch < 4; ch++) {
            const at = (xx, yy) => prev[(yy * w + xx) * 4 + ch];
            raw[(y * w2 + x) * 4 + ch] = (at(2 * x, 2 * y) + at(2 * x + 1, 2 * y) + at(2 * x, 2 * y + 1) + at(2 * x + 1, 2 * y + 1)) / 4; }
        w = w2; c = Math.max(1, c >> 1); prev = raw;
        const out = new Uint8Array(w * w * 4);
        for (let q = 0; q < raw.length; q++) out[q] = Math.min(255, Math.round(raw[q]));
        if (c >= 2) for (let j = 0; j < nc; j++) for (let i = 0; i < nc; i++) {
            const want = cov0[j * nc + i]; if (want <= 0) continue;
            const frac = (s) => { let n = 0; for (let y = 0; y < c; y++) for (let x = 0; x < c; x++) if (raw[((j * c + y) * w + i * c + x) * 4 + 3] * s > k0) n++; return n / (c * c); };
            let lo = 0.5, hi = 8; for (let it = 0; it < 12; it++) { const mid = (lo + hi) / 2; if (frac(mid) < want) lo = mid; else hi = mid; }
            const s = hi; for (let y = 0; y < c; y++) for (let x = 0; x < c; x++) { const q = ((j * c + y) * w + i * c + x) * 4 + 3; out[q] = Math.min(255, Math.round(raw[q] * s)); }
        }
        levels.push({ data: out, width: w, height: w });
    }
    return levels;
}
function writeCell(a, nb, big, ss, px, ci, cj, W, albedo, normal) {
    for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) {
        let cr = 0, cg = 0, cb = 0, ca = 0, nr = 0, ng = 0, nbb = 0, nd = 0;
        for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
            const yy = big - 1 - (y * ss + sy), k = (yy * big + x * ss + sx) * 4, w = a[k + 3] / 255;
            cr += a[k] * w; cg += a[k + 1] * w; cb += a[k + 2] * w; ca += w; nr += nb[k] * w; ng += nb[k + 1] * w; nbb += nb[k + 2] * w; nd += nb[k + 3] * w;
        }
        const o = (((cj * px + y) * W) + ci * px + x) * 4, inv = ca > 0 ? 1 / ca : 0;
        albedo[o] = cr * inv; albedo[o + 1] = cg * inv; albedo[o + 2] = cb * inv; albedo[o + 3] = 255 * Math.min(1, 1.6 * ca / (ss * ss));
        normal[o] = ca > 0 ? nr * inv : 128; normal[o + 1] = ca > 0 ? ng * inv : 128; normal[o + 2] = ca > 0 ? nbb * inv : 255; normal[o + 3] = ca > 0 ? nd * inv : 128;
    }
}
function dilate(albedo, normal, W, rings) {
    for (let pass = 0; pass < rings; pass++) {
        const filled = new Uint8Array(W * W);
        for (let i = 0; i < W * W; i++) filled[i] = albedo[i * 4 + 3] > 0 || albedo[i * 4] + albedo[i * 4 + 1] + albedo[i * 4 + 2] > 0 ? 1 : 0;
        for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
            const i = y * W + x; if (filled[i]) continue;
            let s0 = 0, s1 = 0, s2 = 0, n0 = 0, n1 = 0, n2 = 0, n3 = 0, c = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= W) continue;
                const k = yy * W + xx; if (!filled[k]) continue;
                s0 += albedo[k * 4]; s1 += albedo[k * 4 + 1]; s2 += albedo[k * 4 + 2]; n0 += normal[k * 4]; n1 += normal[k * 4 + 1]; n2 += normal[k * 4 + 2]; n3 += normal[k * 4 + 3]; c++;
            }
            if (c) { albedo[i * 4] = s0 / c; albedo[i * 4 + 1] = s1 / c; albedo[i * 4 + 2] = s2 / c; normal[i * 4] = n0 / c; normal[i * 4 + 1] = n1 / c; normal[i * 4 + 2] = n2 / c; normal[i * 4 + 3] = n3 / c; }
        }
    }
}

/* ---- Florasynth's own octahedral impostor (the user, 8 Dec; florasynth.com/docs/levels_of_detail "Octahedral Impostor"):
   64 views over the upper hemisphere (8 x 8, the same fold as here), view (i, j) in column i, row j from the TOP of the image,
   each view's own picture with its up at the top; normal map in the view's (right, up, view) frame, its alpha the depth toward
   the viewer across the sphere's diameter. fl_plane/chain.glb carries the sheet Florasynth exported for this tree (images
   asset.extras.chain.impostor.col / nor) and its centre and radius. Copied here into this test's layout (rows within a
   view flipped) so the same shader and card shapes read it */
async function florasynthImpostor(url) {
    const buf = await (await fetch(url)).arrayBuffer(), dv = new DataView(buf), n = dv.getUint32(12, true), j = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, n)));
    const bin = 20 + n + 8, imp = j.asset.extras.chain.impostor;
    const pic = async (k) => { const im = j.images[k], bv = j.bufferViews[im.bufferView], bm = await createImageBitmap(new Blob([new Uint8Array(buf, bin + (bv.byteOffset || 0), bv.byteLength)], { type: im.mimeType }), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
        const c = new OffscreenCanvas(bm.width, bm.height), x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bm, 0, 0); return { w: bm.width, d: x.getImageData(0, 0, bm.width, bm.height).data }; };
    const A = await pic(imp.col), Nn = await pic(imp.nor), N = imp.grid, W = A.w, px = W / N;
    const flip = (src) => { const o = new Uint8Array(W * W * 4); for (let cj = 0; cj < N; cj++) for (let y = 0; y < px; y++) o.set(src.subarray(((cj * px + y) * W) * 4, ((cj * px + y + 1) * W) * 4), ((cj * px + px - 1 - y) * W) * 4); return o; };
    const make = (data, srgb) => { const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    log(`Florasynth's impostor sheet: ${N}x${N} views of ${px} px = ${W} px (chain.glb), radius ${imp.radius.toFixed(2)} m`);
    return { N, px, W, centre: new THREE.Vector3(...imp.centre), R: imp.radius, albedo: make(flip(A.d), true), normal: make(flip(Nn.d), false), bytes: W * W * 4 * 2 * 4 / 3 };
}

/* ---- the impostor material: mode snap | two4 | three | fs (Florasynth's docs shader: three views, no depth); ao (crown occlusion from depth) ---------------------------- */
/* inst (foliage/, 8 Dec): a vec4 node (x, y, z offset, scale) per instance - one identity-transform mesh of instanced
   cards, each card the impostor of the baked plant moved and scaled; null: the mesh's own transform places it */
/* yaw (town/, 8 Dec): a float node, each instance's turn about up (radians); the views are read in the turned frame and
   the card and normals turned back (quad cards only) */
/* yaw: a turn about up per instance (a float node), or a whole rotation { toL, toW } (world to the baked frame and back:
   a rigged weapon's matrix, read from the same instance data the mesh draws with) */
/* ?surfdepth=0: the card's own depth (the plane through the middle), as before 9 Dec */
const SHADOW_STEPS = +(new URLSearchParams(location.search).get("shbias") ?? 0);
const SURFACE_DEPTH = new URLSearchParams(location.search).get("surfdepth") !== "0";
function impostorMaterial(I, mode, ao, shape = "quad", inst = null, yaw = null) {
    const rot = yaw && yaw.toL ? yaw : null, yc = yaw && !rot ? cos(yaw) : null, ys = yaw && !rot ? sin(yaw) : null;
    const toL = (d) => (rot ? rot.toL(d) : yaw ? vec3(d.x.mul(yc).sub(d.z.mul(ys)), d.y, d.x.mul(ys).add(d.z.mul(yc))) : d);
    const toW = (d) => (rot ? rot.toW(d) : yaw ? vec3(d.x.mul(yc).add(d.z.mul(ys)), d.y, d.x.mul(ys).negate().add(d.z.mul(yc))) : d);
    const N = I.N, uC = inst ? inst.xyz.add(toW(vec3(I.centre.x, I.centre.y, I.centre.z)).mul(inst.w)) : uniform(I.centre), uRad = inst ? inst.w.mul(I.R) : uniform(I.R);
    const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9, metalness: 0, alphaTest: 0.5 });
    const rightOf = (v) => { const r = cross(vec3(0, 1, 0), v); return select(dot(r, r).greaterThan(1e-8), normalize(r), vec3(1, 0, 0)); };
    const camW = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz, camObj = yaw ? uC.add(toL(camW.sub(uC))) : camW;
    const viewOf = () => { const v = camObj.sub(uC); return I.full ? normalize(v) : normalize(vec3(v.x, max(v.y, 0.0001), v.z)); };
    m.positionNode = Fn(() => { const v = viewOf(), r = rightOf(v), u = cross(v, r); return uC.add(toW(r.mul(positionGeometry.x).add(u.mul(positionGeometry.y))).mul(uRad)); })();
    let fold = (d) => { const q = d.xz.div(abs(d.x).add(abs(d.y)).add(abs(d.z))); return vec2(q.x.add(q.y), q.x.sub(q.y)); };
    let unfold = (c) => { const e = c.div(N - 1).mul(2).sub(1), p = vec2(e.x.add(e.y), e.x.sub(e.y)).mul(0.5); return normalize(vec3(p.x, max(float(1).sub(abs(p.x)).sub(abs(p.y)), 0), p.y)); };
    if (I.full) {   /* the full octahedron (unfoldFullJS) */
        fold = (d) => { const n = d.div(abs(d.x).add(abs(d.y)).add(abs(d.z)));
            return select(n.y.greaterThanEqual(0), n.xz, vec2(float(1).sub(abs(n.z)).mul(sign(n.x)), float(1).sub(abs(n.x)).mul(sign(n.z)))); };
        unfold = (c) => { const e = c.div(N - 1).mul(2).sub(1), y = float(1).sub(abs(e.x)).sub(abs(e.y)), lo = y.lessThan(0);
            return normalize(vec3(select(lo, float(1).sub(abs(e.y)).mul(sign(e.x)), e.x), y, select(lo, float(1).sub(abs(e.x)).mul(sign(e.y)), e.y))); };
    }
    const cam = camObj, ray = toL(positionLocal.sub(camW)), v0 = viewOf();
    const g = fold(v0).mul(0.5).add(0.5).mul(N - 1), base = clamp(floor(g), 0, N - 2), f = g.sub(base), lower = f.x.add(f.y).lessThan(1);
    const cA = select(lower, base, base.add(1)), cB = base.add(vec2(1, 0)), cC = base.add(vec2(0, 1));
    let wA = select(lower, float(1).sub(f.x).sub(f.y), f.x.add(f.y).sub(1)), wB = select(lower, f.x, float(1).sub(f.y)), wC = select(lower, f.y, float(1).sub(f.x));
    const best = select(wA.greaterThanEqual(max(wB, wC)), cA, select(wB.greaterThanEqual(wC), cB, cC));
    if (shape !== "quad") {
        /* (card shapes) the card cut to the outline of the view(s) it draws: snap - the nearest view's outline; blends - the
           union outline of the blend triangle's three views (cardShapes). One row of the shape table per view / triangle */
        const T = cardShapes(I, mode === "snap")[shape], idx = mode === "snap" ? best.y.mul(N).add(best.x) : base.y.mul(N - 1).add(base.x).mul(2).add(select(lower, float(0), float(1)));
        const ld = (k) => textureLoad(T, ivec2(int(k), int(idx))).r;
        let xy;
        if (shape === "star") { const k = positionGeometry.x, a = k.mul(2 * Math.PI / SPOKES); xy = vec2(cos(a), sin(a)).mul(ld(k)).mul(positionGeometry.y); }
        else { const j = positionGeometry.x; xy = vec2(select(positionGeometry.y.greaterThan(0.5), ld(j.mul(2).add(1)), ld(j.mul(2))), mix(ld(16), ld(17), j.add(positionGeometry.z).div(STRIPS))); }
        /* perspective: a texel in front of the card plane shows further out on it, at most D / (D - R) */
        const Dc = length(camObj.sub(uC)), sc = Dc.div(max(Dc.sub(uRad), uRad.mul(0.25)));
        m.positionNode = Fn(() => { const v = viewOf(), r = rightOf(v), u = cross(v, r);
            /* the outline is in its set's first view's frame (cA / the snapped view): into the card's frame */
            const vA = unfold(mode === "snap" ? best : cA), rA = rightOf(vA), uA = cross(vA, rA), Q = rA.mul(xy.x).add(uA.mul(xy.y));
            const xyS = clamp(vec2(dot(Q, r), dot(Q, u)).mul(sc), -1, 1);
            return uC.add(r.mul(xyS.x).add(u.mul(xyS.y)).mul(uRad)); })();
    }
    const sample = (cell, parallax) => {
        const v = unfold(cell), r = rightOf(v), u = cross(v, r);
        const at = (o) => { const t = dot(uC.add(v.mul(o)).sub(cam), v).div(dot(ray, v)), q = cam.add(ray.mul(t)).sub(uC); return vec2(dot(q, r), dot(q, u)).div(uRad.mul(2)).add(0.5); };
        const uvOf = (local) => cell.add(clamp(local, 0.002, 0.998)).div(N);
        let local = at(float(0));
        if (parallax) for (let k = 0; k < 2; k++) { const d = texture(I.normal, uvOf(local)).a; local = at(d.sub(0.5).mul(uRad.mul(2))); }
        const inside = step(0, local.x).mul(step(local.x, 1)).mul(step(0, local.y)).mul(step(local.y, 1));
        const c = texture(I.albedo, uvOf(local)), nt = texture(I.normal, uvOf(local)), nn = nt.xyz.mul(2).sub(1);
        /* (ao) the crown's own shade: a texel seen deep in the crown (baked depth toward the viewer below the crown's front)
           darker, down to 0.55 */
        const occ = ao ? mix(float(0.55), float(1), smoothstep(0.3, 0.75, nt.a)) : float(1);
        return { col: c.rgb.mul(occ), a: c.a.mul(inside), n: r.mul(nn.x).add(u.mul(nn.y)).add(v.mul(nn.z)), d: nt.a };
    };
    let col, a, n, dep;
    if (mode === "snap") {
        const s = sample(best, false);
        col = s.col; a = s.a; n = s.n; dep = s.d;
    } else {
        if (mode === "two4") {
            /* the game's blend2: the two larger of the three weights, each to the 4th power (the smallest dropped) */
            const lo = min(wA, min(wB, wC)).add(1e-6);
            wA = pow(wA, 4).mul(step(lo, wA)); wB = pow(wB, 4).mul(step(lo, wB)); wC = pow(wC, 4).mul(step(lo, wC));
            const s = wA.add(wB).add(wC).max(1e-6); wA = wA.div(s); wB = wB.div(s); wC = wC.div(s);
        }
        const px = mode !== "fs", A = sample(cA, px), B = sample(cB, px), C = sample(cC, px);
        const ka = wA.mul(A.a), kb = wB.mul(B.a), kc = wC.mul(C.a), ks = max(ka.add(kb).add(kc), 1e-5);
        col = A.col.mul(ka).add(B.col.mul(kb)).add(C.col.mul(kc)).div(ks); a = wA.mul(A.a).add(wB.mul(B.a)).add(wC.mul(C.a));
        n = A.n.mul(ka).add(B.n.mul(kb)).add(C.n.mul(kc)); dep = A.d.mul(ka).add(B.d.mul(kb)).add(C.d.mul(kc)).div(ks);
    }
    /* (9 Dec, the user: impostor cars and houses "don't become lighted") the shadow is looked up where the picture's surface
       is - along the view ray at the baked depth - not on the card: on the card plane, through the middle of the object,
       half the object sat behind its own shadow card and went dark (car seen with the sun behind the camera: 0.65 of the
       model's brightness). The same point's depth is written, in the shadow pass too (three takes the shadow depth from
       depthNode), so the caster is the picture's surface and not a plane through the middle */
    const tS = dot(uC.add(v0.mul(dep.sub(0.5).mul(uRad.mul(2)))).sub(cam), v0).div(dot(ray, v0));
    const surfW = modelWorldMatrix.mul(vec4(camW.add(positionLocal.sub(camW).mul(tS)), 1)).xyz, clipS = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(surfW, 1)));
    /* (9 Dec, test hook) ?shbias=N moves the shadow lookup out along the surface normal by N steps of the 8-bit baked depth.
       Tried at 2 against the cars that read dark from the side away from the sun (0.72-0.83 of the model with shadows,
       1.0 without): no change (car 0.811, pickup 0.718), so that gap is not self-shadow speckle. Off by default */
    const surfR = SHADOW_STEPS > 0 ? surfW.add(normalize(toW(n)).mul(uRad.mul(2 * SHADOW_STEPS / 255))) : surfW;
    m.receivedShadowPositionNode = surfR; if (SURFACE_DEPTH) m.depthNode = clipS.z.div(clipS.w);
    /* (three takes a shadow's cut-out from maskShadowNode, not from opacityNode / alphaTest) */
    m.maskShadowNode = a.greaterThan(0.5);
    m.colorNode = col; m.opacityNode = a; m.normalNode = transformNormalToView(normalize(toW(n))).normalize();
    return m;
}

/* ---- card shapes (the user, 8 Dec: the "strips vs star" post - kvyverse octahedral impostors): instead of the square
   card (2 triangles), a card cut to the tree's outline so fewer empty pixels run the impostor shader.
     strips  8 horizontal strips, each from the outline's left to its right edge (16 triangles, 32 vertices)
     star    a fan of 16 triangles from the card centre to 16 points on the outline (16 triangles, 17 vertices)
   Per view (snap) or per blend triangle (its three views' union), from the baked coverage (alpha >= 0.25). Margins: 1.5
   texels for filtering; for the blends each texel's |baked depth| x tan(the triangle's widest angle) - the parallax can move
   a texel that far between its views - and, in the shader, the perspective D / (D - R). The cut-off it still leaves is
   measured against the square card */
const SPOKES = 16, STRIPS = 8, SHAPE_W = 18;
function cardShapes(I, snap) {
    const key = snap ? "_shSnap" : "_shTri"; if (I[key]) return I[key];
    const t0 = performance.now(), { N, px, W } = I, A = I.albedo.image.data, Dp = I.normal.image.data, tex = 2 / px;
    const pts = [];
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const L = [];
        for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) { const o = ((j * px + y) * W + i * px + x) * 4; if (A[o + 3] < 64) continue;
            L.push((x + 0.5) / px * 2 - 1, (y + 0.5) / px * 2 - 1, (Dp[o + 3] / 255 - 0.5) * 2); }
        pts.push(new Float32Array(L)); }
    /* each view's frame (right, up, view) as the shader's rightOf / cross; a set's outline lives in its FIRST view's frame
       (the shader's cA, or the snapped view) and the shader turns it into the card's frame */
    const frames = []; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const v = unfoldJS(i, j, N), { r, u } = frameJS(v); frames.push({ r, u, v }); }
    const inFrame = (S) => { const A = frames[S.cells[0][1] * N + S.cells[0][0]], out = [];
        for (const [i, j] of S.cells) { const F = frames[j * N + i], L = pts[j * N + i], o = new Float32Array(L.length);
            for (let k = 0; k < L.length; k += 3) { const x = L[k], y = L[k + 1], d = L[k + 2];
                const Px = F.r.x * x + F.u.x * y + F.v.x * d, Py = F.r.y * x + F.u.y * y + F.v.y * d, Pz = F.r.z * x + F.u.z * y + F.v.z * d;
                o[k] = Px * A.r.x + Py * A.r.y + Pz * A.r.z; o[k + 1] = Px * A.u.x + Py * A.u.y + Pz * A.u.z; o[k + 2] = Math.abs(Px * A.v.x + Py * A.v.y + Pz * A.v.z); }
            out.push(o); } return out; };
    const sets = [];
    if (snap) { for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) sets.push({ cells: [[i, j]], tanA: 0 }); }   /* no parallax: texels stay on the view's plane */
    else for (let by = 0; by < N - 1; by++) for (let bx = 0; bx < N - 1; bx++) for (const up of [0, 1]) {
        const cells = up ? [[bx + 1, by + 1], [bx + 1, by], [bx, by + 1]] : [[bx, by], [bx + 1, by], [bx, by + 1]], d = cells.map(([i, j]) => unfoldJS(i, j, N));
        let a = 0; for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) a = Math.max(a, Math.acos(Math.min(1, d[p].dot(d[q]))));
        sets.push({ cells, tanA: Math.tan(a) }); }
    const strip = new Float32Array(sets.length * SHAPE_W), star = new Float32Array(sets.length * SHAPE_W);
    const c16 = Math.cos(Math.PI / SPOKES), dA = 2 * Math.PI / SPOKES; let sumArea = [0, 0];
    sets.forEach((S, n) => {
        const rad = new Float32Array(SPOKES), xr = new Float32Array(STRIPS * 2).fill(NaN); let y0 = Infinity, y1 = -Infinity;
        const sets3 = inFrame(S);
        for (const L of sets3) { for (let k = 0; k < L.length; k += 3) { const e = L[k + 2] * S.tanA + 1.5 * tex; y0 = Math.min(y0, L[k + 1] - e); y1 = Math.max(y1, L[k + 1] + e); } }
        const h = (y1 - y0) / STRIPS;
        for (const L of sets3) {
            for (let k = 0; k < L.length; k += 3) { const x = L[k], y = L[k + 1], e = L[k + 2] * S.tanA + 1.5 * tex, rho = Math.hypot(x, y), need = (rho + e) / c16;
                if (rho <= e) { for (let q = 0; q < SPOKES; q++) rad[q] = Math.max(rad[q], need); }
                else { const phi = Math.atan2(y, x), dl = Math.asin(e / rho); for (let sct = Math.floor((phi - dl) / dA); sct <= Math.floor((phi + dl) / dA); sct++) { const q = ((sct % SPOKES) + SPOKES) % SPOKES; rad[q] = Math.max(rad[q], need); rad[(q + 1) % SPOKES] = Math.max(rad[(q + 1) % SPOKES], need); } }
                const r0 = Math.max(0, Math.floor((y - e - y0) / h)), r1 = Math.min(STRIPS - 1, Math.floor((y + e - y0) / h));
                for (let r = r0; r <= r1; r++) { if (!(xr[r * 2] <= x - e)) xr[r * 2] = x - e; if (!(xr[r * 2 + 1] >= x + e)) xr[r * 2 + 1] = x + e; } } }
        for (let r = 0; r < STRIPS * 2; r++) strip[n * SHAPE_W + r] = Number.isNaN(xr[r]) ? 0 : xr[r];
        strip[n * SHAPE_W + 16] = Number.isFinite(y0) ? y0 : 0; strip[n * SHAPE_W + 17] = Number.isFinite(y1) ? y1 : 0;
        star.set(rad, n * SHAPE_W);
        let aSt = 0; for (let r = 0; r < STRIPS; r++) aSt += Math.max(0, Math.min(1, xr[r * 2 + 1] || 0) - Math.max(-1, xr[r * 2] || 0)) * h;
        let aSr = 0; for (let q = 0; q < SPOKES; q++) aSr += 0.5 * rad[q] * rad[(q + 1) % SPOKES] * Math.sin(dA);
        sumArea[0] += aSt / 4; sumArea[1] += Math.min(aSr, 4) / 4;
    });
    const mk = (data) => { const t = new THREE.DataTexture(data, SHAPE_W, sets.length, THREE.RedFormat, THREE.FloatType); t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true; return t; };
    log(`card shapes ${N}x${N} ${snap ? "per view" : "per blend triangle"}: ${sets.length} outlines, mean card area strips ${(100 * sumArea[0] / sets.length).toFixed(0)} % / star ${(100 * sumArea[1] / sets.length).toFixed(0)} % of the square, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return (I[key] = { tex: null, strips: mk(strip), star: mk(star), sets: sets.length, bytes: sets.length * SHAPE_W * 4 * 2 });
}
function shapeGeometry(shape) {
    const pos = [], idx = [];
    if (shape === "star") { pos.push(0, 0, 0); for (let k = 0; k < SPOKES; k++) pos.push(k, 1, 0); for (let k = 0; k < SPOKES; k++) idx.push(0, 1 + k, 1 + (k + 1) % SPOKES); }
    else for (let j = 0; j < STRIPS; j++) { const b = pos.length / 3; pos.push(j, 0, 0, j, 1, 0, j, 1, 1, j, 0, 1); idx.push(b, b + 1, b + 2, b, b + 2, b + 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); return g;
}

/* ---- metrics on read-back pixels (RGBA8, rows bottom first: orientation does not matter for these) ---------------- */
const lumOf = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
function treeMask(img, bg, n) { const m = new Uint8Array(n); for (let k = 0; k < n; k++) { const i = k * 4; m[k] = Math.abs(img[i] - bg[i]) + Math.abs(img[i + 1] - bg[i + 1]) + Math.abs(img[i + 2] - bg[i + 2]) > 24 ? 1 : 0; } return m; }
function boxOf(mask, S) { let x0 = S, y0 = S, x1 = -1, y1 = -1; for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (mask[y * S + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }; }
function lookSsim(a, b, box, S) {
    const f = Math.max(1, Math.round(box.w / 32)), dw = Math.floor(box.w / f), dh = Math.floor(box.h / f);
    const down = (img) => { const o = new Float32Array(dw * dh); for (let y = 0; y < dh * f; y++) for (let x = 0; x < dw * f; x++) o[Math.floor(y / f) * dw + Math.floor(x / f)] += lumOf(img, ((box.y + y) * S + box.x + x) * 4) / (f * f); return o; };
    const A = down(a), B = down(b), C1 = 6.5025, C2 = 58.5225; let sum = 0, n = 0;
    for (let y0 = 0; y0 + 4 <= dh; y0 += 2) for (let x0 = 0; x0 + 4 <= dw; x0 += 2) {
        let ma = 0, mb = 0, va = 0, vb = 0, cv = 0;
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const k = (y0 + y) * dw + x0 + x; ma += A[k]; mb += B[k]; }
        ma /= 16; mb /= 16;
        for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const k = (y0 + y) * dw + x0 + x, da = A[k] - ma, db = B[k] - mb; va += da * da; vb += db * db; cv += da * db; }
        va /= 15; vb /= 15; cv /= 15; sum += ((2 * ma * mb + C1) * (2 * cv + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
    }
    return n ? sum / n : 0;
}
function oklab(r, g, b) {
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    r = lin(r); g = lin(g); b = lin(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * q, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * q, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * q];
}
function meanDE(a, b, ma, mb, n) {
    const sa = [0, 0, 0], sb = [0, 0, 0]; let c = 0;
    for (let k = 0; k < n; k++) if (ma[k] || mb[k]) { for (let j = 0; j < 3; j++) { sa[j] += a[k * 4 + j]; sb[j] += b[k * 4 + j]; } c++; }
    if (!c) return 0; const A = oklab(sa[0] / c, sa[1] / c, sa[2] / c), B = oklab(sb[0] / c, sb[1] / c, sb[2] / c);
    return 100 * Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

/* ---- the app ------------------------------------------------------------------------------------------------------- */
async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    const PW = P.PW, COLS = 4, ROWS = 3; renderer.setPixelRatio(1); renderer.setSize(PW * COLS, PW * ROWS);
    document.getElementById("view").appendChild(renderer.domElement);
    await renderer.init();
    const gpuTime = renderer.backend.isWebGPUBackend && renderer.backend.device && renderer.backend.device.features.has("timestamp-query");
    log("backend " + (renderer.backend.isWebGPUBackend ? "WebGPU" : "WebGL2 fallback") + "; GPU timestamps " + (gpuTime ? "yes" : "NO (gpu us blank)"));
    /* fl_plane: leaves cell 32 (fs_leaf_sycamore), bark cell 36 (fs_bark_brown), the 4 x 12 atlas (layout.json "plane") */
    const tree = await loadTree(0, gltfTree);
    log(`tree ${P.url.split("/").slice(-2).join("/")}: ${Math.round(tree.tris)} triangles, ${tree.parts.length} parts, ${tree.h.toFixed(1)} m tall, sphere ${tree.sphere.radius.toFixed(1)} m`);
    /* (the user, 8 Dec: "use the florasynth tree") the 7th panel is the same fl_plane LOD0 without pictures: flat leaf
       green and bark mean, as the test drew it before the atlas */
    const tree1 = await loadTree(1, gltfTree);
    const I64 = await bake(renderer, tree, 8, 64, 2), I128 = await bake(renderer, tree, 8, 128, 2), I12 = await bake(renderer, tree, 12, 128, 2);
    /* ?chain=<a Florasynth "Export all LODs" GLB>: its own octahedral sheet as the F panels; without it those panels show
       other candidates (Florasynth's files are not in this repository) */
    const IFS = Q.get("chain") ? await florasynthImpostor(Q.get("chain")) : null, I256 = IFS ? null : await bake(renderer, tree, 8, 256, 2);
    const methods = [
        { name: "LOD0 mesh", sub: "the 3D tree (reference)", mesh: true, bytes: tree.geoBytes + tree.texBytes },
        { name: "A snap", sub: "8x8 views, 64 px, nearest view, no depth", I: I64, mode: "snap" },
        { name: "B game, switch OFF", sub: "8x8, 128 px, 2 views ^4 (blend2) + depth", I: I128, mode: "two4" },
        { name: "1  3-view blend", sub: "8x8, 128 px, 3 views plain + depth", I: I128, mode: "three" },
        { name: "2  3-view + AO", sub: "as 1, crown shade from baked depth", I: I128, mode: "three", ao: true },
        { name: "3  12x12 views = game, switch ON", sub: "12x12, 128 px, 3 views plain + depth", I: I12, mode: "three" },
        { name: "LOD1 mesh", sub: "same leaves, cheaper bark", mesh: true, src: tree1, bytes: tree1.geoBytes + tree1.texBytes },
        IFS ? { name: "F  Florasynth's own impostor", sub: `their 8x8 sheet (${IFS.px} px views) + their docs shader: 3 views, no depth`, I: IFS, mode: "fs" }
            : { name: "4  8x8 256 px", sub: "8x8, 256 px, 3 views plain + depth", I: I256, mode: "three" },
        /* (the user, 8 Dec: the "strips vs star" post) cut cards as views of their own */
        { name: "3 + strips", sub: "12x12 (game, switch ON) on 8 strips", I: I12, mode: "three", card: "strips" },
        { name: "3 + star", sub: "12x12 (game, switch ON) on a 16-triangle star", I: I12, mode: "three", card: "star" },
        IFS ? { name: "F + strips", sub: "Florasynth's own on 8 strips", I: IFS, mode: "fs", card: "strips" } : { name: "A + star", sub: "snap (1 view, no depth) on a star", I: I128, mode: "snap", card: "star" },
        IFS ? { name: "F + star", sub: "Florasynth's own on a 16-triangle star", I: IFS, mode: "fs", card: "star" } : { name: "4 + star", sub: "8x8 256 px on a star", I: I256, mode: "three", card: "star" },
    ];
    const SHAPES = ["quad", "strips", "star"];
    const ground = new THREE.CircleGeometry(400, 64), groundMat = new THREE.MeshStandardNodeMaterial({ color: 0x6f7a4e, roughness: 1 }), quad = new THREE.PlaneGeometry(2, 2);
    /* shadows: the sun's map 2048 px over r metres round the tree's foot (35 m for a panel, 330 m for the forest); trees cast
       and the meshes shade themselves; an impostor's card does not receive (a camera-facing card would cut its own shadow
       card in half). The trees sit on layer 1 so a camera without it sees their shadows alone (the shadow measure) */
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const makeScene = (bg, r = 35) => { const s = new THREE.Scene(); s.background = new THREE.Color(bg);
        const sun = new THREE.DirectionalLight(0xffffff, 2.6), foot = new THREE.Vector3(tree.sphere.center.x, tree.minY, tree.sphere.center.z);
        sun.position.copy(SUN).multiplyScalar(300).add(foot); sun.target.position.copy(foot); s.add(sun.target); s.add(sun);
        sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 200, far: 400 });
        sun.shadow.camera.updateProjectionMatrix(); sun.shadow.camera.layers.enable(1); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.03;
        s.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1)); s.userData.sun = sun; return s; };
    const wireMat = () => new THREE.MeshBasicNodeMaterial({ wireframe: true, color: 0xffe14d, transparent: true, opacity: 0.5, depthWrite: false });
    for (const M of methods) {
        M.scene = makeScene(0x8fb0d8);
        /* two grounds: with the trees' shadows, and without (the look measure compares trees, not their shadows) */
        const g = new THREE.Mesh(ground, groundMat); g.rotation.x = -Math.PI / 2; g.position.y = tree.minY - 0.02; g.receiveShadow = true; M.scene.add(g);
        const g2 = g.clone(); g2.receiveShadow = false; g2.visible = false; M.scene.add(g2); M.grounds = [g, g2]; M.wire = []; M.tris = 0;
        if (M.mesh) for (const p of (M.src || tree).parts) {
            const c = partColour(p), mat = new THREE.MeshStandardNodeMaterial({ alphaTest: p.cut, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
            const n0 = normalize(attribute("normal", "vec3")), nW = leafNormal(p, select(dot(n0, cameraPosition.sub(positionWorld)).lessThan(0), n0.negate(), n0));
            if (p.cut > 0) mat.maskShadowNode = c.a.greaterThan(p.cut);
            mat.colorNode = c.rgb; mat.opacityNode = c.a; mat.normalNode = transformNormalToView(nW).normalize();
            const mesh = new THREE.Mesh(p.g, mat); mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true; M.scene.add(mesh); (M.tree = M.tree || []).push(mesh);
            if (M.src) mesh.position.set(tree.sphere.center.x - M.src.sphere.center.x, tree.minY - M.src.minY, tree.sphere.center.z - M.src.sphere.center.z);
            const w = new THREE.Mesh(p.g, wireMat()); w.position.copy(mesh.position); w.frustumCulled = false; w.visible = false; M.scene.add(w); M.wire.push(w);
            M.tris += (p.g.index ? p.g.index.count : p.g.attributes.position.count) / 3;
        }
        else { /* the three card shapes: geometry, material, wire and a flat white "coverage" material (the shaded-share measure) */
            M.cards = {}; for (const sh of SHAPES) { const geo = sh === "quad" ? quad : shapeGeometry(sh), mat = impostorMaterial(M.I, M.mode, M.ao, sh);
                const wm = wireMat(); wm.positionNode = mat.positionNode; const fm = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, side: THREE.DoubleSide }); fm.positionNode = mat.positionNode;
                M.cards[sh] = { geo, mat, wm, fm, tris: sh === "quad" ? 2 : 16, verts: geo.attributes.position.count }; }
            const C0 = M.cards[M.card || "quad"], mesh = new THREE.Mesh(C0.geo, C0.mat); mesh.frustumCulled = false; mesh.castShadow = true; M.scene.add(mesh); M.tree = [mesh];
            M.bytes = M.I.bytes + (M.card ? cardShapes(M.I, M.mode === "snap").bytes / 2 : 0);
            const w = new THREE.Mesh(C0.geo, C0.wm); w.frustumCulled = false; w.visible = false; M.scene.add(w); M.wire.push(w); M.tris = C0.tris; }
        for (const o of M.tree) o.layers.set(1);
    }
    /* labels */
    const view = document.getElementById("view");
    methods.forEach((M, k) => { M.slot = k; const d = document.createElement("div"); d.className = "lab";
        d.innerHTML = M.name + "<small>" + M.sub + ` - <span class="tris">${Math.round(M.tris).toLocaleString()}</span> triangles</small>`; view.appendChild(d); M.lab = d;
        const mt = document.createElement("div"); mt.className = "met"; mt.textContent = "not measured - press Measure"; view.appendChild(mt); M.met = mt; });
    /* panel slots (the user, 8 Dec: "order the trees to most laggy to least laggy, left to right, top to bottom"): by the
       measured forest GPU ms, the heaviest first; in list order until measured */
    const layout = () => methods.forEach((M) => { const k = M.slot; M.lab.style.left = (k % COLS) * PW + 8 + "px"; M.lab.style.top = Math.floor(k / COLS) * PW + 6 + "px";
        M.met.style.left = (k % COLS) * PW + 6 + "px"; M.met.style.top = (Math.floor(k / COLS) + 1) * PW - 6 + "px"; });
    const orderByCost = (o) => { const ms = (M) => { const r = o.methods.find((x) => x.name === M.name); return r && r.forestMs != null ? r.forestMs : -1; };
        methods.slice().sort((a, b) => ms(b) - ms(a)).forEach((M, k) => { M.slot = k; }); layout(); };
    layout();
    const cam = new THREE.PerspectiveCamera(35, 1, 0.5, 3000), target = tree.sphere.center.clone(); cam.layers.enable(1);
    let camEl = P.el, camDist = P.near;
    const place = (az, dist, el = camEl) => { const a = az * Math.PI / 180, e = el * Math.PI / 180;
        cam.position.set(target.x + Math.sin(a) * Math.cos(e) * dist, target.y + Math.sin(e) * dist, target.z + Math.cos(a) * Math.cos(e) * dist); cam.lookAt(target); cam.updateMatrixWorld(); };
    const drawPanels = () => { renderer.setRenderTarget(null); renderer.setScissorTest(true);
        /* (WebGPU viewports count y from the top: row 0 is the top row, under its label) */
        methods.forEach((M) => { const k = M.slot, x = (k % COLS) * PW, y = Math.floor(k / COLS) * PW; renderer.setViewport(x, y, PW, PW); renderer.setScissor(x, y, PW, PW); renderer.render(M.scene, cam); });
        renderer.setScissorTest(false); };
    /* the slow turn */
    let az = 0, last = performance.now(), paused = false, busy = false;
    document.getElementById("pause").onclick = (e) => { paused = !paused; e.target.textContent = paused ? "Resume turn" : "Pause turn"; };
    const loop = () => { const now = performance.now(); if (!paused && !busy) az = (az + (now - last) / 1000 * 360 / P.secs) % 360; last = now;
        if (!busy) { place(az, camDist); drawPanels(); } document.getElementById("state").textContent = busy ? "measuring..." : `azimuth ${az.toFixed(0)} deg, up ${camEl.toFixed(0)} deg, ${camDist.toFixed(0)} m${paused ? " (turn paused)" : ""}`; requestAnimationFrame(loop); };
    /* look around: middle-button drag turns the camera round the tree (left / right) and up / down, the wheel zooms; either
       stops the slow turn ("Resume turn" starts it again) */
    const cv = renderer.domElement, stopTurn = () => { if (!paused) { paused = true; document.getElementById("pause").textContent = "Resume turn"; } };
    let drag = null;
    cv.addEventListener("mousedown", (e) => { if (e.button === 1) { e.preventDefault(); drag = { x: e.clientX, y: e.clientY }; stopTurn(); } });
    window.addEventListener("mousemove", (e) => { if (!drag || busy) return; az = ((az - (e.clientX - drag.x) * 0.4) % 360 + 360) % 360; camEl = Math.min(85, Math.max(-5, camEl + (e.clientY - drag.y) * 0.3)); drag = { x: e.clientX, y: e.clientY }; });
    window.addEventListener("mouseup", (e) => { if (e.button === 1) drag = null; });
    cv.addEventListener("wheel", (e) => { e.preventDefault(); if (busy) return; stopTurn(); camDist = Math.min(800, Math.max(6, camDist * Math.exp(e.deltaY * 0.001))); }, { passive: false });
    let wire = false; const setWire = (on) => { for (const M of methods) for (const w of M.wire) w.visible = on; };
    document.getElementById("wire").onclick = (e) => { wire = !wire; setWire(wire); e.target.textContent = wire ? "Triangles: ON" : "Triangles: off"; };
    /* the card shape of every impostor panel: square (the game) / strips / star */
    let shape = "quad"; const setShape = (sh) => { shape = sh; for (const M of methods) if (M.cards && !M.card) { const C = M.cards[sh]; M.tree[0].geometry = C.geo; M.tree[0].material = C.mat; M.wire[0].geometry = C.geo; M.wire[0].material = C.wm; M.tris = C.tris; M.lab.querySelector(".tris").textContent = C.tris; } };
    document.getElementById("shape").onchange = (e) => setShape(e.target.value);
    window.__tt = { methods, drawPanels, place, setShape };
    requestAnimationFrame(loop);

    /* ---- measure ------------------------------------------------------------------------------------------------ */
    const S = 256, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 });
    const grab = async (M, hide) => { if (hide) for (const o of M.tree) o.visible = false; renderer.setRenderTarget(rt); renderer.render(M.scene, cam);
        const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); if (hide) for (const o of M.tree) o.visible = true; return px; };
    /* a forest of the method's tree: 21 x 21 copies 25 m apart (sharing geometry and material), seen from an RTS camera
       (120 m up, 330 m back): trees from about 90 m to 600 m away; GPU ms of one 1280 x 720 frame, 4x MSAA */
    const FW = 1280, FH = 720, frt = new THREE.RenderTarget(FW, FH, { depthBuffer: true, samples: 4 }), fcam = new THREE.PerspectiveCamera(40, FW / FH, 1, 4000);
    fcam.position.set(0, 120, 330); fcam.lookAt(0, 0, 0); fcam.updateMatrixWorld(); fcam.layers.enable(1);
    const forest = (M) => { const fk = M.card || (M.cards ? shape : "mesh"); M.forests = M.forests || {}; if (M.forests[fk]) return M.forests[fk]; const s = makeScene(0x8fb0d8, 330);
        const fg = new THREE.Mesh(ground, groundMat); fg.rotation.x = -Math.PI / 2; fg.position.y = tree.minY - 0.02; fg.scale.setScalar(1.5); fg.receiveShadow = true; s.add(fg);
        for (let ix = 0; ix < SIDE; ix++) for (let iz = 0; iz < SIDE; iz++) for (const o of M.tree) { const gx = ix - (SIDE - 1) / 2, gz = iz - (SIDE - 1) / 2, c = o.clone(); c.position.set(gx * GAP - tree.sphere.center.x, 0, gz * GAP - tree.sphere.center.z); c.rotation.y = (gx * 7 + gz * 13) % 6.283; c.frustumCulled = false; s.add(c); }
        return (M.forests[fk] = s); };
    const emptyForest = makeScene(0x8fb0d8, 330); { const fg = new THREE.Mesh(ground, groundMat); fg.rotation.x = -Math.PI / 2; fg.scale.setScalar(1.5); fg.receiveShadow = true; emptyForest.add(fg); }
    const forestMs = async (M, shadows, fc = fcam) => { if (!gpuTime) return null; const s = M ? forest(M) : emptyForest; s.userData.sun.castShadow = shadows; renderer.setRenderTarget(frt); renderer.render(s, fc);
        await renderer.resolveTimestampsAsync("render"); const K = 10; for (let k = 0; k < K; k++) renderer.render(s, fc);
        const ms = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return ms / K; };
    const gpuUs = async (M, dist) => { if (!gpuTime) return null; place(37, dist, P.el); renderer.setRenderTarget(rt); renderer.render(M.scene, cam);
        const was = M.scene.children.map((o) => o.visible); for (const o of M.scene.children) if (!M.tree.includes(o) && !o.isLight) o.visible = false;   /* the tree alone */
        await renderer.resolveTimestampsAsync("render"); const K = 40; for (let k = 0; k < K; k++) renderer.render(M.scene, cam);
        const ms = await renderer.resolveTimestampsAsync("render"); M.scene.children.forEach((o, i) => { o.visible = was[i]; }); renderer.setRenderTarget(null); return ms * 1000 / K; };
    const measure = async () => {
        busy = true; document.getElementById("measure").disabled = true; const t0 = performance.now(); setWire(false);
        const res = methods.map((M) => ({ name: M.name, sub: M.sub, memMB: M.bytes / 1048576 }));
        /* GPU time: an empty-scene pass subtracted (the clear and the pass itself) */
        const empty = { scene: new THREE.Scene(), tree: [] };
        for (const dist of [P.near, P.far]) { const e = await gpuUs(empty, dist);
            for (let k = 0; k < methods.length; k++) { const us = await gpuUs(methods[k], dist); res[k][dist === P.near ? "gpuNear" : "gpuFar"] = us === null ? null : Math.max(0, us - e); } }
        /* the forest without and with the sun's shadow map (the shadow pass draws every tree again) */
        for (const sh of [false, true]) { const e = await forestMs(null, sh); for (let k = 0; k < methods.length; k++) { const ms = await forestMs(methods[k], sh); res[k][sh ? "forestMsShadow" : "forestMs"] = ms === null ? null : Math.max(0, ms - e); res[k].drawsForest = TREES * methods[k].tree.length; } }
        for (const r of res) r.shadowMs = r.forestMsShadow === null || r.forestMs === null ? null : r.forestMsShadow - r.forestMs;
        /* the shadow on the ground, seen straight down by a camera without the trees' layer: its shape against LOD0's
           (IoU) and its area (ratio) */
        { const top = new THREE.OrthographicCamera(-35, 35, 35, -35, 1, 400); top.position.set(tree.sphere.center.x, tree.minY + 200, tree.sphere.center.z); top.up.set(0, 0, -1); top.lookAt(tree.sphere.center.x, tree.minY, tree.sphere.center.z); top.updateMatrixWorld();
            const shadowMask = async (M) => { renderer.setRenderTarget(rt); renderer.render(M.scene, top); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null);
                let hi = 0; for (let i = 0; i < S * S; i++) hi = Math.max(hi, lumOf(px, i * 4)); const m = new Uint8Array(S * S); for (let i = 0; i < S * S; i++) m[i] = lumOf(px, i * 4) < hi * 0.8 ? 1 : 0; return m; };
            const m0 = await shadowMask(methods[0]);
            for (let k = 0; k < methods.length; k++) { const m = await shadowMask(methods[k]); let inter = 0, uni = 0, a0 = 0, a = 0; for (let i = 0; i < S * S; i++) { if (m0[i] && m[i]) inter++; if (m0[i] || m[i]) uni++; a0 += m0[i]; a += m[i]; }
                res[k].shadowIoU = uni ? inter / uni : null; res[k].shadowArea = a0 ? a / a0 : null; } }
        for (const M of methods) { M.grounds[0].visible = false; M.grounds[1].visible = true; }
        /* look, colour, silhouette and pops over the full turn, at the near and the far distance */
        for (const dist of [P.near, P.far]) {
            const acc = methods.map(() => ({ look: 0, dE: 0, iou: 0, n: 0, flips: 0, fn: 0 })), hist = methods.map(() => []);
            for (let step = 0; step < 720; step++) {
                const a = step * 0.5; place(a, dist, P.el);
                const bg = await grab(methods[0], true), imgs = [], masks = [];
                for (let k = 0; k < methods.length; k++) { imgs.push(await grab(methods[k], false)); masks.push(treeMask(imgs[k], bg, S * S)); }
                const box = boxOf(masks[0], S);
                for (let k = 0; k < methods.length; k++) {
                    /* the jumps: luminance of the tree's box this step against the last two (0.5 degree steps) */
                    if (box) { const l = new Float32Array(box.w * box.h); for (let y = 0; y < box.h; y++) for (let x = 0; x < box.w; x++) l[y * box.w + x] = lumOf(imgs[k], ((box.y + y) * S + box.x + x) * 4);
                        const h = hist[k]; h.push({ l, box: box.x + "," + box.y + "," + box.w + "," + box.h }); if (h.length > 3) h.shift();
                        if (h.length >= 2 && h[h.length - 2].box === h[h.length - 1].box) { const p0 = h[h.length - 2].l; let sd = 0; for (let i = 0; i < l.length; i++) sd += Math.abs(l[i] - p0[i]); (acc[k].steps = acc[k].steps || []).push(sd / l.length); }
                        if (h.length === 3 && h[0].box === h[2].box && h[1].box === h[2].box) { let c = 0; for (let i = 0; i < l.length; i++) { const d1 = h[1].l[i] - h[0].l[i], d2 = h[2].l[i] - h[1].l[i]; if ((d1 > 8 && d2 < -8) || (d1 < -8 && d2 > 8)) c++; } acc[k].flips += c / l.length; acc[k].fn++; } }
                    if (step % 4 || !box) continue;   /* look / colour / shape every 2 degrees */
                    let inter = 0, uni = 0; for (let i = 0; i < S * S; i++) { if (masks[0][i] && masks[k][i]) inter++; if (masks[0][i] || masks[k][i]) uni++; }
                    acc[k].look += lookSsim(imgs[0], imgs[k], box, S); acc[k].dE += meanDE(imgs[0], imgs[k], masks[0], masks[k], S * S); acc[k].iou += uni ? inter / uni : 0; acc[k].n++;
                }
                if (step % 60 === 0) { document.getElementById("state").textContent = `measuring ${dist} m: ${a.toFixed(0)} deg`; await new Promise((r) => setTimeout(r, 0)); }
            }
            const tag = dist === P.near ? "Near" : "Far";
            acc.forEach((A, k) => { const st = (A.steps || []).slice().sort((x, y) => x - y); res[k]["popMax" + tag] = st.length ? st[st.length - 1] : null; res[k]["stepMed" + tag] = st.length ? st[st.length >> 1] : null;
                res[k]["popP99" + tag] = st.length ? st[Math.floor(st.length * 0.99)] : null; });
            acc.forEach((A, k) => { res[k]["look" + tag] = 100 * A.look / A.n; res[k]["dE" + tag] = A.dE / A.n; res[k]["iou" + tag] = A.iou / A.n; res[k]["flip" + tag] = 100 * A.flips / Math.max(1, A.fn); });
        }

        /* (8 Dec, the user: "be sure the trees are appearing in front of your face ... sometimes they disappear if you get to a
           certain range") THE RANGE SWEEP: the eye from 3 m (inside the crown) to 600 m from the crown's middle, 8 sides; a
           method's cover = its tree's pixels / LOD0's; gone = under 25 % of LOD0's where LOD0 shows 50+ px */
        const RANGE = [3, 6, 10, 15, 25, 40, 70, 120, 200, 350, 600];
        for (let k = 0; k < methods.length; k++) { res[k].range = []; res[k].goneM = []; }
        for (const dist of RANGE) {
            const lo = methods.map(() => 9), sum = methods.map(() => 0); let n = 0;
            for (let side = 0; side < 8; side++) {
                place(side * 45 + 10, dist, P.el); const bg = await grab(methods[0], true), m0 = treeMask(await grab(methods[0], false), bg, S * S); let c0 = 0; for (const v of m0) c0 += v;
                if (c0 < 50) continue; n++;
                for (let k = 0; k < methods.length; k++) { const m = treeMask(await grab(methods[k], false), bg, S * S); let c = 0; for (const v of m) c += v; const cv = c / c0; lo[k] = Math.min(lo[k], cv); sum[k] += cv; }
            }
            for (let k = 0; k < methods.length; k++) { if (!n) continue; res[k].range.push({ m: dist, minCover: +lo[k].toFixed(3), meanCover: +(sum[k] / n).toFixed(3) }); if (lo[k] < 0.25) res[k].goneM.push(dist); }
            document.getElementById("state").textContent = `range sweep ${dist} m`; await new Promise((r) => setTimeout(r, 0));
        }
        log("range sweep (eye 3-600 m): " + res.map((r) => r.name + (r.goneM.length ? " GONE at " + r.goneM.join("/") + " m" : " ok")).join("; "));
        for (const M of methods) { M.grounds[0].visible = true; M.grounds[1].visible = false; }
        res.forEach((r, k) => { r.draws = methods[k].tree.length; r.tris = Math.round(methods[k].tris); });
        const heap = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
        const out = { when: new Date().toISOString(), tree: P.url, tris: Math.round(tree.tris), nearM: P.near, farM: P.far, elevationDeg: P.el, frame: S, heapMB: heap, secs: (performance.now() - t0) / 1000, methods: res };
        showTable(out); showPanels(out); orderByCost(out); setWire(wire); busy = false; document.getElementById("measure").disabled = false;
        window.__treeTest = out;
        await fetch("/save?name=results.json", { method: "POST", body: JSON.stringify(out, null, 1) });
        place(az, camDist); drawPanels(); await fetch("/save?name=panels.png", { method: "POST", body: renderer.domElement.toDataURL("image/png") });
        log("measured in " + out.secs.toFixed(0) + " s; saved results/results.json and results/panels.png");
    };
    document.getElementById("measure").disabled = false; document.getElementById("measure").onclick = measure;

    /* ---- measure the card shapes: every impostor method x square / strips / star --------------------------------------
       shaded %   pixels the card covers (each runs the impostor shader) against the square card's, 256 px frame;
                  "tree" = the tree's own pixels (the floor no card can go under)
       cut-off    tree pixels the square card draws and the cut card does not (max over the views, and the mean)
       forest ms  GPU ms of the TREES-tree forest (?trees=, default 1024), 1280x720 4x MSAA, from a low (5 deg), the RTS (20 deg) and a high (55 deg)
                  camera, an empty frame subtracted; 3 rounds interleaved, the median; + the sun's shadow pass (RTS) */
    const measureCards = async () => {
        busy = true; for (const b of ["measure", "mcards"]) document.getElementById(b).disabled = true; setWire(false); const t0 = performance.now(), keep = shape;
        const imp = methods.filter((M) => M.cards && !M.card), rows = [];
        for (const M of imp) for (const sh of SHAPES) { const C = M.cards[sh], sb = sh === "quad" ? 0 : cardShapes(M.I, M.mode === "snap").bytes / 2;
            rows.push({ method: M.name, shape: sh, tris: C.tris, verts: C.verts, outlineKB: sb / 1024, M, C, cov: {}, cut: [], cutPct: [] }); }
        /* coverage and cut-off */
        const lit = (o) => { const sc = new THREE.Scene(); sc.background = new THREE.Color(0, 0, 0); const sun = new THREE.DirectionalLight(0xffffff, 2.6); sun.position.copy(SUN).multiplyScalar(60); sc.add(sun);
            sc.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1)); o.frustumCulled = false; sc.add(o); return sc; };
        const one = new THREE.Mesh(quad), oneSc = lit(one);
        const pix = async () => { renderer.setRenderTarget(rt); renderer.render(oneSc, cam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null);
            const m = new Uint8Array(S * S); let n = 0; for (let i = 0; i < S * S; i++) { if (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] > 12) { m[i] = 1; n++; } } return { m, n }; };
        const ELS = [0, 10, 20, 30, 40, 50, 60, 70, 80], AZS = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330];
        for (const dist of [P.near, P.far]) for (const el of ELS) {
            for (const az0 of AZS) { place(az0 + 7, dist, el);
                for (const M of imp) { const qr = rows.find((r) => r.M === M && r.shape === "quad");
                    one.geometry = quad; one.material = M.cards.quad.fm; const cq = await pix(); one.material = M.cards.quad.mat; const tq = await pix();
                    for (const r of rows.filter((x) => x.M === M)) { one.geometry = r.C.geo; one.material = r.C.fm; const cv = r.shape === "quad" ? cq : await pix();
                        one.material = r.C.mat; const tv = r.shape === "quad" ? tq : await pix(); let cut = 0; for (let i = 0; i < S * S; i++) if (tq.m[i] && !tv.m[i]) cut++;
                        const k = dist + "/" + el; (r.cov[k] = r.cov[k] || []).push({ shaded: cv.n / Math.max(1, cq.n), tree: tq.n / Math.max(1, cq.n) }); r.cut.push(cut); r.cutPct.push(100 * cut / Math.max(1, tq.n)); }
                    void qr; } }
            document.getElementById("state").textContent = `cards: coverage ${dist} m, ${el} deg up`; await new Promise((res) => setTimeout(res, 0)); }
        /* forest GPU ms */
        const fcams = { low: [0, 40, 330, 0, 12, 0], rts: [0, 120, 330, 0, 0, 0], high: [0, 300, 200, 0, 0, 0] };
        const fc = {}; for (const [k, a] of Object.entries(fcams)) { const c = new THREE.PerspectiveCamera(40, FW / FH, 1, 4000); c.position.set(a[0], a[1], a[2]); c.lookAt(a[3], a[4], a[5]); c.layers.enable(1); c.updateMatrixWorld(); fc[k] = c; }
        const lod0 = methods[0], ref = { low: [], rts: [], high: [] };
        for (const r of rows) { r.f = { low: [], rts: [], high: [] }; }
        for (let round = 0; round < 3; round++) for (const ck of Object.keys(fc)) {
            const e = await forestMs(null, false, fc[ck]); ref[ck].push(Math.max(0, (await forestMs(lod0, false, fc[ck])) - e));
            for (const r of rows) { setShape(r.shape); r.f[ck].push(Math.max(0, (await forestMs(r.M, false, fc[ck])) - e)); }
            document.getElementById("state").textContent = `cards: forest round ${round + 1}/3, ${ck} camera`; await new Promise((res) => setTimeout(res, 0)); }
        { const e = await forestMs(null, true, fc.rts); for (const r of rows) { setShape(r.shape); r.fShadow = Math.max(0, (await forestMs(r.M, true, fc.rts)) - e); } }
        setShape(keep);
        const med = (a) => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : null; }, mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
        const out = { when: new Date().toISOString(), frame: S, nearM: P.near, farM: P.far, els: ELS, lod0Forest: { low: med(ref.low), rts: med(ref.rts), high: med(ref.high) }, secs: 0, rows: [] };
        for (const r of rows) {
            const byEl = (dist) => ELS.map((el) => mean(r.cov[dist + "/" + el].map((x) => 100 * x.shaded))), treeEl = (dist) => ELS.map((el) => mean(r.cov[dist + "/" + el].map((x) => 100 * x.tree)));
            out.rows.push({ method: r.method, shape: r.shape, tris: r.tris, verts: r.verts, outlineKB: r.outlineKB,
                shadedNear: mean(byEl(P.near)), shadedFar: mean(byEl(P.far)), byElFar: byEl(P.far), byElNear: byEl(P.near), treeElFar: treeEl(P.far), treeFar: mean(treeEl(P.far)),
                cutMaxPx: Math.max(...r.cut), cutMeanPx: mean(r.cut), cutMaxPct: Math.max(...r.cutPct),
                forestLow: med(r.f.low), forestRts: med(r.f.rts), forestHigh: med(r.f.high), forestShadowRts: r.fShadow, spreadRts: Math.max(...r.f.rts) - Math.min(...r.f.rts) }); }
        out.secs = (performance.now() - t0) / 1000;
        showCards(out); window.__cards = out;
        await fetch("/save?name=cards.json", { method: "POST", body: JSON.stringify(out, null, 1) });
        busy = false; for (const b of ["measure", "mcards"]) document.getElementById(b).disabled = false;
        log("cards measured in " + out.secs.toFixed(0) + " s; saved results/cards.json");
    };
    document.getElementById("mcards").disabled = false; document.getElementById("mcards").onclick = measureCards;
    try { const r = await fetch("results/cards.json", { cache: "no-store" }); if (r.ok) showCards(await r.json()); } catch { /* none yet */ }
    document.getElementById("notes").innerHTML = "gpu us: GPU time of one render of the tree alone (an empty pass subtracted), 256 px frame with 4x MSAA. memory: the method's own textures (with mips) and geometry. " +
        "look %: block SSIM of luminance vs LOD0 (about 32 blocks across the tree). dE: OKLab colour distance x100 of the tree's mean colour vs LOD0 (under 2: not visibly different). IoU: silhouette overlap with LOD0. " +
        "forest gpu ms: one 1280x720 frame (4x MSAA) of " + TREES + " copies seen from 120 m up, an empty frame subtracted. pop: the mean luminance change of the tree's pixels between 0.5 deg steps of the turn - the largest step / the median step (a view switch shows as a large max against the median). Means over a full 360 turn.";
    const showPanels = (o) => { const f = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? "-" : v.toFixed(d);
        methods.forEach((M) => { const r = o.methods.find((x) => x.name === M.name); if (!r) return;
            M.met.innerHTML = `draws ${r.draws ?? "-"} (+${r.draws ?? "-"} shadow) &middot; forest ${f(r.forestMs, 2)} ms, shadows +${f(r.shadowMs, 2)} ms &middot; 1 tree ${f(r.gpuNear, 0)} us &middot; mem ${f(r.memMB, 2)} MB<br>` +
                `look ${f(r.lookNear)} / ${f(r.lookFar)} % &middot; colour dE ${f(r.dENear, 2)} / ${f(r.dEFar, 2)} &middot; pop spike ${f(r.popMaxNear, 2)} (median ${f(r.stepMedNear, 2)})<br>` +
                `shadow IoU ${f(r.shadowIoU, 2)}, area x${f(r.shadowArea, 2)} &middot; near ${o.nearM} m / far ${o.farM} m`; }); };
    try { const r = await fetch("results/results.json", { cache: "no-store" }); if (r.ok) { const o = await r.json(); if (o.methods && o.methods[0] && "shadowIoU" in o.methods[0]) { showTable(o); showPanels(o); orderByCost(o); log("shown: results/results.json of " + o.when); } } } catch { /* none yet */ }
    log("ready - press Measure" + (P.auto ? " (auto)" : ""));
    if (P.auto) await measure();
}
function showCards(o) {
    const f = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? "-" : v.toFixed(d);
    const rows = o.rows.map((r) => `<tr${r.shape === "quad" ? ' style="border-top:2px solid #556"' : ""}><td>${r.method}</td><td>${r.shape}</td><td>${r.tris}</td><td>${r.verts}</td><td>${f(r.outlineKB, 1)}</td><td>${f(r.shadedNear)}</td><td>${f(r.shadedFar)}</td><td>${f(r.treeFar)}</td><td>${r.cutMaxPx} (${f(r.cutMaxPct, 1)} %)</td><td>${f(r.cutMeanPx, 1)}</td><td>${f(r.forestLow, 2)}</td><td>${f(r.forestRts, 2)}</td><td>${f(r.forestHigh, 2)}</td><td>${f(r.forestShadowRts, 2)}</td></tr>`).join("");
    document.getElementById("cards").innerHTML = `<tr><th>method</th><th>card</th><th>tris</th><th>verts</th><th>outlines KB</th><th>shaded % ${o.nearM} m</th><th>shaded % ${o.farM} m</th><th>tree's own % ${o.farM} m</th><th>cut-off max px</th><th>cut-off mean px</th><th>forest ms low cam</th><th>forest ms RTS cam</th><th>forest ms high cam</th><th>RTS + shadows ms</th></tr>` + rows +
        `<tr><td colspan="14">LOD0 forest: ${f(o.lod0Forest.low, 2)} / ${f(o.lod0Forest.rts, 2)} / ${f(o.lod0Forest.high, 2)} ms. Shaded %: share of the square card's pixels the card covers (each runs the impostor shader), mean over 12 directions x 9 heights (0-80 deg). Cut-off: tree pixels of the square card missing on the cut card, ${o.frame} px frame. ${o.when}, ${o.secs.toFixed(0)} s</td></tr>`;
    /* shaded % by camera height (far), one chart per method, as the post's */
    const W = 300, H = 150, xs = (i) => 30 + i * (W - 40) / (o.els.length - 1), ys = (v) => H - 20 - v / 100 * (H - 30), col = { quad: "#9aa4b2", strips: "#f07070", star: "#40d090" };
    const meths = [...new Set(o.rows.map((r) => r.method))];
    document.getElementById("cardchart").innerHTML = meths.map((m) => { const rs = o.rows.filter((r) => r.method === m);
        const line = (vals, c, dash) => `<polyline fill="none" stroke="${c}" stroke-width="2" ${dash ? 'stroke-dasharray="4 3"' : ""} points="${vals.map((v, i) => xs(i) + "," + ys(v)).join(" ")}"/>`;
        return `<svg width="${W}" height="${H}" style="background:#111826;margin:4px"><text x="6" y="12" fill="#ccd" font-size="11">${m} - shaded % by camera height (${o.farM} m)</text>` +
            [0, 50, 100].map((v) => `<text x="2" y="${ys(v) + 4}" fill="#778" font-size="9">${v}</text><line x1="28" x2="${W - 8}" y1="${ys(v)}" y2="${ys(v)}" stroke="#2a3344"/>`).join("") +
            o.els.map((e, i) => i % 2 ? "" : `<text x="${xs(i) - 6}" y="${H - 6}" fill="#778" font-size="9">${e}&deg;</text>`).join("") +
            rs.map((r) => line(r.byElFar, col[r.shape])).join("") + line(rs[0].treeElFar, "#ffffff", true) + `</svg>`; }).join("") +
        `<div style="color:#aab;font-size:11px;margin:0 6px">grey square card, red strips, green star, dashed white the tree's own pixels</div>`;
}
function showTable(o) {
    const f = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? "-" : v.toFixed(d);
    const rows = o.methods.map((r) => `<tr><td>${r.name}</td><td>${f(r.forestMs, 2)}</td><td>${f(r.shadowMs, 2)}</td><td>${f(r.shadowIoU, 2)}</td><td>${r.drawsForest}</td><td>${f(r.gpuNear)}</td><td>${f(r.memMB, 2)}</td><td>${f(r.lookNear)}</td><td>${f(r.lookFar)}</td><td>${f(r.dENear, 2)}</td><td>${f(r.dEFar, 2)}</td><td>${f(r.iouNear, 3)}</td><td>${f(r.iouFar, 3)}</td><td>${f(r.popMaxNear, 2)} / ${f(r.stepMedNear, 2)}</td><td>${f(r.popMaxFar, 2)} / ${f(r.stepMedFar, 2)}</td></tr>`).join("");
    document.getElementById("table").innerHTML = `<tr><th>method</th><th>forest gpu ms (${TREES} trees)</th><th>+ shadows ms</th><th>shadow IoU</th><th>draws</th><th>1 tree gpu us ${o.nearM} m</th><th>memory MB</th><th>look % ${o.nearM} m</th><th>look % ${o.farM} m</th><th>dE ${o.nearM} m</th><th>dE ${o.farM} m</th><th>IoU ${o.nearM} m</th><th>IoU ${o.farM} m</th><th>pop max / median ${o.nearM} m</th><th>pop max / median ${o.farM} m</th></tr>` + rows +
        `<tr><td colspan="15">JS heap ${f(o.heapMB, 0)} MB; tree ${o.tris} triangles; camera ${o.elevationDeg} deg up</td></tr>`;
}
/* (lod-chain/, 8 Dec) the LOD chain test imports the tree, the baker and the impostor shader; it sets TREE_TEST_LIB first */
export { gltfTree, bake, impostorMaterial, cardShapes, shapeGeometry, partColour, leafNormal, SUN, treeMask, boxOf, lookSsim, meanDE };
if (!globalThis.TREE_TEST_LIB) main().catch((e) => log("ERROR " + (e && e.stack || e)));
