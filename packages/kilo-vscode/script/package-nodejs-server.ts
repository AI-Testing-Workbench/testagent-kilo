#!/usr/bin/env bun
/**
 * Package the kilo-vscode extension with Node.js backend.
 *
 * This script:
 * 1. Builds the nodejs-server dist from testagent-core
 * 2. Copies the dist into kilo-vscode/nodejs-server/
 * 3. Installs node_modules for the nodejs-server (node-pty native bindings)
 * 4. Runs the extension build with BACKEND_RUNTIME=testagent-nodejs
 * 5. Packages the VSIX
 *
 * Usage:
 *   bun script/package-nodejs-server.ts [--skip-server-build] [--skip-vsix]
 */

import { $ } from "bun"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { existsSync } from "node:fs"
import { promises as fs } from "node:fs"

const ROOT = join(import.meta.dir, "..")
const TESTAGENT_CORE = join(ROOT, "..", "testagent-core")
const SERVER_PKG = join(TESTAGENT_CORE, "packages", "nodejs-server")
const TARGET = join(ROOT, "nodejs-server")

const skipBuild = process.argv.includes("--skip-server-build")
const skipVsix = process.argv.includes("--skip-vsix")

// testagent_change - support target platform argument
const targetArg = process.argv.find((arg: string) => arg.startsWith("--target="))
const targetPlatform = targetArg ? targetArg.split("=")[1] : undefined

// Step 1: Build nodejs-server
if (!skipBuild) {
  console.log("Step 1: Building nodejs-server...")
  await $`cd ${SERVER_PKG} && OPENCODE_CHANNEL=latest bun run build`
} else {
  console.log("Step 1: Skipping server build (--skip-server-build)")
}

const serverDist = join(SERVER_PKG, "dist")
if (!existsSync(serverDist)) {
  console.error(`Error: nodejs-server dist not found at ${serverDist}`)
  console.error("Run without --skip-server-build to build it first")
  process.exit(1)
}

// Step 2: Copy dist to kilo-vscode/nodejs-server/
console.log("Step 2: Copying nodejs-server dist...")
await fs.rm(TARGET, { recursive: true, force: true })
await fs.mkdir(TARGET, { recursive: true })
await fs.cp(serverDist, TARGET, { recursive: true })

// // Step 2.5: Copy Bun binary for runtime switching
// console.log("Step 2.5: Copying Bun binary for runtime switching...")
// const bunBinDir = join(ROOT, "bin")
// await fs.mkdir(bunBinDir, { recursive: true })

// const platform = process.platform
// const arch = process.arch
// const bunBinary = platform === "win32" ? "testagent.exe" : "testagent"

// // Determine the correct CLI dist directory based on platform
// let cliPlatformDir: string
// if (platform === "darwin") {
//   cliPlatformDir = arch === "arm64" ? "@kilocode/cli-darwin-arm64" : "@kilocode/cli-darwin-x64"
// } else if (platform === "linux") {
//   cliPlatformDir = arch === "arm64" ? "@kilocode/cli-linux-arm64" : "@kilocode/cli-linux-x64"
// } else if (platform === "win32") {
//   cliPlatformDir = arch === "arm64" ? "@kilocode/cli-windows-arm64" : "@kilocode/cli-windows-x64"
// } else {
//   console.warn(`  ⚠️ Unsupported platform: ${platform}, skipping Bun binary...`)
//   cliPlatformDir = ""
// }

// if (cliPlatformDir) {
//   const cliDistDir = process.env.CLI_DIST_DIR || join(TESTAGENT_CORE, "dist")
//   const bunSource = join(cliDistDir, cliPlatformDir, "bin", bunBinary)
//   const bunTarget = join(bunBinDir, bunBinary)

//   if (existsSync(bunSource)) {
//     await fs.copyFile(bunSource, bunTarget)
//     if (platform !== "win32") {
//       await fs.chmod(bunTarget, 0o755)
//     }
//     console.log(`  ✓ Copied ${bunBinary} to bin/ for runtime switching`)
//   } else {
//     console.warn(`  ⚠️ Bun binary not found at ${bunSource}, runtime switching will not work`)
//   }
// }

// Step 2.5: ps-bash (Windows POSIX shell) is no longer bundled. The settings UI offers a
// download button that fetches the zip from the intranet on demand and extracts it into
// ~/.psbash/ps-bash (ps-bash's own user-state dir, where host.log lives);
// see src/services/cli-backend/ps-bash-installer.ts.

// Step 3: Install dependencies (for native node-pty bindings)
console.log("Step 3: Installing nodejs-server dependencies...")

const modules = join(TARGET, "node_modules")
const file = join(TARGET, "package-lock.json")
if (!existsSync(modules) || !existsSync(file)) {
  await $`npm install --package-lock=true --omit=dev --omit=optional`.cwd(TARGET)
}

// npm 只会安装宿主平台的原生模块；从同一份锁文件取各发布目标的版本和完整性摘要。
const lock: { packages: Record<string, { version: string; resolved: string; integrity: string }> } = await Bun.file(file).json()
const targets = [
  "linux-x64",
  "linux-arm64",
  "alpine-x64",
  "alpine-arm64",
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
  "win32-arm64",
]
if (targetPlatform && !targets.includes(targetPlatform)) throw new Error(`不支持的扩展目标：${targetPlatform}`)
const packages = new Set(
  (targetPlatform ? [targetPlatform] : targets).flatMap((target) => {
    const platform = target.replace("alpine-", "linux-")
    const linux = target.startsWith("linux-")
    const alpine = target.startsWith("alpine-")
    return [
      `@lydell/node-pty-${platform}`,
      `@parcel/watcher-${platform}${alpine ? "-musl" : linux ? "-glibc" : ""}`,
      `@node-rs/jieba-${platform}${alpine ? "-musl" : linux ? "-gnu" : target.startsWith("win32-") ? "-msvc" : ""}`,
    ]
  }),
)
for (const name of packages) {
  const pkg = lock.packages[`node_modules/${name}`]
  if (!pkg?.integrity || !pkg.resolved) throw new Error(`锁文件缺少目标原生依赖：${name}`)
  const dir = join(modules, name)
  const manifest = join(dir, "package.json")
  const ready = async () =>
    existsSync(manifest) &&
    (await Bun.file(manifest).json()).version === pkg.version &&
    !new Bun.Glob("**/*.node").scanSync({ cwd: dir }).next().done
  if (await ready()) continue
  process.stdout.write(`安装原生依赖 ${name}@${pkg.version}\n`)
  const response = await fetch(pkg.resolved)
  if (!response.ok) throw new Error(`下载 ${name} 失败：HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (`sha512-${createHash("sha512").update(data).digest("base64")}` !== pkg.integrity) {
    throw new Error(`原生依赖完整性校验失败：${name}`)
  }
  const archive = join(TARGET, `${name.replace("/", "-")}.tgz`)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(archive, data)
  try {
    await $`tar -xzf ${archive} --strip-components=1`.cwd(dir)
  } finally {
    await fs.unlink(archive)
  }
  if (!(await ready())) throw new Error(`原生依赖不完整：${name}`)
}

// Step 4: Build extension with testagent-nodejs backend
if (!skipVsix) {
  console.log("Step 4: Building extension with BACKEND_RUNTIME=testagent-nodejs...")
  await $`cd ${ROOT} && BACKEND_RUNTIME=testagent-nodejs node esbuild.js --production`

  // Step 5: Package VSIX
  console.log("Step 5: Packaging VSIX...")
  // testagent_change - support target platform for VSIX naming
  const vsixName = targetPlatform ? `testagent-nodejs-tscode-${targetPlatform}.vsix` : "testagent-nodejs-tscode.vsix"

  // Build vsce command with proper argument handling
  if (targetPlatform) {
    await $`cd ${ROOT} && npx @vscode/vsce package --no-dependencies --target ${targetPlatform} -o ${vsixName}`
  } else {
    await $`cd ${ROOT} && npx @vscode/vsce package --no-dependencies -o ${vsixName}`
  }
}

console.log("\n✅ Node.js Server VSIX build complete!")
console.log(`   Server dir: ${TARGET}`)
if (!skipVsix) {
  const vsixName = targetPlatform ? `testagent-nodejs-tscode-${targetPlatform}.vsix` : "testagent-nodejs-tscode.vsix"
  console.log(`   VSIX: ${join(ROOT, vsixName)}`)
}
