/**
 * The signature the server will add below a message, shown where the message
 * is written so that what you see is what is sent. Change it in Settings.
 */
export const Signature = ({ text }: { readonly text: string }) => (
  <p className="signature-preview" title="Added when sent. Change it in Settings.">
    {'-- \n'}
    {text}
  </p>
)
