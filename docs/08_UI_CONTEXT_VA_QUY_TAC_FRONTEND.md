# UI context và quy tắc Front-end cho Cinebook

Tài liệu này là hợp đồng làm UI chung cho người và AI. Đọc cùng yêu cầu gốc mục 1, 2.3, 3.3, 3.4 và quy tắc `06`. Các giá trị hình ảnh cụ thể (màu, font, bán kính) **chưa được chọn trong đề gốc**; nhóm chốt một lần ở token/style PR trước khi triển khai hàng loạt. Không tự tạo năm phong cách cho năm feature.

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

| Loại state | Nơi lưu | Ví dụ |
|---|---|---|
| Dữ liệu từ server | TanStack Query, key có đủ tham số; invalidation sau mutation | Phim, suất, giá, ghế đang giữ, booking, báo cáo. |
| Filter/chọn tab có thể chia sẻ | URL search params | `q`, `cinemaId`, `date`, `format`, `page`. |
| State nhiều component trong một luồng | Context + `useReducer`, phạm vi provider nhỏ nhất | Draft checkout: suất, ghế đã chọn, combo, bước hiện tại, contact guest; action tường minh. |
| Tương tác riêng component | `useState` | Mở dialog, hover, input tạm chưa submit. |
| Auth access token | Bộ nhớ của auth provider (TV1) | Không ghi localStorage/sessionStorage; refresh tập trung. |

- Draft checkout trong Context **không phải nguồn thật** cho ghế, giá hoặc thời hạn hold. Sau reload/đổi tab, refetch từ server và xử lý hold hết hạn/ghế bị chiếm. Không tạo nhiều Context toàn cục để thay TanStack Query.
- Route object, loader/action và route lồng nhau theo React Router Data Router. TV1 giữ root route; feature export route fragment qua public entry. Không để từng feature sửa trực tiếp một file route lớn. Route customer/admin/staff có layout phù hợp; guard chỉ để điều hướng UX.
- API đi qua client thống nhất: base URL, `requestId`/error normalization, timeout, credentials cho refresh, và một cơ chế refresh 401 chống gọi lặp. Feature không gọi `fetch` rải rác trong JSX, không tự tạo client auth mới.
- Zod schema form thống nhất với API contract; dùng react-hook-form. Mọi input có label, lỗi cạnh trường, trạng thái submitting và chặn double submit. Hiển thị lỗi server bằng thông điệp phù hợp, không lộ lỗi nội bộ.
- Sau mutation ảnh hưởng ghế/booking/payment, invalidation/refetch đúng query key. Payment result chỉ đọc trạng thái xác nhận từ Core; browser redirect hoặc query param `success` không đủ để xác nhận vé.

## 4. Component và trạng thái màn hình

- Page lắp feature components và quản lý route data; component nghiệp vụ không import sâu sang feature khác. Khi cần dùng dữ liệu/khả năng chung, tạo public export hoặc contract nhỏ và được hai owner review.
- Mỗi trang dữ liệu có loading, error có cách thử lại, empty state có hướng dẫn, success/feedback. Không để màn hình trắng hoặc hiển thị giá cũ khi request mới đang chạy.
- Với SeatMap: hiển thị sơ đồ từ TV2 và trạng thái từ TV4, phân biệt `selected` ở client với `HELD` ở server; tự cập nhật bằng polling theo quyết định ADR; hiển thị thời hạn giữ ghế và xử lý mất hold. Test cả trường hợp hai người chọn một ghế.
- Với dashboard/bảng: số liệu ghi rõ khoảng thời gian, đơn vị VND/% và trạng thái không có dữ liệu; dùng Recharts theo component chung, bảng phân trang/lọc theo contract.
- Với form và thông báo quan trọng: xác nhận trước hủy vé/đổi trạng thái không hoàn tác; toast không thay lỗi gần trường nhập; thông báo kết quả check-in rõ “hợp lệ/đã dùng/sai suất/đã hủy”.

## 5. Accessibility, hiệu năng và nghiệm thu

- HTML ngữ nghĩa, focus nhìn thấy được, thứ tự Tab hợp lý, nút thật cho thao tác, dialog có focus management, ảnh có `alt`; độ tương phản WCAG AA. Không dùng `div` làm nút khi có `button`.
- Trang khách kiểm tra ở 360, 768, 1280 px; admin từ 768 px. Poster có `loading="lazy"`, kích thước/aspect ratio cố định; route lazy; không tải chart/admin code vào bundle trang chủ.
- Dùng `Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' })` và `Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', ... })` qua helper chung; không tự cộng 7 giờ hoặc format khác nhau từng feature.
- Trước PR UI: chụp ít nhất mobile và desktop (admin: tablet và desktop), kiểm tra keyboard, loading/error/empty, form validation, dữ liệu dài, email tiếng Việt, và luồng liên quan. Ghi ảnh/test trong PR. TV1 duy trì ví dụ app shell và token để agent có mẫu thực tế.

## 6. Những lựa chọn cần chốt khi có mã nguồn

- Màu thương hiệu, font, icon, token spacing/breakpoint và bản thiết kế tham chiếu nếu nhóm có.
- Chính sách persist draft checkout, polling interval, thông báo khi hold hết hạn.
- Cấu trúc route/URL thực tế, Query key factory và response envelope sau khi API contract được duyệt.

Cho đến khi chốt, agent dùng token và component chung đã có trong repo; nếu chưa có, triển khai tối thiểu trong phạm vi feature và nêu rõ giả định trong PR, không tạo theme toàn cục riêng.
