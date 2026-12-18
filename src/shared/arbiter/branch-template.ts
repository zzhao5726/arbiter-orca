import { isBranchNameValid } from '../git/branch-switch-target'
import type { ArbiterAggregateProject, DiscoveredSourceRepo } from './types'

function cleanSeparators(value: string): string {
  return value.replace(/([-_/])\1+/g, '$1').replace(/^[-_/]+|[-_/]+$/g, '')
}

export function resolveBranchName(
  project: ArbiterAggregateProject,
  repo: DiscoveredSourceRepo & { isSpecHub: boolean },
  slug: string,
  changeId?: string
): string {
  const { repoOverrides, specHubTemplate, codeRepoTemplate } = project.branchNaming
  const template =
    (Object.hasOwn(repoOverrides, repo.relPath) && repoOverrides[repo.relPath]) ||
    (Object.hasOwn(repoOverrides, repo.name) && repoOverrides[repo.name]) ||
    (repo.isSpecHub ? specHubTemplate : codeRepoTemplate) ||
    '{slug}'
  const id = changeId?.trim() ?? ''
  const expanded = template.replace(/\{(slug|change_id|repo)\}/g, (_, key: string) => {
    if (key === 'repo') {
      return repo.name
    }
    return key === 'slug' ? slug : id
  })
  const branch = id ? expanded : cleanSeparators(expanded) || cleanSeparators(slug)
  if (!isBranchNameValid(branch) || branch === 'HEAD') {
    throw new Error(`invalid_branch: ${repo.relPath}: ${branch}`)
  }
  return branch
}
