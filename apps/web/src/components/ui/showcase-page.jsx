import { useState } from 'react';
import { Badge, Card, Toast } from './feedback.jsx';
import { Button } from './button.jsx';
import { Checkbox, Input, Select, Textarea } from './fields.jsx';
import { Dialog, Drawer } from './overlay.jsx';
import { ConfirmDialog } from './confirm-dialog.jsx';
import { Pagination } from './pagination.jsx';
import { Skeleton } from './skeleton.jsx';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './table.jsx';
import { EmptyState, ErrorState, LoadingState } from '../async-state.jsx';
import { SeatIndicator } from './seat-indicator.jsx';

function Section({ id, title, children }) {
  return (
    <section id={id} className="grid min-w-0 gap-4 border-t border-border pt-6">
      <h2 className="text-heading-sm font-bold">{title}</h2>
      {children}
    </section>
  );
}

export function UIShowcasePage() {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [checked, setChecked] = useState(true);
  const [mixedCheckbox, setMixedCheckbox] = useState({ checked: false, indeterminate: true });
  const [page, setPage] = useState(2);
  const [selected, setSelected] = useState('dark');
  const [notice, setNotice] = useState('');

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto grid max-w-5xl gap-8 px-4 py-8">
      <header className="grid gap-2">
        <Badge>Development only</Badge>
        <h1 className="text-heading-lg font-bold">Shared UI showcase</h1>
        <p className="text-muted-foreground">
          Demonstrates the current shared source. It is not a production route or a substitute for
          feature acceptance.
        </p>
      </header>

      <Section id="button" title="Button, Card, Badge and Toast">
        <Card className="grid gap-4">
          <div className="flex flex-wrap gap-3">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="outline">Outline</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Destructive</Button>
            <Button disabled>Disabled</Button>
            <Button loading>Saving</Button>
          </div>
          <Toast message={notice} />
          <Button
            type="button"
            variant="outline"
            onClick={() => setNotice('Đã lưu thiết lập mẫu.')}
          >
            Show status message
          </Button>
        </Card>
      </Section>

      <Section id="fields" title="Label, Input, Textarea, Select and Checkbox">
        <Card className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Tên rạp"
            placeholder="Cinebook Central"
            description="Tên hiển thị trong danh sách."
          />
          <Select
            label="Theme demo"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="dark">Dark</option>
            <option value="light">Light</option>
            <option value="system">System</option>
          </Select>
          <Textarea label="Ghi chú" description="Có thể nhập nhiều dòng." />
          <div className="grid content-start gap-2">
            <p className="text-small font-bold">Tuỳ chọn trong phạm vi form</p>
            <Checkbox
              id="showcase-checkbox"
              label="Đang hoạt động"
              description="Điều khiển native; dùng Space để đổi trạng thái."
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <Checkbox
              label="Một phần đã chọn"
              checked={mixedCheckbox.checked}
              indeterminate={mixedCheckbox.indeterminate}
              onChange={(event) =>
                setMixedCheckbox({ checked: event.target.checked, indeterminate: false })
              }
              description="Mixed state is synchronized with native and accessible state."
            />
            <Checkbox label="Bị vô hiệu hoá" checked={false} disabled />
          </div>
        </Card>
      </Section>

      <Section id="table" title="Table and Pagination">
        <Table label="Ví dụ bảng phim" className="min-w-[38rem]">
          <TableCaption>Danh sách có thể cuộn ngang trong vùng được đặt tên.</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Phim</TableHead>
              <TableHead scope="col">Trạng thái</TableHead>
              <TableHead scope="col">Thao tác</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Phía bên kia đêm</TableCell>
              <TableCell>
                <Badge>Đang chiếu</Badge>
              </TableCell>
              <TableCell>
                <Button variant="outline">Mở chi tiết</Button>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell>Ngày mai trong mưa</TableCell>
              <TableCell>Phim sắp chiếu</TableCell>
              <TableCell>
                <Button variant="outline">Mở chi tiết</Button>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Pagination page={page} totalPages={5} onPageChange={setPage} />
      </Section>

      <Section id="overlay" title="Dialog, Drawer and ConfirmDialog">
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" onClick={() => setDialogOpen(true)}>
            Open dialog
          </Button>
          <Button type="button" variant="outline" onClick={() => setDrawerOpen(true)}>
            Open drawer
          </Button>
          <Button type="button" variant="destructive" onClick={() => setConfirmOpen(true)}>
            Open confirmation
          </Button>
        </div>
        <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title="Dialog mẫu">
          <p>Native modal dialog with keyboard containment and logical focus return.</p>
        </Dialog>
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title="Drawer mẫu">
          <p>Drawer dùng cùng focus contract; nội dung dài cuộn trong panel.</p>
        </Drawer>
        <ConfirmDialog
          open={confirmOpen}
          onClose={() => setConfirmOpen(false)}
          onConfirm={() => {
            setNotice('Đã xác nhận thao tác mẫu.');
            setConfirmOpen(false);
          }}
          title="Xác nhận thao tác"
          description="Đây là ví dụ controlled; feature owner quyết định khi nào đóng sau kết quả API."
          confirmLabel="Xác nhận"
        />
      </Section>

      <Section id="async" title="Loading, Error, Empty and Skeleton">
        <LoadingState label="Đang tải dữ liệu mẫu…" />
        <ErrorState
          message="Không thể tải dữ liệu mẫu."
          onRetry={() => setNotice('Yêu cầu thử lại đã được gửi.')}
        />
        <EmptyState title="Chưa có dữ liệu" description="Thử đổi bộ lọc hoặc tạo mục mới." />
        <div
          role="status"
          aria-label="Đang tải các hàng mẫu"
          className="grid gap-3 rounded-control border border-border bg-surface p-4"
        >
          <span className="text-small text-muted-foreground">Đang tải</span>
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      </Section>

      <Section id="seat" title="SeatIndicator non-colour states">
        <div className="flex flex-wrap gap-3">
          {['AVAILABLE', 'SELECTED', 'CURRENT_HOLD', 'HELD', 'BOOKED', 'BLOCKED'].map((state) => (
            <SeatIndicator key={state} state={state} code="F07" />
          ))}
        </div>
      </Section>

      <Section id="app-layout" title="Route layouts and error boundary">
        <Card className="grid gap-3">
          <p>
            AppShell and BackofficeShell are route layouts, not stand-alone cards. Register them in
            React Router with an Outlet; protected backoffice pages stay unmounted until Auth/RBAC
            is verified.
          </p>
          <pre className="overflow-x-auto rounded-control bg-surface-elevated p-3 text-small">
            <code>{`{ path: '/', Component: AppShell, children: customerRoutes }\n{ path: '/admin', Component: RequireAdmin, children: [{ Component: BackofficeShell }] }`}</code>
          </pre>
          <p>
            RouteError is the shared route error boundary. It reads route error context and should
            be registered as ErrorBoundary, not mounted as an ordinary page.
          </p>
        </Card>
      </Section>
    </main>
  );
}
