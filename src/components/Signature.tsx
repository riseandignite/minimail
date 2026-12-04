export const Signature = ({ text }: { readonly text: string }) => (
  <p className="signature-preview" title="Added when sent. Change it in Settings.">
    {'-- \n'}
    {text}
  </p>
)
