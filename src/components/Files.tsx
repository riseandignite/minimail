import { useRef, useState } from 'react'
import { MAX_SEND_BYTES, type OutgoingFile } from '../../shared/types'
import { formatSize } from '../format'

/** A file from the computer, read into memory to be sent. */
const read = (file: File): Promise<OutgoingFile> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error(`${file.name} could not be read.`))
    reader.onload = () => {
      // A data: address is "data:<type>;base64,<bytes>"; only the bytes are sent.
      const url = String(reader.result)
      resolve({ name: file.name, type: file.type, size: file.size, data: url.slice(url.indexOf(',') + 1) })
    }
    reader.readAsDataURL(file)
  })

const total = (files: readonly OutgoingFile[]): number => files.reduce((sum, file) => sum + file.size, 0)

/**
 * Add `picked` to `files`, keeping to what Gmail will send. Returns the new
 * list and, when some were left out, why.
 */
export const addFiles = async (
  files: readonly OutgoingFile[],
  picked: readonly File[],
): Promise<{ files: readonly OutgoingFile[]; problem: string | null }> => {
  let room = MAX_SEND_BYTES - total(files)
  const fitting = picked.filter((file) => {
    if (file.size > room) return false
    room -= file.size
    return true
  })
  const left = picked.length - fitting.length
  return {
    files: [...files, ...(await Promise.all(fitting.map(read)))],
    problem: left === 0 ? null : `${left === 1 ? 'A file was' : `${left} files were`} left out: files can add up to 25 MB at most.`,
  }
}

interface Props {
  readonly files: readonly OutgoingFile[]
  readonly disabled?: boolean
  readonly onChange: (files: readonly OutgoingFile[]) => void
}

/** "Attach", and the files picked so far, each with a word to take it off again. */
export const Files = ({ files, disabled, onChange }: Props) => {
  const input = useRef<HTMLInputElement>(null)
  const [problem, setProblem] = useState<string | null>(null)

  const pick = async (list: FileList | null) => {
    if (!list || list.length === 0) return
    try {
      const added = await addFiles(files, [...list])
      onChange(added.files)
      setProblem(added.problem)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="files">
      <button type="button" disabled={disabled} onClick={() => input.current?.click()}>
        Attach
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void pick(event.target.files)
          // Picking the same file again must fire again.
          event.target.value = ''
        }}
      />
      {files.map((file, index) => (
        <span key={`${index}:${file.name}`} className="file">
          {file.name}
          <span className="faint"> {formatSize(file.size)} </span>
          <button
            type="button"
            className="faint"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={() => onChange(files.filter((_, other) => other !== index))}
          >
            Remove
          </button>
        </span>
      ))}
      {problem && <p className="problem">{problem}</p>}
    </div>
  )
}
