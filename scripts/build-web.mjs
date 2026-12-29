#!/usr/bin/env node
/**
 * Copies the browser app into www/ for Capacitor (Android).
 * The project root stays the single source of truth for the web app.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "www");
const files = ["index.html", "app.js", "styles.css"];
const dirs = ["icons"];

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const file of files) {
  const src = join(root, file);
  if (!existsSync(src)) {
    console.error(`Missing required web file: ${file}`);
    process.exit(1);
  }
  cpSync(src, join(outDir, file));
}
for (const dir of dirs) {
  const src = join(root, dir);
  if (existsSync(src)) cpSync(src, join(outDir, dir), { recursive: true });
}

console.log(`Web assets copied to ${outDir}`);
