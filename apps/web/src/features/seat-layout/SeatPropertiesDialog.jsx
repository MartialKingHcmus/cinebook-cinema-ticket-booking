import { useState } from 'react';
import { Button } from '../../components/ui/button.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
import { editSeatProperties } from './designer-layout.js';

export function SeatPropertiesDialog({ seat, layout, onClose, onApply }) {
  const [code, setCode] = useState(seat.seatCode);
  const [status, setStatus] = useState(seat.status);
  const [error, setError] = useState('');
  return (
    <Dialog
      open
      title={'Ghế ' + seat.seatCode}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Hủy
          </Button>
          <Button type="submit" form="room-seat-properties">
            Áp dụng
          </Button>
        </>
      }
    >
      <form
        id="room-seat-properties"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            onApply(
              editSeatProperties(
                layout,
                { row: seat.positionY, col: seat.positionX },
                code,
                status,
              ),
            );
          } catch (err) {
            setError(err.message);
          }
        }}
      >
        <dl className="grid grid-cols-2 gap-4 border-b border-border pb-4">
          <div>
            <dt className="text-small text-muted-foreground">Vị trí</dt>
            <dd className="font-semibold">
              Hàng {seat.rowLabel}, cột {seat.positionX + 1}
            </dd>
          </div>
          <div>
            <dt className="text-small text-muted-foreground">Loại ghế</dt>
            <dd className="font-semibold">
              {seat.seatTypeCode === 'COUPLE'
                ? 'Ghế đôi'
                : seat.seatTypeCode === 'VIP'
                  ? 'Ghế VIP'
                  : 'Ghế thường'}
            </dd>
          </div>
        </dl>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label="Nhãn ghế"
            maxLength={32}
            value={code}
            error={error}
            onChange={(event) => {
              setCode(event.target.value);
              setError('');
            }}
          />
          <Select
            label="Trạng thái"
            value={status}
            options={[
              { value: 'ACTIVE', label: 'Hoạt động' },
              { value: 'INACTIVE', label: 'Tạm ngưng' },
            ]}
            onChange={(event) => setStatus(event.target.value)}
          />
        </div>
        {seat.seatGroupId && (
          <p className="text-small text-muted-foreground">
            Thay đổi trạng thái sẽ áp dụng đồng thời cho cả hai ghế trong cặp.
          </p>
        )}
      </form>
    </Dialog>
  );
}
