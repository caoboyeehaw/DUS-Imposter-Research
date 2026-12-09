/* The ground cover's draws (8 Dec 2026), shared by foliage/ and the town: the game's grass cards (one instanced draw of
   every patch's crossed cards, src/world/foliage/grass), the shrubs' instanced mesh levels and instanced impostor
   cards. See foliage.js for the methods measured with them. */
import * as THREE from "three";
import { texture, vec3, float, attribute, instanceIndex, instancedArray, hash, positionGeometry, cameraPosition,
    normalize, smoothstep, sqrt, max, floor, select, cos, sin, mix, uv, varying, dot, positionWorld, transformNormalToView, vec4, output } from "three/tsl";
import { impostorMaterial, partColour } from "../app.js";
import { rng } from "../tree-source.js";

/* K cards a patch of P m, at most CAP patches; GC the grass colour (linear) */
export const K = 440, P = 8, CAP = 3200, GC = new THREE.Color().setRGB(0.10, 0.14, 0.035);

/* ---- the grass ----------------------------------------------------------------------------------------------- */
export function tuftTexture() {
    /* the game's tuft before its atlas loads: 46 tapering blades, white on alpha */
    const S = 128, c = document.createElement("canvas"); c.width = c.height = S; const x = c.getContext("2d"), R = rng(77);
    for (let k = 0; k < 46; k++) { const bx = S * (0.08 + R() * 0.84), h = S * (0.45 + R() * 0.55), lean = (R() - 0.5) * S * 0.3, w = 2 + R() * 3.5, g = 180 + R() * 75;
        x.fillStyle = `rgb(${g * 0.92 | 0},${g | 0},${g * 0.8 | 0})`; x.beginPath(); x.moveTo(bx - w, S); x.quadraticCurveTo(bx + lean * 0.3, S - h * 0.6, bx + lean, S - h); x.lineTo(bx + w, S); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t;
}
/* two crossed cards one unit wide and tall, rooted at y = 0 (the game's _foliGrassGeo); n cards scattered when n > 1 */
export function crossedCards(list) {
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
/* bake (9 Dec, the town's ground truth): unlit, coverage written as alpha 1, every card sheared along the bake's view
   (z - y * bake.cot) so a top-down camera sees the field as from bake.cot's elevation */
function grassMaterial(tuft, patches, table, bake = null) {
    const m = bake ? new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 }) : new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5, roughness: 0.95, metalness: 0 });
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
    const wy = ly.mul(keep), wz = p4.y.add(r(1).mul(P)).add(c.mul(lz).sub(s.mul(lx)).mul(keep));
    m.positionNode = vec3(p4.x.add(r(0).mul(P)).add(c.mul(lx).add(s.mul(lz)).mul(keep)), wy, bake ? wz.sub(wy.mul(bake.cot)) : wz);
    const tint = varying(vec3(GC.r, GC.g, GC.b).mul(r(4).mul(0.3).add(0.85))), t = texture(tuft, uv());
    m.colorNode = t.rgb.mul(tint).mul(mix(float(0.55), float(1), smoothstep(0, 0.45, uv().y)));
    m.opacityNode = t.a;
    if (bake) { m.toneMapped = false; m.outputNode = vec4(output.rgb, 1); } else m.normalNode = transformNormalToView(vec3(0, 1, 0));
    return m;
}
/* one instanced draw of every selected patch's cards; kept: only the kept cards' 8-card blocks */
export function grassDraw(tuft, kept, cap = CAP, bake = null) {
    const card = crossedCards([{}]), patches = instancedArray(cap, "vec4").toReadOnly(), table = kept ? instancedArray(cap * 56, "float").toReadOnly() : null;
    const g = new THREE.InstancedBufferGeometry(); g.index = card.index; for (const k of ["position", "uv", "normal"]) g.setAttribute(k, card.attributes[k]); g.instanceCount = 0;
    const mesh = new THREE.Mesh(g, grassMaterial(tuft, patches, table, bake)); mesh.frustumCulled = false; mesh.receiveShadow = !bake;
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
export function impostorDraw(I, mode, cap, shadow, ao = false) {
    const q = new THREE.PlaneGeometry(2, 2), g = new THREE.InstancedBufferGeometry(); g.index = q.index;
    g.setAttribute("position", q.attributes.position); g.setAttribute("uv", q.attributes.uv);
    const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute("iPos", a); g.instanceCount = 0;
    const mesh = new THREE.Mesh(g, impostorMaterial(I, mode, ao, "quad", attribute("iPos", "vec4"))); mesh.frustumCulled = false; mesh.castShadow = shadow; mesh.receiveShadow = true;
    const set = (list) => { list.forEach((p, n) => a.array.set(p, n * 4)); a.needsUpdate = true; return (g.instanceCount = list.length); };
    return { mesh, set };
}

/* ---- the shrubs ---------------------------------------------------------------------------------------------- */
export function shrubMaterial(p) {
    const iP = attribute("iPos", "vec4"), c = partColour(p);
    const m = new THREE.MeshStandardNodeMaterial({ alphaTest: p.cut, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 });
    m.positionNode = iP.xyz.add(positionGeometry.mul(iP.w));
    const n0 = normalize(attribute("normal", "vec3")), nF = select(dot(n0, cameraPosition.sub(positionWorld)).lessThan(0), n0.negate(), n0);
    let nW = nF;
    if (p.crown) { const { c: cc, h } = p.crown, out = positionGeometry.sub(vec3(cc.x, cc.y, cc.z)).div(vec3(h.x * h.x, h.y * h.y, h.z * h.z)); nW = normalize(mix(nF, normalize(out), 0.7)); }
    if (p.cut > 0) m.maskShadowNode = c.a.greaterThan(p.cut);
    m.colorNode = c.rgb; m.opacityNode = c.a; m.normalNode = transformNormalToView(nW).normalize(); return m;
}
export function shrubMeshDraw(model, cap) {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage);
    const meshes = model.parts.map((p) => { const g = new THREE.InstancedBufferGeometry(); g.index = p.g.index; for (const k of ["position", "uv", "normal"]) g.setAttribute(k, p.g.attributes[k]);
        g.setAttribute("iPos", a); g.instanceCount = 0; const m = new THREE.Mesh(g, shrubMaterial(p)); m.frustumCulled = false; m.castShadow = m.receiveShadow = true; return m; });
    const set = (list) => { list.forEach((p, n) => a.array.set(p, n * 4)); a.needsUpdate = true; for (const m of meshes) m.geometry.instanceCount = list.length; return list.length; };
    const mesh = new THREE.Group(); mesh.add(...meshes); return { mesh, set, tris: model.tris };
}

