import type {
  BulkAssignGroupBody,
  BulkAssignGroupResponse,
  CreateGroupBody,
  DeleteGroupResponse,
  GroupMember,
  StudentGroup,
  UpdateGroupBody,
} from '../../shared/contracts/groups.ts';
import { groupsRpc, rpcOptions, unwrapRpc } from '../rpc';

export type { BulkAssignGroupResponse, DeleteGroupResponse, GroupMember, StudentGroup };
export type CreateGroupPayload = CreateGroupBody;
export type UpdateGroupPayload = UpdateGroupBody;
export type BulkAssignGroupPayload = BulkAssignGroupBody;

export async function fetchTeacherGroups(signal?: AbortSignal): Promise<StudentGroup[]> {
  const data = await unwrapRpc(
    groupsRpc.api.teacher.groups.$get(undefined, rpcOptions({ signal })),
    { authContext: 'session' },
  );
  return data.groups;
}

export async function createTeacherGroup(payload: CreateGroupPayload): Promise<StudentGroup> {
  const data = await unwrapRpc(
    groupsRpc.api.teacher.groups.$post({ json: payload }),
    { authContext: 'session' },
  );
  return data.group;
}

export async function updateTeacherGroup(
  groupId: string,
  payload: UpdateGroupPayload,
): Promise<StudentGroup> {
  const data = await unwrapRpc(
    groupsRpc.api.teacher.groups[':id'].$patch({
      param: { id: encodeURIComponent(groupId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
  return data.group;
}

export function deleteTeacherGroup(groupId: string): Promise<DeleteGroupResponse> {
  return unwrapRpc(
    groupsRpc.api.teacher.groups[':id'].$delete({
      param: { id: encodeURIComponent(groupId) },
    }),
    { authContext: 'session' },
  );
}

export async function addGroupMembers(
  groupId: string,
  studentIds: string[],
): Promise<StudentGroup> {
  const data = await unwrapRpc(
    groupsRpc.api.teacher.groups[':id'].members.$post({
      param: { id: encodeURIComponent(groupId) },
      json: { studentIds },
    }),
    { authContext: 'session' },
  );
  return data.group;
}

export async function removeGroupMember(
  groupId: string,
  studentId: string,
): Promise<StudentGroup> {
  const data = await unwrapRpc(
    groupsRpc.api.teacher.groups[':id'].members[':studentId'].$delete({
      param: {
        id: encodeURIComponent(groupId),
        studentId: encodeURIComponent(studentId),
      },
    }),
    { authContext: 'session' },
  );
  return data.group;
}

export function bulkAssignGroupHomework(
  groupId: string,
  payload: BulkAssignGroupPayload,
): Promise<BulkAssignGroupResponse> {
  return unwrapRpc(
    groupsRpc.api.teacher.groups[':id'].assign.$post({
      param: { id: encodeURIComponent(groupId) },
      json: payload,
    }),
    { authContext: 'session' },
  );
}
