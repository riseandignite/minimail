export const CLAUDE_TIMEOUT_MS = 120_000

export const MOST_IDLE_SECONDS = 255

export const IDLE_SECONDS = Math.min(MOST_IDLE_SECONDS, Math.ceil(CLAUDE_TIMEOUT_MS / 1000) + 30)
