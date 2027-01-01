# Design Document: Mini Issue Tracker (Pelaporan Fasilitas)

**Date:** 2027-01-01
**Status:** Draft (Pending Builder Check & User Approval)
**Source Context:** [rancangan.txt](../../../rancangan.txt)

---

## 1. Intent & Why

Proyek ini adalah aplikasi web **Mini Issue Tracker (Pelaporan Fasilitas)** untuk memenuhi **UAS Cloud Computing**. Tujuannya bukan membangun aplikasi yang kompleks secara fitur, melainkan membuktikan praktik arsitektur *cloud* 3-tier yang *stateless* pada lapisan komputasi, hemat *resource*, otomatis di-*deploy* dari GitHub, dan dapat didemonstrasikan langsung di hadapan dosen melalui 4 skenario uji nyata:

1. Akses publik via HTTPS dari ponsel ke domain sendiri (`*.qzz.io`) di balik Cloudflare.
2. Pemisahan *storage* objek (URL gambar berasal dari subdomain Object Storage, bukan folder lokal container aplikasi).
3. Komputasi *stateless* (container aplikasi dapat dimatikan dan dijalankan ulang tanpa kehilangan data, foto, maupun sesi admin).
4. Efisiensi konsumsi CPU dan RAM saat dipantau via `docker stats` dan `free -h`.

---

## 2. Goals, Non-Goals, & Anti-Goals

### Goals
- Menyediakan 4 fitur inti sesuai [rancangan.txt](../../../rancangan.txt):
  1. **Formulir Pelaporan Publik:** Judul, deskripsi singkat, lokasi, dan unggah 1 foto bukti (maksimal 2 MB).
  2. **Daftar Laporan & Status:** Daftar laporan terbaru beserta foto dari Object Storage dan status (*Menunggu* → *Diproses* → *Selesai*).
  3. **Panel Admin Sederhana:** Login memakai 1 akun admin dari `.env` (sesi *stateless*) untuk mengubah status atau menghapus laporan.
  4. **Endpoint `/health`:** Mengembalikan status JSON server, koneksi database, dan koneksi Object Storage.
- Memisahkan infrastruktur menjadi 2 file Docker Compose (`compose.data.yml` untuk Tier 3 persisten dan `compose.app.yml` untuk Tier 1–2) di 1 VPS.
- Mengotomatiskan build dan deploy aplikasi dari GitHub ke VPS menggunakan **GitHub Actions + GitHub Container Registry (GHCR)**.
- Berjalan 100% gratis untuk layanan tambahan (memanfaatkan domain DigitalPlat `*.qzz.io` + Cloudflare Free Tier, tanpa kartu kredit/debit).

### Non-Goals
- Sistem multi-user, registrasi pengguna, peran/RBAC kompleks, atau OAuth.
- Notifikasi email/WhatsApp, komentar laporan, atau riwayat audit perubahan status.
- Build *frontend* modern (SPA React/Vite/Next.js) yang memerlukan *bundler* berat.
- Otomasi *backup* off-site terenkripsi di luar VPS (proyek hanya ditargetkan aktif untuk evaluasi 1 bulan).

### Anti-Goals
- Menyimpan file foto unggahan di *filesystem* container aplikasi (`/uploads`).
- Menyimpan sesi login admin di memori proses Node.js (akan menghapus sesi saat uji *restart* container).
- Memasang panel atau *stack* yang menguasai port `80`/`443` di host VPS (seperti cPanel, Virtualmin LAMP/LEMP, atau OpenLiteSpeed).
- Menggunakan image `minio/minio` (karena edisi Community sudah dihentikan dan diarsipkan).

---

## 3. Constraints

- **VPS:** 1 unit VPS sewaan 1 bulan (2 vCPU, RAM 2–4 GB, HDD 60 GB), OS **Ubuntu Server 24.04 LTS** minimal (atau Debian 12) dengan **Webmin standalone** (port `10000` saja) dan Docker Engine + Compose v2.
- **Syarat Dosen:** Deploy wajib bersumber dari **GitHub**.
- **Domain & Edge:** Subdomain `*.qzz.io` dari DigitalPlat yang didelegasikan ke **Cloudflare Free Tier**.
- **Anggaran Tambahan:** Rp0 di luar sewa VPS (tidak memakai layanan berbayar atau yang mewajibkan verifikasi kartu seperti Cloudflare R2 / AWS S3).

---

## 4. Approaches Considered

### Arsitektur 3-Tier
1. **Pendekatan 1 — Hybrid Stateless (VPS + Supabase Free Tier):**
   - VPS hanya menjalankan Caddy + 1 container aplikasi; PostgreSQL dan Object Storage ditaruh di Supabase Free Tier (500 MB DB, 1 GB Storage).
   - *Trade-off:* Pemisahan fisik Tier 3 nyata di luar VPS dan URL foto otomatis eksternal (`*.supabase.co`), tetapi bergantung pada batasan kuota serta aturan *auto-pause* setelah 1 minggu tidak aktif.
2. **Pendekatan 2 — Full Self-Hosted 3-Tier di 1 VPS *(Dipilih)*:**
   - Cloudflare Edge meneruskan trafik ke VPS yang menjalankan Caddy (Tier 1 Reverse Proxy), Container App (Tier 2), serta Container PostgreSQL + RustFS (Tier 3) dalam 2 file Compose terpisah.
   - *Alasan Dipilih:* Memaksimalkan kapasitas VPS 2 vCPU / 2–4 GB RAM / 60 GB HDD yang sudah disewa tanpa risiko *auto-pause* atau batas kuota eksternal, tetap memenuhi pemisahan logis 3-tier, dan tetap memungkinkan uji *stateless* container aplikasi secara bersih.

### Alur Deploy dari GitHub
- **Opsi A — GitHub Actions CI/CD → GHCR → SSH Deploy *(Dipilih)*:**
  - *Trade-off:* Butuh konfigurasi GitHub Secrets (`VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, dll.), tetapi memberikan bukti pipeline *deployment* otomatis yang jelas di tab GitHub Actions dan VPS tidak perlu menjalankan `docker build` sendiri.
- **Opsi B — `git pull` & Build Manual di VPS:** Lebih sederhana tanpa secrets, tetapi *deploy* dilakukan manual dan tidak menampakkan otomasi CI/CD.

### Stack Aplikasi
- **Node.js (Express + EJS + Tailwind/Pico CSS via CDN) *(Dipilih)*:** *Base image* Alpine ramping, SDK S3 & PostgreSQL matang, cepat selesai dalam 1–2 hari.
- Alternatif yang dipertimbangkan: Python (FastAPI + Jinja2, image `slim` lebih besar) dan PHP (Laravel, terlalu berat/kompleks untuk 4 fitur sederhana).

---

## 5. Architecture & Technical Design

### 5.1 Topologi Jaringan & Domain

```
Pengguna / Dosen (HTTPS)
   │
   ▼
Cloudflare Free Tier (*.qzz.io, Proxied / Orange Cloud, SSL: Full Strict)
   ├── app.<domain>.qzz.io ──▶ Caddy (:443, Origin Cert) ──▶ app:3000 (compose.app.yml)
   │                                                          ├── SQL ──▶ postgres:5432 (compose.data.yml)
   │                                                          └── S3  ──▶ rustfs:9000   (compose.data.yml)
   └── cdn.<domain>.qzz.io ──▶ Caddy (:443, Origin Cert) ──▶ rustfs:9000 (/issues/* GET/HEAD only)
```

- **Cloudflare DNS & SSL *(Keputusan Arsitektur)*:**
  - Dua A record proxied (Orange Cloud): `app.<domain>.qzz.io` dan `cdn.<domain>.qzz.io` menuju IP publik VPS.
  - Mode SSL Cloudflare diset **Full (strict)**.
- **TLS di Caddy *(Pilihan Builder/Arsitek — usulan)*:**
  - Menggunakan **Cloudflare Origin Certificate** (`/certs/origin.pem` dan `/certs/origin.key` di-mount *read-only* ke container Caddy). *Alasan:* Lebih sederhana daripada membangun custom `xcaddy` dengan plugin DNS Cloudflare dan bebas dari *redirect loop* maupun limit ACME.
- **Keamanan Endpoint S3 Publik (`cdn.<domain>`) *(Pilihan Arsitek — usulan)*:**
  - Caddy hanya meneruskan `GET` dan `HEAD` untuk path `/issues/*` menuju `rustfs:9000`. Request ke path lain atau metode tulis (`PUT`/`DELETE`/`POST`) pada `cdn.<domain>` ditolak dengan `403`/`404`, sehingga publik hanya bisa membaca file foto dan tidak dapat mengakses API S3 secara langsung.
  - Web Console RustFS (`9001`) tidak diekspos ke publik; hanya di-bind ke `127.0.0.1:9001` (dapat diakses via SSH tunnel bila diperlukan).
- **Webmin & Firewall VPS *(Pilihan Arsitek — usulan)*:**
  - Host Ubuntu 24.04 LTS minimal dilengkapi *swap file* 1 GB (pengaman tambahan) dan UFW firewall yang membuka port `22`, `80`, `443` (port `10000` Webmin dibatasi IP tertentu atau diakses via SSH tunnel bila tidak ingin terbuka ke publik).

### 5.2 Pemisahan Docker Compose (Stateless vs Persistent)

Kedua file Compose terhubung melalui satu *external Docker bridge network*: `tracker_net`.

1. **`compose.data.yml` (Tier 3 — Dijalankan sekali saat provisioning VPS, jarang disentuh):**
   - **`postgres`** (`postgres:16-alpine`): Menggunakan *named volume* `pg_data`, healthcheck `pg_isready`, tidak mengekspos port ke publik.
   - **`rustfs`** (`rustfs/rustfs:latest`): Menggunakan *named volume* `rustfs_data` untuk menghindari masalah *permission* UID `10001` pada *bind mount*. Port `9000` (S3 API) internal di `tracker_net`, port `9001` (Console) di-bind opsional ke `127.0.0.1:9001`.
2. **`compose.app.yml` (Tier 1 & 2 — Dikelola & di-restart saat deploy / demo stateless):**
   - **`caddy`** (`caddy:2-alpine`): Memakai port host `80:80` dan `443:443`, me-mount `Caddyfile` (read-only), `/certs` (read-only), serta volume `caddy_data` dan `caddy_config`.
   - **`app`** (`ghcr.io/<owner>/<repo>:latest`): Menjalankan server Express di port `3000` (internal `tracker_net` saja), batas memori `mem_limit: 256m` agar hemat dan terukur saat demo `docker stats`.

### 5.3 Skema Database (`PostgreSQL`)

Satu tabel utama `issues` yang diinisialisasi secara idempoten (`CREATE TABLE IF NOT EXISTS`) saat aplikasi *startup*:

| Kolom | Tipe | Keterangan |
| --- | --- | --- |
| `id` | `SERIAL PRIMARY KEY` | ID laporan berurutan |
| `title` | `VARCHAR(150) NOT NULL` | Judul singkat kendala |
| `description` | `TEXT NOT NULL` | Deskripsi kendala |
| `location` | `VARCHAR(150) NOT NULL` | Lokasi fasilitas |
| `photo_key` | `TEXT NOT NULL` | Object key di RustFS (format: `issues/<uuid>.<ext>`) |
| `status` | `VARCHAR(20) NOT NULL DEFAULT 'Menunggu'` | Constraint `CHECK (status IN ('Menunggu', 'Diproses', 'Selesai'))` |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | Waktu laporan dibuat |
| `updated_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | Waktu pembaruan status terakhir |

- **Penyajian URL Foto *(Pilihan Arsitek — usulan)*:** Aplikasi menyimpan `photo_key` (bukan URL penuh yang *hardcoded*) dan merender URL `<img src>` menggunakan env `PUBLIC_STORAGE_BASE_URL` (contoh: `https://cdn.<domain>.qzz.io`). Saat halaman di-render, browser memuat gambar langsung dari `https://cdn.<domain>.qzz.io/issues/<uuid>.<ext>`.

### 5.4 Fitur Aplikasi & Keamanan (`Node.js Express + EJS`)

- **UI Publik (`GET /`):**
  - Menampilkan daftar laporan terbaru (kartu berisi foto dari `cdn.<domain>`, judul, lokasi, deskripsi, *badge* status berwarna, dan waktu).
  - Menyediakan formulir pelaporan publik (atau tab/bagian formulir di halaman yang sama) menuju `POST /issues`.
  - Styling menggunakan **Pico.css atau Tailwind CSS via CDN** *(Pilihan Builder)* agar tanpa proses *build frontend*.
- **Upload Foto & Sanitasi (`POST /issues`):**
  - Menggunakan `multer` dengan `memoryStorage` dan batas `2 * 1024 * 1024` bytes (2 MB) — sekaligus menyetel batas ukuran body di Caddy (`request_body { max_size 3MB }`).
  - Memvalidasi *magic bytes* / tipe file nyata (hanya izinkan **JPEG, PNG, WebP**; tolak SVG/HTML untuk mencegah *Stored XSS* karena file disajikan publik).
  - Mengunggah ke RustFS via `@aws-sdk/client-s3` dengan `forcePathStyle: true` dan `region: "us-east-1"`.
  - Jika insert ke PostgreSQL gagal setelah upload S3 berhasil, aplikasi menghapus objek S3 yang baru diunggah agar tidak meninggalkan *orphan file*.
  - Saat startup aplikasi, memastikan bucket `issues` tersedia di RustFS dan memiliki *public read policy* (`s3:GetObject` untuk `arn:aws:s3:::issues/*`) secara idempoten.
- **Autentikasi Admin Stateless (`/admin/*`):**
  - Login dengan `ADMIN_USERNAME` dan `ADMIN_PASSWORD` dari `.env` (perbandingan aman waktu-konstan).
  - Setelah login sukses, server menerbitkan HTTP-only, `SameSite=Lax`, `Secure` (saat production) cookie bertanda tangan HMAC-SHA256 menggunakan `COOKIE_SECRET` dari `.env` dengan masa berlaku (mis. 12 jam).
  - Karena verifikasi cookie sepenuhnya berbasis tanda tangan kriptografis tanpa *in-memory session store*, sesi admin **tetap aktif** setelah `docker compose -f compose.app.yml down && up -d`.
  - Panel admin (`GET /admin`) memungkinkan pengubahan status (`Menunggu` → `Diproses` → `Selesai`) via `POST /admin/issues/:id/status` dan penghapusan laporan (`POST /admin/issues/:id/delete`, yang menghapus baris DB dan objek terkait di RustFS).
- **Rate Limiting:**
  - *Rate limit* dasar di Express (`express-rate-limit`) pada `POST /issues` dan `POST /admin/login` (memercayai header `CF-Connecting-IP` / `X-Forwarded-For` karena berada di belakang Cloudflare + Caddy) untuk mencegah spam saat presentasi publik.
- **Health Check (`GET /health`):**
  - Menjalankan `SELECT 1` ke PostgreSQL dan `HeadBucket` pada bucket `issues` di RustFS.
  - Mengembalikan status HTTP `200` dengan JSON `{ "status": "ok", "database": "connected", "storage": "connected", "uptimeSeconds": ... }` (atau HTTP `503` dengan `"status": "degraded"` jika salah satu gagal).

### 5.5 Pipeline CI/CD GitHub Actions (`Opsi A`)

1. **Trigger:** Setiap `push` ke branch `main` (kecuali perubahan dokumentasi saja jika diinginkan).
2. **Job 1 — Test & Build:**
   - Menjalankan `npm ci` dan *automated tests* (unit/route tests dengan *mock* DB & S3).
   - Login ke `ghcr.io` memakai `GITHUB_TOKEN`, lalu build `Dockerfile` (`node:22-alpine`, non-root user) dan push image `ghcr.io/<owner>/<repo>:latest` serta tag SHA commit.
3. **Job 2 — Deploy ke VPS:**
   - Menggunakan SSH ke VPS (via GitHub Secrets: `VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`, serta jika package GHCR dibuat *private*: token baca GHCR di VPS atau login di langkah deploy).
   - Menyalin/memperbarui `compose.app.yml` dan `Caddyfile` ke direktori proyek di VPS (mis. `/opt/issue-tracker/`), sementara `.env`, `compose.data.yml`, dan `/certs` tetap berada aman di VPS (tidak ditimpa dari repo).
   - Menjalankan `docker compose -f compose.app.yml pull app && docker compose -f compose.app.yml up -d app caddy` dan memverifikasi `curl -sf https://app.<domain>.qzz.io/health` mengembalikan HTTP `200`.

### 5.6 Variabel Lingkungan (`.env` di VPS, `.env.example` di Repo)

- `PORT=3000`
- `TRUST_PROXY=1`
- `APP_BASE_URL=https://app.<domain>.qzz.io`
- `PUBLIC_STORAGE_BASE_URL=https://cdn.<domain>.qzz.io`
- `DATABASE_URL=postgres://tracker:<password>@postgres:5432/issue_tracker`
- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` (dipakai `compose.data.yml`)
- `S3_ENDPOINT=http://rustfs:9000`
- `S3_REGION=us-east-1`
- `S3_BUCKET=issues`
- `S3_ACCESS_KEY`, `S3_SECRET_KEY` (dipakai `compose.data.yml` & `app`)
- `ADMIN_USERNAME`, `ADMIN_PASSWORD`
- `COOKIE_SECRET` (string acak panjang minimal 32 karakter)

---

## 6. Left to the Builder

Hal-hal berikut sengaja diserahkan kepada pelaksana (*builder*) saat menyusun *implementation plan*:
- Pemilihan spesifik **Pico.css** vs **Tailwind CSS (via Play CDN)** dan detail tata letak HTML/EJS agar bersih dan responsif di layar ponsel saat demo.
- Struktur folder internal Express (routes, services, middleware, views) dan detail implementasi uji otomatis (*unit/integration tests*).
- Penentuan apakah paket container di GHCR diset **public** (lebih sederhana karena VPS bisa `pull` tanpa token tambahan) atau **private** (butuh PAT `read:packages` saat `docker login ghcr.io`).
- Panduan *step-by-step* provisioning awal VPS (`runbook` instalasi Docker, UFW, Webmin opsional, penyalinan sertifikat Cloudflare Origin, dan inisialisasi `compose.data.yml` pertama kali) dalam `README.md`.
