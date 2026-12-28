import { useState } from 'react';
import { Input, Select } from '../../components/ui/fields.jsx';

const CUSTOM = 'custom';

export const SHOWTIME_HOURS = Array.from({ length: 48 }, (_, index) => {
  const value = String(Math.floor(index / 2)).padStart(2, '0') + (index % 2 ? ':30' : ':00');
  return { value, label: value };
});

export function ShowtimeFilterPicker({
  label,
  type,
  emptyLabel,
  options,
  value,
  onValueChange,
  ...a11y
}) {
  const [editingCustom, setEditingCustom] = useState(false);
  const customValue = value && !options.some((option) => option.value === value);
  const customLabel = type === 'date' ? 'Ngày khác…' : 'Nhập giờ khác…';

  function changePreset(event) {
    if (event.target.value === CUSTOM) {
      setEditingCustom(true);
      return;
    }
    setEditingCustom(false);
    onValueChange(event.target.value);
  }

  return (
    <div className="min-w-0 space-y-2">
      <Select
        {...a11y}
        label={label}
        options={[
          { value: '', label: emptyLabel },
          ...options,
          { value: CUSTOM, label: customLabel },
        ]}
        value={editingCustom || customValue ? CUSTOM : value}
        onChange={changePreset}
      />
      {(editingCustom || customValue) && (
        <Input
          {...a11y}
          className="cine-showtime-temporal"
          label={label + ' tùy chọn'}
          type={type}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        />
      )}
    </div>
  );
}
