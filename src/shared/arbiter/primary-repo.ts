import type { MountedSubRepoMeta, TaskFolderMemberCheckout } from './types'

export function isBusinessSubRepo(
  memberId: string,
  subRepoMeta: Readonly<Record<string, MountedSubRepoMeta>>
): boolean {
  return !subRepoMeta[memberId]?.isSpecHub
}

export function resolveEffectivePrimaryRepo(
  members: readonly TaskFolderMemberCheckout[],
  subRepoMeta: Readonly<Record<string, MountedSubRepoMeta>>,
  primaryRepo?: string
): TaskFolderMemberCheckout | undefined {
  const business = members.filter((member) => isBusinessSubRepo(member.memberId, subRepoMeta))
  if (!business.length) {
    return undefined
  }
  return (primaryRepo && business.find((member) => member.memberId === primaryRepo)) || business[0]
}
