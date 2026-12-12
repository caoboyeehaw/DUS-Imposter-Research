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
import { Fn, uniform, texture, vec2, vec3, vec4, float, positionGeometry, cameraPosition, modelWorldMatrixInverse,
    normalize, cross, dot, abs, max, min, floor, clamp, select, mix, attribute, positionWorld, positionLocal,
    transformNormalToView, step, smoothstep, pow } from "three/tsl";

const Q = new URLSearchParams(location.search);
const P = { url: Q.get("tree") || "/repo/src/models/Model Builder/fl_plane/LOD0.glb", near: +(Q.get("dist") || 40), far: +(Q.get("far") || 150),
    el: +(Q.get("el") || 12), secs: +(Q.get("secs") || 90), PW: +(Q.get("panel") || 400), auto: Q.get("auto") === "1" };
const SUN = (() => { const a = 60 * Math.PI / 180, e = 45 * Math.PI / 180; return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)); })();
const logEl = document.getElementById("log"), log = (s) => { logEl.textContent += s + "\n"; console.log(s); };

/* ---- the tree (a Florasynth export: every mesh a part with its picture and alpha cut) ------------------------------ */
/* the game's tree atlas (TreeGeometry.ts ATLAS_CELLS x ATLAS_ROWS; cells drawn top-down, flipY false as
   TreeSpeciesState.ts TREE_ATLAS): only the tree's own cells are drawn, each 512 px from data/textures/trees-v4 */
async function atlasTexture(cols, rows, cells) {
    const S = 512, c = document.createElement("canvas"); c.width = cols * S; c.height = rows * S; const x = c.getContext("2d");
    for (const [cell, name] of Object.entries(cells)) { const im = new Image(); im.src = `/repo/data/textures/trees-v4/${name}_col.png`; await im.decode();
        x.drawImage(im, (+cell % cols) * S, Math.floor(+cell / cols) * S, S, S); }
    const t = new THREE.CanvasTexture(c); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    return { t, bytes: Object.keys(cells).length * S * S * 4 * 4 / 3 };   /* memory: the tree's own cells, with mips */
}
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
function unfoldJS(i, j, N) {
    const ex = i / (N - 1) * 2 - 1, ey = j / (N - 1) * 2 - 1, px = (ex + ey) * 0.5, pz = (ex - ey) * 0.5;
    return new THREE.Vector3(px, Math.max(1 - Math.abs(px) - Math.abs(pz), 0), pz).normalize();
}
function frameJS(v) { const r = new THREE.Vector3(0, 1, 0).cross(v); if (r.lengthSq() < 1e-8) r.set(1, 0, 0); r.normalize(); return { r, u: v.clone().cross(r).normalize() }; }

/* ---- the baker (two pictures a view; ss x supersampled, averaged down by coverage; holes filled from neighbours) --- */
async function bake(renderer, tree, N, px, ss) {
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
        const v = unfoldJS(i, j, N), { r, u } = frameJS(v);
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
    const make = (data, srgb) => { const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat); t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; };
    log(`baked ${N}x${N} views of ${px} px (x${ss}) = ${W} px atlas in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return { N, px, W, centre, R, albedo: make(albedo, true), normal: make(normal, false), bytes: W * W * 4 * 2 * 4 / 3 };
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

/* ---- the impostor material: mode snap | two4 | three; ao (crown occlusion from depth) ---------------------------- */
function impostorMaterial(I, mode, ao) {
    const N = I.N, uC = uniform(I.centre), uRad = uniform(I.R);
    const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.9, metalness: 0, alphaTest: 0.5 });
    const rightOf = (v) => { const r = cross(vec3(0, 1, 0), v); return select(dot(r, r).greaterThan(1e-8), normalize(r), vec3(1, 0, 0)); };
    const camObj = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const viewOf = () => { const v = camObj.sub(uC); return normalize(vec3(v.x, max(v.y, 0.0001), v.z)); };
    m.positionNode = Fn(() => { const v = viewOf(), r = rightOf(v), u = cross(v, r); return uC.add(r.mul(positionGeometry.x).add(u.mul(positionGeometry.y)).mul(uRad)); })();
    const fold = (d) => { const q = d.xz.div(abs(d.x).add(abs(d.y)).add(abs(d.z))); return vec2(q.x.add(q.y), q.x.sub(q.y)); };
    const unfold = (c) => { const e = c.div(N - 1).mul(2).sub(1), p = vec2(e.x.add(e.y), e.x.sub(e.y)).mul(0.5); return normalize(vec3(p.x, max(float(1).sub(abs(p.x)).sub(abs(p.y)), 0), p.y)); };
    const cam = camObj, ray = positionLocal.sub(cam), v0 = viewOf();
    const g = fold(v0).mul(0.5).add(0.5).mul(N - 1), base = clamp(floor(g), 0, N - 2), f = g.sub(base), lower = f.x.add(f.y).lessThan(1);
    const cA = select(lower, base, base.add(1)), cB = base.add(vec2(1, 0)), cC = base.add(vec2(0, 1));
    let wA = select(lower, float(1).sub(f.x).sub(f.y), f.x.add(f.y).sub(1)), wB = select(lower, f.x, float(1).sub(f.y)), wC = select(lower, f.y, float(1).sub(f.x));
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
        return { col: c.rgb.mul(occ), a: c.a.mul(inside), n: r.mul(nn.x).add(u.mul(nn.y)).add(v.mul(nn.z)) };
    };
    let col, a, n;
    if (mode === "snap") {
        const best = select(wA.greaterThanEqual(max(wB, wC)), cA, select(wB.greaterThanEqual(wC), cB, cC)), s = sample(best, false);
        col = s.col; a = s.a; n = s.n;
    } else {
        if (mode === "two4") {
            /* the game's blend2: the two larger of the three weights, each to the 4th power (the smallest dropped) */
            const lo = min(wA, min(wB, wC)).add(1e-6);
            wA = pow(wA, 4).mul(step(lo, wA)); wB = pow(wB, 4).mul(step(lo, wB)); wC = pow(wC, 4).mul(step(lo, wC));
            const s = wA.add(wB).add(wC).max(1e-6); wA = wA.div(s); wB = wB.div(s); wC = wC.div(s);
        }
        const A = sample(cA, true), B = sample(cB, true), C = sample(cC, true);
        const ka = wA.mul(A.a), kb = wB.mul(B.a), kc = wC.mul(C.a), ks = max(ka.add(kb).add(kc), 1e-5);
        col = A.col.mul(ka).add(B.col.mul(kb)).add(C.col.mul(kc)).div(ks); a = wA.mul(A.a).add(wB.mul(B.a)).add(wC.mul(C.a));
        n = A.n.mul(ka).add(B.n.mul(kb)).add(C.n.mul(kc));
    }
    /* (three takes a shadow's cut-out from maskShadowNode, not from opacityNode / alphaTest) */
    m.maskShadowNode = a.greaterThan(0.5);
    m.colorNode = col; m.opacityNode = a; m.normalNode = transformNormalToView(normalize(n)).normalize();
    return m;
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
    const PW = P.PW, COLS = 4, ROWS = 2; renderer.setPixelRatio(1); renderer.setSize(PW * COLS, PW * ROWS);
    document.getElementById("view").appendChild(renderer.domElement);
    await renderer.init();
    const gpuTime = renderer.backend.isWebGPUBackend && renderer.backend.device && renderer.backend.device.features.has("timestamp-query");
    log("backend " + (renderer.backend.isWebGPUBackend ? "WebGPU" : "WebGL2 fallback") + "; GPU timestamps " + (gpuTime ? "yes" : "NO (gpu us blank)"));
    /* fl_plane: leaves cell 32 (fs_leaf_sycamore), bark cell 36 (fs_bark_brown), the 4 x 12 atlas (layout.json "plane") */
    const tree = await gltfTree(P.url, Q.get("tree") ? null : await atlasTexture(4, 12, { 32: "fs_leaf_sycamore", 36: "fs_bark_brown" }));
    log(`tree ${P.url.split("/").slice(-2).join("/")}: ${Math.round(tree.tris)} triangles, ${tree.parts.length} parts, ${tree.h.toFixed(1)} m tall, sphere ${tree.sphere.radius.toFixed(1)} m`);
    /* (the user, 8 Dec: "use the florasynth tree") the 7th panel is the same fl_plane LOD0 without pictures: flat leaf
       green and bark mean, as the test drew it before the atlas */
    const oldTree = await gltfTree(P.url, null);
    const I64 = await bake(renderer, tree, 8, 64, 2), I128 = await bake(renderer, tree, 8, 128, 2), I12 = await bake(renderer, tree, 12, 128, 2);
    const methods = [
        { name: "LOD0 mesh", sub: "the 3D tree (reference)", mesh: true, bytes: tree.geoBytes + tree.texBytes },
        { name: "A snap", sub: "8x8 views, 64 px, nearest view, no depth", I: I64, mode: "snap" },
        { name: "B game, switch OFF", sub: "8x8, 128 px, 2 views ^4 (blend2) + depth", I: I128, mode: "two4" },
        { name: "1  3-view blend", sub: "8x8, 128 px, 3 views plain + depth", I: I128, mode: "three" },
        { name: "2  3-view + AO", sub: "as 1, crown shade from baked depth", I: I128, mode: "three", ao: true },
        { name: "3  12x12 views = game, switch ON", sub: "12x12, 128 px, 3 views plain + depth", I: I12, mode: "three" },
        { name: "Florasynth, flat green", sub: "fl_plane LOD0 mesh, no pictures", mesh: true, src: oldTree, bytes: oldTree.geoBytes + oldTree.texBytes },
    ];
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
        else { const mesh = new THREE.Mesh(quad, impostorMaterial(M.I, M.mode, M.ao)); mesh.frustumCulled = false; mesh.castShadow = true; M.scene.add(mesh); M.tree = [mesh]; M.bytes = M.I.bytes;
            const wm = wireMat(); wm.positionNode = mesh.material.positionNode; const w = new THREE.Mesh(quad, wm); w.frustumCulled = false; w.visible = false; M.scene.add(w); M.wire.push(w); M.tris = 2; }
        for (const o of M.tree) o.layers.set(1);
    }
    /* labels */
    const view = document.getElementById("view");
    methods.forEach((M, k) => { const d = document.createElement("div"); d.className = "lab"; d.style.left = (k % COLS) * PW + 8 + "px"; d.style.top = Math.floor(k / COLS) * PW + 6 + "px";
        d.innerHTML = M.name + "<small>" + M.sub + ` - ${Math.round(M.tris).toLocaleString()} triangles</small>`; view.appendChild(d);
        const mt = document.createElement("div"); mt.className = "met"; mt.style.left = (k % COLS) * PW + 6 + "px"; mt.style.top = (Math.floor(k / COLS) + 1) * PW - 6 + "px"; mt.textContent = "not measured - press Measure"; view.appendChild(mt); M.met = mt; });
    const cam = new THREE.PerspectiveCamera(35, 1, 0.5, 3000), target = tree.sphere.center.clone(); cam.layers.enable(1);
    let camEl = P.el, camDist = P.near;
    const place = (az, dist, el = camEl) => { const a = az * Math.PI / 180, e = el * Math.PI / 180;
        cam.position.set(target.x + Math.sin(a) * Math.cos(e) * dist, target.y + Math.sin(e) * dist, target.z + Math.cos(a) * Math.cos(e) * dist); cam.lookAt(target); cam.updateMatrixWorld(); };
    const drawPanels = () => { renderer.setRenderTarget(null); renderer.setScissorTest(true);
        /* (WebGPU viewports count y from the top: row 0 is the top row, under its label) */
        methods.forEach((M, k) => { const x = (k % COLS) * PW, y = Math.floor(k / COLS) * PW; renderer.setViewport(x, y, PW, PW); renderer.setScissor(x, y, PW, PW); renderer.render(M.scene, cam); });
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
    window.__tt = { methods, drawPanels, place };
    requestAnimationFrame(loop);

    /* ---- measure ------------------------------------------------------------------------------------------------ */
    const S = 256, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 });
    const grab = async (M, hide) => { if (hide) for (const o of M.tree) o.visible = false; renderer.setRenderTarget(rt); renderer.render(M.scene, cam);
        const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); if (hide) for (const o of M.tree) o.visible = true; return px; };
    /* a forest of the method's tree: 21 x 21 copies 25 m apart (sharing geometry and material), seen from an RTS camera
       (120 m up, 330 m back): trees from about 90 m to 600 m away; GPU ms of one 1280 x 720 frame, 4x MSAA */
    const FW = 1280, FH = 720, frt = new THREE.RenderTarget(FW, FH, { depthBuffer: true, samples: 4 }), fcam = new THREE.PerspectiveCamera(40, FW / FH, 1, 4000);
    fcam.position.set(0, 120, 330); fcam.lookAt(0, 0, 0); fcam.updateMatrixWorld(); fcam.layers.enable(1);
    const forest = (M) => { if (M.forest) return M.forest; const s = makeScene(0x8fb0d8, 330);
        const fg = new THREE.Mesh(ground, groundMat); fg.rotation.x = -Math.PI / 2; fg.position.y = tree.minY - 0.02; fg.scale.setScalar(1.5); fg.receiveShadow = true; s.add(fg);
        for (let gx = -10; gx <= 10; gx++) for (let gz = -10; gz <= 10; gz++) for (const o of M.tree) { const c = o.clone(); c.position.set(gx * 25 - tree.sphere.center.x, 0, gz * 25 - tree.sphere.center.z); c.rotation.y = (gx * 7 + gz * 13) % 6.283; c.frustumCulled = false; s.add(c); }
        return (M.forest = s); };
    const emptyForest = makeScene(0x8fb0d8, 330); { const fg = new THREE.Mesh(ground, groundMat); fg.rotation.x = -Math.PI / 2; fg.scale.setScalar(1.5); fg.receiveShadow = true; emptyForest.add(fg); }
    const forestMs = async (M, shadows) => { if (!gpuTime) return null; const s = M ? forest(M) : emptyForest; s.userData.sun.castShadow = shadows; renderer.setRenderTarget(frt); renderer.render(s, fcam);
        await renderer.resolveTimestampsAsync("render"); const K = 10; for (let k = 0; k < K; k++) renderer.render(s, fcam);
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
        for (const sh of [false, true]) { const e = await forestMs(null, sh); for (let k = 0; k < methods.length; k++) { const ms = await forestMs(methods[k], sh); res[k][sh ? "forestMsShadow" : "forestMs"] = ms === null ? null : Math.max(0, ms - e); res[k].drawsForest = 441 * methods[k].tree.length; } }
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

        for (const M of methods) { M.grounds[0].visible = true; M.grounds[1].visible = false; }
        res.forEach((r, k) => { r.draws = methods[k].tree.length; r.tris = Math.round(methods[k].tris); });
        const heap = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
        const out = { when: new Date().toISOString(), tree: P.url, tris: Math.round(tree.tris), nearM: P.near, farM: P.far, elevationDeg: P.el, frame: S, heapMB: heap, secs: (performance.now() - t0) / 1000, methods: res };
        showTable(out); showPanels(out); setWire(wire); busy = false; document.getElementById("measure").disabled = false;
        window.__treeTest = out;
        await fetch("/save?name=results.json", { method: "POST", body: JSON.stringify(out, null, 1) });
        place(az, camDist); drawPanels(); await fetch("/save?name=panels.png", { method: "POST", body: renderer.domElement.toDataURL("image/png") });
        log("measured in " + out.secs.toFixed(0) + " s; saved results/results.json and results/panels.png");
    };
    document.getElementById("measure").disabled = false; document.getElementById("measure").onclick = measure;
    document.getElementById("notes").innerHTML = "gpu us: GPU time of one render of the tree alone (an empty pass subtracted), 256 px frame with 4x MSAA. memory: the method's own textures (with mips) and geometry. " +
        "look %: block SSIM of luminance vs LOD0 (about 32 blocks across the tree). dE: OKLab colour distance x100 of the tree's mean colour vs LOD0 (under 2: not visibly different). IoU: silhouette overlap with LOD0. " +
        "forest gpu ms: one 1280x720 frame (4x MSAA) of 441 copies seen from 120 m up, an empty frame subtracted. pop: the mean luminance change of the tree's pixels between 0.5 deg steps of the turn - the largest step / the median step (a view switch shows as a large max against the median). Means over a full 360 turn.";
    const showPanels = (o) => { const f = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? "-" : v.toFixed(d);
        methods.forEach((M) => { const r = o.methods.find((x) => x.name === M.name); if (!r) return;
            M.met.innerHTML = `draws ${r.draws ?? "-"} (+${r.draws ?? "-"} shadow) &middot; forest ${f(r.forestMs, 2)} ms, shadows +${f(r.shadowMs, 2)} ms &middot; 1 tree ${f(r.gpuNear, 0)} us &middot; mem ${f(r.memMB, 2)} MB<br>` +
                `look ${f(r.lookNear)} / ${f(r.lookFar)} % &middot; colour dE ${f(r.dENear, 2)} / ${f(r.dEFar, 2)} &middot; pop spike ${f(r.popMaxNear, 2)} (median ${f(r.stepMedNear, 2)})<br>` +
                `shadow IoU ${f(r.shadowIoU, 2)}, area x${f(r.shadowArea, 2)} &middot; near ${o.nearM} m / far ${o.farM} m`; }); };
    try { const r = await fetch("results/results.json", { cache: "no-store" }); if (r.ok) { const o = await r.json(); if (o.methods && o.methods[0] && "shadowIoU" in o.methods[0]) { showTable(o); showPanels(o); log("shown: results/results.json of " + o.when); } } } catch { /* none yet */ }
    log("ready - press Measure" + (P.auto ? " (auto)" : ""));
    if (P.auto) await measure();
}
function showTable(o) {
    const f = (v, d = 1) => v === null || v === undefined || Number.isNaN(v) ? "-" : v.toFixed(d);
    const rows = o.methods.map((r) => `<tr><td>${r.name}</td><td>${f(r.forestMs, 2)}</td><td>${f(r.shadowMs, 2)}</td><td>${f(r.shadowIoU, 2)}</td><td>${r.drawsForest}</td><td>${f(r.gpuNear)}</td><td>${f(r.memMB, 2)}</td><td>${f(r.lookNear)}</td><td>${f(r.lookFar)}</td><td>${f(r.dENear, 2)}</td><td>${f(r.dEFar, 2)}</td><td>${f(r.iouNear, 3)}</td><td>${f(r.iouFar, 3)}</td><td>${f(r.popMaxNear, 2)} / ${f(r.stepMedNear, 2)}</td><td>${f(r.popMaxFar, 2)} / ${f(r.stepMedFar, 2)}</td></tr>`).join("");
    document.getElementById("table").innerHTML = `<tr><th>method</th><th>forest gpu ms (441 trees)</th><th>+ shadows ms</th><th>shadow IoU</th><th>draws</th><th>1 tree gpu us ${o.nearM} m</th><th>memory MB</th><th>look % ${o.nearM} m</th><th>look % ${o.farM} m</th><th>dE ${o.nearM} m</th><th>dE ${o.farM} m</th><th>IoU ${o.nearM} m</th><th>IoU ${o.farM} m</th><th>pop max / median ${o.nearM} m</th><th>pop max / median ${o.farM} m</th></tr>` + rows +
        `<tr><td colspan="15">JS heap ${f(o.heapMB, 0)} MB; tree ${o.tris} triangles; camera ${o.elevationDeg} deg up</td></tr>`;
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
