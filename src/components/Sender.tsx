import { useState } from 'react'
import type { Message } from '../../shared/types'

const initial = (name: string): string =>
  ([...name].find((char) => /[\p{L}\p{N}]/u.test(char)) ?? '?').toUpperCase()

interface AvatarProps {
  readonly name: string
  /** Address of the sender's logo (`api.logoUrl`). Only senders Gmail confirmed have one (server/logos.ts). */
  readonly logo?: string | undefined
}

/** A confirmed sender's logo. Everyone else, and any site without a logo, gets a plain letter. */
export const Avatar = ({ name, logo }: AvatarProps) => {
  // Remembered per address, so a row reused for another sender tries again.
  const [missing, setMissing] = useState<string | null>(null)
  return logo && missing !== logo ? (
    <img className="avatar" src={logo} alt="" loading="lazy" onError={() => setMissing(logo)} />
  ) : (
    <span className="avatar" aria-hidden="true">
      {initial(name)}
    </span>
  )
}

/** True when Gmail could not confirm that the mail comes from the address it shows. */
export const unverified = (message: Message): boolean => !message.mine && message.authentication !== 'pass'

export const NOT_VERIFIED = '(not verified)'
