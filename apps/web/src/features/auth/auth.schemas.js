import { z } from 'zod';

const utf8ByteLength = (value) => new TextEncoder().encode(value).length;

export const passwordSchema = z
  .string()
  .min(12, 'Mật khẩu phải có ít nhất 12 ký tự.')
  .max(72, 'Mật khẩu không được vượt quá 72 ký tự.')
  .refine((value) => utf8ByteLength(value) <= 72, 'Mật khẩu vượt quá 72 byte UTF-8.');

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Email không hợp lệ.'))
  .pipe(z.string().max(255, 'Email quá dài.'));

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^[+0-9][0-9\s-]{7,18}[0-9]$/, 'Số điện thoại không hợp lệ.')
  .min(9)
  .max(20);

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, 'Nhập mật khẩu.').max(72),
});

export const registerSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(2, 'Tên phải có ít nhất 2 ký tự.').max(120),
  phone: phoneSchema.optional().or(z.literal('')),
});

export const registerFormSchema = registerSchema
  .extend({ confirmPassword: z.string().min(1, 'Nhập lại mật khẩu.') })
  .refine((values) => values.password === values.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Mật khẩu xác nhận không khớp.',
  });

export const emailOnlySchema = z.strictObject({ email: emailSchema });

export const resetPasswordSchema = z
  .strictObject({
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Mật khẩu xác nhận không khớp.',
  });

export const changePasswordSchema = z
  .strictObject({
    currentPassword: z.string().min(1, 'Nhập mật khẩu hiện tại.').max(72),
    newPassword: passwordSchema,
    confirmPassword: z.string(),
  })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Mật khẩu xác nhận không khớp.',
  });

export const profileSchema = z.strictObject({
  fullName: z.string().trim().min(2).max(120),
  phone: phoneSchema.nullable().or(z.literal('')),
});

const authRoleSchema = z.enum(['customer', 'staff', 'manager', 'admin']);

export const userSummarySchema = z
  .strictObject({
    id: z.uuid(),
    email: emailSchema,
    fullName: z.string().trim().min(2).max(120),
    status: z.enum(['PENDING_VERIFICATION', 'ACTIVE', 'LOCKED']),
    roles: z.array(authRoleSchema).min(1).max(4),
  })
  .refine((user) => new Set(user.roles).size === user.roles.length, {
    path: ['roles'],
    message: 'Vai trò trong phản hồi không hợp lệ.',
  });

export const authResponseSchema = z.strictObject({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().min(1).max(900),
  user: userSummarySchema,
});

export const registerResponseSchema = z.strictObject({
  userId: z.uuid(),
  email: emailSchema,
  status: z.literal('PENDING_VERIFICATION'),
  verificationEmailQueued: z.boolean(),
});

export const adminUserSearchSchema = z.strictObject({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  q: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['PENDING_VERIFICATION', 'ACTIVE', 'LOCKED']).optional(),
  sort: z.enum(['createdAt', 'email']),
  order: z.enum(['asc', 'desc']),
});

export const adminUserRolesSchema = z
  .strictObject({
    roles: z
      .array(z.enum(['customer', 'staff', 'manager', 'admin']))
      .min(1)
      .max(4),
  })
  .refine((value) => new Set(value.roles).size === value.roles.length, {
    path: ['roles'],
    message: 'Không được chọn trùng vai trò.',
  });

export const clusterAssignmentsSchema = z
  .array(
    z.strictObject({
      clusterId: z.uuid(),
      assignmentRole: z.enum(['staff', 'manager']),
      active: z.boolean(),
    }),
  )
  .max(50)
  .refine((items) => {
    const keys = items.map((item) => `${item.clusterId}:${item.assignmentRole}`);
    return new Set(keys).size === keys.length;
  }, 'Không được trùng cụm rạp và vai trò.');
