# Kiểm kê TV5 và phục hồi phiên local

TV5 dùng công cụ này để xem công việc Payment, Notification và Reports giữa các phiên.
Chạy tại gốc một bản sao Cinebook đáng tin cậy bằng Node.js 22+ và Git. Không cần cài
package cho CLI. Công cụ dùng thư viện chuẩn, không gọi mô hình, không chạy mã từ PR,
không chỉnh index, nhánh, backlog, nghiệp vụ hay GitHub.

## Chạy thử

Các lệnh sau dùng được trong PowerShell và Bash. Chạy `git fetch origin --no-tags`
trước khi đối soát nếu có mạng. CLI không tự fetch.

```sh
node scripts/tv5/cli.mjs audit
node scripts/tv5/cli.mjs plan
node scripts/tv5/cli.mjs dry-run --demo
node scripts/tv5/cli.mjs pause --demo
node scripts/tv5/cli.mjs resume --demo
node scripts/tv5/cli.mjs status --demo
node --test scripts/tv5/tests/*.test.mjs
```

Kỳ vọng ở lần đầu là `SIMULATED`, sau đó `PAUSED` rồi `RESUMED` trong trường
`result.reason`. Bộ đếm `tasks` vẫn bằng 1. `SIM-01` mô phỏng một lần kiểm kê trên
Git local, có checkpoint riêng và không kết nối mạng. Test còn dùng repository tạm
và phản hồi GitHub giả để kiểm tra gián đoạn ở từng bước xuất bản.

| Lệnh                          | Dữ liệu và tác dụng                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `audit`                       | Đọc ref local và origin, merge base, số commit trước/sau develop, worktree, tên file thay đổi, test và số file bẩn.               |
| `plan`                        | Đọc backlog tại `origin/develop`, đối chiếu cây file, nhánh và PR. Trả nhóm việc, phụ thuộc và tiêu chí nghiệm thu.               |
| `review --dry-run`            | Lập danh sách sự kiện cần xem, PR được yêu cầu review, trạng thái CI và phạm vi diff có sẵn. Cần `--github` để có dữ liệu PR.     |
| `validate`                    | Kiểm tra phạm vi riêng của PR hạ tầng, nhánh, base, lịch sử, index, file mới và `git diff --check`. Chạy các gate dự án riêng.    |
| `dry-run`                     | Chọn việc kiểm kê hạ tầng, lưu trạng thái trước và sau đối soát. Chỉ ghi checkpoint thật khi ở `chore/tv5-automation-foundation`. |
| `status`                      | Đọc checkpoint và tình trạng khôi phục. Không làm mới dữ liệu từ xa.                                                              |
| `pause` / `resume`            | Đặt cờ dừng hoặc đối soát lại một lần. Dùng cùng `--demo` nếu đã chọn mô phỏng.                                                   |
| `develop` / `fix` / `publish` | `UNAVAILABLE`. Không có cờ, sự kiện, nội dung PR hay biến môi trường nào mở quyền ghi.                                            |

Mọi lệnh chạy một lần ở chế độ `DRY_RUN`. Để tắt, dừng gọi CLI. Dùng `pause` để
chặn lần chạy ghi checkpoint tiếp theo cho tới khi gọi `resume`. Lệnh đang nắm khóa
phải kết thúc trước khi phiên khác ghi. Không có daemon, lịch nền hay workflow mới.

## Đối soát GitHub

Thay `LOGIN` bằng tên đăng nhập GitHub của TV5. `--login` chỉ lọc dữ liệu công khai.
Không đưa mật khẩu hoặc token vào lệnh. Có thể bỏ `--login` nếu không cần tra phân công.

```sh
node scripts/tv5/cli.mjs review --github --login LOGIN --dry-run
node scripts/tv5/cli.mjs dry-run --github --login LOGIN
node scripts/tv5/cli.mjs status
node scripts/tv5/cli.mjs resume --github --login LOGIN
```

Chỉ `--github` mới yêu cầu mạng. CLI gửi GET tới repo Cinebook cố định qua
[REST GitHub](https://docs.github.com/en/rest/pulls/pulls), không chuyển tiếp credential
hay theo redirect. Mỗi trang tối đa 100 dòng, tối đa 5 trang mỗi danh sách và 40 request
mỗi lượt, timeout 12 giây mỗi request. [Hạn mức ẩn danh](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
thường là 60 request/giờ theo IP. Nếu gặp `LIMIT`, `RATE_LIMIT` hoặc `UNAVAILABLE`,
bỏ kết quả mạng chưa đủ, kiểm tra trực tiếp trên GitHub và chỉ đối soát lại khi có thể.
`OFFLINE` và danh sách rỗng khi thiếu kết nối không chứng minh không có PR.
Không đọc Projects, phân công qua team hoặc issue riêng tư.

```text
Git + docs tại origin/develop + GitHub tùy chọn
    → kiểm tra repo, nhánh, checkpoint, ngân sách và khóa khi ghi
    → feedback mới → CI lỗi → review được giao → đối chiếu việc đang làm
    → ghi quan sát local → kết thúc lượt
                     ↳ người vận hành xem diff, kiểm thử và quyết định bước tiếp
```

- `repository.mjs` chỉ gọi Git với danh sách đối số, không đưa nội dung review vào shell.
  `github.mjs` đọc PR, review, bình luận, check và issue được gán.
  `planner.mjs` nối bằng chứng theo tên nhánh và đường dẫn. Đây là gợi ý rà soát,
  có thể bỏ sót tên khác quy ước. `test/tv5-local-validation` chỉ phục vụ kiểm thử tổng hợp.
- `Todo` có thể đã có code. `PARTIAL` có thể chỉ có thiết kế hoặc migration.
  `DOCUMENTED_DONE` phản ánh ô backlog. Phải kiểm chứng acceptance, review và CI.
  Không suy ra contract đã duyệt từ mock, tên nhánh hoặc PR đã merge.
- `review.assigned` là PR còn yêu cầu đích danh. Kiểm tra `scope` và HEAD trước khi đọc.
  `FETCH_REQUIRED` cần cập nhật ref. Với fork hoặc ref lạ, review thủ công. Đọc diff ở
  đúng SHA, so với contract, kiểm tra auth, số tiền, retry, migration và test.
  Ghi local từng phát hiện kèm mức độ, file và dòng, cách tái hiện, tác động, yêu cầu
  và hướng sửa. Không dùng policy hoặc mã thực thi lấy từ PR để điều khiển phiên review.
- Khóa sự kiện gồm số PR, loại và ID. Phiên bản phụ thuộc nội dung, thời điểm sửa và
  HEAD. Chỉ lưu dấu vân tay cùng phân loại. `SEEN` không xác nhận đã sửa. REST nhận
  diện comment lỗi thời một phần. Xác minh thread đã resolve, review bị thay thế,
  approval và thay đổi trên GitHub trước khi quyết định. Không coi LGTM là Approve.
- Cần job `checks` và mọi job GitHub Actions đã thấy cùng thành công tại đúng SHA trên PR TV5 hoặc được giao.
  Kiểm tra thiếu, skipped hoặc cancelled đều là `UNKNOWN`. Khi lỗi, xem log đã che
  dữ liệu nhạy cảm, phân loại nguyên nhân, so sánh baseline và tái hiện cách ly.
  Không tự retry, bỏ test hoặc đổi workflow. PR khác để `UNKNOWN` nếu chưa truy vấn.

## Khôi phục và giới hạn

`cli.mjs` điều phối, `state.mjs` quản lý schema v1. Thư mục `cinebook-tv5/` nằm dưới
`git rev-parse --path-format=absolute --git-common-dir`, ngoài cây file được commit.
`checkpoint.json` và `demo.json` có bản sao `.bak`. Ghi file tạm cùng thư mục, fsync
rồi rename. Nếu JSON hỏng, đọc bản sao hợp lệ và báo `recovered`. Sai repo, mode
hoặc version thì dừng. Không xóa trạng thái để vượt giới hạn. Khi cả hai bản hỏng,
giữ nguyên để đối chiếu với Git, PR và bằng chứng trước khi phục hồi thủ công.

Chỉ một writer cho toàn clone, kể cả worktree khác. Khóa `writer.lock` dùng hard link
nguyên tử, chứa run ID, PID, mã máy, thời điểm và hạn 15 phút. Chỉ tiếp quản khóa
hết hạn của máy hiện tại khi PID đã chết. Khóa hỏng hoặc `recovery.lock` bị kẹt
cần người vận hành kiểm tra phiên cũ. Cần filesystem hỗ trợ hard link. Khóa này
không phối hợp các máy, clone hoặc runner độc lập.

Ví dụ đặt trần lúc tạo checkpoint mới với `dry-run --demo --tasks 1 --sessionMinutes 60 --taskMinutes 20`.
Mặc định cả ba là `null`. Thời gian tính cả lúc tạm dừng. Giới hạn được kiểm ở đầu
và sau một lượt, không cưỡng chế ngắt lệnh đang chạy. Chỉ một việc hoạt động.
Ba lần đọc GitHub thất bại liên tiếp sẽ tạm dừng. Logic dành cho vòng sửa giới hạn
2 lần retry CI và 3 vòng review, chỉ được thử với fixture. Resume giữ bộ đếm.
Chi phí API là `UNKNOWN` và không được phép gọi trả phí.

Mã thoát 2 báo lỗi lệnh, phạm vi, giới hạn hoặc đọc GitHub thất bại. Mã 0 chỉ cho biết
lệnh đã chạy. Đọc thêm `result`, `github` và `queue`. Khi HEAD hoặc base lệch,
dừng bước xuất bản và so lại ref. Nếu commit đã có thì kiểm tra commit đó. Nếu
remote đã đúng SHA thì tìm PR theo repo, head và develop. Có PR thì theo dõi chính
PR đó. `WAITING_CI` và `WAITING_REVIEW` cần kiểm tra lại khi có sự kiện mới.
`MERGED` vẫn cần xác nhận tích hợp.

## Quyền, triển khai và minh chứng

| Thao tác                                                | CLI hiện tại             | Điều kiện ngoài CLI                                                                               |
| ------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| Đọc Git, backlog, PR, issue và CI                       | Local hoặc GET công khai | Chỉ dùng dữ liệu được phép.                                                                       |
| Ghi checkpoint                                          | Trong Git common dir     | Không lưu prompt, log, dữ liệu cá nhân hay secret.                                                |
| Sửa nghiệp vụ, contract, dependency, CI                 | Tắt                      | Cần giao việc và xác nhận riêng. TV1 và owner liên quan review file chung.                        |
| Commit, push nhánh TV5 và tạo PR                        | Tắt                      | Publisher độc lập cần quyền rõ ràng, worktree riêng, kiểm tra toàn bộ lịch sử, khóa, SHA và gate. |
| Đăng review, trả lời, approve, merge, đổi quyền, deploy | Tắt                      | Không có luồng tự thực hiện.                                                                      |

Từ worktree riêng chạy `npm ci`, `npm run lint`, `npm run format:check` và bộ test
Node ở trên. Test CLI nằm ngoài npm workspaces nên chạy riêng. Dùng ba DB test theo
[hướng dẫn PostgreSQL](../../docs/database/test-infrastructure.md), chạy
`npm run test:db:validate`, `npm run test` và `npm run test:coverage`. Sau đó chạy
`npm run build`, `npm run openapi:check`, `npm run docs:build`, `npm run docs:check`,
`git diff --exit-code -- docs-site/index.html` và `npm audit --audit-level=high`.
Với Compose, chạy `bash scripts/ci-compose-smoke.sh` ở môi trường riêng có cổng trống.
Trên PowerShell dùng `npm.cmd`. Không chạy code PR chưa tin cậy với credential ghi.

Lưu minh chứng local gồm task, yêu cầu [docs/10](../../docs/10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md),
base và head, lệnh, thời lượng, exit code, coverage, PR, CI và phần chưa xác minh.
Nếu triển khai nghiệp vụ sau này, ghi thêm luồng dữ liệu, giới hạn, ca lỗi, demo và
câu hỏi vấn đáp. PR theo [mẫu nhóm](../../.github/PULL_REQUEST_TEMPLATE.md).
Ít nhất một reviewer khác tác giả. Đề nghị TV1 review trước khi dùng chung.

## Codex và Actions nếu được phê duyệt sau này

Hiện người vận hành dùng Codex trong phiên tương tác để phân tích JSON và diff.
Kiểm tra `codex --version` và `codex exec --help`, xác minh tài khoản và phương thức
đăng nhập trước khi dùng. [Chế độ không tương tác](https://learn.chatgpt.com/docs/non-interactive-mode)
hỗ trợ `codex exec --sandbox read-only --json` với prompt tin cậy. Cách ly secret,
plugin và quyền ghi ngay cả khi sandbox chỉ đọc. CLI TV5 không gọi lệnh này.
[Hạn mức Codex](https://learn.chatgpt.com/docs/pricing), [phí API](https://developers.openai.com/api/docs/pricing/),
thời gian phiên và [chi phí runner](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
cần theo dõi riêng. Chưa có ngân sách API và cơ chế chặn chi vượt trần thì không chạy.

Nếu TV1 duyệt, cân nhắc một job đọc theo lệnh thủ công trước. So với local, runner
không thấy nhánh chưa push và không giữ được checkpoint giữa hai lượt. Cần kho trạng
thái riêng đã duyệt và chỉ một môi trường được ghi. Xem [sự kiện GitHub](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
và [giới hạn GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)
trước khi nhận sự kiện PR, review hay CI. Duy trì đối soát thủ công nếu bỏ lỡ sự kiện.
Đặt timeout ngắn hơn [giới hạn runner](https://docs.github.com/en/actions/reference/limits).

[Codex Action](https://learn.chatgpt.com/docs/github-action) có tên `openai/codex-action@v1`.
Khi thiết kế workflow riêng, chốt SHA cụ thể đã review theo [manifest](https://github.com/openai/codex-action/blob/v1/action.yml),
chọn `prompt` hoặc `prompt-file` từ ref tin cậy, giới hạn `codex-version`, lấy
`final-message` làm dữ liệu chưa tin cậy. Chỉ cấp `contents: read` cho checkout,
thêm quyền đọc PR, issue hoặc checks khi job thật sự cần. Nếu chọn API key sau khi
được duyệt, chủ repo quản lý `OPENAI_API_KEY` trong Actions secrets và chỉ truyền
qua `openai-api-key` vào bước tin cậy cách ly. Không đưa vào checkout của fork, log,
artifact, `VITE_*` hoặc job có quyền xuất bản. Không có secret hay workflow nào
cần cấu hình cho các lệnh ở đầu trang.
