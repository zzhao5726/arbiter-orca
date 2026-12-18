import { isBranchNameValid } from '../git/branch-switch-target'
import type {
  ArbiterAggregateProject,
  DiscoveredSourceRepo,
  WorkspaceBranchNamingOverride
} from './types'

export const DEFAULT_BRANCH_TEMPLATE = 'feature-{slug}-{change_id}'

function cleanSeparators(value: string): string {
  return value.replace(/([-_/])\1+/g, '$1').replace(/^[-_/]+|[-_/]+$/g, '')
}

function stripEmptyChangeId(template: string): string {
  return template.replace(
    /(?:[-_]\{change_id\}(?=$|[/\-_])|\{change_id\}[-_]|\/\{change_id\}(?=$|\/)|\{change_id\}\/|\{change_id\})/g,
    ''
  )
}

export function resolveBranchName(
  project: ArbiterAggregateProject,
  repo: DiscoveredSourceRepo & { isSpecHub: boolean },
  slug: string,
  changeId?: string,
  branchNamingOverride?: WorkspaceBranchNamingOverride
): string {
  const { repoOverrides, specHubTemplate, codeRepoTemplate } = project.branchNaming
  const template =
    (Object.hasOwn(repoOverrides, repo.relPath) && repoOverrides[repo.relPath]) ||
    (Object.hasOwn(repoOverrides, repo.name) && repoOverrides[repo.name]) ||
    (repo.isSpecHub
      ? branchNamingOverride?.specHubTemplate?.trim() || specHubTemplate
      : branchNamingOverride?.codeRepoTemplate?.trim() || codeRepoTemplate) ||
    DEFAULT_BRANCH_TEMPLATE
  const id = changeId?.trim() ?? ''
  const activeTemplate = id ? template : stripEmptyChangeId(template)
  const expanded = activeTemplate.replace(/\{(slug|change_id|repo)\}/g, (_, key: string) => {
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
