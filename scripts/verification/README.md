# Reproducible Verification Scripts

Các script trong thư mục này chạy trực tiếp từ repository (không phụ thuộc thư mục `scratch/`, không in secret/PII và không đè volume demo đang chạy), kiểm chứng trực tiếp stack Docker `cinebook-mvp-local` hoặc Docker Compose trên CI.

## 1. Initial JS/CSS Assets & So sánh HTTP CSR vs SSR (`/movies/:id` vs `/share/movies/:id`)

Không cần cài thêm dependency ngoài Node 22+:

```powershell
node scripts/verification/measure-csr-ssr-and-assets.mjs
```

## 2. `GOV-D10` Local Encrypted Backup & Isolated Restore Drill

Chạy đọc-only trên `core_db`, `payment_db`, `notification_db` và khôi phục kiểm chứng vào DB cô lập tạm (`gov1_<service>_<12hex>`), sau đó dọn sạch mà không ảnh hưởng volume demo đang chạy:

```powershell
wsl.exe -d Ubuntu -e bash -lc "cd /mnt/d/cinebook-tv1-docker-mvp && set -a && source .env && set +a && docker compose -p cinebook-mvp-local run --rm --no-deps -v /mnt/d/cinebook-tv1-docker-mvp/scripts/verification:/workspace/scripts/verification:ro db-governed-init node scripts/verification/gov-d10-backup-restore-drill.mjs"
```

## 3. Playwright 5 Luồng Nghiệp vụ Chính & Network Trace JS Ban đầu

Yêu cầu biến môi trường `CORE_SEED_DEMO_PASSWORD` trong shell hiện tại và gói `playwright` (cùng Chrome hệ thống qua `CHROME_EXECUTABLE_PATH` hoặc kênh `chrome` mặc định):

```powershell
npx --yes --package=playwright node scripts/verification/playwright-mvp-e2e.mjs
# Hoặc trên Ubuntu 24.04 CI / Linux với Chrome có sẵn:
# CHROME_EXECUTABLE_PATH=/usr/bin/google-chrome npx --yes --package=playwright node scripts/verification/playwright-mvp-e2e.mjs
```
