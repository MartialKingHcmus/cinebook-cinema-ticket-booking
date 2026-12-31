import { z } from 'zod';
import {
  createPaginatedResponseSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
  validationErrorResponseSchema,
} from '@cinebook/contracts';
import {
  createPaginationQuerySchema,
  createSortQuerySchema,
  uuidSchema,
} from '@cinebook/contracts/http-validation';

export const USER_STATUSES = ['PENDING_VERIFICATION', 'ACTIVE', 'LOCKED'];
export const ROLE_CODES = ['customer', 'staff', 'manager', 'admin'];
export const ASSIGNMENT_ROLES = ['staff', 'manager'];

export const passwordPolicySchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(72, 'Password must be at most 72 characters')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password exceeds 72 UTF-8 bytes');

export const normalizedEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email('Invalid email address'))
  .pipe(z.string().max(255));

const phoneSchema = z
  .string()
  .trim()
  .regex(/^[+0-9][0-9\s-]{7,18}[0-9]$/, 'Invalid phone format')
  .min(9)
  .max(20);

export const registerBodySchema = z.strictObject({
  email: normalizedEmailSchema,
  password: passwordPolicySchema,
  fullName: z.string().trim().min(2).max(120),
  phone: phoneSchema.optional(),
});

export const verifyEmailBodySchema = z.strictObject({
  token: z.string().trim().min(16).max(256),
});

export const emailOnlyBodySchema = z.strictObject({
  email: normalizedEmailSchema,
});

export const loginBodySchema = z.strictObject({
  email: normalizedEmailSchema,
  password: z.string().min(1).max(72),
});

export const resetPasswordBodySchema = z.strictObject({
  token: z.string().trim().min(16).max(256),
  newPassword: passwordPolicySchema,
});

export const changePasswordBodySchema = z.strictObject({
  currentPassword: z.string().min(1).max(72),
  newPassword: passwordPolicySchema,
});

export const updateMeBodySchema = z
  .strictObject({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: phoneSchema.nullable().optional(),
  })
  .refine((v) => v.fullName !== undefined || v.phone !== undefined, {
    message: 'At least one profile field is required',
  });

export const userIdParamSchema = z.strictObject({
  userId: uuidSchema,
});

export const adminUsersQuerySchema = createPaginationQuerySchema({ defaultPageSize: 20 })
  .extend(
    createSortQuerySchema({
      allowedFields: ['createdAt', 'email'],
      defaultSort: 'createdAt',
      defaultOrder: 'desc',
    }).shape,
  )
  .extend({
    q: z.string().trim().min(1).max(100).optional(),
    status: z.enum(USER_STATUSES).optional(),
  })
  .strict();

export const updateUserStatusBodySchema = z.strictObject({
  status: z.enum(['ACTIVE', 'LOCKED']),
});

export const updateUserRolesBodySchema = z.strictObject({
  roles: z
    .array(z.enum(ROLE_CODES))
    .min(1)
    .max(ROLE_CODES.length)
    .refine((roles) => new Set(roles).size === roles.length, 'Roles must be unique'),
});

export const clusterAssignmentItemSchema = z.strictObject({
  clusterId: uuidSchema,
  assignmentRole: z.enum(ASSIGNMENT_ROLES),
  active: z.boolean(),
});

export const updateUserClustersBodySchema = z.strictObject({
  assignments: z
    .array(clusterAssignmentItemSchema)
    .max(50)
    .refine(
      (items) =>
        new Set(items.map((item) => `${item.clusterId}:${item.assignmentRole}`)).size ===
        items.length,
      'Duplicate cluster and role assignment',
    ),
});

export const userSummaryDtoSchema = z.object({
  id: uuidSchema,
  email: z.string(),
  fullName: z.string(),
  status: z.enum(USER_STATUSES),
  roles: z.array(z.enum(ROLE_CODES)),
});

export const userProfileDtoSchema = userSummaryDtoSchema.extend({
  phone: z.string().nullable(),
  emailVerifiedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const adminUserDetailDtoSchema = userProfileDtoSchema.extend({
  clusterAssignments: z.array(clusterAssignmentItemSchema),
});

export const registerDataDtoSchema = z.object({
  userId: uuidSchema,
  email: z.string(),
  status: z.literal('PENDING_VERIFICATION'),
  verificationEmailQueued: z.boolean(),
});

export const verifyEmailDataDtoSchema = z.object({
  userId: uuidSchema,
  status: z.literal('ACTIVE'),
  verifiedAt: z.string(),
});

export const authTokenDataDtoSchema = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.int().positive(),
  user: userSummaryDtoSchema,
});

export const acceptedDataDtoSchema = z.object({ accepted: z.literal(true) });
export const passwordChangedDataDtoSchema = z.object({ passwordChanged: z.literal(true) });
export const userRolesDataDtoSchema = z.object({
  userId: uuidSchema,
  roles: z.array(z.enum(ROLE_CODES)),
});
export const userClustersDataDtoSchema = z.object({
  items: z.array(clusterAssignmentItemSchema),
});

export const adminUsersOpenApiQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(20).optional(),
  q: z.string().max(100).optional(),
  status: z.enum(USER_STATUSES).optional(),
  sort: z.enum(['createdAt', 'email']).default('createdAt').optional(),
  order: z.enum(['asc', 'desc']).default('desc').optional(),
});

export function registerAuthAndUsersOpenApi(registry) {
  registry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  });
  const errResp = {
    description: 'Error response',
    content: { 'application/json': { schema: errorResponseSchema } },
  };
  const valErrResp = {
    description: 'Validation error response',
    content: { 'application/json': { schema: validationErrorResponseSchema } },
  };

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/register',
    operationId: 'registerCustomer',
    summary: 'Register customer account',
    tags: ['Auth'],
    security: [],
    request: {
      body: { required: true, content: { 'application/json': { schema: registerBodySchema } } },
    },
    responses: {
      201: {
        description: 'Registered pending email verification',
        content: {
          'application/json': { schema: createSuccessResponseSchema(registerDataDtoSchema) },
        },
      },
      400: errResp,
      409: errResp,
      422: valErrResp,
      429: errResp,
      503: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/verify-email',
    operationId: 'verifyEmail',
    summary: 'Verify customer email address',
    tags: ['Auth'],
    security: [],
    request: {
      body: { required: true, content: { 'application/json': { schema: verifyEmailBodySchema } } },
    },
    responses: {
      200: {
        description: 'Email verified',
        content: {
          'application/json': { schema: createSuccessResponseSchema(verifyEmailDataDtoSchema) },
        },
      },
      400: errResp,
      409: errResp,
      410: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/resend-verification',
    operationId: 'resendVerification',
    summary: 'Resend email verification message',
    tags: ['Auth'],
    security: [],
    request: {
      body: { required: true, content: { 'application/json': { schema: emailOnlyBodySchema } } },
    },
    responses: {
      202: {
        description: 'Accepted',
        content: {
          'application/json': { schema: createSuccessResponseSchema(acceptedDataDtoSchema) },
        },
      },
      400: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/login',
    operationId: 'login',
    summary: 'Authenticate and issue session tokens',
    tags: ['Auth'],
    security: [],
    request: {
      body: { required: true, content: { 'application/json': { schema: loginBodySchema } } },
    },
    responses: {
      200: {
        description: 'Authenticated',
        content: {
          'application/json': { schema: createSuccessResponseSchema(authTokenDataDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/refresh',
    operationId: 'refreshSession',
    summary: 'Rotate refresh cookie and renew access JWT',
    tags: ['Auth'],
    security: [],
    responses: {
      200: {
        description: 'Session rotated',
        content: {
          'application/json': { schema: createSuccessResponseSchema(authTokenDataDtoSchema) },
        },
      },
      401: errResp,
      403: errResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/session',
    operationId: 'bootstrapBrowserSession',
    summary: 'Restore a browser session or return no content for a guest',
    tags: ['Auth'],
    security: [],
    responses: {
      200: {
        description: 'Session rotated',
        content: {
          'application/json': { schema: createSuccessResponseSchema(authTokenDataDtoSchema) },
        },
      },
      204: { description: 'No refresh cookie, no session to restore' },
      400: errResp,
      401: errResp,
      403: errResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/logout',
    operationId: 'logout',
    summary: 'Revoke refresh session family',
    tags: ['Auth'],
    security: [],
    responses: {
      204: { description: 'Logged out' },
      403: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/forgot-password',
    operationId: 'forgotPassword',
    summary: 'Request password reset email',
    tags: ['Auth'],
    security: [],
    request: {
      body: { required: true, content: { 'application/json': { schema: emailOnlyBodySchema } } },
    },
    responses: {
      202: {
        description: 'Accepted',
        content: {
          'application/json': { schema: createSuccessResponseSchema(acceptedDataDtoSchema) },
        },
      },
      400: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/reset-password',
    operationId: 'resetPassword',
    summary: 'Reset password using one-time token',
    tags: ['Auth'],
    security: [],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: resetPasswordBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Password reset',
        content: {
          'application/json': { schema: createSuccessResponseSchema(passwordChangedDataDtoSchema) },
        },
      },
      400: errResp,
      409: errResp,
      410: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/change-password',
    operationId: 'changePassword',
    summary: 'Change current user password',
    security: [{ bearerAuth: [] }],
    tags: ['Auth'],
    request: {
      body: {
        required: true,
        content: { 'application/json': { schema: changePasswordBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Password changed',
        content: {
          'application/json': { schema: createSuccessResponseSchema(passwordChangedDataDtoSchema) },
        },
      },
      401: errResp,
      422: valErrResp,
      429: errResp,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/users/me',
    operationId: 'getMe',
    summary: 'Get authenticated user profile',
    security: [{ bearerAuth: [] }],
    tags: ['Users'],
    responses: {
      200: {
        description: 'Current user profile',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userProfileDtoSchema) },
        },
      },
      401: errResp,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/users/me',
    operationId: 'updateMe',
    summary: 'Update authenticated user profile',
    security: [{ bearerAuth: [] }],
    tags: ['Users'],
    request: {
      body: { required: true, content: { 'application/json': { schema: updateMeBodySchema } } },
    },
    responses: {
      200: {
        description: 'Updated user profile',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userProfileDtoSchema) },
        },
      },
      401: errResp,
      422: valErrResp,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/users',
    operationId: 'listAdminUsers',
    summary: 'List users for administrator',
    tags: ['Admin Users'],
    security: [{ bearerAuth: [] }],
    request: { query: adminUsersOpenApiQuerySchema },
    responses: {
      200: {
        description: 'Paginated user list',
        content: {
          'application/json': { schema: createPaginatedResponseSchema(userSummaryDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/users/{userId}',
    operationId: 'getAdminUser',
    summary: 'Get user detail for administrator',
    security: [{ bearerAuth: [] }],
    tags: ['Admin Users'],
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: 'Admin user detail',
        content: {
          'application/json': { schema: createSuccessResponseSchema(adminUserDetailDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
    },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/users/{userId}/status',
    operationId: 'updateAdminUserStatus',
    summary: 'Lock or activate user account',
    security: [{ bearerAuth: [] }],
    tags: ['Admin Users'],
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: updateUserStatusBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Updated user status',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userProfileDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      422: valErrResp,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/v1/admin/users/{userId}/roles',
    operationId: 'updateAdminUserRoles',
    summary: 'Replace user roles',
    security: [{ bearerAuth: [] }],
    tags: ['Admin Users'],
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: updateUserRolesBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Updated user roles',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userRolesDataDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      422: valErrResp,
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/users/{userId}/clusters',
    operationId: 'listAdminUserClusters',
    summary: 'List user cinema cluster assignments',
    security: [{ bearerAuth: [] }],
    tags: ['Admin Users'],
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: 'User cluster assignments',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userClustersDataDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
    },
  });

  registry.registerPath({
    method: 'put',
    path: '/api/v1/admin/users/{userId}/clusters',
    operationId: 'updateAdminUserClusters',
    summary: 'Replace user cinema cluster assignments',
    security: [{ bearerAuth: [] }],
    tags: ['Admin Users'],
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { 'application/json': { schema: updateUserClustersBodySchema } },
      },
    },
    responses: {
      200: {
        description: 'Replaced user cluster assignments',
        content: {
          'application/json': { schema: createSuccessResponseSchema(userClustersDataDtoSchema) },
        },
      },
      400: errResp,
      401: errResp,
      403: errResp,
      404: errResp,
      409: errResp,
      422: valErrResp,
    },
  });
}
