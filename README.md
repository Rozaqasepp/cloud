# Mini Issue Tracker (Pelaporan Fasilitas)

Aplikasi web **3-tier stateless** untuk praktik *deployment* VPS dan pembuktian arsitektur Cloud Computing.

- **Tier 1 (Edge & Reverse Proxy):** Cloudflare Free Tier (`*.qzz.io`) + Caddy (`app.<domain>` & `cdn.<domain>`)
- **Tier 2 (Stateless Compute):** Node.js (Express + EJS + CSS/JS mandiri tanpa bundler) dalam container `app` (`mem_limit: 256m`) via `compose.app.yml`
- **Tier 3 (Persistent Data & Storage):** PostgreSQL 16 + RustFS (S3-compatible Object Storage) dengan *named volumes* via `compose.data.yml`
- **CI/CD:** GitHub Actions (`npm test` → build & push ke `ghcr.io` → deploy via SSH ke VPS)

---

## 1. Pengujian Lokal (Tanpa VPS)

```bash
npm install
npm test
```

---

## 2. Setup Domain `qzz.io` & Cloudflare Free Tier

1. Di **Cloudflare Dashboard**, pilih **Add a site** lalu masukkan subdomain penuh DigitalPlat kamu (misalnya `namamu.qzz.io`), pilih **Free Plan**.
2. Salin 2 *nameserver* dari Cloudflare, lalu buka **DigitalPlat FreeDomain Dashboard** (`dash.domain.digitalplat.org`) dan ganti *nameserver* domainmu ke *nameserver* Cloudflare.
3. Di **Cloudflare → DNS**, tambahkan 2 **A Record** (status **Proxied / Orange Cloud**) mengarah ke IP publik VPS:
   - `app` → `<IP_VPS>` (`app.namamu.qzz.io`)
   - `cdn` → `<IP_VPS>` (`cdn.namamu.qzz.io`)
4. Di **Cloudflare → SSL/TLS → Overview**, pilih mode **Full (strict)**.
5. Di **Cloudflare → SSL/TLS → Origin Server**, klik **Create Certificate** untuk membuat *Cloudflare Origin Certificate* (15 tahun), lalu simpan sertifikat sebagai `origin.pem` dan kunci privat sebagai `origin.key`.

---

## 3. Provisioning Awal VPS (Ubuntu 24.04 LTS + Docker + Webmin)

> Saat menyewa VPS, **jangan** pilih paket instalasi aplikasi otomatis (seperti OpenLiteSpeed/cPanel/Virtualmin LAMP) agar port `80` dan `443` tetap bebas untuk Caddy.

Jalankan perintah berikut via SSH di VPS:

```bash
# 1. Update OS & aktifkan swap file 1 GB (pengaman VPS)
sudo apt-get update && sudo apt-get upgrade -y
sudo fallocate -l 1G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

# 2. Instal Docker Engine & Docker Compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"

# 3. (Opsional) Instal Webmin standalone (port 10000 saja, tanpa web server bentrok)
curl -o webmin-setup-repo.sh https://raw.githubusercontent.com/webmin/webmin/master/webmin-setup-repo.sh
sudo sh webmin-setup-repo.sh --force
sudo apt-get install -y --install-recommends webmin

# 4. Atur firewall UFW
# Penting: Aplikasi mempercayai header CF-Connecting-IP untuk rate limiting.
# Untuk mencegah spoofing IP atau akses langsung ke origin VPS, batasi port 80/443 hanya dari rentang IP Cloudflare:
# https://www.cloudflare.com/ips/ (atau aktifkan Authenticated Origin Pulls di Cloudflare + Caddy).
sudo ufw allow 22/tcp
for ip in $(curl -fsSL https://www.cloudflare.com/ips-v4) $(curl -fsSL https://www.cloudflare.com/ips-v6); do
  sudo ufw allow from "$ip" to any port 80,443 proto tcp
done
# Opsional: batasi port Webmin 10000 hanya dari IP kamu atau gunakan SSH tunnel
sudo ufw allow 10000/tcp
sudo ufw --force enable
```

---

## 4. Inisialisasi Tier 3 (`compose.data.yml`) & Sertifikat di VPS

Buat direktori `/opt/issue-tracker` di VPS (login ulang dulu agar grup `docker` aktif):

```bash
sudo mkdir -p /opt/issue-tracker/certs
sudo chown -R "$USER":"$USER" /opt/issue-tracker
cd /opt/issue-tracker
```

1. Simpan `origin.pem` dan `origin.key` dari Cloudflare ke `/opt/issue-tracker/certs/origin.pem` dan `/opt/issue-tracker/certs/origin.key`.
2. Salin `.env.example` menjadi `/opt/issue-tracker/.env` lalu isi semua nilainya (`APP_DOMAIN`, `APP_IMAGE=ghcr.io/rozaqasepp/cloud:latest`, `POSTGRES_PASSWORD`, `DATABASE_URL`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `ADMIN_PASSWORD`, `COOKIE_SECRET`). *(Opsional: tambahkan `TURNSTILE_SITE_KEY` & `TURNSTILE_SECRET_KEY` dari Cloudflare Dashboard → Turnstile untuk mengaktifkan verifikasi anti-bot pada formulir pelaporan publik).*
3. Salin `compose.data.yml` ke `/opt/issue-tracker/compose.data.yml`, lalu jalankan network & Tier 3:

```bash
docker network create tracker_net
docker compose -f compose.data.yml up -d
```

---

## 5. Konfigurasi GitHub Secrets untuk CI/CD

Di GitHub repo → **Settings → Secrets and variables → Actions**, tambahkan *Repository Secrets* berikut:

| Secret | Nilai |
| --- | --- |
| `VPS_HOST` | IP publik VPS |
| `VPS_PORT` | `22` (atau port SSH VPS) |
| `VPS_USER` | Username SSH (mis. `ubuntu` atau user non-root dengan akses docker) |
| `VPS_SSH_KEY` | Private key SSH untuk login ke VPS |
| `APP_DOMAIN` | Subdomain utama, mis. `namamu.qzz.io` |
| `GHCR_TOKEN` | *(Opsional)* GitHub PAT `read:packages` jika package GHCR diset private |

Setiap kali kamu melakukan `git push origin main`, GitHub Actions akan menjalankan `npm test`, membangun image ke `ghcr.io`, menyalin `compose.app.yml` + `Caddyfile` ke `/opt/issue-tracker/`, dan me-restart `app` + `caddy` secara otomatis tanpa menimpa `.env` maupun `compose.data.yml`.

---

## 6. Skenario Pembuktian

1. **Akses Langsung dari Ponsel:** Buka `https://app.<domain>.qzz.io`, isi form pelaporan beserta 1 foto (≤ 2 MB), dan cek endpoint `https://app.<domain>.qzz.io/health`.
2. **Verifikasi Object Storage:** Klik kanan pada foto laporan di halaman utama → pilih *Open image in new tab* → pastikan URL berasal dari `https://cdn.<domain>.qzz.io/issues/...` (dilayani langsung dari RustFS via Caddy).
3. **Uji Stateless Compute:** Masuk ke `/admin`, lalu di terminal VPS jalankan:
   ```bash
   cd /opt/issue-tracker
   docker compose -f compose.app.yml down && docker compose -f compose.app.yml up -d
   ```
   Refresh browser: semua laporan, foto, dan sesi login admin tetap utuh karena database & storage berada di `compose.data.yml` serta cookie admin bersifat *stateless*.
4. **Cek Efisiensi Server:** Jalankan di terminal VPS:
   ```bash
   docker stats --no-stream
   free -h
   ```
