import type { SendThreadMessage } from "@glass/contracts"
import type { Problem } from "./problems"

export interface Reply {
  input: typeof SendThreadMessage.Type
  refused?: Problem
}

export function openReplies() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const scope = window.glass.outboxScope

    if (!scope) throw new Error("Missing Glass outbox location")
    const request = indexedDB.open(scope, 1)
    request.addEventListener("upgradeneeded", () => request.result.createObjectStore("replies"))
    request.addEventListener("success", () => resolve(request.result))
    request.addEventListener("error", () => reject(request.error))
  })
}

export async function replies(db: Promise<IDBDatabase>) {
  const connection = await db

  return new Promise<Reply[]>((resolve, reject) => {
    const request = connection.transaction("replies").objectStore("replies").getAll()
    request.addEventListener("success", () => resolve(request.result))
    request.addEventListener("error", () => reject(request.error))
  })
}

export async function changeReply(
  db: Promise<IDBDatabase>,
  change: (store: IDBObjectStore) => void,
) {
  const connection = await db

  return new Promise<void>((resolve, reject) => {
    const tx = connection.transaction("replies", "readwrite", { durability: "strict" })
    tx.addEventListener("complete", () => resolve())
    tx.addEventListener("abort", () => reject(tx.error))
    change(tx.objectStore("replies"))
  })
}
