import { z } from 'zod';
import { formatVnd } from '../../lib/format.js';

export const PG_INT32_MAX = 2_147_483_647;
export const DEFAULT_PAGE_SIZE = 20;
export const DEFAULT_SORT = 'name';
export const DEFAULT_ORDER = 'asc';

export const COMBO_STATUS_LABELS = {
  ACTIVE: 'Đang bán',
  INACTIVE: 'Ngừng bán',
};

export const COMBO_STATUS_OPTIONS = [
  { value: 'ACTIVE', label: 'Đang bán' },
  { value: 'INACTIVE', label: 'Ngừng bán' },
];

export const COMBO_FILTER_STATUS_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  ...COMBO_STATUS_OPTIONS,
];

export const COMBO_SORT_OPTIONS = [
  { value: 'name:asc', label: 'Tên (A → Z)' },
  { value: 'name:desc', label: 'Tên (Z → A)' },
  { value: 'priceVnd:asc', label: 'Giá (Thấp → Cao)' },
  { value: 'priceVnd:desc', label: 'Giá (Cao → Thấp)' },
  { value: 'createdAt:desc', label: 'Mới nhất' },
];

const ALLOWED_SORTS = new Set(['name', 'priceVnd', 'createdAt']);
const ALLOWED_ORDERS = new Set(['asc', 'desc']);
const ALLOWED_STATUSES = new Set(['ACTIVE', 'INACTIVE']);

// Matches the 5 canonical SVG assets under apps/web/public/images/combos/.
export const COMBO_IMAGE_OPTIONS = [
  { value: '', label: 'Không dùng ảnh minh họa' },
  { value: '/images/combos/combo-imax-vip.svg', label: 'IMAX VIP' },
  { value: '/images/combos/combo-couple-velvet.svg', label: 'Cặp đôi Velvet' },
  { value: '/images/combos/combo-family-party.svg', label: 'Gia đình Party' },
  { value: '/images/combos/combo-nachos-cheese.svg', label: 'Nachos phô mai' },
  { value: '/images/combos/combo-midnight-seasonal.svg', label: 'Midnight theo mùa' },
];

export const DEFAULT_COMBO_FORM_VALUES = {
  name: '',
  description: '',
  priceVnd: '65000',
  imageUrl: '',
  status: 'ACTIVE',
  items: [{ itemName: 'Bắp rang bơ lớn', quantity: '1' }],
};

function requiredInteger({ emptyMessage, min, minMessage, maxMessage }) {
  return z.preprocess(
    (val) => {
      if (val === '' || val === null || val === undefined) return undefined;
      if (typeof val === 'string' && val.trim() === '') return undefined;
      const num = Number(val);
      return Number.isNaN(num) ? val : num;
    },
    z
      .number({
        error: (issue) => (issue.input === undefined ? emptyMessage : 'Vui lòng nhập số hợp lệ'),
      })
      .int('Giá trị phải là số nguyên')
      .min(min, minMessage)
      .max(PG_INT32_MAX, maxMessage),
  );
}

export const comboFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Tên combo không được trống').max(200, 'Tối đa 200 ký tự'),
    description: z.string().trim().max(500, 'Mô tả tối đa 500 ký tự').optional().default(''),
    priceVnd: requiredInteger({
      emptyMessage: 'Vui lòng nhập giá combo',
      min: 0,
      minMessage: 'Giá combo phải >= 0',
      maxMessage: `Giá combo không vượt quá ${formatVnd(PG_INT32_MAX)}`,
    }),
    imageUrl: z.string().trim().optional().default(''),
    status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
    items: z
      .array(
        z.object({
          itemName: z
            .string()
            .trim()
            .min(1, 'Tên món không được trống')
            .max(150, 'Tối đa 150 ký tự'),
          quantity: requiredInteger({
            emptyMessage: 'Nhập số lượng',
            min: 1,
            minMessage: 'Số lượng >= 1',
            maxMessage: `Số lượng không vượt quá ${PG_INT32_MAX.toLocaleString('vi-VN')}`,
          }),
        }),
      )
      .min(1, 'Combo phải có ít nhất 1 món'),
  })
  .superRefine((data, ctx) => {
    const seen = new Set();
    data.items.forEach((item, idx) => {
      const key = item.itemName.trim().toLowerCase();
      if (!key) return;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', idx, 'itemName'],
          message: 'Tên món bị trùng trong cùng combo',
        });
      }
      seen.add(key);
    });
  });

export function toComboFormValues(combo) {
  if (!combo) return DEFAULT_COMBO_FORM_VALUES;
  const knownImage = COMBO_IMAGE_OPTIONS.some((opt) => opt.value === (combo.imageUrl ?? ''));
  return {
    name: combo.name ?? '',
    description: combo.description ?? '',
    priceVnd: combo.priceVnd !== undefined && combo.priceVnd !== null ? String(combo.priceVnd) : '',
    imageUrl: knownImage ? (combo.imageUrl ?? '') : '',
    status: ALLOWED_STATUSES.has(combo.status) ? combo.status : 'ACTIVE',
    items:
      Array.isArray(combo.items) && combo.items.length > 0
        ? combo.items.map((item) => ({
            itemName: item.itemName ?? '',
            quantity: item.quantity !== undefined ? String(item.quantity) : '1',
          }))
        : [{ itemName: '', quantity: '1' }],
  };
}

export function applyComboServerErrors(err, setError) {
  if (err?.code === 'COMBO_NAME_CONFLICT') {
    setError('name', {
      type: 'server',
      message: 'Tên combo đã tồn tại. Vui lòng chọn tên khác.',
    });
    return true;
  }
  if (Array.isArray(err?.details) && err.details.length > 0) {
    let mapped = false;
    for (const detail of err.details) {
      if (typeof detail?.path === 'string' && detail.path.length > 0) {
        setError(detail.path, {
          type: 'server',
          message: detail.issue || err.message || 'Giá trị không hợp lệ',
        });
        mapped = true;
      }
    }
    return mapped;
  }
  return false;
}

export function parseComboSearchParams(searchParams) {
  const rawPage = Number(searchParams.get('page'));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawStatus = searchParams.get('status') ?? '';
  const status = ALLOWED_STATUSES.has(rawStatus) ? rawStatus : '';
  const rawSort = searchParams.get('sort') ?? DEFAULT_SORT;
  const sort = ALLOWED_SORTS.has(rawSort) ? rawSort : DEFAULT_SORT;
  const rawOrder = searchParams.get('order') ?? DEFAULT_ORDER;
  const order = ALLOWED_ORDERS.has(rawOrder) ? rawOrder : DEFAULT_ORDER;
  const q = searchParams.get('q') ?? '';
  return { page, status, sort, order, q };
}

export function buildComboSearchParams({ page, status, sort, order, q }) {
  const next = new URLSearchParams();
  if (q && q.trim()) next.set('q', q.trim());
  if (status && ALLOWED_STATUSES.has(status)) next.set('status', status);
  if (sort && ALLOWED_SORTS.has(sort) && sort !== DEFAULT_SORT) next.set('sort', sort);
  if (order && ALLOWED_ORDERS.has(order) && order !== DEFAULT_ORDER) next.set('order', order);
  if (page && page > 1) next.set('page', String(page));
  return next;
}
