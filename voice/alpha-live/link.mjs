// link.mjs - lets another computer of yours open the page as if the app ran there, through an SSH route you already have.
//   node link.mjs <ssh host> <port> [port ...]        talk.ps1 -On <ssh host> starts it
// Each port is opened on that computer's own 127.0.0.1 only, so nobody else can reach it, and its browser allows the
// microphone. A dropped line (sleep, a network that blinks) is dialled again; the page finds its talk still open.
import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";

const [, , host, ...ports] = process.argv, above = constants.priority.PRIORITY_ABOVE_NORMAL; // with every core busy, a starved link looks like a dead one
if (!host || !ports.length) { console.log("usage: node link.mjs <ssh host> <port> [port ...]"); process.exit(1); }
let wait = 400, was = "";
const raise = (pid) => { try { setPriority(pid, above); } catch { /* it still works */ } };
const say = (t) => { if (t !== was) console.log(new Date().toLocaleTimeString("en-US"), (was = t)); };

function dial() {
  const born = Date.now(), forward = ports.flatMap((p) => ["-R", `127.0.0.1:${p}:127.0.0.1:${p}`]);
  const ssh = spawn("ssh", ["-N", "-v", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=4", ...forward, host], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  raise(ssh.pid);
  let last = "", up = 0;
  ssh.stderr.on("data", (d) => { last = (last + d).slice(-1500); up += (String(d).match(/remote forward success/g) || []).length; if (up === ports.length) say(`open on ${host}: ${ports.map((p) => `http://127.0.0.1:${p}`).join("  ")}`); });
  ssh.on("error", (e) => { last = e.message; });
  ssh.on("close", () => {
    const why = /forwarding failed/i.test(last) ? "that port is taken over there" : /refused|timed out|reset|unreachable|not responding|denied|Could not resolve|ENOENT/i.exec(last)?.[0] || "it dropped";
    wait = up === ports.length ? 400 : Math.min(30_000, wait * 1.7);
    say(`the line to ${host} is down after ${Math.round((Date.now() - born) / 1000)} s (${why}); dialling again`); setTimeout(dial, wait);
  });
}
raise(process.pid); dial();
