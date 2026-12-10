export interface BatchAnswer {
  readonly status: number
  readonly body: string
}

export const batchAnswers = (text: string, contentType: string, count: number): readonly (BatchAnswer | null)[] => {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1]
  const answers: (BatchAnswer | null)[] = Array.from({ length: count }, () => null)
  if (!boundary) return answers
  for (const part of text.split(`--${boundary}`)) {
    const index = Number(/Content-ID:\s*<response-item(\d+)>/i.exec(part)?.[1] ?? NaN)
    const status = /HTTP\/1\.1 (\d{3})/.exec(part)
    if (!Number.isInteger(index) || index < 0 || index >= count || !status?.[1]) continue
    const afterStatus = part.slice(status.index)
    const start = afterStatus.indexOf('\r\n\r\n')
    answers[index] = { status: Number(status[1]), body: start === -1 ? '' : afterStatus.slice(start + 4).trim() }
  }
  return answers
}
