export const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path

export const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0))
