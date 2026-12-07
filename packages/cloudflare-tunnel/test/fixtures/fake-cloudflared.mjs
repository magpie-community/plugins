#!/usr/bin/env node
// A stand-in for cloudflared in tests: it answers the few commands the plugin
// runs, and for `tunnel --url …` it prints a quick-tunnel address the way the
// real one does. FAKE_CLOUDFLARED_MODE=429 makes it fail like the rate limit.
import { appendFileSync } from "node:fs"
import { randomUUID } from "node:crypto"

const argv = process.argv.slice(2)
const mode = process.env.FAKE_CLOUDFLARED_MODE || "ok"
const log = process.env.FAKE_CLOUDFLARED_LOG
if (log) appendFileSync(log, JSON.stringify(argv) + "\n")

function out(text) {
  process.stdout.write(text + "\n")
}
function err(text) {
  process.stderr.write(text + "\n")
}
function exit(code) {
  process.exit(code)
}
// Stay alive like a real long-running tunnel until the plugin stops us.
function linger() {
  setInterval(() => {}, 1000)
  process.on("SIGTERM", () => process.exit(0))
  process.on("SIGINT", () => process.exit(0))
}

const sub = argv[0]

main()
function main() {

if (sub === "--version") {
  out("cloudflared version 2026.9.1 (built 2026-09-10T20:52:23Z)")
  exit(0)
}

if (sub === "tunnel") {
  const cmd = argv[1]

  if (cmd === "list") {
    out(
      JSON.stringify([
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "alpha",
          created_at: "2026-01-01T00:00:00Z",
          deleted_at: "0001-01-01T00:00:00Z",
          connections: [
            { colo_name: "lax01", id: "c1", origin_ip: "127.0.0.1", opened_at: "2026-01-02T00:00:00Z", is_pending_reconnect: false }
          ]
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "beta",
          created_at: "2026-02-01T00:00:00Z",
          deleted_at: "0001-01-01T00:00:00Z",
          connections: []
        }
      ])
    )
    exit(0)
  }

  if (cmd === "create") {
    const name = argv[2]
    // A real create makes a fresh id; the plugin must keep them apart.
    const id = randomUUID()
    out(`Tunnel credentials written to /tmp/fake-${name}.json.`)
    out(`Created tunnel ${name} with id ${id}`)
    exit(0)
  }

  if (cmd === "delete") {
    if (mode === "delete-fails") {
      err('Error: tunnel "x" has active connections')
      exit(1)
    }
    out(`Deleted tunnel ${argv[2]}`)
    exit(0)
  }

  if (cmd === "cleanup") {
    out(`Cleaned up connections for ${argv[2]}`)
    exit(0)
  }

  if (cmd === "info") {
    out("NAME:     alpha")
    out("ID:       11111111-1111-4111-8111-111111111111")
    out("")
    out("CONNECTOR ID                         CREATED              ARCHITECTURE VERSION  ORIGIN IP      EDGE")
    out("b70f7a52-177b-47ff-948c-d3cbc5516a9b 2026-12-03T06:50:17Z darwin_arm64 2026.9.1 127.0.0.1      1xlax01")
    exit(0)
  }

  if (cmd === "token") {
    out("eyJhIjoiZmFrZS10b2tlbiIsInQiOiJmYWtlIn0=")
    exit(0)
  }

  if (cmd === "route") {
    const what = argv[2]
    if (what === "dns") {
      if (mode === "dns-fails") {
        err("Error: failed to create DNS record: zone not found")
        exit(1)
      }
      out(`Added CNAME ${argv[4]} which will route to this tunnel.`)
      exit(0)
    }
    if (what === "ip") {
      const op = argv[3]
      if (op === "list") {
        out(
          JSON.stringify([
            { id: "route-1", network: "10.0.0.0/24", tunnel_id: "11111111-1111-4111-8111-111111111111", virtual_network_id: "vn-1", comment: "office" }
          ])
        )
        exit(0)
      }
      if (op === "add" || op === "delete") {
        out(`${op === "add" ? "Added" : "Deleted"} route`)
        exit(0)
      }
    }
    exit(0)
  }

  if (cmd === "vnet") {
    const op = argv[2]
    if (op === "list") {
      out(JSON.stringify([{ id: "vn-1", name: "default", comment: "", is_default_network: true, created_at: "2026-01-01T00:00:00Z" }]))
      exit(0)
    }
    out("ok")
    exit(0)
  }

  if (cmd === "diag") {
    out("Diagnostic report written to /tmp/fake-diag.zip")
    exit(0)
  }

  if (cmd === "login") {
    out("Please open the following URL and log in with your Cloudflare account:")
    out("https://dash.cloudflare.com/argotunnel?callback=fake")
    out("Leave cloudflared running to download the cert automatically.")
    // stay alive like the real login until killed
    linger()
  }

  if (cmd === "ingress") {
    if (argv[2] === "validate") {
      out("OK")
      exit(0)
    }
    if (argv[2] === "rule") {
      out("Matched rule #0\n\thostname: demo.example.com\n\tservice: http://127.0.0.1:8088")
      exit(0)
    }
  }

  if (cmd === "--config") {
    // cloudflared tunnel --config FILE [flags] run [ID]
    // and cloudflared tunnel --config FILE ingress validate|rule
    if (argv.includes("ingress")) {
      if (argv.includes("validate")) {
        out("OK")
        exit(0)
      }
      out("Matched rule #0\n\thostname: demo.example.com\n\tservice: http://127.0.0.1:8088")
      exit(0)
    }
    if (argv.includes("run")) {
      out("INF Starting tunnel")
      if (process.env.FAKE_CLOUDFLARED_SILENT !== "1") {
        setTimeout(() => {
          out("INF Registered tunnel connection connIndex=0 location=lax01")
        }, 20)
      }
      linger()
      return
    }
  }

  if (cmd === "--url") {
    if (mode === "429") {
      err("ERR failed to request quick Tunnel: Post \"https://api.trycloudflare.com/tunnel\": quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed")
      exit(1)
    }
    if (mode === "no-url") {
      linger()
      return
    }
    err("INF Requesting new quick Tunnel on trycloudflare.com...")
    setTimeout(() => {
      err("INF |  https://fake-quick-tunnel.trycloudflare.com  |")
    }, 30)
    linger()
    return
  }

  if (cmd === "run") {
    out("INF Starting tunnel")
    linger()
    return
  }
}

err(`fake cloudflared: unsupported ${argv.join(" ")}`)
exit(2)
}
