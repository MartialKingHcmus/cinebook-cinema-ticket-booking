import { describe, expect, it } from 'vitest';
import {
  adminUserRolesSchema,
  authResponseSchema,
  clusterAssignmentsSchema,
  emailSchema,
  passwordSchema,
  registerResponseSchema,
  registerSchema,
  resetPasswordSchema,
  userSummarySchema,
} from './auth.schemas.js';

describe('M07 Auth form schemas', () => {
  it('normalizes email before sending it to the API', () => {
    expect(emailSchema.parse('  Khoa@Example.Test  ')).toBe('khoa@example.test');
  });

  it('matches the 12–72 character and 72 UTF-8 byte password policy', () => {
    expect(passwordSchema.safeParse('123456789012').success).toBe(true);
    expect(passwordSchema.safeParse('á'.repeat(37)).success).toBe(false);
    expect(passwordSchema.safeParse('short').success).toBe(false);
  });

  it('does not let registration choose roles or statuses', () => {
    const result = registerSchema.safeParse({
      email: 'khoa@example.test',
      password: 'A long password 123!',
      fullName: 'Võ Minh Khoa',
      roles: ['admin'],
    });
    expect(result.success).toBe(false);
  });

  it('requires confirmation and unique fixed roles/cluster assignments', () => {
    expect(
      resetPasswordSchema.safeParse({
        newPassword: 'A long password 123!',
        confirmPassword: 'other password 123!',
      }).success,
    ).toBe(false);
    expect(adminUserRolesSchema.safeParse({ roles: ['admin', 'admin'] }).success).toBe(false);
    expect(
      clusterAssignmentsSchema.safeParse([
        {
          clusterId: 'c001d8ef-83e2-4b71-87b4-00cdd2e42bd4',
          assignmentRole: 'manager',
          active: true,
        },
        {
          clusterId: 'c001d8ef-83e2-4b71-87b4-00cdd2e42bd4',
          assignmentRole: 'manager',
          active: false,
        },
      ]).success,
    ).toBe(false);
  });

  it('validates the complete UserSummary and Auth response at runtime', () => {
    const response = {
      accessToken: 'memory-only-token',
      tokenType: 'Bearer',
      expiresIn: 900,
      user: {
        id: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
        email: 'khoa@example.test',
        fullName: 'Võ Minh Khoa',
        status: 'ACTIVE',
        roles: ['customer'],
      },
    };
    expect(authResponseSchema.parse(response)).toEqual(response);
    expect(
      userSummarySchema.safeParse({ ...response.user, passwordHash: 'forbidden' }).success,
    ).toBe(false);
    expect(
      authResponseSchema.safeParse({ ...response, user: { ...response.user, roles: ['robot'] } })
        .success,
    ).toBe(false);
  });

  it('validates registration email queue status instead of inferring it', () => {
    const response = {
      userId: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
      email: 'khoa@example.test',
      status: 'PENDING_VERIFICATION',
      verificationEmailQueued: false,
    };
    expect(registerResponseSchema.parse(response)).toEqual(response);
    expect(
      registerResponseSchema.safeParse({ ...response, verificationEmailQueued: 'false' }).success,
    ).toBe(false);
  });
});
