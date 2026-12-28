import type { PermissionDomain, PermissionValues } from './domain';

export const DIELINE_PERMISSIONS = {
  DIELINE_READ: 'dieline:read',
  DIELINE_MANAGE: 'dieline:manage',
  DIELINE_APPROVE: 'dieline:approve',
} as const;

type DielinePermission = PermissionValues<typeof DIELINE_PERMISSIONS>;

export const dielinesDomain: PermissionDomain<DielinePermission> = {
  key: 'dieline',
  label: 'Die lines',
  permissions: DIELINE_PERMISSIONS,
  descriptions: {
    [DIELINE_PERMISSIONS.DIELINE_READ]: 'View and download die lines',
    [DIELINE_PERMISSIONS.DIELINE_MANAGE]: 'Draw die lines, change them and delete drafts',
    [DIELINE_PERMISSIONS.DIELINE_APPROVE]:
      'Approve a die line for cutting. Files say DRAFT until someone does.',
  },
  groupPermissions: [
    DIELINE_PERMISSIONS.DIELINE_READ,
    DIELINE_PERMISSIONS.DIELINE_MANAGE,
    DIELINE_PERMISSIONS.DIELINE_APPROVE,
  ],
  grants: {
    admin: Object.values(DIELINE_PERMISSIONS),
    manager: Object.values(DIELINE_PERMISSIONS),
    member: [DIELINE_PERMISSIONS.DIELINE_READ, DIELINE_PERMISSIONS.DIELINE_MANAGE],
    viewer: [DIELINE_PERMISSIONS.DIELINE_READ],
  },
};
