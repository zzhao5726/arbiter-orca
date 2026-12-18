import type { DiscoveredSourceRepo } from './types'

const ROOT_GROUP = '根目录'

export function getDomainGroup(relPath: string): string {
  const parts = relPath.split(/[\\/]+/).filter(Boolean)
  return parts.length >= 2 ? parts[0] : ROOT_GROUP
}

export function filterAndSortRepos(
  repos: DiscoveredSourceRepo[],
  query: string
): DiscoveredSourceRepo[] {
  const needle = query.trim().replaceAll('\\', '/').toLowerCase()
  return repos
    .filter(
      ({ name, relPath, domainGroup }) =>
        !needle ||
        name.toLowerCase().includes(needle) ||
        relPath.replaceAll('\\', '/').toLowerCase().includes(needle) ||
        domainGroup.toLowerCase().includes(needle)
    )
    .sort((a, b) => {
      if (a.domainGroup === b.domainGroup) {
        return a.relPath.localeCompare(b.relPath)
      }
      if (a.domainGroup === ROOT_GROUP) {
        return -1
      }
      if (b.domainGroup === ROOT_GROUP) {
        return 1
      }
      return a.domainGroup.localeCompare(b.domainGroup)
    })
}
