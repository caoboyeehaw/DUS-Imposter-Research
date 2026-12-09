/* Local server: this folder at /, three.js from node_modules at /vendor/three/. POST /save?name=<file>.json|.png writes
   a page's measurements into ./results/.
     npm install
     node serve.mjs [port]      then open http://127.0.0.1:8875/ */
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(fileURLToPath(new URL(".", import.meta.url)));
const VENDOR = join(HERE, "node_modules");
const OUT = join(HERE, "results");
const PORT = Number(process.argv[2] || 8875);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
    ".png": "image/png", ".jpg": "image/jpeg", ".glb": "model/gltf-binary", ".css": "text/css" };

createServer(async (req, res) => {
    try {
        const url = new URL(req.url, "http://localhost");
        if (req.method === "POST" && url.pathname === "/save") {
            const name = String(url.searchParams.get("name") || "").replace(/[^a-z0-9_.-]/gi, "");
            if (!/\.(json|png)$/i.test(name)) { res.writeHead(400).end("name"); return; }
            const chunks = []; for await (const c of req) chunks.push(c);
            let body = Buffer.concat(chunks);
            if (/\.png$/i.test(name)) body = Buffer.from(body.toString("utf8").replace(/^data:image\/png;base64,/, ""), "base64");
            await mkdir(OUT, { recursive: true }); await writeFile(join(OUT, name), body);
            res.writeHead(200).end("saved results/" + name); return;
        }
        let path = normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, "");
        let root = HERE;
        if (/^vendor[\\/]/.test(path)) { root = VENDOR; path = path.slice(7); }
        if (path === "" || path.endsWith("\\") || path.endsWith("/")) path = join(path, "index.html");
        const file = resolve(root, path);
        const rel = relative(root, file); if (rel.startsWith("..") || isAbsolute(rel)) { res.writeHead(403).end(); return; }
        const body = await readFile(file);
        res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" }).end(body);
    } catch (e) { res.writeHead(404).end(String(e && e.message)); }
}).listen(PORT, "127.0.0.1", () => console.log("DUS impostor research on http://127.0.0.1:" + PORT + "/"));
