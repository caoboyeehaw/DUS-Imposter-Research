/* Town (8 Dec 2026): 1,000 real buildings of the game's Bakhmut map as its tile worker builds them, drawn the game's way
   and with far-building and shadow options, measured back to back (the tree work's method: GPU timestamps, methods
   taking turns, medians; look = block SSIM of luminance against the reference frame).

   BUILDINGS (assets/town-bakhmut.bin, made by the game's own generator: Monolith
   private/map-revamp/reference-tools/export_town_lab.mts). Every building is unique (its own footprint, height, roof),
   so a tree-style octahedral impostor would need its own 64-view atlas per building (~1 MB each at 64 px a view): not
   a fit. What is tested instead is a "baked box": each building's 4 walls and roof photographed once from outside
   (orthographic, ~4 px a metre) into one shared atlas, drawn as a 10-triangle box with the pictures, cut out by their
   alpha (gables, overhangs), lit by baked normals.
     L1        every building at its near level (the reference)
     game      the game's levels by metres per pixel (TileVisibility.ts WLOD.bld): near (L1) < 0.35, far shell (L2)
               < 0.6, plain box < 2.0, big buildings only < 5.0
     bakedbox  L1 < 0.35, baked box beyond (no L2)
     bakedbox2 L1 < 0.35, L2 < 0.6, baked box beyond (the game's chain with the plain box replaced)
     boxnear   L1 < 0.15 (~210 m), baked box beyond
     allbaked  the baked box everywhere (the floor; and to see the pictures up close)

   SHADOWS (the game: takram cascades, 3 x 2048, reach >= 600 m; the sun is fixed on the revamp maps, so a bake is valid)
     csm       3 cascades of 2048 px to 1,000 m (the game's way)
     near+bake one 2048 px map over NEAR_SHADOW m around the camera, the sun's shadow of every building baked once
               into an 8192 px depth map (static) beyond, crossfaded over the last 20 % of the near reach
     bake      the baked map only
     none      no shadows */
import * as THREE from "three";
import { Fn, texture, vec2, vec3, vec4, float, uniform, uv, normalize, transformNormalToView, positionWorld, normalWorld,
    cameraPosition, distance, smoothstep, mix, step, max, If, length, pow, clamp } from "three/tsl";
import { CSMShadowNode } from "three/addons/csm/CSMShadowNode.js";
import { makeKind } from "./kinds.js";
import { bake, gltfTree, impostorMaterial, lookSsim, treeMask, boxOf } from "../app.js";
import { loadTree, proceduralShrub } from "../tree-source.js";
import { P as PATCH, CAP as PATCH_CAP, tuftTexture, grassDraw, impostorDraw, shrubMeshDraw } from "../foliage/cover.js";
import { flyCamera } from "../fly.js";

const $ = (id) => document.getElementById(id), logEl = $("log");
const log = (s) => { logEl.textContent += s + "\n"; logEl.scrollTop = 1e9; console.log(s); };
const Q = new URLSearchParams(location.search);
const FOV = 42, W = 1920, H = 1080, PXA = 2 * Math.tan(FOV / 2 * Math.PI / 180) / H;   /* metres per pixel at 1 m */
/* ?layers=buildings,props,units,trees,shrubs,grass (or all): what the world holds; the hub (/) links each one alone and all
   together */
const LAYER_ALL = ["buildings", "props", "units", "trees", "shrubs", "grass"];
const LAYERS = new Set((Q.get("layers") === "all" ? LAYER_ALL : (Q.get("layers") || "buildings,props,units").split(",")).filter((k) => LAYER_ALL.includes(k)));
const DEPTH_M = 64;
/* ?map=<m>: the playable map, a square this wide round the town's middle (default 500 m); the "mapedge" building method
   keeps the game's geometry chain inside it and draws only baked boxes outside it (the scenery past the map's edge) */
const MAP_M = +(Q.get("map") || 500);   /* the baked box's depth channel: 0 - 64 m behind a face, 25 cm steps */
const LIM_G = [0.07, 0.22];   /* the grass cards' thinning, metres a pixel (the patch walk's LIM) */
const MPP = [0.35, 0.6, 2.0, 5.0], DENS = +(Q.get("dens") || 4), ATLAS = 4096, NEAR_SHADOW = +(Q.get("near") || 150);
const SUN = (() => { const a = 60 * Math.PI / 180, e = 45 * Math.PI / 180; return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)); })();
const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const hexLin = (h) => [lin((h >> 16) & 255), lin((h >> 8) & 255), lin(h & 255)];

async function loadTown(url) {
    const buf = await (await fetch(url)).arrayBuffer(), dv = new DataView(buf), hl = dv.getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))); let o = 4 + hl; const lods = [];
    for (let l = 0; l < 2; l++) {
        const n = dv.getUint32(o, true); o += 4;
        const pos = new Float32Array(buf.slice(o, o + n * 12)); o += n * 12;
        const nor = new Int8Array(buf.slice(o, o + n * 4)); o += n * 4;
        const col = new Uint8Array(buf.slice(o, o + n * 4)); o += n * 4;
        o += n + ((4 - (n % 4)) % 4);
        lods.push({ n, pos, nor, col });
    }
    return { head, lods };
}
/* one building's range of a level as its own geometry: position, normal, linear colour */
function rangeGeometry(L, v0, n) {
    const g = new THREE.BufferGeometry(), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) { nor[3 * i + j] = L.nor[4 * (v0 + i) + j] / 127; col[3 * i + j] = lin(L.col[4 * (v0 + i) + j]); }
    g.setAttribute("position", new THREE.BufferAttribute(L.pos.slice(3 * v0, 3 * (v0 + n)), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    return g;
}
/* the building's walls' axes (its record's turn, or the turn's mirror if that fits tighter) and its extents along them */
function frameOf(b, g) {
    const p = g.attributes.position.array; let best = null;
    for (const a of [b.ang, -b.ang]) {
        const u = [Math.cos(a), Math.sin(a)], v = [-u[1], u[0]]; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9, y1 = 0;
        for (let i = 0; i < p.length; i += 3) { const x = p[i] - b.cx, z = p[i + 2] - b.cz, su = x * u[0] + z * u[1], sv = x * v[0] + z * v[1];
            u0 = Math.min(u0, su); u1 = Math.max(u1, su); v0 = Math.min(v0, sv); v1 = Math.max(v1, sv); y1 = Math.max(y1, p[i + 1]); }
        const area = (u1 - u0) * (v1 - v0); if (!best || area < best.area) best = { area, u, v, u0, u1, v0, v1, y1 };
    }
    return best;
}
/* the faces a building's picture is taken on: outward normal n, right r, the face's centre, width w, height h.
   "box" (?shape=box): 4 walls to the top and a flat lid. "hull" (default): the game's plain box shape (TileCoarseGeometry:
   walls to the eaves, a ridge along the long frame axis at mid-width) - a pitched roof gets its two slopes, the long walls
   stop at the eaves and the gable ends stay full height (the triangle's corners come out transparent in the picture), so
   the roof's shape is in the geometry and not painted on a vertical wall. 6 faces instead of 5. */
const SHAPE = Q.get("shape") === "box" ? "box" : "hull";
function boxFaces(b, f) {
    const U = new THREE.Vector3(f.u[0], 0, f.u[1]), V = new THREE.Vector3(f.v[0], 0, f.v[1]), Y = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Vector3(b.cx, 0, b.cz).addScaledVector(U, (f.u0 + f.u1) / 2).addScaledVector(V, (f.v0 + f.v1) / 2);
    const lu = f.u1 - f.u0, lv = f.v1 - f.v0, faces = [];
    const pitched = SHAPE === "hull" && b.roof !== "flat", wall = pitched ? Math.max(2.5, f.y1 - Math.max(0.5, b.rh || 0)) : f.y1, rh = f.y1 - wall;
    for (const [n, w, d, h] of [[U, lv, lu, f.y1], [U.clone().negate(), lv, lu, f.y1], [V, lu, lv, wall], [V.clone().negate(), lu, lv, wall]])
        faces.push({ n: n.clone(), up: Y.clone(), r: Y.clone().cross(n).normalize(), centre: c.clone().addScaledVector(n, d / 2).setY(h / 2), w, h, depth: d });
    if (!pitched) faces.push({ n: Y.clone(), up: U.clone(), r: U.clone().cross(Y).normalize(), centre: c.clone().setY(f.y1), w: lv, h: lu, depth: f.y1 });
    else for (const sg of [1, -1]) {   /* the slope on the +V / -V side: from its eave (v = +-lv/2, y = wall) to the ridge */
        const up = V.clone().multiplyScalar(-sg * lv / 2).addScaledVector(Y, rh).normalize(), n = V.clone().multiplyScalar(sg * rh).addScaledVector(Y, lv / 2).normalize();
        faces.push({ n, up, r: up.clone().cross(n).normalize(), centre: c.clone().addScaledVector(V, sg * lv / 4).setY((wall + f.y1) / 2), w: lu, h: Math.hypot(lv / 2, rh), depth: f.y1 });
    }
    return faces;
}
/* shelf packing of every face's tile into one ATLAS square at d px a metre; null if it does not fit. Each tile has a
   GUTTER px border that the face's picture is painted into too (9 Dec): the coarser mips average over it, and with a
   2 px empty border they averaged in the neighbouring tiles' faces - shaded walls into lit ones - so far houses read
   7-10 % darker than their models */
const GUTTER = +(Q.get("gutter") || 8);
function pack(all, d) {
    let x = 0, y = 0, row = 0;
    for (const f of all) {
        const tw = Math.max(4, Math.ceil(f.w * d)) + 2 * GUTTER, th = Math.max(4, Math.ceil(f.h * d)) + 2 * GUTTER;
        if (x + tw > ATLAS) { x = 0; y += row; row = 0; }
        if (y + th > ATLAS) return null;
        f.tile = [x + GUTTER, y + GUTTER, tw - 2 * GUTTER, th - 2 * GUTTER]; x += tw; row = Math.max(row, th);
    }
    return y + row;
}

async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement); await renderer.init();
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
    const town = await loadTown("../assets/town-bakhmut.bin"), B = town.head.buildings;
    log(`town: ${B.length} buildings, L1 ${(town.lods[0].n / 3 / 1e3).toFixed(0)}k / L2 ${(town.lods[1].n / 3 / 1e3).toFixed(0)}k triangles (${town.head.source})`);
    const box3 = new THREE.Box3(); for (const b of B) box3.expandByPoint(new THREE.Vector3(b.cx, b.h, b.cz));
    const ctr = box3.getCenter(new THREE.Vector3()).setY(0), RAD = Math.max(box3.max.x - box3.min.x, box3.max.z - box3.min.z) / 2;
    log(`town extent ${(2 * RAD).toFixed(0)} m across`);

    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fb0d8);
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    /* two suns, one drawn at a time: the cascades' (csm) and the near one's (near+bake, bake) */
    const mkSun = () => { const l = new THREE.DirectionalLight(0xffffff, 2.6); l.position.copy(SUN).multiplyScalar(1500); l.target.position.set(0, 0, 0); scene.add(l, l.target);
        l.castShadow = true; l.shadow.mapSize.set(2048, 2048); l.shadow.bias = -0.0003; l.shadow.normalBias = 0.3; return l; };
    const sunCsm = mkSun(), sunNear = mkSun();

    /* ---- the levels: per building its L1, L2 range and its plain box (the game's L3), as BatchedMesh entries ---- */
    const g1 = [], g2 = [], frames = [];
    for (const b of B) { g1.push(rangeGeometry(town.lods[0], b.v[0][0], b.v[0][1])); g2.push(b.v[1][1] ? rangeGeometry(town.lods[1], b.v[1][0], b.v[1][1]) : null); frames.push(frameOf(b, g1[g1.length - 1])); }
    const meshMat = () => new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
    function batch(geos, mat) {
        let nv = 0; for (const g of geos) if (g) nv += g.attributes.position.count;
        const bm = new THREE.BatchedMesh(geos.length, nv, 0, mat), ids = geos.map((g) => (g ? bm.addInstance(bm.addGeometry(g)) : -1));
        /* perObjectFrustumCulled off (9 Dec): three r186 culls a BatchedMesh's draw list per camera into one indirect
           texture, and under WebGPU the main pass drew the near shadow camera's list (its 300 m square) - from the RTS pose
           the L1 houses past it were simply missing. apply() culls per building already, so the list is the shown set */
        bm.sortObjects = false; bm.perObjectFrustumCulled = false; bm.castShadow = true; bm.receiveShadow = true; scene.add(bm);
        return { bm, ids, set(list) { let n = 0; for (let i = 0; i < ids.length; i++) if (ids[i] >= 0) { const on = !!list[i]; bm.setVisibleAt(ids[i], on); n += on; } bm.visible = n > 0; return n; } };
    }
    const L1 = batch(g1, meshMat()), L2 = batch(g2, meshMat());
    /* plain box: walls to the eaves' height, a ridge prism for pitched roofs, the record's colours (TileCoarseGeometry box) */
    const plainGeos = B.map((b, i) => {
        const f = frames[i], wall = b.roof === "flat" ? f.y1 : Math.max(2.5, f.y1 - Math.max(0.5, b.rh || 0)), pts = [], col = [];
        const U = [f.u[0], f.u[1]], V = [f.v[0], f.v[1]], at = (su, sv, y) => [b.cx + U[0] * su + V[0] * sv, y, b.cz + U[1] * su + V[1] * sv];
        const wc = hexLin(b.wc ?? 0xbbbbbb), rc = hexLin(b.rc ?? 0x885544), quad = (a, bb, c, d, k) => { for (const p of [a, bb, c, a, c, d]) { pts.push(...p); col.push(...k); } };
        const c4 = [[f.u0, f.v0], [f.u1, f.v0], [f.u1, f.v1], [f.u0, f.v1]];
        for (let k = 0; k < 4; k++) { const [a, c] = [c4[k], c4[(k + 1) % 4]]; quad(at(a[0], a[1], 0), at(c[0], c[1], 0), at(c[0], c[1], wall), at(a[0], a[1], wall), wc); }
        if (b.roof === "flat") quad(at(f.u0, f.v0, wall), at(f.u1, f.v0, wall), at(f.u1, f.v1, wall), at(f.u0, f.v1, wall), rc);
        else { const vm = (f.v0 + f.v1) / 2; quad(at(f.u0, f.v0, wall), at(f.u1, f.v0, wall), at(f.u1, vm, f.y1), at(f.u0, vm, f.y1), rc);
            quad(at(f.u1, f.v1, wall), at(f.u0, f.v1, wall), at(f.u0, vm, f.y1), at(f.u1, vm, f.y1), rc);
            for (const [ua, s] of [[f.u0, 1], [f.u1, -1]]) { for (const p of [at(ua, f.v0, wall), at(ua, vm, f.y1), at(ua, f.v1, wall)]) { pts.push(...p); col.push(...wc); } } }
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); return g;
    });
    const BOX = batch(plainGeos, new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, side: THREE.DoubleSide }));

    /* ---- the baked box: every face photographed into one atlas (colour + coverage, world normal), on the device ---- */
    const faces = B.map((b, i) => boxFaces(b, frames[i])), all = faces.flat();
    let dens = DENS; while (!pack(all, dens)) dens *= 0.9;
    log(`baked box (${SHAPE}): ${all.length} faces at ${dens.toFixed(2)} px a metre into ${ATLAS} px (colour + normal)`);
    /* a picture is drawn only where one of its texels is no bigger than a screen pixel (?texgate=0 off): nearer, the
       building keeps geometry. Below this the picture is magnified and looks soft (the pylon's pop, 9 Dec) */
    const TEXGATE = Q.get("texgate") !== "0", BOX_TEX_M = 1 / dens;
    log(`  a texel ${(BOX_TEX_M * 100).toFixed(0)} cm: sharp from ${(BOX_TEX_M / PXA).toFixed(0)} m (1080p)`);
    const t0 = performance.now();
    const mkRT = () => { const rt = new THREE.RenderTarget(ATLAS, ATLAS, { depthBuffer: true, generateMipmaps: false });
        rt.texture.minFilter = THREE.LinearMipmapLinearFilter; rt.texture.magFilter = THREE.LinearFilter; rt.texture.colorSpace = THREE.NoColorSpace; return rt; };
    const rtA = mkRT(), rtN = mkRT();
    const mA = new THREE.MeshBasicNodeMaterial({ vertexColors: true }); mA.toneMapped = false;
    /* normal (rgb) and, in alpha, the real surface's depth behind the face's plane / DEPTH_M: the box shades and takes its
       shadows there, not on the plane (a face's picture of a pitched roof otherwise takes the shadow of the roof itself) */
    const uFaceN = uniform(new THREE.Vector3()), uFaceD = uniform(0);
    const mN = new THREE.MeshBasicNodeMaterial(); mN.colorNode = vec4(normalize(normalWorld).mul(0.5).add(0.5), uFaceD.sub(positionWorld.dot(uFaceN)).div(DEPTH_M).clamp(0, 1)); mN.toneMapped = false;
    const bakeScene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
    for (const [rt, mat] of [[rtA, mA], [rtN, mN]]) {
        renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.autoClear = false;
        for (let i = 0; i < B.length; i++) {
            const mesh = new THREE.Mesh(g1[i], mat); mesh.frustumCulled = false; bakeScene.add(mesh);
            for (const f of faces[i]) {
                const D = f.depth + 2, [, , tw0, th0] = f.tile, gx = GUTTER * f.w / tw0, gy = GUTTER * f.h / th0;
                cam.left = -f.w / 2 - gx; cam.right = f.w / 2 + gx; cam.top = f.h / 2 + gy; cam.bottom = -f.h / 2 - gy; cam.near = 0.5; cam.far = D + 1.5; cam.updateProjectionMatrix();
                cam.position.copy(f.centre).addScaledVector(f.n, 1);
                const target = cam.position.clone().sub(f.n); cam.up.copy(f.up); cam.lookAt(target); cam.updateMatrixWorld();
                uFaceN.value.copy(f.n); uFaceD.value = f.n.dot(f.centre);
                const [x, y, w, h] = f.tile, G = GUTTER; rt.viewport.set(x - G, y - G, w + 2 * G, h + 2 * G); rt.scissor.set(x - G, y - G, w + 2 * G, h + 2 * G); rt.scissorTest = true;
                renderer.setRenderTarget(rt); renderer.render(bakeScene, cam);
            }
            bakeScene.remove(mesh);
        }
        rt.scissorTest = false; rt.viewport.set(0, 0, ATLAS, ATLAS); rt.scissor.set(0, 0, ATLAS, ATLAS);
        rt.texture.generateMipmaps = true; renderer.setRenderTarget(rt); renderer.render(new THREE.Scene(), cam);   /* one empty draw: the mips, once */
    }
    renderer.setRenderTarget(null); renderer.autoClear = true; renderer.setClearColor(0x000000, 1);
    log(`baked in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(2 * ATLAS * ATLAS * 4 * 4 / 3 / 1e6).toFixed(0)} MB with mips`);
    /* the box: each face a quad over its tile; v from the picture's top (three r186: a target's viewport y and a sample's v
       both count from the top) */
    const bakedGeos = faces.map((fs) => {
        const pos = [], tuv = [], nor = [], idx = [];
        for (const f of fs) {
            const [x, y, w, h] = f.tile, k = pos.length / 3;
            for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
                const p = f.centre.clone().addScaledVector(f.r, (s - 0.5) * f.w).addScaledVector(f.up, (t - 0.5) * f.h);
                pos.push(p.x, p.y, p.z); tuv.push((x + s * w) / ATLAS, (y + (1 - t) * h) / ATLAS); nor.push(f.n.x, f.n.y, f.n.z);
            }
            idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
        }
        const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(tuv, 2));
        /* the face's own normal: the shadow lookups' normal offset reads it (the light reads the baked one) */
        g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); return g.toNonIndexed();
    });
    const bakedMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0, side: THREE.DoubleSide, alphaTest: 0.5 });
    const bakedN = texture(rtN.texture, uv()), bakedNrm = normalize(bakedN.xyz.mul(2).sub(1)), bakedAt = positionWorld.sub(normalWorld.mul(bakedN.w.mul(DEPTH_M)));
    { const a = texture(rtA.texture, uv());
      bakedMat.colorNode = a.rgb.div(max(a.a, 0.001)); bakedMat.opacityNode = a.a.mul(1.6); bakedMat.normalNode = transformNormalToView(bakedNrm).normalize();
      /* the live shadow at the real surface; ?flat=1 the old way (on the face's plane) */
      if (Q.get("flat") !== "1") bakedMat.receivedShadowPositionNode = bakedAt; }
    const BAKED = batch(bakedGeos, bakedMat);

    /* ---- the ground ---- */
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color().setRGB(0.09, 0.11, 0.06), roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.copy(ctr); ground.receiveShadow = true; scene.add(ground);

    /* ---- props and vehicles (local/, optional): placed at random clear of every building (1.5 m), random turns ---- */
    const rnd = (() => { let a = 7; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
    const clear = (x, z, m) => { for (let i = 0; i < B.length; i++) { const b = B[i], f = frames[i], dx = x - b.cx, dz = z - b.cz; if (dx * dx + dz * dz > 3600) continue;
        const su = dx * f.u[0] + dz * f.u[1], sv = dx * f.v[0] + dz * f.v[1]; if (su > f.u0 - m && su < f.u1 + m && sv > f.v0 - m && sv < f.v1 + m) return false; } return true; };
    const place = (n, m) => { const out = []; for (let k = 0; out.length < n && k < n * 20; k++) { const x = box3.min.x + rnd() * (box3.max.x - box3.min.x), z = box3.min.z + rnd() * (box3.max.z - box3.min.z);
        if (clear(x, z, m)) out.push({ x, z, yaw: rnd() * Math.PI * 2 }); } return out; };
    const PROPS = { car: 160, sedan: 160, suv: 120, pickup: 120, van: 80, truck: 60, bus: 20, bus_stop: 40, street_light: 500, fence_mesh: 600, power_pylon: 30, iso20: 60 };
    const BIG = new Set(["truck", "bus", "power_pylon", "iso20"]), kinds = [];
    /* thin, open kinds keep their near model in the impostor methods (props sweep, 9 Dec): the pylon's lattice scores 77 as
       an impostor at its gate and 64 as its far model, the street light and the fence fall under 80 by 2x the gate - and
       their near models are cheap (1,724 / 216 / 240 triangles) */
    const THIN = new Set(["power_pylon", "street_light", "fence_mesh"]);
    for (const [key, n] of Object.entries(LAYERS.has("props") ? PROPS : {})) {
        const k = await makeKind(renderer, scene, { key, near: `../local/props/${key}.glb`, far: `../local/props/${key}_far.glb`, map: `../local/props/${key}.btx` }, n, log);
        if (k) kinds.push(Object.assign(k, { list: place(n, 1.5 + k.sphere.radius * 0.3), limit: BIG.has(key) ? MPP[1] : MPP[0], unit: false }));
    }
    /* the JLTV (units: dynamic, so never baked): 40 at clear spots (4 m from any building) */
    if (LAYERS.has("units")) { const k = await makeKind(renderer, scene, { key: "jltv", near: "../local/jltv/LOD0.glb", mid: "../local/jltv/LOD1.glb", far: "../local/jltv/LOD2.glb" }, 40, log);
      if (k) kinds.push(Object.assign(k, { list: place(40, 4), limit: 5, unit: true })); }
    for (const k of kinds) log(`  ${k.spec.key}: ${(2 * k.sphere.radius).toFixed(1)} m across, ${k.px} px views, a texel ${(k.texM * 100).toFixed(1)} cm: impostor sharp from ${(k.texM / PXA).toFixed(0)} m`);
    if (LAYERS.has("props") || LAYERS.has("units")) log(kinds.length ? `${kinds.length} kinds, ${kinds.reduce((s, k) => s + k.list.length, 0)} placed` : "no local/ models: the town has no props or vehicles");

    /* ---- trees, shrubs, grass: the lab's procedural tree and shrub (tree-source.js), placed clear of the buildings ----
       trees: the Claude chain (LOD0 < 20 m, LOD1 < 100 m, 8x8 256 px 3-view impostor < 250 m, 8x8 128 px nearest view
       beyond); shrubs: the game's levels by height on screen (full >= 24 px, mid >= 7, far >= 2, none below); grass: the
       game's patch walk (8 m patches, the share of 440 cards falling from 0.07 to 0.22 m a pixel), not on a building */
    const cover = { trees: null, shrubs: null, grass: null, bake: [] }, rndS = (a, b) => a + rnd() * (b - a);
    if (LAYERS.has("trees")) {
        const t0 = await loadTree(0, gltfTree), t1 = await loadTree(1, gltfTree), n = 700, c = t0.sphere.center, list = [];
        for (const p of place(n, 4)) { const sc = rndS(0.85, 1.15); list.push({ x: p.x, z: p.z, s: sc, r: t0.sphere.radius * sc, y: (c.y - t0.minY) * sc, at: [p.x - c.x * sc, -t0.minY * sc, p.z - c.z * sc, sc] }); }
        const I256 = await bake(renderer, t0, 8, 256, 2), I128 = await bake(renderer, t0, 8, 128, 2);
        const d = { lod0: shrubMeshDraw(t0, n), lod1: shrubMeshDraw(t1, n), three: impostorDraw(I256, "three", n, true), snap: impostorDraw(I128, "snap", n, true) };
        for (const x of Object.values(d)) scene.add(x.mesh);
        const b = shrubMeshDraw(t1, n); b.set(list.map((p) => p.at)); cover.bake.push(b.mesh);
        cover.trees = { list, d };
        log(`trees: ${list.length}, ${Math.round(t0.tris)} / ${Math.round(t1.tris)} triangles, impostors 8x8 256 and 128 px`);
        { const R = t0.sphere.radius; log(`  tree: ${(2 * R).toFixed(1)} m across: the 256 px impostor sharp from ${(2 * R / 256 / PXA).toFixed(0)} m, the 128 px from ${(2 * R / 128 / PXA).toFixed(0)} m`); }
    }
    if (LAYERS.has("shrubs")) {
        const sh = [0, 1, 2].map((l) => proceduralShrub(l)), list = place(2500, 1).map((p) => ({ x: p.x, z: p.z, s: rndS(0.8, 1.25) }));
        const d = { lod0: shrubMeshDraw(sh[0], list.length), lod1: shrubMeshDraw(sh[1], list.length), lod2: shrubMeshDraw(sh[2], list.length) };
        for (const x of Object.values(d)) scene.add(x.mesh);
        const b = shrubMeshDraw(sh[1], list.length); b.set(list.map((p) => [p.x, 0, p.z, p.s])); cover.bake.push(b.mesh);
        cover.shrubs = { list, d, h: sh[0].h };
        log(`shrubs: ${list.length}, ${sh.map((m) => Math.round(m.tris)).join(" / ")} triangles`);
    }
    if (LAYERS.has("grass")) {
        const tuft = tuftTexture(), d = grassDraw(tuft, false), blocked = new Set(), i0 = Math.floor((box3.min.x - 60) / PATCH), i1 = Math.floor((box3.max.x + 60) / PATCH),
            j0 = Math.floor((box3.min.z - 60) / PATCH), j1 = Math.floor((box3.max.z + 60) / PATCH);
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (!clear((i + 0.5) * PATCH, (j + 0.5) * PATCH, 0)) blocked.add(i * 4096 + j);
        scene.add(d.mesh); cover.grass = { d, blocked, i0, i1, j0, j1 };
        log(`grass: ${(i1 - i0 + 1) * (j1 - j0 + 1) - blocked.size} patches of ${PATCH} m (${blocked.size} under buildings left out)`);
        /* ---- the ground truth (9 Dec): "truth" draws every patch at LOD0 (all 440 cards, no thinning) to the horizon - what
           the field is. "baked" keeps the game's patch walk and gives the ground under and past it the field's own look:
           the grass layer photographed once (unlit card colour and how much of the ground the cards cover), as seen from
           BAKE_ELEV degrees up (the cards sheared along that view, a camera straight down), into one GB px half-float picture
           over the whole field. Its mips are the coarser layers, so the levels meet without a seam. The ground then lays
           the grass colour over its own by the coverage for its own view: cards are near-vertical, so the gaps close with
           the path through the layer, 1 - (1 - c)^(cot view / cot BAKE_ELEV) (Beer-Lambert), and only as much as the live
           cards have faded there (the cards' own fade, 1 - smoothstep(0.15, 0.6, share)) - so live and baked add to the
           same field ---- */
        const GB = 4096, TILES = 4, BAKE_ELEV = 30, COT0 = 1 / Math.tan(BAKE_ELEV * Math.PI / 180);
        cover.grass.truth = grassDraw(tuft, false, 20000); cover.grass.truth.mesh.visible = false; scene.add(cover.grass.truth.mesh);
        const bakeD = grassDraw(tuft, false, PATCH_CAP, { cot: COT0 }), bs = new THREE.Scene(); bs.add(bakeD.mesh);
        const X0 = i0 * PATCH, Z0 = j0 * PATCH, SG = Math.max(i1 - i0 + 1, j1 - j0 + 1) * PATCH, tS = SG / TILES, tp = GB / TILES;
        const rtG = new THREE.RenderTarget(GB, GB, { type: THREE.HalfFloatType, depthBuffer: true, samples: 4, generateMipmaps: false });
        rtG.texture.minFilter = THREE.LinearMipmapLinearFilter; rtG.texture.magFilter = THREE.LinearFilter; rtG.texture.colorSpace = THREE.NoColorSpace; rtG.texture.anisotropy = 8;
        const oc = new THREE.OrthographicCamera(-tS / 2, tS / 2, tS / 2, -tS / 2, 1, 400), tg0 = performance.now();
        renderer.setRenderTarget(rtG); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.autoClear = false;
        for (let ti = 0; ti < TILES; ti++) for (let tj = 0; tj < TILES; tj++) {
            const cx = X0 + (ti + 0.5) * tS, cz = Z0 + (tj + 0.5) * tS, list = [];
            for (let i = Math.floor((cx - tS / 2 - 2) / PATCH); i <= Math.floor((cx + tS / 2 + 2) / PATCH); i++)
                for (let j = Math.floor((cz - tS / 2 - 2) / PATCH); j <= Math.floor((cz + tS / 2 + 4) / PATCH); j++)
                    if (i >= i0 && i <= i1 && j >= j0 && j <= j1 && !blocked.has(i * 4096 + j)) list.push({ x0: i * PATCH, z0: j * PATCH, share: 1, key: (i + 512) + (j + 512) * 1024 });
            bakeD.set(list.slice(0, PATCH_CAP));
            oc.position.set(cx, 200, cz); oc.up.set(0, 0, -1); oc.lookAt(cx, 0, cz); oc.updateMatrixWorld();
            rtG.viewport.set(ti * tp, tj * tp, tp, tp); rtG.scissor.set(ti * tp, tj * tp, tp, tp); rtG.scissorTest = true;
            renderer.setRenderTarget(rtG); renderer.render(bs, oc);
        }
        rtG.scissorTest = false; rtG.viewport.set(0, 0, GB, GB); rtG.scissor.set(0, 0, GB, GB);
        rtG.texture.generateMipmaps = true; renderer.setRenderTarget(rtG); renderer.render(new THREE.Scene(), oc);
        renderer.setRenderTarget(null); renderer.autoClear = true; renderer.setClearColor(0x000000, 1); bakeD.mesh.geometry.dispose();
        log(`grass layer baked: ${SG.toFixed(0)} m square into ${GB} px (${(SG / GB * 100).toFixed(1)} cm a texel, sharp from ${(SG / GB / PXA).toFixed(0)} m), as from ${BAKE_ELEV} degrees, in ${((performance.now() - tg0) / 1000).toFixed(1)} s, ${(GB * GB * 8 * 4 / 3 / 1e6).toFixed(0)} MB`);
        const uv0 = vec2(positionWorld.x.sub(X0).div(SG), positionWorld.z.sub(Z0).div(SG)), gb = texture(rtG.texture, uv0);
        const inside = step(0, uv0.x).mul(step(uv0.x, 1)).mul(step(0, uv0.y)).mul(step(uv0.y, 1)), c = clamp(gb.a, 0, 0.999).mul(inside), G = gb.rgb.div(max(gb.a, 0.001));
        const cotV = length(positionWorld.xz.sub(cameraPosition.xz)).div(max(cameraPosition.y.sub(positionWorld.y), 0.05));
        const cov = float(1).sub(pow(float(1).sub(c), cotV.div(COT0))), mpp = distance(positionWorld, cameraPosition).mul(PXA);
        const share = clamp(float(1).sub(mpp.sub(LIM_G[0]).div(LIM_G[1] - LIM_G[0])), 0, 1), w = float(1).sub(smoothstep(0.15, 0.6, share));
        cover.grass.uBake = uniform(0);
        const soil = ground.material.color.clone();
        ground.material.colorNode = mix(vec3(soil.r, soil.g, soil.b), G, cov.mul(w).mul(cover.grass.uBake));
    }
    const coverDraws = [cover.trees, cover.shrubs].filter(Boolean).flatMap((c) => Object.values(c.d)).concat(cover.grass ? [cover.grass.d] : []);

    /* ---- the baked sun shadow: every building's L1 and every prop (not the units) drawn once into an 8192 px depth map along the sun ---- */
    const bakeS = new THREE.Scene(), gAll = new THREE.BufferGeometry();
    { const parts = [...(LAYERS.has("buildings") ? [town.lods[0].pos] : []), ...kinds.filter((k) => !k.unit).flatMap((k) => k.world(k.list))], n = parts.reduce((s, a) => s + a.length, 0), all = new Float32Array(n); let o = 0;
      for (const a of parts) { all.set(a, o); o += a.length; } gAll.setAttribute("position", new THREE.BufferAttribute(all, 3)); }
    const dm = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }); const shell = new THREE.Mesh(gAll, dm); shell.frustumCulled = false; bakeS.add(shell);
    for (const m of cover.bake) bakeS.add(m);
    const SR = RAD * 1.15 + 40, scam = new THREE.OrthographicCamera(-SR, SR, SR, -SR, 1, 3000);
    scam.position.copy(ctr).addScaledVector(SUN, 1200); scam.up.set(0, 1, 0); scam.lookAt(ctr); scam.updateMatrixWorld();
    /* ?taps=9: 3 x 3 plain reads of a 32-bit map; default: ONE hardware compare read (2 x 2 filtered) of a 16-bit map */
    const TAPS = +(Q.get("taps") || 1), depthTex = new THREE.DepthTexture(8192, 8192);
    depthTex.type = TAPS === 9 ? THREE.FloatType : THREE.UnsignedShortType;
    if (TAPS !== 9) { depthTex.compareFunction = THREE.LessEqualCompare; depthTex.minFilter = depthTex.magFilter = THREE.LinearFilter; }
    const rtS = new THREE.RenderTarget(8192, 8192, { depthBuffer: true, depthTexture: depthTex });
    renderer.setRenderTarget(rtS); renderer.render(bakeS, scam); renderer.setRenderTarget(null);
    const uLight = uniform(new THREE.Matrix4().multiplyMatrices(scam.projectionMatrix, scam.matrixWorldInverse));
    log(`baked shadow: 8192 px over ${(2 * SR).toFixed(0)} m (${(2 * SR / 8192 * 100).toFixed(1)} cm a texel)`);
    /* the baked factor: 3 x 3 depth compares around the point moved 0.3 m along its normal */
    const bakedSun = Fn(([at, nrm]) => {
        const p = uLight.mul(vec4(at.add(nrm.mul(0.3)), 1)), suv = vec2(p.x.mul(0.5).add(0.5), float(0.5).sub(p.y.mul(0.5))), z = p.z.sub(0.0004);
        const inside = step(0, suv.x).mul(step(suv.x, 1)).mul(step(0, suv.y)).mul(step(suv.y, 1));
        if (TAPS !== 9) return mix(float(1), texture(depthTex, suv).compare(z), inside);
        const t = float(1 / 8192), s = float(0).toVar();
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s.addAssign(step(z, texture(depthTex, suv.add(vec2(dx, dy).mul(t))).level(0).x));
        return mix(float(1), s.div(9), inside);
    });
    /* the received shadow: the live one, crossfaded to the bake by uW(distance): 0 live (csm), the band (near+bake), 1 (bake:
       the near sun casts nothing, its map stays clear) */
    const uMode = uniform(0), uNear = uniform(NEAR_SHADOW);
    const received = Fn(([live]) => {
        const d = distance(positionWorld, cameraPosition), w = mix(smoothstep(uNear.mul(0.8), uNear, d), float(1), step(1.5, uMode)).mul(step(0.5, uMode)).toVar();
        const r = float(live).toVar();
        If(w.greaterThan(0.001), () => { r.assign(mix(live, bakedSun(positionWorld, normalWorld), w)); });
        return r;
    });
    /* the baked box's: the same, the bake read at the real surface with the baked normal */
    const receivedBox = Fn(([live]) => {
        const d = distance(positionWorld, cameraPosition), w = mix(smoothstep(uNear.mul(0.8), uNear, d), float(1), step(1.5, uMode)).mul(step(0.5, uMode)).toVar();
        const r = float(live).toVar();
        If(w.greaterThan(0.001), () => { r.assign(mix(live, Q.get("flat") === "1" ? bakedSun(positionWorld, normalWorld) : bakedSun(bakedAt, bakedNrm), w)); });
        return r;
    });
    const kindMats = [...new Set(kinds.flatMap((k) => [k.near, k.mid, k.far, k.three, k.snap].filter(Boolean).flatMap((l) => l.meshes.map((m) => m.material))))];
    const coverMats = coverDraws.flatMap((x) => (x.mesh.isGroup ? x.mesh.children : [x.mesh]).map((m) => m.material));
    for (const m of [L1.bm.material, L2.bm.material, BOX.bm.material, ground.material, ...kindMats, ...coverMats]) m.receivedShadowNode = received;
    bakedMat.receivedShadowNode = receivedBox;

    /* ---- the lit picture (default; ?boxlight=relit keeps the box lit live by its baked normals): the revamp maps' sun is
       fixed, so every face is photographed once fully lit - the town's sky and sun, the baked shadow - into a half-float
       atlas, and the box draws that picture unlit: its light is the model's by construction ---- */
    if (Q.get("boxlight") !== "relit") {
        const t1 = performance.now(), rtL = new THREE.RenderTarget(ATLAS, ATLAS, { type: THREE.HalfFloatType, depthBuffer: true, generateMipmaps: false });
        rtL.texture.minFilter = THREE.LinearMipmapLinearFilter; rtL.texture.magFilter = THREE.LinearFilter; rtL.texture.colorSpace = THREE.NoColorSpace;
        const litS = new THREE.Scene(), ls = new THREE.DirectionalLight(0xffffff, 2.6);
        litS.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1)); ls.position.copy(SUN).multiplyScalar(1500); ls.target.position.set(0, 0, 0); litS.add(ls, ls.target);
        ls.castShadow = true; ls.shadow.mapSize.set(16, 16);   /* only so the received-shadow hook runs: it reads the bake */
        const litMat = meshMat(); litMat.receivedShadowNode = Fn(() => bakedSun(positionWorld, normalWorld));
        renderer.setRenderTarget(rtL); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.autoClear = false;
        for (let i = 0; i < B.length; i++) {
            const mesh = new THREE.Mesh(g1[i], litMat); mesh.frustumCulled = false; mesh.receiveShadow = true; litS.add(mesh);
            for (const f of faces[i]) {
                const D = f.depth + 2, [, , tw0, th0] = f.tile, gx = GUTTER * f.w / tw0, gy = GUTTER * f.h / th0;
                cam.left = -f.w / 2 - gx; cam.right = f.w / 2 + gx; cam.top = f.h / 2 + gy; cam.bottom = -f.h / 2 - gy; cam.near = 0.5; cam.far = D + 1.5; cam.updateProjectionMatrix();
                cam.position.copy(f.centre).addScaledVector(f.n, 1); cam.up.copy(f.up); cam.lookAt(cam.position.clone().sub(f.n)); cam.updateMatrixWorld();
                const [x, y, w, h] = f.tile, G = GUTTER; rtL.viewport.set(x - G, y - G, w + 2 * G, h + 2 * G); rtL.scissor.set(x - G, y - G, w + 2 * G, h + 2 * G); rtL.scissorTest = true;
                renderer.setRenderTarget(rtL); renderer.render(litS, cam);
            }
            litS.remove(mesh);
        }
        rtL.scissorTest = false; rtL.viewport.set(0, 0, ATLAS, ATLAS); rtL.scissor.set(0, 0, ATLAS, ATLAS);
        rtL.texture.generateMipmaps = true; renderer.setRenderTarget(rtL); renderer.render(new THREE.Scene(), cam);
        renderer.setRenderTarget(null); renderer.autoClear = true; renderer.setClearColor(0x000000, 1);
        const litBox = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 }), L = texture(rtL.texture, uv()), A = texture(rtA.texture, uv());
        litBox.colorNode = L.rgb.div(max(L.a, 0.001)); litBox.opacityNode = Q.get("boxalpha") === "0" ? texture(rtA.texture, uv()).level(0).a.mul(1.6) : A.a.mul(1.6);
        BAKED.bm.material = litBox;
        log(`baked box lit once (fixed sun, baked shadow) in ${((performance.now() - t1) / 1000).toFixed(1)} s, +${(ATLAS * ATLAS * 8 * 4 / 3 / 1e6).toFixed(0)} MB`);
    }

    /* ---- the camera, the methods, the selection ---- */
    const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.5, 8000);
    const csmFor = (light, cascades, far) => { const c = new CSMShadowNode(light, { cascades, maxFar: far, mode: "practical", lightMargin: 300 }); c.fade = true; light.shadow.shadowNode = c; return c; };
    const csmNodes = [csmFor(sunCsm, 3, 1000)];
    /* the near sun: one plain 2048 px map over a square of 2 x NEAR_SHADOW m around the point under the camera (a cascade
       node runs the material's received-shadow hook only inside its cascades; a plain map runs it on every pixel, so the
       bake reaches past it) */
    Object.assign(sunNear.shadow.camera, { left: -NEAR_SHADOW, right: NEAR_SHADOW, top: NEAR_SHADOW, bottom: -NEAR_SHADOW, near: 1, far: 2400 }); sunNear.shadow.camera.updateProjectionMatrix();
    const follow = (cam) => { sunNear.target.position.set(cam.position.x, 0, cam.position.z); sunNear.position.copy(sunNear.target.position).addScaledVector(SUN, 1200); sunNear.target.updateMatrixWorld(); sunNear.updateMatrixWorld(); };
    /* per method: which sun, whether the buildings cast into its map, the crossfade mode */
    const SHADOWS = { csm: [sunCsm, true, 0], "near+bake": [sunNear, true, 1], bake: [sunNear, false, 2], none: [sunNear, false, -1] };
    const casters = () => [...[L1, L2, BOX, BAKED].map((x) => x.bm), ...[cover.trees, cover.shrubs].filter(Boolean).flatMap((c) => Object.values(c.d)).flatMap((x) => (x.mesh.isGroup ? x.mesh.children : [x.mesh])), ...kinds.filter((k) => !k.unit).flatMap((k) => [k.near, k.mid, k.far, k.three, k.snap].filter(Boolean).flatMap((l) => l.meshes.filter((m, i) => i < l.meshes.length / 2)))];
    let shadowNow = null;
    function useShadow(k) {
        if (shadowNow === k) return; shadowNow = k; const [light, cast, mode] = SHADOWS[k];
        sunCsm.visible = light === sunCsm; sunNear.visible = light === sunNear; sunNear.castShadow = mode >= 0;
        for (const m of casters()) m.castShadow = cast;
        uMode.value = Math.max(0, mode);
    }
    const METHODS = { building: ["L1", "game", "bakedbox", "bakedbox2", "boxnear", "allbaked", "mapedge"], shadow: ["csm", "near+bake", "bake", "none"],
        prop: ["full", "game", "imp", "impsnap", "none"], unit: ["lod0", "game", "chain", "imp", "none"], grass: ["game", "truth", "baked"] };
    /* default building method bakedbox (9 Dec, the user: "the imposters for houses look different"): "game" is the game's
       own far level - a plain grey box past ~350 m - not an impostor */
    const state = { building: "bakedbox", shadow: "csm", prop: "game", unit: "game", grass: "game" }, stats = {};
    for (const k of Object.keys(state)) if (METHODS[k].includes(Q.get(k))) state[k] = Q.get(k);
    /* a kind's level per instance. props (the game): near model < 0.035 m a pixel, far model to 0.35 (big kinds 0.6), casting
       < 0.18; imp: impostor 3 views + depth < 0.1, nearest view beyond; impsnap: nearest view past the near model.
       units (UnitLevelOfDetail.ts ULOD): the near model while the bounding radius is >= 20 px, the far model (LOD2) below,
       never hidden; chain: LOD0 >= 60 px, LOD1 >= 20 px, LOD2 below; imp: the nearest-view impostor below 20 px */
    function applyKinds(cam) {
        for (const k of kinds) {
            const m = k.unit ? state.unit : state.prop, L = { near: [[], []], mid: [[], []], far: [[], []], three: [[], []], snap: [[], []] };
            if (m !== "none") for (const p of k.list) {
                sph.center.set(p.x, k.h / 2, p.z); sph.radius = k.sphere.radius; if (!frustum.intersectsSphere(sph)) continue;
                const mpp = Math.max(1, cam.position.distanceTo(sph.center) - sph.radius) * PXA;
                if (mpp > k.limit) continue;
                const cast = k.unit || m === "full" || mpp < 0.18 ? 0 : 1;
                let lv;
                const px = sph.radius / mpp;
                const sharp = !TEXGATE || mpp >= k.texM, farLv = k.far ? "far" : "near";
                if (THIN.has(k.spec.key) && m !== "game") { L.near[cast].push(p); continue; }
                if (k.unit) lv = m === "lod0" || px >= (m === "chain" ? 60 : 20) ? "near" : m === "chain" && px >= 20 && k.mid ? "mid" : m === "imp" && sharp ? "snap" : farLv;
                else lv = m === "full" || mpp < 0.035 ? "near" : m === "game" || !sharp ? farLv : m === "imp" && mpp < Math.max(0.1, 2 * k.texM) ? "three" : "snap";
                L[lv][cast].push(p);
            }
            let n = 0; for (const lv of ["near", "mid", "far", "three", "snap"]) if (k[lv]) n += k[lv].set(L[lv][0], L[lv][1]);
            stats[k.unit ? "units" : "props"] = (k.unit ? 0 : stats.props || 0) + n;
        }
    }
    const frustum = new THREE.Frustum(), m4 = new THREE.Matrix4(), sph = new THREE.Sphere(), pbox = new THREE.Box3();
    const LIM = [0.07, 0.22], REACH = LIM[1] / PXA;
    function applyCover(cam) {
        const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
        if (cover.trees) { const L = { lod0: [], lod1: [], three: [], snap: [] };
            for (const t of cover.trees.list) { sph.center.set(t.x, t.y, t.z); sph.radius = t.r; if (!frustum.intersectsSphere(sph)) continue;
                const d = cam.position.distanceTo(sph.center), mpp = d * PXA, ok = (px) => !TEXGATE || mpp >= 2 * t.r / px;
                L[d < 20 ? "lod0" : d < 100 || !ok(256) ? "lod1" : d < 250 || !ok(128) ? "three" : "snap"].push(t.at); }
            stats.trees = Object.entries(L).map(([k, l]) => { cover.trees.d[k].set(l); cover.trees.d[k].mesh.visible = l.length > 0; return l.length; }); }
        if (cover.shrubs) { const L = { lod0: [], lod1: [], lod2: [] }, H0 = cover.shrubs.h;
            for (const s of cover.shrubs.list) { const h = H0 * s.s, d = Math.hypot(s.x - cx, h * 0.5 - cy, s.z - cz), px = h / Math.max(0.001, d) / PXA;
                if (px < 2) continue; sph.center.set(s.x, h * 0.5, s.z); sph.radius = h * 0.75; if (!frustum.intersectsSphere(sph)) continue;
                L[px >= 24 ? "lod0" : px >= 7 ? "lod1" : "lod2"].push([s.x, 0, s.z, s.s]); }
            stats.shrubs = Object.entries(L).map(([k, l]) => { cover.shrubs.d[k].set(l); cover.shrubs.d[k].mesh.visible = l.length > 0; return l.length; }); }
        if (cover.grass && state.grass === "truth") { const G = cover.grass, list = [];
            for (let i = G.i0; i <= G.i1; i++) for (let j = G.j0; j <= G.j1; j++) { if (G.blocked.has(i * 4096 + j)) continue;
                pbox.min.set(i * PATCH - 3, 0, j * PATCH - 3); pbox.max.set(i * PATCH + PATCH + 3, 2, j * PATCH + PATCH + 3); if (!frustum.intersectsBox(pbox)) continue;
                list.push({ x0: i * PATCH, z0: j * PATCH, share: 1, key: (i + 512) + (j + 512) * 1024 }); }
            list.length = Math.min(list.length, 20000); G.truth.set(list); G.truth.mesh.visible = list.length > 0; G.d.mesh.visible = false; G.uBake.value = 0; stats.grass = list.length; }
        else if (cover.grass) { const G = cover.grass, list = []; G.truth.mesh.visible = false; G.uBake.value = state.grass === "baked" ? 1 : 0;
            for (let i = Math.max(G.i0, Math.floor((cx - REACH) / PATCH)); i <= Math.min(G.i1, Math.floor((cx + REACH) / PATCH)); i++)
                for (let j = Math.max(G.j0, Math.floor((cz - REACH) / PATCH)); j <= Math.min(G.j1, Math.floor((cz + REACH) / PATCH)); j++) {
                    if (G.blocked.has(i * 4096 + j)) continue;
                    const x0 = i * PATCH, z0 = j * PATCH, dx = Math.max(x0 - cx, 0, cx - x0 - PATCH), dz = Math.max(z0 - cz, 0, cz - z0 - PATCH), d2 = dx * dx + dz * dz + cy * cy;
                    if (d2 > REACH * REACH) continue;
                    const mpp = Math.max(1, Math.sqrt(d2)) * PXA, share = mpp <= LIM[0] ? 1 : Math.max(0, 1 - (mpp - LIM[0]) / (LIM[1] - LIM[0]));
                    if (share <= 0.02) continue;
                    pbox.min.set(x0 - 3, 0, z0 - 3); pbox.max.set(x0 + PATCH + 3, 2, z0 + PATCH + 3); if (!frustum.intersectsBox(pbox)) continue;
                    list.push({ x0, z0, share, key: (i + 512) + (j + 512) * 1024, d2 });
                }
            list.sort((a, b) => a.d2 - b.d2); list.length = Math.min(list.length, PATCH_CAP);
            stats.grass = list.length; G.d.set(list); G.d.mesh.visible = list.length > 0; }
    }
    function apply(cam) {
        cam.updateMatrixWorld(); frustum.setFromProjectionMatrix(m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
        const s1 = [], s2 = [], sb = [], sk = [], m = state.building, cut = m === "boxnear" ? 0.15 : m === "allbaked" ? 0 : MPP[0], half = MAP_M / 2;
        for (let i = 0; i < (LAYERS.has("buildings") ? B.length : 0); i++) {
            const b = B[i], f = frames[i], r = 0.5 * Math.hypot(f.u1 - f.u0, f.v1 - f.v0, f.y1);
            sph.center.set(b.cx, f.y1 / 2, b.cz); sph.radius = r; if (!frustum.intersectsSphere(sph)) continue;
            const mpp = Math.max(1, cam.position.distanceTo(sph.center) - r) * PXA;
            if (m === "L1") { s1[i] = 1; continue; }
            const sharp = !TEXGATE || mpp >= BOX_TEX_M;
            if (m === "mapedge" && (Math.abs(b.cx - ctr.x) > half || Math.abs(b.cz - ctr.z) > half)) {
                if (!sharp) (mpp < MPP[0] ? s1 : g2[i] ? s2 : s1)[i] = 1; else if (mpp < MPP[3] || f.y1 >= 12) sk[i] = 1; continue; }
            if (mpp < cut || (!sharp && !(m === "game" || m === "mapedge"))) { if (mpp < cut || !g2[i]) s1[i] = 1; else s2[i] = 1; }
            else if ((m === "game" || m === "bakedbox2" || m === "mapedge") && mpp < MPP[1] && g2[i]) s2[i] = 1;
            else if (mpp < MPP[2] || (mpp < MPP[3] && (f.y1 >= 12 || (f.u1 - f.u0) * (f.v1 - f.v0) >= 250))) (m === "game" || m === "mapedge" ? sb : sk)[i] = 1;
        }
        follow(cam); stats.props = 0; applyKinds(cam); applyCover(cam);
        stats.L1 = L1.set(s1); stats.L2 = L2.set(s2); stats.box = BOX.set(sb); stats.baked = BAKED.set(sk);
        useShadow(state.shadow);
        /* past the map's edge the boxes cast nothing live: their shadow is the bake's (every building's L1) */
        if (m === "mapedge") BAKED.bm.castShadow = false; else if (SHADOWS[state.shadow][1]) BAKED.bm.castShadow = true;
        edgeLine.visible = m === "mapedge";
    }
    const edgeLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => new THREE.Vector3(ctr.x + a * MAP_M / 2, 0.4, ctr.z + b * MAP_M / 2))),
        new THREE.LineBasicNodeMaterial({ color: 0xff3030 })); edgeLine.visible = false; scene.add(edgeLine);
    const POSES = { edge: [[ctr.x, 25, ctr.z + MAP_M / 2 - 30], Math.PI, -0.08], ground: [[ctr.x, 1.7, ctr.z + RAD * 0.95], 0, 0], low: [[ctr.x, 30, ctr.z + RAD * 1.15], 0, -0.12], rts: [[ctr.x, 160, ctr.z + RAD * 1.1], 0, -0.4], far: [[ctr.x, 80, ctr.z + RAD * 2.4], 0, -0.07],
        /* the far pose's distance seen from 35 degrees up (9 Dec: distance or grazing view?) */
        farhigh: [[ctr.x, RAD * 2.4 * 0.7, ctr.z + RAD * 2.4], 0, -0.61] };
    const fly = flyCamera(camera, renderer.domElement, { speed: 25 });
    const pose = (k) => { const [p, y, pt] = POSES[k]; fly.to(p, y, pt); };
    for (const [id, list] of [["building", METHODS.building], ["shadow", METHODS.shadow], ["prop", METHODS.prop], ["unit", METHODS.unit], ["grass", METHODS.grass], ["pose", Object.keys(POSES)]]) {
        $(id).innerHTML = list.map((k) => `<option value="${k}">${id}: ${k}</option>`).join("");
        $(id).onchange = () => { if (id === "pose") pose($(id).value); else state[id] = $(id).value; $(id).blur(); };
    }
    for (const k of ["building", "shadow", "prop", "unit", "grass"]) $(k).value = state[k];
    if (!cover.grass) $("grass").style.display = "none";
    pose(POSES[Q.get("pose")] ? Q.get("pose") : "rts"); $("pose").value = POSES[Q.get("pose")] ? Q.get("pose") : "rts";
    addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); for (const c of csmNodes) if (c.camera) c.updateFrustums(); });

    let busy = false, last = performance.now(), nf = 0, gpu = 0;
    renderer.setAnimationLoop(async () => {
        if (busy) return;
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        fly.step(dt);
        apply(camera); renderer.render(scene, camera);
        if (++nf % 30 === 0) gpu = (await renderer.resolveTimestampsAsync("render")) / 30;
        const info = renderer.info.render;
        $("hud").textContent = `layers ${[...LAYERS].join(", ")}\n` + (cover.trees ? `trees: LOD0 ${stats.trees[0]}  LOD1 ${stats.trees[1]}  impostor ${stats.trees[2]}  snap ${stats.trees[3]}\n` : "") +
            (cover.shrubs ? `shrubs: full ${stats.shrubs[0]}  mid ${stats.shrubs[1]}  far ${stats.shrubs[2]}\n` : "") + (cover.grass ? `grass: ${stats.grass} patches\n` : "") +
            `buildings ${state.building}: L1 ${stats.L1}  L2 ${stats.L2}  plain box ${stats.box}  baked box ${stats.baked}\n` +
            `props ${state.prop}: ${stats.props}   units ${state.unit}: ${stats.units ?? 0}\n` + `shadow ${state.shadow}   draws ${info.drawCalls ?? info.calls}   triangles ${(info.triangles / 1e6).toFixed(2)} M   GPU ${gpu.toFixed(2)} ms\n` +
            `camera ${camera.position.toArray().map((x) => x.toFixed(0)).join(", ")}   ${fly.help()}`;
    });

    /* ---- measuring: interleaved GPU ms per method and pose; look vs L1 with the whole-town baked shadow (12 cm, full coverage:
       the cascades leave out what is past their reach and between them, see the RTS view) ---- */
    const rt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 });
    const toMeasure = (on) => { camera.aspect = on ? W / H : innerWidth / innerHeight; camera.updateProjectionMatrix(); for (const c of csmNodes) if (c.camera) c.updateFrustums(); };
    /* ?warm=<n> renders before the 10 timed ones (default 10: the GPU's clock up after the switch, any late pipeline made) */
    const WARM = +(Q.get("warm") || 10);
    const ms = async () => { renderer.setRenderTarget(rt); for (let k = 0; k < WARM; k++) renderer.render(scene, camera); await renderer.resolveTimestampsAsync("render");
        for (let k = 0; k < 10; k++) renderer.render(scene, camera); const v = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return v / 10; };
    /* debug: one setting timed n times at a pose (ms, the spread) */
    async function rep(pk, t, n = 5) { busy = true; toMeasure(true); setPose(pk); const v = []; try { use(t); apply(camera); for (let i = 0; i < n; i++) v.push(+(await ms()).toFixed(3)); } finally { toMeasure(false); busy = false; } return v; }
    const grab = async () => { renderer.setRenderTarget(rt); for (let k = 0; k < 3; k++) renderer.render(scene, camera); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); renderer.setRenderTarget(null); return px; };
    const setPose = (k) => { const [p, y, pt] = POSES[k]; camera.position.set(...p); camera.rotation.set(pt, y, 0, "YXZ"); camera.updateMatrixWorld(); };
    /* [building, shadow, prop, unit]: each family's methods with the others at the game's */
    const TESTS = [...METHODS.building.map((b) => [b, "csm", "game", "game"]), ...METHODS.shadow.filter((s) => s !== "csm").map((s) => ["game", s, "game", "game"]),
        ...(kinds.length ? METHODS.prop.filter((p) => p !== "game").map((p) => ["game", "csm", p, "game"]) : []), ...(kinds.some((k) => k.unit) ? METHODS.unit.filter((u) => u !== "game").map((u) => ["game", "csm", "game", u]) : [])];
    const use = ([b, s, p = "game", u = "game"]) => { state.building = b; state.shadow = s; state.prop = p; state.unit = u; };
    /* ---- the props' look by distance (the tree method): one of a kind at the origin, 8 sides at 5 and 30 degrees up,
       1080p density, block SSIM against the near model; distances a quarter, half, 1, 2 and 4 times where the impostor's
       texel reaches a pixel ---- */
    /* ---- the ground against its truth (9 Dec): each pose drawn with the grass as truth, game and baked; every pixel binned
       by the distance at which its ray meets the ground; per band the mean colour's OKLab difference from the truth (x100)
       and the mean over 8 x 8 px blocks (local look); the step between neighbouring bands is where a seam shows ---- */
    async function groundCompare(poses = ["ground", "low", "rts", "far"]) {
        if (!cover.grass) return null;
        busy = true; const Wc = 960, Hc = 540, rtc = new THREE.RenderTarget(Wc, Hc, { type: THREE.HalfFloatType, depthBuffer: true, samples: 4 });
        const cam = camera.clone(); cam.aspect = Wc / Hc; cam.updateProjectionMatrix();
        const h2f = (h) => { const sg = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, fr = h & 1023; return sg * (e === 0 ? fr / 1024 * 2 ** -14 : 2 ** (e - 15) * (1 + fr / 1024)); };
        const lab = (r, g, b) => { r = Math.max(r, 0); g = Math.max(g, 0); b = Math.max(b, 0); const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b), q = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
            return [0.2105 * l + 0.7936 * m - 0.0041 * q, 1.978 * l - 2.4286 * m + 0.4506 * q, 0.0259 * l + 0.7828 * m - 0.8087 * q]; };
        const BANDS = [0, 25, 50, 100, 200, 300, 450, 700, 1e9], keep = state.grass, out = {};
        try { for (const pk of poses) {
            const [p, y, pt] = POSES[pk]; cam.position.set(...p); cam.rotation.set(pt, y, 0, "YXZ"); cam.updateMatrixWorld();
            const band = new Int8Array(Wc * Hc).fill(-1), v = new THREE.Vector3();
            for (let py = 0; py < Hc; py++) for (let px = 0; px < Wc; px++) { v.set((px + 0.5) / Wc * 2 - 1, 1 - (py + 0.5) / Hc * 2, 0.5).unproject(cam).sub(cam.position).normalize();
                if (v.y >= -1e-4) continue; const t = -cam.position.y / v.y; let b = 0; while (t >= BANDS[b + 1]) b++; band[py * Wc + px] = b; }
            const frames = {};
            for (const g of ["truth", "game", "baked"]) { state.grass = g; apply(cam); renderer.setRenderTarget(rtc); renderer.setClearColor(0, 1); for (let k = 0; k < 2; k++) renderer.render(scene, cam);
                const px = await renderer.readRenderTargetPixelsAsync(rtc, 0, 0, Wc, Hc); renderer.setRenderTarget(null); const L = new Float32Array(Wc * Hc * 3);
                for (let i = 0; i < Wc * Hc; i++) L.set(lab(h2f(px[i * 4]), h2f(px[i * 4 + 1]), h2f(px[i * 4 + 2])), i * 3); frames[g] = L; }
            const rows = [];
            for (let b = 0; b < BANDS.length - 1; b++) { const m = { truth: [0, 0, 0], game: [0, 0, 0], baked: [0, 0, 0] }; let n = 0;
                for (let i = 0; i < Wc * Hc; i++) if (band[i] === b) { n++; for (const g of Object.keys(m)) for (let c = 0; c < 3; c++) m[g][c] += frames[g][i * 3 + c]; }
                if (n < 200) continue;
                const blk = { game: 0, baked: 0 }; let nb = 0;
                for (let by = 0; by + 8 <= Hc; by += 8) for (let bx = 0; bx + 8 <= Wc; bx += 8) { if (band[(by + 4) * Wc + bx + 4] !== b) continue;
                    const a = { truth: [0, 0, 0], game: [0, 0, 0], baked: [0, 0, 0] };
                    for (let yy = 0; yy < 8; yy++) for (let xx = 0; xx < 8; xx++) { const i = (by + yy) * Wc + bx + xx; for (const g of Object.keys(a)) for (let c = 0; c < 3; c++) a[g][c] += frames[g][i * 3 + c] / 64; }
                    for (const g of ["game", "baked"]) blk[g] += Math.hypot(a[g][0] - a.truth[0], a[g][1] - a.truth[1], a[g][2] - a.truth[2]) * 100; nb++; }
                const dE = (g) => +(Math.hypot(...m[g].map((x, c) => (x - m.truth[c]) / n)) * 100).toFixed(2);
                rows.push({ band: `${BANDS[b]}-${BANDS[b + 1] > 1e8 ? "" : BANDS[b + 1]} m`, px: n, L: +(m.truth[0] / n).toFixed(3), game: dE("game"), baked: dE("baked"),
                    gameBlock: +(blk.game / Math.max(1, nb)).toFixed(2), bakedBlock: +(blk.baked / Math.max(1, nb)).toFixed(2) }); }
            /* GPU ms of the whole frame per grass method at the pose (median of 5, after a first use) */
            const savedCam = [camera.position.clone(), camera.rotation.clone()], gpuMs = {}; setPose(pk); toMeasure(true);
            for (const g of ["truth", "game", "baked"]) { state.grass = g; apply(camera); await ms(); const v = []; for (let k = 0; k < 5; k++) v.push(await ms()); v.sort((a, b) => a - b); gpuMs[g] = +v[2].toFixed(2); }
            toMeasure(false); camera.position.copy(savedCam[0]); camera.rotation.copy(savedCam[1]); camera.updateMatrixWorld();
            out[pk] = { gpuMs, rows }; log(`${pk}: gpu ${JSON.stringify(gpuMs)} | ` + rows.map((r) => `${r.band} game ${r.game} baked ${r.baked}`).join(" | ")); } }
        finally { state.grass = keep; busy = false; }
        await fetch("/save?name=ground-truth.json", { method: "POST", body: JSON.stringify({ when: new Date().toISOString(), out }, null, 1) }); log("saved results/ground-truth.json");
        return (window.__ground = out);
    }
    async function sweepProps(only = null) {
        const S = 512, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 }), out = {};
        const scam = new THREE.PerspectiveCamera(2 * Math.atan(S / H * Math.tan(FOV / 2 * Math.PI / 180)) * 180 / Math.PI, 1, 0.1, 6000);
        const lab = new THREE.Scene(); lab.background = scene.background; lab.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
        const ls = new THREE.DirectionalLight(0xffffff, 2.6); ls.position.copy(SUN).multiplyScalar(100); lab.add(ls, ls.target);
        const grab = async () => { renderer.setRenderTarget(rt); renderer.render(lab, scam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); return px; };
        const group = (parts) => { const g = new THREE.Group(); for (const p of parts || []) g.add(new THREE.Mesh(p.g, p.mat)); g.visible = false; lab.add(g); return g; };
        const card = (k, mode) => { const g = new THREE.Group(), m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), impostorMaterial(k.I, mode, false)); m.frustumCulled = false; g.add(m); g.visible = false; lab.add(g); return g; };
        for (const k of kinds.filter((k) => !k.unit && (!only || only.includes(k.spec.key)))) {
            const C = { near: group(k.models.near), far: k.models.far ? group(k.models.far) : null, three: card(k, "three"), snap: card(k, "snap") }, rows = out[k.spec.key] = [];
            const show = (c) => { for (const [kk, g] of Object.entries(C)) if (g) g.visible = kk === c; }, sharpM = k.texM / PXA, c = k.sphere.center;
            for (const x of [0.25, 0.5, 1, 2, 4]) { const d = Math.max(5, x * sharpM), row = { x, d: Math.round(d), px: 0 }; let n = 0; const acc = { far: 0, three: 0, snap: 0 };
                for (const el of [5, 30]) for (let sd = 0; sd < 8; sd++) { const a = sd * Math.PI / 4 + 0.3, e = el * Math.PI / 180;
                    scam.position.set(c.x + Math.sin(a) * Math.cos(e) * d, c.y + Math.sin(e) * d, c.z + Math.cos(a) * Math.cos(e) * d); scam.lookAt(c); scam.updateMatrixWorld();
                    show("none"); const bg = await grab(); show("near"); const ref = await grab(), box = boxOf(treeMask(ref, bg, S * S), S); if (!box) continue; row.px += box.h; n++;
                    for (const cc of Object.keys(acc)) { if (!C[cc]) continue; show(cc); acc[cc] += 100 * lookSsim(ref, await grab(), box, S); } }
                row.px = Math.round(row.px / Math.max(1, n)); for (const cc of Object.keys(acc)) row[cc] = C[cc] ? +(acc[cc] / Math.max(1, n)).toFixed(1) : null;
                rows.push(row); log(`${k.spec.key} ${row.d} m (${x}x, ${row.px} px): far model ${row.far}  impostor 3-view ${row.three}  nearest view ${row.snap}`); }
            for (const g of Object.values(C)) if (g) lab.remove(g);
        }
        await fetch("/save?name=props-similarity.json", { method: "POST", body: JSON.stringify({ when: new Date().toISOString(), rows: out }, null, 1) }); log("saved results/props-similarity.json");
        return (window.__propsSweep = out);
    }
    /* (9 Dec, the user: "cars ... don't become lighted") a kind's near model and its impostor side by side under the town's
       sun, 8 sides at 30 degrees, at the impostor's gate: a picture strip on the page and per side the impostor's mean
       luminance over the model's (inside the model's outline) */
    async function litPairs(key = "car", el = 30, shadow = false) {
        const k = kinds.find((q) => q.spec.key === key); if (!k) return null;
        const S = 256, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 });
        const scam = new THREE.PerspectiveCamera(2 * Math.atan(S / H * Math.tan(FOV / 2 * Math.PI / 180)) * 180 / Math.PI, 1, 0.1, 6000);
        const lab = new THREE.Scene(); lab.background = scene.background; lab.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
        const ls = new THREE.DirectionalLight(0xffffff, 2.6); ls.position.copy(SUN).multiplyScalar(100); lab.add(ls, ls.target);
        const near = new THREE.Group(); for (const p of k.models.near) near.add(new THREE.Mesh(p.g, p.mat)); lab.add(near);
        const imp = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), impostorMaterial(k.I, "three", false)); imp.frustumCulled = false; lab.add(imp);
        if (shadow) { ls.castShadow = true; const R = k.sphere.radius * 1.5, sc = ls.shadow.camera; sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.near = 1; sc.far = 300;
            ls.shadow.mapSize.set(1024, 1024); ls.target.position.copy(k.sphere.center); ls.position.copy(SUN).multiplyScalar(100).add(k.sphere.center);
            near.traverse((o) => { o.castShadow = o.receiveShadow = true; }); imp.castShadow = imp.receiveShadow = true;
            var fl = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardNodeMaterial({ color: 0x556644 })); fl.rotation.x = -Math.PI / 2; fl.receiveShadow = true; lab.add(fl); }
        const grab = async () => { renderer.setRenderTarget(rt); renderer.render(lab, scam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); return px; };
        const cv = document.createElement("canvas"); cv.width = S * 8; cv.height = S * 2; const cx = cv.getContext("2d"), rows = [];
        const d = Math.max(5, k.texM / PXA) * 0.6, c = k.sphere.center, e = el * Math.PI / 180, lum = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
        for (let sd = 0; sd < 8; sd++) { const a = sd * Math.PI / 4;
            scam.position.set(c.x + Math.sin(a) * Math.cos(e) * d, c.y + Math.sin(e) * d, c.z + Math.cos(a) * Math.cos(e) * d); scam.lookAt(c); scam.updateMatrixWorld();
            /* the outline: the model against the background with the floor away (its shadow on the floor is not the object) */
            if (shadow) fl.visible = false; near.visible = false; imp.visible = false; const bg = await grab(); near.visible = true; const M = await grab(); if (shadow) fl.visible = true;
            const A = await grab(); near.visible = false; imp.visible = true; const B = await grab(); imp.visible = false;
            let la = 0, lb = 0; for (let i = 0; i < S * S * 4; i += 4) if (Math.abs(M[i] - bg[i]) + Math.abs(M[i + 1] - bg[i + 1]) + Math.abs(M[i + 2] - bg[i + 2]) > 12) { la += lum(A, i); lb += lum(B, i); }
            rows.push({ side: sd * 45, ratio: +(lb / Math.max(1, la)).toFixed(3) });
            for (const [img, y] of [[A, 0], [B, S]]) { const id = cx.createImageData(S, S); id.data.set(img); cx.putImageData(id, sd * S, y); } }
        lab.clear(); cv.style.cssText = "position:fixed;left:0;bottom:40px;width:100%;z-index:9;border:2px solid #222"; cv.id = "litPairs";
        document.getElementById("litPairs")?.remove(); document.body.appendChild(cv); log(`${key} lit (impostor / model luminance by side): ${rows.map((r) => r.ratio).join(" ")}`);
        return rows;
    }
    /* (9 Dec) the houses' colour against L1: per pose, the mean RGB of the building pixels (where the frame differs from the
       one without buildings) for a method over L1's, and the mean OKLab difference there (x100) */
    async function houseLook(methods = ["allbaked", "game"], poses = ["low", "rts", "far"]) {
        busy = true; const keep = { ...state }, out = {}; toMeasure(true);
        const lab = (r, g, b) => { const f = (c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; r = f(r); g = f(g); b = f(b);
            const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b), q = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
            return [0.2105 * l + 0.7936 * m - 0.0041 * q, 1.978 * l - 2.4286 * m + 0.4506 * q, 0.0259 * l + 0.7828 * m - 0.8087 * q]; };
        try { for (const pk of poses) { setPose(pk); state.prop = "none"; state.unit = "none";
            const shot = async (b) => { state.building = b; apply(camera); return grab(); };
            const none = await (async () => { const v = BAKED.bm.visible; state.building = "L1"; apply(camera); for (const x of [L1, L2, BOX, BAKED]) x.bm.visible = false; const p = await grab(); return p; })();
            const ref = await shot("L1"), row = {};
            /* inside: the building pixels whose 8 neighbours are building pixels too, so edge pixels (part background) do not count */
            const isB = new Uint8Array(W * H); for (let p = 0; p < W * H; p++) { const i = p * 4; isB[p] = Math.abs(ref[i] - none[i]) + Math.abs(ref[i + 1] - none[i + 1]) + Math.abs(ref[i + 2] - none[i + 2]) >= 10 ? 1 : 0; }
            const inner = (p) => { const x = p % W, y = (p / W) | 0; if (x < 1 || y < 1 || x > W - 2 || y > H - 2) return false;
                for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!isB[p + dy * W + dx]) return false; return true; };
            for (const mth of methods) { const img = await shot(mth); let n = 0, sr = [0, 0, 0], si = [0, 0, 0], dE = 0;
                for (let i = 0; i < W * H * 4; i += 4) { if (!inner(i / 4)) continue;
                    n++; for (let c = 0; c < 3; c++) { sr[c] += ref[i + c]; si[c] += img[i + c]; }
                    const a = lab(ref[i], ref[i + 1], ref[i + 2]), b = lab(img[i], img[i + 1], img[i + 2]); dE += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
                row[mth] = { rgb: sr.map((x, c) => +(si[c] / Math.max(1, x)).toFixed(3)), dE: +(dE / Math.max(1, n) * 100).toFixed(2), px: n }; }
            out[pk] = row; log(`${pk}: ${JSON.stringify(row)}`); } }
        finally { Object.assign(state, keep); toMeasure(false); busy = false; }
        return (window.__houses = out);
    }
    async function measure(rounds = 5) {
        busy = true; const saved = { ...state, pos: camera.position.clone(), rot: camera.rotation.clone() }, cost = {}, look = {}, counts = {};
        toMeasure(true);
        try {
            for (const pk of Object.keys(POSES)) {
                setPose(pk);
                for (const t of TESTS) { use(t); apply(camera); await ms(); }   /* first use: pipelines made */
                for (let r = 0; r < rounds; r++) for (const t of TESTS) { use(t); apply(camera); (cost[pk + "|" + t.join(":")] ||= []).push(await ms()); }
                for (const t of TESTS) { use(t); apply(camera); renderer.info.reset(); renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(null);
                    const info = renderer.info.render; counts[pk + "|" + t.join(":")] = { ...stats, draws: info.drawCalls ?? info.calls, tris: info.triangles }; }
                use(["L1", "bake", "full", "lod0"]); apply(camera); const ref = await grab();
                for (const t of TESTS) { use(t); apply(camera); const img = await grab();
                    look[pk + "|" + t.join(":")] = { look: +(100 * frameSsim(ref, img)).toFixed(1), dE: +meanColourDE(ref, img).toFixed(2) }; }
                log(`${pk}: measured`);
            }
        } finally { toMeasure(false); state.building = saved.building; state.shadow = saved.shadow; camera.position.copy(saved.pos); camera.rotation.copy(saved.rot); busy = false; }
        const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], out = { when: new Date().toISOString(), rounds, dens, nearShadow: NEAR_SHADOW, gpuMs: {}, look, counts };
        for (const [k, a] of Object.entries(cost)) out.gpuMs[k] = +med(a).toFixed(3);
        for (const pk of Object.keys(POSES)) for (const t of TESTS) { const k = pk + "|" + t.join(":"), l = look[k];
            log(`${k.padEnd(26)} ${String(out.gpuMs[k]).padStart(7)} ms   draws ${counts[k].draws}   tris ${(counts[k].tris / 1e6).toFixed(2)} M${l ? `   look ${l.look} %  dE ${l.dE}` : ""}`); }
        await fetch("/save?name=town-results.json", { method: "POST", body: JSON.stringify(out, null, 1) }).catch(() => {});
        log("saved results/town-results.json"); window.__town = out; return out;
    }
    $("measure").onclick = () => { $("measure").disabled = true; measure().catch((e) => log("ERROR " + (e.stack || e))).finally(() => { $("measure").disabled = false; }); };
    /* debug: two states' frames at a pose (measure's path), the share of pixels apart by > 8 in luminance */
    async function diff(pk, A, Bs) { busy = true; toMeasure(true); setPose(pk); const out = [];
        try { for (const t of [A, Bs]) { use(t); apply(camera); out.push(await grab()); } } finally { toMeasure(false); busy = false; }
        let n = 0; for (let i = 0; i < out[0].length; i += 4) if (Math.abs(out[0][i] + out[0][i + 1] - out[1][i] - out[1][i + 1]) > 16) n++; return n / (out[0].length / 4); }
    /* a view's frame as results/<name>.png (measure's path, 1920 x 1080) */
    async function shot(name, pk, t) { busy = true; toMeasure(true); setPose(pk); try { use(t); apply(camera); const px = await grab();
        const c = new OffscreenCanvas(W, H), x = c.getContext("2d"), im = x.createImageData(W, H);
        im.data.set(px.subarray(0, W * H * 4));   /* WebGPU reads back top row first */
        x.putImageData(im, 0, 0); const blob = await c.convertToBlob({ type: "image/png" }), url = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
        await fetch("/save?name=" + name + ".png", { method: "POST", body: url }); } finally { toMeasure(false); busy = false; } }
    window.__t = { houseLook, litPairs, groundCompare, sweepProps, measure, state, apply, camera, pose, stats, renderer, scene, diff, shot, kinds, ctr, rep };
    log("ready - press Measure");
}

/* block SSIM of luminance over the whole frame (halved: 960 x 540, 8 x 8 windows every 4 px) - as foliage/ */
function frameSsim(a, b) {
    const w = W >> 1, h = H >> 1, L = (img) => { const o = new Float32Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const i = ((2 * y + dy) * W + 2 * x + dx) * 4; s += 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2]; } o[y * w + x] = s / 4; }
        return o; };
    const A = L(a), Bb = L(b), C1 = 6.5025, C2 = 58.5225; let sum = 0, n = 0;
    for (let y0 = 0; y0 + 8 <= h; y0 += 4) for (let x0 = 0; x0 + 8 <= w; x0 += 4) {
        let ma = 0, mb = 0, va = 0, vb = 0, cv = 0;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const k = (y0 + y) * w + x0 + x; ma += A[k]; mb += Bb[k]; }
        ma /= 64; mb /= 64;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const k = (y0 + y) * w + x0 + x, da = A[k] - ma, db = Bb[k] - mb; va += da * da; vb += db * db; cv += da * db; }
        va /= 63; vb /= 63; cv /= 63; sum += ((2 * ma * mb + C1) * (2 * cv + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
    }
    return sum / n;
}
/* the frames' mean colours apart, OKLab x 100 */
function meanColourDE(a, b) {
    const mean = (img) => { const m = [0, 0, 0]; for (let i = 0; i < img.length; i += 4) { m[0] += img[i]; m[1] += img[i + 1]; m[2] += img[i + 2]; } return m.map((v) => v / (img.length / 4) / 255); };
    const li = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const ok = ([r, g, b]) => { [r, g, b] = [li(r), li(g), li(b)];
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
    const A = ok(mean(a)), Bb = ok(mean(b)); return 100 * Math.hypot(A[0] - Bb[0], A[1] - Bb[1], A[2] - Bb[2]);
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
