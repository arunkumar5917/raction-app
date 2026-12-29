# Ration Store Stock Management System

An inventory management app for ration shops, available in three forms from one codebase:

| Platform | How it runs | Where data is stored |
| --- | --- | --- |
| **Android app** | Installable APK (`dist/android/RationStore-v1.0.0.apk`) — works fully offline | On-device WebView storage (inside the app) |
| **Desktop app** | Installable macOS DMG / ZIP (`dist/desktop/`) — works fully offline | Local SQLite DB in the app's user-data folder |
| **Browser / LAN server** | `python3 server.py` → http://127.0.0.1:8000/ | SQLite DB at `data/ration_store.db` |

All three versions share the same responsive interface, 5 stores, item list, reports and JSON backup format. Data is **not** synced automatically between devices — use **Export Backup** on one device and **Import Backup** on another to transfer everything (or a single store).

---

## Install packages from one local server link

```bash
npm run install:serve          # serves on port 8090 (or: PORT=9000 npm run install:serve)
```

Open the printed address on the device that should install the app — for example `http://192.168.1.16:8090/` from a phone on the same Wi-Fi, or `http://localhost:8090/` on this computer. The page lists every built package (Android APK, macOS DMG/ZIP, plus Windows/Linux installers if built) with a single **Download & install** button for each. Downloads are served directly from `dist/`, with correct file types and resume support.

---

## 1. Android app (APK install package)

**Ready-to-install file:** `dist/android/RationStore-v1.0.0.apk`

1. Copy the APK to the Android phone/tablet (or use `adb install -r dist/android/RationStore-v1.0.0.apk`).
2. Open it on the device and allow **Install unknown apps** for the file manager/browser when prompted.
3. Launch **Ration Store** from the app drawer.

Android app highlights:

- **100% offline, zero permissions** — no INTERNET or storage permission is requested.
- Data is kept on the device and survives app restarts. The top bar shows **● On-device**.
- **Export Backup / Export Excel (CSV):** opens Android's system **Save as** picker, so files can be saved to Downloads, Drive, etc.
- **Import Backup:** opens Android's document picker.
- **Print / Save PDF:** opens Android's native print dialog.
- **Back button:** closes an open dialog, then returns to the Dashboard, then exits the app.

APK details: package `com.rationstore.app`, version 1.0.0 (versionCode 10000), min Android 8.0 (API 26), target SDK 36, signed release build.

### Rebuild the APK

Prerequisites: JDK 17+ and Android SDK packages `platforms;android-36` and `build-tools;36.0.0` (set `ANDROID_HOME`, or install into the default `~/Library/Android/sdk`). Gradle is **not** required.

```bash
npm run android:build
```

The first build creates a private signing key at `android/keystore/ration-store-release.jks` with its passwords in `android/keystore.properties` (both git-ignored). **Back these up** — Android only allows an in-place app update when it is signed with the same key. Output is copied to `dist/android/RationStore-v1.0.0.apk`.

The native shell is a single Java file: `android/src/com/rationstore/app/MainActivity.java`. It serves the web assets from inside the APK through a virtual HTTPS origin, injects a small `window.RationAndroid` bridge for save/print/back, and forwards file-picker requests to the web app.

---

## 2. Desktop app

Built with Electron. The app starts its own local server (Node + SQLite, no Python needed) on `http://127.0.0.1:8000` and opens it in a desktop window. If port 8000 is busy, the next free port is used automatically.

**Ready-to-install files (Apple Silicon Mac):**

- `dist/desktop/Ration Store-1.0.0-arm64.dmg` — open, then drag **Ration Store** into **Applications**
- `dist/desktop/Ration Store-1.0.0-arm64-mac.zip` — zipped `.app` bundle

Desktop app highlights:

- Full offline stock management with permanent local **SQLite** storage.
- Database location on macOS: `~/Library/Application Support/Ration Store/data/ration_store.db`
  (Windows: `%APPDATA%\Ration Store\data\ration_store.db`, Linux: `~/.config/Ration Store/data/ration_store.db`).
- **File → About Ration Store** shows the exact database path.
- Export Backup writes straight from SQLite; Import Backup replaces all data atomically.
- The window is a standard desktop app with copy/paste, reload and full-screen support.

### Run or rebuild the desktop app

```bash
npm install
npm run desktop:start    # run in development
npm run desktop:dist     # build macOS DMG + ZIP (current architecture)
npm run desktop:pack     # unpacked app only, faster for testing
```

`package.json` also contains Windows (NSIS installer) and Linux (AppImage) targets: `npm run desktop:dist:win` / `npm run desktop:dist:linux`. Building installers for another OS is best done on that OS.

> The macOS builds are unsigned (not signed or notarized with an Apple Developer ID), so Gatekeeper may block the first launch. Open **System Settings → Privacy & Security** and click **Open Anyway**, or run `xattr -dr com.apple.quarantine "/Applications/Ration Store.app"` once after copying it to Applications.

The desktop backend lives in `desktop/server.js` and mirrors every endpoint and SQL table of `server.py`. Desktop data is stored per user in the app's user-data folder, separate from the `data/ration_store.db` used by `server.py`; use backups to move data between them.

---

## 3. Run with Python + SQLite (browser / LAN server)

```bash
python3 server.py
```

Then open **http://127.0.0.1:8000/** in a browser. Data for all 5 stores, items, transactions and closed-month history is saved permanently to `data/ration_store.db`. The server prints a LAN URL that other devices on the same Wi-Fi can open in a browser.

### API endpoints

- `GET /api/health` — database health and row counts
- `GET /api/data` — fetch all 5 stores, items, transactions and closed-month history
- `PUT /api/data` — atomically save all data to SQLite
- `PATCH /api/active-store` — persist the selected store
- `GET /api/backup` — download full JSON backup directly from SQLite

*(Opening `index.html` directly still works offline using browser `localStorage`.)*

---

## Features

- Stock IN and OUT with item, supplier/beneficiary, quantity, unit, rate, calculated total, date/time and invoice/receipt reference.
- Automatic balance calculation and prevention of stock issues beyond available balance.
- Edit and delete transactions with confirmation; reports and balances recalculate automatically.
- Dashboard totals, low-stock alerts and recent activity.
- Monthly closing with opening/closing stock value and closed-month history (undo supported).
- Date and item filters, item-wise stock/value report, Excel-compatible CSV export.
- Print report or choose **Save as PDF** (desktop/browser print dialog; Android print dialog).
- JSON backup export and restore — portable across Android, desktop and browser versions.
- Responsive desktop, tablet and mobile layout, with 5 ration store profiles.

## Project layout

```
index.html, app.js, styles.css   Web app (single source of truth for all platforms)
icons/, assets/                  Web and source icon artwork
server.py                        Optional Python + SQLite server
desktop/main.js                  Electron main process (window, menu, lifecycle)
desktop/server.js                Desktop's local HTTP + SQLite backend
android/                         Native Android shell (manifest, Java, resources)
scripts/build-web.mjs            Copies web assets to www/ for the APK
scripts/build-android.mjs        Builds + signs the release APK (no Gradle)
scripts/generate-assets.py       Generates Android/desktop/web icons and splash
build/                           Desktop packaging icons
dist/                            Built install packages (APK, DMG, ZIP)
```

## Data and portability

`localStorage` key (web/Android): `rationShopStores_v1`. Backup JSON shape:

```json
{
  "stores": {
    "dhasambail": {
      "items": [
        {"id":"unique-id","name":"Rice","unit":"kg","rate":0,"opening":100,"low":10}
      ],
      "transactions": [
        {
          "id":"unique-id","type":"IN","itemId":"unique-id",
          "itemName":"Rice","unit":"kg","party":"",
          "qty":50,"rate":42,"total":2100,
          "date":"2026-12-26T09:00","ref":"INV-001"
        }
      ],
      "month": "2026-12",
      "closedMonths": []
    }
  },
  "activeStore": "dhasambail"
}
```

For `type`, use `IN` for receipts and `OUT` for issues. Stock balance is opening stock + all IN quantities − all OUT quantities. Transaction totals are quantity × rate.

## Important notes

- Export backups regularly. Android data lives inside the app and is removed if the app is uninstalled; desktop data lives in the user profile. Use Export Backup before changing phones/computers.
- CSV files open in Excel and other spreadsheet apps. PDF output is generated through the platform print dialog.
- This is a standalone starter system, not a multi-user or legally certified government ration/PDS integration. For deployment across multiple shop computers, add a secure backend, authentication, database backups and audit logging.
- Opening stock is locked after an item is created to preserve historical balance integrity. Correct opening stock before recording transactions.
