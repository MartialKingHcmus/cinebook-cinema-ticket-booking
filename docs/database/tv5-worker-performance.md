# DB-PERF-01 · Hàng đợi webhook và SMTP của TV5

> **EXT-01, đề xuất riêng ngoài MVP.** P05 thêm provider cho giao dịch Payment sau P04. Số liệu hàng đợi dưới đây được đo trước P05 và không đánh giá hiệu năng VNPAY.

## Quyết định đề xuất

Thêm hai B-tree riêng phần trên `next_retry_at`. P04 chỉ chứa các delivery `PENDING` của Payment. N05 chỉ chứa các email `QUEUED` của Notification. Mỗi index chiếm 40 KiB khi vừa tạo trên 1.000 dòng chờ trong 50.000 dòng. PK và unique hiện có phục vụ tra cứu theo ID hoặc chống trùng, không sắp xếp theo lịch thử lại.

Giữ nguyên truy vấn của worker, điều kiện cấp lease và kiểm tra thời hạn bằng đồng hồ DB. Chi phí cập nhật thời gian thử lại tăng vì PostgreSQL phải cập nhật cả index. Cần TV1 duyệt trước khi merge.

## Đo lại

Chạy từ root sau `npm ci`. Dùng PostgreSQL 17 trên loopback với hai database test riêng `cinebook_payment_test` và `cinebook_notification_test`, schema public không có bảng. Đặt `PAYMENT_TEST_DATABASE_URL` và `NOTIFICATION_TEST_DATABASE_URL` theo [hướng dẫn môi trường test](test-infrastructure.md).

```sh
node scripts/tv5-worker-perf.mjs
```

Script tạo và thu dọn schema riêng cho mỗi lượt. File `.generated/tv5-perf.json` lưu SQL, các mẫu, plan JSON của lần ở trung vị và thời gian chạy đồng thời. Mỗi bảng có 49.000 dòng kết thúc, 500 việc đến hạn, 500 việc hẹn tương lai. Với ca rảnh, dời cả 1.000 việc sang tương lai. Chạy `VACUUM ANALYZE` trước hai ca. PostgreSQL chạy local trong Docker, dữ liệu tổng hợp. Hai lượt độc lập dùng cùng quy tắc sinh, cùng phân bố và thứ tự đo trước rồi sau, có dao động do cache và tải máy.

Mỗi câu lệnh chạy trong giao dịch riêng rồi rollback. Dùng `EXPLAIN (ANALYZE, BUFFERS, WAL, FORMAT JSON)`, bỏ hai lượt làm nóng rồi lấy trung vị bảy lần. Số đo SQL không gồm thời gian lập kế hoạch, mạng hoặc commit.

## Truy vấn lấy việc

```sql
SELECT * FROM webhook_deliveries
WHERE status = 'PENDING' AND next_retry_at <= clock_timestamp()
ORDER BY next_retry_at LIMIT 1 FOR UPDATE SKIP LOCKED;

SELECT * FROM notification_messages
WHERE status = 'QUEUED' AND next_retry_at <= clock_timestamp()
ORDER BY next_retry_at LIMIT 1 FOR UPDATE SKIP LOCKED;
```

Mỗi dòng dưới đây ghi thời gian trước → sau theo ms. Buffer là tổng block hit và read ở nút gốc của lượt 2. WAL tính bằng byte ở lượt 2. Các thao tác ghi đo theo lô 100 dòng. DELETE chỉ áp dụng cho dòng đã kết thúc. UPDATE lease đổi thời điểm thử lại và số lần thử. UPDATE hoàn tất mô phỏng thành công, gồm xóa ciphertext email.

| Worker       | Thao tác              |    Lượt 1 (ms) |   Lượt 2 (ms) |      Buffer |             WAL |
| ------------ | --------------------- | -------------: | ------------: | ----------: | --------------: |
| payment      | Lấy việc              |  6.034 → 0.215 | 6.074 → 0.172 |     819 → 5 |         54 → 54 |
| payment      | Không có việc đến hạn |  5.671 → 0.635 | 5.368 → 0.778 |   863 → 394 |           0 → 0 |
| payment      | INSERT                |   7.982 → 9.66 | 8.791 → 8.545 |   721 → 907 |   32064 → 38421 |
| payment      | UPDATE lease          |  1.852 → 3.445 | 1.934 → 3.037 |  912 → 1746 |   23273 → 45782 |
| payment      | UPDATE hoàn tất       |  3.066 → 2.955 |  2.817 → 2.85 | 1544 → 1542 |   40059 → 40000 |
| payment      | DELETE                |   0.49 → 0.511 | 0.507 → 0.473 |   266 → 266 |     5400 → 5400 |
| notification | Lấy việc              | 10.261 → 0.139 | 9.969 → 0.132 |    1659 → 5 |         54 → 54 |
| notification | Không có việc đến hạn |  9.021 → 1.129 | 8.819 → 0.666 |  2071 → 131 |           0 → 0 |
| notification | INSERT                |   10.8 → 9.741 | 8.245 → 9.283 |   628 → 831 | 112962 → 119418 |
| notification | UPDATE lease          |  5.717 → 7.989 | 4.066 → 4.786 | 1623 → 1823 | 124661 → 131059 |
| notification | UPDATE hoàn tất       |    5.582 → 4.2 | 3.615 → 3.855 | 1642 → 1615 |   54397 → 54409 |
| notification | DELETE                |  9.756 → 6.821 | 5.995 → 7.376 |   369 → 369 |     5400 → 5400 |

### Plan rút gọn của lượt 2

```text
payment due   trước: Limit → LockRows → Sort → Seq Scan
    sau: Limit → LockRows → Index Scan webhook_deliveries_due_idx
payment idle   trước: Limit → LockRows → Sort → Seq Scan
    sau: Limit → LockRows → Index Scan webhook_deliveries_due_idx
payment insert   cả hai: ModifyTable → Subquery Scan → Function Scan
payment lease   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan webhook_deliveries_pkey
payment complete   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan webhook_deliveries_pkey
payment purge   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan webhook_deliveries_pkey
notification due   trước: Limit → LockRows → Sort → Seq Scan
    sau: Limit → LockRows → Index Scan notification_messages_due_idx
notification idle   trước: Limit → LockRows → Sort → Seq Scan
    sau: Limit → LockRows → Index Scan notification_messages_due_idx
notification insert   cả hai: ModifyTable → Subquery Scan → Function Scan
notification lease   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan notification_messages_pkey
notification complete   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan notification_messages_pkey
notification purge   cả hai: ModifyTable → Bitmap Heap Scan → Bitmap Index Scan notification_messages_pkey
```

Khi không có việc đến hạn, PostgreSQL vẫn có thể phải lọc toàn bộ phần đang chờ vì `clock_timestamp()` thay đổi trong câu lệnh. Lợi ích có thể giảm khi tỷ lệ bản ghi chờ cao hơn.

## Bốn worker đồng thời

Script kiểm tra pool có bốn phiên PostgreSQL riêng rồi chạy bốn vòng lặp song song gọi trực tiếp `claimDelivery` hoặc `claimEmail`. Mỗi đợt nhận 4 × 20 việc, có commit. Bảng ghi trung vị 5 đợt theo ms, không đo gửi HTTP hoặc SMTP. Cả hai lượt và cả hai cấu hình đều nhận đủ 400 ID riêng biệt mỗi hàng đợi.

| Worker       | Lượt 1 trước → sau | Lượt 2 trước → sau |
| ------------ | -----------------: | -----------------: |
| payment      |      435.6 → 248.1 |      397.9 → 258.7 |
| notification |      764.8 → 578.5 |      611.8 → 402.3 |

## Migration và rollback

- Payment P04, `202612260001_index_webhook_deliveries_due.js`, tạo `webhook_deliveries_due_idx` sau P03.
- Notification N05, `202612260002_index_notification_messages_due.js`, tạo `notification_messages_due_idx` sau N04.
- Trên từng bảng 50.000 dòng, kiểm tra index xuất hiện sau up, biến mất sau down và xuất hiện lại sau up. Rollback từng migration chỉ gỡ index của nó. Test GOV.2 kiểm tra thêm ledger, quyền sở hữu và chạy lại trên PostgreSQL 17.
- Dùng CREATE INDEX trong transaction của Knex. Trong lúc tạo có thể chặn ghi vào bảng tương ứng, nên chọn cửa sổ ít tải. Chưa đo với quy mô production hoặc tổng tải của nhiều service.
