export const piModelId = ({ provider, id }: { provider: string; id: string }) => `${provider}/${id}`

export const parsePiModelId = (glassId: string) => {
  const slash = glassId.indexOf("/")

  return slash <= 0
    ? undefined
    : { provider: glassId.slice(0, slash), id: glassId.slice(slash + 1) }
}
