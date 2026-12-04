import type { Message } from '../../shared/types'

export const Sender = ({ message }: { readonly message: Message }) => (
  <>
    <span className="name">{message.from}</span>
    {message.address && message.address !== message.from && <span className="to"> {message.address}</span>}
    {!message.mine && message.authentication !== 'pass' && (
      <span className="to"> {message.authentication === 'fail' ? '(not verified)' : '(verification unknown)'}</span>
    )}
  </>
)
