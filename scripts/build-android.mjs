#!/usr/bin/env node
/**
 * Builds the signed, installable Android APK without Gradle.
 *
 * Requirements:
 *   - JDK 17+ on PATH (javac, jar, keytool)
 *   - Android SDK build-tools 36.0.0 and platform android-36
 *     (override with ANDROID_BUILD_TOOLS / ANDROID_PLATFORM)
 *   - ANDROID_HOME or ANDROID_SDK_ROOT pointing at the SDK
 *
 * Output: dist/android/RationStore-v<version>.apk
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;
const versionCode = version
  .split(".")
  .map((part) => parseInt(part, 10) || 0)
  .reduce((acc, part) => acc * 100 + part, 0);

const sdkRoot =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  join(os.homedir(), "Library", "Android", "sdk");
const buildToolsVersion = process.env.ANDROID_BUILD_TOOLS || "36.0.0";
const platformVersion = process.env.ANDROID_PLATFORM || "android-36";
const buildTools = join(sdkRoot, "build-tools", buildToolsVersion);
const androidJar = join(sdkRoot, "platforms", platformVersion, "android.jar");

const buildDir = join(root, ".build", "android");
const resZip = join(buildDir, "resources.zip");
const genDir = join(buildDir, "gen");
const classesDir = join(buildDir, "classes");
const classesJar = join(buildDir, "classes.jar");
const dexDir = join(buildDir, "dex");
const assetsDir = join(buildDir, "assets");
const unsignedApk = join(buildDir, "app-unsigned.apk");
const withDexApk = join(buildDir, "app-with-dex.apk");
const alignedApk = join(buildDir, "app-aligned.apk");
const outDir = join(root, "dist", "android");
const outApk = join(outDir, `RationStore-v${version}.apk`);

function run(command, args, options = {}) {
  const result = execFileSync(command, args, {
    cwd: options.cwd || root,
    env: { ...process.env, ...(options.env || {}) },
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return result || "";
}

function requireFile(path, hint) {
  if (!existsSync(path)) {
    console.error(`Missing ${path}\n${hint}`);
    process.exit(1);
  }
}

function walkFiles(dir, extension) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...walkFiles(full, extension));
    else if (full.endsWith(extension)) files.push(full);
  }
  return files;
}

function readProperties(path) {
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index > 0) values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return values;
}

function ensureKeystore() {
  const androidDir = join(root, "android");
  const propsPath = join(androidDir, "keystore.properties");
  if (existsSync(propsPath)) {
    const props = readProperties(propsPath);
    const storePath = resolve(androidDir, props.storeFile || "keystore/ration-store-release.jks");
    if (existsSync(storePath) && props.storePassword && props.keyAlias) {
      return { ...props, storePath };
    }
  }

  // First build: create a private release key and keep it out of git.
  const keystoreDir = join(androidDir, "keystore");
  mkdirSync(keystoreDir, { recursive: true });
  const storePath = join(keystoreDir, "ration-store-release.jks");
  rmSync(storePath, { force: true });
  const password = crypto.randomBytes(18).toString("base64url");
  const alias = "rationstore";
  try {
    run("keytool", [
      "-genkeypair",
      "-v",
      "-keystore",
      storePath,
      "-storetype",
      "PKCS12",
      "-alias",
      alias,
      "-keyalg",
      "RSA",
      "-keysize",
      "2048",
      "-validity",
      "10000",
      "-storepass",
      password,
      "-keypass",
      password,
      "-dname",
      "CN=Ration Store, OU=Mobile, O=Ration Store, L=Dhasambail, ST=Tamil Nadu, C=IN",
    ]);
  } catch (error) {
    console.error("Could not create the release signing key. Is keytool (JDK 17+) installed?");
    throw error;
  }
  const props = {
    storeFile: "keystore/ration-store-release.jks",
    storePassword: password,
    keyAlias: alias,
    keyPassword: password,
  };
  writeFileSync(
    propsPath,
    Object.entries(props)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n",
  );
  chmodSync(propsPath, 0o600);
  chmodSync(storePath, 0o600);
  console.log("Created a new release signing key at android/keystore/ration-store-release.jks");
  return { ...props, storePath };
}

console.log(`Building Ration Store Android v${version} (versionCode ${versionCode})`);
requireFile(androidJar, "Install it with: sdkmanager \"platforms;android-36\"");
for (const tool of ["aapt2", "d8", "zipalign", "apksigner"]) {
  requireFile(
    join(buildTools, tool),
    `Install build-tools ${buildToolsVersion} with: sdkmanager "build-tools;${buildToolsVersion}"`,
  );
}

rmSync(buildDir, { recursive: true, force: true });
mkdirSync(buildDir, { recursive: true });
mkdirSync(genDir, { recursive: true });
mkdirSync(classesDir, { recursive: true });
mkdirSync(dexDir, { recursive: true });
mkdirSync(outDir, { recursive: true });

console.log("1/8 Copying web app assets");
run(process.execPath, [join(root, "scripts", "build-web.mjs")]);
mkdirSync(assetsDir, { recursive: true });
cpSync(join(root, "www"), join(assetsDir, "www"), { recursive: true });

console.log("2/8 Compiling Android resources");
run(join(buildTools, "aapt2"), [
  "compile",
  "--dir",
  join(root, "android", "res"),
  "-o",
  resZip,
]);

console.log("3/8 Linking resources and assets");
run(join(buildTools, "aapt2"), [
  "link",
  "-o",
  unsignedApk,
  "-I",
  androidJar,
  "--manifest",
  join(root, "android", "AndroidManifest.xml"),
  "-R",
  resZip,
  "--java",
  genDir,
  "--min-sdk-version",
  "26",
  "--target-sdk-version",
  "36",
  "--version-code",
  String(versionCode),
  "--version-name",
  version,
  "-A",
  assetsDir,
  "--auto-add-overlay",
]);

console.log("4/8 Compiling Java sources");
const javaSources = [
  ...walkFiles(join(root, "android", "src"), ".java"),
  ...walkFiles(genDir, ".java"),
];
run("javac", [
  "-encoding",
  "UTF-8",
  "-source",
  "17",
  "-target",
  "17",
  "-Xlint:-options",
  "-classpath",
  androidJar,
  "-d",
  classesDir,
  ...javaSources,
]);
run("jar", ["--create", "--file", classesJar, "-C", classesDir, "."]);

console.log("5/8 Converting bytecode to DEX");
run(join(buildTools, "d8"), [
  "--release",
  "--min-api",
  "26",
  "--lib",
  androidJar,
  "--output",
  dexDir,
  classesJar,
]);
cpSync(unsignedApk, withDexApk);
run("zip", ["-q", "-j", withDexApk, join(dexDir, "classes.dex")]);

console.log("6/8 Aligning APK");
run(join(buildTools, "zipalign"), ["-f", "-p", "4", withDexApk, alignedApk]);

console.log("7/8 Signing APK");
const signing = ensureKeystore();
const signEnv = {
  RATION_STORE_PASS: signing.storePassword,
  RATION_KEY_PASS: signing.keyPassword || signing.storePassword,
};
rmSync(outApk, { force: true });
run(
  join(buildTools, "apksigner"),
  [
    "sign",
    "--ks",
    signing.storePath,
    "--ks-key-alias",
    signing.keyAlias,
    "--ks-pass",
    "env:RATION_STORE_PASS",
    "--key-pass",
    "env:RATION_KEY_PASS",
    "--out",
    outApk,
    alignedApk,
  ],
  { env: signEnv },
);

console.log("8/8 Verifying APK");
run(join(buildTools, "apksigner"), ["verify", "--verbose", "--print-certs", outApk], {
  capture: true,
});
run(join(buildTools, "zipalign"), ["-c", "-v", "4", outApk], { capture: true });
const badging = run(join(buildTools, "aapt2"), ["dump", "badging", outApk], { capture: true });
const packageLine = badging.split(/\r?\n/).find((line) => line.startsWith("package:")) || "";
const sizeMb = (statSync(outApk).size / (1024 * 1024)).toFixed(2);
console.log(`\nAPK ready: ${relative(root, outApk)} (${sizeMb} MB)`);
console.log(packageLine.trim());
