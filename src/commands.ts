export interface Command {
  readonly key: string | null
  readonly label: string
  readonly tool?: string
  readonly run: () => void
  readonly unlisted?: boolean
}

const SPOKEN: Readonly<Record<string, string>> = {
  Enter: '↵',
  Escape: 'Esc',
  J: '⇧ J',
  K: '⇧ K',
}

export const keyLabel = (key: string): string => SPOKEN[key] ?? key.toUpperCase()

const words = (text: string): readonly string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '')

const rank = (label: string, query: readonly string[]): number => {
  const said = words(label)
  if (!query.every((part) => said.some((word) => word.startsWith(part)))) return -1
  return said[0]?.startsWith(query[0] ?? '') ? 0 : 1
}

export const matchCommands = (commands: readonly Command[], query: string): readonly Command[] => {
  const asked = words(query)
  return commands
    .filter((command) => !command.unlisted)
    .map((command, order) => ({ command, order, score: rank(command.label, asked) }))
    .filter(({ score }) => score >= 0)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map(({ command }) => command)
}
