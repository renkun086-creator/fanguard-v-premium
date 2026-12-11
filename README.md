# FANGUARD V — Cardfight!! Vanguard V-Premium Online Multiplayer Simulator (Mobile & Desktop)

A downloadable, self-hostable **Cardfight!! Vanguard (V-Premium)** online multiplayer simulator inspired by Fanguard's dark-mode layout, built with **Node.js, Express, and Socket.IO** — fully responsive for **Android, iPhone, Tablet, and PC**.

## Features

- **Mobile & Desktop Play:** Responsive portrait & landscape playmat, touch-friendly controls, **long-press (or tap `ℹ Inspect`)** on any card to open the slide-over Card Inspector & Fight Log drawer, plus **Add to Home Screen** full-screen PWA support.
- **Real-Time Online Multiplayer (Socket.IO):** Public & private password-protected rooms, room search, spectator mode (with optional "Let spectators see hands"), random matchmaking queue, room chat, and server-side hidden-hand/deck protection.
- **V-Premium Rules Engine:**
  - 50-card single-clan Main Deck (no Ride Deck), 16 Triggers, max 4 Heals / Sentinels / copies per card.
  - Full Turn Flow: **Mulligan → Stand → Draw → Ride → Main → Battle → Guard Step → Drive Check → Damage Check → End** (including Turn 1 no-attack rule).
  - **Imaginary Gifts:** Full support for **Force I / II**, **Accel I / II** (dynamic extra front-row circles), and **Protect I / II** (Sentinel marker in hand or +5k/+10k Intercept circle marker).
  - **Manual Sandbox / Skill Bar:** Counter Blast / Charge (tap your Damage cards), Soul Charge / Blast, Search Deck, Draw, Stand/Rest, Retire, and +5k / +1 Crit adjustments so you can play **any** custom V-Premium card you add.
- **Original Card Image Support (2 Ways):**
  1. **In-App `Cards & Art` Studio:** Upload original card images right from your **phone gallery** or PC (single or bulk upload), set a custom card back/sleeve, and add/edit new V-Premium cards directly in the browser.
  2. **Drop-in Folder (`public/cards/`):** Drop original `.png`, `.jpg`, `.jpeg`, or `.webp` images into `public/cards/` named by Card ID (e.g., `V-TD01-001.png`, `V-TD02-001.jpg`, and `card-back.png`).
- **4 Pre-Built Legal V-Premium Starter Decks:** Royal Paladin (Force), Kagero (Force), Nova Grappler (Accel), and Oracle Think Tank (Protect).

---

## Option 1: Host Free Online from Your Phone (Recommended for Multiplayer)

Includes a ready-to-use **`render.yaml`** blueprint:

1. Unzip this folder and upload the files to a free **GitHub** repository (works from the GitHub mobile website or PC).
2. Open [render.com](https://render.com) in your phone or PC browser → **New +** → **Blueprint** (or **Web Service**) → select your GitHub repo.
3. Render automatically reads `render.yaml` (`npm install` and `npm start` on the Free plan).
4. Once deployed, open your `https://...onrender.com` URL in Chrome or Safari and tap **Add to Home Screen** to play full-screen like a mobile app! Share the link with friends to battle online.

---

## Option 2: Run Locally on Android (No PC) via Termux

1. Install **Termux** (from F-Droid).
2. Run:
   ```bash
   pkg update && pkg install nodejs unzip
   unzip fanguard-v-premium-multiplayer.zip
   cd fanguard-v-multiplayer
   npm install
   npm start
   ```
3. Open **http://localhost:3000** in Chrome on your phone (friends on the same Wi-Fi can join using your phone's local IP address, e.g. `http://192.168.1.5:3000`).

---

## Option 3: Run Locally on PC / Mac

Requires **Node.js 18+**.

```bash
npm install
npm start
```

Open **http://localhost:3000** in your browser.
