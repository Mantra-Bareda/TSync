# TSync — Project Details

> **Last Updated:** 2026-12-26  
> **Repository Visibility:** Public (`Mantra-Bareda/TSync`)

---

## 1. Overview

**TSync** is a full-stack personal productivity and real-time messaging web application with client-side end-to-end encryption (E2EE) for personal data.

* **What it does:** Combines personal and group chats, priority-tagged to-do lists, a date-indexed private diary, structured reminder lists, and a nested tree project planner inside a single web workspace.
* **Problem it solves:** Keeps everyday personal notes, tasks, journal entries, reminders, and plans organized in one place while encrypting personal text in the browser before it is sent to the server database.
* **Target users & roles:**
  * **Standard Authenticated User:** Single user role with access to their own encrypted workspace (`/`, `/chat`, `/todo`, `/diary`, `/reminders`, `/planner`, `/settings`), friend discovery (`/friend_requests`), and direct/group messaging (`/global_chat`).
  * **Unauthenticated Visitor:** Sees the public landing page at `/` with an interactive client-side encryption preview and entry points to `/register` and `/login`.

---

## 2. Deployment & Live Links

| Component | Hosting Platform | Live URL | Branch / Auto-Deploy | Keep-Alive / Uptime Note |
| :--- | :--- | :--- | :--- | :--- |
| **Frontend & Backend** (Flask + Socket.IO + Jinja2) | Render | `https://tsync-app.onrender.com/` | `main` branch (`tsync_app.py`) | `/keep-alive` endpoint returns `200 OK`; `/heartbeat` extends active Android WebView sessions |
| **Database** (MongoDB `tsync_database`) | MongoDB Atlas (via `MONGO_URI`) | Managed via `MONGO_URI` env var | N/A | Accessed via `pymongo` |
| **Auth** (Google Sign-In verification) | Firebase Auth + Firebase Admin SDK | Configured via Firebase project + service account JSON | N/A | Service account loaded from `/etc/secrets/firebase-service-account.json` on Render |
| **Media Storage** (Chat & Planner attachments) | Cloudinary | Managed via `CLOUDINARY_*` env vars | N/A | Files uploaded via `/upload` (16 MB max) and streamed via `/proxy_file` |

---

## 3. Key Features (Verified from Codebase)

### Implemented Features
* **Public Landing Page (`/` when logged out):** Asymmetric hero with a live interactive `CryptoJS.AES` encryption preview, a 5-module tab explorer, workflow summary, security architecture specs, and `/register` + `/login` entry points (`templates/landing.html`, `static/css/landing.css`).
* **Authenticated Dashboard (`/` when logged in):** Card-based workspace launcher (`templates/home.html`) linking to Chats, Todo, Diary, Reminders, and Planner.
* **Client-Side End-to-End Encryption (`static/js/crypto.js`):** Generates a 256-bit master sync key in the browser, wraps/unwraps it using PBKDF2 (10,000 iterations) from the user's password, and AES-encrypts personal data before sending it to MongoDB.
* **Real-Time Chats (`/chat`, `/global_chat`):** Socket.IO personal scratchpad chats, direct messages with accepted friends, and group chats with real-time message editing, multi-message deletion, and group leave support.
* **Friend Requests (`/friend_requests`, `/api/*`):** Search users by display name, send/accept/decline friend requests, list friends, and unfriend (automatically creating/cleaning up direct chat rooms).
* **Multi-List Todo Manager (`/todo`):** Create, rename, and delete todo lists; add single or bulk tasks; tag tasks with priorities (`important`, `routine`, `normal`); update and reorder items in real time.
* **Date-Indexed Private Diary (`/diary`):** Save and load date-specific journal entries with client-side encryption and creation/update timestamps.
* **Structured Reminders (`/reminders`):** Create, rename, and delete reminder lists; add, update, and remove individual reminders over Socket.IO.
* **Hierarchical Tree Planner (`/planner`):** Create and manage nested parent-child plan nodes (`plans` and `plan_nodes`), attach files, and cascade-delete descendant nodes along with their linked Cloudinary assets.
* **Media Uploads & Proxied Downloads (`/upload`, `/proxy_file`):** Uploads images, videos, and raw files (PDFs, etc.) up to 16 MB to Cloudinary, and streams/signs legacy or blocked files through `/proxy_file`.
* **Account Settings (`/settings`):** Update account password (re-wrapping the sync key), update public display name, and auto-repair missing sync keys (`/save_sync_key`).
* **Theme & Session Hygiene (`templates/base.html`, `tsync_app.py`):** Light ("Earth-Drawn") and Dark theme toggle persisted in `localStorage`, security headers (`X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`), rate limiting via `Flask-Limiter`, 10-minute server/client inactivity auto-logout, and Android WebView `/heartbeat`.

### Planned / Roadmap
* No unbuilt features are claimed here. Future improvements noted in `README.md` include expanded automated test coverage and production-grade horizontal scaling.

---

## 4. How It Works (Architecture & Flow)

### Core Request & Encryption Flow
1. **Unauthenticated Visit:** `GET /` checks `session['user_id']`; if absent, `tsync_app.py` renders `templates/landing.html`.
2. **Authentication & Key Unlock:**
   * On `/register`, the browser generates a 256-bit master sync key, wraps it with `PBKDF2(password)` via `crypto.js`, and submits `username`, `display_name`, `password`, and `encrypted_sync_key` to Flask.
   * On `/login`, Flask verifies credentials (`enc.decrypt(user['password']) == password`) and returns `encrypted_sync_key`; the browser unwraps it into `sessionStorage`/`localStorage` (`tsync_active_key`).
   * On `/google_login`, Firebase client SDK obtains an `idToken`, Flask verifies it with `firebase_admin.auth.verify_id_token()`, and creates/logs in the MongoDB user.
3. **Workspace Operations:**
   * Pages (`/chat`, `/todo`, `/diary`, `/reminders`, `/planner`) connect to Flask-SocketIO (`connect` joins the user's `user_id` room and loads sidebar items).
   * Personal items are AES-encrypted in the browser via `crypto.js` before Socket.IO emits them to `tsync_app.py`, which stores the ciphertext in MongoDB (`tsync_database`).
   * File attachments POST to `/upload` -> Cloudinary, returning metadata stored with the message or plan node.

```text
[Browser: Jinja2 + Vanilla JS + Socket.IO Client + CryptoJS]
        |
        |-- HTTPS (Auth, Settings, /upload, /proxy_file) --> [Flask + Flask-Limiter (tsync_app.py)]
        |-- WebSockets (Chats, Todo, Diary, Reminders, Planner) --> [Flask-SocketIO (gevent / threading)]
                                                                            |
                                        +-----------------------------------+-----------------------------------+
                                        |                                   |                                   |
                                        v                                   v                                   v
                            [MongoDB (tsync_database)]             [Cloudinary API]                 [Firebase Admin SDK]
                            (Users, Chats, Messages,             (Media & File Storage)            (Google ID Token Verify)
                             Todos, Diary, Reminders,
                             Plans, Plan Nodes, Friends)
```

---

## 5. Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | HTML5, CSS3 (`static/css/style.css`, `static/css/landing.css`), Vanilla JavaScript, Jinja2 templates, Socket.IO client (`4.7.2`), CryptoJS (`4.1.1`) |
| **Backend** | Python 3.11+, Flask (`3.1.3`), Flask-SocketIO (`5.6.1`), Flask-Limiter (`4.1.1`), Gevent (`26.5.0`) on Linux / `threading` on Windows, Gunicorn (`26.0.0`) |
| **Database / Storage** | MongoDB (`pymongo==4.17.0`, database `tsync_database`), Cloudinary (`cloudinary==1.44.2`) |
| **Auth** | Flask signed session cookies (`10-minute` lifetime), Firebase Admin SDK (`firebase_admin==7.4.0`), Firebase Auth JS SDK (`10.8.1`), custom `encrypter.py` + client-side PBKDF2/AES (`crypto.js`) |
| **Styling / UI** | Custom CSS variables (Light `#FDFCF8` / `#5D7052` / `#C18C5D` and Dark `#050506` / `#5E6AD2`), Google Fonts (`Newsreader`, `DM Sans`, `IBM Plex Mono` on landing; `Inter` in app) |
| **Deployment / Tooling** | Render (`PORT` env var), `python-dotenv`, Git / GitHub (`Mantra-Bareda/TSync`) |

---

## 6. Project Structure

```text
TSync/
├── tsync_app.py                  # Main Flask + SocketIO server (routes, auth, sockets, uploads)
├── app.py                        # Legacy/earlier Flask app entrypoint
├── encrypter.py                  # Server-side password obfuscation/encryption helper
├── LOCAL ROUTER.py               # Local DispatcherMiddleware wrapper mounting tsync_app at /tsync
├── fix_dms.py                    # One-off script to backfill missing direct chat rooms for accepted friends
├── requirements.txt              # Python dependencies
├── package.json                  # Node dependency manifest (crypto-js)
├── .env.example                  # Template of required environment variable names
├── .gitignore                    # Excludes .env, .venv, etc/secrets, extra.txt, caches
├── README.md                     # General repository overview
├── tech_stack.txt                # High-level tech stack notes
├── PROJECT_DETAILS.md            # Complete codebase-verified technical documentation
├── AGENTS.md                     # Repository maintenance rules for AI/engineering agents
├── static/
│   ├── css/
│   │   ├── style.css             # Core app & theme variables (Light & Dark)
│   │   └── landing.css           # Public landing page styles (4px grid, Newsreader/DM Sans/IBM Plex Mono)
│   ├── images/                   # Static image assets
│   └── js/
│       ├── crypto.js             # Client-side 256-bit key generation, PBKDF2 wrapping, AES encrypt/decrypt
│       ├── main.js               # Chat & global chat Socket.IO + attachment logic
│       ├── todo.js               # Todo list Socket.IO client logic
│       ├── diary.js              # Diary Socket.IO client logic
│       ├── reminders.js          # Reminders Socket.IO client logic
│       ├── planner.js            # Nested tree planner Socket.IO client logic
│       └── settings.js           # Account password & display name settings logic
└── templates/
    ├── base.html                 # Shared navbar, theme toggle, inactivity timer, WebView heartbeat, footer
    ├── landing.html              # Public landing page (/) for unauthenticated visitors
    ├── home.html                 # Authenticated dashboard (/)
    ├── login.html                # Email/display-name + Google Sign-In page
    ├── register.html             # Self-registration + Google Sign-In page
    ├── chat.html                 # Personal & direct chat view
    ├── global_chat.html          # Global/group chat view
    ├── friend_requests.html      # User search & friend request management
    ├── todo.html                 # Todo lists page
    ├── diary.html                # Private diary page
    ├── reminders.html            # Reminders page
    ├── planner.html              # Nested tree planner page
    └── settings.html             # Password, display name, and sync key settings
```

---

## 7. Authentication & Roles

* **Auth Providers:**
  1. **Email / Display Name + Password (`/register`, `/login`):** Rate-limited (`5/min` register, `10/min` login). Enforces email format for `username` and lowercase `a-z0-9_` (max 16 chars) for `display_name`. Unlocks the client-side `encrypted_sync_key` via PBKDF2.
  2. **Google Sign-In (`/google_login`):** Uses Firebase Auth popup on the client and verifies the ID token server-side via `firebase_admin.auth.verify_id_token()`.
* **Self-Registration:** **Enabled (`YES`)** via `/register` and Google Sign-In.
* **Access Rules & Session Security:**
  * Protected routes use `@login_required` (checking `'user_id' in session`), redirecting unauthenticated requests to `/login`.
  * `/` serves `landing.html` when logged out and `home.html` when logged in.
  * `SECRET_KEY` is generated via `os.urandom(32)` on server boot; `PERMANENT_SESSION_LIFETIME` is `10 minutes`.

---

## 8. Environment Variables & Secrets Required

| Variable / File Name | Required In | Purpose |
| :--- | :--- | :--- |
| `MONGO_URI` | Local, Render | MongoDB connection string for `tsync_database` |
| `CLOUDINARY_CLOUD_NAME` | Local, Render | Cloudinary cloud name for media uploads and `/proxy_file` |
| `CLOUDINARY_API_KEY` | Local, Render | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Local, Render | Cloudinary API secret (also used for signed URLs) |
| `PORT` | Render (optional locally; defaults to `10000`) | HTTP port bound by `tsync_app.py` |
| `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, `FIREBASE_APP_ID`, `FIREBASE_MEASUREMENT_ID` | Local, Render | Firebase Web SDK configuration injected into `login.html` and `register.html` via `inject_firebase_config` |
| `firebase-service-account.json` | Local (`etc/secrets/`), Render (`/etc/secrets/`) | Firebase Admin SDK private service account credentials (gitignored; never committed) |

---

## 9. Local Setup & Run Commands

### 1. Install Dependencies
```bash
python -m venv .venv
# Windows (PowerShell):
.\.venv\Scripts\Activate.ps1
# macOS / Linux:
# source .venv/bin/activate

pip install -r requirements.txt
```

### 2. Configure Environment & Secrets
```bash
# Copy .env.example to .env and fill in your MongoDB and Cloudinary values
cp .env.example .env

# Place your Firebase Admin service account JSON at:
# etc/secrets/firebase-service-account.json
```

### 3. Run Locally
* **Windows (uses `threading` async mode):**
  ```bash
  python -c "from tsync_app import app, socketio; socketio.run(app, host='127.0.0.1', port=10000, allow_unsafe_werkzeug=True)"
  ```
* **Linux / Production (uses `gevent` async mode):**
  ```bash
  python tsync_app.py
  ```
  *(Or with Gunicorn/Gevent on Render, e.g. `gunicorn --worker-class geventwebsocket.gunicorn.workers.GeventWebSocketWorker -w 1 tsync_app:app`)*

---

## 10. Changelog / Last Updated

| Date | Change Summary | Files Touched |
| :--- | :--- | :--- |
| **2026-12-26** | Removed hardcoded Firebase Web config from templates and moved `FIREBASE_*` settings to environment variables | `tsync_app.py`, `templates/login.html`, `templates/register.html`, `.env.example`, `PROJECT_DETAILS.md` |
| **2026-12-26** | Created `PROJECT_DETAILS.md` and `AGENTS.md` with automatic documentation maintenance rule | `PROJECT_DETAILS.md`, `AGENTS.md` |
| **2026-12-25** | Added public landing page at `/` with live client-side AES preview and 5-module explorer | `templates/landing.html`, `static/css/landing.css`, `templates/base.html`, `tsync_app.py` |
| **2026-12-25** | Updated `.gitignore` to exclude `.env*`, Firebase credentials, and local environments; pushed E2EE productivity, Planner, Friend Requests, and Firebase Auth updates | `.gitignore`, `tsync_app.py`, `templates/*`, `static/*`, `requirements.txt` |
