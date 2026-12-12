/* TREE TEST - LOD CHAIN (mr-trees, 8 Dec 2026). The user's chain, tried before the game gets it:
     0 - 30 m      LOD0 mesh
     30 - 200 m    "3" impostor: 12 x 12 views, 512 px a view, 3-view blend + depth parallax
     200 - 500 m   "1" impostor: 8 x 8 views, 256 px, 3-view blend + depth parallax
     500 m +       "1" impostor: 8 x 8 views, 128 px
   beside simpler chains (the same mesh distance, one impostor for the rest; the game's switch today; LOD0 everywhere).
   A 32 x 32 forest of the game's plane (fl_plane LOD0), 25 m apart, so every tier is on screen at once. Each tree takes
   its tier by its distance to the camera every frame (a hard switch, no cross-fade).

   Measure (per chain, square and star card, three cameras): GPU ms of one 1920 x 1080 frame (4x MSAA, sun shadows on,
   10 frames, timestamp queries); memory of the chain's textures and mesh; then the switch itself: one tree at each
   tier boundary, drawn by the tier before and the tier after at 1080p pixel density (8 sides, eye 2 m): look % between
   them, colour difference dE, and the share of the tree's pixels that change by more than 8 (what a player sees pop). */
import * as THREE from "three";
import { normalize, attribute, select, dot, cameraPosition, positionWorld, transformNormalToView, vec3, mix, uniform } from "three/tsl";
import { gltfTree, atlasTexture, bake, impostorMaterial, shapeGeometry, partColour, leafNormal, SUN, treeMask, boxOf, lookSsim, meanDE } from "../app.js";

const logEl = document.getElementById("log"), log = (s) => { logEl.textContent += s + "\n"; console.log(s); };
const URL_TREE = "/repo/src/models/Model Builder/fl_plane/LOD0.glb", SIDE = 32, GAP = 25;
const BAKES = { "12x512": [12, 512, 1], "8x256": [8, 256, 2], "8x128": [8, 128, 2] };   /* N, px a view, supersampling */
/* (the user, 8 Dec) "Huang's method" = the user's chain; "Claude method" = mr-trees' pick from the tests and the research:
   the mesh to 30 m (impostors break under ~25 m in game, R100), then ONE 12 x 12 / 512 px impostor - its own mips are the
   256 / 128 px levels, so no extra switches at 200 / 500 m and no second picture - on the star card (16 % less impostor GPU
   in the lab, cut <= 6 px), with alpha-to-coverage on every cut-out (leaves and impostor edges smoothed by the 4x MSAA,
   which a plain alpha test never is: Unity / Godot's advice for foliage under MSAA) */
/* (8 Dec, 9 PM; lod-similarity.html: look % vs LOD0 from 20 to 600 m, 8 sides, 1080p density; forest GPU ms per candidate)
   the Claude method, second version, from that sweep:
     LOD1 mesh scores 99.7 % to 100 m (the same leaves, simpler bark) at 62 % of LOD0's GPU (ground) - every impostor, even
     8x8 x 1024 px, stays 65-87 % there: resolution is not what an impostor lacks up close (12x512 / 8x1024 / 8x256 within
     1-2 points at every distance), so the near "2x better" is the mesh.
     8x8 256 px 3-view blend from 100 m: within 1 point of 12x512, 43 MB instead of 384, cheaper.
     8x8 128 px SNAP (nearest view, no depth) from 250 m: the same look as the 3-view blend from 300 m (74.8 / 74.9, 61.4 /
     61.4, 57.0 / 57.1) at under half its GPU (1.9 vs 4.2 ms ground, 1.6 vs 2.7 ms RTS for 1,024 trees). */
const CHAINS = {
    huang: { name: "Huang's method: mesh 30 / 12x12 512px 200 / 8x8 256px 500 / 8x8 128px", tiers: [[30, "mesh"], [200, "12x512"], [500, "8x256"], [Infinity, "8x128"]] },
    claude: { name: "Claude method: LOD0 20 / LOD1 mesh 100 / 8x8 256px 250 / 8x8 128px snap, star card", tiers: [[20, "mesh"], [100, "lod1"], [250, "8x256"], [Infinity, "8x128s"]], card: "star" },
    claudeV1: { name: "Claude method v1: mesh 30 / one 12x12 512px + star card", tiers: [[30, "mesh"], [Infinity, "12x512"]], card: "star" },
    claudeA2c: { name: "Claude method + alpha-to-coverage", tiers: [[20, "mesh"], [100, "lod1"], [250, "8x256"], [Infinity, "8x128s"]], card: "star", a2c: true },
    one512: { name: "Mesh 30 + one 12x12 512px impostor (its mips do the far levels)", tiers: [[30, "mesh"], [Infinity, "12x512"]] },
    one256: { name: "Mesh 30 + one 8x8 256px impostor", tiers: [[30, "mesh"], [Infinity, "8x256"]] },
    game: { name: "Game switch today: 8x8 128px from 0 m (no mesh)", tiers: [[Infinity, "8x128"]] },
    mesh: { name: "LOD0 mesh everywhere (reference)", tiers: [[Infinity, "mesh"]] },
};
const TINT = { lod1: [1, 0.55, 0.1], "8x128s": [0.3, 0.9, 0.35], mesh: [1, 0.25, 0.25], "12x512": [1, 0.85, 0.2], "8x256": [0.2, 0.85, 1], "8x128": [0.75, 0.4, 1] };
const LABEL = { lod1: "LOD1 mesh", "8x128s": "8x8 128px snap", mesh: "LOD0 mesh", "12x512": "12x12 512px", "8x256": "8x8 256px", "8x128": "8x8 128px" };

async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5)); renderer.setSize(innerWidth, innerHeight);
    document.body.appendChild(renderer.domElement); await renderer.init();
    const gpuTime = renderer.backend.device && renderer.backend.device.features.has("timestamp-query");
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const leafAtlas = await atlasTexture(4, 12, { 32: "fs_leaf_sycamore", 36: "fs_bark_brown" });
    const tree = await gltfTree(URL_TREE, leafAtlas), tree1 = await gltfTree(URL_TREE.replace("LOD0.glb", "LOD1.glb"), leafAtlas);
    log(`tree fl_plane LOD0: ${Math.round(tree.tris)} triangles, ${tree.h.toFixed(1)} m tall, card radius ${tree.sphere.radius.toFixed(1)} m`);
    const I = {}, bakeS = {};
    for (const [k, [N, px, ss]] of Object.entries(BAKES)) { const t0 = performance.now(); I[k] = await bake(renderer, tree, N, px, ss); bakeS[k] = (performance.now() - t0) / 1000; }
    for (const k of Object.keys(BAKES)) log(`bake ${k}: ${bakeS[k].toFixed(1)} s, ${(I[k].bytes / 1048576).toFixed(1)} MB (atlas ${I[k].W} px)`);

    /* ---- materials: per tier (and card shape), a plain and a tinted copy ---- */
    const meshMat = (p, tint, a2c) => { const c = partColour(p), m = new THREE.MeshStandardNodeMaterial({ alphaTest: p.cut, side: THREE.DoubleSide, roughness: 0.9, metalness: 0, alphaToCoverage: a2c && p.cut > 0 });
        const n0 = normalize(attribute("normal", "vec3")), nW = leafNormal(p, select(dot(n0, cameraPosition.sub(positionWorld)).lessThan(0), n0.negate(), n0));
        if (p.cut > 0) m.maskShadowNode = c.a.greaterThan(p.cut);
        m.colorNode = tint ? mix(c.rgb, vec3(...tint), 0.55) : c.rgb; m.opacityNode = c.a; m.normalNode = transformNormalToView(nW).normalize(); return m; };
    const impMat = (k, shape, tint, a2c) => { const m = k === "8x128s" ? impostorMaterial(I["8x128"], "snap", false, shape) : impostorMaterial(I[k], "three", false, shape); m.alphaToCoverage = !!a2c; if (tint) m.colorNode = mix(m.colorNode, vec3(...tint), 0.55); return m; };
    const geo = { quad: new THREE.PlaneGeometry(2, 2), star: shapeGeometry("star") };
    const mats = {};   /* key: tier|shape|tinted */
    const matOf = (k, shape, tint, a2c) => { const key = `${k}|${shape}|${tint ? 1 : 0}|${a2c ? 1 : 0}`; if (mats[key]) return mats[key];
        return (mats[key] = k === "mesh" || k === "lod1" ? (k === "mesh" ? tree : tree1).parts.map((p) => meshMat(p, tint && TINT[k], a2c)) : impMat(k, shape, tint && TINT[k], a2c)); };

    /* ---- the forest: every tree one object per tier, the visible one picked by distance ---- */
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fb0d8); scene.fog = null;
    const sun = new THREE.DirectionalLight(0xffffff, 2.6), half = SIDE * GAP / 2 + 60;
    sun.position.copy(SUN).multiplyScalar(1200); sun.target.position.set(0, 0, 0); scene.add(sun, sun.target);
    sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 600, far: 1900 });
    sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardNodeMaterial({ color: 0x6f7a4e, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = tree.minY - 0.02; ground.receiveShadow = true; scene.add(ground);
    const trees = [], kinds = ["mesh", "lod1", ...Object.keys(BAKES), "8x128s"], isMesh = (k) => k === "mesh" || k === "lod1";
    for (let ix = 0; ix < SIDE; ix++) for (let iz = 0; iz < SIDE; iz++) {
        const x = (ix - (SIDE - 1) / 2) * GAP, z = (iz - (SIDE - 1) / 2) * GAP, rot = (ix * 7 + iz * 13) % 6.283, T = { pos: new THREE.Vector3(x, tree.sphere.center.y, z), obj: {} };
        for (const k of kinds) {
            const g = new THREE.Group(); g.position.set(x - tree.sphere.center.x, 0, z - tree.sphere.center.z); g.rotation.y = rot; g.visible = false;
            if (isMesh(k)) (k === "mesh" ? tree : tree1).parts.forEach((p) => { const m = new THREE.Mesh(p.g, null); m.castShadow = m.receiveShadow = true; m.frustumCulled = false; g.add(m); });
            else { const m = new THREE.Mesh(geo.quad, null); m.castShadow = true; m.frustumCulled = false; g.add(m); }
            g.updateMatrixWorld(true); scene.add(g); T.obj[k] = g;
        }
        trees.push(T);
    }
    let chain = "huang", shape = "quad", tinted = false;
    const applyMats = () => { const a2c = !!CHAINS[chain].a2c; for (const T of trees) for (const k of kinds) { const g = T.obj[k], M = matOf(k, shape, tinted, a2c);
        g.children.forEach((m, i) => { m.material = Array.isArray(M) ? M[i] : M; if (!isMesh(k)) m.geometry = geo[shape]; }); } };
    const tierOf = (d) => CHAINS[chain].tiers.find(([upTo]) => d < upTo)[1];
    const count = {};
    const pick = (cam) => { for (const k of kinds) count[k] = 0;
        for (const T of trees) { const k = tierOf(T.pos.distanceTo(cam.position)); count[k]++; for (const j of kinds) T.obj[j].visible = j === k; } };

    /* ---- cameras ---- */
    const cam = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.5, 6000);
    const corner = -(SIDE - 1) / 2 * GAP - 12;
    /* (three looks down -z; turned by yaw the view is (-sin yaw, 0, -cos yaw): 1.25 pi faces the forest from its -x -z corner) */
    const POSES = { ground: { p: [corner, 2, corner], yaw: Math.PI * 1.25, pitch: 0.06 }, tower: { p: [corner, 30, corner], yaw: Math.PI * 1.25, pitch: -0.12 },
        rts: { p: [0, 120, 330 + half - 60], yaw: 0, pitch: -0.36 } };
    let yaw = 0, pitch = 0;
    const setPose = (name) => { const P = POSES[name]; cam.position.set(...P.p); yaw = P.yaw; pitch = P.pitch; aim(); };
    const aim = () => { cam.rotation.set(pitch, yaw, 0, "YXZ"); cam.updateMatrixWorld(); };
    setPose("ground");
    const cv = renderer.domElement; let drag = null, fly = false;
    cv.addEventListener("mousedown", (e) => { e.preventDefault(); drag = { x: e.clientX, y: e.clientY }; });
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("mousemove", (e) => { if (!drag) return; yaw -= (e.clientX - drag.x) * 0.004; pitch = Math.max(-1.4, Math.min(1.4, pitch - (e.clientY - drag.y) * 0.004)); drag = { x: e.clientX, y: e.clientY }; aim(); });
    addEventListener("mouseup", () => { drag = null; });
    /* WASD walk (Q / E down / up, Shift x5): in the camera's own heading, level */
    const keys = new Set();
    addEventListener("keydown", (e) => { if (e.target.tagName === "SELECT") return; keys.add(e.code); if (["Space", "KeyW", "KeyA", "KeyS", "KeyD"].includes(e.code)) e.preventDefault(); });
    addEventListener("keyup", (e) => keys.delete(e.code)); addEventListener("blur", () => keys.clear());
    const walk = (dt) => { const v = (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 100 : 20) * dt, f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), r = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
        let moved = false; const go = (d, s) => { cam.position.addScaledVector(d, s * v); moved = true; };
        if (keys.has("KeyW")) go(f, 1); if (keys.has("KeyS")) go(f, -1); if (keys.has("KeyD")) go(r, 1); if (keys.has("KeyA")) go(r, -1);
        if (keys.has("KeyE") || keys.has("Space")) go(new THREE.Vector3(0, 1, 0), 1); if (keys.has("KeyQ")) go(new THREE.Vector3(0, 1, 0), -1);
        if (moved) { cam.position.y = Math.max(tree.minY + 1.2, cam.position.y); cam.updateMatrixWorld(); } };
    /* the distance under the cursor: the nearest tree crown the ray meets (a sphere of 0.7 x the card radius round the
       crown's middle - the tier uses the same distance, camera to that point) or else the ground */
    const tip = document.createElement("div"); Object.assign(tip.style, { position: "fixed", pointerEvents: "none", font: "bold 12px Consolas, monospace", color: "#fff",
        textShadow: "0 0 3px #000, 0 0 3px #000", zIndex: 3, whiteSpace: "pre" }); document.body.appendChild(tip);
    const mouse = { x: 0, y: 0, in: false }, ray = new THREE.Raycaster(), rc = 0.7 * tree.sphere.radius;
    cv.addEventListener("mousemove", (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true; });
    cv.addEventListener("mouseleave", () => { mouse.in = false; tip.textContent = ""; });
    const pointAt = () => { if (!mouse.in) return; const rect = cv.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2((mouse.x - rect.left) / rect.width * 2 - 1, -(mouse.y - rect.top) / rect.height * 2 + 1), cam);
        const o = ray.ray.origin, d = ray.ray.direction; let best = Infinity, hitT = null;
        for (const T of trees) { const oc = o.clone().sub(T.pos), b = oc.dot(d), c = oc.lengthSq() - rc * rc, h = b * b - c; if (h < 0) continue; const t = -b - Math.sqrt(h); if (t > 0 && t < best) { best = t; hitT = T; } }
        const tg = d.y < -1e-6 ? (tree.minY - o.y) / d.y : Infinity;
        if (hitT && best < tg) { const dist = hitT.pos.distanceTo(cam.position); tip.textContent = `${dist.toFixed(0)} m  tree - ${LABEL[tierOf(dist)]}`; }
        else if (tg < Infinity) { const p = o.clone().addScaledVector(d, tg); tip.textContent = `${p.distanceTo(cam.position).toFixed(0)} m  ground`; }
        else tip.textContent = "sky";
        tip.style.left = mouse.x + 16 + "px"; tip.style.top = mouse.y + 14 + "px"; };
    cv.addEventListener("wheel", (e) => { e.preventDefault(); const f = new THREE.Vector3(); cam.getWorldDirection(f); cam.position.addScaledVector(f, -e.deltaY * 0.05); cam.updateMatrixWorld(); }, { passive: false });
    addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); });

    /* ---- controls ---- */
    const sel = document.getElementById("chain");
    for (const [k, C] of Object.entries(CHAINS)) sel.add(new Option(C.name, k));
    const cardSel = document.getElementById("card"), toggle = document.getElementById("toggle");
    const setChain = (c) => { chain = c; sel.value = c; shape = CHAINS[c].card || (c === "huang" ? "quad" : shape); cardSel.value = shape; applyMats();
        toggle.textContent = c === "claude" ? "Showing: Claude method (switch to Huang's)" : c === "huang" ? "Showing: Huang's method (switch to Claude)" : "Huang's / Claude"; };
    sel.onchange = () => { setChain(sel.value); sel.blur(); };
    toggle.onclick = () => { setChain(chain === "claude" ? "huang" : "claude"); toggle.blur(); };
    addEventListener("keydown", (e) => { if (e.code === "KeyT") toggle.onclick(); });
    cardSel.onchange = (e) => { shape = e.target.value; applyMats(); cardSel.blur(); };
    document.getElementById("cam").onchange = (e) => { setPose(e.target.value); e.target.blur(); };
    document.getElementById("fly").onclick = (e) => { fly = !fly; e.target.textContent = fly ? "Stop" : "Fly forward"; };
    document.getElementById("tint").onclick = (e) => { tinted = !tinted; applyMats(); e.target.textContent = tinted ? "Tier colours: ON" : "Tier colours: off"; };
    document.getElementById("shadow").onclick = (e) => { sun.castShadow = !sun.castShadow; e.target.textContent = sun.castShadow ? "Shadows: on" : "Shadows: off"; };
    document.getElementById("key").innerHTML = kinds.map((k) => `<i style="background:rgb(${TINT[k].map((v) => Math.round(v * 255))})"></i>${LABEL[k]}`).join("");
    setChain("huang");

    /* ---- memory: the chain's own textures (both pictures, with mips) and the mesh ---- */
    const memMB = (c) => [...new Set(CHAINS[c].tiers.map(([, k]) => k === "8x128s" ? "8x128" : k))].reduce((s, k) => s + (k === "mesh" ? tree.geoBytes + tree.texBytes : k === "lod1" ? tree1.geoBytes : I[k].bytes), 0) / 1048576;

    /* ---- the live loop: tier counts, draws, GPU ms (resolved every 20 frames) ---- */
    const hud = document.getElementById("hud"); let frames = 0, gpuMs = null, last = performance.now(), busy = false, fpsS = 0;
    const loop = async () => {
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now; fpsS = fpsS * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
        if (!busy) {
            if (fly) { const f = new THREE.Vector3(); cam.getWorldDirection(f); f.y = 0; f.normalize(); cam.position.addScaledVector(f, 20 * dt); cam.updateMatrixWorld(); }
            walk(dt); pointAt();
            const barH = document.getElementById("bar").offsetHeight + 6 + "px"; hud.style.top = barH; document.getElementById("res").style.top = barH;   /* under the bar however it wraps */
            pick(cam); renderer.render(scene, cam); frames++;
            if (gpuTime && frames % 20 === 0) { const ms = await renderer.resolveTimestampsAsync("render"); if (ms) gpuMs = ms / 20; }
            const C = CHAINS[chain], draws = renderer.info.render.drawCalls;
            hud.textContent = `${C.name}\n` + C.tiers.map(([upTo, k], i) => `${LABEL[k].padEnd(12)} ${(i ? C.tiers[i - 1][0] : 0) + "-" + (upTo === Infinity ? "" : upTo)} m`.padEnd(32) + `${String(count[k]).padStart(5)} trees`).join("\n") +
                `\ncard ${shape === "quad" ? "square (2 tri)" : "star (16 tri)"}   alpha-to-coverage ${C.a2c ? "on" : "off"}   draws ${draws}   GPU ${gpuMs == null ? "-" : gpuMs.toFixed(2)} ms   fps ${fpsS.toFixed(0)}\ntextures + mesh ${memMB(chain).toFixed(0)} MB   camera ${cam.position.x.toFixed(0)}, ${cam.position.y.toFixed(0)}, ${cam.position.z.toFixed(0)}`;
        }
        requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    document.getElementById("measure").disabled = false;
    window.__chain = { trees, I, CHAINS, setPose, cam };

    /* ---- measure ---- */
    document.getElementById("measure").onclick = async () => {
        busy = true; const btn = document.getElementById("measure"); btn.disabled = true; const t0 = performance.now();
        const keep = { chain, shape, tinted, p: cam.position.clone(), yaw, pitch }; if (tinted) { tinted = false; applyMats(); }
        const W = 1920, H = 1080, rt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 }), mcam = new THREE.PerspectiveCamera(50, W / H, 0.5, 6000);
        const out = { when: new Date().toISOString(), frame: [W, H], trees: trees.length, bakeS, memMB: {}, gpu: [], switches: [] };
        const frameMs = async () => { if (!gpuTime) return null; renderer.setRenderTarget(rt); renderer.render(scene, mcam); await renderer.resolveTimestampsAsync("render");
            for (let k = 0; k < 10; k++) renderer.render(scene, mcam); const ms = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return ms / 10; };
        for (const c of Object.keys(CHAINS)) { out.memMB[c] = memMB(c); chain = c;
            for (const sh of ["quad", "star"]) { if (c === "mesh" && sh === "star") continue; shape = sh; applyMats();
                const row = { chain: c, card: sh };
                for (const pose of Object.keys(POSES)) { setPose(pose); mcam.position.copy(cam.position); mcam.quaternion.copy(cam.quaternion); mcam.updateMatrixWorld(); pick(mcam);
                    const runs = []; for (let r = 0; r < 3; r++) runs.push(await frameMs()); runs.sort((a, b) => a - b); row[pose] = runs[1];
                    row[pose + "Draws"] = renderer.info.render.drawCalls; row[pose + "Tiers"] = { ...count }; }
                out.gpu.push(row); log(`gpu ${c} ${sh}: ground ${row.ground?.toFixed(2)} tower ${row.tower?.toFixed(2)} rts ${row.rts?.toFixed(2)} ms`); } }
        /* the switch: one tree, eye 2 m, at each boundary of the user's chain, before / after tier, 8 sides, 1080p density */
        const S = 1024, srt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 }), scam = new THREE.PerspectiveCamera(2 * Math.atan(S / H * Math.tan(25 * Math.PI / 180)) * 180 / Math.PI, 1, 0.5, 6000);
        const T0 = trees[Math.floor(trees.length / 2) + SIDE / 2], grab = async (k) => { for (const j of kinds) T0.obj[j].visible = j === k; renderer.setRenderTarget(srt); renderer.render(scene, scam);
            const px = await renderer.readRenderTargetPixelsAsync(srt, 0, 0, S, S); renderer.setRenderTarget(null); return px; };
        const hideAll = () => { for (const T of trees) for (const j of kinds) T.obj[j].visible = false; };
        shape = "quad"; applyMats();
        const tiers = CHAINS.huang.tiers;
        for (let b = 0; b < tiers.length - 1; b++) {
            const d = tiers[b][0], A = tiers[b][1], B = tiers[b + 1][1], acc = { at: d, from: A, to: B, look: 0, dE: 0, changed: 0, treePx: 0 };
            for (let s = 0; s < 8; s++) { const a = s * Math.PI / 4 + 0.3;
                hideAll(); scam.position.set(T0.pos.x + Math.sin(a) * d, tree.minY + 2, T0.pos.z + Math.cos(a) * d); scam.lookAt(T0.pos); scam.updateMatrixWorld();
                const bg = await grab("none"), ia = await grab(A), ib = await grab(B), n = S * S, ma = treeMask(ia, bg, n), mb = treeMask(ib, bg, n), box = boxOf(ma, S) || boxOf(mb, S);
                if (!box) continue;
                let ch = 0, cnt = 0; for (let k = 0; k < n; k++) if (ma[k] || mb[k]) { cnt++; const i = k * 4, la = 0.2126 * ia[i] + 0.7152 * ia[i + 1] + 0.0722 * ia[i + 2], lb = 0.2126 * ib[i] + 0.7152 * ib[i + 1] + 0.0722 * ib[i + 2]; if (Math.abs(la - lb) > 8) ch++; }
                acc.look += 100 * lookSsim(ia, ib, box, S) / 8; acc.dE += meanDE(ia, ib, ma, mb, n) / 8; acc.changed += 100 * ch / Math.max(cnt, 1) / 8; acc.treePx += box.h / 8;
                if (s === 0) { /* a side-by-side picture of the switch: before | after */ acc.pic = [ia, ib]; }
            }
            out.switches.push(acc); log(`switch at ${d} m ${A} -> ${B}: look ${acc.look.toFixed(1)} %, dE ${acc.dE.toFixed(2)}, pixels changed ${acc.changed.toFixed(1)} %, tree ${acc.treePx.toFixed(0)} px tall`);
        }
        /* save: the numbers and a strip of before | after per boundary */
        const strip = document.createElement("canvas"), cw = 384; strip.width = cw * 2 * out.switches.length; strip.height = cw; const cx = strip.getContext("2d");
        out.switches.forEach((sw, i) => sw.pic.forEach((px, j) => { const id = new ImageData(S, S); for (let y = 0; y < S; y++) id.data.set(px.subarray((S - 1 - y) * S * 4, (S - y) * S * 4), y * S * 4);
            const c2 = document.createElement("canvas"); c2.width = c2.height = S; c2.getContext("2d").putImageData(id, 0, 0); cx.drawImage(c2, (i * 2 + j) * cw, 0, cw, cw);
            cx.fillStyle = "#fff"; cx.font = "bold 15px system-ui"; cx.fillText(`${sw.at} m ${j ? "after: " + LABEL[sw.to] : "before: " + LABEL[sw.from]}`, (i * 2 + j) * cw + 8, 20); }));
        for (const sw of out.switches) delete sw.pic;
        out.secs = (performance.now() - t0) / 1000;
        await fetch("/save?name=lod-chain-results.json", { method: "POST", body: JSON.stringify(out, null, 1) });
        await fetch("/save?name=lod-chain-switches.png", { method: "POST", body: strip.toDataURL("image/png") });
        show(out); rt.dispose(); srt.dispose();
        chain = keep.chain; shape = keep.shape; tinted = keep.tinted; applyMats(); cam.position.copy(keep.p); yaw = keep.yaw; pitch = keep.pitch; aim();
        busy = false; btn.disabled = false; log(`measured in ${out.secs.toFixed(0)} s: results/lod-chain-results.json, results/lod-chain-switches.png`);
    };
    /* interleaved A / B: the machine drifts (other work, heat), so the chains take turns, n rounds per pose; medians */
    window.__ab = async (list = ["huang", "claude", "claudeNoA2c"], n = 9, cards = { huang: "quad" }) => {
        busy = true; const W = 1920, H = 1080, rt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 }), mcam = new THREE.PerspectiveCamera(50, W / H, 0.5, 6000);
        const keep = { chain, shape }, res = {};
        const ms = async () => { renderer.setRenderTarget(rt); renderer.render(scene, mcam); await renderer.resolveTimestampsAsync("render");
            for (let k = 0; k < 10; k++) renderer.render(scene, mcam); const v = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return v / 10; };
        for (const pose of Object.keys(POSES)) { setPose(pose); mcam.position.copy(cam.position); mcam.quaternion.copy(cam.quaternion); mcam.updateMatrixWorld();
            for (let r = 0; r < n; r++) for (const c of list) { chain = c; shape = cards[c] || CHAINS[c].card || "quad"; applyMats(); pick(mcam);
                (res[c + "|" + pose] ||= []).push(await ms()); } }
        chain = keep.chain; shape = keep.shape; applyMats(); rt.dispose(); busy = false;
        const med = (a) => { const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };
        return Object.fromEntries(Object.entries(res).map(([k, a]) => [k, +med(a).toFixed(3)])); };
    const show = (o) => { const R = document.getElementById("res"); R.style.display = "block"; const f = (v, d = 2) => v == null ? "-" : (+v).toFixed(d);
        R.innerHTML = `<b>GPU ms, one 1920x1080 frame, 4x MSAA, shadows (median of 3 x 10 frames)</b><table><tr><th>chain</th><th>card</th><th>ground</th><th>30 m up</th><th>RTS</th><th>draws RTS</th><th>memory MB</th></tr>` +
            o.gpu.map((r) => `<tr><td>${r.chain}</td><td>${r.card === "quad" ? "square" : "star"}</td><td>${f(r.ground)}</td><td>${f(r.tower)}</td><td>${f(r.rts)}</td><td>${r.rtsDraws}</td><td>${f(o.memMB[r.chain], 0)}</td></tr>`).join("") + `</table>` +
            `<b>The switch in your chain (one tree, eye 2 m, 8 sides, 1080p)</b><table><tr><th>at</th><th>from</th><th>to</th><th>look %</th><th>dE</th><th>pixels changed</th><th>tree px tall</th></tr>` +
            o.switches.map((s) => `<tr><td>${s.at} m</td><td>${LABEL[s.from]}</td><td>${LABEL[s.to]}</td><td>${f(s.look, 1)}</td><td>${f(s.dE)}</td><td>${f(s.changed, 1)} %</td><td>${f(s.treePx, 0)}</td></tr>`).join("") + `</table>` +
            `<b>Bakes</b><table>${Object.keys(BAKES).map((k) => `<tr><td>${LABEL[k]}</td><td>${f(o.bakeS[k], 1)} s</td><td>${f(I[k].bytes / 1048576, 1)} MB</td><td>atlas ${I[k].W} px</td></tr>`).join("")}</table>` +
            `<img src="/results/lod-chain-switches.png?${Date.now()}" style="width:100%">`; };
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
