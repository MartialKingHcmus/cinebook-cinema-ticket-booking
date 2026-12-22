# UI Context v2 — UI.1 approved baseline và đề xuất tiếp theo

> **UI.1 DESIGN BASELINE — APPROVED bởi TV1 ngày 20/12/2026.** TV1 đã duyệt 10 quyết định UI.1 và phần tinh chỉnh SeatView cuối cùng tại §9. Baseline hình ảnh UI.1 được đóng băng. Nhận diện thương hiệu ngoài 10 quyết định này, đặc tả design system UI.2, triển khai frontend sản phẩm và rubric chất lượng vẫn PROPOSED. Tài liệu này ghi nhận quyết định thiết kế, không khẳng định đã triển khai production.

## Chỉ đạo TV1 · Midnight Cinema — Velvet Premiere: Champagne & Ice

**Các quyết định hình ảnh UI.1 đã APPROVED.** Hướng được duyệt là Midnight Cinema — Velvet Premiere: Champagne & Ice. Mặc định khách hàng dùng Dark, backoffice dùng Light; hỗ trợ Dark / Light / System. Phần triển khai semantic token và các mục còn ghi PROPOSED không thuộc phạm vi phê duyệt này. Mint/teal và các hướng A/B cũ chỉ còn là lịch sử UI.1.

| Brand anchor    | Giá trị | Vai trò                          |
| --------------- | ------- | -------------------------------- |
| Midnight Navy   | #090E17 | Không gian discovery             |
| Warm Ivory      | #F5F2EB | Nền Light                        |
| Velvet Burgundy | #4A1F2C | SeatView, nội dung nổi bật và vé |
| Glacier Blue    | #B8CDE2 | Thông tin phụ                    |
| Spotlight Gold  | #F5CF55 | CTA, ghế được chọn, tổng tiền    |

| Token đề xuất                            | Dark                                  | Light                                 |
| ---------------------------------------- | ------------------------------------- | ------------------------------------- |
| background / surface / elevated          | #090E17 / #141D2A / #202B3B           | #F5F2EB / #FFFFFF / #E9E4DA           |
| foreground / muted-foreground            | #F1F0EB / #A6AFBC                     | #17202C / #575D65                     |
| primary / primary-foreground             | #F5CF55 / #171207                     | #80510A / #FFFFFF                     |
| signature / signature-foreground         | #4A1F2C / #F5F2EB                     | #762B40 / #FFFFFF                     |
| secondary foreground / supporting accent | #B8CDE2 / #B8CDE2                     | #344C63 / #B8CDE2                     |
| border / border-interactive / focus      | #33434F / #758396 / #F5CF55           | #D7E2DA / #7D7467 / #80510A           |
| hover / active / disabled                | #263449 / #35445C / #34434B           | #F3EADE / #E9DAC6 / #E2E8E3           |
| success / warning / info / destructive   | #A0E0C2 / #F3D18E / #AFDBF3 / #FFB4AD | #175D45 / #734B08 / #245774 / #8B2826 |
| seat available / selected / current hold | #B8CDE2 / #F5CF55 / #E1BEFF           | #344C63 / #80510A / #514385           |
| seat held / booked / blocked             | #F3D18E / #C2CBD3 / #FFB4AD           | #734B08 / #4B5967 / #8B2826           |
| scrim / heat center / heat edge          | #090E17BB / #AC895C / #6F8DA9         | #090E17BB / #AC895C / #6F8DA9         |

Canonical: giữ `destructive` và `focus` từ runtime, map biến prototype `danger` và `ring` vào hai vai trò đó. Dùng viền dashed cho ghế đang xem. Dùng viền đôi cho VIP, hình nút dài và nhãn hai vị trí cho COUPLE; NORMAL dùng viền đơn. Heatmap minh họa đặc điểm góc nhìn qua vạch liền hoặc hai chấm ở ghế available; không dùng để xác định availability. Dùng violet riêng cho current hold. Ánh sáng trên ảnh hero dùng scrim và CTA vàng ở cả hai theme. Phải kiểm crop và contrast trên ảnh thật trước khi chốt.

### Contrast Champagne & Ice

| Cặp thực tế                    |    Dark |   Light |
| ------------------------------ | ------: | ------: |
| `text` / `bg`                  | 16.93:1 | 14.68:1 |
| `text` / `surface`             | 14.85:1 | 16.41:1 |
| `text` / `elevated`            | 12.52:1 | 12.95:1 |
| `muted` / `surface`            |  7.65:1 |  6.65:1 |
| `on-primary` / `primary`       | 12.38:1 |  6.78:1 |
| `control` / `surface`          |  4.39:1 |  4.60:1 |
| `control` / `elevated`         |  3.70:1 |  3.63:1 |
| `ring` / `surface`             | 11.25:1 |  6.78:1 |
| `signature-text` / `signature` | 12.33:1 |  9.59:1 |
| `secondary` / `surface`        | 10.39:1 |  8.90:1 |
| `text` / `hover`               | 11.02:1 | 13.78:1 |
| `text` / `active`              |  8.63:1 | 11.97:1 |
| `disabled-text` / `disabled`   |  6.31:1 |  4.95:1 |
| `danger` / `surface`           | 10.00:1 |  8.64:1 |
| `success` / `surface`          | 11.25:1 |  7.81:1 |
| `warning` / `surface`          | 11.56:1 |  7.67:1 |
| `info` / `surface`             | 11.50:1 |  7.81:1 |
| `available` / `surface`        | 10.39:1 |  8.90:1 |
| `on-primary` / `selected`      | 12.38:1 |  6.78:1 |
| `held` / `surface`             | 11.56:1 |  7.67:1 |
| `booked` / `surface`           | 10.31:1 |  7.18:1 |
| `blocked` / `surface`          | 10.00:1 |  8.64:1 |
| `current` / `surface`          | 10.50:1 |  8.43:1 |

Tỷ lệ tính bằng độ chói tương đối sRGB. Viền tương tác trên elevated đạt 3.70:1 Dark và 3.63:1 Light. Text trên ảnh được xem lại trong Chrome, chưa đo contrast từng pixel. Heatmap dùng vạch riêng và có nhãn; không dùng thay cho màu trạng thái. Không có kết luận WCAG toàn màn hình. Kiểm bằng screen reader, thiết bị chạm thực tế, độ sáng thấp và fixture layout lớn hơn vẫn cần review.

**Reference và nghiên cứu.** Đã đọc V3 HTML cục bộ: có các lựa chọn palette, viewport auditorium, minimap, luồng xem POV và combo. V3 là tài liệu tham chiếu, asset nhúng chưa được duyệt cho production. Ba ảnh stock là tư liệu lịch sử, không dùng trong màn hình hiện tại. Case studies [Village](https://www.significadigital.com/en/work/village-cinemas/) và [Emperor](https://noiseless-design.com/work/emperor-cinema-web-design/) củng cố thứ bậc phim → ghế → checkout. [Electric](https://www.superwire.co.uk/case_study/electric-cinema/) cho thấy nên giữ nhiều điểm vào lịch. [Garden](https://kateewilliamson.com/garden-cinema/) gợi ý lấy bản sắc từ rạp. [Moveek](https://www.konpo.studio/work/moveek) là tham khảo cho luồng mobile và vé. [Huashu](https://github.com/alchaincyf/huashu-design/blob/master/README.en.md) phân biệt lỗi có thể đo với nhận xét visual. Dùng các nguyên lý đó cho review rendered evidence; không cài hay chạy code tham chiếu. Các giới hạn về Filmagnet, Figma và bản thiết kế Aymen ở mục 9 vẫn áp dụng. Chưa có ảnh CGV trong thư mục references.

**Trải nghiệm.** Velvet Premiere đặt artwork chữ và tựa phim lên trước, bộ lọc lịch ở ngay dưới discovery. SeatView là phối cảnh 2.5D minh họa theo vị trí ghế, có preview hover/focus trên desktop và bottom sheet trên mobile. Desktop chia không gian khoảng 70/30. Mobile ưu tiên map lớn và summary riêng. Map có nhiều cụm ghế, lối đi, hàng lệch độ dài, pan, zoom, minimap, fit/reset và mở rộng. Preview độc lập với selection. Mobile mặc định xem trước rồi chọn; Quick Selection là tùy chọn. Vé dùng Burgundy/Ivory cùng QR SAMPLE, không chứa token hoặc PII. Be Vietnam Pro cho giao diện và Playfair Display cho tiêu đề đã được duyệt. SeatView cuối có khán phòng midnight tối, ghế velvet và ánh champagne/glacier dịu; không gian khán phòng luôn tối trong cả Dark và Light. SeatView không mô tả phòng thật theo tỷ lệ.

**Contract.** TV4 §2.2 cho tối đa 8 vị trí vật lý. COUPLE chọn/bỏ nguyên tử và tính giá nhóm một lần. Phân biệt trạng thái vật lý ACTIVE/INACTIVE với AVAILABLE/HELD/BOOKED/BLOCKED theo suất. Guest tiếp tục bằng hold token theo contract; lookup phải bảo vệ PII và QR thật chỉ do hệ thống phát hành. Giữ TTL 7 phút từ Core, replay không gia hạn. Core quyết định tổng VND và trả PRICE_CHANGED nếu khác giá xác nhận. Retry tạo payment theo idempotency contract, giữ trạng thái chờ khi kết quả chưa rõ. TV4 vẫn ghi 4 giây, docs/09 chốt 5 giây khi đang chọn ghế và tab hiển thị; TV1/TV4 cần đồng bộ. Combo đã nằm trong yêu cầu và contract TV2/TV4, nhưng prototype refinement hiện không thêm giỏ concession hoặc API.

**Bàn giao.** Nhận và mở gói theo [Prototype ZIP portable](#prototype-zip-portable). Preview local trên máy TV1 tại `D:/cinebook-ui-prototype/index.html`. UI.2 sẽ chốt `DESIGN.md` làm nguồn cho brand, theme, token, typography, layout, component, motion, accessibility, SeatView và nguyên tắc tránh giao diện khuôn mẫu. Thiết kế 3D là spike tương lai cần hình học rạp xác minh và đo hiệu năng. Chủ sở hữu màn hình tiếp tục theo mục 7.

Roadmap giữ nguyên thứ tự: UI.0 Research & UI Context → UI.1 Visual Exploration & Interactive Prototype → UI.2 Design System Finalization → UI.3 Frontend Foundation Implementation → UI.4 Customer & Backoffice App Shell → UI.5 UI Handoff → UI.6 Feature UI Development → UI.7 Integration & Quality Assurance. Rubric 85/100 ở mục 9 là mục tiêu đề xuất, chờ review thực tế.

## 1. Baseline và phạm vi

Worktree tại f30e8dc có React SPA, AppShell, route trang chủ, Button, AsyncState, RouteError, React Router Data Router, QueryClientProvider, AuthContext giữ access token trong memory, API client fetch cơ bản và token light. Có các dependency Lucide, React Hook Form, Zod, Recharts; chưa chứng minh có shared date picker, theme provider, auth refresh, các route và màn hình nghiệp vụ. Chỉ có Slot của Radix trong dependency, không mặc định mọi component shadcn đã được cài. Giữ các convention về ownership, format VND/UTC, route fragments và server state trong docs/08.

## 2. Nghiên cứu và giới hạn

Nghiên cứu nội dung công khai qua trang văn bản và metadata Figma; các điểm mạnh/yếu dưới đây là đánh giá cho bài toán Cinebook, không kết luận kiểm thử toàn diện từng trang. Các repo được đánh giá theo README/cấu trúc hiển thị; accessibility, responsive, giao diện runtime và chất lượng bảo trì cần kiểm tra thực tế trước khi tham khảo mã.

| Nguồn                                                                                                                                                                                    | Quan sát                                                                               | Điểm mạnh / hạn chế                                                                       | Học hỏi / tránh                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Everyman](https://www.everymancinema.com/)                                                                                                                                              | Chọn venue, Films, Coming Soon, có skip link                                           | Vào theo rạp dễ hiểu / trang có nhiều nội dung quảng bá                                   | Giữ chọn rạp và lối tắt bàn phím / hạn chế ưu đãi chen quy trình                        |
| [Picturehouse](https://www.picturehouses.com/)                                                                                                                                           | Bộ lọc cinemas, films, dates, times và CTA phim                                        | Nhiều cách bắt đầu / nhiều bộ chọn cạnh nhau có thể gây tải nhận thức                     | Cho chọn phim hoặc rạp trước / không bắt điền mọi trường                                |
| [A24](https://a24films.com/)                                                                                                                                                             | Danh mục in theaters và Buy Tickets                                                    | Dẫn phim tới hành động rõ / còn nội dung xem tại nhà                                      | Dùng tên phim và CTA đặt vé / không thêm chức năng streaming                            |
| [Letterboxd](https://letterboxd.com/)                                                                                                                                                    | Danh sách phim, tìm kiếm và film diary                                                 | Nội dung phim là trung tâm / reviews, ratings và diary khác phạm vi                       | Khám phá theo phim / không tạo rating giả                                               |
| [BFI](https://www.bfi.org.uk/)                                                                                                                                                           | What’s on, rạp và bài viết                                                             | Ngữ cảnh điện ảnh rõ / thông tin biên tập cạnh tranh việc đặt vé                          | Đưa lịch chiếu sớm / không bê nguyên trang tạp chí                                      |
| [MUBI](https://mubi.com/en/id)                                                                                                                                                           | Now Showing, film database và Notebook                                                 | Tuyển chọn có chủ đích / homepage tập trung đăng ký streaming                             | Chọn nội dung nổi bật có lý do / không copy luồng thuê bao                              |
| [Figma OTT](https://www.figma.com/design/jOYiQooNFoywGL6rzV63hy/OTT-Dark-Theme-Website-UI-Design-Template-for-Media-Streaming--Movies-and-TV---FREE-Editable----Community-?node-id=34-3) | Metadata cho thấy desktop 1920px, mobile 390px, navbar, dải ảnh, heading, card và tabs | Có tổ chức theo viewport / hero desktop chiếm nhiều chiều cao và template hướng streaming | Nghiên cứu hierarchy giữa ảnh và text / không chép layout, brand, subscription hay hình |
| [QuickBook](https://github.com/amansingh4012/QuickBook)                                                                                                                                  | README mô tả React/Vite, Zustand, Socket.io, thư mục frontend/backend, seat map; MIT   | Ranh giới frontend rõ / realtime và MySQL khác baseline                                   | Học tổ chức màn hình và hold / không thêm WebSocket hoặc đổi DB                         |
| [Ticket Booking System](https://github.com/Aditya-Sirsat/ticket-booking-system)                                                                                                          | README mô tả React SPA, Express/PostgreSQL, seat map, hold và QR                       | Có đủ luồng giao dịch / license và chi tiết state chưa xác minh                           | Review xử lý hold và retry / không sao chép mã khi chưa xác định license                |
| [showtime](https://github.com/kecioch/showtime)                                                                                                                                          | README mô tả React/Express, lịch, seat booking, ticket validation, MongoDB             | Luồng vận hành rộng / license và accessibility chưa xác minh                              | Học phân biệt booking với validation / không áp kiến trúc DB của dự án đó               |
| [shadcn/ui](https://github.com/shadcn-ui/ui)                                                                                                                                             | Thư viện các component có thể tùy chỉnh, mã công khai                                  | Có nguyên tắc composition / tích hợp và kiểm accessibility vẫn thuộc dự án                | Dùng các primitive phù hợp / không xem toàn bộ component như đã cài                     |
| [W3C contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)                                                                                                        | Ngưỡng chữ thường 4.5:1, chữ lớn 3:1                                                   | Có tiêu chí đo / màu chữ trên ảnh cần đo theo bối cảnh                                    | Kiểm từng cặp thực tế / không suy AA từ palette                                         |
| [W3C target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)                                                                                                  | Target 24×24 CSS px với ngoại lệ                                                       | Có ngưỡng tối thiểu / ghế dày đặc vẫn khó bấm                                             | Đề xuất target 44px khi khả thi và giải pháp chọn ghế thay thế                          |
| [Be Vietnam Pro](https://fonts.google.com/specimen/Be+Vietnam+Pro)                                                                                                                       | Trang specimen font                                                                    | Ứng viên typography Việt / chưa đo glyph, tải font và license thực tế trong build         | Thử tiếng Việt và fallback / không thêm font trước review                               |

CGV, Galaxy và Film at Lincoln Center không mở được qua công cụ; Figma Free Movie App bị từ chối quyền. Chưa xem thiết kế Movies List App, SaintStream, Filmagnet hoặc ảnh runtime thực tế. Tại UI.0, Figma OTT chỉ có metadata. UI.1 bổ sung quan sát ảnh desktop ở mục 9. GitHub shadcn license cần kiểm lại trước tái sử dụng. Những nguồn trên không cấp quyền dùng poster, hình hoặc logo.

## 3. So sánh định hướng

| Tiêu chí                   | A Cinematic Immersion                           | B Editorial Cinema                   | C Contemporary Premium                      |
| -------------------------- | ----------------------------------------------- | ------------------------------------ | ------------------------------------------- |
| Originality / visual focus | Tốt nếu art direction riêng / poster nổi bật    | Mạnh về chữ và bố cục / ảnh tiết chế | Dễ nhất quán / dễ giống giao diện phổ thông |
| Conversion                 | CTA và lịch rõ, cần kiểm ảnh không che nội dung | Nội dung đẹp, cần tránh nhiều bước   | Hành động dễ tìm                            |
| Accessibility / responsive | Cần kiểm text trên ảnh và theme                 | Đọc tốt nếu typography đủ lớn        | Thuận lợi, đặc biệt bảng vận hành           |
| 5 thành viên / maintenance | Khả thi với token và ví dụ chung                | Cần công biên tập                    | Khả thi nhất                                |
| Staff / Manager / Admin    | Dùng cùng token, layout dữ liệu sáng rõ         | Cần quy định bảng riêng              | Phù hợp bảng và form                        |

Đề xuất A làm nền, sử dụng nguyên tắc typography của B và tính rõ ràng khi vận hành của C. Đây là giả thuyết thiết kế, cần thử prototype và review với chủ module.

## 4. Theme và design tokens

### Palette thử nghiệm cũ · lịch sử UI.1

| Token prototype | Dark      | Light     |
| --------------- | --------- | --------- |
| `bg`            | `#101820` | `#f5f7f3` |
| `surface`       | `#19252e` | `#ffffff` |
| `elevated`      | `#22323c` | `#edf2ed` |
| `text`          | `#f0f4f3` | `#132e31` |
| `muted`         | `#a6b7bf` | `#4e6664` |
| `primary`       | `#72d5b5` | `#17665c` |
| `on-primary`    | `#10261f` | `#ffffff` |
| `secondary`     | `#d1ddd8` | `#284c48` |
| `spot`          | `#e7bf80` | `#795019` |
| `border`        | `#33434f` | `#d7e2da` |
| `control`       | `#82949d` | `#627b76` |
| `ring`          | `#72d5b5` | `#17665c` |
| `hover`         | `#2a3b45` | `#e1ede6` |
| `active`        | `#345048` | `#d6e8df` |
| `disabled`      | `#34434b` | `#e2e8e3` |
| `disabled-text` | `#c2cdd0` | `#4e6664` |
| `danger`        | `#ffb4ad` | `#8b2826` |
| `success`       | `#a0e0c2` | `#175d45` |
| `warning`       | `#f3d18e` | `#734b08` |
| `info`          | `#afdbf3` | `#245774` |
| `available`     | `#b4c5cc` | `#3f605a` |
| `selected`      | `#72d5b5` | `#17665c` |
| `held`          | `#f3d18e` | `#734b08` |
| `booked`        | `#c2cbd3` | `#4b5967` |
| `blocked`       | `#ffb4ad` | `#8b2826` |
| `current`       | `#bfb8ff` | `#514385` |

Tên chuẩn đề xuất giữ `destructive` và `focus` theo CSS hiện tại. Trong prototype, biến ngắn `--danger` và `--ring` ánh xạ vào đúng hai vai trò đó. Không phát hành thêm token đồng nghĩa. Ánh xạ `bg → background`, `text → foreground`, `elevated → surface-elevated`, `muted → muted-foreground`, `on-primary → primary-foreground`, `control → border-interactive`. Các biến trạng thái ghế trong prototype tương ứng `seat-available/selected/held/booked/blocked/current-hold`. Chọn ghế là state client, còn dấu «Bạn đang giữ» chỉ được suy ra từ hold của khách do server xác nhận trong sản phẩm thật.

### Contrast của palette mint/teal cũ

Tỷ lệ tính theo độ chói sRGB tương đối. Đọc theo thứ tự màu chữ/viền rồi màu nền. Chữ thường cần 4.5:1 và ranh giới điều khiển/focus cần 3:1 khi áp dụng. Viền trang trí chỉ phân chia bề mặt.

| Cặp token                    |    Dark |   Light |
| ---------------------------- | ------: | ------: |
| `text` / `bg`                | 16.14:1 | 13.32:1 |
| `text` / `surface`           | 14.08:1 | 14.36:1 |
| `text` / `elevated`          | 11.92:1 | 12.66:1 |
| `muted` / `surface`          |  7.54:1 |  6.16:1 |
| `on-primary` / `primary`     |  9.02:1 |  6.79:1 |
| `ring` / `bg`                | 10.14:1 |  6.30:1 |
| `ring` / `surface`           |  8.85:1 |  6.79:1 |
| `ring` / `elevated`          |  7.49:1 |  5.99:1 |
| `control` / `surface`        |  4.96:1 |  4.55:1 |
| `control` / `elevated`       |  4.20:1 |  4.01:1 |
| `border` / `surface`         |  1.53:1 |  1.33:1 |
| `secondary` / `surface`      | 11.18:1 |  9.47:1 |
| `danger` / `surface`         |  9.20:1 |  8.64:1 |
| `success` / `surface`        | 10.36:1 |  7.81:1 |
| `warning` / `surface`        | 10.64:1 |  7.67:1 |
| `info` / `surface`           | 10.59:1 |  7.81:1 |
| `text` / `hover`             | 10.46:1 | 11.93:1 |
| `text` / `active`            |  7.93:1 | 11.26:1 |
| `disabled-text` / `disabled` |  6.31:1 |  4.95:1 |
| `available` / `surface`      |  8.77:1 |  6.93:1 |
| `on-primary` / `selected`    |  9.02:1 |  6.79:1 |
| `held` / `disabled`          |  6.98:1 |  6.17:1 |
| `booked` / `disabled`        |  6.23:1 |  5.77:1 |
| `blocked` / `disabled`       |  6.04:1 |  6.95:1 |
| `current` / `disabled`       |  5.62:1 |  6.78:1 |
| `spot` / `bg`                | 10.36:1 |  6.55:1 |
| `available` / `elevated`     |  7.42:1 |  6.11:1 |

Hero dùng chữ sáng và lớp phủ tối ở cả hai theme. Kiểm bằng mắt trên ảnh được chọn và crop tại từng breakpoint là một phần của review. Các tỷ lệ trên là màu phẳng và không chứng nhận tương phản trên mọi điểm ảnh hoặc WCAG AA toàn màn hình.

### Theme behavior — PROPOSED

Mặc định Dark cho khách, Light cho backoffice và lựa chọn Dark / Light / System đã được APPROVED trong UI.1. Cách lưu preference, khởi tạo trước paint, xử lý storage bị chặn và chi tiết triển khai bên dưới vẫn PROPOSED đến khi UI.2 và frontend được review.

### Foundations — PROPOSED

Be Vietnam Pro cho nội dung giao diện và Playfair Display cho tiêu đề đã được APPROVED trong UI.1. Thang chữ, weight ngoài mẫu trực quan, cách tải font, spacing, grid, breakpoint, radius, elevation, motion và z-index bên dưới vẫn PROPOSED. Scale chữ 12/14/16/20/24/32/40 px, body 16px line-height 1.5. Spacing 4/8/12/16/24/32/48/64px. Grid 4 cột mobile, 8 tablet, 12 desktop, container tối đa 1200px; viewport kiểm 360/390/768/1024/1280/1440. Radius 4/8/12px; elevation phân lớp bằng bề mặt và shadow nhẹ; focus ring ≥3:1 và không bị che. Motion 120–200ms cho trạng thái, tôn trọng prefers-reduced-motion. Z-index đề xuất base 0, sticky 10, dropdown 20, drawer 30, dialog 40, toast 50; kiểm portal/focus.

## 5. Component contracts — PROPOSED

| Component                      | Visual và tương tác                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Button, input, select, search  | Một CTA chính theo context, disabled/loading rõ; label hiện diện, thông báo lỗi gắn aria-describedby; search không tự gọi API rải rác |
| Date picker, dialog, drawer    | Bàn phím, label ngày/giờ tiếng Việt, focus trap/return, Escape; drawer mobile không che nút đóng                                      |
| Tooltip, toast, tabs, dropdown | Tooltip không giữ thông tin duy nhất, toast không thay lỗi field; tabs có trạng thái và keyboard đúng semantic                        |
| Badge, showtime chip           | Nhãn trạng thái có text, chip có giờ/format và trạng thái khả dụng theo API; không tự suy số ghế                                      |
| Movie poster/card              | Tỉ lệ 2:3, title ngoài ảnh, crop có kiểm soát, một liên kết chính, fallback text khi mất ảnh                                          |
| Seat/legend                    | 2D theo dữ liệu hàng, cột, cặp và lối đi; nhãn vị trí, loại, giá và trạng thái; keyboard và target chạm; không dựa riêng vào màu      |
| Price summary/countdown        | Breakdown server, giá tạm đánh dấu tham khảo; đồng hồ dựa expiresAt, refetch khi quay lại hoặc hết hạn                                |
| Digital ticket                 | Tên phim, cụm/rạp/phòng, suất, ghế, mã đặt, trạng thái và QR do server; QR trên nền sáng, quiet zone nguyên vẹn                       |
| Table/pagination               | Header và sort có semantic, filter trên URL, scope theo API; mobile dùng trình bày lại hoặc cuộn có báo hiệu                          |
| Skeleton/empty/error           | Giữ kích thước tránh layout shift; empty nói cách tiếp tục, error có retry khi phù hợp, không hiện giá cũ là giá xác nhận             |

## 6. Trải nghiệm và wireframe

Dữ liệu minh họa chỉ thể hiện cấu trúc, không phải fixture hay giá trị API.

### Trang chủ — TV3, TV2 cung cấp rạp

```text
[Logo] [Phim] [Rạp & lịch chiếu]             [Tài khoản]
[Backdrop có quyền sử dụng] [Tên phim | thông tin có thật]
                            [Xem lịch chiếu]
[Đang chiếu]  [poster] [poster] [poster]
[Sắp chiếu]   [poster] [poster] [poster]
```

Hero có chiều cao vừa phải, CTA đưa đến lịch, không autoplay. Thiếu backdrop dùng surface và title; không tạo rating.

### Chi tiết phim — TV3

```text
[Poster] [Tên phim / thông tin từ contract]
         [Nội dung phim] [Chọn suất chiếu]
[Ngày] [Rạp] [Giờ / format → chọn]
```

### Showtime board — TV3, TV2

```text
[Phim hoặc rạp] [Cụm] [Ngày] [Định dạng]
Rạp A    10:00  13:30  18:00
Rạp B    Không có suất phù hợp
```

Chỉ hiển thị availability khi API có dữ liệu tương ứng. Chọn giờ dẫn đến seat map. Các bộ lọc có thể chia sẻ qua URL.

### Seat selection — TV4, TV2 layout, TV3 showtime

```text
[Tên phim · Rạp · Giờ]       [Còn giữ 06:32]
             MÀN CHIẾU
A      [A1] [A2]   lối đi   [A3] [A4]
B      [B1 + B2 ghế đôi]    [B3] [B4]
[Chú giải bằng màu + nhãn + ký hiệu]
[Ghế chọn · giá tham khảo]       [Tiếp tục]
```

Bố cục giữ hàng/cột/cặp/lối đi theo server. Mobile cho cuộn hoặc zoom vùng ghế mà không thay vị trí, summary gọn không che ghế. Keyboard cần thứ tự đọc có nghĩa, hướng dẫn khi lưới lớn và giải pháp chọn từ danh sách tương đương.

### Vé điện tử — TV4

```text
[Tên phim]          [QR rõ nền sáng]
[Rạp · phòng]
[Ngày giờ]          [Trạng thái vé]
[Ghế]               [Mã đặt chỗ]
```

QR và dữ liệu thật lấy qua API. Không đưa token vào log hoặc persistent cache. Kiểm quét thực tế với thiết bị mục tiêu sau triển khai.

### Quản trị dữ liệu — TV2/TV3/TV4/TV1 theo module

```text
[Điều hướng]  [Tên danh mục]       [Tạo mới nếu có quyền]
              [Tìm] [Lọc] [Trạng thái]
              [Bảng dữ liệu + thao tác trong scope]
              [Phân trang]
```

Tablet dùng bảng cuộn có đầu cột rõ; mobile có list tương đương nếu cần. Scope, quyền và lỗi từ server quyết định nội dung.

## 7. Screen contracts — PROPOSED

Quy tắc chung cho mọi dòng: implementation CHƯA CÓ tại baseline; loading skeleton ổn định, empty có bước tiếp theo, error có retry nếu an toàn; mobile xếp dọc, tablet/desktop mở rộng; HTML semantic, focus và label đầy đủ; API dưới đây là dependency draft, cần owner/consumer review.

| Screen / owner                       | Mục tiêu → primary action / hierarchy                  | Data, shared components và API dependency                                    |
| ------------------------------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Home + catalog / TV3                 | Tìm phim → xem lịch; feature → danh sách → filter      | Movie DTO, poster, search, tabs; TV3 movies/suggestions                      |
| Movie detail / TV3                   | Quyết định phim → chọn suất; thông tin → lịch          | Movie detail, showtime board; TV3 movies/showtimes                           |
| Cinema discovery / TV2 + TV3         | Tìm rạp → xem suất; cụm → rạp → lịch                   | Cinema, cluster, showtime; TV2 cinemas, TV3 showtimes                        |
| Showtime board / TV3                 | Tìm giờ phù hợp → chọn suất; filter → cụm/rạp → giờ    | Showtime, cinema, date/format; TV3 showtimes, TV2 cinema                     |
| Seat / TV4                           | Giữ ghế → tiếp tục; suất → map → summary               | Seat map, hold TTL, pricing; TV4 seats/seat-holds, TV2 pricing, TV3 showtime |
| Combo / TV4, TV2 data                | Chọn hoặc bỏ qua → checkout; danh sách → summary       | Combo/giá từ TV2, hold từ TV4; combo catalog, quote/booking                  |
| Checkout / TV4                       | Xác nhận liên hệ và giá → thanh toán; form → breakdown | Hold, quote, contact, booking; TV4 booking/hold và TV2 pricing               |
| Payment result / TV5                 | Biết kết quả → xem booking; trạng thái → hướng dẫn     | Booking do Core trả; TV4 booking status, TV5 payment mock                    |
| Ticket / TV4                         | Xem vé → xuất trình QR; phim/suất → QR → status        | Ticket/booking, QR; TV4 ticket API                                           |
| Booking history / TV1 + TV4          | Tìm đơn → xem chi tiết; filter → list                  | Auth user và booking page; TV1 auth, TV4 bookings                            |
| Auth/account / TV1                   | Đăng nhập/đăng ký/verify/reset hoặc sửa hồ sơ → submit | Form, dialog, lỗi field; TV1 Auth/User, TV5 email                            |
| Check-in/attendees / TV4             | Quét/nhập mã → xác nhận trạng thái; scanner → kết quả  | Ticket, showtime, cluster; TV4 staff APIs, TV1 auth/scope                    |
| Cinema/room/seat/pricing/combo / TV2 | Quản trị trong quyền → tạo/sửa; filter → table → form  | Cluster, cinema, room, seats, pricing/combo; TV2 APIs, TV1 auth              |
| Movie/genre/showtime / TV3           | Quản trị danh mục và lịch → tạo/sửa/publish            | Movie, genre, room, showtime; TV3 APIs, TV2 room, TV1 auth                   |
| Booking management / TV4             | Tra cứu đúng scope → xem hoặc hủy hợp lệ               | Booking ops và refund state; TV4 admin/manager booking APIs                  |
| User/role / TV1                      | Quản trị user → sửa trạng thái/assignment              | User, roles, cluster; TV1 admin APIs, TV2 cluster                            |
| Dashboard/reports / TV5              | Xem doanh thu/vé/occupancy theo scope → lọc            | Report filters, table/chart, payment facts; TV5 Reports, TV1 scope           |

Form submit bị lỗi giữ dữ liệu an toàn và chỉ ra lỗi field; seat conflict refetch map và giữ lựa chọn còn hợp lệ khi server cho phép. Nếu hết hold, ngừng checkout và hướng dẫn chọn lại. Guest không bị bắt đăng ký. Payment result refetch Core; chỉ server xác nhận vé.

**Mâu thuẫn hiện hữu:** docs/09 và docs/08 chốt polling 5 giây khi tab chọn ghế đang hiển thị, trong khi tv4-booking-api.md §2.1 còn ghi khuyến nghị 4 giây. Theo quyết định 09 dùng 5 giây trong đề xuất và giao TV4/TV1 đồng bộ contract. Hold 7 phút, deadline do server; replay không gia hạn. Giá và payment/ticket status do server quyết định; UI guard không thay server authorization.

## 8. Asset, chất lượng và triển khai

Poster 2:3, backdrop mục tiêu 16:9; dùng srcset/sizes, crop theo focal point, lazy load dưới màn đầu, đặt width/height và fallback có tên phim. Hero chỉ tải ảnh cần thiết, text đặt trên vùng nền đảm bảo contrast kể cả khi ảnh hỏng. Logo/icon/font/poster/backdrop/trailer thumbnail phải ghi nguồn, license, điều kiện attribution và người duyệt; chỉ dùng tài sản được phép. Không tải ảnh tùy tiện từ kết quả tìm kiếm.

Anti-slop: tránh gradient tím/xanh mặc định, neon/glass hàng loạt, hero vô nghĩa, badge trang trí, bo góc mọi thứ, card lồng card, bento máy móc, CTA cạnh tranh, emoji làm icon, fake review/rating/statistic, ảnh AI giả làm phim và animation không có chức năng. Không sao chép giao diện hoặc brand tham khảo.

Mục tiêu WCAG 2.2 AA: text ≥4.5:1, text lớn ≥3:1, non-text contrast áp dụng ≥3:1, focus nhìn thấy, label, lỗi field, keyboard, screen reader và reduced motion. Target tối thiểu theo WCAG 2.5.8 là 24×24 CSS px có ngoại lệ; mục tiêu thiết kế 44×44 khi khả thi. Đo Core Web Vitals theo môi trường thật, CLS ảnh, route splitting, bundle gzip và hiệu năng seat map, không nhận đạt trước khi test.

Quality gate **PROPOSED**: identity/originality 30, usability/nghiệp vụ 25, accessibility/responsive 20, consistency 15, performance 10. Đề xuất ≥85/100 và không có critical, lỗi nghiệp vụ hoặc accessibility nghiêm trọng, asset không được phép. PR evidence gồm ảnh desktop/mobile và hai theme khi có theme, loading/empty/error, keyboard, test phù hợp, API contract và nguồn assets. Reviewer ghi điểm theo từng tiêu chí và minh chứng, TV1 cùng owner xác nhận.

Xem roadmap UI.0–UI.7 ở mục 9. TV2–TV5 dùng semantic token và shared UI, export route fragment, giữ ownership, thông báo TV1 khi cần sửa file chung và ghi rõ trạng thái API trong PR.

TV1 đã duyệt 10 quyết định UI.1 và phần tinh chỉnh SeatView cuối cùng tại §9. Các nội dung còn PROPOSED gồm nhận diện thương hiệu ngoài 10 quyết định, token/system contract chi tiết của UI.2, rubric chất lượng, route/component tương lai và contract màn hình theo module. Owner liên quan tiếp tục review dữ liệu và API boundary của module mình.

## 9. UI.1 — Formal design acceptance and prototype

Nhận gói theo [Prototype ZIP portable](#prototype-zip-portable). Đường dẫn `D:/cinebook-ui-prototype/index.html` chỉ là vị trí local trên máy TV1. Tệp README trong thư mục prototype ghi cách chạy trên Windows, giới hạn fixture, nguồn ảnh và minh chứng kiểm tra. Có bảy route minh họa: discovery, editorial, chi tiết phim, lịch chiếu, SeatMap/SeatView, vé mẫu và backoffice. Combo và checkout là concept tĩnh trong visual study. Không có kết nối API hoặc nghiệp vụ thanh toán thật.

### Prototype ZIP portable

Tài liệu dùng chung trong repository là [UI context và quy tắc frontend](08_UI_CONTEXT_VA_QUY_TAC_FRONTEND.md), tài liệu UI Context v2 này và [ma trận yêu cầu/minh chứng](10_MA_TRAN_YEU_CAU_MINH_CHUNG_VA_TRA_LOI_DANH_GIA.md). Các đường dẫn ổ đĩa trong lịch sử kiểm tra là vị trí trên máy TV1, không phải link tải hoặc điều kiện bắt buộc trên máy thành viên.

Bản bàn giao là tệp cinebook-ui1-final-approved.zip do TV1 cung cấp riêng qua kênh chia sẻ của nhóm. Vị trí đã xuất trên máy TV1 là D:/cinebook-ui1-final-approved.zip; thư mục D:/cinebook-ui-prototype là bản làm việc local. ZIP và các thư mục local này không nằm trong repository. Chưa ghi nhận URL tải dùng chung; người nhận lấy tệp từ TV1, không tạo link tải giả hoặc commit ZIP vào Git.

1. Nhận đúng ZIP từ TV1 cùng SHA-256/size trong báo cáo bàn giao; đối chiếu bằng Get-FileHash -Algorithm SHA256 với tệp đã nhận.
2. Giải nén toàn bộ vào thư mục tùy chọn. Giữ cấu trúc tương đối giữa HTML/CSS/JS, assets/fonts và screenshots; không chỉ sao chép index.html hoặc gallery.
3. Đọc README.md ở gốc thư mục giải nén. Nếu có Python, chạy python -m http.server 8123 --bind 127.0.0.1 tại đó rồi mở http://127.0.0.1:8123/#home. Có thể mở index.html bằng Chrome theo README; hành vi storage trên file URL có thể khác HTTP.
4. Mở review-gallery.html, comparison-gallery.html, seatview-before-after.html và visual-study.html trong cùng thư mục. Contact sheets và ảnh Before/After nằm dưới screenshots; giấy phép font đi cùng assets/fonts. ASSET_INVENTORY.md, PACKAGE_INVENTORY.txt và VERIFICATION_REPORT.md mô tả nội dung và bằng chứng của gói.
5. Khi cần chạy lại regression của gói, dùng Node.js 22+ và Chrome, chạy node review.mjs từ thư mục giải nén. Nếu Chrome cài ở vị trí khác, đặt CINEBOOK_CHROME_PATH theo README. Đây là hướng dẫn chạy lại; task kiểm tra tài liệu hiện tại không chạy hoặc sửa prototype.

Gói đã duyệt đóng băng 10 quyết định UI.1 và SeatView cuối: khán phòng luôn tối trong Dark và Light. Combo/checkout vẫn là concept tĩnh, QR là mẫu; fixture không chứng minh API, booking/payment hoặc frontend production hoạt động. Các giới hạn thiết bị thật, screen reader và hiệu năng production tiếp tục áp dụng.

### Mười quyết định thiết kế UI.1 — APPROVED bởi TV1

| Mã      | Quyết định đã duyệt           | Baseline đã duyệt                                                                              |
| ------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| UI1-D01 | Hướng sáng tạo                | Midnight Cinema — Velvet Premiere                                                              |
| UI1-D02 | Bảng màu                      | Champagne & Ice: Midnight Navy, Warm Ivory, Velvet Burgundy, Glacier Blue, Spotlight Gold      |
| UI1-D03 | Font giao diện                | Be Vietnam Pro                                                                                 |
| UI1-D04 | Font tiêu đề                  | Playfair Display                                                                               |
| UI1-D05 | Theme mặc định cho khách      | Dark                                                                                           |
| UI1-D06 | Theme mặc định cho backoffice | Light                                                                                          |
| UI1-D07 | Theme hỗ trợ                  | Dark / Light / System                                                                          |
| UI1-D08 | SeatMap                       | 2D tương tác, pan, zoom, minimap, fit/reset và hỗ trợ bàn phím                                 |
| UI1-D09 | SeatView MVP                  | Góc nhìn 2.5D minh họa theo ghế được chọn; không theo tỷ lệ                                    |
| UI1-D10 | Chính sách artwork            | Placeholder bằng typography/CSS tự tạo; phải xác minh nguồn và quyền trước khi dùng asset thật |

### Tinh chỉnh SeatView cuối cùng — APPROVED bởi TV1

SeatView 2.5D dùng khán phòng midnight tối trong cả Dark và Light, hàng ghế velvet, phối cảnh sâu hơn và điểm sáng champagne/glacier dịu với màn chiếu glow mềm. Artwork khán phòng được dựng bằng CSS, không dùng ảnh ngoài. Không thay đổi SeatMap, bàn phím/focus, bottom sheet mobile, selection hoặc phép tính góc nhìn theo hàng/cột.

### Checklist nghiệm thu UI.1

- [x] TV1 đã duyệt đủ 10 quyết định UI1-D01 đến UI1-D10.
- [x] TV1 đã duyệt SeatView cuối và đóng băng visual baseline UI.1.
- [x] Evidence Before/After có góc front, middle, rear, left, right và couple; ảnh After có Dark và Light.
- [x] Gallery so sánh và contact sheet dẫn tới evidence cuối.
- [ ] UI.2, frontend production, tích hợp API sản phẩm, kiểm thử thiết bị chạm thật, screen reader và hiệu năng production nằm ngoài nghiệm thu UI.1.

| Phương án               | Composition và nhiệm vụ                                                                                                                            | Trade-off                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| A · Cinematic Immersion | Ảnh tràn khung, chữ và CTA ở trái. Ngay sau hero là bộ chọn nhanh phim/rạp/ngày, sau đó là poster 2:3. Trong bản lịch sử, mint dùng cho hành động. | Tìm suất sớm, phù hợp nhóm dùng chung component. Cần duyệt crop và tương phản hero trên mobile.  |
| B · Editorial Cinema    | Chữ serif và ảnh đặt hai cột, ảnh chuyển lên trước ở mobile. Các mục tiếp theo là hàng biên tập với ảnh nhỏ, champagne nhấn liên kết.              | Nhịp hình ảnh riêng và dễ đọc. Lối tìm suất kém trực diện hơn A, cần biên tập từng cụm nội dung. |

Các trang A/B lưu lại quá trình visual exploration đã hoàn thành. Hướng UI.1 được duyệt là Midnight Cinema — Velvet Premiere: Champagne & Ice; tên hướng lịch sử không thay thế 10 quyết định đã duyệt. Không tuyên bố đã đo conversion hoặc nghiên cứu người dùng.

Bổ sung nghiên cứu: đã xem ảnh desktop của [Figma OTT](https://www.figma.com/design/jOYiQooNFoywGL6rzV63hy/OTT-Dark-Theme-Website-UI-Design-Template-for-Media-Streaming--Movies-and-TV---FREE-Editable----Community-?node-id=34-3), thấy mosaic poster, CTA đỏ trên nền charcoal và nhiều khối thể loại/thiết bị/gói xem. Chọn học cách tách lớp ảnh và chữ, dùng một ảnh chính và CTA lịch chiếu của Cinebook. Mẫu [Free Movie App](https://www.figma.com/design/vGSkL0eujA9IQq7ueErkxP/Free-Movie-App-UI-Template--3-Screens---Community-?node-id=0-1) vẫn báo thiếu quyền, [Figma Community](https://www.figma.com/community/website-templates/movie?resource_type=files) không tải qua công cụ. Chưa xác minh được đúng bản thiết kế Aymen Missaoui, SaintStream và Filmagnet. Nhận xét MUBI, A24, Everyman, Picturehouse ở mục 2 vẫn dựa trên nội dung trang có thể truy cập. Không dùng ảnh từ các nguồn tham chiếu này.

Review findings UI.0: nghiên cứu visual bổ sung có giới hạn như trên, token và contrast ở mục 4, polling 5 giây và hold 7 phút ở mục 7, roadmap và rubric bên dưới. Prototype chỉ minh họa deadline, conflict và hết giờ bằng dữ liệu cục bộ. Không sửa contract TV4. Các yêu cầu duyệt hướng A/B và theme này thuộc lịch sử UI.0. Chỉ đạo TV1 ở đầu tài liệu đã chọn Velvet Premiere và theme mặc định. TV4/TV1 xác nhận lại khác biệt polling 4/5 giây trước khi nối API.

### Roadmap UI.0–UI.7 theo TV1

Tên và thứ tự các bước theo roadmap TV1 đã chốt ở đầu tài liệu. Trạng thái triển khai và điều kiện chuyển tiếp được ghi riêng; việc chuẩn hóa tên không phê duyệt UI.2–UI.7.

| Bước                                              | Điều kiện chuyển tiếp                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| UI.0 · Research & UI Context                      | Đề xuất baseline hình ảnh và nghiệp vụ.                                                 |
| UI.1 · Visual Exploration & Interactive Prototype | TV1 đã duyệt các quyết định hình ảnh và SeatView cuối; evidence được lưu trong package. |
| UI.2 · Design System Finalization                 | Chốt palette, typography, tương tác, a11y và quy ước token.                             |
| UI.3 · Frontend Foundation Implementation         | Sau khi UI.1 và UI.2 được duyệt, triển khai shared tokens và primitives.                |
| UI.4 · Customer & Backoffice App Shell            | Tích hợp shell, route fragments, trạng thái trang.                                      |
| UI.5 · UI Handoff                                 | Cho TV2–TV5 xem ví dụ sử dụng, ownership, quality gate và contract.                     |
| UI.6 · Feature UI Development                     | Các owner triển khai và nối API theo contract.                                          |
| UI.7 · Integration & Quality Assurance            | Kiểm luồng giao dịch, nhiều viewport/theme và thiết bị thực.                            |

### Visual quality rubric — PROPOSED

| Nhóm / điểm                     | Tiêu chí thành phần                                         | Phương pháp và bằng chứng                                                              | Không đạt / blocker                                                                                                 |
| ------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Visual identity / 30            | Composition 12, typography 8, hình và accent 10             | Review hai hướng và ảnh desktop/mobile, ghi nguồn assets                               | Bố cục hoặc hình không có trọng tâm. Blocker nếu sao chép brand hoặc dùng ảnh trái license.                         |
| Usability / 25                  | Tìm suất 8, giữ ghế 12, lỗi và phục hồi 5                   | Walkthrough tìm suất, ghế đôi, conflict, hết hạn và fixture ticket                     | Tác vụ chính không hoàn tất. Blocker nếu mô tả giữ ghế/thanh toán mẫu như nghiệp vụ thật hoặc cho chọn ghế bị khóa. |
| Accessibility / responsive / 20 | Bàn phím và focus 8, contrast và nhãn 6, reflow và target 6 | Kiểm sáu viewport, keyboard/dialog, nhãn, phép tính màu và thiết bị thật trước release | Tràn viewport, chữ bị cắt, mất focus. Blocker nếu keyboard không thể hoàn thành tác vụ chính.                       |
| Design system / 15              | Token 6, hành vi component 5, spacing/state 4               | So Light/Dark, map token, loading/empty/error và bảng admin                            | Màu hoặc component đổi không có quy luật. Blocker nếu ghế hoặc lỗi chỉ nhận biết bằng màu.                          |
| Performance / 10                | Ảnh 6, đo tương tác và layout 4                             | Kiểm dung lượng, ảnh lỗi, CLS và seat responsiveness khi có môi trường đo              | Ảnh lỗi hoặc UI giật. Blocker nếu luồng không dùng được trên thiết bị mục tiêu.                                     |

Ngưỡng 85/100 và điều kiện không có blocker chờ TV1 duyệt. Chấm theo minh chứng, ghi mục chưa đo là chưa kiểm chứng, giữ kết quả prototype tách khỏi nghiệm thu sản phẩm thật.

### Kết quả kiểm tra prototype

Chrome Headless mở trực tiếp bản HTML local. Kiểm 7 màn hình ở 360, 390, 768, 1024, 1280 và 1440 px. Không có tràn ngang toàn trang. Vùng sơ đồ ghế và bảng quản trị rộng có cuộn riêng. Test tương tác gồm menu mobile, Light/Dark/System, bộ lọc, trạng thái tải/rỗng/lỗi, chọn ghế đôi bằng bàn phím, xung đột, hold giữ nguyên deadline sau reload, hết hạn, vé mẫu, focus khi mở/đóng dialog và thao tác tìm phim mẫu vừa lưu. Ảnh trong thư mục `D:/cinebook-ui-prototype/screenshots`; asset manifest trong README của prototype. Chưa kiểm screen reader trên thiết bị thật, quét QR, Core Web Vitals hoặc đối chiếu pixel từng nền ảnh.

Tự đánh giá theo rubric: visual identity có bố cục tách bạch và ảnh nguồn rõ. Usability có minh chứng cho luồng suất → ghế và ca xung đột/hết giờ. Accessibility có minh chứng 42 tổ hợp reflow, phím Space/Escape và tỷ lệ token. Consistency có ảnh cùng màn hình ở Light/Dark. Performance mới xác nhận ảnh cục bộ tải được và có lazy loading. Chưa chấm tổng 85/100 vì cần review của TV1, screen reader và phép đo hiệu năng.

Tham khảo bổ sung từ thumbnail công khai: [SaintStream](https://craftsmanirv.gumroad.com/l/rleny) đặt ảnh lớn phía trên và thu gọn phần khám phá thành các hàng nội dung. Cinebook giữ quy mô ảnh và thứ bậc thị giác, dành vị trí tiếp theo cho lịch chiếu. [Ảnh lưu của A24](https://www.lapa.ninja/post/a24films/) dùng ảnh rộng và tựa phim làm trọng tâm, hỗ trợ phương án B tiết chế khung và giữ nhiều khoảng thở. Đây là quan sát thumbnail, chưa kiểm phiên bản live mới.

#### Minh chứng Velvet Premiere

Gallery đã duyệt gồm ảnh Chrome hiện tại và liên kết tới trang Before/After SeatView cùng contact sheet.

Chrome DevTools mô phỏng pinch hai ngón từ mức Fit và xác nhận zoom tăng, không mở SeatView ngoài ý muốn. Kiểm thêm giới hạn zoom, kéo không chọn nhầm, minimap, trạng thái độc lập giữa preview và lựa chọn, tối đa 8 vị trí, bỏ cả nhóm ghế đôi và tổng 720.000 ₫ cho 8 ghế thường trong fixture. Chưa có bằng chứng trên màn hình cảm ứng vật lý, screen reader hay thiết bị hiệu năng thấp. Rubric mục tiêu 85/100 chưa chấm tổng.

## UI.1 asset direction — APPROVED

TV1 không chấp nhận ảnh AI photorealistic trong UI.1. Artwork placeholder được duyệt dùng typography và hình CSS tự tạo; asset ngoài chỉ được dùng sau khi xác minh nguồn và quyền. Be Vietnam Pro và Playfair Display là hai lựa chọn font UI.1 đã duyệt. Poster hiện tại giữ nền tối và chữ Ivory ở cả hai theme. Ở màn hình hẹp, artwork phim sắp chiếu chuyển thành một cột và hiển thị đủ chữ.

SeatView là hình minh họa đã duyệt, không theo tỷ lệ và không đại diện cho phòng chiếu thật. Khán phòng midnight cuối cùng luôn tối trong Dark và Light. Giá combo và trạng thái chọn chỉ là ví dụ hình ảnh. Nguồn, giấy phép và trạng thái ảnh lịch sử nằm trong asset inventory của prototype. Không đưa ảnh ngoài vào màn hình hiện tại trước khi xác minh nguồn và quyền. Nhận diện thương hiệu đầy đủ và chi tiết design system UI.2 vẫn PROPOSED.

## UI.1 final visual acceptance — APPROVED

TV1 đã duyệt 10 quyết định thiết kế UI.1 và phần tinh chỉnh SeatView cuối. Trạng thái hình ảnh UI.1 được đóng băng. Triển khai semantic token, nhận diện thương hiệu đầy đủ và contract các màn hình tương lai vẫn PROPOSED. Gallery Before/After và contact sheet trong prototype là visual evidence.

So sánh prototype và kiểm tra trên Chrome là căn cứ duyệt Be Vietnam Pro cho giao diện và Playfair Display cho tiêu đề. Font được đóng gói kèm văn bản SIL Open Font License. Cormorant Garamond chỉ dùng trong nghiên cứu typography.

SeatView dùng hình học CSS và thay đổi theo hàng/cột ghế. Bản hoàn thiện được duyệt có khán phòng tối trong cả hai theme và chỉ mang tính minh họa, không theo tỷ lệ. Thẻ combo dùng hình CSS tự tạo và giá mẫu, không kết nối checkout. TV1 không chấp nhận artwork phim AI trước đó. Artwork phim đang dùng typography/CSS tự tạo; ảnh lịch sử và ảnh nhúng V3 vẫn nằm ngoài màn hình hiện tại cho tới khi review nguồn.

Rubric visual còn PROPOSED, chưa được chấm hoặc duyệt. Chưa kiểm screen reader, thiết bị thật hoặc hiệu năng production. Mâu thuẫn polling 4/5 giây không liên quan vẫn được deferred cho TV1/TV4.
