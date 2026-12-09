/* Frames a second at the top right of every lab page (9 Dec 2026): browser frames counted over half a second, with the
   mean and the worst frame time in that window. Imported by fly.js (every world page) and tree.html. */
const box = document.createElement("div");
box.style.cssText = "position:fixed;right:10px;top:8px;z-index:6;background:#000c;color:#9fe39f;font:bold 13px Consolas,monospace;padding:4px 8px;border-radius:5px;pointer-events:none;white-space:pre";
document.body.appendChild(box);
let n = 0, t0 = performance.now(), last = t0, worst = 0;
const tick = (now) => {
    worst = Math.max(worst, now - last); last = now; n++;
    if (now - t0 >= 500) { const fps = n * 1000 / (now - t0); box.textContent = `${fps.toFixed(0)} fps  ${(1000 / fps).toFixed(1)} ms  worst ${worst.toFixed(0)}`;
        box.style.color = fps >= 55 ? "#9fe39f" : fps >= 30 ? "#f3d27a" : "#f38b84"; n = 0; t0 = now; worst = 0; }
    requestAnimationFrame(tick);
};
requestAnimationFrame(tick);
