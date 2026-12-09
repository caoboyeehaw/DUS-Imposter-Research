/* The tree every page draws.

   Default: a procedural broadleaf made here (seeded, no outside assets), in two levels of detail.
     LOD0  bark tubes with 12 sides and 3 rings a metre, 1,300 leaf-cluster cards
     LOD1  the same leaves, bark with 5 sides and 1 ring a metre (the shape of a Florasynth LOD1: same crown, cheaper wood)
   ?tree=<url of a .glb>  draws your own tree instead (every mesh a part; alpha-tested or double-sided materials are
   leaves); ?tree1=<url> its LOD1. The research behind the numbers in README.md used a Florasynth export from the game,
   which is not redistributed here (its licence covers the game, not a public repository).

   The returned object is what the baker and the materials read:
     { parts: [{ g, map, cut, colour, crown, vcol }], sphere, h, minY, tris, geoBytes, texBytes } */
import * as THREE from "three";

const Q = new URLSearchParams(location.search);

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function canvasTexture(w, h, draw) {
    const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t;
}
let TEX = null;
function textures() {
    if (TEX) return TEX;
    const R = rng(11);
    const bark = canvasTexture(256, 512, (x, w, h) => { x.fillStyle = "#4a3b2c"; x.fillRect(0, 0, w, h);
        for (let i = 0; i < 900; i++) { const l = 30 + R() * 40; x.fillStyle = `hsl(28, ${20 + R() * 20}%, ${l * 0.5}%)`; x.fillRect(R() * w, R() * h, 2 + R() * 5, 20 + R() * 90); } });
    const leaf = canvasTexture(256, 256, (x, w, h) => { x.clearRect(0, 0, w, h);
        for (let i = 0; i < 26; i++) { const cx = 30 + R() * 196, cy = 30 + R() * 196, a = R() * Math.PI, s = 14 + R() * 16;
            x.save(); x.translate(cx, cy); x.rotate(a); x.fillStyle = `hsl(${88 + R() * 30}, ${38 + R() * 25}%, ${20 + R() * 16}%)`;
            x.beginPath(); x.ellipse(0, 0, s, s * 0.45, 0, 0, Math.PI * 2); x.fill(); x.restore(); } });
    leaf.wrapS = leaf.wrapT = THREE.ClampToEdgeWrapping;
    return (TEX = { bark, leaf });
}

/* one tree's skeleton: branches as polylines with radii, and leaf-card spots at the twigs */
function skeleton(seed) {
    const R = rng(seed), branches = [], spots = [];
    const grow = (p, dir, len, r0, depth) => {
        const pts = [], rad = [], n = Math.max(2, Math.ceil(len)), d = dir.clone();
        let q = p.clone();
        for (let i = 0; i <= n; i++) { pts.push(q.clone()); rad.push(r0 * (1 - 0.7 * i / n));
            d.add(new THREE.Vector3((R() - 0.5) * 0.25, 0.06 * (3 - depth), (R() - 0.5) * 0.25)).normalize(); q = q.clone().addScaledVector(d, len / n); }
        branches.push({ pts, rad });
        if (depth >= 3) { for (let k = 0; k < 4; k++) spots.push(pts[pts.length - 1].clone().add(new THREE.Vector3((R() - 0.5) * 2.2, (R() - 0.3) * 1.6, (R() - 0.5) * 2.2))); return; }
        const kids = depth === 0 ? 7 : depth === 1 ? 4 : 4;
        for (let k = 0; k < kids; k++) {
            const t = depth === 0 ? 0.45 + 0.5 * k / kids : 0.35 + 0.6 * R(), i = Math.min(pts.length - 1, Math.floor(t * (pts.length - 1)));
            const az = k * 2.399 + R() * 0.6, up = depth === 0 ? 0.55 + R() * 0.3 : 0.2 + R() * 0.5;
            const nd = new THREE.Vector3(Math.cos(az), up, Math.sin(az)).normalize();
            grow(pts[i], nd, len * (depth === 0 ? 0.42 : 0.5) * (0.8 + R() * 0.4), rad[i] * 0.55, depth + 1);
        }
    };
    grow(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0), 17, 0.38, 0);
    return { branches, spots };
}

function barkGeometry(branches, sides, ringsPerM) {
    const pos = [], nor = [], uv = [], idx = [];
    for (const { pts, rad } of branches) {
        /* resample along the polyline */
        const L = []; let acc = 0; for (let i = 0; i < pts.length; i++) { if (i) acc += pts[i].distanceTo(pts[i - 1]); L.push(acc); }
        const rings = Math.max(2, Math.ceil(acc * ringsPerM) + 1), base = pos.length / 3;
        for (let j = 0; j < rings; j++) {
            const s = acc * j / (rings - 1); let i = 1; while (i < L.length - 1 && L[i] < s) i++;
            const f = (s - L[i - 1]) / Math.max(L[i] - L[i - 1], 1e-6), c = pts[i - 1].clone().lerp(pts[i], f), r = rad[i - 1] + (rad[i] - rad[i - 1]) * f;
            const t = pts[i].clone().sub(pts[i - 1]).normalize(), a = Math.abs(t.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
            const b1 = new THREE.Vector3().crossVectors(t, a).normalize(), b2 = new THREE.Vector3().crossVectors(t, b1);
            for (let k = 0; k <= sides; k++) { const ang = k / sides * Math.PI * 2, n = b1.clone().multiplyScalar(Math.cos(ang)).addScaledVector(b2, Math.sin(ang));
                pos.push(c.x + n.x * r, c.y + n.y * r, c.z + n.z * r); nor.push(n.x, n.y, n.z); uv.push(k / sides, s / 2); }
        }
        for (let j = 0; j < rings - 1; j++) for (let k = 0; k < sides; k++) { const a = base + j * (sides + 1) + k, b = a + sides + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}
/* k scales the cards' scatter and size (1: the tree's; the shrub's are smaller) */
function leafGeometry(spots, seed, perSpot, k = 1) {
    const R = rng(seed + 1), pos = [], nor = [], uv = [], idx = [];
    for (const s of spots) for (let j = 0; j < perSpot; j++) {
        const c = s.clone().add(new THREE.Vector3((R() - 0.5) * 1.6 * k, (R() - 0.5) * 1.2 * k, (R() - 0.5) * 1.6 * k)), n = new THREE.Vector3(R() - 0.5, R() - 0.2, R() - 0.5).normalize();
        const a = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), u = new THREE.Vector3().crossVectors(n, a).normalize(), v = new THREE.Vector3().crossVectors(n, u), h = (0.75 + R() * 0.35) * k, b = pos.length / 3;
        for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const p = c.clone().addScaledVector(u, x * h).addScaledVector(v, y * h); pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z); uv.push((x + 1) / 2, (y + 1) / 2); }
        idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
}

function assemble(parts, texBytes) {
    const box = new THREE.Box3(); for (const p of parts) { p.g.computeBoundingBox(); box.union(p.g.boundingBox); }
    const centre = box.getCenter(new THREE.Vector3()); let r = 0, geoBytes = 0;
    for (const p of parts) { const a = p.g.attributes.position; for (let i = 0; i < a.count; i++) r = Math.max(r, Math.hypot(a.getX(i) - centre.x, a.getY(i) - centre.y, a.getZ(i) - centre.z));
        for (const at of Object.values(p.g.attributes)) geoBytes += at.array.byteLength; if (p.g.index) geoBytes += p.g.index.array.byteLength; }
    const tris = parts.reduce((s, p) => s + p.g.index.count / 3, 0);
    return { parts, sphere: new THREE.Sphere(centre, r * 1.01), h: box.max.y - box.min.y, minY: box.min.y, tris, geoBytes, texBytes };
}

/** the procedural tree at level 0 or 1; flat: no pictures (flat leaf green and bark brown) */
export { textures, rng };
export function proceduralTree(level = 0, { seed = 7, flat = false } = {}) {
    const { branches, spots } = skeleton(seed), T = textures();
    const bark = barkGeometry(branches, level ? 5 : 12, level ? 1 : 3), leaves = leafGeometry(spots, seed, 3);
    const lg = leaves; lg.computeBoundingBox(); const b = lg.boundingBox, crown = { c: b.getCenter(new THREE.Vector3()), h: b.getSize(new THREE.Vector3()).multiplyScalar(0.5) };
    const white = new THREE.Color(1, 1, 1);
    const parts = [
        { g: bark, map: flat ? null : T.bark, cut: 0, colour: flat ? new THREE.Color().setRGB(0.13, 0.106, 0.064) : white, crown: null, vcol: false },
        { g: leaves, map: flat ? null : T.leaf, cut: flat ? 0 : 0.42, colour: flat ? new THREE.Color().setRGB(0.10, 0.17, 0.045) : white, crown, vcol: false },
    ];
    return assemble(parts, flat ? 0 : (256 * 512 + 256 * 256) * 4 * 4 / 3);
}

/** (foliage/, 8 Dec) a shrub about 1.6 m tall in the game's three levels: 0 full, 1 mid, 2 far. Every level keeps the same
    outline; lower levels take every 2nd / 5th leaf spot with larger cards, as the game's procedural shrub LODs thin */
export function proceduralShrub(level = 0, { seed = 21 } = {}) {
    const R = rng(seed), branches = [], spots = [];
    for (let k = 0; k < 7; k++) {
        const az = k * 2.399 + R() * 0.5, out = 0.35 + R() * 0.35, top = 1.0 + R() * 0.5, pts = [], rad = [];
        for (let i = 0; i <= 4; i++) { const t = i / 4; pts.push(new THREE.Vector3(Math.cos(az) * out * t, top * t, Math.sin(az) * out * t)); rad.push(0.025 * (1 - 0.7 * t)); }
        branches.push({ pts, rad });
    }
    for (let k = 0; k < 70; k++) { const az = R() * Math.PI * 2, el = Math.acos(R() * 0.95), r = 0.55 + R() * 0.3;
        spots.push(new THREE.Vector3(Math.cos(az) * Math.sin(el) * r * 1.1, 0.75 + Math.cos(el) * r * 0.9, Math.sin(az) * Math.sin(el) * r * 1.1)); }
    const T = textures(), step = [1, 2, 5][level], size = [0.24, 0.32, 0.5][level];
    const leaves = leafGeometry(spots.filter((_, i) => i % step === 0), seed, level === 2 ? 2 : 3, size);
    leaves.computeBoundingBox(); const b = leaves.boundingBox, crown = { c: b.getCenter(new THREE.Vector3()), h: b.getSize(new THREE.Vector3()).multiplyScalar(0.5) };
    const white = new THREE.Color(1, 1, 1), parts = [];
    if (level < 2) parts.push({ g: barkGeometry(branches, level ? 3 : 6, level ? 1 : 4), map: T.bark, cut: 0, colour: white, crown: null, vcol: false });
    parts.push({ g: leaves, map: T.leaf, cut: 0.42, colour: white, crown, vcol: false });
    return assemble(parts, 0);
}

/** the pages' tree: ?tree= / ?tree1= (a GLB of your own, read by gltfTree) or the procedural one */
export async function loadTree(level, gltfTree) {
    const url = Q.get(level ? "tree1" : "tree");
    return url ? gltfTree(url, null) : proceduralTree(level);
}
