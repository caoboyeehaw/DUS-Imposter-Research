/* The free camera every world page shares (8 Dec 2026).
     drag (any button)   look around
     W / S               fly along the view, so looking down and pressing W lowers the camera
     A / D               slide sideways
     Space or E / Q or C up / down
     Shift x5, Alt x0.2  faster / slower
     wheel               the base speed (shown in the page's line); G toggles level walk (W / S keep the height)
   Poses stay: a page sets one with `to([x, y, z], yaw, pitch)`. Look is yaw about up, then pitch (three's YXZ). */
import * as THREE from "three";

export function flyCamera(camera, dom, { speed = 25, minY = 0.5 } = {}) {
    const keys = new Set(), f = new THREE.Vector3(), r = new THREE.Vector3();
    const S = { yaw: 0, pitch: 0, speed, level: false };
    const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
    addEventListener("keydown", (e) => { if (typing(e)) return; keys.add(e.code); if (e.code === "KeyG") S.level = !S.level;
        if (["Space", "KeyW", "KeyA", "KeyS", "KeyD", "AltLeft", "AltRight"].includes(e.code)) e.preventDefault(); });
    addEventListener("keyup", (e) => keys.delete(e.code)); addEventListener("blur", () => keys.clear());
    let drag = null;
    dom.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; dom.setPointerCapture?.(e.pointerId); });
    dom.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("pointerup", () => { drag = null; });
    addEventListener("pointermove", (e) => { if (!drag) return;
        S.yaw -= (e.clientX - drag[0]) * 0.004; S.pitch = Math.max(-1.55, Math.min(1.55, S.pitch - (e.clientY - drag[1]) * 0.004)); drag = [e.clientX, e.clientY]; });
    dom.addEventListener("wheel", (e) => { e.preventDefault(); S.speed = Math.max(1, Math.min(2000, S.speed * (e.deltaY < 0 ? 1.25 : 0.8))); }, { passive: false });
    const aim = () => { camera.rotation.set(S.pitch, S.yaw, 0, "YXZ"); camera.updateMatrixWorld(); };
    return {
        state: S,
        to(p, yaw, pitch) { camera.position.set(...p); S.yaw = yaw; S.pitch = pitch; aim(); },
        /* move by the keys held for dt seconds; true when the camera moved */
        step(dt) {
            const v = S.speed * (keys.has("ShiftLeft") || keys.has("ShiftRight") ? 5 : 1) * (keys.has("AltLeft") || keys.has("AltRight") ? 0.2 : 1) * dt;
            camera.getWorldDirection(f); if (S.level) { f.y = 0; f.normalize(); }
            r.set(Math.cos(S.yaw), 0, -Math.sin(S.yaw));
            const p = camera.position, y0 = p.clone();
            if (keys.has("KeyW")) p.addScaledVector(f, v); if (keys.has("KeyS")) p.addScaledVector(f, -v);
            if (keys.has("KeyD")) p.addScaledVector(r, v); if (keys.has("KeyA")) p.addScaledVector(r, -v);
            if (keys.has("Space") || keys.has("KeyE")) p.y += v; if (keys.has("KeyQ") || keys.has("KeyC")) p.y -= v;
            p.y = Math.max(minY, p.y); aim();
            return !p.equals(y0);
        },
        help: () => `drag look, WASD fly along the view, Space/E up, Q/C down, Shift fast, Alt slow, wheel speed ${Math.round(S.speed)} m/s, G ${S.level ? "level walk" : "free fly"}`,
    };
}
