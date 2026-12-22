import { readFileSync } from "node:fs"
import { join } from "node:path"

const DEFAULT = "http://127.0.0.1:8091"

export function endpoint(root: string): string {
  const product: unknown = JSON.parse(readFileSync(join(root, "product.json"), "utf8"))
  const value = product && typeof product === "object" && "testagentEvalUrl" in product ? product.testagentEvalUrl : undefined
  return (typeof value === "string" ? value.trim().replace(/\/+$/, "") : "") || DEFAULT
}
