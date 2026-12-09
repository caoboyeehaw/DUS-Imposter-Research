/* Infantry and what it carries (9 Dec 2026): the game's soldier (inf_desert_marine, 15 rigid pieces, LOD0 / LOD1 / LOD2)
   with a rifle (M4, three levels), a launcher (AT4, RPG-7, Javelin) or a machine gun (M240), drawn the game's way beside
   impostor options, then a look sweep by distance (the tree work's method) and a crowd's GPU cost.

   The game (InfantryRigDefinitions.ts INF_RIG.lodM): body LOD0 < 70 m, LOD1 < 260 m, LOD2 beyond; the rifle's levels
   follow the body's; launchers and the machine gun have one level. Soldiers cast a sun shadow within 350 m
   (SoldierInstancePool.ts SI_SHADOW_M).
     lod0     every soldier and weapon at LOD0 (the reference)
     game     as above
     wimp     the game's body levels; every weapon an impostor past 15 m (8 x 8 views of 64 px, 3-view blend)
     kit      LOD0 body + weapon < 70 m; past that the whole soldier with his weapon one impostor (8 x 8, 128 px,
              3-view blend) to 260 m, the nearest view of a 64 px one beyond
     kitsnap  the same with the nearest view from 70 m
   The models are the game's own and are not in this repository (local/infantry, git ignored); their source is not
   recorded, so no picture of them is published either. Without them the page says so and stops. */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { bake, impostorMaterial, lookSsim, treeMask, boxOf, meanDE } from "../app.js";
import { loadModel, levelDraw, impostorDraw } from "../town/kinds.js";
import { flyCamera } from "../fly.js";

const $ = (id) => document.getElementById(id), logEl = $("log");
const log = (s) => { logEl.textContent += s + "\n"; logEl.scrollTop = 1e9; console.log(s); };
const Q = new URLSearchParams(location.search);
const FOV = 42, H = 1080, PXA = 2 * Math.tan(FOV / 2 * Math.PI / 180) / H;
const SUN = (() => { const a = 60 * Math.PI / 180, e = 45 * Math.PI / 180; return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)); })();
const DIR = "../local/infantry/";
const LOD_M = [70, 260], SHADOW_M = 350, WIMP_M = 15;
/* kit: weapon files (one per body level, or one for all) and where it is held */
const KITS = {
    rifle: { files: ["m4_LOD0", "m4_LOD1", "m4_LOD2"], hold: "hand", pitch: -0.25 },
    at4: { files: ["at4"], hold: "shoulder" },
    rpg7: { files: ["rpg7"], hold: "shoulder" },
    javelin: { files: ["javelin"], hold: "shoulder" },
    mg: { files: ["m240"], hold: "hip", pitch: -0.1 },
};
const METHODS = ["game", "lod0", "wimp", "kit", "kitsnap"];

/* a model's parts as the baker reads them (opaque: soldiers and weapons have no cut-outs) */
const asParts = (list) => list.map(({ g, mat }) => ({ g, map: mat.map || null, cut: 0, colour: mat.map ? new THREE.Color(1, 1, 1).copy(mat.color) : new THREE.Color().copy(mat.color), crown: null, vcol: false }));
const sphereOf = (list) => { const b = new THREE.Box3(); for (const { g } of list) { g.computeBoundingBox(); b.union(g.boundingBox); } return { box: b, sphere: b.getBoundingSphere(new THREE.Sphere()) }; };
const shift = (list, m) => { for (const { g } of list) g.applyMatrix4(m); return list; };
const triCount = (list) => list.reduce((s, { g }) => s + (g.index ? g.index.count : g.attributes.position.count) / 3, 0);

async function main() {
    const renderer = new THREE.WebGPURenderer({ antialias: true, trackTimestamp: true });
    renderer.setPixelRatio(1); renderer.setSize(innerWidth, innerHeight); document.body.appendChild(renderer.domElement); await renderer.init();
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x8fb0d8);
    scene.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 2.6); sun.position.copy(SUN).multiplyScalar(1200); scene.add(sun, sun.target);
    sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); Object.assign(sun.shadow.camera, { left: -SHADOW_M, right: SHADOW_M, top: SHADOW_M, bottom: -SHADOW_M, near: 600, far: 1900 });
    sun.shadow.camera.updateProjectionMatrix(); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshStandardNodeMaterial({ color: new THREE.Color().setRGB(0.09, 0.11, 0.06), roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);

    /* ---- the soldier: feet on y = 0, centred; the hands and shoulder from the rig's pieces ---- */
    let gl; try { gl = await new GLTFLoader().loadAsync(DIR + "LOD0.glb"); } catch { log("no local/infantry models: the game's soldier and weapons are not in this repository"); return; }
    gl.scene.updateMatrixWorld(true);
    const b0 = new THREE.Box3().setFromObject(gl.scene), toFeet = new THREE.Matrix4().makeTranslation(-(b0.min.x + b0.max.x) / 2, -b0.min.y, -(b0.min.z + b0.max.z) / 2);
    const at = (name) => { const o = gl.scene.getObjectByName(name); return o ? o.getWorldPosition(new THREE.Vector3()).applyMatrix4(toFeet) : null; };
    const J = { handR: at("Hand_R"), handL: at("Hand_L"), armR: at("UpperArm_R"), chest: at("Chest"), head: at("Head") };
    log(`soldier ${(b0.max.y - b0.min.y).toFixed(2)} m tall; right hand ${J.handR.toArray().map((v) => v.toFixed(2))}, right shoulder ${J.armR.toArray().map((v) => v.toFixed(2))}`);
    const body = [];
    for (let l = 0; l < 3; l++) body.push(shift(await loadModel(`${DIR}LOD${l}.glb`), toFeet));
    log(`body: ${body.map((b) => Math.round(triCount(b))).join(" / ")} triangles`);

    /* ---- the weapons, placed in the soldier's frame: long axis along his facing (+z), the rifle and the gun at the right
       hand, a launcher over the right shoulder ---- */
    const fwd = Math.sign(J.handR.z || 1);   /* the hands are in front of the body */
    const weapons = {};
    for (const [k, K] of Object.entries(KITS)) {
        const levels = [];
        for (const f of K.files) { const w = await loadModel(`${DIR}${f}.glb`); if (!w) { log(`missing ${f}`); continue; } levels.push(w); }
        if (!levels.length) continue;
        const { box } = sphereOf(levels[0]), size = box.getSize(new THREE.Vector3());
        const m = new THREE.Matrix4();
        if (size.x > size.z) m.makeRotationY(fwd > 0 ? -Math.PI / 2 : Math.PI / 2);   /* long along x: turn it onto z */
        if (K.pitch) m.premultiply(new THREE.Matrix4().makeRotationX(-K.pitch * fwd));
        const c = box.getCenter(new THREE.Vector3()).applyMatrix4(m);
        let to;
        if (K.hold === "shoulder") to = J.armR.clone().add(new THREE.Vector3(0, 0.16, 0.08 * fwd)).sub(c);
        else if (K.hold === "hip") to = J.handR.clone().add(new THREE.Vector3(0, 0.02, 0)).sub(new THREE.Vector3(0, 0, 0).applyMatrix4(m));
        else to = J.handR.clone().sub(new THREE.Vector3(0, 0, 0).applyMatrix4(m));
        m.premultiply(new THREE.Matrix4().makeTranslation(to.x, to.y, to.z));
        for (const w of levels) shift(w, m);
        weapons[k] = levels;
        log(`${k}: ${levels.map((w) => Math.round(triCount(w))).join(" / ")} triangles`);
    }
    const kitKeys = Object.keys(weapons);
    const wAt = (k, l) => weapons[k][Math.min(l, weapons[k].length - 1)];

    /* ---- impostors: the whole kit (body LOD0 + weapon LOD0) at 128 and 64 px; the weapon alone at 64 px ---- */
    const kitTree = (k) => { const list = [...body[0], ...wAt(k, 0)], { sphere, box } = sphereOf(list); return { parts: asParts(list), sphere, h: box.max.y, minY: 0, tris: triCount(list) }; };
    const wTree = (k) => { const list = wAt(k, 0), { sphere, box } = sphereOf(list); return { parts: asParts(list), sphere, h: box.max.y - box.min.y, minY: box.min.y, tris: triCount(list) }; };
    const I = {};
    for (const k of kitKeys) { const t = kitTree(k); I[k] = { kit128: await bake(renderer, t, 8, 128, 2), kit64: await bake(renderer, t, 8, 64, 2), w64: await bake(renderer, wTree(k), 8, 64, 2), r: t.sphere.radius, c: t.sphere.center }; }

    /* ---- the crowd: 120 of each kit over a 500 m square, random turns; one instanced draw per level and part ---- */
    const PER = +(Q.get("per") || 120), crowd = {};
    let seed = 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const k of kitKeys) crowd[k] = Array.from({ length: PER }, () => ({ x: (rnd() - 0.5) * 500, z: (rnd() - 0.5) * 500, yaw: rnd() * Math.PI * 2 }));
    const N = PER, D = { body: body.map((b) => levelDraw(scene, b, N * kitKeys.length)) };
    for (const k of kitKeys) D[k] = { w: weapons[k].map((w) => levelDraw(scene, w, N)), wimp: impostorDraw(scene, I[k].w64, "three", N), kit128: impostorDraw(scene, I[k].kit128, "three", N), kit64: impostorDraw(scene, I[k].kit64, "snap", N), kit128s: impostorDraw(scene, I[k].kit128, "snap", N) };
    const state = { method: METHODS.includes(Q.get("method")) ? Q.get("method") : "game" }, stats = {};
    const frustum = new THREE.Frustum(), m4 = new THREE.Matrix4(), sph = new THREE.Sphere();
    function apply(cam) {
        cam.updateMatrixWorld(); frustum.setFromProjectionMatrix(m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
        const m = state.method, bodyL = [[], [], []], cast = (p) => p.d < SHADOW_M;
        let nw = 0, ni = 0;
        for (const k of kitKeys) {
            const wL = weapons[k].map(() => []), wi = [], k128 = [], k64 = [], k128s = [];
            for (const p of crowd[k]) {
                sph.center.set(p.x, 1, p.z); sph.radius = I[k].r; if (!frustum.intersectsSphere(sph)) continue;
                p.d = cam.position.distanceTo(sph.center);
                const lv = m === "lod0" ? 0 : p.d < LOD_M[0] ? 0 : p.d < LOD_M[1] ? 1 : 2;
                if ((m === "kit" || m === "kitsnap") && lv > 0) { (m === "kitsnap" ? (lv === 1 ? k128s : k64) : (lv === 1 ? k128 : k64)).push(p); continue; }
                bodyL[lv].push(p);
                if (m === "wimp" && p.d > WIMP_M) wi.push(p); else wL[Math.min(lv, wL.length - 1)].push(p);
            }
            const split = (l) => [l.filter(cast), l.filter((p) => !cast(p))];
            D[k].w.forEach((d, i) => { nw += d.set(...split(wL[i])); });
            nw += D[k].wimp.set(...split(wi)); ni += D[k].kit128.set(...split(k128)) + D[k].kit64.set(...split(k64)) + D[k].kit128s.set(...split(k128s));
        }
        stats.body = bodyL.map((l, i) => D.body[i].set(l.filter(cast), l.filter((p) => !cast(p))));
        stats.weapons = nw; stats.impostors = ni;
    }

    /* ---- camera ---- */
    const camera = new THREE.PerspectiveCamera(FOV, innerWidth / innerHeight, 0.2, 6000);
    const fly = flyCamera(camera, renderer.domElement, { speed: 6, minY: 0.3 });
    const POSES = { close: [[0, 1.7, 262], 0, -0.02], squad: [[0, 12, 290], 0, -0.25], rts: [[0, 140, 420], 0, -0.45], far: [[0, 30, 600], 0, -0.06] };
    const pose = (k) => { const [p, y, pt] = POSES[k]; fly.to(p, y, pt); };
    $("method").innerHTML = METHODS.map((k) => `<option value="${k}">method: ${k}</option>`).join(""); $("method").value = state.method;
    $("method").onchange = () => { state.method = $("method").value; $("method").blur(); };
    $("pose").innerHTML = Object.keys(POSES).map((k) => `<option value="${k}">pose: ${k}</option>`).join(""); $("pose").onchange = () => { pose($("pose").value); $("pose").blur(); };
    const p0 = POSES[Q.get("pose")] ? Q.get("pose") : "squad"; pose(p0); $("pose").value = p0;
    addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
    /* a squad lined up in front of the close pose, one of each kit, for looking at them up close */
    const line = kitKeys.map((k, i) => ({ k, p: { x: (i - (kitKeys.length - 1) / 2) * 1.6, z: 255, yaw: 0 } }));
    for (const { k, p } of line) crowd[k].push(p);

    let busy = false, last = performance.now(), nf = 0, gpu = 0;
    renderer.setAnimationLoop(async () => {
        if (busy) return;
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        fly.step(dt); apply(camera); renderer.render(scene, camera);
        if (++nf % 30 === 0) gpu = (await renderer.resolveTimestampsAsync("render")) / 30;
        const info = renderer.info.render;
        $("hud").textContent = `${kitKeys.length * PER} soldiers (${kitKeys.join(", ")})   method ${state.method}\n` +
            `body LOD0 ${stats.body[0]}  LOD1 ${stats.body[1]}  LOD2 ${stats.body[2]}   weapon meshes / cards ${stats.weapons}   kit impostors ${stats.impostors}\n` +
            `draws ${info.drawCalls ?? info.calls}   triangles ${(info.triangles / 1e6).toFixed(2)} M   GPU ${gpu.toFixed(2)} ms\n` +
            `camera ${camera.position.toArray().map((x) => x.toFixed(1)).join(", ")}   ${fly.help()}`;
    });

    /* ---- the look sweep: one soldier of each kit at the origin, 8 sides, eye 2 m and 35 degrees above, 1080p density ---- */
    const DISTS = [5, 10, 15, 25, 40, 60, 80, 120, 180, 260, 350, 500];
    const CANDS = { lod1: "LOD1 body + weapon", lod2: "LOD2 body + weapon", wimp: "LOD0 body + weapon impostor 64 px", lod1wimp: "LOD1 body + weapon impostor 64 px",
        kit128: "kit impostor 128 px, 3 views", kit128s: "kit impostor 128 px, nearest view", kit64s: "kit impostor 64 px, nearest view" };
    const S = 512, rt = new THREE.RenderTarget(S, S, { depthBuffer: true, samples: 4 });
    const scam = new THREE.PerspectiveCamera(2 * Math.atan(S / H * Math.tan(FOV / 2 * Math.PI / 180)) * 180 / Math.PI, 1, 0.1, 6000);
    const lab = new THREE.Scene(); lab.background = scene.background; lab.add(new THREE.HemisphereLight(0xbcd4ff, 0x4a5a3a, 1.1));
    const lsun = new THREE.DirectionalLight(0xffffff, 2.6); lsun.position.copy(SUN).multiplyScalar(50); lab.add(lsun, lsun.target);
    lsun.castShadow = true; lsun.shadow.mapSize.set(1024, 1024); Object.assign(lsun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 1, far: 120 }); lsun.shadow.camera.updateProjectionMatrix(); lsun.shadow.bias = -0.0004;
    const lg = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), ground.material); lg.rotation.x = -Math.PI / 2; lg.receiveShadow = true; lab.add(lg);
    const group = (list) => { const g = new THREE.Group(); for (const { g: geo, mat } of list) { const m = new THREE.Mesh(geo, mat); m.castShadow = m.receiveShadow = true; g.add(m); } g.visible = false; lab.add(g); return g; };
    const card = (Ix, mode) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), impostorMaterial(Ix, mode, false)); m.castShadow = true; m.frustumCulled = false; const g = new THREE.Group(); g.add(m); g.visible = false; lab.add(g); return g; };
    const one = {};
    for (const k of kitKeys) one[k] = { lod0: [group(body[0]), group(wAt(k, 0))], lod1: [group(body[1]), group(wAt(k, 1))], lod2: [group(body[2]), group(wAt(k, 2))],
        wimp: [group(body[0]), card(I[k].w64, "three")], lod1wimp: [group(body[1]), card(I[k].w64, "three")],
        kit128: [card(I[k].kit128, "three")], kit128s: [card(I[k].kit128, "snap")], kit64s: [card(I[k].kit64, "snap")] };
    const show = (k, c) => { for (const kk of kitKeys) for (const [cc, gs] of Object.entries(one[kk])) for (const g of gs) g.visible = kk === k && cc === c; };
    const grab = async () => { renderer.setRenderTarget(rt); renderer.render(lab, scam); const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, S, S); renderer.setRenderTarget(null); return px; };
    async function sweep() {
        busy = true; const out = { when: new Date().toISOString(), dists: DISTS, cands: CANDS, kits: {} };
        try {
            for (const k of kitKeys) { const rows = out.kits[k] = [];
                for (const d of DISTS) { const row = { d, px: 0 }; for (const c of Object.keys(CANDS)) row[c] = { look: 0, dE: 0 }; let n = 0;
                    for (const el of [0, 35]) for (let s = 0; s < 8; s++) { const a = s * Math.PI / 4 + 0.3, e = el * Math.PI / 180;
                        scam.position.set(Math.sin(a) * Math.cos(e) * d, el ? 1 + Math.sin(e) * d : 2, Math.cos(a) * Math.cos(e) * d); scam.lookAt(0, 1, 0); scam.updateMatrixWorld();
                        show(k, "none"); const bg = await grab(); show(k, "lod0"); const ref = await grab(), mr = treeMask(ref, bg, S * S), box = boxOf(mr, S); if (!box) continue;
                        row.px += box.h; n++;
                        for (const c of Object.keys(CANDS)) { show(k, c); const px = await grab(), mc = treeMask(px, bg, S * S); row[c].look += 100 * lookSsim(ref, px, box, S); row[c].dE += meanDE(ref, px, mr, mc, S * S); } }
                    row.px /= Math.max(1, n); for (const c of Object.keys(CANDS)) { row[c].look = +(row[c].look / Math.max(1, n)).toFixed(1); row[c].dE = +(row[c].dE / Math.max(1, n)).toFixed(2); }
                    rows.push(row); log(`${k} ${String(d).padStart(3)} m (${row.px.toFixed(0)} px): ` + Object.keys(CANDS).map((c) => `${c} ${row[c].look}`).join("  ")); } }
            show("none", "none");
            await fetch("/save?name=infantry-similarity.json", { method: "POST", body: JSON.stringify(out, null, 1) }); log("saved results/infantry-similarity.json");
        } finally { busy = false; }
        return (window.__sweep = out);
    }

    /* ---- cost: the crowd by each method, methods taking turns, 1920 x 1080 4x MSAA, 60 frames' warm-up ---- */
    const W = 1920, frt = new THREE.RenderTarget(W, H, { depthBuffer: true, samples: 4 }), mcam = new THREE.PerspectiveCamera(FOV, W / H, 0.2, 6000);
    const ms = async () => { renderer.setRenderTarget(frt); for (let k = 0; k < 60; k++) renderer.render(scene, mcam); await renderer.resolveTimestampsAsync("render");
        for (let k = 0; k < 10; k++) renderer.render(scene, mcam); const v = await renderer.resolveTimestampsAsync("render"); renderer.setRenderTarget(null); return v / 10; };
    async function measure(rounds = 5) {
        busy = true; const keep = state.method, cost = {};
        try { for (let r = 0; r < rounds; r++) for (const [pk, [p, y, pt]] of Object.entries(POSES)) { mcam.position.set(...p); mcam.rotation.set(pt, y, 0, "YXZ"); mcam.updateMatrixWorld();
                for (const m of METHODS) { state.method = m; apply(mcam); (cost[pk + "|" + m] ||= []).push(await ms()); } }
            const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1], out = { when: new Date().toISOString(), soldiers: kitKeys.length * PER, cost: Object.fromEntries(Object.entries(cost).map(([k, a]) => [k, +med(a).toFixed(3)])) };
            for (const pk of Object.keys(POSES)) log(`${pk}: ` + METHODS.map((m) => `${m} ${out.cost[pk + "|" + m]}`).join("  ") + " ms");
            await fetch("/save?name=infantry-cost.json", { method: "POST", body: JSON.stringify(out, null, 1) }); log("saved results/infantry-cost.json");
            return (window.__cost = out);
        } finally { state.method = keep; busy = false; }
    }
    $("sweep").onclick = () => sweep(); $("measure").onclick = () => measure();
    window.__inf = { sweep, measure, state, camera, pose, fly, renderer, scene, crowd, kitKeys, J, weapons, I };
    log("ready");
}
main().catch((e) => log("ERROR " + (e && e.stack || e)));
