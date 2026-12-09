/* Grass and shrubs (8 Dec 2026): the game's conventional way of drawing ground cover against impostor-style options,
   measured back to back on the same field (the tree work's method: GPU timestamps, methods taking turns, medians; look
   = block SSIM of luminance against a reference frame).

   GRASS, as Dusk Unto Shadows draws it (src/world/foliage/grass): the ground is cut into 8 m patches; every patch in
   reach is one instance group of 440 crossed cards (two upright quads), all patches in ONE instanced draw. Each card's
   place, height and turn come from a hash of the patch and the card's index. A patch's share of cards falls with its
   size on screen (metres per pixel 0.07 -> 0.22: 1 at ~98 m, 0 at ~309 m, 1080 px tall, 42 degree view); the cards
   past the share still run their vertices and collapse to a point; the kept ones grow by 1 / sqrt(share) and sink
   toward the ground below share 0.6. At most 3,200 patches, nearest first.
     game      as above
     kept      the same picture; only the kept cards are drawn (a table of 8-card blocks per patch, rebuilt with the
               shares), so a far patch costs its share of the vertices, not all 440 cards'
     clumps    game cards to 40 m; past that every patch is 16 clump impostors (a 2 m clump of 28 cards baked into
               8 x 8 views of 64 px, nearest view, no parallax), thinned and grown by the same share
     clumps80  the same, cards to 80 m
   The game's grass picture is a Megascans atlas (not redistributable); this page uses the tuft the game draws before
   its atlas loads (BladeGeometry.ts _foliBlades), on the same cards.

   SHRUBS, as the game draws them (src/world/ShrubRendering.ts): instanced meshes per species and level; level by the
   shrub's height on screen: full >= 24 px, mid >= 7 px, far >= 2 px, none below.
     lod0      every shrub full (the reference)
     game      full / mid / far by 24 / 7 / 2 px
     impostor  full mesh >= 24 px; 8 x 8 128 px impostor with 3-view blend and depth parallax >= 7 px; the nearest view
               only (no parallax) below (the tree work's "Claude method" applied to shrubs)
     midimp    full and mid meshes as the game; the nearest-view impostor instead of the far mesh (< 7 px) */
import * as THREE from "three";
import { Fn, uniform, texture, vec3, vec4, float, attribute, instanceIndex, instancedArray, hash, positionGeometry, cameraPosition,
    normalize, smoothstep, sqrt, max, floor, select, cos, sin, mix, uv, varying, dot, positionWorld, transformNormalToView } from "three/tsl";
import { bake, impostorMaterial, partColour, SUN } from "../app.js";
import { proceduralShrub, rng } from "../tree-source.js";

const $ = (id) => document.getElementById(id), logEl = $("log");
const log = (s) => { logEl.textContent += s + "\n"; logEl.scrollTop = 1e9; console.log(s); };
const FOV = 42, W = 1920, H = 1080, PXA = 2 * Math.tan(FOV / 2 * Math.PI / 180) / H;   /* metres per pixel at 1 m */
const K = 440, P = 8, CAP = 3200, LIM = [0.07, 0.22], REACH = LIM[1] / PXA, CLUMPS = 16, NEAR_CARDS = { clumps: 40, clumps80: 80 };
const FIELD = 330, GC = new THREE.Color().setRGB(0.10, 0.14, 0.035);
const SHRUB_PX = [24, 7, 2], SHRUB_H = 1.6;
/* ?ao=0: shrub impostors without the crown's own shade (texels deep in the crown, by baked depth, darker to 0.55) */
const SHRUB_AO = new URLSearchParams(location.search).get("ao") !== "0";

/* ---- the grass ----------------------------------------------------------------------------------------------- */
function tuftTexture() {
    /* the game's tuft before its atlas loads: 46 tapering blades, white on alpha */
    const S = 128, c = document.createElement("canvas"); c.width = c.height = S; const x = c.getContext("2d"), R = rng(77);
    for (let k = 0; k < 46; k++) { const bx = S * (0.08 + R() * 0.84), h = S * (0.45 + R() * 0.55), lean = (R() - 0.5) * S * 0.3, w = 2 + R() * 3.5, g = 180 + R() * 75;
        x.fillStyle = `rgb(${g * 0.92 | 0},${g | 0},${g * 0.8 | 0})`; x.beginPath(); x.moveTo(bx - w, S); x.quadraticCurveTo(bx + lean * 0.3, S - h * 0.6, bx + lean, S - h); x.lineTo(bx + w, S); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
}
/* two crossed cards one unit wide and tall, rooted at y = 0 (the game's _foliGrassGeo); n cards scattered when n > 1 */
function crossedCards(list) {
    const pos = [], uvs = [], nor = [], col = [], idx = [];
    for (const { x = 0, z = 0, h = 1, rot = 0, tint = 1 } of list) {
        const c = Math.cos(rot), s = Math.sin(rot);
        for (const plane of [0, 1]) { const b = pos.length / 3;
            for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
                const lx = plane ? 0 : (u - 0.5) * 2 * h, lz = plane ? (u - 0.5) * 2 * h : 0;
                pos.push(x + c * lx + s * lz, v * h, z - s * lx + c * lz); uvs.push(u, v); nor.push(0, 1, 0);
                const foot = 0.55 + 0.45 * Math.min(1, v / 0.45); col.push(tint * foot, tint * foot, tint * foot); }
            idx.push(b, b + 1, b + 2, b, b + 2, b + 3); } }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); return g;
}
function grassMaterial(tuft, patches, table) {
    const m = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.95, metalness: 0 });
    const ii = instanceIndex.toFloat();
    let slot, fi;
    if (table) { const blk = floor(ii.div(8)), b = table.element(blk.toUint()); slot = floor(b.div(64)); fi = b.sub(slot.mul(64)).mul(8).add(ii.sub(blk.mul(8))); }
    else { slot = floor(ii.div(K)); fi = ii.sub(slot.mul(K)); }
    const p4 = patches.element(slot.toUint()), share = p4.z;
    const base = floor(hash(p4.w).mul(4096)), r = (k) => hash(base.mul(K).add(fi).mul(8).add(k));
    const keep = select(fi.lessThan(share.mul(K)), float(1), float(0));
    const grow = float(1).div(max(sqrt(max(share, 0.01)), 0.4)), fade = smoothstep(0.15, 0.6, share);
    const h = r(2).mul(0.4).add(0.8).mul(0.5).mul(grow), a = r(3).mul(2 * Math.PI), c = cos(a), s = sin(a);
    const lx = positionGeometry.x.mul(h.mul(2)), ly = positionGeometry.y.mul(h).mul(fade), lz = positionGeometry.z.mul(h.mul(2));
    m.positionNode = vec3(p4.x.add(r(0).mul(P)).add(c.mul(lx).add(s.mul(lz)).mul(keep)), ly.mul(keep), p4.y.add(r(1).mul(P)).add(c.mul(lz).sub(s.mul(lx)).mul(keep)));
    const tint = varying(vec3(GC.r, GC.g, GC.b).mul(r(4).mul(0.3).add(0.85))), t = texture(tuft, uv());
    m.colorNode = t.rgb.mul(tint).mul(mix(float(0.55), float(1), smoothstep(0, 0.45, uv().y)));
    m.opacityNode = t.a; m.normalNode = transformNormalToView(vec3(0, 1, 0));
    return m;
}
/* one instanced draw of every selected patch's cards; kept: only the kept cards' 8-card blocks */
function grassDraw(tuft, kept) {
    const card = crossedCards([{}]), patches = instancedArray(CAP, "vec4").toReadOnly(), table = kept ? instancedArray(CAP * 56, "float").toReadOnly() : null;
    const g = new THREE.InstancedBufferGeometry(); g.index = card.index; for (const k of ["position", "uv", "normal"]) g.setAttribute(k, card.attributes[k]); g.instanceCount = 0;
    const mesh = new THREE.Mesh(g, grassMaterial(tuft, patches, table)); mesh.frustumCulled = false; mesh.receiveShadow = true;
    const set = (list) => {
        const a = patches.value.array; list.forEach((p, n) => a.set([p.x0, p.z0, p.share, p.key], n * 4)); patches.value.needsUpdate = true;
        if (!table) return (g.instanceCount = list.length * K);
        const t = table.value.array; let b = 0;
        list.forEach((p, n) => { const keptN = Math.ceil(p.share * K); for (let j = 0; j * 8 < keptN; j++) t[b++] = n * 64 + j; });
        table.value.needsUpdate = true; return (g.instanceCount = b * 8);
    };
    return { mesh, set };
}
/* identity-transform instanced cards for impostors: iPos = (x, y, z, scale) */
function impostorDraw(I, mode, cap, shadow, ao = false) {
    const q = new THREE.PlaneGeometry(2, 2), g = new THREE.InstancedBufferGeometry(); g.index = q.index;
    g.setAttribute("position", q.attributes.position); g.setAttribute("uv", q.attributes.uv);
    const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute("iPos", a); g.instanceCount = 0;
    const mesh = new THREE.Mesh(g, impostorMaterial(I, mode, ao, "quad", attribute("iPos", "vec4"))); mesh.frustumCulled = false; mesh.castShadow = shadow; mesh.receiveShadow = true;
    const set = (list) => { list.forEach((p, n) => a.array.set(p, n * 4)); a.needsUpdate = true; return (g.instanceCount = list.length); };
    return { mesh, set };
}

/* ---- the shrubs ---------------------------------------------------------------------------------------------- */
function shrubMaterial(p) {
    const iP = attribute("iPos", "vec4"), c = partColour(p);
    const m = new THREE.MeshStandardNodeMaterial({ alphaTest: p.cut, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    m.positionNode = iP.xyz.add(positionGeometry.mul(iP.w));
    const n0 = normalize(attribute("normal", "vec3")), nF = select(dot(n0, cameraPosition.sub(positionWorld)).lessThan(0), n0.negate(), n0);
    let nW = nF;
    if (p.crown) { const { c: cc, h } = p.crown, out = positionGeometry.sub(vec3(cc.x, cc.y, cc.z)).div(vec3(h.x * h.x, h.y * h.y, h.z * h.z)); nW = normalize(mix(nF, normalize(out), 0.7)); }
    if (p.cut > 0) m.maskShadowNode = c.a.greaterThan(p.cut);
    m.colorNode = c.rgb; m.opacityNode = c.a; m.normalNode = transformNormalToView(nW).normalize(); return m;
}
function shrubMeshDraw(model, cap) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage);
    const meshes = model.parts.map((p) => { const g = new THREE.InstancedBufferGeometry(); g.index = p.g.index; for (const k of ["position", "uv", "normal"]) g.setAttribute(k, p.g.attributes[k]);
        g.setAttribute("iPos", a); g.instanceCount = 0; const m = new THREE.Mesh(g, shrubMaterial(p)); m.frustumCulled = false; m.castShadow = m.receiveShadow = true; return m; });
    const set = (list) => { list.forEach((p, n) => a.array.set(p, n * 4)); a.needsUpdate = true; for (const m of meshes) m.geometry.instanceCount = list.length; return list.length; };
    const mesh = new THREE.Group(); mesh.add(...meshes); return { mesh, set, tris: model.tris };
}

async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement); await renderer.init();
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    log(`backend ${renderer.backend.isWebGPUBackend ? "WebGPU" : "WebGL"}`);
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fb0d8);
    const sun = new THREE.DirectionalLight(0xffffff, 2.6), half = FIELD + 30;
    sun.position.copy(SUN).multiplyScalar(1200); scene.add(sun, sun.target); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 600, far: 1900 }); sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color().setRGB(GC.r * 0.62, GC.g * 0.62, GC.b * 0.62), roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

    /* grass */
    const tuft = tuftTexture(), gGame = grassDraw(tuft, false), gKept = grassDraw(tuft, true);
    const R = rng(5), clumpCards = []; for (let k = 0; k < 28; k++) { const a = R() * Math.PI * 2, d = Math.sqrt(R()) * 1.0;
        clumpCards.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, h: 0.5 * (0.8 + 0.4 * R()), rot: R() * Math.PI * 2, tint: 0.85 + 0.3 * R() }); }
    const clumpG = crossedCards(clumpCards); clumpG.computeBoundingSphere(); clumpG.computeBoundingBox();
    const clump = { parts: [{ g: clumpG, map: tuft, cut: 0.5, colour: GC, crown: null, vcol: true }], sphere: clumpG.boundingSphere.clone(), h: 0.6, minY: 0, tris: 112 };
    const Ic = await bake(renderer, clump, 8, 64, 2), gClump = impostorDraw(Ic, "snap", CAP * CLUMPS, false);
    /* shrubs */
    const sh = [0, 1, 2].map((l) => proceduralShrub(l));
    log(`shrub levels: ${sh.map((m) => Math.round(m.tris)).join(" / ")} triangles, ${sh[0].h.toFixed(2)} m tall`);
    const Is = await bake(renderer, sh[0], 8, 128, 2);
    const S = []; { const r = rng(9); for (let x = -FIELD; x < FIELD; x += 7) for (let z = -FIELD; z < FIELD; z += 7) if (r() < 0.6) S.push({ x: x + r() * 6, z: z + r() * 6, s: 0.8 + r() * 0.45 }); }
    const sDraw = { lod0: shrubMeshDraw(sh[0], S.length), lod1: shrubMeshDraw(sh[1], S.length), lod2: shrubMeshDraw(sh[2], S.length),
        blend: impostorDraw(Is, "blend", S.length, true, SHRUB_AO), snap: impostorDraw(Is, "snap", S.length, true, SHRUB_AO) };
    log(`${S.length} shrubs, field ${2 * FIELD} m square; grass reach ${REACH.toFixed(0)} m`);
    for (const d of [gGame, gKept, gClump, ...Object.values(sDraw)]) scene.add(d.mesh);

    const METHODS = { grass: ["game", "kept", "clumps", "clumps80", "none"], shrub: ["game", "impostor", "midimp", "lod0", "none"] };
    const state = { grass: "game", shrub: "game" }, stats = {};
    const frustum = new THREE.Frustum(), m4 = new THREE.Matrix4(), box = new THREE.Box3(), sph = new THREE.Sphere();
    /* the selection for a camera: the game's patch walk and shrub levels */
    function apply(cam) {
        cam.updateMatrixWorld(); frustum.setFromProjectionMatrix(m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
        const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z, list = [];
        if (state.grass !== "none") {
            for (let i = Math.floor((cx - REACH) / P); i <= Math.floor((cx + REACH) / P); i++) for (let j = Math.floor((cz - REACH) / P); j <= Math.floor((cz + REACH) / P); j++) {
                const x0 = i * P, z0 = j * P; if (x0 < -FIELD || z0 < -FIELD || x0 + P > FIELD || z0 + P > FIELD) continue;
                const dx = Math.max(x0 - cx, 0, cx - x0 - P), dz = Math.max(z0 - cz, 0, cz - z0 - P), d2 = dx * dx + dz * dz + cy * cy;
                if (d2 > REACH * REACH) continue;
                const mpp = Math.max(1, Math.sqrt(d2)) * PXA, share = mpp <= LIM[0] ? 1 : Math.max(0, 1 - (mpp - LIM[0]) / (LIM[1] - LIM[0]));
                if (share <= 0.02) continue;
                box.min.set(x0 - 3, 0, z0 - 3); box.max.set(x0 + P + 3, 2, z0 + P + 3); if (!frustum.intersectsBox(box)) continue;
                list.push({ x0, z0, share, key: (i + 128) + (j + 128) * 256, d2 });
            }
            list.sort((a, b) => a.d2 - b.d2); list.length = Math.min(list.length, CAP);
        }
        const nc = NEAR_CARDS[state.grass], near = nc ? list.filter((p) => p.d2 <= nc * nc) : list, far = [];
        if (nc) for (const p of list) if (p.d2 > nc * nc) {
            const grow = 1 / Math.max(0.4, Math.sqrt(Math.max(p.share, 0.01))), rr = rng(p.key);
            for (let k = 0; k < CLUMPS; k++) { const x = p.x0 + ((k & 3) + 0.2 + 0.6 * rr()) * 2, z = p.z0 + ((k >> 2) + 0.2 + 0.6 * rr()) * 2, keep = rr();
                if (keep < p.share) far.push([x, 0, z, grow]); } }
        stats.patches = list.length;
        stats.cards = gGame.set(state.grass === "game" || nc ? near : []); gGame.mesh.visible = stats.cards > 0;
        const kc = gKept.set(state.grass === "kept" ? list : []); gKept.mesh.visible = kc > 0; if (state.grass === "kept") stats.cards = kc;
        stats.clumps = gClump.set(far); gClump.mesh.visible = stats.clumps > 0;
        const B = { lod0: [], lod1: [], lod2: [], blend: [], snap: [] };
        if (state.shrub !== "none") for (const s of S) {
            const h = SHRUB_H * s.s, d = Math.hypot(s.x - cx, h * 0.5 - cy, s.z - cz), px = h / Math.max(0.001, d) / PXA;
            if (px < SHRUB_PX[2]) continue; sph.center.set(s.x, h * 0.5, s.z); sph.radius = h * 0.75; if (!frustum.intersectsSphere(sph)) continue;
            const key = state.shrub === "lod0" || px >= SHRUB_PX[0] ? "lod0" : px >= SHRUB_PX[1] ? (state.shrub === "impostor" ? "blend" : "lod1") : state.shrub === "game" ? "lod2" : "snap";
            B[key].push([s.x, 0, s.z, s.s]);
        }
        for (const k in B) { stats[k] = sDraw[k].set(B[k]); sDraw[k].mesh.visible = B[k].length > 0; }
    }

    /* camera and controls */
    const cam = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.3, 6000);
    const POSES = { ground: [[0, 1.7, 250], 0, -0.04], low: [[0, 30, 300], 0, -0.2], rts: [[0, 120, 330], 0, -0.5] };
    let yaw = 0, pitch = 0;
    const pose = (k) => { const [p, y, pt] = POSES[k]; cam.position.set(...p); yaw = y; pitch = pt; };
    for (const [id, list] of [["grass", METHODS.grass], ["shrub", METHODS.shrub], ["pose", Object.keys(POSES)]]) {
        $(id).innerHTML = list.map((k) => `<option value="${k}">${id}: ${k}</option>`).join("");
        $(id).onchange = () => { if (id === "pose") pose($(id).value); else state[id] = $(id).value; $(id).blur(); };
    }
    pose("ground");
    const keys = new Set(); addEventListener("keydown", (e) => keys.add(e.code)); addEventListener("keyup", (e) => keys.delete(e.code)); addEventListener("blur", () => keys.clear());
    let drag = null; renderer.domElement.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; });
    addEventListener("pointerup", () => { drag = null; });
    addEventListener("pointermove", (e) => { if (!drag) return; yaw -= (e.clientX - drag[0]) * 0.004; pitch = Math.max(-1.5, Math.min(1.5, pitch - (e.clientY - drag[1]) * 0.004)); drag = [e.clientX, e.clientY]; });
    addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); });

    let busy = false, last = performance.now(), frames = 0, gpu = 0;
    renderer.setAnimationLoop(async () => {
        if (busy) return;
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        const v = (keys.has("ShiftLeft") ? 60 : 12) * dt, f = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw)), rgt = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
        if (keys.has("KeyW")) cam.position.addScaledVector(f, v); if (keys.has("KeyS")) cam.position.addScaledVector(f, -v);
        if (keys.has("KeyD")) cam.position.addScaledVector(rgt, v); if (keys.has("KeyA")) cam.position.addScaledVector(rgt, -v);
        if (keys.has("KeyE")) cam.position.y += v; if (keys.has("KeyQ")) cam.position.y = Math.max(0.5, cam.position.y - v);
        cam.rotation.set(pitch, yaw, 0, "YXZ");
        apply(cam); renderer.render(scene, cam);
        if (++frames % 30 === 0) gpu = (await renderer.resolveTimestampsAsync("render")) / 30;
        const info = renderer.info.render;
        $("hud").textContent = `grass ${state.grass}: ${stats.patches} patches, ${stats.cards} cards drawn, ${stats.clumps} clump impostors\n` +
            `shrubs ${state.shrub}: full ${stats.lod0}  mid ${stats.lod1}  far ${stats.lod2}  impostor blend ${stats.blend}  snap ${stats.snap}\n` +
            `draws ${info.drawCalls ?? info.calls}   triangles ${(info.triangles / 1e6).toFixed(2)} M   GPU ${gpu.toFixed(2)} ms\n` +
            `camera ${cam.position.toArray().map((x) => x.toFixed(0)).join(", ")}   WASD move, Q/E down/up, Shift fast, drag look`;
    });

    /* ---- measuring: interleaved GPU ms per method and pose; look vs the reference frame ---- */
    const rt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 }), mcam = new THREE.PerspectiveCamera(FOV, W / H, 0.3, 6000);
    const ms = async () => { renderer.setRenderTarget(rt); renderer.render(scene, mcam); await renderer.resolveTimestampsAsync("render");
        for (let k = 0; k < 10; k++) renderer.render(scene, mcam); const v = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return v / 10; };
    const grab = async () => { renderer.setRenderTarget(rt); renderer.render(scene, mcam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H); renderer.setRenderTarget(null); return px; };
    const setPose = (k) => { const [p, y, pt] = POSES[k]; mcam.position.set(...p); mcam.rotation.set(pt, y, 0, "YXZ"); mcam.updateMatrixWorld(); };
    const TESTS = [...METHODS.grass.map((g) => ["grass", g]), ...METHODS.shrub.map((s) => ["shrub", s])];
    const use = ([kind, m]) => { state.grass = kind === "grass" ? m : "none"; state.shrub = kind === "shrub" ? m : "none"; };
    async function measure(rounds = 5) {
        busy = true; const saved = { ...state }, cost = {}, look = {}, counts = {};
        try {
            for (const pk of Object.keys(POSES)) {
                setPose(pk);
                for (let r = 0; r < rounds; r++) for (const t of TESTS) { use(t); apply(mcam); (cost[pk + "|" + t.join(":")] ||= []).push(await ms()); }
                for (const t of TESTS) { use(t); apply(mcam); renderer.info.reset(); renderer.setRenderTarget(rt); renderer.render(scene, mcam); renderer.setRenderTarget(null);
                    const info = renderer.info.render; counts[pk + "|" + t.join(":")] = { ...stats, draws: info.drawCalls ?? info.calls, tris: info.triangles }; }
                const ref = {}; for (const t of [["grass", "game"], ["shrub", "lod0"]]) { use(t); apply(mcam); ref[t[0]] = await grab(); }
                for (const t of TESTS) { if (t[1] === "none") continue; use(t); apply(mcam); const img = await grab();
                    look[pk + "|" + t.join(":")] = { look: +(100 * frameSsim(ref[t[0]], img)).toFixed(1), dE: +meanColourDE(ref[t[0]], img).toFixed(2) }; }
                log(`${pk}: measured`);
            }
        } finally { Object.assign(state, saved); busy = false; }
        const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], out = { when: new Date().toISOString(), rounds, gpuMs: {}, look, counts };
        for (const [k, a] of Object.entries(cost)) out.gpuMs[k] = +med(a).toFixed(3);
        for (const pk of Object.keys(POSES)) for (const t of TESTS) { const k = pk + "|" + t.join(":"), l = look[k];
            log(`${k.padEnd(22)} ${String(out.gpuMs[k]).padStart(7)} ms   draws ${counts[k].draws}   tris ${(counts[k].tris / 1e6).toFixed(2)} M${l ? `   look ${l.look} %  dE ${l.dE}` : ""}`); }
        await fetch("/save?name=foliage-results.json", { method: "POST", body: JSON.stringify(out, null, 1) }).catch(() => {});
        log("saved results/foliage-results.json"); window.__foliage = out; return out;
    }
    $("measure").onclick = () => { $("measure").disabled = true; measure().catch((e) => log("ERROR " + (e.stack || e))).finally(() => { $("measure").disabled = false; }); };
    window.__fol = { measure, state, apply, cam, pose, stats };
    log("ready - press Measure");
}

/* block SSIM of luminance over the whole frame (halved: 960 x 540, 8 x 8 windows every 4 px) */
function frameSsim(a, b) {
    const w = W >> 1, h = H >> 1, L = (img) => { const o = new Float32Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const i = ((2 * y + dy) * W + 2 * x + dx) * 4; s += 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2]; } o[y * w + x] = s / 4; }
        return o; };
    const A = L(a), B = L(b), C1 = 6.5025, C2 = 58.5225; let sum = 0, n = 0;
    for (let y0 = 0; y0 + 8 <= h; y0 += 4) for (let x0 = 0; x0 + 8 <= w; x0 += 4) {
        let ma = 0, mb = 0, va = 0, vb = 0, cv = 0;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const k = (y0 + y) * w + x0 + x; ma += A[k]; mb += B[k]; }
        ma /= 64; mb /= 64;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { const k = (y0 + y) * w + x0 + x, da = A[k] - ma, db = B[k] - mb; va += da * da; vb += db * db; cv += da * db; }
        va /= 63; vb /= 63; cv /= 63; sum += ((2 * ma * mb + C1) * (2 * cv + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
    }
    return sum / n;
}
/* the frames' mean colours apart, OKLab x 100 */
function meanColourDE(a, b) {
    const mean = (img) => { const m = [0, 0, 0]; for (let i = 0; i < img.length; i += 4) { m[0] += img[i]; m[1] += img[i + 1]; m[2] += img[i + 2]; } return m.map((v) => v / (img.length / 4) / 255); };
    const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const ok = ([r, g, b]) => { [r, g, b] = [lin(r), lin(g), lin(b)];
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]; };
    const A = ok(mean(a)), B = ok(mean(b)); return 100 * Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
