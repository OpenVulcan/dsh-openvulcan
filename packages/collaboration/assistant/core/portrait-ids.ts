// Keep the existing numeric IDs readable without rewriting user profiles.
// 旧记录按原角色映射，不在启动时改写用户配置。
export const portraitIds = [16, 17, 18, 19, 20, 21]
export const mainPortrait = portraitIds[0]!
const members = portraitIds.slice(1)
export const memberPortrait = (index = 0) => members[index % members.length]!
const previous = [17, 20, 18, 19, 21]
export function portraitId(id: number) {
  if (portraitIds.includes(id)) return id
  return previous[(id - 1) % previous.length] ?? mainPortrait
}
export const portraitKey = (id: string) => 'crewPortrait:' + id
