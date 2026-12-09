/* The free camera every world page shares (8 Dec 2026).
     drag (any button)   look around
     W / S               fly along the view, so looking down and pressing W lowers the camera
     A / D               slide sideways
     Space or E / Q or C up / down
     Shift x5, Alt x0.2  faster / slower
     wheel               the base speed (shown in the page's line); G toggles level walk (W / S keep the height)
     1 - 6               speed presets 2 / 10 / 40 / 150 / 500 / 1500 m/s; the box at the bottom right sets the same
                         (presets, and a slider from 1 to 3000 m/s on a log scale)
   Poses stay: a page sets one with `to([x, y, z], yaw, pitch)`. Look is yaw about up, then pitch (three's YXZ). */
import * as THREE from "three";
import "./fps.js";

export function flyCamera(camera, dom, { speed = 25, minY = 0.5 } = {}) {
    const keys = new Set(), f = new THREE.Vector3(), r = new THREE.Vector3();
    const S = { yaw: 0, pitch: 0, speed, level: false };
    const typing = (e) => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== "range";
    /* the speed box: preset buttons and a log-scale slider, kept in step with the wheel and the number keys */
    const PRESETS = [2, 10, 40, 150, 500, 1500], box = document.createElement("div");
    box.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:5;background:#15171cdd;color:#ddd;font:12px system-ui;padding:6px 8px;border-radius:6px;display:flex;gap:5px;align-items:center";
    box.innerHTML = `<span>speed</span>` + PRESETS.map((v, i) => `<button data-v="${v}" title="key ${i + 1}" style="background:#262a33;color:#eee;border:1px solid #3a3f4a;border-radius:4px;padding:2px 6px;font:12px system-ui;cursor:pointer">${v}</button>`).join("") +
        `<input type="range" min="0" max="1" step="0.001" style="width:120px"><b style="min-width:62px;text-align:right"></b>`;
    document.body.appendChild(box);
    const slider = box.querySelector("input"), label = box.querySelector("b"), LO = 1, HI = 3000;
    const setSpeed = (v) => { S.speed = Math.max(LO, Math.min(HI, v)); slider.value = Math.log(S.speed / LO) / Math.log(HI / LO); label.textContent = `${S.speed < 10 ? S.speed.toFixed(1) : Math.round(S.speed)} m/s`;
        for (const b of box.querySelectorAll("button")) b.style.borderColor = +b.dataset.v === Math.round(S.speed) ? "#84b9f3" : "#3a3f4a"; };
    box.addEventListener("click", (e) => { if (e.target.dataset.v) { setSpeed(+e.target.dataset.v); e.target.blur(); } });
    slider.addEventListener("input", () => setSpeed(LO * (HI / LO) ** +slider.value));
    slider.addEventListener("change", () => slider.blur());
    setSpeed(speed);
    addEventListener("keydown", (e) => { if (typing(e)) return; keys.add(e.code); if (e.code === "KeyG") S.level = !S.level;
        const n = /^Digit([1-6])$/.exec(e.code); if (n) setSpeed(PRESETS[+n[1] - 1]);
        if (["Space", "KeyW", "KeyA", "KeyS", "KeyD", "AltLeft", "AltRight"].includes(e.code)) e.preventDefault(); });
    addEventListener("keyup", (e) => keys.delete(e.code)); addEventListener("blur", () => keys.clear());
    let drag = null;
    dom.addEventListener("pointerdown", (e) => { drag = [e.clientX, e.clientY]; dom.setPointerCapture?.(e.pointerId); });
    dom.addEventListener("contextmenu", (e) => e.preventDefault());
    addEventListener("pointerup", () => { drag = null; });
    addEventListener("pointermove", (e) => { if (!drag) return;
        S.yaw -= (e.clientX - drag[0]) * 0.004; S.pitch = Math.max(-1.55, Math.min(1.55, S.pitch - (e.clientY - drag[1]) * 0.004)); drag = [e.clientX, e.clientY]; });
    dom.addEventListener("wheel", (e) => { e.preventDefault(); setSpeed(S.speed * (e.deltaY < 0 ? 1.25 : 0.8)); }, { passive: false });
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
        help: () => `drag look, WASD fly along the view, Space/E up, Q/C down, Shift fast, Alt slow, wheel or 1-6 speed ${Math.round(S.speed)} m/s, G ${S.level ? "level walk" : "free fly"}`,
    };
}
