# UI context và quy tắc Front-end cho Cinebook

> **UI.1 APPROVED; UI.2 DECISIONS APPROVED:** TV1 duyệt sáu nhóm UI.2 ngày 21/12/2026. DESIGN.md tại root là nguồn chuẩn design system; apps/web/AGENTS.md hướng dẫn agent frontend. TV1 đã xác nhận review đặc tả UI.2 và độc lập kiểm đủ 98 tổ hợp contrast; gate kỹ thuật tài liệu báo riêng; UI.3+, API/route contract và kiểm chứng sản phẩm giữ trạng thái riêng.

Tài liệu này là hợp đồng UI chung cho người và AI. Đọc cùng yêu cầu gốc và quy tắc 06. Mười quyết định hình ảnh UI.1 cùng SeatView cuối đã được TV1 APPROVED. Token/foundations/component states theo DESIGN.md đã được TV1 duyệt; app shell, API client, route và contract feature chưa được triển khai/duyệt vẫn theo trạng thái riêng; không tạo năm phong cách cho năm feature.

## 1. Trải nghiệm và phạm vi

- Sản phẩm cho chuỗi rạp tại Việt Nam; copy giao diện tiếng Việt có dấu, ngắn, dễ hiểu. Tiền hiển thị VND, thời gian theo `Asia/Ho_Chi_Minh`; dữ liệu API timestamp dùng ISO 8601/UTC theo contract.
- Luồng khách: khám phá phim → lọc/chọn suất → chọn ghế → combo → thông tin → xác nhận giá từ server → payment mock → vé/QR. Guest không bị buộc đăng ký. Tại mỗi bước có đường quay lại hợp lý và không làm mất thông tin còn hiệu lực.
- Luồng vận hành: admin cấu hình; manager quản lý đúng cụm và xem báo cáo; staff xem suất, quét/nhập mã check-in. UI chỉ hiển thị quyền phù hợp, API luôn kiểm tra lại.
- Trang khách mobile-first ở 360/768/1280 px; admin dùng tốt từ tablet. Không dùng layout khiến thông tin ghế/giá/đồng hồ giữ ghế bị che trên màn hình nhỏ.

## 2. Design system và UI ownership

- TV1 sở hữu `apps/web/src/app`, `routes`, `styles`, `lib` API client, `components/ui` (shadcn/ui đã copy vào repo), các token và app shell. Các TV sở hữu UI trong `features/<module>`. Thay token, layout shell, navigation, shared component hoặc cấu hình Tailwind phải có TV1 và feature bị ảnh hưởng review.
- Định nghĩa token ngữ nghĩa ở một nơi: `background`, `foreground`, `surface`, `muted`, `primary`, `destructive`, `border`, `focus`, cùng token trạng thái ghế `available`, `selected`, `held`, `booked`, `blocked`. Dùng token/Tailwind class có sẵn; không hardcode hex tùy tiện trong từng page. Tên token có thể điều chỉnh trong PR đầu tiên, nhưng không trộn nhiều bộ token.
- Chọn một thang spacing/type, icon set, radius, shadow và breakpoint chung; lưu lựa chọn vào `apps/web/src/styles` hoặc tài liệu design token khi code bắt đầu. Không dùng giá trị pixel tùy hứng nếu token đã có.
- Dùng component shadcn/ui theo cấu hình chung; feature component ở `features/<name>/components`, chỉ đưa vào shared khi có ít nhất hai feature thật sự dùng và API component đã ổn định. Không chỉnh trực tiếp component shared để sửa riêng một màn hình; thêm variant/prop hợp lý và review.
- Màu ghế phải đi kèm nhãn/chú giải và trạng thái truy cập được, không dùng màu làm dấu hiệu duy nhất. SeatMap hỗ trợ bàn phím, tên ghế/loại/giá/trạng thái được đọc rõ; ghế không thể chọn dùng `disabled` hoặc `aria-disabled` đúng ngữ nghĩa.

## 3. State, dữ liệu và route

| Loại state                            | Nơi lưu                                                      | Ví dụ                                                                                      |
| ------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Dữ liệu từ server                     | TanStack Query, key có đủ tham số; invalidation sau mutation | Phim, suất, giá, ghế đang giữ, booking, báo cáo.                                           |
| Filter/chọn tab có thể chia sẻ        | URL search params                                            | `q`, `cinemaId`, `date`, `format`, `page`.                                                 |
| State nhiều component trong một luồng | Context + `useReducer`, phạm vi provider nhỏ nhất            | Draft checkout: suất, ghế đã chọn, combo, bước hiện tại, contact guest; action tường minh. |
| Tương tác riêng component             | `useState`                                                   | Mở dialog, hover, input tạm chưa submit.                                                   |
| Auth access token                     | Bộ nhớ của auth provider (TV1)                               | Không ghi localStorage/sessionStorage; refresh tập trung.                                  |

- Draft checkout trong Context **không phải nguồn thật** cho ghế, giá hoặc thời hạn hold. Sau reload/đổi tab, refetch từ server và xử lý hold hết hạn/ghế bị chiếm. Không tạo nhiều Context toàn cục để thay TanStack Query.
- Route object, loader/action và route lồng nhau theo React Router Data Router. TV1 giữ root route; feature export route fragment qua public entry. Không để từng feature sửa trực tiếp một file route lớn. Route customer/admin/staff có layout phù hợp; guard chỉ để điều hướng UX.
- API đi qua client thống nhất: base URL, `requestId`/error normalization, timeout, credentials cho refresh, và một cơ chế refresh 401 chống gọi lặp. Feature không gọi `fetch` rải rác trong JSX, không tự tạo client auth mới.
- Zod schema form thống nhất với API contract; dùng react-hook-form. Mọi input có label, lỗi cạnh trường, trạng thái submitting và chặn double submit. Hiển thị lỗi server bằng thông điệp phù hợp, không lộ lỗi nội bộ.
- Sau mutation ảnh hưởng ghế/booking/payment, invalidation/refetch đúng query key. Payment result chỉ đọc trạng thái xác nhận từ Core; browser redirect hoặc query param `success` không đủ để xác nhận vé.

## 4. Component và trạng thái màn hình

- Page lắp feature components và quản lý route data; component nghiệp vụ không import sâu sang feature khác. Khi cần dùng dữ liệu/khả năng chung, tạo public export hoặc contract nhỏ và được hai owner review.
- Mỗi trang dữ liệu có loading, error có cách thử lại, empty state có hướng dẫn, success/feedback. Không để màn hình trắng hoặc hiển thị giá cũ khi request mới đang chạy.
- Với SeatMap: hiển thị sơ đồ từ TV2 và trạng thái từ TV4, phân biệt `selected` ở client với `HELD` ở server; poll mỗi 5 giây khi đang chọn ghế và tab hiển thị, refetch sau hold/release; hiển thị thời hạn giữ ghế và xử lý mất hold. Test cả trường hợp hai người chọn một ghế.
- Với dashboard/bảng: số liệu ghi rõ khoảng thời gian, đơn vị VND/% và trạng thái không có dữ liệu; dùng Recharts theo component chung, bảng phân trang/lọc theo contract.
- Với form và thông báo quan trọng: xác nhận trước hủy vé/đổi trạng thái không hoàn tác; toast không thay lỗi gần trường nhập; thông báo kết quả check-in rõ “hợp lệ/đã dùng/sai suất/đã hủy”.

## 5. Accessibility, hiệu năng và nghiệm thu

- HTML ngữ nghĩa, focus nhìn thấy được, thứ tự Tab hợp lý, nút thật cho thao tác, dialog có focus management, ảnh có `alt`; độ tương phản WCAG AA. Không dùng `div` làm nút khi có `button`.
- Trang khách kiểm tra ở 360, 768, 1280 px; admin từ 768 px. Poster có `loading="lazy"`, kích thước/aspect ratio cố định; route lazy; không tải chart/admin code vào bundle trang chủ.
- Dùng `Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })` và `Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', ... })` qua helper chung; không tự cộng 7 giờ hoặc format khác nhau từng feature.
- Trước PR UI: chụp ít nhất mobile và desktop (admin: tablet và desktop), kiểm tra keyboard, loading/error/empty, form validation, dữ liệu dài, email tiếng Việt, và luồng liên quan. Ghi ảnh/test trong PR. TV1 duy trì ví dụ app shell và token để agent có mẫu thực tế.

## 6. Quyết định UI.1 đã duyệt và lựa chọn triển khai còn mở

- Bảng màu/font UI.1 giữ nguyên; UI.2 đã chốt semantic token/pairs, theme, typography/foundations, states và accessibility trong DESIGN.md. Light current-hold là #514385; auditorium SeatView luôn tối. Đây là contract thiết kế, chưa áp vào runtime.
- Chính sách persist draft checkout, polling interval, thông báo khi hold hết hạn.
- Cấu trúc route/URL thực tế, Query key factory và response envelope sau khi API contract được duyệt.

UI.3 chuyển đổi token/component qua task và PR riêng do TV1 cùng owner review. Agent không tự tạo theme riêng trong feature; DESIGN.md là nguồn giá trị chuẩn, còn token runtime hiện có là baseline cần migration có kiểm soát.

## 7. Bản thiết kế điểm cắm UI chung của TV1 (Proposed; owner UI review)

Code hiện có: `apps/web/src/app/router.jsx` chỉ mount home, `providers.jsx` mới giữ access token trong memory, `lib/api-client.js` mới có fetch/error cơ bản. Các dòng dưới là **interface cần triển khai**, không mô tả tính năng đã chạy. TV1 giữ root route và token; TV2–TV5 export route fragment, không tự sửa `router.jsx` đồng thời.

| Route dự kiến                                                                                 | Layout/owner                                 | Guard UX                                           | Dữ liệu/công việc                                                                                                                              |
| --------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`, `/movies`, `/movies/:movieId`, `/showtimes`, `/cinemas`                                  | Customer/Public shell; TV3/TV2               | Public                                             | Search/filter trong URL; TanStack Query                                                                                                        |
| `/showtimes/:showtimeId/seats`, `/checkout`, `/bookings/:bookingCode`, `/tickets/:ticketCode` | Customer shell; TV4                          | Guest hoặc customer, owner proof trên API          | BookingContext + `useReducer` chỉ draft; refetch ghế/giá/hold                                                                                  |
| `/payment/mock`, `/payment/result`                                                            | Customer shell; TV5                          | Public theo booking code, Core API là nguồn status | Redirect không xác nhận vé                                                                                                                     |
| `/login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password`, `/profile`     | Auth/Customer shell; TV1                     | Profile cần auth                                   | Auth provider memory, RHF/Zod; nhân sự dùng register/verify như customer rồi admin gán quyền; xóa one-time token khỏi URL/history sau khi dùng |
| `/admin/*`                                                                                    | Admin layout; TV1 shell, TV2/TV3/TV1 feature | admin                                              | Config cinema/room/pricing/movie/user; API vẫn authorize                                                                                       |
| `/manager/showtimes`, `/manager/reports`                                                      | Manager layout; TV3/TV5                      | manager/admin                                      | Chọn cụm/rạp trong scope; URL filter                                                                                                           |
| `/admin/bookings`, `/manager/bookings`                                                        | Admin/Manager layout; TV4                    | admin toàn hệ thống, manager chỉ đọc trong cụm     | M04 TV1 đã chốt, contract chờ review. Lọc theo URL, DTO giới hạn, admin xác nhận trước hủy.                                                    |
| `/staff/check-ins`, `/staff/showtimes/:showtimeId/attendees`                                  | Staff layout; TV4                            | staff/manager/admin                                | Check-in QR; API kiểm cluster/time/ticket                                                                                                      |

**Route fragment:** mỗi `features/<module>/index.js` export `routes` (route objects) và public component/hook cần dùng; TV1 import một lần ở root router. Fragment chỉ khai báo relative path dưới layout đã giao, có `ErrorBoundary` hoặc dùng boundary chung, lazy load page. Không import file sâu qua feature khác. `admin`, `manager`, `staff` dùng layout và fallback 403 riêng; không coi guard là server authorization.

**API client mục tiêu:** `apiRequest(path, {method, body, signal, accessToken, idempotencyKey})` trả `data`/`meta`; chuẩn hóa lỗi `{status, code, details, requestId}`. Timeout bằng AbortController (đọc tối đa một lần retry nếu an toàn; mutation không tự retry trừ contract có idempotency). Một refresh promise dùng chung khi 401 để chống hai tab/component rotate cùng cookie; request replay tối đa một lần, logout/clear Query cache khi refresh thất bại. Refresh/logout gửi `credentials: include` và Origin do browser cấp; token access chỉ memory. TV1 triển khai trong `lib/api-client.js` và AuthProvider, TV khác chỉ dùng public API.

**Query key factory:** `['movies', {q, genreId, page}]`, `['showtimes', {cinemaId, date, format}]`, `['showtimeSeats', showtimeId]`, `['booking', bookingCode]`, `['myBookings', filters]`, `['reports', kind, filters]`; object params được normalize/sort để cùng URL cho cùng key. Mutation hold/booking/payment/check-in invalidates đúng seat map, booking, tickets, reports liên quan; không cache QR token trong persistent storage. Không polling toàn app: seat map chỉ polling khi trang mở, interval 5 giây khi ở màn hình chọn ghế và tab hiển thị, refetch sau hold/release. TV4/TV1 review cách tích hợp.

**Token tối thiểu đã có trong `styles/index.css`:** `background`, `foreground`, `surface`, `muted`, `primary`, `destructive`, `border`, `focus`, `seat-available/selected/held/booked/blocked`. Đây là snapshot runtime trước UI.3; migration sang DESIGN.md cần task riêng, không chứng minh palette/theme UI.2 đã có trong app. Shared UI đang có Button, AsyncState và RouteError; chỉ đưa component mới vào `components/ui` sau khi ≥2 feature dùng thật. React Hook Form + Zod cho form, lỗi gần input, label, trạng thái submit; mọi trang dữ liệu cần loading/error/empty. TV1 và owner UI review route tree, query keys, interval và layout trước khi coi đây là contract Accepted.

### UI.1 visual and artwork baseline — APPROVED

TV1 đã duyệt baseline hình ảnh UI.1 và phần tinh chỉnh SeatView cuối. Artwork phim hư cấu hiện dùng typography và hình CSS tự tạo. Chỉ thêm ảnh ngoài sau khi xác minh nguồn và quyền sử dụng. SeatView là phối cảnh 2.5D minh họa, không theo tỷ lệ; khán phòng luôn tối trong cả Dark và Light. Bảng quyết định và checklist nghiệm thu nằm trong UI Context v2.

Bàn giao prototype theo [hướng dẫn ZIP portable trong UI Context v2](UI_CONTEXT_V2_PROPOSED.md#prototype-zip-portable). Dùng tài liệu trong repository làm tham chiếu chung; nhận ZIP riêng từ TV1 và mở theo đường dẫn tương đối sau khi giải nén.
