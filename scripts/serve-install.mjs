#!/usr/bin/env node
/**
 * Serves the built install packages (APK, DMG, ZIP, ...) from dist/ on the
 * local network, with a single landing page containing every download link.
 *
 * Usage:
 *   node scripts/serve-install.mjs [port]
 *   PORT=8090 node scripts/serve-install.mjs
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number.parseInt(process.argv[2] || process.env.PORT || "8090", 10);
const host = process.env.HOST || "0.0.0.0";

const MIME_TYPES = {
  ".apk": "application/vnd.android.package-archive",
  ".dmg": "application/x-apple-diskimage",
  ".zip": "application/zip",
  ".exe": "application/vnd.microsoft.portable-executable",
  ".appimage": "application/octet-stream",
  ".png": "image/png",
};

function discoverPackages() {
  const packages = [];

  const add = (id, platform, label, description, filePath, downloadName) => {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return;
    packages.push({
      id,
      platform,
      label,
      description,
      filePath,
      downloadName,
      size: stat.size,
      modified: stat.mtime,
    });
  };

  const androidDir = join(root, "dist", "android");
  if (fs.existsSync(androidDir)) {
    for (const file of fs.readdirSync(androidDir).sort().reverse()) {
      if (!file.toLowerCase().endsWith(".apk")) continue;
      add(
        "android-apk",
        "android",
        "Android app (APK)",
        "Copy to your Android phone or tablet, open it, and allow installing unknown apps.",
        join(androidDir, file),
        file,
      );
      break;
    }
  }

  const desktopDir = join(root, "dist", "desktop");
  if (fs.existsSync(desktopDir)) {
    const files = fs.readdirSync(desktopDir).sort();
    const dmg = files.find((file) => file.toLowerCase().endsWith(".dmg"));
    const zip = files.find((file) => file.toLowerCase().endsWith("-mac.zip"));
    const exe = files.find((file) => file.toLowerCase().endsWith(".exe"));
    const appImage = files.find((file) => file.toLowerCase().endsWith(".appimage"));

    if (dmg) {
      add(
        "desktop-dmg",
        "macos",
        "macOS desktop app (DMG)",
        "Apple Silicon Mac. Open the DMG, drag Ration Store into Applications, then launch it.",
        join(desktopDir, dmg),
        dmg,
      );
    }
    if (zip) {
      add(
        "desktop-zip",
        "macos",
        "macOS desktop app (ZIP)",
        "Zipped .app bundle for Apple Silicon Macs.",
        join(desktopDir, zip),
        zip,
      );
    }
    if (exe) {
      add(
        "desktop-win",
        "windows",
        "Windows desktop app (Installer)",
        "Run the installer and follow the setup wizard.",
        join(desktopDir, exe),
        exe,
      );
    }
    if (appImage) {
      add(
        "desktop-linux",
        "linux",
        "Linux desktop app (AppImage)",
        "Make the AppImage executable and run it.",
        join(desktopDir, appImage),
        appImage,
      );
    }
  }

  return packages;
}

const packages = discoverPackages();
const packageById = new Map(packages.map((pkg) => [pkg.id, pkg]));

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function renderPage(requestHost) {
  const origin = `http://${requestHost}`;
  const cards = packages
    .map((pkg) => {
      const href = `/download/${pkg.id}`;
      return `
        <article class="card" data-platform="${escapeHtml(pkg.platform)}">
          <div class="card-head">
            <span class="badge">${escapeHtml(pkg.platform)}</span>
            <span class="size">${formatSize(pkg.size)}</span>
          </div>
          <h2>${escapeHtml(pkg.label)}</h2>
          <p>${escapeHtml(pkg.description)}</p>
          <p class="file">${escapeHtml(pkg.downloadName)}</p>
          <a class="button" href="${href}" download="${escapeHtml(pkg.downloadName)}">Download &amp; install</a>
          <p class="link"><a href="${href}">${escapeHtml(origin + href)}</a></p>
        </article>`;
    })
    .join("\n");

  const empty = `
    <div class="empty">
      <h2>No install packages found</h2>
      <p>Build them first:</p>
      <pre>npm run android:build
npm run desktop:dist</pre>
    </div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Ration Store — Install Packages</title>
  <style>
    :root { color-scheme: light; --green: #166534; --green-dark: #14532d; --bg: #f1f6f2; --ink: #17251c; --muted: #5b6b60; --line: #d7e3da; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--ink); }
    header { background: linear-gradient(135deg, #14532d, #166534 55%, #1f7a45); color: #fff; padding: 36px 20px 42px; }
    .wrap { max-width: 960px; margin: 0 auto; padding: 0 20px; }
    .brand { display: flex; align-items: center; gap: 14px; }
    .brand img { width: 54px; height: 54px; border-radius: 14px; box-shadow: 0 6px 18px rgba(0,0,0,.25); }
    .brand h1 { margin: 0; font-size: clamp(22px, 4vw, 30px); letter-spacing: -.02em; }
    .brand p { margin: 3px 0 0; opacity: .85; font-size: 14px; }
    .intro { margin: 22px 0 0; max-width: 640px; line-height: 1.55; opacity: .94; font-size: 15px; }
    main { max-width: 960px; margin: -18px auto 48px; padding: 0 20px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 18px; }
    .card { background: #fff; border: 1px solid var(--line); border-radius: 16px; padding: 20px; box-shadow: 0 8px 26px rgba(20, 60, 35, .08); display: flex; flex-direction: column; }
    .card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
    .badge { text-transform: uppercase; letter-spacing: .08em; font-size: 11px; font-weight: 700; color: var(--green-dark); background: #dcfce7; padding: 5px 9px; border-radius: 999px; }
    .size { color: var(--muted); font-size: 13px; }
    h2 { font-size: 19px; margin: 14px 0 8px; }
    .card p { color: var(--muted); font-size: 14px; line-height: 1.5; margin: 0 0 10px; }
    .file { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px !important; word-break: break-all; }
    .button { margin-top: auto; display: inline-block; text-align: center; background: var(--green); color: #fff; text-decoration: none; font-weight: 650; padding: 12px 16px; border-radius: 10px; font-size: 15px; }
    .button:hover { background: var(--green-dark); }
    .link { margin: 10px 0 0 !important; font-size: 12px !important; word-break: break-all; }
    .link a { color: var(--green); }
    .note, .empty { background: #fff; border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; margin-top: 20px; font-size: 14px; line-height: 1.55; color: var(--muted); }
    .note strong, .empty strong { color: var(--ink); }
    .empty h2 { margin-top: 0; color: var(--ink); }
    pre { background: #0f1f15; color: #dcfce7; padding: 12px 14px; border-radius: 10px; overflow-x: auto; font-size: 13px; }
    @media (max-width: 560px) { header { padding: 26px 16px 36px; } main { padding: 0 14px; } .card { padding: 17px; } }
  </style>
</head>
<body>
  <header>
    <div class="wrap">
      <div class="brand">
        <img src="/icon.png" alt="Ration Store icon">
        <div>
          <h1>Ration Store — Install Packages</h1>
          <p>Stock Management System • local download server</p>
        </div>
      </div>
      <p class="intro">Open this page on the same Wi-Fi network on your Android phone, tablet or computer and tap the package for your device. All apps work fully offline after installation.</p>
    </div>
  </header>
  <main>
    ${packages.length ? `<div class="grid">${cards}</div>` : empty}
    <div class="note">
      <strong>Installing on Android:</strong> tap <em>Download &amp; install</em>, open the downloaded APK, and allow <em>Install unknown apps</em> for your browser or file manager if asked.
      <br>
      <strong>Installing on Mac:</strong> open the DMG, drag <strong>Ration Store</strong> to Applications. The app is unsigned, so on first launch use <strong>System Settings → Privacy &amp; Security → Open Anyway</strong> if macOS blocks it.
      <br>
      <strong>Server address:</strong> <span>${escapeHtml(origin)}</span> — keep this computer and the phone on the same Wi-Fi while downloading.
    </div>
  </main>
</body>
</html>`;
}

function sendFile(req, res, pkg, { attachment = true } = {}) {
  const stat = fs.statSync(pkg.filePath);
  const size = stat.size;
  const type = MIME_TYPES[path.extname(pkg.filePath).toLowerCase()] || "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (attachment) {
    headers["Content-Disposition"] = `attachment; filename="${pkg.downloadName.replace(/["\\]/g, "_")}"`;
  }

  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (match) {
      if (match[1] === "" && match[2] !== "") {
        start = Math.max(0, size - Number(match[2]));
      } else {
        if (match[1] !== "") start = Number(match[1]);
        if (match[2] !== "") end = Math.min(size - 1, Number(match[2]));
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        res.end();
        return;
      }
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
  }

  headers["Content-Length"] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(pkg.filePath, { start, end });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const requestUrl = new URL(req.url || "/", "http://localhost");
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method not allowed");
    return;
  }

  if (requestUrl.pathname === "/" || requestUrl.pathname === "/index.html") {
    const html = renderPage(req.headers.host || `localhost:${port}`);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(html),
    });
    if (req.method === "HEAD") res.end();
    else res.end(html);
    return;
  }

  if (requestUrl.pathname === "/api/packages") {
    const body = JSON.stringify(
      packages.map(({ id, platform, label, description, downloadName, size, modified }) => ({
        id,
        platform,
        label,
        description,
        fileName: downloadName,
        size,
        modified,
        url: `/download/${id}`,
      })),
      null,
      2,
    );
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body),
    });
    if (req.method === "HEAD") res.end();
    else res.end(body);
    return;
  }

  if (requestUrl.pathname === "/icon.png") {
    const iconPath = join(root, "icons", "icon-192.png");
    if (fs.existsSync(iconPath)) {
      sendFile(
        req,
        res,
        {
          filePath: iconPath,
          downloadName: "icon.png",
        },
        { attachment: false },
      );
      return;
    }
  }

  const downloadMatch = /^\/download\/([a-z0-9-]+)$/.exec(requestUrl.pathname);
  if (downloadMatch) {
    const pkg = packageById.get(downloadMatch[1]);
    if (!pkg) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Package not found");
      return;
    }
    sendFile(req, res, pkg);
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

function lanAddresses() {
  const addresses = [];
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const info of interfaces || []) {
      if (info.family === "IPv4" && !info.internal) addresses.push(info.address);
    }
  }
  return addresses;
}

server.on("error", (error) => {
  console.error(`Install server failed: ${error.message}`);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log("Ration Store install server is running.");
  console.log(`  On this computer : http://localhost:${port}/`);
  for (const address of lanAddresses()) {
    console.log(`  On your network  : http://${address}:${port}/`);
  }
  console.log("\nAvailable packages:");
  if (!packages.length) {
    console.log("  (none — build with `npm run android:build` and `npm run desktop:dist`)");
  }
  for (const pkg of packages) {
    console.log(`  - ${pkg.label}: ${pkg.downloadName} (${formatSize(pkg.size)})`);
  }
  console.log("\nPress Ctrl+C to stop.");
});
