const secrets = new Set<string>()

export const hideFromLog = (secret: string) => {
  if (secret !== "") secrets.add(secret)
}

const urlCredentials = /:\/\/[^\s/?#@"\\]+@/g

export const withoutSecrets = (line: string) => {
  let kept = line.replace(urlCredentials, "://<hidden>@")

  for (const secret of secrets) kept = kept.replaceAll(secret, "<hidden>")

  return kept
}
