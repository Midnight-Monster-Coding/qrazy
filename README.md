# QRAZY — make it scan. make it yours.

### 🔗 Live site: **[https://qrazy.scan-qr.workers.dev/](https://qrazy.scan-qr.workers.dev/)**

> Open the link above to start using QRAZY right away. No login, no install, no watermark.

**QRAZY** (QR + crazy) is a free, playful QR code generator. Paste a link, drop your own photo behind the code, add your logo, and download it as a PNG or SVG. Static codes are built entirely in your browser, so your photos never leave your device.

---

## ✨ Features

- **No account needed.** No login, no email, no watermark, no ads or trackers.
- **Six content types:** URL, Text, Wi-Fi login, Contact card (vCard), Email, and Phone.
- **Photo lab:** put your own photo behind the QR card, with zoom, position, darken and card-opacity controls.
- **Canvas shapes:** Square 1:1, Post 4:5, and Story 9:16.
- **Brand it:** add your logo in the middle (circle, rounded or square). Colors can be matched to the logo automatically, and error correction is raised to H for you.
- **Pattern and eye studio:** square, rounded, dots and diamond modules, plus square, rounded, circle and leaf corner eyes.
- **Color lab:** custom dot, paper and eye colors, gradient dots, and a transparent background option.
- **Frame it:** a custom label under the code ("SCAN ME", "MENU", …), round or square corners, and an optional ink outline with a hard shadow.
- **Presets and Shuffle:** Retro, Cyber, Minimal, Candy, Brutalist, Organic and Monochrome, or shuffle for a random look. Every shuffle is scan-tested first.
- **Built-in scan test:** the preview is decoded live with jsQR, so you know the design actually reads. A **"Fix it for me"** button tweaks the design until it scans.
- **Export:** PNG at 1080, 2160 or 3600 px, a clean SVG for print, or copy the image to your clipboard.
- **My codes:** save your designs in the browser, then rename, duplicate or reopen them later.
- **Dynamic codes:** the QR encodes a short link (`/r/<slug>`), so you can change the destination after printing and see scan stats.
- **Mobile friendly:** responsive layout, thumb-sized controls, and a sticky download bar on phones.

## 🔄 Dynamic codes and scan stats

Dynamic codes encode a short link instead of the final URL.

- **Change the destination anytime.** Printed codes keep working.
- **Edit key.** Only you hold it. It is stored in this browser (localStorage plus IndexedDB). You can copy the key or a restore link to manage the code on another device.
- **Stats dashboard:** total scans, last 24 hours, 7 days and 30 days, a scans-over-time chart, top country, device, OS, busiest hour, and latest scans. Bots and link previews are not counted.
- **Design is locked** once a dynamic code exists, because it may already be printed. Duplicate it to restyle.

## 🔒 Privacy

- Static codes are generated 100% client-side. Photos and logos stay on your device.
- Dynamic codes send only the destination link to the server. No account is created.
- The only scan data recorded is a count by time, country and device type.
- Link creation is rate limited using a scrambled address that is deleted within a couple of hours.

## 💡 Scanning tips

- Keep the dots **darker** than the paper.
- Leave the white border (quiet zone) alone.
- Don't print the code smaller than about **2 cm**.
- If the scan test fails, make the card more opaque or increase the color contrast.

## 🛠️ Tech stack

| Part | Tech |
| --- | --- |
| Frontend | Vanilla HTML, CSS and JavaScript (no framework) |
| QR generation | [`qrcode-generator`](https://github.com/kazuhikoarase/qrcode-generator) (UTF-8 mode) |
| Scan test | [`jsQR`](https://github.com/cozmo/jsQR) |
| Rendering | HTML5 Canvas (PNG) and hand-built SVG export |
| Local storage | `localStorage` and IndexedDB |
| Hosting and backend | Cloudflare Workers (`wrangler.jsonc`), with `schema.sql` for the dynamic-link database |
| Fonts | Space Grotesk, DM Sans, IBM Plex Mono |

## 📁 Project structure

```
qrazy/
├── public/            # Static frontend (index.html, app.js, style.css, vendor libs, icons)
├── src/               # Worker code: short-link redirects and the /api/links endpoints
├── schema.sql         # Database schema for dynamic links and scan stats
├── wrangler.jsonc     # Cloudflare Workers configuration
├── package.json
└── README.md
```

## 🚀 Run it locally

```bash
# 1. Clone the repo
git clone https://github.com/Midnight-Monster-Coding/qrazy.git
cd qrazy

# 2. Install dependencies
npm install

# 3. Start the local dev server
npx wrangler dev
```

To deploy to your own Cloudflare account:

```bash
npx wrangler deploy
```

> Dynamic codes need the database from `schema.sql` to be created and bound in `wrangler.jsonc`. Static codes work without any backend.

## 🤝 Contributing

Issues and pull requests are welcome. If you find a design that scans badly or a bug, open an issue with the settings you used.

## 👤 Credits

Developed by **IAB**. © 2026 QRAZY.
