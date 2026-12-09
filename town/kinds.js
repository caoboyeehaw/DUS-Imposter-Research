/* Instanced kinds for the town (8 Dec 2026): world props and vehicles, each drawn as the game draws it - a near model, a
   far model, nothing past its reach - or with an octahedral impostor (the tree work's baker, turned per instance) in place
   of the far model. Every level has a casting and a non-casting instanced mesh, so the game's shadow rule (props cast
   only while under 0.18 m a pixel, WebGpuProps.ts) can be followed per instance.

   The models are the game's own and are not in this repository (local/, see README "Props and the JLTV"): the props are
   Tripo output under the user's plan, the JLTV's source is not recorded. Without them the town runs without props. */
import * as THREE from "three";
import { attribute } from "three/tsl";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { bake, impostorMaterial } from "../app.js";

/* the game's compressed material file: "ABTX", version, header length, JSON {maps: {col: {fmt, levels: [[w, h, offset,
   bytes]]}}}, then the blocks; col is BC1 (sRGB) */
export async function loadBtx(url) {
    const r = await fetch(url); if (!r.ok) return null;
    const buf = await r.arrayBuffer(), dv = new DataView(buf), n = dv.getUint32(8, true);
    const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, n))), base = 12 + n, m = h.maps.col;
    if (!m || m.fmt !== "bc1") return null;
    const mips = m.levels.map(([w, hh, o, len]) => ({ data: new Uint8Array(buf, base + o, len), width: w, height: hh }));
    const t = new THREE.CompressedTexture(mips, m.levels[0][0], m.levels[0][1], THREE.RGBA_S3TC_DXT1_Format);
    t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.flipY = false; t.needsUpdate = true;
    return t;
}
/* a GLB as one geometry per material (position, normal, uv), in its own metres; [{g, mat}] */
export async function loadModel(url, map = null) {
    let gl; try { gl = await new GLTFLoader().loadAsync(url); } catch { return null; }
    gl.scene.updateMatrixWorld(true); const byMat = new Map();
    gl.scene.traverse((o) => { if (!o.isMesh) return; for (const [k, mat] of (Array.isArray(o.material) ? o.material : [o.material]).entries()) {
        const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld); for (const a of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(a)) g.deleteAttribute(a);
        if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
        if (g.index) { /* keep */ } (byMat.get(mat) || byMat.set(mat, []).get(mat)).push(g); void k; } });
    const out = [];
    for (const [mat, gs] of byMat) {
        const indexed = gs.every((g) => g.index), g = mergeGeometries(indexed ? gs : gs.map((x) => (x.index ? x.toNonIndexed() : x)));
        const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
        if (map) m.map = map; else if (mat.map) { m.map = mat.map; } else m.color.copy(mat.color);
        if (!map && mat.color && mat.map) m.color.copy(mat.color);
        out.push({ g, mat: m });
    }
    return out;
}
const tris = (parts) => parts.reduce((s, p) => s + (p.g.index ? p.g.index.count : p.g.attributes.position.count) / 3, 0);

/* a level: per part one casting and one non-casting InstancedMesh */
export function levelDraw(scene, parts, cap) {
    const dummy = new THREE.Object3D(), mk = (cast) => parts.map((p) => { const m = new THREE.InstancedMesh(p.g, p.mat, cap); m.count = 0; m.frustumCulled = false; m.castShadow = cast; m.receiveShadow = true; m.visible = false; scene.add(m); return m; });
    const sets = [mk(true), mk(false)];
    const fill = (ms, list) => { for (const m of ms) { list.forEach((p, i) => { dummy.position.set(p.x, 0, p.z); dummy.rotation.set(0, p.yaw, 0); dummy.scale.setScalar(1); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); });
        m.count = list.length; m.instanceMatrix.needsUpdate = true; m.visible = list.length > 0; } };
    return { meshes: sets.flat(), set(cast, noCast) { fill(sets[0], cast); fill(sets[1], noCast); return cast.length + noCast.length; } };
}
/* an impostor level: instanced cards (offset xyz + scale, turn), casting and non-casting */
export function impostorDraw(scene, I, mode, cap) {
    const mk = (cast) => {
        const q = new THREE.PlaneGeometry(2, 2), g = new THREE.InstancedBufferGeometry(); g.index = q.index;
        g.setAttribute("position", q.attributes.position); g.setAttribute("uv", q.attributes.uv);
        const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4), y = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1);
        g.setAttribute("iPos", a); g.setAttribute("iYaw", y); g.instanceCount = 0;
        const mesh = new THREE.Mesh(g, impostorMaterial(I, mode, false, "quad", attribute("iPos", "vec4"), attribute("iYaw", "float")));
        mesh.frustumCulled = false; mesh.castShadow = cast; mesh.receiveShadow = true; mesh.visible = false; scene.add(mesh);
        return { mesh, set(list) { list.forEach((p, n) => { a.array.set([p.x, 0, p.z, 1], n * 4); y.array[n] = p.yaw; }); a.needsUpdate = true; y.needsUpdate = true; g.instanceCount = list.length; mesh.visible = list.length > 0; } };
    };
    const c = mk(true), n = mk(false);
    return { meshes: [c.mesh, n.mesh], set(cast, noCast) { c.set(cast); n.set(noCast); return cast.length + noCast.length; } };
}

/* a kind: its levels (near, far model or null) and its impostors, baked from the near model. spec: {key, near, far, map,
   big} - big kinds stay drawn to 0.6 m a pixel, the rest to 0.35 (TileVisibility.ts WLOD.bld) */
export async function makeKind(renderer, scene, spec, cap, log) {
    const map = spec.map ? await loadBtx(spec.map) : null, near = await loadModel(spec.near, map);
    if (!near) return null;
    const far = spec.far ? await loadModel(spec.far, map) : null, mid = spec.mid ? await loadModel(spec.mid, map) : null;
    const g0 = near[0].g; g0.computeBoundingSphere(); const box = new THREE.Box3(); for (const p of near) { p.g.computeBoundingBox(); box.union(p.g.boundingBox); }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    /* the view size: 256 px for anything over 12 m across (a pylon, a bus), 128 below; one texel covers 2R / px metres and
       the town draws the impostor only where that is no bigger than a pixel (texM) */
    const px = spec.px || (sphere.radius > 6 ? 256 : 128);
    const I = await bake(renderer, { parts: near.map((p) => ({ g: p.g, map: p.mat.map, cut: 0.5, colour: p.mat.color })), sphere }, 8, px, 2);
    log?.(`${spec.key}: ${Math.round(tris(near))} / ${mid ? Math.round(tris(mid)) + " / " : ""}${far ? Math.round(tris(far)) : "-"} triangles, ${box.max.y.toFixed(1)} m tall`);
    return { spec, box, sphere, h: box.max.y, px, texM: 2 * sphere.radius / px, I, models: { near, far }, tris: [tris(near), mid ? tris(mid) : 0, far ? tris(far) : 0],
        near: levelDraw(scene, near, cap), mid: mid ? levelDraw(scene, mid, cap) : null, far: far ? levelDraw(scene, far, cap) : null,
        three: impostorDraw(scene, I, "three", cap), snap: impostorDraw(scene, I, "snap", cap),
        /* the near model's triangles in world space for every placed instance (the shadow bake) */
        world(list) { const out = []; const m4 = new THREE.Matrix4(); for (const p of list) for (const part of near) { const g = part.g.index ? part.g.toNonIndexed() : part.g.clone();
            m4.makeRotationY(p.yaw).setPosition(p.x, 0, p.z); g.applyMatrix4(m4); out.push(g.attributes.position.array); } return out; } };
}
