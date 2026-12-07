// Serves the HTML pages with a content hash on each local script URL:
//   <script src="/duelSocketEvents.js">  ->  <script src="/duelSocketEvents.js?v=3f9a1c02b7">
//
// Why: Cloudflare rewrites the scripts' Cache-Control to max-age=14400, so after a
// deploy a browser could run the new page with 4-hour-old scripts, and the two no
// longer fit together (no clock, typing locked). A changed file gets a new URL, so
// no cache can hand back the old one. The pages themselves are sent as no-cache.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const PUBLIC_DIR = fileURLToPath(new URL("../../public/", import.meta.url));

// Files only change on a deploy (new container), so production renders each page once.
// Elsewhere it re-renders per request, so edits show up without a restart.
const CACHE = process.env.NODE_ENV === "production";
const rendered = new Map();

function fileHash(file) {
    const content = fs.readFileSync(path.join(PUBLIC_DIR, file));
    return crypto.createHash("sha1").update(content).digest("hex").slice(0, 10);
}

function render(page) {
    const html = fs.readFileSync(path.join(PUBLIC_DIR, page), "utf8");
    // only our own top-level files; /socket.io/socket.io.js and the like are left alone
    return html.replace(/(<script\s+src=")\/([\w.-]+\.js)(")/g, (match, open, file, close) => {
        if (!fs.existsSync(path.join(PUBLIC_DIR, file))) return match;
        return `${open}/${file}?v=${fileHash(file)}${close}`;
    });
}

export function sendPage(res, page) {
    let html = CACHE ? rendered.get(page) : undefined;
    if (html === undefined) {
        html = render(page);
        if (CACHE) rendered.set(page, html);
    }
    res.set("Cache-Control", "no-cache");
    res.type("html").send(html);
}
