import { useState } from 'react'
import type { Message } from '../../shared/types'

const initial = (name: string): string =>
  ([...name].find((char) => /[\p{L}\p{N}]/u.test(char)) ?? '?').toUpperCase()

interface AvatarProps {
  readonly name: string
  readonly logo?: string | undefined
}

export const Avatar = ({ name, logo }: AvatarProps) => {
  const [missing, setMissing] = useState<string | null>(null)
  return logo && missing !== logo ? (
    <img className="avatar" src={logo} alt="" loading="lazy" onError={() => setMissing(logo)} />
  ) : (
    <span className="avatar" aria-hidden="true">
      {initial(name)}
    </span>
  )
}

export const unverified = (message: Message): boolean => !message.mine && message.authentication !== 'pass'

export const NOT_VERIFIED = '(not verified)'
