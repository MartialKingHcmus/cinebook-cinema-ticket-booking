# GOV.1 — PostgreSQL Provisioning & Access Control Foundation

Thư mục này triển khai nền tảng bootstrap PostgreSQL 17 dùng chung cho `core_db`, `payment_db` và `notification_db` (mốc **GOV.1** thuộc `DB-GOV-01`).

> **Trạng thái & Phạm vi GOV.1:** **DB-GOV-01 chưa Done**, **DB-SEC-01 chưa PASS**, và tài liệu governance vẫn chờ formal approval. GOV.1 chỉ áp dụng **harness-owned fresh bootstrap only** trên cluster PostgreSQL 17 ephemeral tự quản lý vòng đời; không chuyển đổi persistent volume đang có dữ liệu/bảng/Knex metadata. Các mốc tiếp theo tách riêng: **GOV.2** (credential split & runner `migration_meta`), **GOV.3** (startup `compose.yaml` & seed guard), **GOV.4** (ma trận DML/cột 37 bảng), **GOV.5** (full `DB-SEC-01` & backup/restore).

## 1. Cấu trúc tệp và trách nhiệm

| Tệp                     | Trách nhiệm                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles.js`           | Profile tĩnh 3 service (`Object.hasOwn`), `AUTHORIZED_DEV_TVS_BY_SERVICE` default-deny allowlist, `MAINTENANCE_DATABASES = ['postgres']`, validator DB/URL/synthetic dev và đặc tính role                                                                                                                                                                                                                                                                                                                                              |
| `disposable-cluster.js` | Harness ephemeral PG 17 (`persistent: true`), pin exact `embedded-postgres@17.12.0-beta.19` ở cả manifest lẫn `node_modules/embedded-postgres/package.json`, registry `WeakMap` gắn `trackedDbs`, tri-state `inspectProcessState`, và serialized active-callback shutdown (`endTrackedClientOnce`)                                                                                                                                                                                                                                     |
| `provision.js`          | Engine điều phối `provisionClusterGovernance` (authoritative), `provisionDatabaseGovernance` (delegate), `hardenMaintenanceDatabase` (`postgres`-only), kiểm tra kết nối idle (`SAVEPOINT` `25P01`) + trạng thái `txOutcome` trung thực (`COMMIT_OUTCOME_UNKNOWN`, `ROLLBACK_FAILED_UNKNOWN`, `BEGIN_FAILED`), bắt buộc `btree_gist` trên Core (`GOV_EXTENSION_POLICY_LOCKED`), `acquireBoundedCoordinatorLock` taint session khi outcome bất định, `assertSnapshotPostconditions` chính xác và `releaseCoordinatorLock` boolean check |
| `provision-cli.js`      | Parser CLI allowlist nghiêm ngặt, khóa `--skip-extension-check` (`GOV_EXTENSION_POLICY_LOCKED`), từ chối thực thi ngoài harness khi thiếu capability hợp lệ (`GOV_UNVERIFIED_CLUSTER`)                                                                                                                                                                                                                                                                                                                                                 |
| `provision.test.js`     | Unit tests + bộ regression PostgreSQL 17 (Round 3–4: caller TX, `BEGIN`/`ROLLBACK`/`COMMIT` faults, unknown process state, active-callback close, combined cleanup failures, mandatory Core `btree_gist`, lock acquisition uncertainty, exact postconditions) + `GOV_REQUIRE_PG_TESTS=1` fail-closed                                                                                                                                                                                                                                   |

## 2. Owned Resource Capability & Exclusive Connection Lifecycle (`H01`, `H03`, `M02`)

- **Owned Database Inventory (`H03`):** `issueCapability(databases, { allowPostgresMaintenance })` chỉ chấp nhận database có thật trong `trackedDbs` do chính harness tạo qua `createDatabase()`; từ chối `template0`, `template1`, `core_db` hay DB chưa sở hữu ngay tại thời điểm phát hành (`GOV_UNAUTHORIZED_DB`) lẫn lúc thực thi entrypoint (`verifyDisposableCapability`). `postgres` chỉ được mở khi đặt tường minh `allowPostgresMaintenance: true` (mặc định dùng `mode: 'coordinator'` chỉ đọc để giữ lock). Mọi plain object `{ verified: true }`, bản sao, cross-cluster capability (`system_identifier` khác), capability đã `close()` hoặc URL ngoài đều bị chặn. Threat model không bảo vệ trước mã độc đã nắm credential `SUPERUSER` DBA không giới hạn trên host.
- **Exclusive Connection Ownership & Transaction Outcomes (`GOV1-R4-H01`, `M03`):** Khóa advisory PostgreSQL có tính reentrant trên cùng session, nên `provisionClusterGovernance` và `hardenMaintenanceDatabase` giữ khóa **độc quyền trong tiến trình Node** (`ACTIVE_CLIENT_OWNERS`) trên mọi `pg.Client` tham gia (từ chối concurrent reuse bằng `GOV_CONNECTION_BUSY`). Trước mọi `BEGIN`, `assertDedicatedIdleConnection` thăm dò bằng `SAVEPOINT gov1_idle_tx_probe`: chỉ chấp nhận `SQLSTATE 25P01` (idle thuần); nếu gặp transaction mở hoặc aborted (`25P02`) do caller giữ, hàm từ chối `GOV_CALLER_TRANSACTION_ACTIVE`, giữ nguyên transaction của caller (không `COMMIT`/`ROLLBACK`) và taint kết nối. Vòng đời transaction phân tách rạch ròi `BEGIN_FAILED`, `CONFIRMED_ROLLED_BACK`, `ROLLBACK_FAILED_UNKNOWN`, `CONFIRMED_COMMITTED` và `COMMIT_OUTCOME_UNKNOWN`; `dbLocalRolledBack` chỉ `true` khi `ROLLBACK` xác nhận xong, và lỗi `COMMIT` không chạy `ROLLBACK` phía sau. Lỗi bất định khi acquire/unlock `pg_try_advisory_lock` hoặc `pg_advisory_unlock` lập tức taint session vào `TAINTED_CLIENTS` (`GOV_UNSAFE_CONNECTION`) mà không gọi `pg_advisory_unlock_all()`.
- **Active-Callback Shutdown & Complete Cleanup (`GOV1-R4-M02`):** `runWithTrackedClient` dùng `endTrackedClientOnce` để bảo đảm mỗi `pg.Client` chỉ gọi `client.end()` **một lần duy nhất** (đợi `connect()` settle và chờ grace timeout ngắn cho callback đang chạy rồi chia sẻ chung `entry.endPromise` giữa callback `finally` và `close()`). Chỉ gỡ khỏi `activeClients` sau khi `client.end()` thành công; khi cleanup client và stop PostgreSQL cùng lỗi, toàn bộ `cleanupErrors` và `recovery` metadata được bảo toàn đầy đủ mà không làm lộ credential hay URL kết nối.

## 3. Safe Shutdown, Coordinator Unlock & Mandatory Core Extension (`GOV1-R4-H02`, `H03`, `M04`)

- **Shutdown tuần tự & Fail-Closed Process State (`H02`):** Harness chạy `EmbeddedPostgres` với `persistent: true`. `close()` dùng chung `closePromise` idempotent. `inspectProcessState()` phân tách `'alive'`, `'exited'`, `'unknown'` và `'never_started'`: thiếu PID sau khi `startAttempted = true`, còn handle `ep.process`, `EPERM` hoặc lỗi OS ngoài `ESRCH` đều xếp vào `'unknown'` (tuyệt đối không coi là đã thoát). Thư mục `clusterDir` (đúng prefix `cinebook-gov1-ephem-` trong `os.tmpdir()`) chỉ bị xóa khi trạng thái xác nhận là `'exited'` hoặc `'never_started'`; mọi trường hợp khác giữ nguyên thư mục và trả `GOV_CLEANUP_FAILED` kèm `recovery` metadata (không kill theo port hay tên tiến trình chung). Test cleanup tuân thủ đúng quy tắc dừng và xác nhận exit trước khi xóa.
- **Coordinator Unlock & Trạng thái kết quả (`M04`):** `releaseCoordinatorLock()` kiểm tra boolean `pg_catalog.pg_advisory_unlock(...) === true` và lỗi query. Nếu unlock thất bại sau khi DB đã `COMMIT`, session bị taint và hàm ném `GOV_COORDINATOR_UNLOCK_FAILED` với `outcomeState: 'PROVISIONING_COMMITTED_UNLOCK_FAILED'` và danh sách `committedTargets` (phân biệt rõ **cluster serialization** với **cross-DB atomicity**: không báo rollback xuyên DB nếu target trước đã commit).

## 4. Chính sách Maintenance Database, Extension Bắt Buộc & Exact Pinning (`H03`, `M01`)

- **Maintenance Policy:** `MAINTENANCE_DATABASES = ['postgres']` chỉ áp khi có `explicitPostgresPolicy: true` / `hardenPostgresMaintenance: true`. **`template0`, `template1` và các DB không liên quan giữ nguyên hoàn toàn** (mở rộng hardening sang `template1` là quyết định riêng chờ TV1).
- **Mandatory Core Extension (`GOV1-R4-H03`):** `btree_gist` trên Core là **bắt buộc**; mọi đường bypass (`requireExtensions: false` trên direct/cluster API hoặc cờ `--skip-extension-check` trên CLI) bị từ chối fail-closed (`GOV_EXTENSION_POLICY_LOCKED`). Extension phải nằm trong `public`, `rolsuper = true` **và đúng `extowner = trustedDba`** ở cả preflight và `assertSnapshotPostconditions`; không tự cài, drop hay đổi ownership.
- **Exact Fixture Pinning (`GOV1-R4-M01`):** `validatePinnedEphemeralFixture()` chỉ chấp nhận phiên bản pin chính xác `APPROVED_EMBEDDED_POSTGRES_VERSION = '17.12.0-beta.19'` (từ chối `^`, `~`, `>=`, `*`, `latest`, JSON lỗi) **và** resolve `embedded-postgres/package.json` trên đĩa để xác minh version thực cài trùng khớp `17.12.0-beta.19`.
- **Exact Security Postconditions (`M03`):** Trước `COMMIT`, `assertSnapshotPostconditions()` xác minh đầy đủ: 7 thuộc tính role kỹ thuật & synthetic dev, chính xác từng cạnh membership + options (`INHERIT`, `SET`, `ADMIN`), DB `datdba` & ACL (không grant option), effective privileges của synthetic dev, owner & ACL của `public` & `migration_meta`, global & per-schema default ACL (`r, S, f, T, n`), và extension schema/owner.

## 5. Kiểm thử xác minh & Kế hoạch CI Pin Version Reproducible (`M01`, `M05`)

```powershell
# Unit-only (cảnh báo rõ chưa kiểm chứng PostgreSQL 17 security acceptance)
node --test infra/postgres/governance/provision.test.js

# Chế độ ép buộc security gate (FAIL khi thiếu fixture hợp lệ)
$env:GOV_REQUIRE_PG_TESTS = '1'
node --test infra/postgres/governance/provision.test.js

# Full PostgreSQL 17 security acceptance (chỉ hợp lệ khi chế độ bắt buộc PASS với fixture pin exact)
$env:GOV_REQUIRE_PG_TESTS = '1'
$env:GOV_EPHEMERAL_PG_PACKAGE_JSON = '<path-to-exact-pinned-17.12.0-beta.19-package.json>'
node --test infra/postgres/governance/provision.test.js
```

**Mandatory Linux Security CI (`gov1-security-gate` trong `.github/workflows/ci.yml`):**

- **Isolated fixture manifest + lockfile (không sửa `package-lock.json` gốc):**
  1. [ci-fixture/package.json](./ci-fixture/package.json) và [ci-fixture/package-lock.json](./ci-fixture/package-lock.json) pin chính xác `"embedded-postgres": "17.12.0-beta.19"` và `"@embedded-postgres/linux-x64": "17.12.0-beta.19"` với SHA-512 `integrity` cố định.
  2. Job `gov1-security-gate` (`ubuntu-24.04`, `timeout-minutes: 10`, không gắn service DB hay credential ngoài) copy fixture vào `${{ runner.temp }}/gov1-pg17`, cài bằng `npm ci --prefix "$FIXTURE_DIR" --no-audit --no-fund` (chạy postinstall `hydrate-symlinks.js` cho shared library Linux).
  3. Xác thực manifest, lockfile và `node_modules/{embedded-postgres,@embedded-postgres/linux-x64}/package.json` cùng bằng `17.12.0-beta.19`.
  4. Chạy `GOV_REQUIRE_PG_TESTS=1` với `--test-reporter=tap` và assert `tests >= 22`, `pass === tests`, `fail === 0`, `cancelled === 0`, `skipped === 0`, dọn `"$FIXTURE_DIR"` ở `if: always()`.

## 6. Default-deny TV/Service Authorization & Giới hạn Synthetic Login (PR #27 TV5)

- **Allowlist `AUTHORIZED_DEV_TVS_BY_SERVICE`:**
  - `core`: `tv2`, `tv3`, `tv4`, `tv5` (`tv5` chỉ giữ quyền đọc `core_db.roles` theo §3/§8).
  - `payment`: `tv5`.
  - `notification`: `tv5`.
  - `tv1`: từ chối truy cập DB trực tiếp trên cả ba database (`GOV_UNAUTHORIZED_DEV_SERVICE`) theo quyết định đã được TV1 phê duyệt (§3 không cấp trực tiếp quyền `R/I/U/D` thường ngày cho `tv1_dev`; quyền quản trị dùng login DBA riêng của TV1).
  - `tv2`, `tv3`, `tv4` bị từ chối trên `payment` và `notification` trước khi lấy coordinator lock hoặc sửa catalog/ACL (áp dụng đồng nhất cho provisioning, inspection và postconditions).
- **Giới hạn synthetic login của GOV.1 (không đổi kiến trúc personal login §2):** Trên shared dev, §2 vẫn giữ mô hình một login cá nhân (`tv5_dev`) thuộc nhiều group theo từng DB. Trong GOV.1, `detectRoleAndMembershipDrift` kiểm tra chặt từng service độc lập nên test fixture phải dùng các synthetic login riêng theo service (một login gắn hai group sẽ bị từ chối `GOV_MEMBERSHIP_DRIFT`). Việc hỗ trợ đa-group hợp lệ cho cùng một personal login sẽ được xem xét ở lớp quản trị shared-dev / GOV.4 mà không làm yếu kiểm tra drift của GOV.1.
