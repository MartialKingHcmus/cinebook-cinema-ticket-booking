# Cinebook Web SPA (`apps/web`)

Ứng dụng giao diện người dùng (Single-Page Application) của Cinebook, xây dựng bằng **React 19**, **Vite 7**, **React Router (Data Router)**, **TanStack Query**, **React Hook Form + Zod** và **Tailwind CSS 4**.

## Cấu trúc thư mục

```text
apps/web/src/
├── app/            # AppProviders, route-config, AppShell, BackofficeShell, navigation, theme-provider
├── components/     # Shared UI primitives (button, fields, table, overlay, confirm-dialog, async-state)
├── features/       # Các module nghiệp vụ độc lập (public entry qua index.js)
│   ├── admin-bookings/   booking-lookup/   combos/          pricing/     seat-layout/
│   ├── admin-users/      bookings(booking)/ movies/          profile/     showtimes/
│   ├── auth/             cinemas/          payment-result/  reports/     staff-check-in/
│   └── tickets/                                             rooms/
├── lib/            # API client (timeout, abort, single-flight refresh) và hàm định dạng
└── styles/         # 40 semantic design tokens (98 cặp tương phản WCAG AA) & stylesheet
```

_(Thư mục đặt vé là `src/features/booking/`; mỗi feature giữ ranh giới riêng và được đăng ký tại `src/app/route-config.jsx`.)_

## Cây route chính (`src/app/route-config.jsx`)

- **`AppShell` (Public / Customer / Guest):**
  - Khám phá & đặt vé: `/`, `/movies`, `/movies/:movieId`, `/showtimes`, `/showtimes/:showtimeId/seats`, `/checkout`, `/payment/mock`, `/payment/result`.
  - Tra cứu & vé điện tử: `/bookings`, `/bookings/:bookingCode`, `/tickets/:ticketCode`.
  - Tài khoản & Google OIDC: `/login`, `/register`, `/auth/google/complete`, `/verify-email`, `/resend-verification`, `/forgot-password`, `/reset-password`, `/profile`, `/change-password`, `/account/bookings`.
- **`BackofficeShell` (có `RequireAuth` & phân quyền vai trò):**
  - `/admin/*`: `users`, `movies`, `genres`, `showtimes`, `bookings`, `reports` và các trang quản trị rạp/phòng/ghế/giá/combo.
  - `/manager/*`: `showtimes`, `bookings`, `reports` (giới hạn theo cụm được phân công).
  - `/staff/*`: `check-ins`, `showtimes/:showtimeId/attendees` (soát vé QR & danh sách khán giả).

Các route nặng đều dùng **lazy loading** kèm `HydrateFallback` và `RouteError` để giữ dung lượng tải ban đầu gọn nhẹ (`< 250 KB` gzip theo ngưỡng đề bài).

## Chiến lược quản lý State

| Loại State              | Giải pháp sử dụng                   | Quy ước trong Cinebook                                                                                            |
| ----------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Server state**        | TanStack Query                      | Danh sách phim, lịch chiếu, sơ đồ ghế, báo cáo, `google-capabilities`                                             |
| **URL state**           | React Router Search Params / Params | Bộ lọc có thể chia sẻ link (`page`, `q`, `showtimeId`, `bookingCode`, `paymentId`)                                |
| **Shared client state** | Context + `useReducer`              | `AuthProvider`, `BookingProvider` (Flux `bookingReducer` đồng bộ SeatMap ↔ Checkout), `ThemeProvider`             |
| **Local state**         | `useState` / React Hook Form        | Input đang nhập, trạng thái dialog, upload ảnh QR                                                                 |
| **Token bảo mật**       | RAM + Cookie `HttpOnly`             | **Không lưu access token vào `localStorage`/`sessionStorage`**; đồng bộ đa tab qua Web Locks + `BroadcastChannel` |

## Biến môi trường

Vite đưa các biến `VITE_*` vào mã trình duyệt khi build. Không đặt khóa bí mật trong các biến này. Sau khi thay đổi, khởi động lại Vite hoặc build lại image Web.

| Biến                                | Mặc định                       | Cách dùng                                                                                                |
| ----------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`                 | `http://localhost:3001/api/v1` | Dùng địa chỉ này khi chạy local. Khi proxy cùng origin chuyển tiếp API đến Core, đặt rõ `/api/v1`.       |
| `VITE_SEAT_AVAILABILITY_WS_ENABLED` | `false`                        | Bật trên Web và đặt `ENABLE_TV4_SEAT_AVAILABILITY_WS=true` trên Core để nhận cập nhật ghế qua WebSocket. |
| `VITE_WS_BASE_URL`                  | Trống                          | Khi trống, lấy host từ URL API. Chỉ định riêng nếu WebSocket dùng host khác.                             |

[API client](src/lib/api-client.js) gọi Core. [SeatMap](src/features/booking/seat-availability-ws.js) mở kết nối tới `/ws/v1/showtimes/:showtimeId/seats` qua `ws` hoặc `wss`. Với HTTPS, proxy cần hỗ trợ nâng cấp kết nối WebSocket. Xem [tham số build](../../infra/docker/web.Dockerfile) và [Compose](../../compose.yaml).

## Lệnh phát triển và kiểm thử

Chạy từ **thư mục gốc repository**:

```bash
npm run dev:web                         # Chạy Vite dev server (localhost:5173)
npm test -w @cinebook/web               # Chạy bộ test Vitest + React Testing Library
npm run test:coverage -w @cinebook/web  # Kiểm tra độ bao phủ (ngưỡng >= 60% lines)
npm run build -w @cinebook/web          # Build production SPA
```

## Tài liệu liên quan

- [Hướng dẫn kiểm thử UI.8 Chrome CDP](verification/README.md)
- [Quy tắc giao diện & frontend](../../docs/08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md)
- [Báo cáo Lighthouse, bảo mật & coverage](../../docs/reports/testing-security-lighthouse-evidence.md)
