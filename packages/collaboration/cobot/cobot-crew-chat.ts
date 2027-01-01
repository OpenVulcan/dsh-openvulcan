// Adapted from PersistentJZH/dsh-cobot 3.4.1 (MIT). See THIRD_PARTY_NOTICES.md.

type CrewGroup = { members: string[] }
type CrewBot = { id: string; name: string }
export function crewTargets(text: string, group: CrewGroup, bots: CrewBot[], files: { token: string }[] = []) {
  // A workspace or file name may itself start with a member name or @all.
  for (const { token } of files) text = text.replaceAll(token, ' ')
  const mentions = new Map(
    bots.filter((b) => group.members.includes(b.id)).map((b) => [b.name.normalize('NFKC').toLowerCase(), b.id])
  )
  const names = [...mentions.keys(), '全员', '所有人', 'all', 'everyone'].sort((a, b) => b.length - a.length)
  const targets = new Set<string>()
  const input = text.normalize('NFKC').toLowerCase()
  for (const match of input.matchAll(/(?<![\w@.+%-])@/gu)) {
    const tail = input.slice(match.index + 1)
    const name = names.find((name) => tail.startsWith(name) && !/^(?:[\w@/-]|\.\w)/u.test(tail.slice(name.length)))
    if (!name) continue
    const id = mentions.get(name)
    if (!id) return group.members
    targets.add(id)
  }
  return [...targets]
}
