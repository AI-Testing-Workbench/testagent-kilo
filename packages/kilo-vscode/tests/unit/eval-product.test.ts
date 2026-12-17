import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { endpoint } from "../../src/testagent/eval-product"

describe("evaluation product configuration", () => {
  test("reads and normalizes the unified endpoint from product.json", () => {
    const root = mkdtempSync(join(tmpdir(), "eval-product-"))
    try {
      writeFileSync(join(root, "product.json"), JSON.stringify({
        testagentEvalUrl: " https://eval.example/api/ ",
      }))
      expect(endpoint(root)).toBe("https://eval.example/api")
      writeFileSync(join(root, "product.json"), JSON.stringify({ testagentEvalUrl: "   " }))
      expect(endpoint(root)).toBe("http://127.0.0.1:8091")
      writeFileSync(join(root, "product.json"), "{}")
      expect(endpoint(root)).toBe("http://127.0.0.1:8091")
    } finally {
      unlinkSync(join(root, "product.json"))
      rmdirSync(root)
    }
  })

  test("reports invalid product JSON", () => {
    const root = mkdtempSync(join(tmpdir(), "eval-product-"))
    try {
      writeFileSync(join(root, "product.json"), "invalid")
      expect(() => endpoint(root)).toThrow()
    } finally {
      unlinkSync(join(root, "product.json"))
      rmdirSync(root)
    }
  })
})
