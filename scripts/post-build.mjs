// Post-build: copy manifest.json and icons into dist/
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url)) + "/..";
const dist = resolve(root, "dist");

if (!existsSync(dist)) mkdirSync(dist, { recursive: true });

cpSync(resolve(root, "manifest.json"), resolve(dist, "manifest.json"));
if (existsSync(resolve(root, "icons"))) {
  cpSync(resolve(root, "icons"), resolve(dist, "icons"), { recursive: true });
}
console.log("[echo] manifest + icons copied to dist/");
