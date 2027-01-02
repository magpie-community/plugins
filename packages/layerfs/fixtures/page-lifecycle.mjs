import { pathToFileURL } from "node:url"
import {
  LayerfsBinaryNotFoundError, NativeBackend, createBackend,
  stopRootDaemons, storeHasProjectsOnDisk,
} from "../layerfs.mjs"

let releaseTrajectory
if (process.env.LAYERFS_TEST_HOLD_TRAJECTORY === "1") {
  const trajectory = NativeBackend.prototype.trajectory
  const gate = new Promise((resolve) => { releaseTrajectory = resolve })
  NativeBackend.prototype.trajectory = async function () {
    await gate
    return trajectory.call(this)
  }
}

const layerfsRoot = process.env.LAYERFS_ROOT
const { LayerfsTools } = await import(pathToFileURL(process.env.LAYERFS_TEST_INDEX).href)
const plugin = await LayerfsTools(
  { directory: process.env.LAYERFS_TEST_CFG },
  {
    layerfsRoot,
    pagePort: Number(process.env.LAYERFS_TEST_PORT),
    fastIdle: true,
  },
)

process.on("message", async ({ id, method }) => {
  try {
    let result
    if (method === "provision" || method === "concurrent") {
      const provision = () => plugin.tool.provision.execute({
        project: "fixture",
        source: process.env.LAYERFS_TEST_SOURCE,
      }, {})
      result = method === "concurrent"
        ? await Promise.all(Array.from({ length: 20 }, provision))
        : await provision()
    } else if (method === "releaseTrajectory") {
      releaseTrajectory?.()
    } else if (method === "backendFailure") {
      const savedBin = process.env.LAYERFS_BIN
      process.env.LAYERFS_BIN = "/nonexistent/layerfs"
      try {
        await plugin.tool.status.execute()
        throw new Error("missing native binary should throw LayerfsBinaryNotFoundError")
      } catch (error) {
        if (!(error instanceof LayerfsBinaryNotFoundError)) throw error
        result = { rejected: true }
      } finally {
        if (savedBin === undefined) delete process.env.LAYERFS_BIN
        else process.env.LAYERFS_BIN = savedBin
      }
    } else if (method === "status") {
      result = await plugin.tool.status.execute()
    } else if (method === "cleanup") {
      if (layerfsRoot && storeHasProjectsOnDisk(process.env, { layerfsRoot })) {
        try {
          const b = await createBackend({ layerfsRoot, fastIdle: true })
          await b.closeAll({ discard: true, stopDaemons: true })
        } catch { /* ignore */ }
      }
      if (layerfsRoot) {
        try { stopRootDaemons(layerfsRoot) } catch { /* ignore */ }
      }
      result = { cleaned: true }
    } else {
      throw new Error(`unknown test method ${method}`)
    }
    process.send({ id, result })
  } catch (error) {
    process.send({ id, error: String(error?.stack || error) })
  }
})
process.send({ ready: true })
