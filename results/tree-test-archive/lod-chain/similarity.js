/* TREE TEST - WHERE SHOULD EACH LOD START? (mr-trees, 8 Dec 2026; the user: "explore based on similarity at what distances
   these LODs should activate ... 2 times better [resolution] at less than 100 m ... even more performance off far trees")

   Look: one fl_plane tree, eye 2 m, 8 sides, at 20 - 600 m, drawn at 1080p pixel density (4x MSAA) by LOD0 and by each
   candidate: look % (block SSIM of luminance vs LOD0, app.js lookSsim), dE (OKLab mean colour x100), tree px tall.
   Cost: a 32 x 32 forest 25 m apart drawn ENTIRELY by one candidate (star card for impostors), GPU ms of a 1920 x 1080
   frame, candidates taking turns (the machine drifts), median of n rounds, ground and RTS cameras.

   Candidates
     LOD1 mesh     fl_plane LOD1.glb: the same leaves, simpler bark (10.4 k triangles vs 28.6 k)
     12x512        12 x 12 views, 512 px, 3-view blend + depth parallax (the Claude method's one impostor)
     8x1024        8 x 8 views, 1024 px (8192 px atlas, the cap): twice the texels of 12x512 a view
     8x256 / 8x128 8 x 8 views, 3-view blend + parallax
     8x128 snap    8 x 8 views, 128 px, the nearest view only, no parallax: 1 picture read a pixel instead of 9 */
import * as THREE from "three";
import { normalize, attribute, select, dot, cameraPosition, positionWorld, transformNormalToView } from "three/tsl";
import { gltfTree, atlasTexture, bake, impostorMaterial, shapeGeometry, partColour, leafNormal, SUN, treeMask, boxOf, lookSsim, meanDE } from "../app.js";

const logEl = document.getElementById("log"), log = (s) => { logEl.textContent += s + "\n"; console.log(s); };
const DIR = "/repo/src/models/Model Builder/fl_plane/";
const BAKES = { "12x512": [12, 512, 1], "8x1024": [8, 1024, 1], "8x256": [8, 256, 2], "8x128": [8, 128, 2] };
const CANDS = {
    lod1: { label: "LOD1 mesh (10k tri)", mesh: "lod1" },
    "12x512": { label: "12x12 512px", bake: "12x512", mode: "three" },
    "8x1024": { label: "8x8 1024px", bake: "8x1024", mode: "three" },
    "8x256": { label: "8x8 256px", bake: "8x256", mode: "three" },
    "8x128": { label: "8x8 128px", bake: "8x128", mode: "three" },
    "8x128s": { label: "8x8 128px snap (1 view, no depth)", bake: "8x128", mode: "snap" },
};
const DISTS = [20, 30, 40, 50, 60, 80, 100, 130, 160, 200, 300, 400, 600];

async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement); await renderer.init();
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const atlas = await atlasTexture(4, 12, { 32: "fs_leaf_sycamore", 36: "fs_bark_brown" });
    const meshes = { lod0: await gltfTree(DIR + "LOD0.glb", atlas), lod1: await gltfTree(DIR + "LOD1.glb", atlas) };
    const tree = meshes.lod0;
    log(`LOD0 ${Math.round(tree.tris)} tri, LOD1 ${Math.round(meshes.lod1.tris)} tri, ${tree.h.toFixed(1)} m tall`);
    const I = {};
    for (const [k, [N, px, ss]] of Object.entries(BAKES)) { const t0 = performance.now(); I[k] = await bake(renderer, tree, N, px, ss);
        log(`bake ${k}: ${((performance.now() - t0) / 1000).toFixed(1)} s, ${(I[k].bytes / 1048576).toFixed(0)} MB, atlas ${I[k].W} px`); }

    const meshMat = (p) => { const c = partColour(p), m = new THREE.MeshStandardNodeMaterial({ alphaTest: p.cut, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
        const n0 = normalize(attribute("normal", "vec3")), nW = leafNormal(p, select(dot(n0, cameraPosition.sub(positionWorld)).lessThan(0), n0.negate(), n0));
        if (p.cut > 0) m.maskShadowNode = c.a.greaterThan(p.cut);
        m.colorNode = c.rgb; m.opacityNode = c.a; m.normalNode = transformNormalToView(nW).normalize(); return m; };
    const mm = { lod0: meshes.lod0.parts.map(meshMat), lod1: meshes.lod1.parts.map(meshMat) };
    const geo = { quad: new THREE.PlaneGeometry(2, 2), star: shapeGeometry("star") };
    const im = {}; const impMat = (k, shape) => im[k + shape] ||= impostorMaterial(I[CANDS[k].bake], CANDS[k].mode, false, shape);

    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fb0d8);
    const sun = new THREE.DirectionalLight(0xffffff, 2.6), half = 16 * 25 + 60;
    sun.position.copy(SUN).multiplyScalar(1200); scene.add(sun, sun.target); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 600, far: 1900 }); sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardNodeMaterial({ color: 0x6f7a4e, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = tree.minY - 0.02; ground.receiveShadow = true; scene.add(ground);
    /* a tree as one object per drawing: lod0, lod1 and every impostor candidate */
    const kinds = ["lod0", ...Object.keys(CANDS)];
    const makeTree = (x, z, rot, shape) => { const o = {};
        for (const k of kinds) { const g = new THREE.Group(); g.position.set(x - tree.sphere.center.x, 0, z - tree.sphere.center.z); g.rotation.y = rot; g.visible = false;
            const M = k === "lod0" || CANDS[k].mesh ? mm[k === "lod0" ? "lod0" : CANDS[k].mesh] : null;
            if (M) meshes[k === "lod0" ? "lod0" : CANDS[k].mesh].parts.forEach((p, i) => { const m = new THREE.Mesh(p.g, M[i]); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; g.add(m); });
            else { const m = new THREE.Mesh(geo[shape], impMat(k, shape)); m.castShadow = true; m.frustumCulled = false; g.add(m); }
            g.updateMatrixWorld(true); scene.add(g); o[k] = g; }
        return o; };
    const show = (o, k) => { for (const j of kinds) o[j].visible = j === k; };

    /* ---- look: one tree at the origin, square card (the look; the star only trims empty card) ---- */
    const one = makeTree(0, 0, 0.7, "quad");
    const H = 1080, S = 1024, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 });
    const scam = new THREE.PerspectiveCamera(2 * Math.atan(S / H * Math.tan(25 * Math.PI / 180)) * 180 / Math.PI, 1, 0.5, 6000);
    const grab = async (k) => { show(one, k); renderer.setRenderTarget(rt); renderer.render(scene, scam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); return px; };
    const look = [];
    for (const d of DISTS) { const row = { d, px: 0 }; for (const k of Object.keys(CANDS)) row[k] = { look: 0, dE: 0 };
        for (let s = 0; s < 8; s++) { const a = s * Math.PI / 4 + 0.3;
            scam.position.set(Math.sin(a) * d, tree.minY + 2, Math.cos(a) * d); scam.lookAt(0, tree.sphere.center.y, 0); scam.updateMatrixWorld();
            const bg = await grab("none"), ref = await grab("lod0"), n = S * S, mr = treeMask(ref, bg, n), box = boxOf(mr, S); if (!box) continue; row.px += box.h / 8;
            for (const k of Object.keys(CANDS)) { const c = await grab(k), mc = treeMask(c, bg, n);
                row[k].look += 100 * lookSsim(ref, c, box, S) / 8; row[k].dE += meanDE(ref, c, mr, mc, n) / 8; } }
        look.push(row); log(`${String(d).padStart(4)} m (${row.px.toFixed(0)} px): ` + Object.keys(CANDS).map((k) => `${k} ${row[k].look.toFixed(1)}`).join("  ")); }
    show(one, "none");

    /* ---- cost: the forest drawn entirely by one candidate, candidates taking turns ---- */
    const forest = []; for (let ix = 0; ix < 32; ix++) for (let iz = 0; iz < 32; iz++) forest.push(makeTree((ix - 15.5) * 25, (iz - 15.5) * 25, (ix * 7 + iz * 13) % 6.283, "star"));
    const W = 1920, frt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 }), fcam = new THREE.PerspectiveCamera(50, W / H, 0.5, 6000);
    const corner = -15.5 * 25 - 12, POSES = { ground: [[corner, 2, corner], Math.PI * 1.25, 0.06], rts: [[0, 120, 730], 0, -0.36] };
    const ms = async () => { renderer.setRenderTarget(frt); renderer.render(scene, fcam); await renderer.resolveTimestampsAsync("render");
        for (let k = 0; k < 10; k++) renderer.render(scene, fcam); const v = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return v / 10; };
    const cost = {}, list = ["lod0", ...Object.keys(CANDS)], rounds = 7;
    for (const [pose, [p, yaw, pitch]] of Object.entries(POSES)) { fcam.position.set(...p); fcam.rotation.set(pitch, yaw, 0, "YXZ"); fcam.updateMatrixWorld();
        for (let r = 0; r < rounds; r++) for (const k of list) { for (const T of forest) show(T, k); (cost[k + "|" + pose] ||= []).push(await ms()); } }
    const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const costMed = Object.fromEntries(Object.entries(cost).map(([k, a]) => [k, +med(a).toFixed(3)]));
    for (const k of list) log(`cost ${k}: ground ${costMed[k + "|ground"]} ms, RTS ${costMed[k + "|rts"]} ms (1024 trees)`);

    const out = { when: new Date().toISOString(), dists: DISTS, cands: CANDS, look, cost: costMed, memMB: Object.fromEntries(Object.keys(BAKES).map((k) => [k, +(I[k].bytes / 1048576).toFixed(1)])) };
    await fetch("/save?name=lod-similarity.json", { method: "POST", body: JSON.stringify(out, null, 1) });
    log("saved results/lod-similarity.json"); window.__sim = out;
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
